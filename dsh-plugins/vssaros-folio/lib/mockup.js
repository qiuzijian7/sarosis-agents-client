// @vssaros/dsh-folio — 交互特效 mockup：两阶段门禁的 HTML 生成与 token 签发。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describeTraceSteps, playbackDemoSteps } from './operation-trace.js';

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
/** 动画表现清单：依据 folio-ui 的可动画属性与真源 keyframes.ts 的缓动名。 */
export const ANIMATION_SHOWCASE = [
	{ id: 'pulse', name: '缩放脉冲', prop: 'transform', rcss: 'animation: pulse 0.3s cubic-in-out infinite;', note: '按钮强调 / 呼吸感' },
	{ id: 'fade-in', name: '淡入', prop: 'opacity', rcss: 'animation: fade-in 0.25s cubic-out;', note: '面板出现' },
	{ id: 'fade-out', name: '淡出', prop: 'opacity', rcss: 'animation: fade-out 0.25s cubic-in;', note: '面板消失' },
	{ id: 'slide-in', name: '滑入', prop: 'transform, opacity', rcss: 'animation: slide-in 0.3s cubic-out;', note: '侧栏 / 列表进场' },
	{ id: 'scale-in', name: '放大进入', prop: 'transform, opacity', rcss: 'animation: scale-in 0.3s back-out;', note: '弹窗 / 卡片出现' },
	{ id: 'rotate', name: '旋转', prop: 'transform', rcss: 'animation: rotate 1s linear infinite;', note: '加载指示 / 循环反馈' },
	{ id: 'color-shift', name: '颜色渐变', prop: 'background-color, color', rcss: 'transition: background-color 0.2s cubic-out;', note: '状态切换 / 高亮变化' },
	{ id: 'glow', name: '亮度脉冲', prop: 'filter', rcss: 'animation: glow 0.9s cubic-in-out infinite;', note: '可用 / 激活态提示' },
	{ id: 'bounce', name: '弹跳', prop: 'transform', rcss: 'animation: bounce 0.6s back-out;', note: '点击反馈 / 提醒' },
	{ id: 'hover-transition', name: '悬停过渡', prop: 'transform', rcss: 'transition: transform 0.12s cubic-out;', note: '鼠标 / 焦点悬停' },
];

const FX_KEYFRAMES = {
	pulse: '0%,100%{transform:scale(1)}50%{transform:scale(1.12)}',
	'fade-in': 'from{opacity:0}to{opacity:1}',
	'fade-out': 'from{opacity:1}to{opacity:.15}',
	'slide-in': 'from{transform:translateX(-30px);opacity:0}to{transform:none;opacity:1}',
	'scale-in': 'from{transform:scale(.6);opacity:0}to{transform:scale(1);opacity:1}',
	rotate: '0%{transform:rotate(0)}100%{transform:rotate(360deg)}',
	'color-shift': '0%,100%{background-color:#0e639c;color:#fff}50%{background-color:#c586c0;color:#1f1f1f}',
	glow: '0%,100%{filter:brightness(1)}50%{filter:brightness(1.7)}',
	bounce: '0%,100%{transform:translateY(0)}40%{transform:translateY(-18px)}70%{transform:translateY(-6px)}',
	'hover-transition': '0%,100%{transform:scale(1)}50%{transform:scale(1.15)}',
};

/** 业界 agent 操作 web 的动画表现（调研后筛选的五类）。 */
export const AGENT_OP_SHOWCASE = [
	{ id: 'cursor', name: 'AI 光标与目标高亮', source: 'Anthropic computer use / ego-browser', note: '光标平滑移动 → 涟漪点击 → 目标元素描边定位框' },
	{ id: 'steps', name: '操作步骤流 / 进度条', source: 'Devin / OpenAI Operator', note: '读取→生成→同意→写回→验收，逐步点亮与进度推进' },
	{ id: 'diff', name: '改动前后对比 / 差异高亮', source: 'Playwright Trace Viewer', note: '改前改后并排，写入时源码差异行闪烁高亮' },
	{ id: 'replay', name: '轨迹回放 / 时间轴', source: 'Browserbase Session Replay / Playwright Trace', note: '时间轴逐帧回放，可拖动定位任意一步' },
	{ id: 'approval', name: '同意门禁可视化', source: '本工具 mockup→apply 两阶段', note: '待同意 → token 签发 → 同意徽章 → apply 执行' },
];

function agentOpHtml() {
	return AGENT_OP_SHOWCASE.map((x, i) => `<div class="op-item" data-op="${x.id}"><div class="op-head"><span class="fx-no">${String(i + 1).padStart(2, '0')}</span><b>${escapeHtml(x.name)}</b></div><div class="op-source">${escapeHtml(x.source)}</div><div class="op-note">${escapeHtml(x.note)}</div><div class="op-demo" data-demo="${x.id}"></div></div>`).join('\n');
}

function showcaseKeyframes() {
	return ANIMATION_SHOWCASE.map(({ id }) => `@keyframes fx-${id}{${FX_KEYFRAMES[id]}}`).join('\n');
}
function showcaseHtml() {
	return ANIMATION_SHOWCASE.map((fx, i) => `<div class="fx-item" data-fx="${fx.id}"><div class="fx-head"><span class="fx-no">${String(i + 1).padStart(2, '0')}</span><b>${escapeHtml(fx.name)}</b><code>${escapeHtml(fx.prop)}</code></div><div class="fx-stage"><div class="fx-box">A</div></div><pre>${escapeHtml(fx.rcss)}</pre><div class="fx-note">${escapeHtml(fx.note)}</div></div>`).join('\n');
}
function cssOf(effect) {
	const rules = effectDeclarations(effect);
	if (!rules.length) { return ''; }
	return rules.map(({ name, value }) => `\t\t.demo-target { ${name}: ${value}; }`).join('\n');
}

function agentOpDemoHtml() {
	return `<div class="op-demo-content" data-for="cursor"><div class="op-target">Start</div><div class="op-ring"></div><div class="op-cursor"></div></div>
	<div class="op-demo-content" data-for="steps"><div class="op-steps">${describeTraceSteps().map(x => '<div class="op-step">' + escapeHtml(x.label) + '</div>').join('')}</div><div class="op-progress"><div class="op-progress-fill"></div></div></div>
	<div class="op-demo-content" data-for="diff"><div class="op-diff"><pre>- width: 100dp;</pre><pre class="line-add">+ width: 240dp;</pre></div></div>
	<div class="op-demo-content" data-for="replay"><div class="op-track"><div class="op-marker"></div></div><div class="op-ticks">${playbackDemoSteps().map((x, i) => '<span>' + (i + 1) + '</span>').join('')}</div></div>
	<div class="op-demo-content" data-for="approval"><div class="op-gate"><span class="op-badge done">mockup</span>→<span class="op-badge now">token</span>→<span class="op-badge">apply</span></div></div>`;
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
.fx-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}
.fx-status{color:#9cdcfe;font:12px ui-monospace,monospace}
.fx-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.fx-item{background:#1f1f1f;border:1px solid #3c3c3c;border-radius:6px;padding:12px}
.fx-item.active{border-color:#569cd6;box-shadow:0 0 0 1px #569cd6}
.fx-head{display:flex;gap:8px;align-items:center;margin-bottom:8px}
.fx-no{background:#0e639c;color:#fff;border-radius:3px;padding:1px 6px;font:11px ui-monospace,monospace}
.fx-stage{height:70px;background:#252526;border-radius:4px;display:flex;align-items:center;justify-content:center;overflow:hidden}
.fx-box{min-width:52px;height:34px;background:#0e639c;color:#fff;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:12px}
.fx-item.active .fx-box{animation-duration:.9s;animation-iteration-count:infinite;animation-timing-function:cubic-in-out}
.fx-item.active .fx-box{animation-name:var(--fx)}
.fx-item[data-fx=pulse].active .fx-box{--fx:fx-pulse}
.fx-item[data-fx=fade-in].active .fx-box{--fx:fx-fade-in;animation-iteration-count:1;animation-duration:.5s}
.fx-item[data-fx=fade-out].active .fx-box{--fx:fx-fade-out;animation-iteration-count:1;animation-duration:.5s}
.fx-item[data-fx=slide-in].active .fx-box{--fx:fx-slide-in;animation-iteration-count:1;animation-duration:.5s}
.fx-item[data-fx=scale-in].active .fx-box{--fx:fx-scale-in;animation-iteration-count:1;animation-duration:.5s}
.fx-item[data-fx=rotate].active .fx-box{--fx:fx-rotate;animation-duration:1.4s;animation-timing-function:linear}
.fx-item[data-fx=color-shift].active .fx-box{--fx:fx-color-shift;animation-duration:1.2s}
.fx-item[data-fx=glow].active .fx-box{--fx:fx-glow;animation-duration:1.2s}
.fx-item[data-fx=bounce].active .fx-box{--fx:fx-bounce;animation-iteration-count:1;animation-duration:.7s}
.fx-item[data-fx=hover-transition].active .fx-box{--fx:fx-hover-transition;animation-duration:.9s}
.fx-item pre{margin-top:8px;color:#ce9178}
.fx-note{color:#858585;font-size:11px;margin-top:4px}
${showcaseKeyframes()}
.op-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}
.op-status{color:#9cdcfe;font:12px ui-monospace,monospace}
.op-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.op-item{background:#1f1f1f;border:1px solid #3c3c3c;border-radius:6px;padding:12px;transition:border-color .2s,box-shadow .2s}
.op-item.active{border-color:#569cd6;box-shadow:0 0 0 1px #569cd6}
.op-head{display:flex;gap:8px;align-items:center}
.op-source{color:#858585;font-size:11px;margin:4px 0}.op-note{color:#d7ba7d;font-size:11px;margin-bottom:8px}
.op-demo{position:relative;height:110px;background:#252526;border-radius:4px;overflow:hidden}
.op-cursor{position:absolute;width:12px;height:12px;border:2px solid #fff;background:#0e639c;border-radius:50%;left:12px;top:60px;transition:left .5s cubic-bezier(.2,.8,.2,1),top .5s cubic-bezier(.2,.8,.2,1);box-shadow:0 0 8px #0e639c}
.op-target{position:absolute;left:100px;top:40px;width:90px;height:32px;border-radius:4px;background:#0e639c;color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px}
.op-item[data-op=cursor].active .op-cursor{left:145px;top:55px}
.op-ring{position:absolute;left:135px;top:45px;width:30px;height:30px;border:2px solid #9cdcfe;border-radius:50%;opacity:0}
.op-item[data-op=cursor].active .op-ring{animation:op-ring .8s ease-out infinite}
@keyframes op-ring{0%{transform:scale(.4);opacity:1}100%{transform:scale(2.2);opacity:0}}
.op-steps{display:flex;gap:6px;padding:14px 8px}.op-step{flex:1;height:22px;background:#333;border-radius:3px;color:#858585;font-size:9px;display:flex;align-items:center;justify-content:center;transition:background .3s,color .3s}
.op-item[data-op=steps].active .op-step.on{background:#0e639c;color:#fff}
.op-progress{height:4px;background:#333;margin:0 8px;border-radius:2px;overflow:hidden}.op-progress-fill{height:100%;width:0;background:#9cdcfe;transition:width 1.6s linear}
.op-item[data-op=steps].active .op-progress-fill{width:100%}
.op-diff{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:10px;font:10px/1.5 ui-monospace,monospace}
.op-diff pre{margin:0;color:#9cdcfe;background:#333;padding:6px;border-radius:3px;max-height:70px}
.op-diff .line-add{background:#1e4620;color:#b5cea8}
.op-item[data-op=diff].active .line-add{animation:op-flash 1s ease-in-out infinite}
@keyframes op-flash{0%,100%{opacity:1}50%{opacity:.35}}
.op-track{height:6px;background:#333;margin:26px 10px 8px;border-radius:3px;position:relative}
.op-marker{position:absolute;top:-6px;width:10px;height:18px;background:#9cdcfe;border-radius:2px;left:0;transition:left .6s ease}
.op-item[data-op=replay].active .op-marker{animation:op-scrub 2s linear infinite}
@keyframes op-scrub{from{left:0}to{left:95%}}
.op-ticks{display:flex;justify-content:space-around;color:#858585;font:9px ui-monospace,monospace;padding:0 10px}
.op-gate{display:flex;gap:6px;align-items:center;justify-content:center;height:100%;font-size:11px}
.op-badge{padding:4px 8px;border-radius:10px;background:#333;color:#858585;transition:background .3s,color .3s}
.op-item[data-op=approval].active .op-badge.done{background:#1e4620;color:#b5cea8}
.op-item[data-op=approval].active .op-badge.now{animation:op-badge .8s ease-in-out infinite}
@keyframes op-badge{0%,100%{background:#0e639c;color:#fff}50%{background:#569cd6}}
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
<h2>agent 操作动画表现（业界借鉴 · 依次演示）</h2>
<div class="op-bar"><button id="op-play-all">▶ 依次演示五类</button><button id="op-stop" class="ghost">停止</button><span class="op-status" id="op-status">共 ${AGENT_OP_SHOWCASE.length} 类 · 等待演示</span></div>
<div class="op-grid" id="op-grid">${agentOpHtml()}</div>
<div id="op-demos">${agentOpDemoHtml()}</div>
<h2>动画表现清单（依次展示）</h2>
<div class="fx-bar"><button id="fx-play-all">▶ 依次播放全部</button><button id="fx-stop" class="ghost">停止</button><span class="fx-status" id="fx-status">共 ${ANIMATION_SHOWCASE.length} 种表现 · 等待播放</span></div>
<div class="fx-grid" id="fx-grid">${showcaseHtml()}</div>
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
const items = [...document.querySelectorAll('.fx-item')];
const status = document.getElementById('fx-status');
let fxTimer = null, fxIndex = 0;
const showFx = i => { items.forEach((el, n) => el.classList.toggle('active', n === i)); const fx = ${JSON.stringify(ANIMATION_SHOWCASE.map(x => x.name))}[i]; status.textContent = '[' + (i + 1) + '/' + items.length + '] ' + fx; };
const stopFx = () => { if (fxTimer) { clearTimeout(fxTimer); fxTimer = null; } items.forEach(el => el.classList.remove('active')); status.textContent = '已停止 · 共 ' + items.length + ' 种表现'; };
document.getElementById('fx-play-all').onclick = () => {
	stopFx(); fxIndex = 0;
	const step = () => { if (fxIndex >= items.length) { status.textContent = '播放完毕 · 共 ' + items.length + ' 种表现'; return; } showFx(fxIndex); fxIndex++; fxTimer = setTimeout(step, 1600); };
	step();
};
document.getElementById('fx-stop').onclick = stopFx;
items.forEach((el, i) => { el.onclick = () => { stopFx(); showFx(i); const box = el.querySelector('.fx-box'); box.style.animation = 'none'; void box.offsetWidth; box.style.animation = ''; }; });
const opItems = [...document.querySelectorAll('.op-item')];
const opDemos = [...document.querySelectorAll('.op-demo-content')];
for (const el of opItems) { const d = opDemos.find(x => x.dataset.for === el.dataset.op); if (d) el.querySelector('.op-demo').appendChild(d); }
const opStatus = document.getElementById('op-status');
let opTimer = null, opIndex = 0;
const showOp = i => { opItems.forEach((el, n) => el.classList.toggle('active', n === i)); const x = ${JSON.stringify(AGENT_OP_SHOWCASE.map(x => x.name))}[i]; opStatus.textContent = '[' + (i + 1) + '/' + opItems.length + '] ' + x; if (i === 1) { const ss = opItems[1].querySelectorAll('.op-step'); ss.forEach((s, n) => setTimeout(() => s.classList.add('on'), n * 260)); } };
const stopOp = () => { if (opTimer) { clearTimeout(opTimer); opTimer = null; } opItems.forEach(el => el.classList.remove('active')); opItems[1]?.querySelectorAll('.op-step').forEach(s => s.classList.remove('on')); opStatus.textContent = '已停止 · 共 ' + opItems.length + ' 类'; };
document.getElementById('op-play-all').onclick = () => {
	stopOp(); opIndex = 0;
	const tick = () => { if (opIndex >= opItems.length) { opStatus.textContent = '演示完毕 · 轨迹 ' + ${playbackDemoSteps().length} + ' 步'; return; } showOp(opIndex); opIndex++; opTimer = setTimeout(tick, 2200); };
	tick();
};
document.getElementById('op-stop').onclick = stopOp;
opItems.forEach((el, i) => { el.onclick = () => { stopOp(); showOp(i); }; });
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
