// @vssaros/dsh-folio — 交互特效 mockup：两阶段门禁的 HTML 生成与 token 签发。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/** RCSS 合规提示（folio-ui SKILL.md 的硬约束）。 */
export const EFFECT_RULES = [
	'只动画 transform / opacity / color / background-color / border-color / filter；不要动画 width/height/margin/padding/top/left/font-size（每帧触发布局）',
	'时间单位是秒（0.12s），不能用 ms；缓动用 RmlUi 名称（cubic-out、back-in-out…），不能用 ease/cubic-bezier',
	'同一属性不要同时带 transition 和 animation（会静默丢一个）',
	'alpha 用 #RRGGBBAA（0–255），不用 rgba() 小数；不要在重叠子元素祖先上动画 opacity',
	'层效果 box-shadow/filter/backdrop-filter/mask-image 会离屏渲染，不要放在尺寸会变的盒上',
];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(text) { return String(text ?? '').replace(/[&<>"']/g, c => ESCAPES[c]); }
export function tokenFor(pathValue, text, mtimeMs) {
	const digest = crypto.createHash('sha256').update(String(pathValue)).update('\0').update(String(text)).update('\0').update(String(mtimeMs)).digest('hex');
	return 'folio-mockup-' + digest.slice(0, 24);
}
export function effectDeclarations(effect) {
	const out = [];
	for (const [name, value] of Object.entries(effect ?? {})) {
		if (typeof value !== 'string' || !/^[a-z-]+$/.test(name)) { continue; }
		out.push({ name, value });
	}
	return out;
}
function cssValue(name, value) {
	if (name === 'transition' || name === 'animation') {
		return String(value).replace(/\b(cubic|back|elastic|bounce|linear|sine|quad|expo|circ)-(in|out|in-out)\b/gi, (_, f, d) => d === 'out' ? 'ease-out' : d === 'in' ? 'ease-in' : 'ease-in-out').replace(/\b\d+(?:\.\d+)?(ms|s)\b/g, (m, u) => u === 'ms' ? m : m);
	}
	return String(value);
}
export function previewCss(effect) {
	const rules = effectDeclarations(effect);
	const out = [];
	for (const { name, value } of rules) {
		if (name === 'animation' || name === 'transition' || name === 'transform' || name === 'opacity' || name === 'filter' || name === 'background-color' || name === 'color' || name === 'border-color') {
			out.push(`\t#preview .folio-body *, #preview > * { ${name}: ${cssValue(name, value)}; }`);
		}
	}
	return out.join('\n');
}
function cssOf(effect) {
	const rules = effectDeclarations(effect);
	if (!rules.length) { return ''; }
	return rules.map(({ name, value }) => `\t\t.demo-target { ${name}: ${value}; }`).join('\n');
}
function htmlOf({ relative, text, effect, rules, token, mtimeMs, changeNote }) {
	const body = (String(text).match(/<body[\s\S]*?>([\s\S]*)<\/body>/i) || [])[1] || '';
	const style = (String(text).match(/<style[^>]*>([\s\S]*?)<\/style>/i) || [])[1] || '';
	const effectCss = cssOf(effect);
	const previewEffectCss = previewCss(effect);
	const declarations = effectDeclarations(effect).map(({ name, value }) => `<li><code>${escapeHtml(name)}</code>: <code>${escapeHtml(value)}</code></li>`).join('');
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Folio 特效 Mockup · ${escapeHtml(relative)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#161616;color:#d8d8d8;font:13px/1.6 system-ui,sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:24px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px;color:#9cdcfe}
.meta{color:#858585;font-size:12px;margin-bottom:16px}
.bar{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 20px}
button{background:#0e639c;color:#fff;border:0;border-radius:4px;padding:7px 14px;cursor:pointer;font-size:12px}
button.ghost{background:#333}
.stage{position:relative;background:#2a2a2a;border:1px solid #3c3c3c;border-radius:6px;min-height:320px;overflow:hidden;padding:24px}
.folio-body{position:relative;transform-origin:top left}
.folio-body *{cursor:default}
.demo-target{display:inline-block;padding:8dp 16dp;background:#0e639c;color:#fff;border-radius:4px;margin:8dp;cursor:pointer}
.demo-target:hover{filter:brightness(1.15)}
#preview.pulse, #preview.pulse > *, #preview.pulse .folio-body *{animation:mock-pulse 1.2s ease-in-out infinite}
@keyframes mock-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.06);opacity:.85}}
@keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
@keyframes fade-in{from{opacity:0}to{opacity:1}}
@keyframes fade-out{from{opacity:1}to{opacity:0}}
@keyframes slide-in{from{transform:translateX(-30px);opacity:0}to{transform:none;opacity:1}}
.off #preview, .off #preview *{animation:none!important;transition:none!important;transform:none!important;opacity:1!important;filter:none!important}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.card{background:#1f1f1f;border:1px solid #3c3c3c;border-radius:6px;padding:14px}
pre{white-space:pre-wrap;word-break:break-word;font:11px/1.5 ui-monospace,monospace;color:#ce9178;max-height:260px;overflow:auto;margin:0}
code{background:#2d2d2d;padding:1px 5px;border-radius:3px;color:#dcdcaa}
ul{margin:6px 0;padding-left:20px}li{margin:2px 0}
.token{background:#252526;border:1px dashed #569cd6;padding:10px;border-radius:4px;font:12px ui-monospace,monospace;word-break:break-all;color:#9cdcfe}
.warn{color:#d7ba7d;font-size:12px}
</style></head><body><div class="wrap">
<h1>Folio 交互特效 Mockup</h1>
<div class="meta">目标：<code>${escapeHtml(relative)}</code> · 基准 mtime：<code>${escapeHtml(mtimeMs)}</code> · 改动说明：${escapeHtml(changeNote || '未填写')}</div>
<div class="bar"><button id="toggle">播放 / 暂停特效</button><button id="compare" class="ghost">改前 / 改后切换</button><button id="replay" class="ghost">重播</button></div>
<div class="cols">
<div class="card"><h2>效果预览（CSS 近似演示）</h2><div class="stage"><div class="folio-body" id="preview">${body || '<div class="demo-target">Button</div>'}</div></div></div>
<div class="card"><h2>RCSS 特效声明</h2><pre>${escapeHtml(effectCss || '(未给出特效声明)')}</pre>
<h2>逐项</h2><ul>${declarations || '<li>(无)</li>'}</ul>
<h2 class="warn">合规提示（folio-ui 技能硬约束）</h2><ul>${rules.map(r => '<li>' + escapeHtml(r) + '</li>').join('')}</ul></div>
</div>
<h2>确认凭证（同意后把此 token 交给 folio_studio 的 apply op）</h2>
<div class="token">${escapeHtml(token)}</div>
<h2>原始 RML 源码（只读）</h2><pre>${escapeHtml(text)}</pre>
<h2>原 &lt;style&gt;（只读）</h2><pre>${escapeHtml(style)}</pre>
</div><script>
(() => {
const stage = document.querySelector('.stage'), preview = document.getElementById('preview');
let playing = false, before = false;
stage.classList.add('off');
document.getElementById('toggle').textContent = '播放特效';
document.getElementById('toggle').onclick = () => { playing = !playing; stage.classList.toggle('off', !playing); preview.classList.toggle('pulse', playing); document.getElementById('toggle').textContent = playing ? '暂停特效' : '播放特效'; };
document.getElementById('replay').onclick = () => { playing = true; stage.classList.remove('off'); preview.classList.remove('pulse'); void preview.offsetWidth; preview.classList.add('pulse'); document.getElementById('toggle').textContent = '暂停特效'; };
document.getElementById('compare').onclick = () => { before = !before; stage.classList.toggle('off', before); preview.classList.toggle('pulse', !before && playing); document.getElementById('compare').textContent = before ? '显示改后' : '显示改前'; };
const s = document.createElement('style'); s.textContent = ${JSON.stringify(previewEffectCss)}; document.head.appendChild(s);
})();
</script></body></html>`;
}
export async function writeMockup({ outDir, relative, text, effect, mtimeMs, changeNote }) {
	const token = tokenFor(relative, text, mtimeMs);
	const html = htmlOf({ relative, text, effect, rules: EFFECT_RULES, token, mtimeMs, changeNote });
	await fs.mkdir(outDir, { recursive: true });
	const name = 'folio-mockup-' + token.slice('folio-mockup-'.length) + '.html';
	const file = path.join(outDir, name);
	await fs.writeFile(file, html, { encoding: 'utf8' });
	return { token, file, html, bytes: Buffer.byteLength(html, 'utf8'), rules: EFFECT_RULES };
}