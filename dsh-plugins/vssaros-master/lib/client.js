window.__ModuleLoader__.load({
	id: "@vssaros/dsh-master",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// src/client/permission-menu.ts
		const DESKTOP = "data-vssaros-chat-only";
		const MENU = "[data-menu-material][data-anchor-side=\"top\"][role=\"menu\"]";
		const TRIGGER = "[data-plugin=\"@deepseek-ai/dsh-client-ui-permission-presets\"][data-slot=\"conversation.input.permission\"] button";
		const PATCH = "data-wb-permission-position";
		const GAP = 4;
		const EDGE = 12;
		const TOLERANCE = 12;
		function restore(menu) {
			menu.removeAttribute(PATCH);
			menu.style.removeProperty("--wb-permission-left");
			menu.style.removeProperty("--wb-permission-top");
		}
		function hitsMenu(menu, rect, width, height) {
			const x = rect.left + rect.width / 2;
			return [
				.25,
				.5,
				.75
			].some((part) => {
				const y = rect.top + rect.height * part;
				return x >= 0 && x < width && y >= 0 && y < height && menu.contains(document.elementFromPoint(x, y));
			});
		}
		function watchPermissionMenu() {
			if (typeof document === "undefined") return;
			let style;
			let frame = 0;
			const moved = /* @__PURE__ */ new Set();
			const elevated = new Set();
			function release(menu) {
				if (elevated.delete(menu)) {
					if (menu.isConnected) menu.hidePopover();
					menu.removeAttribute("popover");
				}
				restore(menu);
				moved.delete(menu);
			}
			function reconcile() {
				frame = 0;
				const menus = document.body.querySelectorAll(`:scope > ${MENU}`);
				for (const menu of moved) {
					if (menu.parentElement === document.body && menu.matches(MENU)) continue;
					release(menu);
				}
				if (!menus.length) return;
				if ([...document.querySelectorAll("[role=\"dialog\"][aria-modal=\"true\"]")].find((el) => el.getClientRects().length && !el.closest("[hidden], [inert], [aria-hidden=\"true\"]") && getComputedStyle(el).visibility === "visible")) {
					for (const menu of moved) release(menu);
					return;
				}
				const width = document.documentElement.clientWidth;
				const height = document.documentElement.clientHeight;
				const anchors = /* @__PURE__ */ new Map();
				for (const button of document.querySelectorAll(TRIGGER)) {
					const anchor = button.parentElement?.style.getPropertyValue("anchor-name");
					if (!anchor || button.disabled || button.closest("[inert], [hidden]")) continue;
					const box = button.getBoundingClientRect();
					if (box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < width && box.top < height && getComputedStyle(button).visibility === "visible") anchors.set(anchor, box);
				}
				for (const menu of menus) {
					const box = anchors.get(menu.style.getPropertyValue("position-anchor"));
					const rect = menu.getBoundingClientRect();
					if (!box || menu.closest("[hidden], [inert], [aria-hidden=\"true\"]") || getComputedStyle(menu).visibility !== "visible" || width <= 24 || height <= 24) {
						if (moved.has(menu)) release(menu);
						continue;
					}
					const clamp = (value, max) => Math.min(Math.max(EDGE, value), Math.max(EDGE, max));
					const place = (size) => {
						const above = box.top - GAP - size.height;
						const below = box.bottom + GAP;
						return {
							left: clamp(box.left, width - size.width - EDGE),
							top: clamp(above >= EDGE || height - below < box.top ? above : below, height - size.height - EDGE)
						};
					};
					const target = place(rect);
					const inView = rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.top >= -1 && rect.right <= width + 1 && rect.bottom <= height + 1;
					const nearButton = Math.abs(rect.left - target.left) <= TOLERANCE && Math.min(Math.abs(rect.bottom - box.top), Math.abs(rect.top - box.bottom), Math.abs(rect.top - target.top)) <= TOLERANCE;
					if (!moved.has(menu) && inView && nearButton && hitsMenu(menu, rect, width, height)) continue;
					if (!style) {
						style = document.createElement("style");
						style.textContent = [
							`[${PATCH}]{position:fixed!important;position-anchor:none!important;position-try-fallbacks:none!important;`,
							"position-visibility:always!important;left:var(--wb-permission-left)!important;top:var(--wb-permission-top)!important;",
							"right:auto!important;bottom:auto!important;max-width:calc(100vw - 24px)!important;max-height:calc(100dvh - 24px)!important;}"
						].join("");
						document.head.append(style);
					}
					const position = ({ left, top }) => {
						menu.style.setProperty("--wb-permission-left", `${left}px`);
						menu.style.setProperty("--wb-permission-top", `${top}px`);
					};
					position(target);
					menu.setAttribute(PATCH, "");
					moved.add(menu);
					// Anchor positioning can yield no usable box. Measure after detaching it.
					position(place(menu.getBoundingClientRect()));
					if (hitsMenu(menu, menu.getBoundingClientRect(), width, height) || elevated.has(menu) || menu.hasAttribute("popover") || typeof menu.showPopover !== "function" || typeof menu.hidePopover !== "function") continue;
					// Keep the original menu node and handlers, but lift it above ordinary stacking contexts.
					menu.setAttribute("popover", "manual");
					try {
						menu.showPopover();
						elevated.add(menu);
						position(place(menu.getBoundingClientRect()));
					} catch {
						menu.removeAttribute("popover");
					}
				}
			}
			function schedule() {
				if (!frame) frame = window.requestAnimationFrame(reconcile);
			}
			const popupObserver = new MutationObserver(schedule);
			const desktopObserver = new MutationObserver(syncDesktop);
			function reset() {
				popupObserver.disconnect();
				window.removeEventListener("resize", schedule);
				document.removeEventListener("scroll", schedule, true);
				if (frame) window.cancelAnimationFrame(frame);
				frame = 0;
				for (const menu of moved) release(menu);
			}
			function syncDesktop() {
				reset();
				if (!document.documentElement.hasAttribute(DESKTOP) || !document.body) return;
				popupObserver.observe(document.body, { childList: true });
				window.addEventListener("resize", schedule);
				document.addEventListener("scroll", schedule, true);
				schedule();
			}
			desktopObserver.observe(document.documentElement, {
				attributes: true,
				attributeFilter: [DESKTOP]
			});
			document.addEventListener("DOMContentLoaded", syncDesktop, { once: true });
			syncDesktop();
			return () => {
				desktopObserver.disconnect();
				document.removeEventListener("DOMContentLoaded", syncDesktop);
				reset();
				style?.remove();
			};
		}
		// src/client/workbench.ts
		const inject = [
			"slots",
			"sidebarRight",
			"sidebarRightTabs",
			"sessions",
			"uiWorkspace",
			"workspaces"
		];
		function apply(ctx) {
			let alive = true;
			ctx.effect(() => () => {
				alive = false;
			});
			ctx.effect(watchPermissionMenu, "vssaros-master: keep desktop permission menu in view");
			Promise.all([require.async("./client.board.js")]).then(([board]) => {
				if (!alive) return;
				board.configureWorkbench(ctx);
				board.registerSidebar(ctx, board.Board);
				ctx.inject([
					"slots",
					"inputTriggers",
					"uiConversation"
				], (c) => board.configureConversation(c));
			}).catch((error) => console.error("[vssaros-master] client load failed", error));
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
