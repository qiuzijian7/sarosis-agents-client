// @vssaros/dsh-agents — 子 Bot 完结离线 HTML 报告：受控报告目录、路径安全校验与标准报告生成器。
//
// 约定（参考 H:\GrokBotWorkspace\standards\vssaros-completion-report.md）：
//   · 每个子 Bot 完成主管派发的子任务后，在受控报告目录
//     <dataRoot>/supervisor-reports/<planSeg>/<taskSeg>/report.html 生成一份离线可打开的 report.html；
//   · 报告为自包含 HTML：内联样式 + 内联 SVG UML 模块定位图，0 外网 CDN（不引用外部 CSS / JS / 字体 / 图片）；
//   · 子 Bot 未生成时，由本模块的标准生成器落盘一份真实可读的兜底报告，保证每个已完成子任务都有报告。
//
// 安全：
//   · 目录段由 planId / taskId 派生（非法字符替换 + 短哈希），杜绝由 id 注入路径分隔符或「..」；
//   · 读取报告只接受 planId + taskId 查台账，再对登记路径做 path.resolve 前缀校验 + realpath 防 symlink 逃逸；
//   · 所有写入报告的文本均做严格 HTML 转义，防 XSS。

import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { renameWithRetry } from './atomicWrite.js';
import { dataRootOf } from './store.js';

export const SUPERVISOR_REPORTS_DIRNAME = 'supervisor-reports';
export const SUPERVISOR_REPORT_FILENAME = 'report.html';
const MAX_REPORT_BYTES = 8 * 1024 * 1024;

const reportError = (status, message) => Object.assign(new Error(message), { httpStatus: status });

export function supervisorReportsRootOf(config) {
	return resolve(join(dataRootOf(config), SUPERVISOR_REPORTS_DIRNAME));
}

/** 把任意 id 映射为安全目录段：仅保留 [A-Za-z0-9._-]，其余替换为 _；发生替换或超长时追加短哈希保证唯一。 */
export function safeReportSegment(id) {
	const raw = String(id ?? '').trim();
	let seg = raw.replace(/[^A-Za-z0-9._-]/g, '_');
	const changed = seg !== raw || seg === '.' || seg === '..' || seg.startsWith('.');
	if (!seg || seg === '.' || seg === '..') { seg = 'id'; }
	if (changed || seg.length > 64) {
		const h = createHash('sha256').update(raw).digest('hex').slice(0, 10);
		seg = seg.slice(0, 64).replace(/^\.+/, '_') + '-' + h;
	}
	return seg;
}

export function supervisorReportDirOf(config, planId, taskId) {
	return join(supervisorReportsRootOf(config), safeReportSegment(planId), safeReportSegment(taskId));
}

export function supervisorReportPathOf(config, planId, taskId) {
	return join(supervisorReportDirOf(config, planId, taskId), SUPERVISOR_REPORT_FILENAME);
}

function isInside(root, target) {
	const rel = relative(root, target);
	return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

/**
 * 校验候选报告路径是否为受控报告根目录内的真实 .html 普通文件（防 ../ 穿越、绝对路径越界、symlink 逃逸）。
 * @returns {Promise<{ ok: true, path: string, size: number, mtimeMs: number } | { ok: false, reason: string }>}
 */
export async function validateReportFile(config, candidate) {
	const raw = typeof candidate === 'string' ? candidate.trim() : '';
	if (!raw) { return { ok: false, reason: 'empty' }; }
	if (raw.includes('\0')) { return { ok: false, reason: 'nul' }; }
	const root = supervisorReportsRootOf(config);
	const abs = isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
	if (!isInside(root, abs) || abs === root) { return { ok: false, reason: 'outside-root' }; }
	if (!/\.html?$/i.test(abs)) { return { ok: false, reason: 'not-html' }; }
	let lst;
	try {
		lst = await lstat(abs);
	} catch {
		return { ok: false, reason: 'missing' };
	}
	let realRoot;
	let real;
	try {
		realRoot = await realpath(root);
		real = await realpath(abs);
	} catch {
		return { ok: false, reason: 'missing' };
	}
	if (!isInside(realRoot, real) || real === realRoot) { return { ok: false, reason: 'symlink-escape' }; }
	if (!/\.html?$/i.test(real)) { return { ok: false, reason: 'not-html' }; }
	let st;
	try {
		st = await stat(real);
	} catch {
		return { ok: false, reason: 'missing' };
	}
	if (!st.isFile()) { return { ok: false, reason: 'not-file' }; }
	if (st.size <= 0) { return { ok: false, reason: 'empty-file' }; }
	if (st.size > MAX_REPORT_BYTES) { return { ok: false, reason: 'too-large' }; }
	return { ok: true, path: abs, size: st.size, mtimeMs: st.mtimeMs, symlink: lst.isSymbolicLink() };
}

export async function readValidatedReportFile(config, candidate) {
	const v = await validateReportFile(config, candidate);
	if (!v.ok) { return v; }
	const html = await readFile(v.path, 'utf8');
	return { ...v, html };
}

/** 受控报告读取响应头：禁外网资源与脚本执行，禁 MIME 嗅探。 */
export const SUPERVISOR_REPORT_HEADERS = Object.freeze({
	'content-type': 'text/html; charset=utf-8',
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
	'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox",
	'referrer-policy': 'no-referrer',
	'x-frame-options': 'SAMEORIGIN',
});

export function escapeHtml(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function toList(v) {
	if (Array.isArray(v)) { return v.map(x => (typeof x === 'string' ? x : (x && typeof x === 'object' ? JSON.stringify(x) : String(x ?? '')))).map(s => s.trim()).filter(Boolean); }
	if (typeof v === 'string' && v.trim()) {
		return v.split(/\r?\n/).map(s => s.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
	}
	return [];
}

function fmtTime(ts) {
	const n = Number(ts);
	if (!Number.isFinite(n) || n <= 0) { return '—'; }
	const d = new Date(n);
	const p = (x) => (x < 10 ? '0' + x : String(x));
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function clip(s, n) {
	const t = String(s ?? '');
	return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/**
 * 内联 SVG「框架位置与 UML 模块定位图」：展示 VsSaros 主管协调框架分层全貌，
 * 高亮本子任务的执行 Bot 所在层，并标注 主管 → 子 Bot → 报告落盘 → 右侧栏看板 的数据流。
 */
export function renderReportUmlSvg(info) {
	const bot = escapeHtml(clip(info?.botName || info?.botId || '子 Bot', 22));
	const task = escapeHtml(clip(info?.taskTitle || info?.taskId || '子任务', 26));
	const box = (x, y, w, h, fill, stroke, title, sub, highlight) => [
		'<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="8" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (highlight ? 3 : 1.4) + '"' + (highlight ? ' stroke-dasharray="6 3"' : '') + '/>',
		'<text x="' + (x + w / 2) + '" y="' + (y + h / 2 - (sub ? 4 : -4)) + '" text-anchor="middle" font-size="13" font-weight="600" fill="#1f2937">' + title + '</text>',
		sub ? '<text x="' + (x + w / 2) + '" y="' + (y + h / 2 + 14) + '" text-anchor="middle" font-size="11" fill="#4b5563">' + sub + '</text>' : '',
	].join('');
	const arrow = (x1, y1, x2, y2, label, dashed) => {
		const mx = (x1 + x2) / 2;
		const my = (y1 + y2) / 2;
		return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#475569" stroke-width="1.6"' + (dashed ? ' stroke-dasharray="5 4"' : '') + ' marker-end="url(#vssaros-arrow)"/>'
			+ (label ? '<text x="' + mx + '" y="' + (my - 5) + '" text-anchor="middle" font-size="10.5" fill="#334155">' + label + '</text>' : '');
	};
	return [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 420" width="100%" role="img" aria-label="框架位置与 UML 模块定位图" data-vssaros-report-uml="1" font-family="Segoe UI, Microsoft YaHei, sans-serif">',
		'<defs><marker id="vssaros-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#475569"/></marker></defs>',
		'<rect x="1" y="1" width="918" height="418" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>',
		'<text x="20" y="28" font-size="15" font-weight="700" fill="#0f172a">«component» VsSaros 主管协调框架 · 本子任务模块定位</text>',
		// 展示层
		'<rect x="16" y="44" width="888" height="100" rx="8" fill="#eef2ff" stroke="#a5b4fc"/>',
		'<text x="28" y="62" font-size="11.5" fill="#4338ca">展示层 · vssaros-chat-surface</text>',
		box(40, 72, 250, 58, '#ffffff', '#818cf8', '左侧栏 Bots 名册', '主管 Bot Item（看板入口）'),
		box(330, 72, 260, 58, '#ffffff', '#818cf8', '右侧栏「总管任务看板」', 'KPI · 任务列表 · Bot 矩阵'),
		box(630, 72, 250, 58, '#ffffff', '#818cf8', '主管 / 子 Bot 会话', '对话与执行过程'),
		// 服务层
		'<rect x="16" y="160" width="888" height="110" rx="8" fill="#ecfdf5" stroke="#6ee7b7"/>',
		'<text x="28" y="178" font-size="11.5" fill="#047857">服务层 · vssaros-agents（/x/agents/api/supervisor）</text>',
		box(40, 190, 250, 64, '#ffffff', '#34d399', '主管 Bot 协调工具', 'create_plan / dispatch_task'),
		box(330, 190, 260, 64, '#ffffff', '#34d399', '协调计划存储 + 对账', 'supervisor-plans.json · revision'),
		box(630, 190, 250, 64, '#ffffff', '#34d399', '报告生成器与受控读取', 'supervisorReport.js · /report'),
		// 执行层（高亮）
		'<rect x="16" y="286" width="888" height="116" rx="8" fill="#fffbeb" stroke="#fcd34d"/>',
		'<text x="28" y="304" font-size="11.5" fill="#b45309">执行层 · 可委派子 Bot 会话 / 持久化数据</text>',
		box(40, 316, 250, 70, '#fef3c7', '#d97706', '★ 执行子 Bot：' + bot, '子任务：' + task, true),
		box(330, 316, 260, 70, '#ffffff', '#fbbf24', '委派台账 assignments', 'running → done / cancelled'),
		box(630, 316, 250, 70, '#ffffff', '#fbbf24', 'supervisor-reports/…/report.html', '离线完结报告'),
		// 数据流
		arrow(165, 130, 165, 190, '呼出看板'),
		arrow(460, 190, 460, 130, '轮询 / SSE revision'),
		arrow(290, 222, 330, 222, '建计划 / 派发'),
		arrow(590, 222, 630, 222, '校验 / 兜底生成'),
		arrow(165, 254, 165, 316, 'supervisor_dispatch_task'),
		arrow(290, 351, 330, 351, '登记委派'),
		arrow(460, 316, 460, 254, 'reconcile 回写', true),
		arrow(755, 316, 755, 254, '落盘报告'),
		'</svg>',
	].join('');
}

function section(id, title, bodyHtml) {
	return '<section id="' + id + '" data-vssaros-report-section="' + id + '"><h2>' + title + '</h2>' + bodyHtml + '</section>';
}

function paragraphOrEmpty(text, emptyText) {
	const t = String(text ?? '').trim();
	if (!t) { return '<p class="muted">' + escapeHtml(emptyText) + '</p>'; }
	return '<p>' + escapeHtml(t).replace(/\r?\n/g, '<br/>') + '</p>';
}

function listOrEmpty(items, emptyText) {
	if (!items.length) { return '<p class="muted">' + escapeHtml(emptyText) + '</p>'; }
	return '<ul>' + items.map(i => '<li>' + escapeHtml(i).replace(/\r?\n/g, '<br/>') + '</li>').join('') + '</ul>';
}

const STATUS_LABEL = { pending: '待派发', running: '执行中', blocked: '阻塞', done: '已完成', failed: '失败', cancelled: '已取消' };

/**
 * 生成标准离线完结报告 HTML（纯字符串，0 外网依赖，全部文本 HTML 转义）。
 * @param {object} input { plan, task, generatedBy: 'bot'|'fallback', content: {...} }
 */
export function buildSupervisorReportHtml(input) {
	const plan = input?.plan ?? {};
	const task = input?.task ?? {};
	const c = input?.content && typeof input.content === 'object' ? input.content : {};
	const fallback = input?.generatedBy !== 'bot';
	const status = String(task.status ?? '');
	const progress = Number.isFinite(Number(task.progress)) ? Math.max(0, Math.min(100, Math.round(Number(task.progress)))) : (status === 'done' ? 100 : 0);
	const botName = task.botName || task.botId || '未分配';
	const title = String(c.title ?? '').trim() || ('子任务完结报告 · ' + String(task.title || task.id || ''));
	const goal = String(c.goal ?? '').trim() || String(task.description ?? '').trim() || String(plan.goal ?? '').trim();
	const outcome = String(c.outcome ?? c.completion ?? '').trim() || String(task.result ?? task.resultSummary ?? '').trim();
	const changes = toList(c.changes ?? c.coreChanges);
	const files = toList(c.files ?? c.changedFiles);
	const verification = String(c.verification ?? '').trim();
	const selfTest = String(c.selfTest ?? '').trim();
	const notes = String(c.notes ?? '').trim();
	const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
	const generatedAt = Number.isFinite(input?.generatedAt) ? input.generatedAt : Date.now();

	const meta = [
		['所属计划', String(plan.title || '') + '（' + String(plan.id || '') + '）'],
		['子任务', String(task.title || '') + '（' + String(task.id || '') + '）'],
		['执行 Bot', String(botName) + (task.botId && task.botName !== task.botId ? '（' + task.botId + '）' : '')],
		['状态 / 进度', (STATUS_LABEL[status] || status || '—') + ' · ' + progress + '%'],
		['会话 ID', String(task.sessionId || '—')],
		['派发时间', fmtTime(task.dispatchedAt)],
		['完成时间', fmtTime(task.completedAt)],
		['报告生成', fmtTime(generatedAt) + (fallback ? ' · 系统兜底生成' : ' · 子 Bot 提交')],
		['前置依赖', deps.length ? deps.join(', ') : '无'],
	];

	const css = [
		':root{color-scheme:light dark}',
		'body{margin:0;padding:24px;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;background:#f6f7fb;color:#1f2937;line-height:1.6}',
		'main{max-width:980px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:24px 28px;box-shadow:0 1px 3px rgba(0,0,0,.06)}',
		'h1{font-size:22px;margin:0 0 6px}h2{font-size:16px;margin:0 0 10px;padding-left:8px;border-left:4px solid #3b82f6}',
		'section{margin-top:22px}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{width:120px;background:#f3f4f6;font-weight:600}',
		'ul{margin:6px 0;padding-left:22px}li{margin:2px 0}.muted{color:#6b7280}.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;background:#dbeafe;color:#1d4ed8}',
		'.note{margin-top:10px;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fde68a;font-size:12.5px}',
		'pre{white-space:pre-wrap;word-break:break-word;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px;font-size:12.5px}',
		'footer{margin-top:26px;font-size:12px;color:#6b7280;text-align:center}',
	].join('');

	return [
		'<!doctype html>',
		'<html lang="zh-CN" data-vssaros-supervisor-report="1" data-generated-by="' + (fallback ? 'fallback' : 'bot') + '">',
		'<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>',
		'<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; font-src &#39;none&#39;; script-src &#39;none&#39;"/>',
		'<title>' + escapeHtml(title) + '</title><style>' + css + '</style></head>',
		'<body><main>',
		'<h1>📄 ' + escapeHtml(title) + '</h1>',
		'<div><span class="badge">' + escapeHtml(STATUS_LABEL[status] || status || '—') + '</span> <span class="muted">VsSaros 主管协调 · 子 Bot 离线完结报告</span></div>',
		section('overview', '0. 基本信息', '<table>' + meta.map(([k, v]) => '<tr><th>' + escapeHtml(k) + '</th><td>' + escapeHtml(v) + '</td></tr>').join('') + '</table>'),
		section('goal', '1. 任务目标与完成情况', '<h3>任务目标</h3>' + paragraphOrEmpty(goal, '（未提供任务目标）') + '<h3>完成情况</h3>' + paragraphOrEmpty(outcome, '（暂无结果产出记录）')
			+ (task.stageNote ? '<p class="muted">阶段进展：' + escapeHtml(task.stageNote) + '</p>' : '')
			+ (task.error ? '<p>错误：' + escapeHtml(task.error) + '</p>' : '')),
		section('changes', '2. 核心改动', listOrEmpty(changes, fallback ? '子 Bot 未单独提交核心改动清单，请结合上方完成情况与会话记录查阅。' : '（未填写）')),
		section('files', '3. 涉及文件清单', files.length ? '<ul>' + files.map(f => '<li><code>' + escapeHtml(f) + '</code></li>').join('') + '</ul>' : '<p class="muted">' + (fallback ? '子 Bot 未单独提交文件清单。' : '（未填写）') + '</p>'),
		section('verification', '4. 验证方式与结果', paragraphOrEmpty(verification, fallback ? '以子 Bot 最终答复与主管汇总为准；本报告由系统在子任务完成时自动生成。' : '（未填写）')),
		section('uml', '5. 框架位置与 UML 模块定位图', renderReportUmlSvg({ botName, botId: task.botId, taskTitle: task.title, taskId: task.id })),
		section('selftest', '6. 自测说明', paragraphOrEmpty(selfTest, fallback ? '系统兜底报告：未包含子 Bot 自测记录。' : '（未填写）') + (notes ? '<div class="note">备注：' + escapeHtml(notes) + '</div>' : '')),
		'<footer>本报告为离线自包含 HTML（内联样式与内联 SVG，0 外网 CDN）· 生成目录：&lt;dataRoot&gt;/supervisor-reports/</footer>',
		'</main></body></html>',
		'',
	].join('\n');
}

async function atomicWriteText(file, text) {
	await mkdir(dirname(file), { recursive: true });
	const tmp = join(dirname(file), '.' + basename(file) + '.' + randomUUID().slice(0, 8) + '.tmp');
	try {
		await writeFile(tmp, text, 'utf8');
		await renameWithRetry(tmp, file);
	} catch (e) {
		await unlink(tmp).catch(() => {});
		throw e;
	}
}

/** 把标准报告写入受控目录 <root>/<planSeg>/<taskSeg>/report.html，返回绝对路径。 */
export async function writeStandardSupervisorReport(config, plan, task, options = {}) {
	const root = supervisorReportsRootOf(config);
	const file = supervisorReportPathOf(config, plan?.id, task?.id);
	const targetDir = dirname(file);
	await mkdir(root, { recursive: true });
	const realRoot = await realpath(root);
	// L-5：逐级创建目录，每一级创建前先校验已存在祖先的 realpath 仍位于受控根目录内，阻断预置 junction/symlink 逃逸
	const relParts = relative(root, targetDir).split(sep).filter(Boolean);
	let cursor = root;
	for (const part of relParts) {
		const realCursor = await realpath(cursor);
		if (!isInside(realRoot, realCursor)) {
			throw reportError(403, '报告写入目录存在符号链接越界，拒绝写入');
		}
		cursor = join(cursor, part);
		await mkdir(cursor, { recursive: false }).catch((e) => { if (e?.code !== 'EEXIST') { throw e; } });
	}
	const realTargetDir = await realpath(targetDir);
	if (!isInside(realRoot, realTargetDir)) {
		throw reportError(403, '报告写入目录存在符号链接越界，拒绝写入');
	}
	const html = buildSupervisorReportHtml({ plan, task, content: options.content, generatedBy: options.generatedBy, generatedAt: options.generatedAt });
	await atomicWriteText(file, html);
	return file;
}

/** 子 Bot 自写报告的兜底发现：若标准路径已有合法报告则直接采用。 */
export async function findExistingReport(config, planId, taskId, registeredPath) {
	if (registeredPath) {
		const v = await validateReportFile(config, registeredPath);
		if (v.ok) { return v; }
	}
	return validateReportFile(config, supervisorReportPathOf(config, planId, taskId));
}

export { reportError as supervisorReportError };
