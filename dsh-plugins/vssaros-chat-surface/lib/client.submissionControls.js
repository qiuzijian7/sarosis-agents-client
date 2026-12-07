/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	chunk: "client.submissionControls.js",
	factory: require => {
		const react = require("react");
		const installed = new WeakSet();
		function createStopFeedback() {
			const snapshots = new Map();
			const listeners = new Set();
			const publish = () => { for (const listener of listeners) { listener(); } };
			return {
				getSnapshot: sid => snapshots.get(sid) ?? null,
				subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
				update(value) {
					if (!value || typeof value.sessionId !== "string" || typeof value.rpcId !== "string"
						|| !["requesting", "received", "failed"].includes(value.phase)) { return; }
					const previous = snapshots.get(value.sessionId);
					if (value.phase !== "requesting" && previous?.rpcId !== value.rpcId) { return; }
					snapshots.set(value.sessionId, { rpcId: value.rpcId, phase: value.phase, elapsedMs: value.elapsedMs });
					publish();
				},
				finish(sid) { if (snapshots.delete(sid)) { publish(); } },
				dispose() { listeners.clear(); snapshots.clear(); },
			};
		}
		function install(ctx, shell) {
			if (!ctx.slots?.inject || !ctx.effect || installed.has(ctx)) { return; }
			installed.add(ctx);
			ctx.effect(() => {
				const feedback = createStopFeedback();
				let reportedAcceptance = false;
				const receive = event => {
					feedback.update(event.detail);
					if (shell?.state) { shell.state.stopTransport = event.detail; }
				};
				window.addEventListener("vssaros-stop-transport", receive);
				function StopFeedback({ sessionId, useSession }) {
					const state = react.useSyncExternalStore(feedback.subscribe, () => feedback.getSnapshot(sessionId));
					const running = useSession(session => session.running);
					const error = useSession(session => session.promptError?.op === "cancel" ? session.promptError.error : null);
					// DSH sets promptAttempted in acceptPrompt, after a receipt or matching Host inbox event.
					const accepted = useSession(session => session.promptAttempted === true);
					react.useEffect(() => {
						if (accepted && !reportedAcceptance && window.vssarosDshStartup) {
							reportedAcceptance = true;
							window.vssarosDshStartup.promptAccepted();
						}
					}, [accepted]);
					react.useEffect(() => { if (!running) { feedback.finish(sessionId); } }, [running, sessionId, state]);
					if (!running || !state) { return null; }
					const failed = state.phase === "failed" || error;
					const message = failed ? "停止请求未成功，请再次点击停止按钮重试。"
						: state.phase === "received" ? "已收到停止回执，等待当前操作退出…" : "正在请求停止生成…";
					return react.createElement("div", { "data-vssaros-stop-feedback": sessionId, role: failed ? "alert" : "status",
						style: { padding: "6px 12px", fontSize: 12, color: "var(--dsw-alias-label-secondary, currentColor)" } }, message);
				}
				const stopDock = ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
					name: "conversation.input.dock", id: "vssaros-stop-feedback", order: -35,
				}, StopFeedback));
				return async () => {
					window.removeEventListener("vssaros-stop-transport", receive);
					feedback.dispose();
					installed.delete(ctx);
					if (typeof stopDock === "function") { await stopDock(); }
					else { await stopDock?.dispose?.(); }
				};
			}, "vssaros: official stop feedback");
		}
		return { install, __test: { createStopFeedback } };
	},
});
