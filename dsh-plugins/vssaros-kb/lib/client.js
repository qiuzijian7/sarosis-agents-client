// @vssaros/dsh-kb —— 客户端入口（**单块**，2026-10-24 合并）。
//
// ★ 为什么把 `client.kb.js` 整段并进来（不再用子块 + require.async）：
//   真机排查结论 —— 宿主只对**入口** `<id>/client.js` 生成带 rev 的 URL；子块虽然也有
//   `client.<名>.js?rev=` 这条包内路由（装载器 CLIENT_CHUNK 正则接受），但它的 rev 取自
//   **入口文件**的 mtime/size，而浏览器对 `/plugins/**` 回的是 `immutable` 一年缓存 ⇒
//   子块一旦被缓存过，之后无论怎么改子块都对页面无影响（表现为「改了没反应」，
//   且服务端 probe 全部正常）。合并成单块后：只有入口一个 URL、rev 随它变，
//   不可能再出现"改了却没生效"。
//
// ⚠ 以后**不要再拆子块**：要加代码就往这个文件里加。
// CLIENT_BUILD_STAMP 2026-11-17：有效库校验与页面/面板当前库上报，防止陈旧 vault ID 覆盖真实库。
// CLIENT_BUILD_STAMP 2026-11-16：设置加载校验与重试、应用保存忙态与超时反馈。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（映射行改受控下拉、去掉裸 spaceId 输入框）。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（设置页 Host 不可达提示与保存拦截）。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（冲突下拉值统一为 overwrite）。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（设置页加飞书身份下拉）。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（卡片定位去重 + 幂等展开选中滚动）。
// CLIENT_BUILD_STAMP 2026-11-12：入口晚于 client.kbview.js 的改动（点总览卡片不再切空文档视图）。
// CLIENT_BUILD_STAMP 2026-11-11：入口晚于 client.kbview.js 的改动（默认总览 + 恢复上次文档）。
// CLIENT_BUILD_STAMP 2026-11-11：入口晚于 client.kbview.js 的改动（下拉恢复「+ 添加新应用」就地表单）。
// CLIENT_BUILD_STAMP 2026-11-11：入口晚于 client.kbview.js 的改动（移除 App Secret 输入框与就地新增应用入口）。
// CLIENT_BUILD_STAMP 2026-11-11：入口晚于 client.kbview.js 的改动（飞书应用改下拉，与 bot 设置页同款）。
// CLIENT_BUILD_STAMP 2026-11-02T19:20：入口晚于 client.kbview.js 的改动（主题守卫：胶囊/底栏/toast 的去写死色）。
// BUILD_STAMP 2026-10-29：入口晚于 client.kbview.js / index.js 的改动（聊天消息「导入到知识库」那批）。
// ⚠ 入口里必须先 `var module = { exports: {} };`（否则真机报 `exports is not defined`）。
// ★ touch 2026-11-02 03:11:24：chunk 改过之后必须动入口 ⇒ ?rev 才会变（守卫查 mtime）。
// ★ touch 2026-11-02 03:21:57：chunk 改过之后必须动入口 ⇒ ?rev 才会变（守卫查 mtime）。
// ★ touch 2026-11-03：chunk（client.kbview.js）改了「选中行前景」（0.5.65 浅色外观下白字叠白底）⇒ 动入口让 ?rev 变。
// ★ 2026-10-31 touch 2026-11-02 03:25:02：改动 chunk（远端抽象层 UI）之后动入口 ⇒ ?rev 跟着变，浏览器不吃旧缓存。
window.__ModuleLoader__.load({
	id: '@vssaros/dsh-kb',
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const moduleRequire = require;   // 装载器：用它 require.async 拉同包 client 子块
		const react = require('react');
		const h = react.createElement;
		const { useState, useEffect, useCallback, useRef } = react;
/*
 * ★ 2026-10-28（真机：点设置整页黑屏）：
 *   `react-dom/client` 的 require **不能在模块顶层** —— 宿主没提供这个模块 id 时会**同步抛**，
 *   整个 client.js 模块加载失败 ⇒ 页面一片空白（连左边树都没有）。
 *   ⇒ 改成**惰性 + 可失败**：拿不到就返回 null，调用方退回右栏设置（不崩页面）。
 */
let reactDomModule;
/*
 * ★ 2026-10-28（用户：设置要作为**中栏独立页签**）：
 *   正确做法是**同一个 React 根 + portal** —— 面板的根直接渲染到 bundle 给的容器里。
 *   上一版用 `react-dom/client` 另建根（两个 React 根、甚至两份 React）⇒ 渲染期抛错会把
 *   整页卸载（真机黑屏）。portal 不会：它只是"渲染到别处的节点"，错误边界照样生效。
 */
let reactDomPortalModule;
function ensureCreatePortal() {
	if (reactDomPortalModule === undefined) {
		try { reactDomPortalModule = require('react-dom'); }
		catch (e) { reactDomPortalModule = null; console.warn('[kb-workbench] react-dom 不可用，设置退回右栏', e); }
	}
	return reactDomPortalModule && typeof reactDomPortalModule.createPortal === 'function'
		? reactDomPortalModule.createPortal : null;
}
function ensureReactDom() {
	if (reactDomModule === undefined) {
		try { reactDomModule = require('react-dom/client'); }
		catch (e) { reactDomModule = null; console.warn('[kb-workbench] react-dom/client 不可用，富设置退回右栏', e); }
	}
	return reactDomModule && typeof reactDomModule.createRoot === 'function' ? reactDomModule : null;
}

		const API = '/x/kb/api';
		/** 「笔记」区（可写区）的目录名 —— 与后端 `NOTES_DIR` 同值（`lib/core/kb.js`）。 */
		const NOTES_NAME = '知识库列表';
		// ⚠ 描述符要与清单 `vssaros.workbench` **逐字段一致**：宿主快照直接取这里的 description / icon，
		//   **不回落到清单** ⇒ 漏写就是"注册表里那一项说明是空的" ✗（2026-10-22 审计发现本包就漏了 description）。
		const DESCRIPTOR = {
			title: '知识库',
			description: '本地资料库：检索、导入、整理与关系图谱。',
			repository: 'vssaros:kb',
			icon: 'codicon:book',
			customFrame: true,
		};

		async function getJson(path) {
			const res = await fetch(API + path, { cache: 'no-store', credentials: 'same-origin' });
			const body = await res.json().catch(() => ({}));
			if (!res.ok || body.ok === false) { throw new Error(body.error || ('HTTP ' + res.status)); }
			return body;
		}

		/**
		 * 写动作（第二刀）：建笔记 / 建目录 / 重命名 / 删除。
		 *
		 * ⚠ 全部走**后端现成的**那几条路由（`/api/new` `/api/rename` `/api/delete`）——
		 *   它们已经有「只在**笔记**区内动」「名字非法字符拒」「文件锁 + 派生刷新」这些围栏 ✓ ⇒
		 *   前端**不重写**一遍校验（重写就是两份围栏，迟早不一致 ✗）。
		 */
		async function postJson(path, payload) {
			const res = await fetch(API + path, {
				method: 'POST',
				headers: { 'content-type': 'application/json; charset=utf-8' },
				body: JSON.stringify(payload),
				credentials: 'same-origin',
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok || body.ok === false) { throw new Error(body.error || ('HTTP ' + res.status)); }
			return body;
		}

		/** 目录树（折叠状态由父组件持有；点文件 = 打开正文；点**笔记区**目录 = 设为新建目标）。 */
		/** 目录下的文件总数（IDE sideview 的行尾计数口径：递归数文件，不数目录）。 */
		const countIn = (node) => (node && node.isDirectory
			? (node.children || []).reduce((n, child) => n + countIn(child), 0)
			: 1);
		/** 文件大小（>10KB 只留整 KB，避免行尾太长）。 */
		const sizeText = (bytes) => {
			if (typeof bytes !== 'number' || !Number.isFinite(bytes)) { return ''; }
			if (bytes >= 10240) { return Math.round(bytes / 1024) + ' KB'; }
			if (bytes >= 1024) { return (bytes / 1024).toFixed(1) + ' KB'; }
			return bytes + ' B';
		};
		/** 按扩展名给图标（sideview 那套：md 文档 / 图片 / 其它附件）。 */
		const iconOf = (name) => {
			const n = String(name || '').toLowerCase();
			if (/\.(md|markdown|txt)$/.test(n)) { return '📄'; }
			if (/\.(png|jpe?g|gif|webp|svg|bmp)$/.test(n)) { return '🖼️'; }
			if (/\.(mp4|mov|webm|mkv)$/.test(n)) { return '🎬'; }
			if (/\.(pdf)$/.test(n)) { return '📕'; }
			if (/\.(json|ya?ml|js|ts|css|html|py)$/.test(n)) { return '📜'; }
			return '📎';
		};

		// ★ 2026-10-24：删掉了 legacy `KbPanel`（约 342 行）与它专用的 `TreeNodes`。
		//   它只服务于早期「工作台表面」，现在面板走 `KbWorkbenchPanel`（挂 kbSideview 同一份 bundle）
		//   ⇒ 那条路径再无入口，留着只会让人误以为还有第二套 UI（本仓为双实现付过代价）。

		const STYLE_ID = 'vssaros-kb-workbench-layout';
		// ★ 2026-10-22（工作台 UI 统一，方案稿 §6.19）：**通用视觉交给共享层**（宿主注入的 `wb-*`），
		//   这里只留知识库特有的东西：文件树行、检索命中行、正文列、新建/重命名的输入行。
		// ⚠ 原来写的 `--dsw-alias-border-l2` / `-label-link` / `-font-family-monospace` / `-state-focus-primary`
		//   **都不存在** ⇒ 一律回落硬编码兜底 ⇒ 从没跟随过主题 ✗（迁移时统一换成真实令牌 / `--wb-*`）。
		const CSS = `
.wb-kbt .wb-field-row input { flex:1 1 auto; min-width:0; }
.kbt-search { display:flex; gap:var(--wb-s1); align-items:center; }
.kbt-treewrap, .kbt-hits { flex:1 1 auto; min-height:0; overflow:auto; display:flex; flex-direction:column; gap:var(--wb-s2); }
.kbt-section { display:flex; flex-direction:column; gap:3px; }
.kbt-row { display:flex; align-items:center; gap:var(--wb-s1); font-size:var(--wb-f-sm); padding:1px var(--wb-s1); border-radius:var(--wb-r-sm); cursor:pointer; min-width:0; }
.kbt-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.kbt-file.is-current { background: var(--dsw-alias-interactive-bg-active, rgba(0,127,212,.14)); }
.kbt-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.kbt-name.is-target { color: var(--dsw-alias-brand-primary, #007fd4); font-weight:600; }
.kbt-hit { padding:var(--wb-s1) 6px; border-radius:var(--wb-r-sm); cursor:pointer; min-width:0; }
.kbt-hit:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.kbt-hit-t { font-size:var(--wb-f-sm); font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.kbt-hit-s { font-size:var(--wb-f-xs); color: var(--dsw-alias-label-tertiary, rgba(230,230,230,.65)); line-height:1.4; }
.kbt-doc { display:flex; flex-direction:column; gap:var(--wb-s2); min-width:0; }
.kbt-new { padding:var(--wb-s1) 0 3px; border-bottom:1px dashed var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.kbt-new select, .kbt-new input, .kbt-rename input { padding:3px 8px; border-radius:var(--wb-r-sm); border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3)); background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; font: inherit; font-size:var(--wb-f-xs); }
.kbt-new input { flex:1 1 90px; min-width:70px; }
.kbt-rename { display:flex; gap:var(--wb-s1); align-items:center; padding:var(--wb-s1) 0; }
.kbt-rename input { flex:1 1 auto; min-width:120px; border-color: var(--dsw-alias-brand-primary, rgba(0,127,212,.6)); }
.wb-kbt .wb-toolbar button, .wb-kbt .wb-field-row button, .wb-kbt .wb-acts button { padding:2px 10px; border-radius:var(--wb-r-pill); font-size:var(--wb-f-xs); font-family:inherit; cursor:pointer; border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3)); background: transparent; color: inherit; }
.wb-kbt .wb-toolbar button:hover, .wb-kbt .wb-field-row button:hover, .wb-kbt .wb-acts button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.14)); }
.wb-kbt button:disabled { opacity:.5; cursor:default; }
.kbt-target { font-size:var(--wb-f-xs); color: var(--dsw-alias-label-tertiary, rgba(230,230,230,.6)); font-family: var(--wb-mono); }
/* 会话产物自动入库回执：聊天卡片（整卡可点 ⇒ 打开知识库工作台里的那篇笔记，不开独立网页） */
.vssKbArchiveCards { display:flex; flex-direction:column; gap:6px; margin:6px 0 2px; }
.vssKbArchiveCard {
	display:flex; align-items:center; gap:8px; width:100%; text-align:left; cursor:pointer;
	padding:8px 10px; border-radius:10px; font:inherit; color:inherit;
	border:.5px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28));
	background:var(--dsw-alias-bg-layer-1, rgba(128,128,128,.06));
	transition:background-color .12s;
}
.vssKbArchiveCard:hover { background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.14)); }
.vssKbArchiveCard:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary, #4c9aff); outline-offset:1px; }
.vssKbArchiveCardGlyph { flex:0 0 auto; opacity:.75; }
.vssKbArchiveCardTitle { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; }
.vssKbArchiveCardOpen { flex:0 0 auto; font-size:11px; color:var(--dsw-alias-brand-text, #4c9aff); }
.vssKbArchiveStatus { font-size:12px; color:var(--dsw-alias-label-tertiary, rgba(128,128,128,.9)); }
`;

		/**
		 * ★★ 2026-10-24：工作台里**直接承载新版 React 侧栏页**（`/x/kb/sideview`，与 IDE 侧栏同一份 bundle）。
		 *
		 * 根因（为什么之前怎么改 `/x/kb/` 路由都不生效）：本包满足 `hasWorkbenchClient`（清单有
		 * `vssaros.workbench` + `exports['./client']` + `dsh.client.inject` 含 `@vssaros/dsh-workbenches`）⇒
		 * IDE 编辑区打开知识库时建的是 **'workbench' 视图**（`dshPluginPageEditorPane.ts:157/171`）——
		 * 它加载 dsh 客户端根路径 `/` 并挂**本文件注册的组件**，**根本不请求 `/x/kb/`** ✗。
		 * ⇒ 换视图只能从这里换：注册的组件改成 iframe 承载 `/x/kb/sideview`。
		 *
		 * 为什么用 iframe 而不是直接执行 `kbSideview.js`：那个 bundle 在顶层读 `window.__KB_SIDEVIEW_DATA__`
		 *   并 `createRoot` 到自己的根节点 —— 直接塞进 dsh 客户端会污染全局、和宿主 React 抢根 ✗。
		 *   iframe 同源（同一个 host、同一份 cookie），天然隔离 ✓。
		 * 降级：探测 `/x/kb/sideview` 失败（老 host / 路由缺失）⇒ 回落到下面的旧版 `KbPanel`，不白屏 ✓。
		 */
		/**
		 * ★★ 2026-10-24：**工作台面板**（与小红书工作台同一路线：宿主 React 树槽位 + props 注入）。
		 *
		 * 与旧 `KbPanel` 的区别：这里不自己实现 UI，而是把 `/x/kb/web/kbSideview.js` 这份
		 * **与 IDE 侧栏完全相同的 bundle** 挂到左栏（`window.__KB_SIDEVIEW_MOUNT__`），
		 * 右栏由本组件做正文预览 —— 因为工作台面板拿不到 IDE 编辑器。
		 *
		 * 数据：`/x/kb/api/page` + `/x/kb/api/graph`（与 `sync-kb-sideview.mjs` 同一套映射）。
		 * 交互：打开（读正文）/ 搜索（BM25）。写操作暂不在此开放（面板没有宿主对话框能力）。
		 */
		/**
		 * 关系图谱（面板内 canvas 渲染，2026-10-24）。
		 *
		 * 数据：`GET /x/kb/api/graph` —— 节点 id 是**库内相对路径**、边是 `{source,target}`。
		 * 力学常数与 `lib/graphPage.js` 的默认值一致（弹簧目标 = 两圆直径 + 40、单帧位移钳制 6、
		 * 中心力 0.012、速度衰减 0.9）。那个文件是**独立页脚本**，本组件拿不到它的作用域
		 * ⇒ 同一组常数在两处维护，改动时请一起改（已在两边注释里互相指认）。
		 */
		/**
		 * 图谱力学参数（**与 lib/shared/graphPhysics.js 同值**）。
		 * 本文件是单块客户端 chunk（拆子块会踩 immutable 缓存，见文件头），不能 import ⇒
		 * 保留一份常量，由 `scripts/check-kb-graph-physics.mjs` 逐项对账；不一致时守卫报红。
		 * 面板侧只用得到下面这几个（斥力/弹簧的公式与独立页不同，故不共享）。
		 */
		const KB_GRAPH_PHYS = { center: 0.012, damping: 0.9, minDist: 12, nodeRadius: 5, springPadding: 40, settleTicks: 260 };
		function KbGraph({ onClose, onOpen, vaultDir, vaultId }) {
			const wrapRef = react.useRef(null);
			const canvasRef = react.useRef(null);
			const [phase, setPhase] = useState('loading');
			const [error, setError] = useState('');
			const graphRef = react.useRef({ nodes: [], edges: [] });
			/** 「适应视图」按钮要调画布内的 fit（画布逻辑在 effect 里，用 ref 暴露出来） */
			const fitRef = react.useRef(null);

			useEffect(() => {
				let alive = true;
				const vid = String((vaultId && vaultId()) || '');
				fetch('/x/kb/api/graph?refresh=1' + (vid ? '&vault=' + encodeURIComponent(vid) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!alive) { return; }
						if (!b || b.ok === false) { setPhase('error'); setError(String((b && b.error) || '读取图谱失败')); return; }
						const nodes = (b.nodes || []).map((n, i) => Object.assign({}, n, {
							x: Math.cos(i * 2.399963) * 160,
							y: Math.sin(i * 2.399963) * 160,
							vx: 0,
							vy: 0,
						}));
						const byId = new Map(nodes.map((n) => [n.id, n]));
						const edges = (b.edges || [])
							.map((e) => ({ s: byId.get(e.source), t: byId.get(e.target) }))
							.filter((e) => e.s && e.t);
						graphRef.current = { nodes, edges };
						setPhase('ready');
					})
					.catch((e) => { if (alive) { setPhase('error'); setError(String((e && e.message) || e)); } });
				return () => { alive = false; };
			}, []);

			useEffect(() => {
				if (phase !== 'ready') { return; }
				const canvas = canvasRef.current;
				const wrap = wrapRef.current;
				if (!canvas || !wrap) { return; }
				const ctx = canvas.getContext('2d');
				const R = KB_GRAPH_PHYS.nodeRadius;
				/** 常驻标签的度数门槛：只有枢纽节点才一直显示名字（其余靠悬停） */
				const HUB_DEGREE = 8;
				const view = { s: 0.8, x: 0, y: 0 };          // 缩放 + 平移（初始 0.8，先看到全貌）
				const pointer = { down: false, moved: false, lx: 0, ly: 0 };
				const hover = { node: null };
				let raf = 0;
				let ticks = 0;
				const dpr = () => window.devicePixelRatio || 1;
				const sizeOf = () => ({ w: wrap.clientWidth || 600, h: wrap.clientHeight || 400 });

				function resize() {
					const { w, h } = sizeOf();
					canvas.width = Math.round(w * dpr());
					canvas.height = Math.round(h * dpr());
					ctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
					draw();
				}

				/** 屏幕坐标 → 图坐标（命中测试与悬停都要反变换） */
				function toGraph(mx, my) {
					return { x: (mx - view.x) / view.s, y: (my - view.y) / view.s };
				}

				/** 适应视图：按节点包围盒算缩放与居中，并做上下限保护 */
				function fit() {
					const { nodes } = graphRef.current;
					const { w, h } = sizeOf();
					if (!nodes.length) { return; }
					let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
					for (const n of nodes) {
						if (n.x < minX) { minX = n.x; }
						if (n.y < minY) { minY = n.y; }
						if (n.x > maxX) { maxX = n.x; }
						if (n.y > maxY) { maxY = n.y; }
					}
					const pad = 40;
					const gw = Math.max(1, maxX - minX);
					const gh = Math.max(1, maxY - minY);
					const s = Math.min((w - pad * 2) / gw, (h - pad * 2) / gh);
					// 缩放保护：太小看不清、太大反而丢掉整体
					view.s = Math.max(0.45, Math.min(1.4, s));
					view.x = w / 2 - ((minX + maxX) / 2) * view.s;
					view.y = h / 2 - ((minY + maxY) / 2) * view.s;
					draw();
				}

				function draw() {
					const { w, h } = sizeOf();
					const { nodes, edges } = graphRef.current;
					ctx.clearRect(0, 0, w, h);
					ctx.save();
					ctx.translate(view.x, view.y);
					ctx.scale(view.s, view.s);

					ctx.strokeStyle = 'rgba(127,127,127,.32)';
					ctx.lineWidth = 1 / view.s;
					ctx.beginPath();
					for (const e of edges) { ctx.moveTo(e.s.x, e.s.y); ctx.lineTo(e.t.x, e.t.y); }
					ctx.stroke();

					const hv = hover.node;
					for (const n of nodes) {
						const isHover = hv === n;
						const isHub = (n.degree || 0) >= HUB_DEGREE;
						ctx.beginPath();
						ctx.arc(n.x, n.y, isHover ? R + 2 : R, 0, Math.PI * 2);
						ctx.fillStyle = isHover
							? '#ffffff'
							: (String(n.id).indexOf('/库/') >= 0 ? '#dcb67a' : '#3794ff');
						ctx.fill();
						if (isHover || isHub) {
							const label = String(n.id).split('/').pop().replace(/\.md$/i, '');
							ctx.font = (isHover ? '12px' : '11px') + ' sans-serif';
							ctx.fillStyle = isHover ? '#ffffff' : 'rgba(200,200,200,.8)';
							ctx.fillText(label, n.x + R + 4, n.y + 4);
						}
					}
					ctx.restore();
				}

				function step() {
					const { w, h } = sizeOf();
					const cx = w / 2;
					const cy = h / 2;
					const { nodes, edges } = graphRef.current;
					// 力学在**图坐标**里跑（与缩放无关）⇒ 以画布中心反算的图中心为准
					const gcx = (cx - view.x) / view.s;
					const gcy = (cy - view.y) / view.s;
					for (let i = 0; i < nodes.length; i++) {
						const a2 = nodes[i];
						for (let j = i + 1; j < nodes.length; j++) {
							const b2 = nodes[j];
							let dx = b2.x - a2.x;
							let dy = b2.y - a2.y;
							let d2 = dx * dx + dy * dy;
							if (d2 < KB_GRAPH_PHYS.minDist * KB_GRAPH_PHYS.minDist) {
								d2 = KB_GRAPH_PHYS.minDist * KB_GRAPH_PHYS.minDist;
								dx = ((i % 7) - 3) || 1;
								dy = ((j % 5) - 2) || 1;
							}
							const d = Math.sqrt(d2);
							const f = 900 / d2;
							a2.vx -= (dx / d) * f * 4; a2.vy -= (dy / d) * f * 4;
							b2.vx += (dx / d) * f * 4; b2.vy += (dy / d) * f * 4;
						}
					}
					for (const e of edges) {
						const dx = e.t.x - e.s.x;
						const dy = e.t.y - e.s.y;
						const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
						const want = R * 2 + KB_GRAPH_PHYS.springPadding;
						const f = (d - want) * 0.02;
						const ux = dx / d;
						const uy = dy / d;
						e.s.vx += ux * f; e.s.vy += uy * f;
						e.t.vx -= ux * f; e.t.vy -= uy * f;
					}
					for (const n of nodes) {
						n.vx += (gcx - n.x) * KB_GRAPH_PHYS.center;
						n.vy += (gcy - n.y) * KB_GRAPH_PHYS.center;
						n.vx *= KB_GRAPH_PHYS.damping;
						n.vy *= KB_GRAPH_PHYS.damping;
						const sp = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
						if (sp > 6) { n.vx = (n.vx / sp) * 6; n.vy = (n.vy / sp) * 6; }
						n.x += n.vx;
						n.y += n.vy;
					}
					draw();
					ticks += 1;
					if (ticks < KB_GRAPH_PHYS.settleTicks) {
						raf = requestAnimationFrame(step);
					} else {
						fit();            // 收敛后自动适应一次（用户仍可手动缩放/拖动）
					}
				}

				/** 命中最接近的节点（半径 9px，按屏幕像素算，缩小时也好点） */
				function hitTest(mx, my) {
					const g = toGraph(mx, my);
					let best = null;
					let bestD = 1e9;
					for (const n of graphRef.current.nodes) {
						const dx = n.x - g.x;
						const dy = n.y - g.y;
						const d = dx * dx + dy * dy;
						if (d < 81 && d < bestD) { bestD = d; best = n; }
					}
					return best;
				}

				const onWheel = (ev) => {
					ev.preventDefault();
					const rect = canvas.getBoundingClientRect();
					const mx = ev.clientX - rect.left;
					const my = ev.clientY - rect.top;
					const before = toGraph(mx, my);
					const factor = ev.deltaY > 0 ? 0.9 : 1.1;
					view.s = Math.max(0.25, Math.min(3, view.s * factor));
					// 以鼠标位置为中心缩放：保证指针下的图坐标不动
					view.x = mx - before.x * view.s;
					view.y = my - before.y * view.s;
					draw();
				};

				const onDown = (ev) => {
					pointer.down = true;
					pointer.moved = false;
					pointer.lx = ev.clientX;
					pointer.ly = ev.clientY;
				};
				const onMove = (ev) => {
					const rect = canvas.getBoundingClientRect();
					const mx = ev.clientX - rect.left;
					const my = ev.clientY - rect.top;
					if (pointer.down) {
						const dx = ev.clientX - pointer.lx;
						const dy = ev.clientY - pointer.ly;
						if (Math.abs(dx) + Math.abs(dy) > 3) { pointer.moved = true; }
						view.x += dx;
						view.y += dy;
						pointer.lx = ev.clientX;
						pointer.ly = ev.clientY;
						draw();
						return;
					}
					const hit = hitTest(mx, my);
					if (hit !== hover.node) {
						hover.node = hit;
						canvas.style.cursor = hit ? 'pointer' : 'default';
						draw();
					}
				};
				const onUp = () => { pointer.down = false; };
				const onLeave = () => { pointer.down = false; hover.node = null; draw(); };
				const onClick = (ev) => {
					if (pointer.moved) { return; }        // 拖动结束不算点击
					const rect = canvas.getBoundingClientRect();
					const hit = hitTest(ev.clientX - rect.left, ev.clientY - rect.top);
					if (!hit) { return; }
					const base = String(vaultDir() || '').replace(/\\/g, '/').replace(new RegExp('/+$'), '');
					onOpen(base ? base + '/' + hit.id : String(hit.id));
				};

				resize();
				let ro = null;
				try { ro = new ResizeObserver(resize); ro.observe(wrap); } catch { /* 老内核 */ }
				fitRef.current = fit;
				raf = requestAnimationFrame(step);
				canvas.addEventListener('wheel', onWheel, { passive: false });
				canvas.addEventListener('mousedown', onDown);
				canvas.addEventListener('mousemove', onMove);
				canvas.addEventListener('mouseup', onUp);
				canvas.addEventListener('mouseleave', onLeave);
				canvas.addEventListener('click', onClick);
				return () => {
					cancelAnimationFrame(raf);
					fitRef.current = null;
					if (ro) { ro.disconnect(); }
					canvas.removeEventListener('wheel', onWheel);
					canvas.removeEventListener('mousedown', onDown);
					canvas.removeEventListener('mousemove', onMove);
					canvas.removeEventListener('mouseup', onUp);
					canvas.removeEventListener('mouseleave', onLeave);
					canvas.removeEventListener('click', onClick);
				};
			}, [phase, onOpen, vaultDir]);

			const bar = h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, height: 32, padding: '0 10px', borderBottom: '1px solid rgba(127,127,127,.25)', flex: '0 0 auto' } },
				h('button', { type: 'button', onClick: onClose, style: { height: 22, padding: '0 10px', fontSize: 11.5, cursor: 'pointer', borderRadius: 3, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)' } }, '← 返回笔记'),
				h('span', { style: { fontSize: 12, opacity: 0.7 } }, '关系图谱'),
				h('span', { style: { marginLeft: 'auto', fontSize: 11, opacity: 0.6 } },
					graphRef.current.nodes.length + ' 节点 / ' + graphRef.current.edges.length + ' 边'));

			if (phase === 'error') {
				return h('div', { 'data-kb-workbench': 'graph', style: { display: 'flex', flexDirection: 'column', height: '100%' } },
					bar, h('div', { style: { padding: 16, opacity: 0.8 } }, '图谱加载失败：' + error));
			}
			return h('div', { 'data-kb-workbench': 'graph', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
				bar,
				h('div', { ref: wrapRef, style: { flex: '1 1 auto', minHeight: 0, position: 'relative' } },
					h('canvas', { ref: canvasRef, 'data-kb-graph-canvas': '1', style: { display: 'block', width: '100%', height: '100%' } }),
					phase === 'loading' ? h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: 12, opacity: 0.6 } }, '正在读取图谱…') : null));
		}

		/**
		 * 知识库设置（dsh 侧**二级页面**，2026-10-24）。
		 *
		 * 为什么是整页而不是弹窗：IDE 侧点 ⚙ 会开一个独立 editor pane（`kbSettingsEditorPane`），
		 * 窗口侧没有 editor 区 ⇒ 用「整页替换 + ← 返回」当等价物，两边的**信息层级**才对得上。
		 *
		 * 内容照 IDE 五节裁剪：只保留 dsh 侧真能生效的（目录 / 构建方式 / 飞书 / 状态）；
		 * 系统选目录、Embedding provider、全局索引这些属于宿主，不在这里假装。
		 */
		/**
		 * 导图（.canvas）在面板内**只读渲染**（2026-10-25）。
		 *
		 * 为什么自己做：IDE 侧「思维导图」是**在编辑器里打开** .canvas；
		 * dsh 面板没有编辑器，`/api/mindmap` 只回文件路径 ⇒ 在面板里等于打不开。
		 * 这里把 .canvas 的 nodes/edges 画成静态图：矩形 + 折行文本 + 连线，
		 * 点带 source.file 的节点可跳回对应笔记。
		 *
		 * 不做物理模拟（图谱那套在 550 节点上没必要），只做「适应视图」的等比缩放。
		 */

		/*
 * ★ 2026-10-28（真机：点设置后**整页黑屏**）：
 *   React 18 里，纯渲染期抛错且**没有错误边界**时，React 会卸载**整棵**根树。
 *   本面板的根就是整页（左侧树、中栏、右栏都由它承载）⇒ 一处抛错 = 整页空白，
 *   连"哪一行出错"都看不到。
 *
 *   这个边界做两件事：
 *     ① 把错误**限制在**出问题的那一块（其余 UI 照常可用）；
 *     ② 把 message + stack 显示出来 —— 用户截图就能定位，不必再靠日志反推。
 */
class KbPanelBoundary extends react.Component {
	constructor(props) {
		super(props);
		this.state = { err: null };
	}
	static getDerivedStateFromError(err) {
		return { err: err };
	}
	componentDidCatch(err, info) {
		// 同时打进控制台（宿主会转发到主进程日志）
		console.error('[kb-workbench] 渲染异常（已隔离）', err, info);
	}
	render() {
		if (!this.state.err) { return this.props.children; }
		const e = this.state.err;
		return h('div', {
			style: {
				padding: 16, color: '#e06c75', fontFamily: 'var(--vssaros-font-mono, monospace)',
				fontSize: 12, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflow: 'auto', height: '100%',
			},
		}, '知识库面板这一块渲染出错了（其余部分仍可用）：\n\n'
			+ String((e && e.stack) || (e && e.message) || e));
	}
}

function validArchiveSettings(settings) {
	return Boolean(settings && typeof settings.enabled === 'boolean'
		&& Number.isSafeInteger(settings.revision) && settings.revision >= 0
		&& Number.isSafeInteger(settings.changedAt) && settings.changedAt >= 0
		&& ((typeof settings.vaultId === 'string' && settings.vaultId && typeof settings.category === 'string' && settings.category)
			|| (!settings.enabled && settings.vaultId === null && settings.category === null)));
}

function validArchiveTargets(targets) {
	return Array.isArray(targets) && targets.every(item => item && typeof item.vaultId === 'string' && item.vaultId
		&& (item.name === undefined || typeof item.name === 'string')
		&& Array.isArray(item.categories) && item.categories.every(category => typeof category === 'string' && category));
}

// Match the settings copy in the standalone kbSideview.
const archiveText = {
	title: "会话产物自动入库",
	description: "仅归档启用后明确交付的文件和标记为最终交付的文本。只保存在本地，不同步飞书，也不补录历史。",
	toggle: "启用自动入库",
	vault: "目标知识库",
	category: "目标分类",
	chooseVault: "选择已有知识库",
	chooseCategory: "选择已有分类",
	unavailable: name => "{0}（不可用）".replace('{0}', () => name),
	noTargets: "没有可选分类。请先在知识库创建分类，再重新读取设置。",
	invalidTarget: "所选目标已不可用。请选择仍存在的目标，或关闭自动入库。",
	enabled: "已启用",
	disabled: "未启用",
	unknown: "尚未读取设置",
	loading: "正在读取…",
	saving: "正在保存…",
	save: "保存",
	reload: "重新读取设置",
	saved: "已保存。",
	offline: "当前离线，无法保存。",
	loadFailed: "无法读取自动入库设置。请检查知识库 Host 或登录状态后重试。",
	saveFailed: "无法确认保存结果。请重新读取设置后再试。",
	conflict: "设置已在其他页面更新。请重新读取设置后再试。",
	targetChanged: "知识库或分类已变更。请重新读取设置后选择有效目标。",
};

function KbSessionArchiveSettings({ sec, heading, row, btn }) {
	const [settings, setSettings] = useState(null);
	const [draft, setDraft] = useState(null);
	const [targets, setTargets] = useState([]);
	const [phase, setPhase] = useState('loading');
	const [error, setError] = useState('');
	const [saved, setSaved] = useState(false);
	const [online, setOnline] = useState(() => navigator.onLine);
	const request = useRef(null);

	const exchange = useCallback(async payload => {
		if (request.current) { return; }
		if (!navigator.onLine) { setPhase(null); return; }
		const controller = new AbortController();
		request.current = controller;
		setPhase(payload ? 'saving' : 'loading');
		setSaved(false);
		try {
			const response = await fetch('/x/kb/api/session-archive-settings', {
				credentials: 'same-origin',
				signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
				...(payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : {}),
			});
			const body = await response.json();
			if (controller.signal.aborted) { return; }
			if (payload && body?.ok === false && body.code === 'stale_revision') { setError(archiveText.conflict); return; }
			if (payload && body?.ok === false && body.code === 'invalid_target') { setError(archiveText.targetChanged); return; }
			if (!response.ok || body?.ok !== true || !validArchiveSettings(body.settings) || (!payload && !validArchiveTargets(body.targets))) {
				setError(payload ? archiveText.saveFailed : archiveText.loadFailed);
				return;
			}
			setSettings(body.settings);
			const { enabled, vaultId, category } = body.settings;
			setDraft({ enabled, vaultId, category });
			if (!payload && body.targets) { setTargets(body.targets); }
			setError('');
			setSaved(Boolean(payload));
		} catch {
			if (!controller.signal.aborted) { setError(payload ? archiveText.saveFailed : archiveText.loadFailed); }
		} finally {
			if (request.current === controller) { request.current = null; setPhase(null); }
		}
	}, []);

	useEffect(() => {
		const updateOnline = () => setOnline(navigator.onLine);
		window.addEventListener('online', updateOnline);
		window.addEventListener('offline', updateOnline);
		void exchange();
		return () => {
			window.removeEventListener('online', updateOnline);
			window.removeEventListener('offline', updateOnline);
			request.current?.abort();
			request.current = null;
		};
	}, [exchange]);

	const target = targets.find(item => item.vaultId === draft?.vaultId);
	const categories = target?.categories ?? [];
	const categoryValid = Boolean(draft?.category && categories.includes(draft.category));
	const sameTarget = draft?.vaultId === settings?.vaultId && draft?.category === settings?.category;
	const editable = Boolean(settings && draft && online && !phase && !error);
	const canSave = Boolean(editable && settings && draft && (categoryValid || (!draft.enabled && sameTarget)) && (draft.enabled !== settings.enabled || !sameTarget));
	const staleTarget = Boolean((draft?.vaultId && !target) || (draft?.category && !categoryValid));
	const hasTargets = targets.some(item => item.categories.length > 0);
	const patch = (changes) => {
		setDraft(current => current ? { ...current, ...changes } : current);
		setSaved(false);
	};
	const save = async () => {
		if (canSave && settings && draft) { await exchange({ ...draft, expectedRevision: settings.revision }); }
	};

	const selectStyle = { minWidth: 0, width: '100%', padding: '4px 7px', color: 'inherit', background: 'var(--dsw-alias-bg-layer-1, var(--vscode-input-background, transparent))', border: '1px solid var(--dsw-alias-border-l2, var(--vscode-input-border, currentColor))', borderRadius: 4 };
	const status = settings ? (settings.enabled ? archiveText.enabled : archiveText.disabled) : archiveText.unknown;
	const labelStyle = { flex: '1 1 160px', minWidth: 0 };
	return h('section', { 'data-kb-session-archive-settings': '1', style: sec },
		h('h2', { style: heading }, archiveText.title),
		h('p', { style: { opacity: .75, margin: '0 0 8px' } }, archiveText.description),
		h('label', { style: row },
			h('input', { type: 'checkbox', checked: draft?.enabled ?? false, disabled: !editable, onChange: e => patch({ enabled: e.target.checked }) }),
			archiveText.toggle),
		h('div', { style: { ...row, flexWrap: 'wrap' } },
			h('label', { style: labelStyle }, archiveText.vault,
				h('select', { 'data-kb-archive-vault': '1', value: draft?.vaultId ?? '', disabled: !editable || !hasTargets, style: selectStyle,
					onChange: e => patch({ vaultId: e.target.value || null, category: null }) },
					h('option', { value: '', disabled: true }, archiveText.chooseVault),
					draft?.vaultId && !target ? h('option', { value: draft.vaultId, disabled: true }, archiveText.unavailable(draft.vaultId)) : null,
					targets.map(item => h('option', { key: item.vaultId, value: item.vaultId, disabled: !item.categories.length }, item.name || item.vaultId)))),
			h('label', { style: labelStyle }, archiveText.category,
				h('select', { 'data-kb-archive-category': '1', value: draft?.category ?? '', disabled: !editable || !categories.length, style: selectStyle,
					onChange: e => patch({ category: e.target.value || null }) },
					h('option', { value: '', disabled: true }, archiveText.chooseCategory),
					draft?.category && !categoryValid ? h('option', { value: draft.category, disabled: true }, archiveText.unavailable(draft.category)) : null,
					categories.map(category => h('option', { key: category, value: category }, category))))),
		!online || error ? h('p', { role: 'alert' }, !online ? archiveText.offline : error) : null,
		settings && (staleTarget || !hasTargets) ? h('p', null, staleTarget ? archiveText.invalidTarget : archiveText.noTargets) : null,
		h('div', { style: { ...row, flexWrap: 'wrap' } },
			h('button', { 'data-kb-archive-save': '1', type: 'button', disabled: !canSave, onClick: () => void save(), style: btn }, phase === 'saving' ? archiveText.saving : archiveText.save),
			h('button', { 'data-kb-archive-reload': '1', type: 'button', disabled: Boolean(phase) || !online, onClick: () => void exchange(), style: btn }, phase === 'loading' ? archiveText.loading : archiveText.reload),
			h('span', { 'data-kb-archive-status': '1', role: 'status' }, status),
			saved ? h('span', { role: 'status' }, archiveText.saved) : null));
}

function KbSettingsPage({ onClose, onSwitchVault, onAddVault, vaultRef, auto }) {
			/**
			 * ★★ 2026-10-24（真机：工作台「知识库」渲染时出错 · `c is not defined`）：
			 *   本组件在 3 处引用 `c.line` / `c.fgFaint`，但作用域里**从来没有 c**
			 *   （那是另一个组件里的常量）⇒ 一旦点开 ⚙ 就抛错，宿主错误边界把整个面板换成
			 *   「渲染时出错」。之前没暴露是因为设置页一直是死代码（从未被渲染）。
			 *   ⇒ 设置页自带一份**最小色板**，与面板同口径走 CSS 变量。
			 */
			const c = {
				line: 'rgba(127,127,127,.35)',
				fgFaint: 'var(--dsw-alias-label-secondary, var(--vscode-descriptionForeground, #9d9d9d))',
			};
			const [settings, setSettings] = useState(null);
			/** ★ 2026-11-12：GET 失败必须可见，且禁止拿空配置全量 POST（会清空真设置） */
			const [loadError, setLoadError] = useState('');
			const [settingsLoading, setSettingsLoading] = useState(true);
			const [appSaving, setAppSaving] = useState(false);
			const appSavingRef = useRef(false);
			async function requestKbSettings(init = {}, timeoutMs = 60_000) {
				const controller = new AbortController();
				let timer;
				const pending = (async () => {
					const response = await fetch('/x/kb/api/kb-settings', { ...init, credentials: 'same-origin', signal: controller.signal });
					const body = await response.json().catch(() => { throw new Error('Host 返回的设置响应不是 JSON（HTTP ' + response.status + '），请检查登录状态后重试'); });
					if (!response.ok || body?.ok !== true) { throw new Error(String(body?.error?.message || body?.error || ('设置请求失败（HTTP ' + response.status + '）'))); }
					if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) { throw new Error('Host 未返回有效设置，未确认保存成功，请重新读取设置'); }
					return body;
				})();
				try {
					return await Promise.race([pending, new Promise((_, reject) => {
						timer = setTimeout(() => {
							reject(new Error('设置请求超时，无法确认是否已保存；请重新读取设置核对后再重试'));
							controller.abort();
						}, timeoutMs);
					})]);
				} finally { clearTimeout(timer); }
			}
			/** 与 TSX 侧 describeFetchError 同款文案（守卫钉住一致） */
			const describeFetchError = (e) => {
				const raw = String((e && e.message) || e || '');
				return /failed to fetch|networkerror|load failed|net::/i.test(raw)
					? '无法连接知识库 Host（/x/kb/api 请求失败）。请确认 VsSaros Host 正在运行；若提示「登录已失效」，先重新登录再重试。'
					: raw;
			};
			/**
			 * ★ 2026-10-25：从**笔记区标题行**的「体检 / 审核 / 去重」按钮跳进来时，
			 *   自动跑对应动作并滚到该区块。
			 *   为什么不是各做一个独立 pane：这三件事的结果都是**一段报告**，
			 *   分三个页面会让"同一个设置页"变成四份重复布局。
			 */
			const autoRan = react.useRef('');
			useEffect(() => {
				if (!auto || autoRan.current === auto) { return; }
				autoRan.current = auto;
				if (auto === 'review') { loadReview(); }
				else if (auto === 'dedupe') { runDedupe(); }
				else if (auto === 'health') { runHealth(); }
				try {
					const el = document.querySelector('[data-kb-sec="' + auto + '"]');
					if (el && el.scrollIntoView) { el.scrollIntoView({ block: 'start' }); }
				} catch { /* 滚动失败不影响功能 */ }
			}, [auto]);
			const [stats, setStats] = useState(null);
			const [busy, setBusy] = useState(false);
			const [out, setOut] = useState('');
			/** 新建：**文件夹路径**（文件夹名即库名，不再单独取名） */
			const [createPath, setCreatePath] = useState('');
			const [attachPath, setAttachPath] = useState('');
			/** 目录映射的三个输入框（本地笔记子目录 / 飞书 spaceId / 知识库名） */
			const [mapDir, setMapDir] = useState('');
			const [mapSpace, setMapSpace] = useState('');
			const [mapName, setMapName] = useState('');
			/** 飞书 CLI 状态（版本/错误）与知识库列表 —— 对齐 IDE 的「重新检测」「刷新知识库列表」 */
			const [cli, setCli] = useState(null);
			const [spaces, setSpaces] = useState([]);
			const [cliBusy, setCliBusy] = useState(false);
			/** CLI 路径草稿（保存到设置里的 feishu.cliPath；留空 = 走 PATH） */
			const [cliPathDraft, setCliPathDraft] = useState('');
			/**
			 * ★ 2026-11-11（用户裁决）：默认**不出现 App Secret 输入框**；只有选中下拉里的
			 *   「+ 添加新应用」才就地展开 App ID / App Secret / 名称表单（与 bot 设置页同款）。
			 *   选已有应用时密钥由 Host 内部从应用凭据池镜像，前端不接触明文。
			 */
			const [appIdDraft, setAppIdDraft] = useState('');
			const [hasAppSecret, setHasAppSecret] = useState(false);
			/** ★ 下拉与 bot 设置页同源（/x/kb/api/feishu-apps 掩码列表） */
			const [apps, setApps] = useState([]);
			/** 「+ 添加新应用」的就地表单草稿；保存成功后立即清空 */
			const [newAppId, setNewAppId] = useState('');
			const [newAppSecret, setNewAppSecret] = useState('');
			const [newAppName, setNewAppName] = useState('');
			/** 目录 / 知识库两个自定义下拉的开关（原生 datalist 在 Electron 里滚不动也选不了） */
			const [dirMenu, setDirMenu] = useState(false);
			const [spaceMenu, setSpaceMenu] = useState(false);
			/** 拉取知识库列表的结果反馈（"点按钮没反应"就是因为原先没有任何可见结果） */
			const [spacesMsg, setSpacesMsg] = useState('');
			/** 体检报告（只读）：孤立 / 断链 / 无标签 / 空目录 / 同名 */
			const [health, setHealth] = useState(null);
			const [healthBusy, setHealthBusy] = useState(false);
			/** 定时同步状态（下次运行 / 上次结果），来自 `/api/feishu-schedule` */
			const [schedule, setSchedule] = useState(null);
			/** 重建索引状态（上次时间 / 篇数 / 是否支持向量） */
			const [reindex, setReindex] = useState(null);
			/** 查重结果（文本摘要；只报告不修改） */
			const [dedupe, setDedupe] = useState('');
			/** 审核清单（状态存在笔记 frontmatter 的 review 键） */
			const [review, setReview] = useState(null);
			const [reviewBusy, setReviewBusy] = useState(false);
			const [dedupeBusy, setDedupeBusy] = useState(false);
			const [reindexBusy, setReindexBusy] = useState(false);

			/** ★ 与 bot 设置页同源的飞书应用掩码列表；失败保持空数组（下拉仍有默认项） */
			const loadApps = () => fetch('/x/kb/api/feishu-apps', { credentials: 'same-origin' })
				.then((r) => r.json())
				.then((b) => { if (b && b.ok && Array.isArray(b.apps)) { setApps(b.apps); } })
				.catch(() => { /* 读不到就保持空，页面照常可用 */ });

			const loadSettings = (isAlive = () => true) => {
				setSettingsLoading(true);
				return requestKbSettings({}, 15_000).then((b) => {
					if (!isAlive()) { return; }
					setSettings(b.settings);
					setLoadError('');
					setAppIdDraft(String((b.settings && b.settings.feishu && b.settings.feishu.appId) || ''));
					setHasAppSecret(Boolean(b.settings && b.settings.feishu && b.settings.feishu.hasAppSecret));
				}).catch((e) => {
					if (isAlive()) { setSettings(null); setLoadError(describeFetchError(e)); }
				}).finally(() => { if (isAlive()) { setSettingsLoading(false); } });
			};

			useEffect(() => {
				let alive = true;
				void loadSettings(() => alive);
				void loadApps();
				const want = vaultRef && vaultRef.current && vaultRef.current.id;
				fetch('/x/kb/api/view-data' + (want ? '?vault=' + encodeURIComponent(want) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => { if (alive && b && b.ok) { setStats(b.data); } })
					.catch(() => { /* 同上 */ });
				return () => { alive = false; };
			}, []);

			const save = (patch) => {
				if (loadError) { setSpacesMsg('设置未读取成功，已阻止保存（避免覆盖现有配置）：' + loadError); return; }
				if (!settings || settingsLoading || appSavingRef.current) { return; }
				const next = Object.assign({}, settings, patch);
				setSettings(next);
				requestKbSettings({
					method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next),
				}).catch((e) => setSpacesMsg('保存设置失败：' + describeFetchError(e)));
			};
			const patchFeishu = (k, v) => {
				const f = Object.assign({}, (settings && settings.feishu) || {}, { [k]: v });
				save({ feishu: f });
			};
			/**
			 * ★ 2026-11-11：选已有应用 ⇒ 只提交 appId（密钥由 Host 内部镜像）；
			 *   选「+ 添加新应用」⇒ 就地表单的 App ID / App Secret / 名称一并提交，
			 *   后端写凭据库 + 建 lark-cli profile + 登记进下拉清单。
			 */
			const saveApp = () => {
				const isNew = appIdDraft === '__new__';
				const chosen = isNew ? String(newAppId || '').trim() : String(appIdDraft || '').trim();
				if (loadError) { setSpacesMsg('设置未读取成功，已阻止保存应用（避免覆盖现有配置）：' + loadError); return; }
				if (!settings || settingsLoading || appSavingRef.current) { return; }
				if (chosen && !/^cli_[A-Za-z0-9]+$/.test(chosen)) { setSpacesMsg('App ID 形态不对：应为 cli_ 开头的字母数字'); return; }
				if (isNew && (!chosen || !String(newAppSecret || '').trim())) {
					setSpacesMsg('新增应用需要填 App ID 和 App Secret（App Secret 只进凭据库，不回显）');
					return;
				}
				appSavingRef.current = true;
				setAppSaving(true);
				setSpacesMsg('正在保存飞书应用并检查 lark-cli profile…');
				const f = Object.assign({}, (settings && settings.feishu) || {}, { appId: chosen });
				if (isNew) {
					f.appSecret = String(newAppSecret || '').trim();
					f.newApp = { appId: chosen, name: String(newAppName || '').trim() };
				}
				const payload = Object.assign({}, settings || {}, { feishu: f });
				requestKbSettings({
					method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
				}).then((b) => {
					setSettings(b.settings);
					setHasAppSecret(Boolean(b.settings && b.settings.feishu && b.settings.feishu.hasAppSecret));
					setAppIdDraft(chosen);
					if (isNew) { setNewAppId(''); setNewAppSecret(''); setNewAppName(''); }
					void loadApps();   // 与 bot 页 reload() 同款：新应用登记后刷新即出现在下拉里
					setSpacesMsg((b.note ? String(b.note) + '\n' : '') + '飞书应用已保存：' + (chosen || '默认应用'));
				}).catch((e) => setSpacesMsg('保存飞书应用失败：' + describeFetchError(e))).finally(() => {
					appSavingRef.current = false;
					setAppSaving(false);
				});
			};
			/**
			 * ★ 2026-11-11（用户截图）：下拉里必须有「+ 添加新应用」入口（与 bot 设置页同款）。
			 *   选中后才就地展开密钥表单 ⇒ 常态无 App Secret 输入框。
			 */
			const appOptions = [{ value: '', label: '默认应用', disabled: false }].concat(
				apps.filter((a) => !a.isDefault).map((a) => ({
					value: String(a.appId || ''), disabled: !a.hasSecret,
					label: (a.name ? String(a.name) + ' · ' : '') + String(a.appId || '') + (a.hasSecret ? '' : '（缺 App Secret）'),
				}))
			).concat([{ value: '__new__', label: '+ 添加新应用（App ID / App Secret）', disabled: false }]);
			/** 与 bot 页 `B.input` 同款令牌化样式（不再是 height:24 + radius:4 + rgba 边框） */
			const appSelectStyle = {
				flex: '1 1 200px', minWidth: 170, width: '100%', boxSizing: 'border-box',
				font: 'inherit', fontSize: 11.5, padding: '4px 7px', borderRadius: 6,
				border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
				background: 'var(--dsw-alias-bg-layer-1, transparent)', color: 'inherit', outline: 'none',
			};

			/** 检测 lark-cli（版本 or 缺失原因） */
			const checkCli = () => {
				setCliBusy(true);
				// 带上设置里的 CLI 路径（装在非标准位置 / npm 的 .cmd shim 时必填）
				const q = String((settings && settings.feishu && settings.feishu.cliPath) || '').trim();
				fetch('/x/kb/api/feishu-cli' + (q ? ('?cli=' + encodeURIComponent(q)) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => setCli(b || { ok: false, error: '无响应' }))
					.catch((e) => setCli({ ok: false, error: String((e && e.message) || e) }))
					.then(() => setCliBusy(false));
			};
			/** 升级 lark-cli（IDE 的「⬆️ 升级 lark-cli」） */
			const upgradeCli = () => {
				if (!window.confirm('在后台执行 lark-cli update，可能需要一会儿。继续？')) { return; }
				setCliBusy(true);
				setOut('升级 lark-cli …');
				fetch('/x/kb/api/feishu-cli', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ action: 'upgrade' }),
				}).then((r) => r.json())
					.then((b) => { setOut((b && b.output) || (b && b.error) || '(无输出)'); })
					.catch((e) => setOut(String((e && e.message) || e)))
					.then(() => { setCliBusy(false); checkCli(); });
			};
			/** 拉飞书知识库列表（映射右侧下拉的数据源） */
			const loadSpaces = () => {
				setCliBusy(true);
				setSpacesMsg('正在拉取…');
				fetch('/x/kb/api/feishu-spaces', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						const list = (b && b.ok && Array.isArray(b.spaces)) ? b.spaces : [];
						setSpaces(list);
						if (b && b.ok) {
							if (list.length) {
								setSpacesMsg('✓ ' + list.length + ' 个知识库');
								setSpaceMenu(true);   // 拉到就直接展开，省一次点击
							} else {
								setSpacesMsg('✓ 已连接，但没有可见的知识库');
							}
						} else {
							// ★ 2026-11-10：后端给的是解析过的可读文案（缺 scope / 申请入口 / log_id），
							//   不再是原始 JSON ⇒ 压平换行后多给一点长度，别把关键对策截没了 ✗。
							const why = String((b && b.error) || '未知原因').replace(/\s+/g, ' ').trim();
							setSpacesMsg('✗ ' + why.slice(0, 260) + (why.length > 260 ? '…' : ''));
						}
					})
					.catch((e) => setSpacesMsg('✗ ' + String((e && e.message) || e).slice(0, 160)))
					.then(() => setCliBusy(false));
			};
			/** 读取上次同步日志（落盘 `.kb-feishu-sync.log`） */
			const loadLog = () => {
				fetch('/x/kb/api/feishu-log?lines=200', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!b || b.ok === false) { window.alert('读取日志失败：' + String((b && b.error) || '未知原因')); return; }
						setOut((b.lines || []).join('\n') || '（还没有同步日志）');
					})
					.catch((e) => window.alert('读取日志失败：' + String((e && e.message) || e)));
			};

			/** 运行体检（只读，不改任何文件） */
			/** 运行体检（只读）：结果拼成多行文本，直接丢给一个 <pre> 样式的块 */
			const runHealth = () => {
				setHealthBusy(true);
				const v = String((vaultRef && vaultRef.current && vaultRef.current.id) || '');
				fetch('/x/kb/api/health' + (v ? ('?vault=' + encodeURIComponent(v)) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!b || b.ok === false) { window.alert('体检失败：' + String((b && b.error) || '未知原因')); return; }
						// 存**对象**：报告与"清理空目录"按钮都要用计数
						setHealth(b.report || {});
					})
					.catch((e) => window.alert('体检失败：' + String((e && e.message) || e)))
					.then(() => setHealthBusy(false));
			};

			/** 把体检报告拼成多行文本（单块 <pre> 渲染，避免深层嵌套的 h(...)） */
			const healthTextOf = (r) => {
				if (!r) { return ''; }
				const NL = String.fromCharCode(10);
				const out = [];
				out.push('笔记 ' + r.total + ' · 图谱节点 ' + r.nodes + ' · 边 ' + r.edges);
				out.push('孤立 ' + r.orphanCount + ' · 断链 ' + r.brokenCount + ' · 无标签 ' + r.noTagCount
					+ ' · 空目录 ' + r.emptyDirCount + ' · 同名 ' + r.dupNameCount);
				if (r.brokenCount) {
					out.push('');
					out.push('断链（前 8）：');
					for (const x of (r.broken || []).slice(0, 8)) { out.push('  ' + String(x.from).split('/').pop() + '  →  ' + x.target); }
				}
				if (r.orphanCount) {
					out.push('');
					out.push('孤立笔记（无入链无出链，前 8）：');
					for (const x of (r.orphans || []).slice(0, 8)) { out.push('  ' + String(x).split('/').pop()); }
				}
				if (r.emptyDirCount) {
					out.push('');
					out.push('空目录（前 8）：');
					for (const x of (r.emptyDirs || []).slice(0, 8)) { out.push('  ' + String(x)); }
				}
				return out.join(NL);
			};

			/** 清理空目录（低风险写操作：非递归删除，非空目录会失败而不是连带删内容） */
			const cleanupEmptyDirs = () => {
				const n = (health && health.emptyDirCount) || 0;
				if (!n) { return; }
				if (!window.confirm('将删除 ' + n + ' 个空目录（不含任何文件）。继续？')) { return; }
				setHealthBusy(true);
				const v = String((vaultRef && vaultRef.current && vaultRef.current.id) || '');
				fetch('/x/kb/api/health/cleanup', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ vault: v }),
				}).then((r) => r.json()).then((b) => {
					if (!b || b.ok === false) { window.alert('清理失败：' + String((b && b.error) || '未知原因')); return; }
					setOut('已删除 ' + b.deletedCount + ' 个空目录' + (b.skippedCount ? ('，跳过 ' + b.skippedCount + ' 个') : '')
						+ (b.deleted && b.deleted.length ? (String.fromCharCode(10) + b.deleted.join(String.fromCharCode(10))) : ''));
					runHealth();
				}).catch((e) => window.alert('清理失败：' + String((e && e.message) || e)))
					.then(() => setHealthBusy(false));
			};

			/** 修一条断链：只替换 `[[目标` 前缀（别名与 #段落 原样保留），服务端会先备份 */
			const fixBrokenLink = (x) => {
				if (!x || !x.suggest) { return; }
				const NL = String.fromCharCode(10);
				if (!window.confirm('把 [[ ' + x.target + ' ]] 改成 [[ ' + x.suggest + ' ]] ？' + NL + NL + '只改这一处前缀，别名与段落引用保留；改前会自动备份。')) { return; }
				setHealthBusy(true);
				fetch('/x/kb/api/health/fix-link', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ uri: x.fromAbs, target: x.target, replacement: x.suggest }),
				}).then((r) => r.json()).then((b) => {
					if (!b || b.ok === false) { window.alert('修复失败：' + String((b && b.error) || '未知原因')); return; }
					setOut('已修复 ' + b.replaced + ' 处断链：' + x.target + ' → ' + x.suggest);
					runHealth();
				}).catch((e) => window.alert('修复失败：' + String((e && e.message) || e)))
					.then(() => setHealthBusy(false));
			};

			/** 拉取定时同步状态（设置页显示"下次运行"，避免用户以为开关没生效） */
			const loadSchedule = () => {
				fetch('/x/kb/api/feishu-schedule', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => { if (b && b.ok) { setSchedule(b); } })
					.catch(() => { /* 状态读不到不影响其它功能 */ });
			};

			/** 把状态压成一句人话（不显示原始时间戳） */
			const scheduleText = () => {
				const hm = (ms) => { const d = new Date(ms); const p2 = (n) => (n < 10 ? '0' + n : String(n)); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
				if (!schedule) { return '（点「刷新状态」查看）'; }
				if (!schedule.enabled) { return '飞书同步未启用'; }
				if (!schedule.schedule) { return '已启用同步，但未开启定时'; }
				const parts = [];
				if (schedule.running) { parts.push('正在运行'); }
				if (schedule.nextRunAt) { parts.push('下次 ' + hm(schedule.nextRunAt)); }
				if (schedule.lastRunAt) { parts.push('上次 ' + hm(schedule.lastRunAt) + (schedule.lastCode === 0 ? ' 成功' : (schedule.lastCode === null ? ' 失败' : ' code=' + schedule.lastCode))); }
				return '每 ' + schedule.everyMinutes + ' 分钟 · ' + parts.join(' · ');
			};

			// 进页面拉一次状态（与设置一起）
			useEffect(() => { loadSchedule(); }, []);

			/** 读重建索引状态 */
			const loadReindex = () => {
				fetch('/x/kb/api/reindex', { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => { if (b && b.ok) { setReindex(b); } })
					.catch(() => { /* 状态读不到不影响其它功能 */ });
			};

			/** 重建内核索引（纯本地计算；向量索引 dsh 侧不支持，如实标注） */
			const runReindex = () => {
				if (!window.confirm('将重建当前库的索引缓存（.kb/kernel.json）。这不会修改你的笔记，只需几秒。继续？')) { return; }
				setReindexBusy(true);
				setOut('重建索引中…');
				const v = String((vaultRef && vaultRef.current && vaultRef.current.id) || '');
				fetch('/x/kb/api/reindex' + (v ? ('?vault=' + encodeURIComponent(v)) : ''), { method: 'POST', credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!b || b.ok === false) { setOut('重建失败：' + String((b && b.error) || '未知原因')); return; }
						setOut('索引已重建：' + b.docs + ' 篇 · ' + (b.kernelFile || '.kb/kernel.json'));
						loadReindex();
					})
					.catch((e) => setOut('重建失败：' + String((e && e.message) || e)))
					.then(() => setReindexBusy(false));
			};

			// 进页面拉一次（与设置、定时状态一起）
			useEffect(() => { loadReindex(); }, []);

			/** 查重（只检测）：完全重复 + 近似重复候选对 */
			const runDedupe = () => {
				setDedupeBusy(true);
				setDedupe('正在比对…');
				const v = String((vaultRef && vaultRef.current && vaultRef.current.id) || '');
				fetch('/x/kb/api/dedupe' + (v ? ('?vault=' + encodeURIComponent(v)) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!b || b.ok === false) { setDedupe('查重失败：' + String((b && b.error) || '未知原因')); return; }
						const NL = String.fromCharCode(10);
						const out = [];
						out.push('已扫描 ' + b.scanned + ' 篇 · 完全重复 ' + b.exactCount + ' 组 · 近似重复 ' + b.pairCount + ' 对（阈值 ' + b.threshold + '）');
						if (b.exactCount) {
							out.push('');
							out.push('完全重复（内容逐字相同）：');
							for (const list of (b.exact || []).slice(0, 8)) { out.push('  ' + list.map((x) => String(x).split('/').pop()).join('  =  ')); }
						}
						if (b.pairCount) {
							out.push('');
							out.push('近似重复（前 10 对）：');
							for (const x of (b.pairs || []).slice(0, 10)) {
								out.push('  ' + Math.round(x.similarity * 100) + '%  ' + String(x.a).split('/').pop() + '  ↔  ' + String(x.b).split('/').pop());
							}
						}
						if (!b.exactCount && !b.pairCount) { out.push(''); out.push('没有发现重复（这通常是好事）'); }
						out.push('');
						out.push('（只报告，不修改任何文件 —— 合并/删除请自行决定）');
						setDedupe(out.join(NL));
					})
					.catch((e) => setDedupe('查重失败：' + String((e && e.message) || e)))
					.then(() => setDedupeBusy(false));
			};

			/** 拉未审清单 */
			const loadReview = () => {
				setReviewBusy(true);
				const v = String((vaultRef && vaultRef.current && vaultRef.current.id) || '');
				fetch('/x/kb/api/review' + (v ? ('?vault=' + encodeURIComponent(v)) : ''), { credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => {
						if (!b || b.ok === false) { window.alert('读取审核清单失败：' + String((b && b.error) || '未知原因')); return; }
						setReview(b);
					})
					.catch((e) => window.alert('读取审核清单失败：' + String((e && e.message) || e)))
					.then(() => setReviewBusy(false));
			};

			/** 单篇标记通过 / 驳回（只改 frontmatter 的 review/reviewedAt，改前备份） */
			const markReview = (row, status) => {
				if (!row || !row.abs) { return; }
				const label = status === 'approved' ? '通过' : (status === 'rejected' ? '驳回' : '重置为未审');
				if (!window.confirm('把《' + String(row.rel).split('/').pop() + '》标记为「' + label + '」？' + String.fromCharCode(10) + String.fromCharCode(10) + '只写 frontmatter 的 review / reviewedAt，改前自动备份。')) { return; }
				setReviewBusy(true);
				fetch('/x/kb/api/review/mark', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ uri: row.abs, status: status }),
				}).then((r) => r.json()).then((b) => {
					if (!b || b.ok === false) { window.alert('标记失败：' + String((b && b.error) || '未知原因')); return; }
					setOut('已标记「' + label + '」：' + String(row.rel).split('/').pop());
					loadReview();
				}).catch((e) => window.alert('标记失败：' + String((e && e.message) || e)))
					.then(() => setReviewBusy(false));
			};

			/** 审核状态一句话 */
			const reviewText = () => {
				if (!review) { return '尚未扫描（状态存在笔记 frontmatter 的 review 键：approved / rejected）'; }
				return '共 ' + review.total + ' 篇 · 已审 ' + review.approvedCount + ' · 未审 ' + review.unreviewedCount + ' · 驳回 ' + (review.rejectedCount || 0);
			};

			const runSync = (label, dry) => {
				setBusy(true);
				setOut(label + ' …');
				fetch('/x/kb/api/feishu-sync' + (dry ? '?dry=1' : ''), { method: 'POST', credentials: 'same-origin' })
					.then((r) => r.json())
					.then((b) => { setOut((b && b.output) || (b && b.error) || '(无输出)'); })
					.catch((e) => setOut(String((e && e.message) || e)))
					.then(() => setBusy(false));
			};

			// 设置加载后同步一次草稿（避免"已保存但输入框是空的"）
			useEffect(() => {
				setCliPathDraft(String((settings && settings.feishu && settings.feishu.cliPath) || ''));
			}, [settings]);

			// 进页面就检测一次 CLI（不阻塞渲染；失败只体现在状态行）
			useEffect(() => { checkCli(); }, []);

			const vaults = (stats && stats.vaults) || [];
			/** 已配置的目录映射（来自设置文件） */
			const feishuCfg = (settings && settings.feishu) || {};
			const maps = Array.isArray(feishuCfg.mappings) ? feishuCfg.mappings : [];
			/** 「笔记」区里的子目录（相对库根，形如 笔记/01_学习/AI）——映射的左侧就是它们 */
			const vaultDirOf = (stats && ((stats.vaults || []).find((v) => v.id === stats.activeVaultId) || {}).dir) || '';
			const relOf = (abs) => {
				const a = String(abs || '').replace(/\\/g, '/');
				const b = String(vaultDirOf || '').replace(/\\/g, '/').replace(new RegExp('/+$'), '');
				return b && a.indexOf(b) === 0 ? a.slice(b.length).replace(new RegExp('^/+'), '') : a;
			};
			const folders = [];
			const walkDirs = (nodes) => { for (const n of nodes || []) { if (n && n.isFolder) { folders.push(relOf(n.path)); walkDirs(n.children); } } };
			walkDirs(stats && stats.tree);
			const cur = vaults.find((v) => v.id === (stats && stats.activeVaultId)) || vaults[0];
			const row = { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', fontSize: 12 };
			/** 下拉面板（绝对定位、可滚动、最高 240px） */
			const menuBox = { position: 'absolute', left: 0, right: 0, top: 26, zIndex: 60, maxHeight: 240, overflow: 'auto', background: 'var(--dsw-alias-bg-layer-2, var(--vscode-menu-background, #252526))', border: '1px solid rgba(127,127,127,.4)', borderRadius: 4, boxShadow: '0 8px 24px rgba(0,0,0,.45)' };
			const menuItem = { padding: '4px 8px', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
			const btn = { height: 24, padding: '0 10px', fontSize: 11.5, cursor: 'pointer', borderRadius: 4, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)' };
			const sec = { borderTop: '1px solid rgba(127,127,127,.25)', padding: '12px 16px' };
			const h2 = { fontSize: 12.5, fontWeight: 600, margin: '0 0 8px', opacity: .95 };

			return h('div', { 'data-kb-settings-page': '1', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
				h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 10px', borderBottom: '1px solid rgba(127,127,127,.25)', flex: '0 0 auto' } },
					h('button', { type: 'button', onClick: onClose, style: btn }, '← 返回知识库'),
					h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, '知识库设置'),
					h('span', { style: { marginLeft: 'auto', fontSize: 10.5, opacity: .55 } }, '窗口模式 · ' + (settings ? '已加载' : '读取中'))),
				h('div', { style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' } },

					h(KbSessionArchiveSettings, { sec, heading: h2, row, btn }),

					// 📁 知识库目录
					h('div', { style: sec },
						h('div', { style: h2 }, '📁 知识库目录'),
						h('div', { style: { fontSize: 11.5, opacity: .75, marginBottom: 6 } }, cur ? (cur.name + '  ·  ' + (cur.dir || '')) : '（未连接）'),
						h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
							vaults.map((v) => h('button', {
								key: v.id, type: 'button',
								onClick: () => { onSwitchVault(v.id); onClose(); },
								style: Object.assign({}, btn, v.id === (stats && stats.activeVaultId) ? { background: 'rgba(127,127,127,.2)' } : {}),
							}, v.name + ' ' + v.count))),
						h('div', { style: row },
							h('input', { value: createPath, placeholder: '新建知识库的文件夹绝对路径，如 E:\\Notes\\MyVault', onChange: (e) => setCreatePath(e.target.value), style: { flex: 1, height: 24, padding: '0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
							h('button', { type: 'button', style: btn, onClick: () => { if (createPath.trim()) { onAddVault('create', createPath.trim()); onClose(); } } }, '＋ 新建知识库')),
						// ★ 文件夹名即库名：不再让用户另取名字，避免"显示名与目录名对不上"
						h('div', { style: { fontSize: 10.5, opacity: .6, marginLeft: 2 } }, '文件夹不存在会自动创建（并补 笔记/ 与 库/ 子目录）；新建后**文件夹名就是知识库名字**。'),
						h('div', { style: row },
							h('input', { value: attachPath, placeholder: '已有文件夹绝对路径，如 E:\\MyNotes', onChange: (e) => setAttachPath(e.target.value), style: { flex: 1, height: 24, padding: '0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
							h('button', { type: 'button', style: btn, onClick: () => { if (attachPath.trim()) { onAddVault('attach', attachPath.trim()); onClose(); } } }, '＋ 本地载入'))),

					// ⚙️ 构建方式
					h('div', { style: sec },
						h('div', { style: h2 }, '⚙️ 构建方式'),
						h('label', { style: row },
							h('input', { type: 'checkbox', checked: !!(settings && settings.agenticBuild), onChange: (e) => save({ agenticBuild: e.target.checked }) }),
							h('span', null, 'Agentic 构建（知识库专家 Agent：技能注入 + 工具，质量更高但更慢）')),
						h('div', { style: { fontSize: 11, opacity: .6, marginLeft: 22 } }, '关闭后走纯直连 LLM 管线（更快更省，无工具能力）')),

					// 🧬 索引（对应 IDE 的 Embedding / 重建索引；向量部分如实标注不支持）
					h('div', { style: sec, 'data-kb-sec': 'reindex' },
						h('div', { style: h2 }, '🧬 索引'),
						h('div', { style: { fontSize: 11.5, lineHeight: 1.8, opacity: .85 } },
							h('div', null, '内核缓存（.kb/kernel.json）：' + (reindex && reindex.lastAt
								? ('上次重建 ' + new Date(reindex.lastAt).toLocaleString() + ' · ' + reindex.lastDocs + ' 篇')
								: '尚未在 dsh 侧重建')),
							h('div', { style: { opacity: .6 } }, '向量索引（embedding）需要 IDE 侧的 provider 配置，dsh 侧不支持重建')),
						h('div', { style: row },
							h('button', { type: 'button', style: btn, disabled: reindexBusy, onClick: () => runReindex() }, reindexBusy ? '重建中…' : '🔄 重建索引'),
							h('button', { type: 'button', style: btn, onClick: () => { void loadReindex(); } }, '刷新状态'))),

					// 📤 飞书同步
					h('div', { style: sec, 'data-kb-sec': 'feishu' },
						h('div', { style: h2 }, '📤 飞书同步'),
						// ★ 2026-11-12：Host 不可达时明确告知并禁止保存，避免默认值伪装 + 空配置覆盖
						loadError ? h('div', { 'data-kb-settings-offline': '1', role: 'alert',
							style: { fontSize: 11, lineHeight: 1.5, marginBottom: 8, padding: '6px 8px', borderRadius: 4,
								background: 'rgba(220,80,70,.12)', border: '1px solid rgba(220,80,70,.55)' } },
							loadError + '  设置未加载，已暂时禁止保存。',
							h('button', { type: 'button', style: btn, disabled: settingsLoading || appSaving, onClick: () => void loadSettings() }, '重新读取设置')) : null,
						settingsLoading ? h('div', { role: 'status' }, '正在读取设置…') : null,
						h('label', { style: row },
							h('input', { type: 'checkbox', checked: !!(settings && settings.feishu && settings.feishu.enabled), onChange: (e) => patchFeishu('enabled', e.target.checked) }),
							h('span', null, '启用飞书同步'),
							h('input', { type: 'checkbox', checked: !!(settings && settings.feishu && settings.feishu.schedule), onChange: (e) => patchFeishu('schedule', e.target.checked) }),
							h('span', null, '允许定时同步')),
						// 定时间隔 + 运行状态（后台每 60s 醒一次，按这里的分钟数判断是否到期）
						h('div', { style: row },
							h('span', null, '定时间隔(分钟)'),
							h('input', {
								type: 'number', min: 5, max: 1440,
								value: String((settings && settings.feishu && settings.feishu.scheduleMinutes) || 60),
								onChange: (e) => patchFeishu('scheduleMinutes', Math.max(5, Math.min(1440, Number(e.target.value) || 60))),
								style: { width: 76, height: 24, padding: '0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 },
							}),
							h('span', { style: { flex: 1, minWidth: 0, fontSize: 10.5, opacity: .75, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: scheduleText() }, scheduleText()),
							h('button', { type: 'button', style: btn, onClick: () => { void loadSchedule(); } }, '刷新状态')),
						// ★ 2026-11-11：飞书应用下拉（与 bot 设置页同款）+「+ 添加新应用」就地表单
						h('div', { style: row },
							h('span', null, '飞书应用'),
							h('select', {
								'data-vssaros-kb-app-select': '1', value: appIdDraft, style: appSelectStyle,
								disabled: settingsLoading || !settings || appSaving,
								onChange: (e) => setAppIdDraft(e.target.value),
							}, appOptions.map((o) => h('option', { key: o.value, value: o.value, disabled: o.disabled }, o.label))),
							h('button', { type: 'button', style: btn, disabled: settingsLoading || !settings || appSaving, onClick: saveApp },
								appSaving ? '保存中…' : (appIdDraft === '__new__' ? '保存并新增应用' : '保存应用')),
							h('button', { type: 'button', style: btn, disabled: settingsLoading || appSaving,
								onClick: () => { void loadApps(); void loadSettings(); } }, '刷新')),
						// 只有选「+ 添加新应用」才展开密钥表单 ⇒ 常态看不到 App Secret 输入框
						appIdDraft === '__new__' ? h('div', { style: Object.assign({}, row, { paddingLeft: 64, marginTop: 4 }) },
							h('input', { value: newAppId, placeholder: 'App ID，如 cli_a1b2c3',
								onChange: (e) => setNewAppId(e.target.value),
								style: Object.assign({}, appSelectStyle, { flex: '0 1 190px', minWidth: 150, width: 'auto' }) }),
							h('input', { type: 'password', value: newAppSecret, autoComplete: 'off',
								placeholder: 'App Secret（只进凭据库）', onChange: (e) => setNewAppSecret(e.target.value),
								style: Object.assign({}, appSelectStyle, { flex: '0 1 190px', minWidth: 150, width: 'auto' }) }),
							h('input', { value: newAppName, placeholder: '名称（可选）',
								onChange: (e) => setNewAppName(e.target.value),
								style: Object.assign({}, appSelectStyle, { flex: '0 1 140px', minWidth: 110, width: 'auto' }) }),
							h('span', { style: { fontSize: 10.5, opacity: .75 } },
								'保存后写入凭据库并建 lark-cli profile，刷新后即可在下拉里选中')) : null,
						h('div', { style: row },
							h('span', { style: { flex: 1, minWidth: 0, fontSize: 10.5, opacity: .75 } },
								'当前：' + String((settings && settings.feishu && settings.feishu.appId) || '默认应用（内置默认）')
								+ ' · App Secret：' + (hasAppSecret ? '已配置（由应用凭据统一管理）' : '未配置')
								+ ' · 列表与 bot 设置页同源；选已有应用不用填密钥，新增应用请用下拉里的「+ 添加新应用」')),
						// ★ 2026-11-12：飞书调用身份（与 lark-cli strict-mode 策略必须一致）
						h('div', { style: row },
							h('span', null, '飞书身份'),
							h('select', {
								'data-vssaros-kb-identity-select': '1',
								value: String((settings && settings.feishu && settings.feishu.identity) || 'user'),
								style: appSelectStyle,
								onChange: (e) => patchFeishu('identity', e.target.value === 'bot' ? 'bot' : 'user'),
							}, [
								h('option', { key: 'user', value: 'user' }, 'user（个人身份，支持 my_library）'),
								h('option', { key: 'bot', value: 'bot' }, 'bot（应用身份，需 wiki 权限与具体 spaceId）'),
							])),
						h('div', { style: row },
							h('span', { style: { flex: 1, minWidth: 0, fontSize: 10.5, opacity: .75 } },
								'需与 lark-cli profile 的 strict-mode 一致；查看：lark-cli config strict-mode。切换安全策略属于你的决定，插件不会擅自修改。')),
						// 飞书 CLI：路径配置（IDE 的 `…kb.feishu.cliPath`）+ 状态 + 重新检测 + 升级
						h('div', { style: row },
							h('span', null, 'CLI 路径'),
							h('input', { value: cliPathDraft, placeholder: '留空 = 走 PATH；Windows 上 npm 装的是 lark-cli.cmd（可填全路径）', onChange: (e) => setCliPathDraft(e.target.value), style: { flex: 1, height: 24, padding: '0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
							h('button', { type: 'button', style: btn, onClick: () => { patchFeishu('cliPath', cliPathDraft.trim()); setTimeout(() => checkCli(), 400); } }, '保存并检测')),
						h('div', { style: row },
							h('span', null, '飞书 CLI'),
							h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: .8 } },
								cliBusy ? '检测中…'
									: cli && cli.ok ? ('✓ ' + (cli.version || '已安装') + '  ' + (cli.exe || ''))
										: ('✗ ' + String((cli && cli.error) || '未检测'))),
							h('button', { type: 'button', style: btn, disabled: cliBusy, onClick: () => checkCli() }, '重新检测'),
							h('button', { type: 'button', style: btn, disabled: cliBusy, onClick: () => upgradeCli() }, '⬆️ 升级 lark-cli')),
						h('div', { style: row },
							h('span', null, '每篇间隔(ms)'),
							h('input', { type: 'number', value: (settings && settings.feishu && settings.feishu.intervalMs) || 800, onChange: (e) => patchFeishu('intervalMs', Number(e.target.value) || 0), style: { width: 90, height: 24, padding: '0 6px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
							h('span', null, '远端手改时'),
							// ★ 2026-11-12：选项值必须与 Host / CLI 口径一致（skip | overwrite）。
							//   旧版写 'local'，而 Host 判据是「非 skip 即 overwrite」⇒ 设置改成 overwrite 后
							//   下拉找不到匹配项会回显成「跳过」，用户以为没生效。旧存量 'local' 也归一到 overwrite。
							h('select', { value: ((settings && settings.feishu && settings.feishu.conflict) === 'skip' ? 'skip' : 'overwrite'), onChange: (e) => patchFeishu('conflict', e.target.value), style: { height: 24, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } },
								h('option', { value: 'skip' }, '跳过并记录冲突'),
								h('option', { value: 'overwrite' }, '本地覆盖'))),
						h('label', { style: row },
							h('input', { type: 'checkbox', checked: !!(settings && settings.feishu && settings.feishu.deleteRemote), onChange: (e) => patchFeishu('deleteRemote', e.target.checked) }),
							h('span', null, '本地删除的文档同时移除远端节点（危险，默认关）')),
						h('div', { style: row },
							h('button', { type: 'button', style: btn, disabled: busy, onClick: () => runSync('预览同步计划（dry-run）', true) }, '🔍 预览同步计划'),
							h('button', { type: 'button', style: btn, disabled: busy, onClick: () => runSync('立即同步', false) }, busy ? '同步中…' : '📤 立即同步到飞书'),
							h('button', { type: 'button', style: btn, onClick: () => loadLog() }, '📄 查看同步日志'),
							h('button', { type: 'button', style: btn, onClick: () => setOut('') }, '清空日志')),
						h('pre', { style: { margin: '6px 0 0', maxHeight: 180, overflow: 'auto', fontSize: 11, lineHeight: 1.5, background: 'rgba(127,127,127,.10)', borderRadius: 4, padding: 8, whiteSpace: 'pre-wrap' } }, out || '（尚未运行同步）'),

						// ★ 2026-10-24（用户：设置里缺目录映射）：对齐 IDE 设置页的「目录映射」块 ——
						//   把「笔记」区里的某个子目录（含子目录）绑定到一个飞书知识库。
						//   同步时由服务端写成 `<vault>/.kb/space-map.json`（脚本 `feishu-sync.mjs` 默认就读它）。
						h('div', { style: { marginTop: 12 } },
							h('div', { style: { fontSize: 11, color: c.fgFaint, marginBottom: 4 } }, '目录映射（本地「笔记」子目录 → 飞书知识库）'),
							(maps.length === 0
								? h('div', { style: { fontSize: 11, opacity: .6, marginBottom: 4 } }, '尚未配置映射 —— 不配也能同步：脚本会按类别自动建同名知识库')
								: h('div', { style: { border: `1px solid ${c.line}`, borderRadius: 4, marginBottom: 6 } },
									maps.map((m, i) => h('div', {
										key: String(i),
										style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', borderTop: i ? `1px solid ${c.line}` : 'none', fontSize: 11.5 },
									},
										h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(m.dir || '')),
										h('span', { style: { opacity: .5 } }, '→'),
										h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (m.spaceName ? String(m.spaceName) + ' ' : '') + '(' + String(m.spaceId || '') + ')'),
										h('button', { type: 'button', style: btn, onClick: () => { patchFeishu('mappings', maps.filter((_, j) => j !== i)); } }, '删除'))))),
							h('div', { style: row },
								h('div', { style: { position: 'relative', flex: 1, minWidth: 0 } },
									h('input', { value: mapDir, placeholder: '笔记子目录，如 笔记/01_学习/AI', onChange: (e) => setMapDir(e.target.value), style: { width: '100%', height: 24, boxSizing: 'border-box', padding: '0 24px 0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
									h('button', { type: 'button', title: '选择目录', onClick: () => setDirMenu((v) => !v), style: { position: 'absolute', right: 0, top: 0, width: 22, height: 24, background: 'transparent', color: 'inherit', border: 0, cursor: 'pointer' } }, '▾'),
									dirMenu ? h('div', { style: menuBox },
										(folders.filter((d) => !mapDir.trim() || d.toLowerCase().includes(mapDir.trim().toLowerCase())).slice(0, 400)).map((d) => h('div', { key: d, onClick: () => { setMapDir(d); setDirMenu(false); }, style: menuItem }, d))) : null),
								h('div', { style: { position: 'relative', width: 300 } },
									h('input', { value: mapSpace, placeholder: 'spaceId（点 ▾ 选）', onChange: (e) => setMapSpace(e.target.value), style: { width: '100%', height: 24, boxSizing: 'border-box', padding: '0 24px 0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
									h('button', { type: 'button', title: '选择飞书知识库', onClick: () => { if (!spaces.length) { loadSpaces(); } setSpaceMenu((v) => !v); }, style: { position: 'absolute', right: 0, top: 0, width: 22, height: 24, background: 'transparent', color: 'inherit', border: 0, cursor: 'pointer' } }, '▾'),
									spaceMenu ? h('div', { style: menuBox },
										spaces.length
											? spaces.map((s) => h('div', { key: s.id, onClick: () => { setMapSpace(s.id); if (s.name) { setMapName(s.name); } setSpaceMenu(false); }, style: menuItem }, (s.name || s.id) + (s.name && s.id ? '   ' + s.id : '')))
											: h('div', { style: Object.assign({}, menuItem, { opacity: .6 }) }, '（列表为空，先点「🔄 刷新知识库列表」）')) : null),
								h('button', { type: 'button', style: btn, disabled: cliBusy, onClick: () => loadSpaces() }, '🔄 刷新知识库列表'),
								spacesMsg ? h('span', { style: { fontSize: 10.5, opacity: .75, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: spacesMsg }, spacesMsg) : null,
								h('input', { value: mapName, placeholder: '知识库名（可选）', onChange: (e) => setMapName(e.target.value), style: { width: 140, height: 24, padding: '0 8px', background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.35)', borderRadius: 4, fontSize: 12 } }),
								h('button', { type: 'button', style: btn, onClick: () => {
									const dir = mapDir.trim();
									const spaceId = mapSpace.trim();
									if (!dir || !spaceId) { window.alert('请填写目录与 spaceId'); return; }
									patchFeishu('mappings', maps.concat([{ dir: dir, spaceId: spaceId, spaceName: mapName.trim() }]));
									setMapDir(''); setMapSpace(''); setMapName('');
								} }, '＋ 添加映射')),
							h('div', { style: { fontSize: 10.5, opacity: .6 } }, '同步时会写成 <vault>/.kb/space-map.json；路径相对**库根**（以「笔记/」开头）。'))),

					// 🩺 体检（只读报告）
					h('div', { style: sec, 'data-kb-sec': 'health' },
						h('div', { style: h2 }, '🩺 体检'),
						health
							? h('pre', { style: { margin: '4px 0 8px', maxHeight: 240, overflow: 'auto', fontSize: 11, lineHeight: 1.7, whiteSpace: 'pre-wrap', fontFamily: 'var(--vssaros-font-mono, monospace)', background: 'rgba(127,127,127,.10)', borderRadius: 4, padding: 8 } }, healthTextOf(health))
							: h('div', { style: { fontSize: 11, opacity: .6 } }, '尚未运行体检（只读扫描，不会改动任何文件）'),
						// 有候选目标时给出"一键改指向"（最多 5 条，避免面板变长）
						(health && health.brokenCount)
							? h('div', { style: { margin: '4px 0 8px' } },
								health.broken.filter((x) => x && x.suggest).slice(0, 5).map((x, i) => h('div', {
									key: String(i),
									style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, marginBottom: 3 },
								},
									h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--vssaros-font-mono, monospace)' } },
										String(x.from).split('/').pop() + ' → ' + x.target),
									h('button', { type: 'button', style: btn, disabled: healthBusy, onClick: () => fixBrokenLink(x) }, '改为 ' + x.suggest))))
							: null,
						h('div', { style: row },
							h('button', { type: 'button', style: btn, disabled: healthBusy, onClick: () => runHealth() }, healthBusy ? '扫描中…' : '🩺 运行体检'),
							// 只有扫描出空目录时才给"清理"按钮（能力缺失/无事可做都不显示）
							(health && health.emptyDirCount)
								? h('button', { type: 'button', style: btn, disabled: healthBusy, onClick: () => cleanupEmptyDirs() }, '🧹 清理空目录（' + health.emptyDirCount + '）')
								: null),
							// 查重：只报告，不修改（合并/删除由人决定）
							h('button', { type: 'button', style: btn, disabled: dedupeBusy, onClick: () => runDedupe() }, dedupeBusy ? '比对中…' : '🔍 查重')),
						dedupe
							? h('pre', { style: { margin: '4px 0 8px', maxHeight: 240, overflow: 'auto', fontSize: 11, lineHeight: 1.7, whiteSpace: 'pre-wrap', fontFamily: 'var(--vssaros-font-mono, monospace)', background: 'rgba(127,127,127,.10)', borderRadius: 4, padding: 8 } }, dedupe)
							: null),

					// 📋 审核（状态在 frontmatter；只改那两个键，改前备份）
					h('div', { style: sec, 'data-kb-sec': 'review' },
						h('div', { style: h2 }, '📋 审核'),
						h('div', { style: { fontSize: 11.5, opacity: .85, marginBottom: 6 } }, reviewText()),
						review
							? h('div', { style: { marginBottom: 6 } },
								(review.unreviewed || []).slice(0, 8).map((r, i) => h('div', {
									key: String(i),
									style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, marginBottom: 3 },
								},
									h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--vssaros-font-mono, monospace)' }, title: r.rel }, r.rel),
									h('button', { type: 'button', style: btn, disabled: reviewBusy, onClick: () => markReview(r, 'approved') }, '通过'),
									h('button', { type: 'button', style: btn, disabled: reviewBusy, onClick: () => markReview(r, 'rejected') }, '驳回'))))
							: null,
						h('div', { style: row },
							h('button', { type: 'button', style: btn, disabled: reviewBusy, onClick: () => loadReview() }, reviewBusy ? '扫描中…' : '📋 扫描未审'))),

					// 📊 状态
					h('div', { style: Object.assign({}, sec, { borderBottom: '1px solid rgba(127,127,127,.25)' }) },
						h('div', { style: h2 }, '📊 状态'),
						h('div', { style: { fontSize: 11.5, opacity: .8, lineHeight: 1.8 } },
							'笔记 ' + ((stats && stats.noteCount) || 0) + ' 篇 · 库 ' + ((stats && stats.libraryCount) || 0) + ' 个文件',
							h('br'),
							'索引：' + ((stats && stats.indexState === 'ready') ? '就绪' : '未就绪') + ' · 标签 ' + (((stats && stats.tags) || []).length) + ' 个'),
						))
			;
		}
		/**
		 * `/api/doc` 的 ETag 备忘（2026-10-26，P2）：`uri → { etag, doc }`。
		 * 命中 304 时直接复用上次解析好的对象 —— 省一次 JSON 传输与解析；
		 * 与「服务端磁盘缓存」配合，二次打开基本只剩一次状态码往返。
		 */
		const docEtagCache = new Map();

		function KbWorkbenchPanel(props) {
			// ★ 2026-10-28（用户选方案 A）：知识库工作台右侧**内嵌**对话列（与商城/萨罗斯同款契约）。
			//   `props.conversation` 由外壳 Frame 在 customFrame:true 时注入；没有它时退回「整页知识库」。
			const conversation = props && props.conversation ? props.conversation : null;
			const KB_COLLAPSE_KEY = '__vssarosKbCollapsed';
			const kbCollapsedState = react.useState(() => {
				try { return localStorage.getItem(KB_COLLAPSE_KEY) !== '0'; } catch (e) { return true; }
			});
			const kbCollapsed = kbCollapsedState[0];
			// 外壳的 «/» 按钮派发事件（CustomEvent 只向上冒泡 ⇒ 必须挂 window）
			react.useEffect(() => {
				const onToggle = (ev) => {
					const t = ev && ev.detail && ev.detail.workbench;
					if (t && t !== 'vssaros/kb') { return; }
					const open = ev.type === 'vssaros:assist-expand';
					kbCollapsedState[1](!open);
					try { localStorage.setItem(KB_COLLAPSE_KEY, open ? '0' : '1'); } catch (e) { /* ignore */ }
					// ★ 2026-10-28：**同步**写属性 —— React 的 state 更新是异步的，外壳在事件派发后会
					//   立刻/稍后复查这个属性来判断"页面接住了没有"；只靠 re-render 会读到旧值 ⇒ 被误判成没人接。
					try {
						const root = document.querySelector('[data-vssaros-kb-panel]');
						if (root) { root.setAttribute('data-vssaros-assist-collapsed', open ? '0' : '1'); }
					} catch (e) { /* ignore */ }
				};
				window.addEventListener('vssaros:assist-expand', onToggle);
				window.addEventListener('vssaros:assist-collapse', onToggle);
				return () => {
					window.removeEventListener('vssaros:assist-expand', onToggle);
					window.removeEventListener('vssaros:assist-collapse', onToggle);
				};
			}, []);
			const hostRef = react.useRef(null);
			const disposeRef = react.useRef(null);
			const [phase, setPhase] = useState('loading');   // loading | ready | error
			/**
			 * 富设置渲染失败过 ⇒ 以后点 ⚙ 改用**视图内页签**（bundle 自己的设置页）。
			 * 目的：**永远不留空页签**（"空白"就是那个空容器）。
			 */
			const [inlineFallback, setInlineFallback] = useState(false);
			const [error, setError] = useState('');
			const [doc, setDoc] = useState(null);            // { title, text }
			const vaultRef = react.useRef({ id: '', dir: '' });   // 写操作要 vaultId + 库根（绝对→相对折算）
			const reportedVault = react.useRef({ id: '' }).current;
			const remountRef = react.useRef(null);
			/** 面板内视图：tree（默认） | graph（关系图谱，/x/kb/graph） */
			const [pane, setPane] = useState('tree');
			/** 进设置页要自动跑的动作（health / review / dedupe） */
			const [settingsAuto, setSettingsAuto] = useState('');
			/** 用户从「设置 → 切换库」选中的库（空 = 跟随 IDE 注入的当前库） */
			const vaultWantRef = react.useRef('');

			const countOf = (node) => (node.children ?? []).reduce((n, c) => n + (c.isDirectory ? countOf(c) : 1), 0);
			const mapNodes = (list) => (list ?? []).map((node) => node.isDirectory
				? { name: node.name, path: node.abs || node.rel, isFolder: true, count: countOf(node), children: mapNodes(node.children) }
				: { name: String(node.name).replace(/\.md$/i, ''), path: node.abs || node.rel, isFolder: false, size: node.size, name0: node.name });

			/**
			 * 取 bundle 的顺序（2026-10-24 真机教训）：
			 *   ① 已经有了 ⇒ 直接用
			 *   ② **装载器 `require.async('./client.kbview.js')`** —— 与 `client.kb.js` 同一条通道，
			 *      已证可用；`<script src>` 拉 `/x/kb/web/kbSideview.js` 会被宿主挡掉（子资源不走插件路由）。
			 *   ③ 装载器不可用（老宿主）⇒ 退回 script 标签，失败才报错。
			 */
			const loadBundle = () => new Promise((resolve, reject) => {
				if (typeof window.__KB_SIDEVIEW_MOUNT__ === 'function') { return resolve(); }
				const viaScript = () => {
					const s = document.createElement('script');
					/*
 * ★ 2026-11-02：**加版本戳**。以前固定 URL ⇒ 宿主/浏览器命中旧缓存时，
 *   明明文件已更新，界面还是老逻辑（这轮就被它坑了一次：UPDATE 通道写了但没生效）。
 *   no-store 头在某些宿主里不足以保证重新取 ⇒ 直接换 URL。
 */
s.src = '/x/kb/web/kbSideview.js?v=' + Date.now();
					s.onload = () => (typeof window.__KB_SIDEVIEW_MOUNT__ === 'function' ? resolve() : reject(new Error('bundle 未导出 MOUNT')));
					s.onerror = () => reject(new Error('bundle 加载失败：/x/kb/web/kbSideview.js'));
					document.head.appendChild(s);
				};
				try {
					if (moduleRequire && typeof moduleRequire.async === 'function') {
						Promise.resolve(moduleRequire.async('./client.kbview.js'))
							.then(() => (typeof window.__KB_SIDEVIEW_MOUNT__ === 'function'
								? resolve()
								: reject(new Error('client.kbview.js 已加载但未导出 MOUNT'))))
							.catch(() => viaScript());
						return;
					}
				} catch { /* 落到 script 兜底 */ }
				viaScript();
			});

			const buildData = async () => {
				// ★ 2026-10-24：**服务端统一组装**（`/api/view-data`）。此前这里有一份 mapNodes / links 映射，
				//   与插件页（sync-kb-sideview.mjs）各写一份 ⇒ 字段会漂移（面板与页面篇数不一致就来自这里）。
				//   现在两侧都只 fetch 一次，想改结构只改服务端。
				try {
					// `?vault=` 用于「设置 → 切换库」；空则服务端退回 IDE 注入的当前库
					const want = vaultWantRef.current;
					const q = want ? ('?vault=' + encodeURIComponent(want)) : '';
					const r = await fetch('/x/kb/api/view-data' + q, { credentials: 'same-origin', cache: 'no-store' });
					const b = await r.json();
					if (b && b.ok && b.data) {
						const list = b.data.vaults || [];
						const cur = list.find((v) => v.id === b.data.activeVaultId) || list[0];
						if (cur) {
							await reportCurrentVault(cur.id);
							vaultRef.current = { id: String(cur.id || ''), dir: String(cur.dir || '') };
						}
						return b.data;
					}
				} catch (e) {
					console.error('[kb-workbench] view-data 失败', e);
				}
				return { vaultName: '(未连接)', vaults: [], noteCount: 0, tree: [], library: [], libraryCount: 0, tags: [], indexState: 'stale' };
			};

			const openDoc = async (path) => {
				try {
					const r = await fetch('/x/kb/api/doc?uri=' + encodeURIComponent(path), { credentials: 'same-origin' });
					const payload = await r.json();
					const text = payload && (payload.text ?? payload.content ?? payload.body);
					setDoc({ title: String(path).split('/').pop(), text: typeof text === 'string' ? text : (payload && payload.error) || '(读不到正文)' });
				} catch (e) {
					setDoc({ title: String(path).split('/').pop(), text: '读取失败：' + String((e && e.message) || e) });
				}
			};

			// ── 写操作（入参照抄 sync-kb-sideview.mjs:183-240，别自己猜字段名）──────────
			const BS = String.fromCharCode(92);
			const norm = (s) => String(s || '').split(BS).join('/');
			const relOf = (abs) => {
				const a = norm(abs);
				const root = norm(vaultRef.current.dir).replace(/\/+$/, '');
				return root && a.indexOf(root) === 0 ? a.slice(root.length).replace(/^\/+/, '') : a;
			};
			const post = (path, body, init = {}) => fetch('/x/kb/api' + path, {
				method: 'POST', credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body || {}), ...init,
			});
			async function reportCurrentVault(id) {
				id = String(id || '');
				if (!id || reportedVault.id === id) { return; }
				const controller = new AbortController();
				let timer;
				try {
					await Promise.race([
						post('/active-dir', { vaultId: id, dir: '' }, { signal: controller.signal }).then(async response => {
							const body = await response.json();
							if (!response.ok || body?.ok !== true || body.vaultId !== id) { throw new Error(body?.error || '当前知识库未保存，请刷新后重新选择'); }
						}),
						new Promise((_, reject) => { timer = setTimeout(() => { reject(new Error('当前知识库上报超时，请刷新后重试')); controller.abort(); }, 15_000); }),
					]);
					reportedVault.id = id;
				} finally { clearTimeout(timer); }
			}
			/** 写成功后**只重挂面板**（面板不像插件页那样整页 reload，否则会丢失滚动与选中）。 */
			const writeOp = (path, body) => post(path, body).then((r) => r.json()).then(async (b) => {
				if (b && b.ok === false) { window.alert('操作失败：' + (b.error || '未知错误')); return; }
				await remountRef.current?.();
			}).catch((e) => window.alert('操作失败：' + String((e && e.message) || e)));

			let hostSettingsRoot = null;   // 中栏设置页签的 React 根（复用，避免每次建新根）
			let hostSettingsRootEl = null; // 该根挂在哪个容器上（容器变了必须重建）

			/**
			 * 把**完整设置页**渲染进 bundle 提供的中栏页签容器。
			 *
			 * 为什么不 portal：bundle 是 `bundle: true` 的独立产物、**自带一份 React**；
			 * 跨实例 portal / 复用组件会直接抛 "Invalid hook call"。
			 * 所以是"容器共享、根各自建"：bundle 给 div，我们在这个 div 上 createRoot。
			 *
			 * @returns {boolean} false ⇒ 宿主没有 react-dom，调用方应退回右栏设置
			 */
			function mountHostSettings(el, props) {
				const rd = ensureReactDom();
				if (!rd) { return false; }
				try {
					if (!hostSettingsRoot || hostSettingsRootEl !== el) {
						try { hostSettingsRoot?.unmount?.(); } catch { /* 旧根已失效 */ }
						hostSettingsRoot = rd.createRoot(el);
						hostSettingsRootEl = el;
					}
					hostSettingsRoot.render(h(KbPanelBoundary, null, h(KbSettingsPage, props)));
					return true;
				} catch (e) {
					console.error('[kb-workbench] 富设置建根失败', e);
					return false;
				}
			}
			/*
			 * ★ 2026-11-02（用户：点刷新不要清空已打开的文档）：
			 *   以前 refresh 走 `remountRef`（dispose + 重新 mount）⇒ 页签/正文/展开态全丢 ✗。
			 *   视图侧暴露了 `__KB_SIDEVIEW_UPDATE__`（同一个 root 换 props）⇒ 只换数据 ✓。
			 *   老 bundle 没有这条通道时退回 remount（行为与旧版一致，不会更差）。
			 */
			const refreshData = async () => {
				try {
					const next = await buildData();
					const upd = window.__KB_SIDEVIEW_UPDATE__;
					if (typeof upd === 'function') { upd(next, actions); return; }
				} catch { /* 取数失败 ⇒ 落到 remount 兜底 */ }
				await remountRef.current?.();
			};

			const actions = {
				// 视图自己弹对话框（Electron 不支持 window.prompt）
				useInlineDialogs: true,
				// ★ 2026-11-11：跨 app 重启恢复上次文档。走独立端点，只改 lastDoc 一个字段
				//   ⇒ 不与设置页的全量 POST 互相覆盖；失败静默降级为「默认总览」✓
				getLastDoc: async () => {
					try {
						const r = await fetch('/x/kb/api/last-doc', { credentials: 'same-origin', cache: 'no-store' });
						const b = await r.json();
						return b && b.ok ? (b.lastDoc || null) : null;
					} catch { return null; }
				},
				setLastDoc: (doc) => {
					void fetch('/x/kb/api/last-doc', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ lastDoc: doc || null }),
					}).catch(() => undefined);
				},
				// 内嵌阅读：面板没有 IDE 编辑区 ⇒ 提供 loadDoc，视图据此渲染右栏正文。
				// ⚠ 2026-10-24 真机：`/api/page` 的**目录节点没有 abs**、部分叶子也可能只给 rel，
				//   直接拿 rel 去 /api/doc 会被服务端按**数据根**解析 ⇒ ENOENT（用户看到的那条错误）。
				//   ⇒ 这里做三层归一：绝对路径照用；相对路径按库根补；无扩展名再补 .md 重试。
				// 图片：交给插件的 `/api/asset`（围栏与 /api/doc 同源）
				assetUrl: (abs) => '/x/kb/api/asset?uri=' + encodeURIComponent(abs),
				loadDoc: async (p) => {
					const raw = String(p || '');
					const base = String(vaultRef.current.dir || '').replace(/\\/g, '/').replace(new RegExp('/+$'), '');
					const isAbs = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/');
					const fetchDoc = async (uri) => {
						// ★ 2026-10-26（P2）：带 `If-None-Match` 取正文。命中 304 时直接复用上次解析好的对象
						//   （省一份 JSON 传输 + 一次 JSON.parse；渲染 HTML 由服务端磁盘缓存兜着，两边配合才是"打开即出"）。
						const prev = docEtagCache.get(uri);
						const r = await fetch('/x/kb/api/doc?uri=' + encodeURIComponent(uri), {
							credentials: 'same-origin',
							headers: prev && prev.etag ? { 'if-none-match': prev.etag } : undefined,
						});
						if (r.status === 304 && prev) { return prev.doc; }
						const payload = await r.json().catch(() => null);
						const t = payload && (payload.text ?? payload.content ?? payload.body);
						// ★★ 2026-10-26（真机：面板右栏"未渲染，按纯文本显示"）：
						//   服务端 `/api/doc` 早就回了 `html`（markdown-it 渲染结果），但这里**只取了 text**
						//   ⇒ 视图拿不到 html ⇒ 走纯文本降级（正是那句提示的来历）。
						//   ⇒ html / math 必须原样带出来，否则前面所有渲染工作等于白做。
						const mapped = {
							ok: typeof t === 'string',
							text: t,
							error: payload && payload.error,
							mtime: (payload && payload.mtime) || 0,
							html: payload && typeof payload.html === 'string' ? payload.html : '',
							math: !!(payload && payload.math),
						};
						// 只有"读成功且有 etag"才记；失败不记（否则下次会拿缓存冒充成功）
						if (mapped.ok && payload && typeof payload.etag === 'string' && payload.etag) {
							docEtagCache.set(uri, { etag: payload.etag, doc: mapped });
						} else if (!mapped.ok) {
							docEtagCache.delete(uri);
						}
						return mapped;
					};
					const candidates = [];
					const first = isAbs ? raw : (base ? base + '/' + raw : raw);
					candidates.push(first.replace(/\\/g, '/'));
					if (!/\.[A-Za-z0-9]+$/.test(first)) { candidates.push((first + '.md').replace(/\\/g, '/')); }
					// 相对路径还可能落在「笔记/」或「库/」下 ⇒ 各补一次
					if (!isAbs) {
						candidates.push((base + '/笔记/' + raw).replace(/\\/g, '/'));
						if (!/\.[A-Za-z0-9]+$/.test(raw)) { candidates.push((base + '/笔记/' + raw + '.md').replace(/\\/g, '/')); }
					}
					let last = null;
					for (const uri of candidates) {
						last = await fetchDoc(uri);
						if (last.ok) { break; }
					}
					return {
						title: String(raw).split('/').pop().replace(/\.md$/i, ''),
						text: last && last.ok ? String(last.text) : ('读取失败：' + String((last && last.error) || '找不到该文件')),
						mtime: (last && last.mtime) || 0,
						// ★ 2026-10-25：服务端渲染好的 HTML（markdown-it + Obsidian 方言）
						html: (last && typeof last.html === 'string') ? last.html : '',
						math: !!(last && last.math),
						// 文档所在目录：视图用它把 `![](相对路径)` 折成绝对路径，再走 /api/asset
						base: String(first).replace(/\\/g, '/').replace(new RegExp('/[^/]*$'), ''),
					};
				},
				// 保存正文（行内编辑 / 任务勾选）：服务端只允许写「笔记」区的 .md
				saveDoc: async (p, text, expectedMtime) => {
					const body = { uri: p, text };
					if (expectedMtime) { body.expectedMtime = expectedMtime; }
					const r = await fetch('/x/kb/api/doc', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body),
					});
					return r.json().catch(() => ({ ok: false, error: '保存失败（响应不是 JSON）' }));
				},
				// 附件上传：body 直接是 File（浏览器原生），服务端按 chunk 收原始字节
				uploadAsset: async (file, docPath) => {
					const q = '?doc=' + encodeURIComponent(docPath) + '&name=' + encodeURIComponent(file.name || 'pasted.png');
					const r = await fetch('/x/kb/api/asset/upload' + q, {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': file.type || 'application/octet-stream' },
						body: file,
					});
					return r.json().catch(() => ({ ok: false, error: '上传失败（响应不是 JSON）' }));
				},
				// 备份历史 / 恢复
				listBackups: async (p) => {
					const r = await fetch('/x/kb/api/backup?doc=' + encodeURIComponent(p), { credentials: 'same-origin' });
					return r.json().catch(() => ({ ok: false, error: '读取备份失败（响应不是 JSON）' }));
				},
				restoreBackup: async (p, name) => {
					const r = await fetch('/x/kb/api/backup/restore', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ doc: p, name }),
					});
					return r.json().catch(() => ({ ok: false, error: '恢复失败（响应不是 JSON）' }));
				},
				openNode: (p) => { void openDoc(p); },
				openLink: (p) => { void openDoc(p); },
				// ★ 2026-11-02：刷新只换数据，不重建视图（否则打开中的文档被清空）
			refresh: () => { void refreshData(); },
				// 设置面板里的「切换库」：记住目标库再重新取数（`/api/view-data?vault=`）
				switchVault: async (id) => {
					try {
						await reportCurrentVault(id);
						vaultWantRef.current = String(id || '');
						await remountRef.current?.();
					} catch (e) { setError('切换知识库失败：' + String(e?.message || e)); }
				},
				// 新建 / 本地载入库（写入 `<数据根>/.extra-vaults.json`，成功后自动切到新库）
				addVault: (mode, path, name) => {
					fetch('/x/kb/api/vault-add', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ mode: mode, path: path, name: name }),
					}).then((r) => r.json()).then((b) => {
						if (!b || b.ok === false) { window.alert('操作失败：' + ((b && b.error) || '未知错误')); return; }
						vaultWantRef.current = String((b.vault && b.vault.id) || '');
						void remountRef.current?.();
					}).catch((e) => window.alert('操作失败：' + String((e && e.message) || e)));
				},
				/*
				 * ★ 2026-10-31：**本地版本管理（Git）** —— 全部操作都在本机这个库目录里跑 git，
				 *   不联网、不上传。op: init / status / commit / log / logFile / show / restore / config。
				 *   ⚠ 这里**不弹 alert**（旧的「同步飞书」就是被 alert 阻塞成"点了像失败"的）⇒ 只回数据。
				 */
				kbGit: (op, extra) => {
					return fetch('/x/kb/api/kb-git', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ op: op, ...(extra || {}) }),
					}).then((r) => r.json()).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
				},
				/*
				 * ★ 2026-10-28（用户：库下拉每项要有删除按钮）：**只摘登记，不删磁盘**。
				 *   「本地载入文件夹」登记的库指向用户的真实笔记目录 ⇒ 删一行的后果
				 *   绝不能是"笔记没了"（那是 `/api/vault-delete` 的语义，只用于数据根内的库）。
				 */
				removeVault: (vaultId) => {
					fetch('/x/kb/api/vault-remove', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ vaultId: String(vaultId || '') }),
					}).then((r) => r.json()).then((b) => {
						if (!b || b.ok === false) { window.alert('移除失败：' + ((b && b.error) || '未知错误')); return; }
						// 移除的正是当前库 ⇒ 让视图回落（否则会停在已不存在的 id 上，页面空白）
						if (String(vaultWantRef.current) === String(vaultId)) { vaultWantRef.current = ''; }
						void remountRef.current?.();
					}).catch((e) => window.alert('移除失败：' + String((e && e.message) || e)));
				},
				// 设置：IDE 侧由宿主开 editor pane；面板侧开**二级页面**（整页 + ← 返回）
				/*
				 * ★ 2026-10-28（用户：设置要在**中栏的独立页签**里，不要在右栏）——
				 *   bundle 的 ⚙ 现在优先调这个钩子：它给一个空容器，我们往里渲染 `KbSettingsPage`。
				 *   ⚠ 容器是 bundle 的页签，所以「返回」由 bundle 的页签切换负责（不需要 onClose 关右栏）。
				 */
				openHostSettings: (el) => {
					/*
					 * ★★ 2026-10-28（用户：把**完整设置**搬进中栏页签）——
					 *
					 * 硬约束（已验证，改不了）：`media/kbSideview.js` 是 esbuild `bundle: true` 的产物，
					 * **自带一份 React**；本面板用的是宿主的 `react`。两份实例之间不能 portal / 共用组件，
					 * 否则 hooks 直接抛 "Invalid hook call"（前面黑屏/空白都是这一类）。
					 *
					 * 唯一可行形态：bundle 只给**空容器**（页签里的 `data-kb-host-settings`），
					 * 本面板在该容器上**建自己的根**渲染 `KbSettingsPage`（各管自己的树，同 document）。
					 *
					 * 三道保险，任何一道生效都不会留下"空白页签"：
					 *   ① 拿不到 react-dom ⇒ 右栏设置；
					 *   ② 渲染抛错 ⇒ `KbPanelBoundary` 接住显示红字，同时右栏也开一份；
					 *   ③ 500ms 后容器仍无子节点 ⇒ 判定失败 ⇒ 以后改用**视图内页签**。
					 */
					if (!el) { setPane('settings'); return; }
					const props = {
						onClose: () => { /* 页签由 bundle 管 */ },
						onSwitchVault: (id) => {
							vaultWantRef.current = String(id || '');
							void remountRef.current?.();
						},
						onAddVault: (mode, path, name) => {
							if (typeof actions.addVault === 'function') { actions.addVault(mode, path, name); }
						},
						vaultRef: vaultRef,
						auto: settingsAuto,
					};
					if (!mountHostSettings(el, props)) { setPane('settings'); return; }
					setTimeout(() => {
						if (el && el.isConnected && el.childElementCount === 0) {
							console.warn('[kb-workbench] 富设置未渲染（容器为空）⇒ 下次点击改用视图内页签');
							setInlineFallback(true);
							setPane('settings');   // 这次也立刻给个能看的设置页
						}
					}, 500);
				},
				// 默认走**富设置**（飞书 / 目录映射 / CLI）；只有富设置渲染失败过才改用视图内页签
								// ★ 2026-10-28：**始终**用视图内页签 —— 跨 React 实例渲染富设置已被验证不可靠（会盖成空白）。
				preferInlineSettings: true,
				// 兜底：老 bundle 没有 openHostSettings 时仍走右栏
				openSettings: () => setPane('settings'),
				/*
				 * ★ 2026-10-28（用户：导入本地知识库要用**文件夹选择器**）：
				 *   dsh 页面拿不到绝对路径（Electron 32+ 移除了 `File.path`）⇒ 交给宿主预加载脚本
				 *   走原生 `dialog.showOpenDialog({ properties: ['openDirectory'] })`。
				 *   宿主没暴露（老版本 / 独立浏览器）⇒ 返回空串，bundle 会退回手输框。
				 */
				pickFolder: () => {
					try {
						const bridge = typeof window !== 'undefined' ? window.vssarosDsh : null;
						if (bridge && typeof bridge.pickFolder === 'function') { return bridge.pickFolder(); }
					} catch { /* 落到空串 */ }
					return Promise.resolve('');
				},
				// 导图（.canvas）：能力位 —— 渲染实现已迁到**视图层**（三端共用），
				// 面板只声明「服务端有 /api/canvas」即可。
				canvas: true,
				// 打开站外链接（2026-10-26：正文里的 https 链接点了没反应 —— webview 导航被宿主拦掉）
				// 被弹窗拦截时**复制链接**并提示，至少不是静默失败
				openUrl: (u) => {
					const url = String(u);
					/*
					 * ★ 2026-11-02（用户报「点超链接弹『宿主没有打开新窗口』」）：
					 *   没有 scheme 的东西（`SKILL.md`、`需求文档.xlsx`、`../a/b.md`）**不是外链** ⇒
					 *   走 openDoc 在视图里打开；`window.open` 在这里除了被拦没有任何收益 ✗。
					 *   视图层现在已按"外链 / 绝对路径 / 库内文件"分好类，这里只是**兜底**（老 bundle 也能受益）。
					 */
					if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
						try { void openDoc(url); } catch { /* 打不开就算了，至少不弹窗 */ }
						return;
					}
					// ★ 2026-10-26（真机：点超链接没反应）：
					//   ① 带 noopener 时 window.open 规范上可能返回 null ⇒ 不能据此判断"被拦"；
					//   ② Electron 宿主常用 setWindowOpenHandler 静默 deny：返回对象非空但窗口立刻关闭；
					//   ⇒ 统一延迟 500ms 复查 closed，被拦就**复制链接 + 明确提示**（保证"有反应"）。
					let w = null;
					try { w = window.open(url, '_blank'); } catch { w = null; }
					window.setTimeout(() => {
						let blocked = false;
						try { blocked = !w || w.closed === true; } catch { blocked = true; }
						if (!blocked) { return; }
						try {
							if (navigator.clipboard && navigator.clipboard.writeText) { void navigator.clipboard.writeText(url); }
						} catch { /* 剪贴板不可用不影响提示 */ }
						window.alert('宿主没有打开新窗口（可能被安全策略拦截）。链接已复制：' + String.fromCharCode(10) + url);
					}, 500);
				},
				// 在系统文件管理器里定位（2026-10-26）：交给服务端 spawn，渲染进程没有外壳权限
				reveal: (p) => {
					fetch('/x/kb/api/reveal', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ uri: String(p) }),
					}).then(r => r.json()).then(b => {
						if (!b || b.ok === false) { window.alert('打开资源管理器失败：' + String((b && b.error) || '未知原因')); }
					}).catch(e => window.alert('打开资源管理器失败：' + String((e && e.message) || e)));
				},
				// 笔记区标题行的四个动作（视图里有按钮；宿主不提供就整块不渲染）
				runLint: () => { setSettingsAuto('health'); setPane('settings'); },
				runDedup: () => { setSettingsAuto('dedupe'); setPane('settings'); },
				reviewQueue: () => { setSettingsAuto('review'); setPane('settings'); },
				// 关系图谱：在面板内就地承载 `/x/kb/graph`（不跳转整壳）
				openGraph: () => { setPane('graph'); },
				// 同步飞书：走插件路由跑随包脚本（与 kb_feishu_sync 同一份实现）
				/*
				 * 同步飞书（2026-10-29 改）：**不用 window.alert**。
				 *   Electron 里 alert 会**阻塞渲染进程**（dsh 页面甚至可能不弹）⇒ 用户看到"点了没反应"
				 *   而请求还没发出去 ⇒ 服务端**零痕迹**（这正是"同步失败"却查不到日志的原因）。
				 *   ⇒ 改为：静默发起 + 把结果用 DOM 事件抛给 bundle（bundle 侧显示在页内输出区）。
				 */
				feishuSync: () => {
					const notify = (detail) => {
						try { window.dispatchEvent(new CustomEvent('kb:feishu-sync-result', { detail })); } catch { /* 没有 bundle 就算了 */ }
					};
					notify({ phase: 'start', text: '正在同步飞书…（逐篇串行，可能要几分钟）' });
					fetch('/x/kb/api/feishu-sync', { method: 'POST', credentials: 'same-origin' })
						.then((r) => r.json())
						.then((b) => {
							const tail = String((b && b.output) || '').split(/\r?\n/).filter(Boolean).slice(-40).join('\n');
							notify({
								phase: 'done',
								ok: !!(b && b.ok),
								text: (b && b.ok ? '同步完成' : '同步结束（有失败项，见下）') + '\n\n' + (tail || (b && b.error) || '(无输出)'),
							});
						})
						.catch((e) => notify({ phase: 'done', ok: false, text: '同步失败：' + String((e && e.message) || e) }));
				},
				createNote: (dir, name) => {
					const n = String(name || '').trim();
					if (n) { void writeOp('/new', { vaultId: vaultRef.current.id, kind: 'note', dir: dir || '知识库列表', name: n }); }
				},
				newFolder: (dir, name) => {
					const n = String(name || '').trim();
					if (n) { void writeOp('/new', { vaultId: vaultRef.current.id, kind: 'folder', dir: dir || '知识库列表', name: n }); }
				},
				renameNode: (p, newName) => {
					const n = String(newName || '').trim();
					if (!n) { return; }
					const rel = relOf(p);
					const segs = rel.split('/');
					const base = segs.pop() || '';
					const isMd = /\.md$/i.test(base);
					if (n === base.replace(/\.md$/i, '')) { return; }
					const to = segs.concat(n + (isMd ? '.md' : '')).join('/');
					void writeOp('/rename', { vaultId: vaultRef.current.id, from: rel, to, mode: 'move' });
				},
				deleteNode: (p) => {
					const rel = relOf(p);
					if (!rel) { return; }
					void writeOp('/delete', { vaultId: vaultRef.current.id, from: rel });
				},
				// skipConfirm：视图已弹过确认框（useInlineDialogs）⇒ 这里不再二次确认
				deleteNodes: (paths, skipConfirm) => {
					const list = (paths || []).map(relOf).filter(Boolean);
					if (!list.length) { return; }
					if (!skipConfirm && !window.confirm('删除选中的 ' + list.length + ' 项？')) { return; }
					let i = 0;
					const next = () => {
						if (i >= list.length) { void remountRef.current?.(); return; }
						const rel = list[i++];
						post('/delete', { vaultId: vaultRef.current.id, from: rel })
							.then((r) => r.json())
							.then((b) => { if (b && b.ok === false) { console.warn('[kb-workbench] 删除失败：', rel, b.error); } })
							.catch((e) => console.warn('[kb-workbench] 删除失败：', rel, e))
							.then(next);
					};
					next();
				},
				moveNodes: (froms, toFolder) => {
					const list = (froms || []).map(relOf).filter(Boolean);
					if (!list.length) { return; }
					const dirRel = relOf(toFolder).replace(/\/+$/, '');
					const jobs = list.map((rel) => ({ rel, to: dirRel + '/' + (rel.split('/').pop() || '') })).filter((j) => j.to !== j.rel);
					if (!jobs.length) { return; }
					let i = 0;
					const next = () => {
						if (i >= jobs.length) { void remountRef.current?.(); return; }
						const job = jobs[i++];
						post('/rename', { vaultId: vaultRef.current.id, from: job.rel, to: job.to, mode: 'move' })
							.then((r) => r.json())
							.then((b) => { if (b && b.ok === false) { console.warn('[kb-workbench] 移动失败：', job.rel, b.error); } })
							.catch((e) => console.warn('[kb-workbench] 移动失败：', job.rel, e))
							.then(next);
					};
					next();
				},
				// 全文检索：同源 fetch，失败返回 undefined ⇒ 组件退回"按名过滤"（不显示假空结果）
				search: (q, m) => {
					if (!q || !String(q).trim()) { return Promise.resolve([]); }
					if (m !== 'fulltext') { return Promise.resolve(undefined); }
					return fetch('/x/kb/api/search?q=' + encodeURIComponent(String(q).trim()) + '&limit=20', { credentials: 'same-origin' })
						.then((r) => r.json())
						.then((b) => {
							const raw = (b && (b.hits || b.results || b.items)) || null;
							if (!Array.isArray(raw)) { return undefined; }
							return raw.map((x) => ({
								title: String(x.title || x.name || String(x.path || x.rel || '').split('/').pop() || '').replace(/\.md$/i, ''),
								path: x.abs || x.path || x.rel || '',
								snippet: String(x.snippet || x.preview || '').replace(/\s+/g, ' ').slice(0, 110),
							})).filter((x) => !!x.path);
						})
						.catch(() => undefined);
				},
				// 标签筛选：面板没有宿主侧筛选能力 ⇒ 走全文检索（按标签名当关键词），行为可解释
				pickTag: (t) => { console.warn('[kb-workbench] 标签点击暂按关键词检索处理：' + t); },
			};

			/** 只认 scopedPath 同口径的笔记区相对 .md 路径，绝不把机器绝对路径写进设置文件。 */
			const safeArchiveFocus = (value) => {
				const note = String(value?.note || '');
				const vaultId = String(value?.vaultId || '');
				const safe = note.startsWith(NOTES_NAME + '/') && !note.includes('\\') && !note.includes('..') && note.endsWith('.md');
				return safe && vaultId ? { vaultId, note } : null;
			};
			/** 焦点键只消费一次：未挂载（工作台刚打开）时由 remount 接住。 */
			const readArchiveFocus = () => {
				try {
					const raw = sessionStorage.getItem(KB_ARCHIVE_FOCUS_KEY);
					if (!raw) { return null; }
					sessionStorage.removeItem(KB_ARCHIVE_FOCUS_KEY);
					return safeArchiveFocus(JSON.parse(raw));
				} catch { return null; }
			};
			/** 从聊天卡片跳进来：先切到目标库，再让侧栏视图的「恢复上次文档」打开这篇笔记。 */
			const prepareArchiveFocus = async (focus) => {
				if (String(vaultWantRef.current) !== focus.vaultId) {
					vaultWantRef.current = focus.vaultId;
					try { await reportCurrentVault(focus.vaultId); } catch { /* 库不可用时不改写当前库 */ }
				}
				try {
					await fetch('/x/kb/api/last-doc', {
						method: 'POST', credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ lastDoc: { path: focus.note, title: String(focus.note).split('/').pop() } }),
					});
				} catch { /* 写 lastDoc 失败：只影响跨重启恢复，不影响本次打开 */ }
			};

			/** remount 是唯一挂载点：焦点要么来自事件直达，要么来自一次性焦点键；只准备一次、不递归。 */
			remountRef.current = async (initialFocus) => {
				const focus = safeArchiveFocus(initialFocus) || readArchiveFocus();
				if (focus) {
					try { sessionStorage.removeItem(KB_ARCHIVE_FOCUS_KEY); } catch { /* 隐私模式 */ }
					await prepareArchiveFocus(focus);
				}
				const data = await buildData();
				if (focus) { data.selectedPath = focus.note; }
				disposeRef.current?.();
				disposeRef.current = window.__KB_SIDEVIEW_MOUNT__(hostRef.current, data, actions) || null;
			};
			const remount = () => remountRef.current();

			/** 已挂载的工作台：卡片事件直达（不必重新打开工作台），同样按 vaultId + note 定位。 */
			useEffect(() => {
				const onFocus = (ev) => {
					const focus = safeArchiveFocus(ev?.detail);
					if (focus) { void remountRef.current?.(focus); }
				};
				window.addEventListener(KB_ARCHIVE_FOCUS_EVENT, onFocus);
				return () => window.removeEventListener(KB_ARCHIVE_FOCUS_EVENT, onFocus);
			}, []);

			useEffect(() => {
				let alive = true;
				(async () => {
					try {
						await loadBundle();
						if (!alive) { return; }
						await remount();
						if (alive) { setPhase('ready'); }
					} catch (e) {
						if (alive) { setPhase('error'); setError(String((e && e.message) || e)); }
					}
				})();
				return () => { alive = false; disposeRef.current?.(); disposeRef.current = null; };
			}, []);

			if (phase === 'error') {
				return h('div', { 'data-kb-workbench': 'error', style: { padding: 16, fontFamily: 'inherit' } },
					h('strong', null, '知识库加载失败'), h('div', { style: { opacity: 0.75, marginTop: 6 } }, error));
			}

			// 关系图谱：**用数据自己画**（2026-10-24）。之前用同源 iframe 承载 `/x/kb/graph`，
			//   但 iframe 属于「独立分区」模型 —— 宿主没给子框架传凭证 ⇒ 空白/不 load 都可能。
			//   ⇒ 改为读 `/x/kb/api/graph` 在本地 canvas 上跑力学与绘制：无 iframe、无额外页面依赖。
			// ⚠ 2026-10-24：面板**不再自己造右栏** —— 挂进来的视图本身会渲染左树 + 右正文
			//   （它拿到了 loadDoc ⇒ docMode）。此前两边各画一列 ⇒ 树栏与正文重叠。
			//
			// ★★ 2026-10-24（真机：图谱点「返回」后整片空白）：
			//   之前用的是「pane==='graph' 就 return 图谱组件」——那样树容器的 div 会被 React
			//   **卸载**，而挂载视图的 effect 只在首次 mount 跑一次（`[]` 依赖）⇒ 返回时新 div
			//   里没有任何东西被渲染，于是空白。
			//   ⇒ 改成**树常驻、只切 display**：视图永远不会被卸载，图谱作为兄弟节点叠上去。
			const treePane = h('div', { 'data-kb-workbench': 'panel', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, width: '100%', minWidth: 0, flex: '1 1 0%', fontFamily: 'inherit' } },
				phase === 'loading' ? h('div', { style: { padding: 12, opacity: 0.6, fontSize: 12 } }, '正在加载…') : null,
				h('div', { ref: hostRef, 'data-kb-workbench-tree': '1', style: { flex: '1 1 0%', minHeight: 0, minWidth: 0, width: '100%', overflow: 'hidden' } }));

			// ⚠ 2026-10-24（真机：图谱只盖住面板下半部分）：
			//   上一版用 `position: fixed; inset: 0` 想让图谱覆盖整屏，但宿主的视图容器上
			//   带 `transform`（视图切换动画）⇒ **fixed 的包含块变成了那个容器**，而容器只占
			//   面板的一部分高度 ⇒ 图谱被"钉"在下半区。
			//   ⇒ 改回**面板内部绝对定位**：父容器 `position: relative` + 图谱层 `absolute inset:0`。
			//     树始终保留（不再 display:none），既提供高度、也保证返回时不需要重新挂载。
			/*
			 * ★ 2026-10-28（用户要求）：设置 / 关系图谱**不再在业务区做整页浮层**，
			 *   改到**右侧栏**（aside）里渲染 —— 与「知识库助手」共用同一栏，
			 *   左侧树与正文始终可见（用户不必先返回再找）。
			 *
			 * ⚠ 树容器必须**常驻**（不随 pane 卸载）：挂载视图的 effect 只在首次 mount 跑，
			 *   卸载后再回来就是空白（2026-10-24 真机踩过）。
			 */
			const kbShell = h('div', {
				'data-kb-workbench': 'shell',
				// ★ 2026-10-28（真机：设置页水平方向没占满）：这一层是**内容宽** ⇒ 里面的
				//   树列(340px)把文档列挤到只剩 ~95px。⇒ 宽度必须一路传下来。
				style: { position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, width: '100%', minWidth: 0, flex: '1 1 0%' },
			}, treePane);

			// ── 外壳：左 = 知识库本体，右 = 内嵌对话列（方案 A）─────────────────────────
			const KB_CONV_WIDTH = 'min(520px, 46vw)';
			const KbSplitStart = (ev) => {
				ev.preventDefault();
				const el = ev.currentTarget;
				const aside = el.nextElementSibling;
				if (!aside) { return; }
				const startX = ev.clientX;
				const startW = aside.getBoundingClientRect().width;
				const onMove = (e) => {
					const w = Math.max(260, Math.min(760, startW + (startX - e.clientX)));
					aside.style.width = w + 'px';
				};
				const onUp = () => {
					document.removeEventListener('mousemove', onMove);
					document.removeEventListener('mouseup', onUp);
				};
				document.addEventListener('mousemove', onMove);
				document.addEventListener('mouseup', onUp);
			};
			const rootAttrs = {
				'data-vssaros-kb-panel': '',
				// 外壳据此决定「« 展开 / » 收起」：1 = 已收起
				'data-vssaros-assist-collapsed': kbCollapsed ? '1' : '0',
				style: { display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0, height: '100%' },
			};
			/*
			 * ★ 2026-10-28（真机：聊天框与知识文档**重叠**；要求"参考商城工作台的实现"）：
			 *   商城的做法（`vssaros-marketplace/lib/workbench.js:309-453`）有三条这里缺了：
			 *     ① 业务区 `flex: 1 1 0%`（基准 0）⇒ 助手栏出现时必定收缩到剩余宽度；
			 *        原来 `1 1 auto` 的基准是**内容宽度**，内容越宽越不肯收 ⇒ 被助手栏盖住 ✗
			 *     ② 业务区 `overflow: hidden` ⇒ 内部宽表格/图片不会顶出容器
			 *     ③ 助手栏 `position: relative` + `overflow: hidden` + 对话包一层
			 *        `flex:1 1 auto; minHeight:0; overflow:auto` 的滚动容器
			 *        ⇒ 对话自身滚自己的，绝不画到左边文档上
			 */
			const siteWrap = h('div', {
				style: { display: 'flex', flex: '1 1 0%', minWidth: 0, minHeight: 0, height: '100%', overflow: 'hidden' },
			}, kbShell);
			if (!conversation) {
				// 没有对话停靠点（宿主较旧）⇒ 整页知识库，照旧可用
return h('div', Object.assign({}, rootAttrs, { 'data-vssaros-assist-collapsed': '1' }), siteWrap);
			}
			// 图谱 / 设置占用右侧栏时必须**强制展开**（否则点了看不到任何反应）
			// ⚠ 必须在 splitter 之前声明：分隔条要用它判显隐（TDZ）
			const asideOpen = !kbCollapsed || pane !== 'tree';
			// 分隔条跟随 aside 的**实际展开态**（图谱/设置也会把栏撑开，不能只判 kbCollapsed）
			const splitter = !asideOpen ? null : h('div', {
				'data-vssaros-kb-split': '',
				title: '左右拖动调节宽度（双击复位）',
				onMouseDown: KbSplitStart,
				onDoubleClick: (ev) => {
					const aside = ev.currentTarget.nextElementSibling;
					if (aside) { aside.style.width = KB_CONV_WIDTH; }
				},
				style: { flex: '0 0 auto', width: '6px', cursor: 'col-resize', background: 'transparent', position: 'relative', zIndex: 5 },
			});
			const asidePane = pane === 'graph'
				? h('div', {
					'data-kb-graph-aside': '1',
					style: { flex: '1 1 auto', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
				}, h(KbGraph, {
					onClose: () => setPane('tree'),
					onOpen: (abs) => { setPane('tree'); void openDoc(abs); },
					vaultDir: () => vaultRef.current.dir,
					vaultId: () => vaultRef.current.id,
				}))
				: pane === 'settings'
					? h('div', {
						'data-kb-settings-aside': '1',
						style: { flex: '1 1 auto', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
					}, h(KbSettingsPage, {
						onClose: () => setPane('tree'),
						onSwitchVault: (id) => {
							vaultWantRef.current = String(id || '');
							setPane('tree');
							void remountRef.current?.();
						},
						onAddVault: (mode, path, name) => {
							if (typeof actions.addVault === 'function') { actions.addVault(mode, path, name); }
							setPane('tree');
						},
						vaultRef: vaultRef,
						auto: settingsAuto,
					}))
					: null;

			const aside = h('aside', {
				'data-vssaros-kb-conv': '',
				style: {
					flex: '0 0 auto',
					width: asideOpen ? KB_CONV_WIDTH : '0px',
					display: asideOpen ? 'flex' : 'none',
					flexDirection: 'column',
					// 与商城同口径：<aside> 自己就是独立的层叠上下文 + 裁剪盒
					position: 'relative',
					overflow: 'hidden',
					minWidth: asideOpen ? '260px' : 0,
					maxWidth: '70%',
					minHeight: 0,
					borderLeft: '1px solid rgba(128,128,128,.22)',
				},
			},
			// 助手聊天**不卸载**（会话状态 / 滚动位置 / 流式回复都会丢）⇒ 只切 display；
			// 图谱 / 设置是它的**兄弟节点**，占满同一栏
			h('div', {
				style: {
					flex: '1 1 auto',
					minHeight: 0,
					overflow: 'auto',
					display: pane === 'tree' ? 'flex' : 'none',
					flexDirection: 'column',
				},
			}, conversation),
			asidePane);

			// ★ 2026-10-28：中栏设置页签的内容由 `mountHostSettings()` 在 bundle 给的容器上
			//   **单独建根**渲染（不是 portal —— bundle 自带另一份 React，跨实例 portal 会抛 Invalid hook call）。
			return h('div', Object.assign({}, rootAttrs, {
				// 面板层也定位：分栏（siteWrap/splitter/aside）全部在 flow 里，不做浮层
				style: Object.assign({}, rootAttrs.style, { position: 'relative', overflow: 'hidden' }),
			}), siteWrap, splitter, aside);
		}

/**
 * 面板的**安全包装**：把整页面板包进错误边界。
 *
 * ★ 2026-10-28（真机：dsh 侧知识库点设置 ⇒ 整页黑屏）：
 *   React 18 在没有错误边界时会卸载整个根树 —— 而这个根就是「整页」。
 *   包一层后：出错的只是那一块（并显示 message/stack），左侧树与中栏照常可用。
 *   症状从"白屏无信息"变成"红字可截图"，这是能否继续定位的分水岭。
 */
function KbSafeWorkbenchPanel(props) {
	return h(KbPanelBoundary, null, h(KbWorkbenchPanel, props));
}

const archiveResultCopy = {
	zh: { archived: '已入库', skipped: '未归档', failed: '入库失败', pending: '索引待更新', quota: '超过归档限额', scope: '文件不符合归档范围', target: '请检查目标知识库及分类', unavailable: '本地归档暂不可用' },
	en: { archived: 'Archived', skipped: 'Not archived', failed: 'Archive failed', pending: 'Index pending', quota: 'Archive limit exceeded', scope: 'File not eligible for archiving', target: 'Check the target knowledge base and category', unavailable: 'Local archiving is unavailable' },
};

/*
 * ★ 2026-12-12（用户：「已入库的超链接改为聊天卡片，点击跳转到知识库工作台对应页面，而不是打开网页」）：
 *   旧版是 <a href="/x/kb/doc?..." target="_blank"> ⇒ 点了开一个独立网页（宿主里还会顶掉整个壳）。
 *   现在与「自动化任务」卡片同款：**一次性焦点键 + 事件 + window.__vssarosOpenWorkbench('vssaros/kb')**。
 *   ① 焦点键：工作台还没挂载时由 KbWorkbenchPanel 消费（切到目标库 + 打开那篇笔记）；
 *   ② 事件：工作台已挂载时直达，不必重新打开；
 *   ③ 工作台入口：chat-surface 的 workbenchNav 暴露，缺它时只是点不动，不回落开网页 ✗。
 *   ⚠ 不用 #wb= 深链：dsh 的工作台路由会误解析附加参数（scheduler 已踩过）。
 */
const KB_ARCHIVE_FOCUS_KEY = 'vssaros.kb.session-archive.focus';
const KB_ARCHIVE_FOCUS_EVENT = 'vssaros:kb-session-archive-focus';

function openArchivedNote(item) {
	const focus = { vaultId: String(item.vaultId || ''), note: String(item.note || ''), id: 'vssaros-kb-archive-' + Date.now() };
	if (!focus.vaultId || !focus.note) { return false; }
	try { sessionStorage.setItem(KB_ARCHIVE_FOCUS_KEY, JSON.stringify(focus)); } catch { /* 隐私模式：下面还有事件直达 */ }
	try { window.dispatchEvent(new CustomEvent(KB_ARCHIVE_FOCUS_EVENT, { detail: focus })); } catch { /* 老内核 */ }
	if (typeof window.__vssarosOpenWorkbench === 'function') {
		try { return window.__vssarosOpenWorkbench('vssaros/kb'); } catch { return false; }
	}
	return false;
}

function archiveNoteTitle(item) {
	return String(item.note || '').split('/').at(-1).replace(/--[0-9a-f]{64}(?:-\d+)?\.md$/, '').replace(/\.md$/i, '');
}

function ArchiveTurnResult(props) {
	const view = typeof props.useProjection === 'function' ? props.useProjection('vssaros-session-archive') : undefined;
	const items = view?.[props.turn?.turn];
	if (!Array.isArray(items) || !items.length) { return null; }
	const copy = /^zh/i.test(document.documentElement.lang) ? archiveResultCopy.zh : archiveResultCopy.en;
	return h('div', { 'data-kb-session-archive-result': '1', className: 'vssKbArchiveCards' }, items.map((item, i) => {
		if (item.status === 'archived') {
			const title = archiveNoteTitle(item);
			return h('button', {
				key: i,
				type: 'button',
				className: 'vssKbArchiveCard',
				'data-kb-session-archive-card': item.note,
				'data-kb-session-archive-vault': item.vaultId,
				title: '在知识库工作台中打开：' + item.note,
				onClick: () => { openArchivedNote(item); },
			},
				h('span', { className: 'vssKbArchiveCardGlyph' }, '📚'),
				h('span', { className: 'vssKbArchiveCardTitle' }, `${copy.archived} · ${title}`),
				item.indexPending ? h('span', { className: 'vssKbArchiveStatus' }, copy.pending) : null,
				h('span', { className: 'vssKbArchiveCardOpen' }, '打开'));
		}
		const reason = ['file-limit', 'item-limit', 'queue-limit'].includes(item.reason) ? copy.quota
			: ['outside-workspace', 'unsupported-format', 'not-a-file', 'invalid-path'].includes(item.reason) ? copy.scope
				: ['missing-target', 'unsafe-target'].includes(item.reason) ? copy.target : copy.unavailable;
		return h('span', { key: i, className: 'vssKbArchiveStatus' }, `${copy[item.status] ?? copy.failed} · ${reason}`);
	}));
}

function install(ctx) {
			// ★ 2026-12-10：Cordis 的 ctx 属性访问受 inject 守卫约束 —— 直接读 `ctx.slots`
			//   （哪怕只是 `ctx.slots?.inject`）在没声明 `slots` 的作用域会抛
			//   `cannot get property "slots" without inject` ⇒ 整个客户端条目激活失败、
			//   页面同步卡片报「本页面的插件未能完成同步」。用 ctx.inject 按需挂载，
			//   与 `desktopWorkbenches` 的写法一致，且不会给整个插件加硬依赖。
			ctx.inject(['slots'], (c) => {
				const slot = 'conversation.chat.turnTail';
				c.effect(() => c.slots.inject(slot, () => c.slots.register({ name: slot, id: 'vssaros-kb-archive-turn', order: 109 }, ArchiveTurnResult)));
			});
			ctx.effect(() => {
				if (document.getElementById(STYLE_ID)) { return undefined; }
				const el = document.createElement('style');
				el.id = STYLE_ID;
				el.textContent = CSS;
				document.head.appendChild(el);
				return () => el.remove();
			}, 'vssaros-kb: workbench styles');
			// ★★ 2026-10-24（终态）：按**小红书工作台**的路线注册面板 —— 宿主 React 树槽位 +
			//   `require('react')` 共享宿主 React + 组件 props 注入。面板内部把
			//   `/x/kb/web/kbSideview.js`（与 IDE 侧栏同一份 bundle）挂到左栏，右栏做正文预览。
			//
			//   这条路线同时解决了两件事：
			//     · 编辑器用 'workbench' 表面时（`dshPluginPageEditorPane.ts:157`）能直接看到**新版 UI**
			//     · 不再依赖 iframe（子框架拿不到宿主凭证）与页面跳转（会顶掉整个壳）
			//   ⚠ 改过子块 `client.kb.js` 必须**再动一下入口 `client.js`**（守卫查 mtime，
			//     且 chunk 的 rev 取自入口文件的 mtime/size —— 不动入口会继续命中 immutable 缓存 ✗）
			ctx.inject(['desktopWorkbenches'], (c) => {
				c.effect(() => c.desktopWorkbenches.register(DESCRIPTOR, KbSafeWorkbenchPanel), 'vssaros-kb: workbench');

				// ★ 2026-11-02 根治（用户：「不同工作台中聊天框的 agent 使用不当，多轮修复始终反复出错」）：
				//   这里原有一整套「自己设知识库专家」的逻辑（inject agentPresets + 候选 id + 每 700ms 轮询 + 回读徽标 +
				//   被抢走就再设回来），**已删除**。它对**全局当前会话**下手，而页签条会同时挂着几个工作台 ⇒
				//   把媒体库 / 商城的会话也改成了知识库专家（真机日志：媒体库会话 resume 报
				//   `Unknown agent preset: vssaros-knowledge-base-expert`）。
				//   现在默认 agent **只由宿主 vssaros-workbenches 设**（对照表 'vssaros/kb' 单值指向
				//   内置 `vssaros-knowledge-base-expert`），且只改知识库自己停靠的那条会话。
			});
			return undefined;
		}

		exports.install = install;
		exports.apply = install;
		exports.inject = [];
		return module.exports;
	},
});
// 2026-10-24 (22): touch after tag filter
// 2026-10-24 (23): touch after graph/tree pane keep-alive
// 2026-10-24 (24): touch after obsidian tree replication
// 2026-10-24 (25): touch after section header redesign
// 2026-10-24 (26): touch after settings panel + vault switch
// 2026-10-24 (27): touch after graph overlay + settings parity
// 2026-10-24 (28): touch after graph overlay absolute fix
// 2026-10-24 (29): touch after graph zoom/pan/hover-labels
// 2026-10-24 (30): touch after vault dropdown + add/attach vault
// 2026-10-24 (31): touch after settings page
// 2026-10-24 (32): touch after settings pane render branch fix
// 2026-10-24 (33): touch after vault-create-by-path
// 2026-10-24 (34): touch after feishu dir-mapping UI
// 2026-10-24 (35): touch after feishu cli/spaces/log routed to dsh
// 2026-10-24 (36): touch after settings page c-is-not-defined fix
// 2026-10-24 (37): touch after feishu cli path + tag buckets
// 2026-10-24 (38): touch after custom dropdowns + dir abs
// 2026-10-24 (39): touch after spaces parser + feedback
// 2026-10-25 (1): touch after wikilink rendering
// 2026-10-25 (2): touch after md render fixes
// 2026-10-25 (3): touch after server-side markdown (markdown-it)
// 2026-10-25 (4): touch after md highlight + vault scan
// 2026-10-25 (5): touch after dropping hand renderer
// 2026-10-25 (6): touch after html disk cache
// 2026-10-25 (7): touch after health report
// 2026-10-25 (8): touch after empty-dir cleanup
// 2026-10-25 (9): touch after broken-link fix
// 2026-10-25 (10): touch after feishu routes moved to dsh
// 2026-10-25 (11): touch after scheduled feishu sync
// 2026-10-25 (12): touch after reindex UI
// 2026-10-25 (13): touch after view-data cache
// 2026-10-25 (14): touch after canvas (mindmap) pane
// 2026-10-25 (15): touch after dedupe (report-only)
// 2026-10-25 (16): touch after review (frontmatter status)
// 2026-10-25 (17): touch after page actions (settings/switch/add vault)
// 2026-10-25 (18): touch after notes-header actions wiring
// 2026-10-25 (19): touch after page report overlays
// 2026-10-25 (20): touch after canvas moved to view layer
// 2026-10-25 (21): touch after legacy action cleanup
// 2026-10-25 (22): touch after /x/kb/doc page rendering
// 2026-10-26 (1): touch after loadDoc html passthrough
// 2026-10-26 (2): touch after openUrl wiring
// 2026-10-26 (3): touch after long-doc perf + link rel
// 2026-10-26 (4): touch after ETag/304 (doc route)
// 2026-10-26 (5): touch after page CSP + external boot scripts
// 2026-10-26 (6): touch after search highlight
// 2026-10-26 (7): touch after editor shortcuts (list continue / save / indent)
// 2026-10-26 (8): touch after codemirror editor (on-demand bundle)
// 2026-10-26 (9): touch after mermaid + doc cache + link feedback
// 2026-10-26 (10): touch after pele (server-side mermaid)
// 2026-10-26 (11): touch after context menu + reveal + pele path fix
// 2026-10-26 (12): touch after sortbar layout + in-view wikilink open
// 2026-10-26 (13): touch after plan B (single-row section head + overflow menu)
// 2026-10-26 (14): touch after right-pane C+D (tabs + thin bar)
