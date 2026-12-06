// @vssaros/dsh-chat-surface — 补位官方 Forge 标记图标（会话行分支/变更状态 + 会话头按钮）。
// 真源：dsh-experimental-client-ui-forge/src/client/mount.ts:370,406,409；
//       SessionRowForge.tsx:62；HeaderButton.tsx:47；session-list.ts:49；glyphs.tsx:89；status.ts:61。
// 本仓用 mirrorSessionRowSlots(client.workspaces.js:69) 把官方行槽搬成 vssaros.* 私有槽，
// 用 mirrorHeaderSlot(client.conversationHeader.js:60) 搬运官方页头槽；官方 forge bundle 缺席时
// 这些槽里没有任何贡献 ⇒ 会话行/聊天框看不到标记。本 chunk 只在官方贡献缺席时补位，绝不双份。
window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	chunk: "client.forgeMarkers.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const ROW_SLOT = "sidebar.session.row.trailing";
		const HEADER_SLOT = "conversation.session.header.utilities";
		const ROW_ID = "vssaros-forge-markers.row";
		const HEADER_ID = "vssaros-forge-markers.header";
		const STYLE_TAG = "data-vssaros-forge-markers-style";
		const URGENCY = Object.freeze({ blocked: 0, open: 1, draft: 2, unknown: 3, merged: 4, closed: 5 });
		const TONE_LABEL = Object.freeze({ open: "开放", blocked: "需要处理", draft: "草稿", merged: "已合并", closed: "已关闭", unknown: "未知" });
		const CHECKS_LABEL = Object.freeze({ pending: "检查进行中", success: "检查通过", failure: "检查失败" });
		const BRANCH_ENDS = [["circle", { cx: "4", cy: "3.5", r: "1.6" }], ["circle", { cx: "4", cy: "12.5", r: "1.6" }], ["circle", { cx: "12", cy: "12.5", r: "1.6" }]];
		const TOWARD_BASE = [["path", { d: "M12 10.9V6.6C12 5.5 11.1 4.6 10 4.6H8.2" }], ["path", { d: "M9.6 3L8 4.6L9.6 6.2" }]];
		const SHAPES = Object.freeze({
			open: [...BRANCH_ENDS, ["path", { d: "M4 5.1V10.9" }], ...TOWARD_BASE],
			unknown: [...BRANCH_ENDS, ["path", { d: "M4 5.1V10.9" }], ...TOWARD_BASE],
			blocked: [["path", { d: "M2.6 2.1L5.4 4.9M5.4 2.1L2.6 4.9" }], ["circle", { cx: "4", cy: "12.5", r: "1.6" }], ["circle", { cx: "12", cy: "12.5", r: "1.6" }], ["path", { d: "M4 5.6V10.9" }], ...TOWARD_BASE],
			draft: [...BRANCH_ENDS, ["path", { d: "M4 5.1V10.9M12 10.4V9.6M12 7.9V7.1M12 5.4V4.6" }]],
			merged: [["circle", { cx: "4.5", cy: "3.5", r: "1.6" }], ["circle", { cx: "4.5", cy: "12.5", r: "1.6" }], ["circle", { cx: "11.5", cy: "8", r: "1.6" }], ["path", { d: "M4.5 5.1V10.9M4.5 5.1C4.5 7 6.5 8 9.9 8" }]],
			closed: [...BRANCH_ENDS, ["path", { d: "M4 5.1V10.9M12 10.9V8.6M10.4 3.2L13.6 6.4M13.6 3.2L10.4 6.4" }]],
		});
		const HEAD = Object.freeze({ open: [12, 12.5], unknown: [12, 12.5], blocked: [12, 12.5], draft: [12, 12.5], merged: [11.5, 8], closed: [12, 12.5] });

		function injectStyle() {
			try {
				if (typeof document === "undefined" || document.querySelector("[" + STYLE_TAG + "]")) { return; }
				const st = document.createElement("style");
				st.setAttribute(STYLE_TAG, "1");
				st.textContent = ""
					+ ".vssaros-forge-row-icon{display:inline-flex;flex:none;align-items:center;justify-content:center;height:20px;color:var(--dsw-alias-label-tertiary,currentColor)}"
					+ ".vssaros-forge-row-icon svg{display:block}"
					+ ".vssaros-forge-glyph{stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}"
					+ ".vssaros-forge-glyph[data-tone='merged']{color:var(--dsw-alias-state-done-primary,#3fb950)}"
					+ ".vssaros-forge-glyph[data-tone='closed']{color:var(--dsw-alias-state-error-primary,#f85149)}"
					+ ".vssaros-forge-glyph[data-tone='blocked']{color:var(--dsw-alias-state-warn-primary,#e2a03f)}"
					+ ".vssaros-forge-glyph [data-checks='success']{fill:var(--dsw-alias-state-done-primary,#3fb950)}"
					+ ".vssaros-forge-glyph [data-checks='failure']{fill:var(--dsw-alias-state-error-primary,#f85149)}"
					+ ".vssaros-forge-glyph [data-checks='pending']{fill:var(--dsw-alias-state-warn-primary,#e2a03f)}"
					+ ".vssaros-forge-header{display:inline-flex;align-items:center;justify-content:center;height:22px;min-width:22px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}"
					+ ".vssaros-forge-header:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}"
					+ ".vssaros-forge-header svg{display:block}"
					+ ".vssaros-forge-header-dot{position:absolute;right:3px;top:3px;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary,#f85149)}"
					+ ".vssaros-forge-header-wrap{position:relative;display:inline-flex;align-items:center}";
				document.head.appendChild(st);
			} catch { /* 无 document：离线守卫 */ }
		}
		function changeGlyph(tone, checks, size, label) {
			const shape = SHAPES[tone] || SHAPES.unknown;
			const children = shape.map(([tag, attrs], i) => react.createElement(tag, Object.assign({ key: i }, attrs)));
			if (checks && CHECKS_LABEL[checks]) {
				const [cx, cy] = HEAD[tone] || HEAD.unknown;
				children.push(react.createElement("circle", { key: "checks", cx, cy, r: "2.3", stroke: "none", "data-checks": checks }));
			}
			return react.createElement("svg", {
				width: size, height: size, viewBox: "0 0 16 16", fill: "none",
				className: "vssaros-forge-glyph", "data-tone": tone, "data-forge-glyph": tone,
				"aria-hidden": label ? undefined : "true", role: label ? "img" : undefined, "aria-label": label,
			}, children);
		}
		function branchGlyph(size) {
			return react.createElement("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
				react.createElement("circle", { cx: "4", cy: "3.5", r: "1.6", stroke: "currentColor", strokeWidth: 1.3 }),
				react.createElement("circle", { cx: "4", cy: "12.5", r: "1.6", stroke: "currentColor", strokeWidth: 1.3 }),
				react.createElement("circle", { cx: "12", cy: "8", r: "1.6", stroke: "currentColor", strokeWidth: 1.3 }),
				react.createElement("path", { d: "M4 5.1v5.8M5.6 3.5H8a4 4 0 0 1 4 4M5.6 12.5H8", stroke: "currentColor", strokeWidth: 1.3 }));
		}
		/** 与 status.ts:61 toneOf 同口径；state null ⇒ unknown。 */
		function toneOf(snapshot) {
			if (!snapshot) { return "unknown"; }
			if (snapshot.state !== undefined && snapshot.state !== null && snapshot.state !== "open") { return String(snapshot.state); }
			if (snapshot.draft) { return "draft"; }
			if (snapshot.checksRollup === "failure" || snapshot.reviewDecision === "changes-requested" || snapshot.mergeability === "conflicting") { return "blocked"; }
			return "open";
		}
		/** 与官方 worktree.ts:78 的 within 同口径：path 是 root 或位于 root 之内。 */
		function withinWorktree(root, path) {
			const n = p => String(p).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
			const r = n(root), c = n(path);
			return !!r && !!c && (c === r || c.startsWith(r + "\\"));
		}
		/** 官方 worktree 投影（created[]）里当前 cwd 所在、且属于本会话的那条 checkout。取最新一条。 */
		function worktreeProjectionOf(values, cwd) {
			const created = values && Array.isArray(values.worktree) ? values.worktree : [];
			for (let i = created.length - 1; i >= 0; i--) {
				const entry = created[i];
				const w = entry && entry.worktree;
				if (!w || typeof w !== "object" || entry.owned === false || typeof w.path !== "string" || !w.path) { continue; }
				if (typeof cwd === "string" && cwd && !withinWorktree(w.path, cwd)) { continue; }
				return w;
			}
			return null;
		}
		/** session-list.ts:49 同口径：forgeWorktree + 未 dismissed 的 forgeChangeRequests，按紧急度排；
		 *  forgeWorktree 缺席时回退官方 worktree 投影（create_worktree 只写这一条）。 */
		function forgeFacts(values, states, cwd) {
			const byUrl = states instanceof Map ? states : new Map(Object.entries(states || {}));
			const worktree = values && values.forgeWorktree ? values.forgeWorktree : worktreeProjectionOf(values, cwd);
			const bindings = values && Array.isArray(values.forgeChangeRequests) ? values.forgeChangeRequests : [];
			const changeRequests = bindings.filter(b => b && !b.dismissed && typeof b.url === "string")
				.map(b => ({ url: b.url, state: byUrl.get(b.url), tone: toneOf(byUrl.get(b.url)) }))
				.sort((a, b) => (URGENCY[a.tone] ?? 99) - (URGENCY[b.tone] ?? 99));
			return { worktree, changeRequests };
		}
		function rowChecks(entry) {
			if (!entry.state || entry.tone === "merged" || entry.tone === "closed") { return undefined; }
			return entry.state.checksRollup === "none" || !entry.state.checksRollup ? undefined : entry.state.checksRollup;
		}
		function stateLine(entry) {
			const checks = rowChecks(entry);
			const state = TONE_LABEL[entry.tone] || TONE_LABEL.unknown;
			return checks && CHECKS_LABEL[checks] ? state + " · " + CHECKS_LABEL[checks] : state;
		}
		function snapshotOf(source, selector) {
			try { return typeof source === "function" ? source(selector) : null; } catch { return null; }
		}
		/** 最小可订阅快照：远端帧到达时通知所有行/头组件重算。 */
		function createSource(initial) {
			let value = initial;
			const listeners = new Set();
			return {
				getSnapshot: () => value,
				subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
				set: next => { value = next; for (const listener of [...listeners]) { listener(); } },
			};
		}
		/** 官方 mount.ts:400 同款：一条 changeRequestStates 流服务所有行。 */
		function followStates(ctx, source) {
			let service = null;
			try { service = typeof ctx.get === "function" ? ctx.get("remote.forgePanel") : null; } catch { /* 服务未就绪 */ }
			if (!service || typeof service.changeRequestStates !== "function") { return () => {}; }
			const controller = new AbortController();
			try {
				const stream = service.changeRequestStates(controller.signal);
				if (stream && typeof stream[Symbol.asyncIterator] === "function") {
					void (async () => {
						try {
							for await (const frame of stream) {
								if (controller.signal.aborted) { break; }
								const states = new Map(source.getSnapshot().state || []);
								if (frame && frame.state && typeof frame.state.forEach === "function") { frame.state.forEach((value, key) => states.set(key, value)); }
								source.set({ state: states });
							}
						} catch { /* 远端缺席时保持空表 */ }
					})();
				}
			} catch { /* 远端缺席时保持空表 */ }
			return () => controller.abort();
		}
		/** 官方 HeaderButton 的 usePanel 真源：remote.forgePanel.follow(sessionId, signal)，断线重连重跟。 */
		function followPanel(ctx, shell, source) {
			let service = null;
			try { service = typeof ctx.get === "function" ? ctx.get("remote.forgePanel") : null; } catch { /* 服务未就绪 */ }
			if (!service || typeof service.follow !== "function") { return () => {}; }
			const bridge = shell && shell.bridge || {};
			const state = shell && shell.state || {};
			let sessionId = state.sessionId || bridge.sessionId || null;
			let stop = () => {};
			let disposed = false;
			const follow = () => {
				stop();
				source.set({ state: null });
				if (!sessionId) { return; }
				const controller = new AbortController();
				let stream = null;
				stop = () => { controller.abort(); if (stream && typeof stream.dispose === "function") { stream.dispose(); } };
				void (async () => {
					try {
						stream = service.follow(sessionId, controller.signal);
						for await (const frame of stream) {
							if (disposed || controller.signal.aborted) { break; }
							source.set({ state: frame });
						}
					} catch { /* 远端缺席时不编造状态 */ }
				})();
			};
			const reset = typeof ctx.on === "function" ? ctx.on("connection/reset", follow) : null;
			const onRebind = event => {
				const next = event && event.detail && event.detail.sessionId;
				if (typeof next === "string" && next && next !== sessionId) { sessionId = next; follow(); }
			};
			if (typeof window !== "undefined" && window.addEventListener) { window.addEventListener("vssaros-dsh-rebind", onRebind); }
			follow();
			return () => {
				disposed = true;
				if (typeof reset === "function") { reset(); }
				stop();
				if (typeof window !== "undefined" && window.removeEventListener) { window.removeEventListener("vssaros-dsh-rebind", onRebind); }
			};
		}
		function sessionValues(useSessions, sessionId) {
			const list = snapshotOf(useSessions, state => state && state.byId ? state.byId[sessionId] : undefined);
			if (!list) { return null; }
			if (list.projectionValues) { return list.projectionValues; }
			if (list.projections && list.projections.values) { return list.projections.values; }
			const projections = snapshotOf(useSessions, state => state && state.projectionsBySession ? state.projectionsBySession[sessionId] : undefined);
			return projections && projections.values ? projections.values : null;
		}
		function officialPresent(slots, name, id) {
			try {
				return typeof slots.entries === "function" && slots.entries(name).some(e => e && e.options && e.options.id === id);
			} catch { return false; }
		}
		function hasOfficialForge(slots) {
			return officialPresent(slots, ROW_SLOT, "forge-panel.row") || officialPresent(slots, HEADER_SLOT, "forge-panel");
		}

		function RowMarkers(props) {
			const sessionId = props && (props.sessionId || props.id);
			const useSessions = props && props.useSessions;
			const useStates = props && props.useStates;
			const values = sessionValues(useSessions, sessionId);
			const cwd = (values && typeof values.workingDirectory === "string" && values.workingDirectory)
				|| snapshotOf(useSessions, state => state && state.byId ? state.byId[sessionId] && state.byId[sessionId].cwd : undefined) || "";
			const states = snapshotOf(useStates, snapshot => snapshot && snapshot.state ? snapshot.state : null) || new Map();
			const facts = forgeFacts(values, states, cwd);
			const top = facts.changeRequests[0];
			const checks = top ? rowChecks(top) : undefined;
			if (!facts.worktree && !top) { return null; }
			return react.createElement(react.Fragment, null,
				facts.worktree ? react.createElement("span", {
					className: "vssaros-forge-row-icon", role: "img", "aria-label": "worktree",
					"data-forge-row-worktree": "1", title: "worktree",
				}, branchGlyph(13)) : null,
				top ? react.createElement("span", {
					className: "vssaros-forge-row-icon", role: "img",
					"aria-label": stateLine(top), "data-forge-row-change": top.tone,
					title: stateLine(top),
				}, changeGlyph(top.tone, checks, 14)) : null);
		}
		function HeaderMarker(props) {
			const usePanel = props && props.usePanel;
			const visible = snapshotOf(usePanel, snapshot => {
				const state = snapshot && snapshot.state;
				if (!state) { return false; }
				return (Array.isArray(state.changeRequests) && state.changeRequests.length > 0)
					|| (state.checkout && (state.checkout.state === "ready" || state.checkout.state === "failed"))
					|| (state.checkout && state.checkout.state === "pending" && state.repository !== null && state.repository !== undefined);
			});
			if (!visible) { return null; }
			const attention = snapshotOf(usePanel, snapshot => {
				const list = snapshot && snapshot.state && snapshot.state.changeRequests;
				return Array.isArray(list) && list.some(entry => toneOf(entry && entry.snapshot) === "blocked");
			});
			const toggle = props && props.toggle;
			const pressed = typeof props.useVisible === "function" ? snapshotOf(props.useVisible, current => current) : false;
			return react.createElement("span", { className: "vssaros-forge-header-wrap" },
				react.createElement("button", {
					type: "button", className: "vssaros-forge-header",
					"aria-label": attention ? "变更请求需要处理" : "变更请求", "aria-pressed": !!pressed,
					"data-forge-header": "1", "data-vssaros-forge-header": "1",
					onClick: () => { if (typeof toggle === "function") { toggle(!!pressed); } },
				}, changeGlyph("open", undefined, 16)),
				attention ? react.createElement("i", { className: "vssaros-forge-header-dot", "data-forge-attention": "1", "aria-hidden": "true" }) : null);
		}

		function install(ctx, shell) {
			const slots = ctx && ctx.slots;
			if (!slots || typeof slots.inject !== "function" || typeof slots.register !== "function") { return; }
			const state = shell && shell.state || {};
			if (state.vssarosForgeMarkers) { return; }
			if (hasOfficialForge(slots)) { state.vssarosForgeMarkers = { skipped: "official-forge-present" }; return; }
			injectStyle();
			const effects = [];
			const sessions = typeof ctx.get === "function" ? ctx.get("sessions") : null;
			const useSessions = sessions && sessions.list && typeof sessions.list.subscribe === "function"
				? selector => react.useSyncExternalStore(sessions.list.subscribe, () => selector(sessions.list.getSnapshot()))
				: () => null;
			const statesSource = createSource({ state: new Map() });
			const panelSource = createSource({ state: null });
			const stopStates = followStates(ctx, statesSource);
			const stopPanel = followPanel(ctx, shell, panelSource);
			const useStates = selector => react.useSyncExternalStore(statesSource.subscribe, () => selector(statesSource.getSnapshot()));
			const usePanel = selector => react.useSyncExternalStore(panelSource.subscribe, () => selector(panelSource.getSnapshot()));
			const injectFace = () => ({ hooks: { states: statesSource, sessions: sessions && sessions.list, panel: panelSource }, useSessions, useStates, usePanel, useVisible: current => current, toggle: () => {} });
			try {
				effects.push(slots.inject(ROW_SLOT, () => slots.register({
					name: ROW_SLOT, id: ROW_ID, order: 11, inject: injectFace,
				}, RowMarkers)));
				effects.push(slots.inject(HEADER_SLOT, () => slots.register({
					name: HEADER_SLOT, id: HEADER_ID, order: -7, inject: injectFace,
				}, HeaderMarker)));
			} catch (error) {
				for (const dispose of effects.reverse()) { if (typeof dispose === "function") { dispose(); } }
				state.vssarosForgeMarkersError = String((error && error.message) || error);
				return;
			}
			state.vssarosForgeMarkers = { row: ROW_ID, header: HEADER_ID, source: "official-forge-replica" };
			if (typeof ctx.effect === "function") { ctx.effect(() => () => { stopStates(); stopPanel(); }); }
		}
		exports.install = install;
		exports.__test = { forgeFacts, toneOf, rowChecks, stateLine, withinWorktree, worktreeProjectionOf, ROW_SLOT, HEADER_SLOT, ROW_ID, HEADER_ID, RowMarkers, HeaderMarker, hasOfficialForge };
		return module.exports;
	}
});
