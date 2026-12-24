// @vssaros/dsh-chat-surface — VsSaros branding and project labels in existing official seats.
// Bundled runtime owns layout, titles, presets, workspace picker and view tabs.
window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	chunk: "client.conversationHeader.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const PROJECT_EVENTS = "/x/chat-surface/api/projects/events";
		function pathKey(value) {
			const path = String(value || "").replace(/\\/g, "/").replace(/\/+$/, "");
			return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
		}
		function projectTitle(projects, workspace) {
			const directory = pathKey(workspace?.path);
			const title = (Array.isArray(projects) ? projects : []).find(item => item?.name?.trim() && item?.roots?.some(root => pathKey(root.path) === directory))?.name;
			return title?.trim() || undefined;
		}
		function VssarosHeroMark({ size = 34, className }) {
			return react.createElement("span", { className, "data-vssaros-hero": "1", role: "img", "aria-label": "VsSaros", style: { display: "inline-flex", flex: "none", width: size, height: size } }, react.createElement("svg", { width: size, height: size, viewBox: "0 0 512 512", "aria-hidden": "true" },

				react.createElement("g", { fill: "none", stroke: "#FF5A2E" }, react.createElement("g", { strokeWidth: 16 }, react.createElement("path", { d: "M145.7 169.8 A140 140 0 0 1 366.3 169.8" }), react.createElement("path", { d: "M366.3 342.2 A140 140 0 0 1 145.7 342.2" })), react.createElement("circle", { cx: 256, cy: 256, r: 58, strokeWidth: 30 }))));
		}
		// Mount the bundled picker without copying it; only decorate the displayed project name.
		function useProjectName(query, useWorkspaces, subscribe, read) {
			const live = react.useSyncExternalStore(subscribe, read, read);
			const snapshot = typeof useWorkspaces === "function" ? useWorkspaces(value => value) : {};
			const title = projectTitle(live, snapshot?.items?.find(item => item.workspaceId === snapshot?.currentWorkspaceId));
			react.useLayoutEffect(() => {
				const scope = query?.closest?.("[data-conversation-content]"); if (!scope || !title) { return undefined; }
				let label = scope.querySelector("[data-slot-children=\"conversation.hero.workspace\"] [data-slot-factory^=workspace] button > span");
				for (let node = scope.parentElement; !label && node && node.tagName !== "MAIN"; node = node.parentElement) { label = node.querySelector("button[aria-label=\"选择工作区\"] > span, button[aria-label=\"Choose workspace\"] > span"); }
				if (!label) { return undefined; }
				const original = label.textContent; label.textContent = title; label.setAttribute("data-vssaros-project-name", title);
				return () => { if (label.textContent === title) { label.textContent = original; } label.removeAttribute("data-vssaros-project-name"); };
			}, [query, title]);
		}
		function install(ctx, shell) {
			shell.state.heroSkin = false;
			try {
				ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({ name: "conversation.hero.brand.mark", id: "vssaros-hero-mark" }, VssarosHeroMark));
				shell.state.heroSkin = true;
			} catch (error) { shell.state.error = String(error?.message || error); }
			// The feed is owned by the existing project service; this adapter has no persistence.
			let projects = []; let stream = null; const listeners = new Set();
			const read = () => projects;
			const subscribe = notify => {
				listeners.add(notify);
				if (!stream && typeof EventSource === "function") {
					const current = stream = new EventSource(PROJECT_EVENTS);
					current.onmessage = event => { if (stream !== current) { return; } try { const next = JSON.parse(event.data)?.projects; if (Array.isArray(next)) { projects = next; for (const changed of [...listeners]) { changed(); } } } catch { /* preserve the official label */ } };
				}
				return () => { listeners.delete(notify); if (!listeners.size && stream) { stream.close(); stream = null; } };
			};
			try {
				ctx.slots.inject("conversation.hero.workspace", () => {
					const kind = "conversation.hero.workspace";
					let timer; let stop;
					const entries = () => typeof ctx.slots.entriesOfSlot === "function" ? ctx.slots.entriesOfSlot(kind) : ctx.slots.entries(kind);
					const sync = () => {
						timer = undefined; if (stop) { return; }
						const original = entries().find(item => item.options?.priority !== -10 && item.component);
						if (!original || original.__vssarosProjectNames) { return; }
						original.__vssarosProjectNames = true;
						const Component = original.component;
						const Wrapped = react.forwardRef(function Picker(props, ref) {
							const query = react.useRef(null); const bind = node => { query.current = node; if (typeof ref === "function") { ref(node); } else if (ref) { ref.current = node; } };
							useProjectName(query, props.useWorkspaces, subscribe, read);
							return react.createElement(Component, { ...props, ...original.inject?.(), ref: bind });
						});
						stop = ctx.slots.register({ ...original.options, name: kind, store: original.store, ...(original.inject ? { inject: () => ({}) } : {}), priority: -10 }, Wrapped);
					};
					const off = ctx.slots.subscribe(kind, () => { if (!stop && !timer) { timer = setTimeout(sync); } });
					sync();
					return () => { clearTimeout(timer); off?.(); stop?.(); if (stream) { stream.close(); stream = null; } };
				});
			} catch (error) { shell.state.projectLabelError = String(error?.message || error); }
		try { installNewWindow(ctx, shell); } catch (error) { shell.state.newWindowError = String(error?.message || error); }
		function NewWindowAction({ Button, WindowIcon }) {
			const open = async () => {
				const api = window.vssarosDsh;
				// ★ 2026-12-24：改回走 splitChatPane（与 2026-12-18 f6759a7ae31 之前的页头按钮同一条链路）。
				//   desktop-only（B 方案）没有 workbench ⇒ openDesktopWindow 只被主进程广播成页面事件、IPC 回 true，
				//   壳页 dshDesktop.ts 只消费 splitChatPane ⇒ 点了没反应。splitChatPane 在桌面壳里分屏出一栏新会话，
				//   在 IDE 内嵌聊天页里由 DshPageCommandContribution 另开一扇桌面窗口。
				try {
					if (typeof api?.splitChatPane === "function") { await api.splitChatPane(); }
					else { api?.notify?.("warn", "当前宿主不支持新建会话窗口"); }
				} catch (error) { api?.notify?.("warn", "新建会话窗口失败：" + String(error?.message || error)); }
			};
			if ((typeof Button !== 'function' && typeof Button !== 'object') || typeof WindowIcon !== 'function') { return null; }
			return react.createElement(Button, { variant: 'ghost', size: 'sm', 'aria-label': '新建独立窗口', title: '新建独立窗口', 'data-native-new-window': '1', style: { width: 28, height: 28, padding: 0 }, onClick: open }, react.createElement(WindowIcon, { size: 16 }));
		}
		function installNewWindow(ctx, shell) {
			if (shell.chatOnly || window.vssarosDsh?.chatOnly === true) { return; }
			ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
				name: "conversation.session.header.utilities", id: "vssaros-new-window", order: 30,
				inject: () => {
					const ui = require("@deepseek-ai/dsh-client-ui-primitives/client");
					return { Button: ui.Button, WindowIcon: ui.IconWindowOutlineMedium };
				},
			}, NewWindowAction));
		}
}
		exports.install = install;
		exports.__test = { projectTitle, VssarosHeroMark };
		return module.exports;
	},
});