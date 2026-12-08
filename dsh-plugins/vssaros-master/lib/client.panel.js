window.__ModuleLoader__.load({
	id: "@vssaros/dsh-master",
	chunk: "client.panel.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		let react = require("react");
		react = __toESM(react, 1);
		// src/client/dashboard-data.ts
		const emptyFilters = {
			query: "",
			state: "",
			owner: "",
			from: "",
			to: "",
			scope: "active"
		};
		function filterDashboardTasks(tasks, f) {
			const query = f.query.trim().toLocaleLowerCase();
			return tasks.filter((t) => {
				if (f.scope === "active" && (t.hidden || t.archived)) return false;
				if (f.scope === "archived" && !t.archived) return false;
				if (f.scope === "hidden" && !t.hidden) return false;
				if (f.lane && taskLane(t) !== f.lane) return false;
				if (f.state && t.state !== f.state) return false;
				if (f.owner && t.owner !== f.owner) return false;
				const day = (t.created ?? "").slice(0, 10);
				if (f.from && day < f.from) return false;
				if (f.to && day > f.to) return false;
				return !query || [
					t.id,
					t.title,
					t.alias,
					t.owner,
					t.lastLine
				].filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
			}).sort((a, b) => Number(!!b.focus) - Number(!!a.focus) || (b.updated ?? "").localeCompare(a.updated ?? "") || a.id.localeCompare(b.id));
		}
		function taskLane(t) {
			if (t.closed || ["完成", "取消"].includes(t.state)) return "closed";
			if (t.state === "受阻" || t.state === "失败") return "blocked";
			if (t.openAsks || [
				"待验收",
				"等你定",
				"等你看"
			].includes(t.state)) return "waiting";
			return "running";
		}
		const lanes = [
			{
				id: "running",
				title: "进行中"
			},
			{
				id: "waiting",
				title: "待处理"
			},
			{
				id: "blocked",
				title: "受阻 / 失败"
			},
			{
				id: "closed",
				title: "已结束"
			}
		];
		function dashboardCounts(data) {
			const tasks = data?.tasks ?? [];
			return {
				total: tasks.length,
				running: tasks.filter((t) => taskLane(t) === "running").length,
				waiting: tasks.filter((t) => taskLane(t) === "waiting").length,
				blocked: tasks.filter((t) => taskLane(t) === "blocked").length,
				closed: tasks.filter((t) => taskLane(t) === "closed").length,
				asks: (data?.asks ?? []).length,
				approvals: (data?.waiting ?? []).length
			};
		}
		/** 状态分布（环形图 / 堆叠条）：与 KPI、看板共用同一批 tasks 和 taskLane，保证图上数字 == 状态里的数字。 */
		function statusSlices(tasks) {
			const by = /* @__PURE__ */ new Map();
			for (const t of tasks) {
				const k = taskLane(t);
				by.set(k, (by.get(k) ?? 0) + 1);
			}
			return lanes.map((l) => ({
				id: l.id,
				title: l.title,
				value: by.get(l.id) ?? 0
			}));
		}
		/** YYYY-MM-DD 减 n 天（纯日期运算，不依赖本地时区）。 */
		function shiftDay(ymd, delta) {
			const ms = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
			return new Date(ms + delta * 864e5).toISOString().slice(0, 10);
		}
		/**
		* 最近 days 天的"任务有更新"趋势（折线图）。today 传服务端状态的北京时间 YYYY-MM-DD HHMM（取前 10 位），
		* 不读 Date.now() ⇒ 纯函数、可单测、同一份 state 永远同一张图。没有 updated 的任务不计入任何一天。
		*/
		function dailyActivity(tasks, today, days = 7) {
			const end = (today || "").slice(0, 10);
			if (!/^\d{4}-\d\d-\d\d$/.test(end)) return [];
			const out = [];
			for (let i = days - 1; i >= 0; i--) {
				const day = shiftDay(end, -i);
				out.push({
					day,
					value: tasks.filter((t) => (t.updated ?? "").slice(0, 10) === day).length
				});
			}
			return out;
		}
		/** 闸门进度（详情抽屉 stepper）：四态归一 + 已验收数 / 总数。 */
		function gateProgress(gates) {
			const list = Array.isArray(gates) ? gates : [];
			const label = (s) => s === "passed" ? "已验收" : s === "rejected" ? "打回" : s === "current" ? "进行中" : "未验收";
			return {
				total: list.length,
				passed: list.filter((g) => g?.state === "passed").length,
				items: list.map((g) => ({
					gate: String(g?.gate ?? ""),
					state: String(g?.state ?? "seen"),
					label: label(String(g?.state ?? "seen"))
				}))
			};
		}
		// src/client/dashboard-actions.ts
		/** One compact, keyboard-reachable control row shared by board cards and the list table. */
		function taskActionButtons(h, t, o) {
			if (o.readonly) return null;
			const disabled = o.busy;
			const icon = (key, label, text, onClick, title = label) => h("button", {
				key,
				type: "button",
				className: "wb-btn is-ghost wbm-icon",
				"aria-label": `${label} ${t.id}`,
				title,
				disabled,
				"data-wbm-action": key,
				onClick
			}, text);
			const actions = [icon("focus", t.focus ? "取消置顶" : "置顶", t.focus ? "★" : "☆", o.onFocus, t.focus ? "取消置顶" : "置顶到 ★ Focus"), icon("alias", "设置别名", "✎", o.onAliasStart, "给任务起一个自己好记的叫法")];
			if (t.archived) actions.push(icon("restore", "恢复", "↺", () => o.onViewAction("restore"), "回到当前任务"));
			else if (t.hidden) actions.push(icon("unhide", "取消收起", "↩", () => o.onViewAction("unhide"), "回到当前任务"));
			else {
				actions.push(icon("hide", "收起", "–", () => o.onViewAction("hide"), "只是列表里不显示；有新回报或新的提问会自动回来"));
				if (t.closed && !t.openAsks) actions.push(icon("archive", "归档", "▣", () => o.onViewAction("archive"), "移入已归档"));
			}
			if (o.editing) actions.push(h("div", {
				key: "alias-form",
				className: "wbm-alias-form"
			}, h("input", {
				className: "wb-input",
				type: "text",
				"aria-label": "任务别名",
				placeholder: "4–20 个字，空 = 恢复原标题",
				maxLength: 20,
				value: o.aliasDraft,
				onChange: (e) => o.onAliasDraft(e.target.value),
				onKeyDown: (e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						o.onAliasSave();
					}
					if (e.key === "Escape") o.onAliasCancel();
				}
			}), h("button", {
				type: "button",
				className: "wb-btn is-ghost wbm-icon",
				"aria-label": "保存别名",
				title: "保存别名",
				disabled,
				onClick: o.onAliasSave
			}, "✓"), h("button", {
				type: "button",
				className: "wb-btn is-ghost wbm-icon",
				"aria-label": "取消别名",
				title: "取消别名",
				onClick: o.onAliasCancel
			}, "✕")));
			return h("div", {
				className: "wbm-task-actions",
				"data-wbm-task-actions": t.id
			}, ...actions);
		}
		// src/client/blueprint-data.ts
		/** 三态 [x]/[_]/[ ] 的展示色（只准用白名单令牌）。 */
		const MARK_COLOR = {
			done: "var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary))",
			running: "var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary))",
			blocked: "var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary))",
			open: "var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))"
		};
		const OPEN_COLOR$1 = "var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))";
		const NODE_W = 168;
		const NODE_H = 50;
		const COL_GAP = 100;
		const ROW_GAP = 20;
		const PAD = 30;
		const MIN_W$1 = 360;
		const MIN_H = 220;
		/** 布局：层=列（左→右），层内按拓扑序（上→下）；关键路径 / 环 / 缺依赖打标。 */
		function layoutBlueprint(bp) {
			const nodes = Array.isArray(bp.nodes) ? bp.nodes : [];
			const edges = Array.isArray(bp.edges) ? bp.edges : [];
			const layers = Array.isArray(bp.layers) ? bp.layers : [];
			const topo = Array.isArray(bp.topo) ? bp.topo : [];
			const criticalPath = Array.isArray(bp.criticalPath) ? bp.criticalPath : [];
			const warnings = Array.isArray(bp.warnings) ? bp.warnings : [];
			const criticalEdges = /* @__PURE__ */ new Set();
			for (let i = 0; i + 1 < criticalPath.length; i++) {
				const a = criticalPath[i], b = criticalPath[i + 1];
				if (a && b) criticalEdges.add(`${a}->${b}`);
			}
			const criticalNodes = new Set(criticalPath);
			const cycleNodes = /* @__PURE__ */ new Set();
			const missingNodes = /* @__PURE__ */ new Set();
			for (const w of warnings) {
				if (!w.tasks || w.kind !== "cycle" && w.kind !== "missing") continue;
				for (const t of w.tasks) if (w.kind === "cycle") cycleNodes.add(t);
				else missingNodes.add(t);
			}
			const topoIndex = new Map(topo.map((id, i) => [id, i]));
			const byLayer = /* @__PURE__ */ new Map();
			for (const l of layers) byLayer.set(l, []);
			for (const n of nodes) {
				const l = byLayer.has(n.layer) ? n.layer : "__其他__";
				if (!byLayer.has(l)) byLayer.set(l, []);
				byLayer.get(l).push(n);
			}
			const colNames = [...byLayer.keys()];
			for (const l of colNames) byLayer.get(l).sort((a, b) => (topoIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (topoIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
			const pos = /* @__PURE__ */ new Map();
			const layerLayouts = [];
			let maxRows = 1;
			colNames.forEach((l, ci) => {
				const arr = byLayer.get(l);
				maxRows = Math.max(maxRows, arr.length);
				const x = PAD + ci * 268;
				layerLayouts.push({
					name: l,
					x,
					count: arr.length
				});
				arr.forEach((n, ri) => pos.set(n.id, {
					x,
					y: PAD + ri * 70
				}));
			});
			return {
				width: Math.max(MIN_W$1, 60 + Math.max(1, colNames.length) * 268 - COL_GAP),
				height: Math.max(MIN_H, 60 + maxRows * 70 - ROW_GAP),
				nodes: nodes.map((n) => {
					const p = pos.get(n.id) ?? {
						x: PAD,
						y: PAD
					};
					return {
						x: p.x,
						y: p.y,
						w: NODE_W,
						h: NODE_H,
						id: n.id,
						title: n.title,
						owner: n.owner,
						mark: n.mark,
						state: n.state,
						layer: n.layer,
						gate: n.gate,
						budget: n.budget,
						oracle: n.oracle,
						critical: criticalNodes.has(n.id),
						cyc: cycleNodes.has(n.id),
						missing: missingNodes.has(n.id),
						color: MARK_COLOR[n.mark] ?? OPEN_COLOR$1
					};
				}),
				edges: edges.map((e) => {
					const a = pos.get(e.from), b = pos.get(e.to);
					const critical = criticalEdges.has(`${e.from}->${e.to}`);
					const missing = !!e.missing;
					const cyc = cycleNodes.has(e.from) && cycleNodes.has(e.to);
					let path = "";
					if (a && b) {
						const sx = a.x + NODE_W, sy = a.y + NODE_H / 2;
						const tx = b.x, ty = b.y + NODE_H / 2;
						const mx = (sx + tx) / 2;
						path = `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`;
					}
					return {
						path,
						from: e.from,
						to: e.to,
						critical,
						missing,
						cyc
					};
				}),
				layers: layerLayouts,
				criticalSet: criticalNodes,
				cycleSet: cycleNodes,
				warnings,
				source: bp.source ?? "derived",
				empty: nodes.length === 0
			};
		}
		/** 缩放钳制区间（与 useZoom 的 [0.5, 3] 保持一致）。 */
		const ZOOM_MIN = .5;
		/** 钳制倍率到 [ZOOM_MIN, ZOOM_MAX]；非有限值回落 1。纯函数。 */
		function clampZoom(z) {
			if (!Number.isFinite(z)) return 1;
			return Math.min(3, Math.max(ZOOM_MIN, z));
		}
		/**
		* 以 (px, py) 为不动点缩放：缩放前后该点对应的画布内容位置不变。
		* 纯函数：给定 (view, 目标倍率, 指针) 唯一确定新变换。
		*/
		function zoomAt(view, nextZ, px, py) {
			const z = clampZoom(nextZ);
			const cx = (px - view.tx) / view.z;
			const cy = (py - view.ty) / view.z;
			return {
				z,
				tx: px - cx * z,
				ty: py - cy * z
			};
		}
		/** 把位移覆盖应用到布局上，返回新布局（nodes 坐标平移、edges 路径按新坐标重算）。纯函数。 */
		function applyNodeOffsets(L, offsets) {
			if (!new Set(Object.keys(offsets)).size) return L;
			const nodes = L.nodes.map((n) => {
				const o = offsets[n.id];
				return o ? {
					...n,
					x: n.x + o.dx,
					y: n.y + o.dy
				} : n;
			});
			const pos = new Map(nodes.map((n) => [n.id, {
				x: n.x,
				y: n.y
			}]));
			const edges = L.edges.map((e) => {
				const a = pos.get(e.from), b = pos.get(e.to);
				if (!a || !b) return e;
				const sx = a.x + NODE_W, sy = a.y + NODE_H / 2;
				const tx = b.x, ty = b.y + NODE_H / 2;
				const mx = (sx + tx) / 2;
				return {
					...e,
					path: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`
				};
			});
			return {
				...L,
				nodes,
				edges
			};
		}
		/** 命中测试：返回 (x, y) 处最上层的节点 id（无则 null）。纯函数。 */
		function hitTestNode(L, x, y) {
			for (const n of [...L.nodes].reverse()) if (x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h) return n.id;
			return null;
		}
		/** 归一化选区矩形（任意两角 → x/y/w/h，w/h 非负）。纯函数。 */
		function normalizeRect(x1, y1, x2, y2) {
			return {
				x: Math.min(x1, x2),
				y: Math.min(y1, y2),
				w: Math.abs(x2 - x1),
				h: Math.abs(y2 - y1)
			};
		}
		/** 框选：返回与矩形相交的节点 id（相交即入选，不要求完全包含）。纯函数。 */
		function nodesInRect(L, rect) {
			const hit = [];
			for (const n of L.nodes) if (n.x < rect.x + rect.w && n.x + n.w > rect.x && n.y < rect.y + rect.h && n.y + n.h > rect.y) hit.push(n.id);
			return hit;
		}
		/**
		* 对比同一项目前后两帧 BlueprintLayout，算出「总管刚刚改了什么」。
		* 纯函数：不读时钟 / DOM；prev 为 null（首次渲染）时视为全量入场但不误报为「总管变动」。
		*/
		function diffBlueprint(prev, next) {
			const pm = /* @__PURE__ */ new Map();
			const pe = /* @__PURE__ */ new Set();
			for (const n of prev?.nodes ?? []) pm.set(n.id, n);
			for (const e of prev?.edges ?? []) pe.add(`${e.from}->${e.to}`);
			const ne = new Set(next.edges.map((e) => `${e.from}->${e.to}`));
			const addedNodes = next.nodes.filter((n) => !pm.has(n.id)).map((n) => n.id);
			const movedNodes = next.nodes.filter((n) => {
				const p = pm.get(n.id);
				return p && (Math.abs(p.x - n.x) > 1 || Math.abs(p.y - n.y) > 1);
			}).map((n) => {
				const p = pm.get(n.id);
				return {
					id: n.id,
					dx: n.x - p.x,
					dy: n.y - p.y
				};
			});
			const stateChangedNodes = next.nodes.filter((n) => {
				const p = pm.get(n.id);
				return p && (p.mark !== n.mark || p.owner !== n.owner || p.cyc !== n.cyc);
			}).map((n) => ({
				id: n.id,
				from: pm.get(n.id).mark,
				to: n.mark
			}));
			const addedEdges = next.edges.filter((e) => !pe.has(`${e.from}->${e.to}`)).map((e) => `${e.from}->${e.to}`);
			const removedEdges = [...pe].filter((k) => !ne.has(k));
			const prevCrit = [...prev?.criticalSet ?? []].sort().join("|");
			const nextCrit = [...next.criticalSet].sort().join("|");
			const criticalChanged = !!prev && prevCrit !== nextCrit;
			const parts = [];
			if (addedNodes.length) parts.push(`新增 ${addedNodes.length} 个任务`);
			if (movedNodes.length) parts.push(`${movedNodes.length} 个节点重新分层`);
			if (stateChangedNodes.length) parts.push(`${stateChangedNodes.length} 个节点状态变更`);
			if (addedEdges.length) parts.push(`新增 ${addedEdges.length} 条依赖`);
			if (criticalChanged) parts.push("关键路径切换");
			return {
				addedNodes,
				movedNodes,
				stateChangedNodes,
				addedEdges,
				removedEdges,
				criticalChanged,
				summary: parts.length ? `总管刚刚变动蓝图：${parts.join("、")}` : "",
				changed: !!prev && parts.length > 0
			};
		}
		/**
		* 把服务端 /blueprint 的 BlueprintData 转成按分层排布的 Markdown 行 / 文本。
		* 纯函数、不读时钟 / DOM；同一份输入永远得到同一份输出，与 layoutBlueprint 的数据源完全一致。
		* selectedTask 只影响视图侧的高亮标记，不进 Markdown 文本。
		*/
		function buildBlueprintMarkdownLines(bp) {
			const lines = [
				{
					kind: "title",
					text: `# 项目蓝图 · ${bp.project?.id ?? "未命名项目"}`
				},
				{
					kind: "note",
					text: `> 只读投影：数据源 ${bp.source === "spec" ? "任务书 ## 计划（真实依赖）" : "派生视图（按任务类型分层）"}；权威在库，本列表不写回。`
				},
				{
					kind: "note",
					text: `- 任务 ${bp.total} 项 · 分层 ${bp.layers.length} 个 · 关键路径 ${bp.criticalPath.length} 跳：${bp.criticalPath.join(" → ") || "（无）"}`
				}
			];
			const criticalSet = new Set(bp.criticalPath);
			const cycleSet = /* @__PURE__ */ new Set();
			const missingSet = /* @__PURE__ */ new Set();
			for (const w of bp.warnings ?? []) {
				if (w.kind === "cycle") for (const t of w.tasks ?? []) cycleSet.add(t);
				if (w.kind === "missing") for (const t of w.tasks ?? []) missingSet.add(t);
			}
			const deps = /* @__PURE__ */ new Map();
			for (const e of bp.edges) {
				if (!deps.has(e.to)) deps.set(e.to, []);
				deps.get(e.to).push(e.from);
			}
			const present = bp.layers.length ? bp.layers : [...new Set(bp.nodes.map((n) => n.layer))].sort();
			for (const layer of present) {
				const group = bp.nodes.filter((n) => n.layer === layer);
				if (!group.length) continue;
				lines.push({
					kind: "layer",
					text: `## ${layer} 层 · ${group.length} 项`
				});
				for (const n of group) {
					const box = n.mark === "done" ? "x" : n.mark === "running" ? ">" : n.mark === "blocked" ? "!" : " ";
					const bits = [
						`状态=${n.state}`,
						`负责人=${n.owner}`,
						...n.gate ? [`闸门=${n.gate}`] : [],
						`依赖=${(deps.get(n.id) ?? []).join(", ") || "（无）"}`,
						...n.budget ? [`预算=${n.budget}`] : [],
						...n.oracle ? [`oracle=${n.oracle}`] : []
					];
					lines.push({
						kind: "task",
						taskId: n.id,
						mark: n.mark,
						critical: criticalSet.has(n.id),
						cyc: cycleSet.has(n.id) || missingSet.has(n.id),
						text: `- [${box}] **${n.id}** ${n.title}${criticalSet.has(n.id) ? " ★" : ""}${cycleSet.has(n.id) ? " ⚠成环" : ""}${missingSet.has(n.id) ? " ⚠缺依赖" : ""}`
					});
					lines.push({
						kind: "note",
						text: `  - ${bits.join(" · ")}`
					});
				}
			}
			for (const w of bp.warnings ?? []) lines.push({
				kind: "warn",
				text: `> ⚠ ${w.message}`
			});
			lines.push({
				kind: "rule",
				text: "---"
			});
			lines.push({
				kind: "note",
				text: "> 总管通过 master_dispatch / task_spec_write / master_review 改动权威状态后重新派生；无物理删除，终态/归档节点仍在此列表。"
			});
			return lines;
		}
		/** 便于复制 / 导出的纯文本 Markdown。 */
		function buildBlueprintMarkdown(bp) {
			return buildBlueprintMarkdownLines(bp).map((l) => l.text).join("\n");
		}
		// src/client/gantt-data.ts
		const BAR_COLOR = {
			passed: "var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary))",
			rejected: "var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary))",
			current: "var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary))",
			seen: "var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))"
		};
		const OPEN_COLOR = "var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))";
		const LABEL_W = 132;
		const PAD_R = 26;
		const BAR_H = 18;
		const TOP = 28;
		const BOTTOM = 26;
		const MIN_W = 360;
		/** 把北京时间毫秒 'YYYY-MM-DD HHMM' 之类的展示串缩成轴刻度标签。 */
		function tickLabel(ms, span) {
			const d = new Date(ms);
			const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
			const dd = String(d.getUTCDate()).padStart(2, "0");
			if (span < 1728e5) return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
			return `${mm}/${dd}`;
		}
		function barEndLabel(ms) {
			const d = new Date(ms);
			return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
		}
		/** 布局：X = 时间轴（服务端给的 axisStart/axisEnd），Y = 闸门定义顺序，now 画竖虚线。 */
		function layoutGantt(g, width = 720) {
			const bars = Array.isArray(g.bars) ? g.bars : [];
			const milestones = Array.isArray(g.milestones) ? g.milestones : [];
			const warnings = Array.isArray(g.warnings) ? g.warnings : [];
			const w = Math.max(MIN_W, width);
			const plotLeft = LABEL_W;
			const plotRight = w - PAD_R;
			const span = Math.max(1, (g.axisEnd || 0) - (g.axisStart || 0));
			const plotW = Math.max(1, plotRight - plotLeft);
			const toX = (ms) => plotLeft + (ms - (g.axisStart || 0)) / span * plotW;
			const rows = Math.max(1, bars.length);
			const height = TOP + rows * 32 + BOTTOM;
			const axis = [];
			const ticks = 6;
			for (let i = 0; i <= ticks; i++) {
				const at = (g.axisStart || 0) + span * i / ticks;
				axis.push({
					x: toX(at),
					label: tickLabel(at, span),
					at
				});
			}
			const layoutBars = bars.map((b, i) => {
				const x = toX(b.start);
				const x2 = toX(b.end);
				const bw = Math.max(3, x2 - x);
				return {
					x,
					y: TOP + i * 32,
					w: bw,
					h: BAR_H,
					key: b.key,
					title: b.title,
					state: b.state,
					color: BAR_COLOR[b.state] ?? OPEN_COLOR,
					hasEvents: b.hasEvents,
					startLabel: tickLabel(b.start, span),
					endLabel: barEndLabel(b.end)
				};
			});
			const layoutMilestones = milestones.map((m) => ({
				x: toX(m.at),
				y: 20,
				label: m.label,
				color: m.state === "rejected" ? "var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary))" : m.state === "passed" ? "var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary))" : "var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary))"
			}));
			const forecast = g.forecast ? {
				x: toX(g.forecast.start),
				w: Math.max(3, toX(g.forecast.end) - toX(g.forecast.start)),
				label: g.forecast.label
			} : void 0;
			return {
				width: w,
				height,
				plotLeft,
				plotRight,
				plotTop: TOP,
				axis,
				bars: layoutBars,
				milestones: layoutMilestones,
				forecast,
				nowX: toX(g.nowMs || 0),
				empty: !!g.empty || bars.length === 0 && milestones.length === 0,
				warnings
			};
		}
		/** 对比同一任务前后两帧 GanttLayout：识别新增里程碑、生长中的进度条、状态跃迁闸门。 */
		function diffGantt(prev, next) {
			const pm = /* @__PURE__ */ new Set();
			const pb = /* @__PURE__ */ new Map();
			for (const m of prev?.milestones ?? []) pm.add(m.label + "@" + m.x);
			for (const b of prev?.bars ?? []) pb.set(b.key, b);
			const addedMilestones = next.milestones.filter((m) => !pm.has(m.label + "@" + m.x)).map((m) => m.label);
			const grownBars = next.bars.filter((b) => {
				const p = pb.get(b.key);
				return p && Math.abs(p.w - b.w) > 1;
			}).map((b) => ({
				key: b.key,
				dw: b.w - pb.get(b.key).w
			}));
			const stateChangedBars = next.bars.filter((b) => {
				const p = pb.get(b.key);
				return p && p.state !== b.state;
			}).map((b) => ({
				key: b.key,
				from: pb.get(b.key).state,
				to: b.state
			}));
			return {
				addedMilestones,
				grownBars,
				stateChangedBars,
				changed: !!prev && (addedMilestones.length > 0 || grownBars.length > 0 || stateChangedBars.length > 0)
			};
		}
		// src/client/pipeline-data.ts
		const emptyPipelineFilters = {
			stage: "",
			actor: "",
			task: "",
			query: ""
		};
		/** 6 阶段（漏斗指示器顺序，与服务端 pipelineStageCounts 同序）。 */
		const PIPELINE_STAGES = [
			{
				id: "plan",
				label: "蓝图规划",
				short: "规划"
			},
			{
				id: "dispatch",
				label: "派活调度",
				short: "派活"
			},
			{
				id: "exec",
				label: "成员执行",
				short: "执行"
			},
			{
				id: "report",
				label: "阶段回报",
				short: "回报"
			},
			{
				id: "guard",
				label: "守卫/冲突",
				short: "守卫"
			},
			{
				id: "review",
				label: "闸门验收",
				short: "验收"
			}
		];
		/** 纯函数筛选（最新在上由服务端保证，这里不改顺序）。 */
		function filterPipeline(entries, f) {
			const q = (f.query || "").trim().toLowerCase();
			return entries.filter((e) => {
				if (f.stage && e.stage !== f.stage) return false;
				if (f.actor && e.actorId !== f.actor && e.actorRole !== f.actor) return false;
				if (f.task && e.task !== f.task) return false;
				if (q && !`${e.summary} ${e.actorId} ${e.task ?? ""} ${e.gate ?? ""} ${e.stage}`.toLowerCase().includes(q)) return false;
				return true;
			});
		}
		/** 6 阶段计数（给漏斗徽章）。 */
		function pipelineStageCounts(entries) {
			const out = {
				plan: 0,
				dispatch: 0,
				exec: 0,
				report: 0,
				guard: 0,
				review: 0
			};
			for (const e of entries) if (e.stage in out) out[e.stage]++;
			return out;
		}
		/** 'YYYY-MM-DD HHMM' → 'HH:MM'（与服务端北京时间同形）。 */
		function pipelineTime(at) {
			return /^\d{4}-\d\d-\d\d \d{4}$/.test(at) ? `${at.slice(11, 13)}:${at.slice(13, 15)}` : at;
		}
		// src/client/criteria-list.ts
		const CIRCLED_RE = new RegExp(`([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽⑾⑿⒀⒁⒂⒃⒄⒅⒆⒇])`, "g");
		/** 行首的 Markdown 列表符号：- * • · 后面跟空白。 */
		const BULLET_RE = /^\s*[-*•·]\s+/;
		/**
		* 一行里「编号 + 内容」的切分。返回 null 表示这一行里没有可拆的编号（整行算一条）。
		* 认三种写法，编号都必须出现在行内且后面紧跟非空白内容：
		*   ① 圈码      2) 半角/全角右括号      3. 点号（后面必须是空白或非数字，避免拆开 3.5 这种小数）
		*/
		function splitNumbered(line) {
			const marks = [];
			for (const m of line.matchAll(CIRCLED_RE)) marks.push({
				at: m.index,
				mark: m[1] ?? "",
				len: 1
			});
			for (const m of line.matchAll(/(?<![\d.])([0-9]{1,2})\s*[)）]/g)) marks.push({
				at: m.index,
				mark: (m[1] ?? "") + ")",
				len: m[0].length
			});
			for (const m of line.matchAll(/(?<![\d.])([0-9]{1,2})\.\s+/g)) marks.push({
				at: m.index,
				mark: (m[1] ?? "") + ".",
				len: m[0].length
			});
			if (marks.length < 2) return null;
			marks.sort((a, b) => a.at - b.at);
			const outer = marks.filter((m, i) => !marks.some((o, j) => j !== i && o.at <= m.at && o.at + o.len > m.at + m.len));
			if (outer.length < 2) return null;
			return outer.map((m, i) => {
				const next = outer[i + 1];
				const end = next ? next.at : line.length;
				return {
					mark: m.mark,
					text: line.slice(m.at + m.len, end).trim()
				};
			}).filter((x) => x.text);
		}
		/**
		* 把一段验收标准拆成列表项。
		* - 空 / 只有空白 ⇒ 空数组（调用方显示「尚未记录」）。
		* - 拆不出多条 ⇒ 原样返回一段（不硬拆成一行一条）。
		* - 列表项保留编号（mark），前导句（intro）单独成项时 mark 为空串。
		*/
		function criteriaItems(raw) {
			const text = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
			if (!text) return [];
			const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
			const out = [];
			for (const line of lines) {
				const body = line.replace(BULLET_RE, "").trim();
				if (!body) continue;
				const numbered = splitNumbered(body);
				if (!numbered) {
					out.push({
						mark: "",
						text: body
					});
					continue;
				}
				const starts = [
					body.search(CIRCLED_RE),
					body.search(/(?<![\d.])([0-9]{1,2})\s*[)）]/),
					body.search(/(?<![\d.])([0-9]{1,2})\.\s+/)
				].filter((i) => i >= 0);
				const lead = starts.length ? Math.min(...starts) : 0;
				if (lead > 0) {
					const intro = body.slice(0, lead).trim();
					if (intro) out.push({
						mark: "",
						text: intro
					});
				}
				out.push(...numbered);
			}
			return out.length ? out : [{
				mark: "",
				text
			}];
		}
		// src/client/panel.ts
		const h = react.createElement;
		const CSS = `
.wbm{height:100%;min-height:0;min-width:0;display:flex;overflow:hidden;position:relative;container-type:inline-size;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:var(--wb-f-sm);line-height:var(--wb-lh)}
.wbm.wb-split{gap:0}
.wbm .wb-pane{min-width:0;min-height:0;overflow:hidden}
.wbm .wbm-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:var(--wb-s2);min-width:0}
.wbm .wbm-project{min-width:0}
.wbm .wb-scroll{display:block}
.wbm .wb-link{background:none;border:0;padding:0;color:var(--dsw-alias-brand-text,var(--dsw-alias-brand-primary));font:inherit;text-align:left;cursor:pointer}
.wbm .wb-link:hover{text-decoration:underline}
.wbm *{box-sizing:border-box}.wbm-business{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;container-type:inline-size}.wbm-toolbar{padding:var(--wb-s3) var(--wb-s4);border-bottom:1px solid var(--dsw-alias-border-l1)}.wbm-scroll{flex:1;min-height:0;overflow:auto;padding:var(--wb-s4)}.wbm .wb-sub{white-space:normal}.wbm-project{max-width:220px}.wbm-tabs{display:flex;gap:var(--wb-s1);padding:var(--wb-s2) var(--wb-s4);border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}.wbm-tabs .is-selected{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-brand-primary)}.wbm-heading{margin:0 0 var(--wb-s1);font-size:var(--wb-f-lg)}.wbm-section{margin-top:var(--wb-s4)}.wbm-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--wb-s3)}.wbm-grid .wb-card{text-align:left;cursor:pointer;min-width:0}.wbm-metric{display:block;font-size:28px;font-weight:650;line-height:1.3;margin:var(--wb-s2) 0}.wbm-label{font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary)}.wbm-overview{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:var(--wb-s4)}.wbm-card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-md);padding:var(--wb-s4);min-width:0}.wbm-card h3{font-size:var(--wb-f-md);margin:0 0 var(--wb-s3)}.wbm-line{display:flex;gap:var(--wb-s2);align-items:center;justify-content:space-between;padding:var(--wb-s2) 0;border-bottom:1px solid var(--dsw-alias-border-l1);min-width:0}.wbm-line:last-child{border-bottom:0}.wbm-line>div{min-width:0}.wbm-line .wb-row-title{white-space:normal;overflow-wrap:anywhere}.wbm-live{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary);margin-right:var(--wb-s1)}.wbm-live[data-live=running]{background:var(--dsw-alias-state-success-primary)}.wbm-mini{display:flex;gap:var(--wb-s2);align-items:center;flex-wrap:wrap}.wbm-filters{display:flex;flex-wrap:wrap;gap:var(--wb-s2);margin:var(--wb-s3) 0}.wbm-search{flex:1 1 220px;min-width:0}.wbm-date{display:flex;align-items:center;gap:var(--wb-s1);font-size:var(--wb-f-xs)}.wbm-date input{width:135px;min-width:0}.wbm-kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--wb-s3);align-items:start}.wbm-lane{min-width:0;border-radius:var(--wb-r-md);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base));padding:var(--wb-s2)}.wbm-lane-hd{display:flex;align-items:center;justify-content:space-between;margin:var(--wb-s1) var(--wb-s1) var(--wb-s3);font-weight:600}.wbm-task{display:block;width:100%;text-align:left;padding:var(--wb-s3);margin-bottom:var(--wb-s2);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-sm);background:var(--dsw-alias-bg-base);color:inherit;font:inherit;cursor:pointer}.wbm-task:hover{border-color:var(--dsw-alias-brand-primary)}.wbm-task-title{font-weight:600;margin:var(--wb-s2) 0;overflow-wrap:anywhere}.wbm-task-summary{font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-bottom:var(--wb-s2)}.wbm-task-meta{display:flex;justify-content:space-between;gap:var(--wb-s2);font-size:var(--wb-f-xs);color:var(--dsw-alias-label-tertiary);flex-wrap:wrap}.wbm-tone[data-tone=blocked]{color:var(--dsw-alias-state-error-primary)}.wbm-tone[data-tone=waiting]{color:var(--dsw-alias-state-warn-primary)}.wbm-tone[data-tone=closed]{color:var(--dsw-alias-state-success-primary)}.wbm-tablewrap{overflow:auto}.wbm-tablewrap .wb-table{width:100%;min-width:560px}.wbm-tablewrap button{white-space:normal;text-align:left}.wbm-members{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--wb-s3)}.wbm-member-tasks{display:flex;gap:var(--wb-s1);flex-wrap:wrap;margin-top:var(--wb-s3)}.wbm-bar{height:4px;border-radius:var(--wb-r-pill);background:var(--dsw-alias-border-l1);overflow:hidden;margin-top:var(--wb-s3)}.wbm-bar>span{display:block;height:100%;background:var(--dsw-alias-brand-primary)}.wbm-error{margin:var(--wb-s3);padding:var(--wb-s3);border:1px solid var(--dsw-alias-state-error-primary);border-radius:var(--wb-r-sm);color:var(--dsw-alias-state-error-primary)}/* 抽屉左边缘：宿主右栏左侧有一条 8px 宽的拖拽把手（z-index 高于抽屉）会压住抽屉最左几像素，
   内容贴边看起来像被裁掉。这里给抽屉左侧留出把手宽度的安全间距。 */
.wbm-drawer{position:absolute;inset:0 0 0 auto;width:min(680px,80%);background:var(--dsw-alias-bg-base);border-left:1px solid var(--dsw-alias-border-l2);padding-left:8px;z-index:8;display:flex;flex-direction:column;box-shadow:0 0 32px var(--dsw-alias-border-l2)}.wbm-drawer-body{overflow:auto;flex:1;min-height:0;padding-left:var(--wb-s2)}.wbm-drawer .dshm-body{overflow:visible;flex:none}.wbm-drawer .dshm-hd{padding:var(--wb-s4)}.wbm-drawer .dshm-foot{position:sticky;bottom:0;background:var(--dsw-alias-bg-base)}.wbm-drawer .dshm-btn{font-size:var(--wb-f-sm)}.wbm-assist-hd{display:flex;justify-content:space-between;align-items:center;padding:var(--wb-s3)}.wbm-empty{padding:32px var(--wb-s4);text-align:center}.wbm-empty p{max-width:420px;margin:var(--wb-s3) auto;color:var(--dsw-alias-label-secondary)}.wbm-refresh{font-size:var(--wb-f-xs);color:var(--dsw-alias-label-tertiary)}.wbm .dshm-ask{border-radius:var(--wb-r-sm);margin:var(--wb-s3) 0;padding:var(--wb-s3)}
.wbm-task{position:relative}.wbm-task-actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--wb-s1);margin-top:var(--wb-s2);padding-top:var(--wb-s2);border-top:1px solid var(--dsw-alias-border-l1)}.wbm-icon{min-width:28px;padding:2px 6px;font-size:var(--wb-f-xs);line-height:1.5}.wbm-alias-form{display:flex;flex:1 1 100%;gap:var(--wb-s1);min-width:0}.wbm-alias-form .wb-input{flex:1;min-width:0}.wbm-actions-cell{white-space:nowrap;vertical-align:middle}.wbm-actions-cell .wbm-task-actions{margin:0;padding:0;border:0}.wbm-spec{display:grid;gap:var(--wb-s1);margin-top:var(--wb-s3);padding:var(--wb-s3);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-sm)}.wbm-spec h4{margin:0;font-size:var(--wb-f-sm)}.wbm-spec div{min-width:0;overflow-wrap:anywhere}.wbm-spec .wbm-label{display:block}
.wbm-charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--wb-s3);margin-top:var(--wb-s3)}
.wbm-chart{display:flex;gap:var(--wb-s3);align-items:center;min-width:0}
.wbm-chart svg{flex:none;width:104px;height:104px}
.wbm-chart-trend svg{width:100%;height:96px}
.wbm-chart-legend{display:grid;gap:2px;min-width:0;font-size:var(--wb-f-xs)}
.wbm-chart-legend b{font-weight:600}
.wbm-chart-empty{color:var(--dsw-alias-label-secondary);font-size:var(--wb-f-xs)}
.wbm-steps{display:flex;flex-wrap:wrap;gap:var(--wb-s1);align-items:center;margin-top:var(--wb-s2)}
.wbm-step{display:inline-flex;align-items:center;gap:4px;font-size:var(--wb-f-xs);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-pill);padding:2px 8px}
.wbm-step[data-state=passed]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.wbm-step[data-state=current]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.wbm-step[data-state=rejected]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
/* v0.4.0 长项目视图：整体蓝图（DAG）与单任务甘特（只读投影，颜色全走主题令牌） */
.wbm-plan-head{display:flex;flex-wrap:wrap;gap:var(--wb-s2);align-items:center;margin:var(--wb-s3) 0}
.wbm-plan-meta{display:flex;flex-wrap:wrap;gap:var(--wb-s2);font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary)}
.wbm-plan-meta b{font-weight:600;color:var(--dsw-alias-label-primary)}
.wbm-plan-wrap{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-md);padding:var(--wb-s3);overflow:auto;background:var(--dsw-alias-bg-layer-1);position:relative}
.wbm-plan-svg{display:block;min-width:100%;height:auto;transform-origin:0 0;transition:transform .12s ease}
.wbm-zoombar{position:sticky;left:0;top:0;display:flex;gap:var(--wb-s1);align-items:center;justify-content:flex-end;margin-bottom:var(--wb-s2);z-index:1}
.wbm-zoombar .wbm-zbtn{min-width:26px;padding:1px 7px;font-size:var(--wb-f-xs);line-height:1.6;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer}
.wbm-zoombar .wbm-zbtn:hover{border-color:var(--dsw-alias-brand-primary)}
.wbm-zoombar .wbm-zval{font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary);min-width:42px;text-align:center;font-variant-numeric:tabular-nums}
.wbm-plan-svg text{font-family:inherit}
.wbm-plan-node{fill:var(--dsw-alias-bg-layer-2);stroke:var(--dsw-alias-border-l2);stroke-width:1}
.wbm-plan-node[data-critical=true]{stroke:var(--dsw-alias-brand-primary);stroke-width:2}
.wbm-plan-node[data-cyc=true]{stroke:var(--dsw-alias-state-error-primary);stroke-width:2;stroke-dasharray:4 3}
.wbm-plan-node-g:focus-visible{outline:none}
.wbm-plan-node-g:hover .wbm-plan-node,.wbm-plan-node-g:focus-visible .wbm-plan-node{stroke:var(--dsw-alias-brand-primary);stroke-width:2}
.wbm-plan-eye{stroke-width:3;stroke-linecap:round}
.wbm-plan-link{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:1.2}
.wbm-plan-link[data-critical=true]{stroke:var(--dsw-alias-brand-primary);stroke-width:2.4}
.wbm-plan-link[data-missing=true]{stroke:var(--dsw-alias-state-warn-primary);stroke-dasharray:4 3}
.wbm-plan-link[data-cyc=true]{stroke:var(--dsw-alias-state-error-primary);stroke-dasharray:4 3}
.wbm-plan-layer{fill:var(--dsw-alias-label-tertiary);font-size:10px}
 /* v0.6.1 DAG 鼠标操作：悬停命中区 / 框选矩形 / 浮层 / 多选高亮（颜色全走白名单令牌） */
 .wbm-plan-hit{fill:none;stroke:transparent;stroke-width:12;cursor:help}
 .wbm-plan-marquee{fill:var(--dsw-alias-brand-primary);fill-opacity:.12;stroke:var(--dsw-alias-brand-primary);stroke-width:1;stroke-dasharray:4 3;pointer-events:none}
 .wbm-plan-node-g[data-multi="1"] .wbm-plan-node{stroke:var(--dsw-alias-brand-primary);stroke-width:2.5}
 .wbm-plan-node-g[data-dragging="1"]{cursor:grabbing}
 .wbm-plan-node-g[data-dragging="1"] .wbm-plan-node{stroke:var(--dsw-alias-brand-primary);stroke-width:2.5}
 /* 交互态 SVG：必须 1 单位 = 1px（min-width:100% 会拉伸 SVG 使 viewBox 比例 ≠ 1，坐标换算就会偏）。
    外层 wrap 已 overflow:auto，横向滚动条负责小图不拉伸。 */
 /* 选择器要压过 .wbm-bp-board .wbm-plan-svg{min-width:100%}（同为 0,2,0 权重，靠后者胜）⇒ 加 !important。 */
 .wbm .wbm-plan-svg[data-wbm-dag-interactive="1"]{touch-action:none;user-select:none;min-width:0!important}
 .wbm-plan-hint{display:flex;flex-wrap:wrap;gap:var(--wb-s2);align-items:center;margin-bottom:var(--wb-s2);font-size:var(--wb-f-xs);color:var(--dsw-alias-label-tertiary)}
 .wbm-plan-multi-count{color:var(--dsw-alias-brand-primary);font-weight:600}
 .wbm-plan-tip{position:absolute;z-index:3;pointer-events:none;max-width:320px;padding:var(--wb-s2) var(--wb-s3);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:var(--wb-f-xs);line-height:1.5;box-shadow:0 4px 16px var(--dsw-alias-border-l1)}
 .wbm-plan-tip-hd{font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
 .wbm-plan-tip-ln{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.wbm-plan-warn{border:1px solid var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-label-primary);border-radius:var(--wb-r-sm);padding:var(--wb-s2) var(--wb-s3);margin-top:var(--wb-s2);font-size:var(--wb-f-xs);overflow-wrap:anywhere}
.wbm-plan-warn[data-kind=cycle],.wbm-plan-warn[data-kind=missing]{border-color:var(--dsw-alias-state-error-primary)}
.wbm-gantt-wrap{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-md);padding:var(--wb-s3);overflow:auto;background:var(--dsw-alias-bg-layer-1);margin-top:var(--wb-s3)}
.wbm-gantt-svg{display:block;min-width:100%;height:auto;transform-origin:0 0;transition:transform .12s ease}
.wbm-gantt-axis{stroke:var(--dsw-alias-border-l2);stroke-width:1}
.wbm-gantt-tick{fill:var(--dsw-alias-label-tertiary);font-size:9px}
.wbm-gantt-row{fill:var(--dsw-alias-bg-layer-2);opacity:0.5}
.wbm-gantt-bar{rx:3}
.wbm-gantt-bar[data-noevents=true]{opacity:0.55;stroke-dasharray:3 2}
.wbm-gantt-now{stroke:var(--dsw-alias-brand-primary);stroke-width:1.5;stroke-dasharray:4 3}
.wbm-gantt-forecast{fill:var(--dsw-alias-brand-primary);opacity:0.14}
.wbm-gantt-ml{stroke:var(--dsw-alias-border-l2);fill:var(--dsw-alias-bg-layer-1)}
.wbm-gantt-label{fill:var(--dsw-alias-label-primary);font-size:10px}
.wbm-gantt-legend{display:flex;flex-wrap:wrap;gap:var(--wb-s2);font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary);margin-top:var(--wb-s2)}
@container(max-width:760px){.wbm-charts{grid-template-columns:1fr}}
@container(max-width:1000px){.wbm-kanban{grid-template-columns:repeat(2,minmax(0,1fr))}.wbm-overview{grid-template-columns:1fr}}
@container(max-width:760px){.wbm-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wbm-drawer{width:100%}.wbm-project{max-width:180px}}
@container(max-width:520px){.wbm-kanban,.wbm-members{grid-template-columns:1fr}.wbm-scroll{padding:var(--wb-s3)}.wbm-filters>.wb-select{flex:1;min-width:100px}.wbm-toolbar{padding:var(--wb-s2)}.wbm-project{max-width:100%}.wbm-date{flex:1}.wbm-date input{flex:1}.wbm-grid{gap:var(--wb-s2)}.wbm-metric{font-size:24px}}
@container(max-width:320px){.wbm-tabs{padding:var(--wb-s2);gap:var(--wb-s1)}.wbm-tabs .wb-btn{padding:var(--wb-s1) var(--wb-s2)}.wbm-card{padding:var(--wb-s3)}}
@container(max-width:520px){.wbm-date{min-width:0;flex:1 1 100%}.wbm-date input{width:0;flex:1 1 0}}

/* ───────────────────── v0.5.0 动效：蓝图 / 甘特 / 流水线 / Bot ───────────────────── */
/* 关键：SVG 图元定位仍用原生 x/y/width/cx/cy，动画只用 opacity / stroke / CSS 变量，
   绝不用 transform 覆盖定位（真机踩过：入场 scaleX 会把 bar 甩到原点）。 */
.wbm-plan-node-g{transition:transform .5s cubic-bezier(.22,1,.36,1)}
.wbm-plan-node-g[data-anim=spawn]{animation:wbmSpawn .6s cubic-bezier(.22,1,.36,1) both}
.wbm-plan-node-g[data-anim=state] .wbm-plan-node{animation:wbmStateFlash .85s ease-out 2}
@keyframes wbmSpawn{from{opacity:0}to{opacity:1}}
@keyframes wbmStateFlash{0%,100%{stroke-width:1}45%{stroke-width:3}}
.wbm-plan-eye[data-mark=running]{animation:wbmEye 2s ease-in-out infinite}
@keyframes wbmEye{0%,100%{opacity:1}50%{opacity:.42}}
.wbm-plan-link[data-anim=new]{stroke:var(--dsw-alias-brand-primary);stroke-width:2.2;stroke-dasharray:900;stroke-dashoffset:900;animation:wbmDraw .7s ease forwards}
@keyframes wbmDraw{to{stroke-dashoffset:0}}
.wbm-plan-flow{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-width:2.4;stroke-dasharray:5 9;opacity:.8;animation:wbmFlow 1.05s linear infinite;pointer-events:none}
@keyframes wbmFlow{to{stroke-dashoffset:-14}}
.wbm-plan-diff{display:flex;align-items:center;gap:var(--wb-s2);border:1px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text);border-radius:var(--wb-r-sm);padding:var(--wb-s2) var(--wb-s3);margin-bottom:var(--wb-s2);font-size:var(--wb-f-xs);background:var(--dsw-alias-bg-layer-1);animation:wbmDiffIn .45s ease both}
@keyframes wbmDiffIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
/* 甘特：条宽生长过渡 + current 斜纹流光 + 前沿呼吸点 + 里程碑涟漪 + now 脉冲 */
.wbm-gantt-bar{transition:width .55s cubic-bezier(.22,1,.36,1),fill .4s,opacity .3s}
.wbm-gantt-bar[data-enter=1]{animation:wbmBarIn .7s ease both}
@keyframes wbmBarIn{from{opacity:.15}to{opacity:1}}
.wbm-gantt-stripe{fill:url(#wbmStripe);opacity:.85;pointer-events:none}
.wbm-stripe-move{fill:var(--dsw-alias-bg-layer-1);opacity:.55;animation:wbmStripeMove 1.1s linear infinite}
@keyframes wbmStripeMove{from{transform:translateX(0)}to{transform:translateX(14px)}}
.wbm-gantt-front{fill:var(--dsw-alias-brand-primary);stroke:var(--dsw-alias-bg-layer-1);stroke-width:1.5;animation:wbmDot 1.7s ease-in-out infinite}
@keyframes wbmDot{0%,100%{opacity:.3;r:3}50%{opacity:1;r:5}}
.wbm-gantt-ml[data-anim=new]{animation:wbmRipple 1.4s ease-out 2}
@keyframes wbmRipple{0%{opacity:.75;stroke-width:2}100%{opacity:0;stroke-width:.5}}
.wbm-gantt-now{animation:wbmNowBlink 1.8s ease-in-out infinite}
@keyframes wbmNowBlink{0%,100%{opacity:.45}50%{opacity:1}}
/* Bot 协同编队：呼吸环 + 实时工具气泡 + 派活/回报信号 */
.wbm-squad{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--wb-s3);margin-bottom:var(--wb-s3)}
.wbm-bot{position:relative;display:flex;gap:var(--wb-s2);align-items:flex-start;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-md);padding:var(--wb-s3);min-width:0}
.wbm-bot[data-signal=1]{border-color:var(--dsw-alias-brand-primary)}
.wbm-bot-av{position:relative;flex:none;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-size:var(--wb-f-xs);font-weight:700;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.wbm-bot-av[data-role=master]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text)}
.wbm-bot-ring{position:absolute;inset:-4px;border-radius:50%;border:2px solid var(--dsw-alias-state-success-primary);opacity:0}
.wbm-bot[data-live=running] .wbm-bot-ring{animation:wbmBreath 2.1s ease-in-out infinite}
@keyframes wbmBreath{0%{opacity:.6;transform:scale(.86)}70%{opacity:0;transform:scale(1.22)}100%{opacity:0}}
.wbm-bot-main{min-width:0;flex:1}
.wbm-bot-name{font-weight:650;font-size:var(--wb-f-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wbm-bot-bubble{margin-top:4px;font-size:var(--wb-f-xs);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-sm);padding:2px 6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wbm-bot-bubble[data-live=1]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text)}
.wbm-bot-sig{position:absolute;right:6px;top:-9px;font-size:var(--wb-f-xs);border-radius:var(--wb-r-pill);padding:1px 8px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-1);opacity:0}
.wbm-bot-sig[data-on=1]{animation:wbmSignal 1.7s ease-out 2}
@keyframes wbmSignal{0%{opacity:0;transform:translateY(5px)}25%,80%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-4px)}}
/* 流水线日志：6 阶段漏斗 + 滑入 + 实时指示 */
.wbm-stages{display:flex;flex-wrap:wrap;gap:var(--wb-s1);padding:var(--wb-s2) var(--wb-s4);border-bottom:1px solid var(--dsw-alias-border-l1)}
.wbm-stage{font:inherit;font-size:var(--wb-f-xs);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-pill);padding:2px 9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer}
.wbm-stage[data-on=1]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text);font-weight:650}
.wbm-pipe-filters{display:flex;flex-wrap:wrap;gap:var(--wb-s1);padding:var(--wb-s2) var(--wb-s4);border-bottom:1px solid var(--dsw-alias-border-l1)}
.wbm-pipe-filters .wb-input{flex:1;min-width:110px}
.wbm-pipe-list{max-height:340px;overflow:auto;padding:var(--wb-s2) var(--wb-s4)}
.wbm-log{display:grid;grid-template-columns:40px 46px minmax(0,1fr);gap:var(--wb-s2);align-items:start;padding:5px 6px;border-radius:var(--wb-r-sm);cursor:pointer;font-size:var(--wb-f-xs)}
.wbm-log:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wbm-log[data-enter=1]{animation:wbmLogIn .45s ease both}
.wbm-log[data-sel=1]{background:var(--dsw-alias-bg-layer-2)}
@keyframes wbmLogIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
.wbm-log-time{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.wbm-stage-pill{font-size:var(--wb-f-xs);text-align:center;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-pill);padding:0 4px;color:var(--dsw-alias-label-secondary)}
.wbm-stage-pill[data-stage=dispatch]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text)}
.wbm-stage-pill[data-stage=exec]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.wbm-stage-pill[data-stage=report],.wbm-stage-pill[data-stage=review]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.wbm-stage-pill[data-stage=guard]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.wbm-log-actor{font-weight:650;color:var(--dsw-alias-label-secondary)}
.wbm-log-actor[data-role=master]{color:var(--dsw-alias-brand-text)}
.wbm-log-live{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);margin-right:4px;animation:wbmNowBlink 1.4s ease-in-out infinite}
.wbm-log-task{color:var(--dsw-alias-label-tertiary);margin-left:4px}
.wbm-dock{display:flex;align-items:center;gap:var(--wb-s2);padding:var(--wb-s2) var(--wb-s4);border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:var(--wb-f-xs)}
.wbm-dock-latest{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary)}
.wbm-dot-live{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary);margin-right:5px;animation:wbmNowBlink 1.6s ease-in-out infinite}
.wbm-hl{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:var(--wb-r-sm)}
@container(max-width:1000px){.wbm-squad{grid-template-columns:repeat(2,minmax(0,1fr))}}
@container(max-width:520px){.wbm-squad{grid-template-columns:1fr}}
/* 无障碍：系统偏好或面板内降级开关都关闭无限动画、把过渡压到近乎瞬时（R2/R14） */
@media (prefers-reduced-motion:reduce){.wbm *{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
.wbm[data-reduce="1"] *{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}

/* ─────────────── v0.6.0 蓝图优先主视图：DAG ⇄ Markdown ─────────────── */
.wbm-nav{display:flex;align-items:center;gap:var(--wb-s1);flex-wrap:wrap;padding:var(--wb-s2) var(--wb-s4);border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.wbm-nav-label{font-size:var(--wb-f-xs);color:var(--dsw-alias-label-tertiary);margin-right:var(--wb-s1)}
.wbm-nav-btn{font:inherit;font-size:var(--wb-f-xs);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-sm);padding:3px 10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);cursor:pointer}
.wbm-nav-btn:hover{border-color:var(--dsw-alias-brand-primary)}
.wbm-nav-btn[data-on="1"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-text);background:var(--dsw-alias-interactive-bg-hover);font-weight:650}
.wbm-nav-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-text);outline-offset:1px}
.wbm-bp-board{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-md);background:var(--dsw-alias-bg-layer-1);overflow:hidden;margin-bottom:var(--wb-s3)}
.wbm-bp-board-hd{display:flex;align-items:center;gap:var(--wb-s2);flex-wrap:wrap;padding:var(--wb-s2) var(--wb-s3);border-bottom:1px solid var(--dsw-alias-border-l1)}
.wbm-bp-summary{display:flex;align-items:center;gap:var(--wb-s2);flex-wrap:wrap;font-size:var(--wb-f-xs);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.wbm-bp-summary strong{color:var(--dsw-alias-label-primary)}
.wbm-bp-summary [data-tone="bad"]{color:var(--dsw-alias-state-error-primary)}
.wbm-viewswitch{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--wb-r-sm);overflow:hidden}
.wbm-viewswitch button{font:inherit;font-size:var(--wb-f-xs);border:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);padding:4px 10px;cursor:pointer;min-height:30px}
.wbm-viewswitch button+button{border-left:1px solid var(--dsw-alias-border-l2)}
.wbm-viewswitch button[data-on="1"]{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-1);font-weight:650}
.wbm-viewswitch button:focus-visible{outline:2px solid var(--dsw-alias-brand-text);outline-offset:-2px}
.wbm-bp-board .wbm-plan-wrap{border:0;border-radius:0;margin:0;box-shadow:none}
.wbm-bp-board .wbm-plan-svg{min-width:100%}
.wbm-bp-md-bar{display:flex;align-items:center;gap:var(--wb-s1);flex-wrap:wrap;padding:var(--wb-s2) var(--wb-s3);border-bottom:1px solid var(--dsw-alias-border-l1)}
.wbm-bp-md-list{padding:var(--wb-s2) var(--wb-s3);max-height:360px;overflow:auto}
.wbm-bp-md-title{font-size:var(--wb-f-md);margin:0 0 var(--wb-s2)}
.wbm-bp-md-layer{font-weight:650;font-size:var(--wb-f-sm);color:var(--dsw-alias-brand-text);margin:var(--wb-s3) 0 var(--wb-s1);padding-bottom:2px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.wbm-bp-md-task{display:grid;grid-template-columns:20px minmax(0,1fr) 72px;gap:var(--wb-s2);align-items:start;width:100%;text-align:left;font:inherit;font-size:var(--wb-f-sm);border:1px solid transparent;border-radius:var(--wb-r-sm);padding:5px 6px;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;min-height:32px}
.wbm-bp-md-task:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wbm-bp-md-task[data-sel="1"]{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}
.wbm-bp-md-task:focus-visible{outline:2px solid var(--dsw-alias-brand-text);outline-offset:-2px}
.wbm-bp-md-box{border:1px solid var(--dsw-alias-border-l3);border-radius:3px;text-align:center;line-height:1.5;font-size:var(--wb-f-xs)}
.wbm-bp-md-box[data-mark="done"]{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-bg-layer-1)}
.wbm-bp-md-box[data-mark="running"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-1)}
.wbm-bp-md-box[data-mark="blocked"]{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-layer-1)}
.wbm-bp-md-text{min-width:0;overflow-wrap:anywhere}
.wbm-bp-md-note{font-size:var(--wb-f-xs);padding:2px 6px 2px 28px;overflow-wrap:anywhere}
.wbm-bp-md-source{display:block;width:calc(100% - 2 * var(--wb-s3));margin:var(--wb-s3);min-height:260px;font-family:ui-monospace,Consolas,monospace;font-size:var(--wb-f-xs);line-height:1.6;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--wb-r-sm);padding:var(--wb-s2);resize:vertical;white-space:pre;overflow:auto}
.wbm-bp-board-hd~.wbm-chart-empty{padding:var(--wb-s4)}
.wbm-drawer-products{list-style:none;margin:var(--wb-s2) 0;padding:0;font-size:var(--wb-f-xs)}
.wbm-drawer-products li{display:flex;gap:var(--wb-s2);align-items:baseline;padding:3px 0;border-bottom:1px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere}
.wbm-drawer-products code{font-family:ui-monospace,Consolas,monospace;background:var(--dsw-alias-bg-layer-2);padding:0 4px;border-radius:3px}
.wbm-drawer-agent{display:flex;align-items:center;gap:var(--wb-s2);flex-wrap:wrap;font-size:var(--wb-f-xs);padding:var(--wb-s2) 0;border-top:1px solid var(--dsw-alias-border-l1)}
.wbm-drawer-agent .wbm-live{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary)}
.wbm-drawer-agent .wbm-live[data-live="idle"],.wbm-drawer-agent .wbm-live[data-live="cold"]{background:var(--dsw-alias-label-tertiary)}
/* 验收标准列表：编号对齐悬挂，条目之间留呼吸；单条时退回普通段落 */
.wbm-criteria{list-style:none;margin:var(--wb-s1) 0 0;padding:0;display:grid;gap:var(--wb-s1)}
.wbm-criteria li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--wb-s2);align-items:start;padding:3px 0 3px var(--wb-s2);border-left:2px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere}
.wbm-criteria li[data-wbm-criterion="1"]{border-left-color:var(--dsw-alias-brand-primary)}
.wbm-criterion-mark{font-weight:650;color:var(--dsw-alias-brand-text);white-space:nowrap}
.wbm-criterion-text{min-width:0}
.wbm-criteria-single{margin-top:var(--wb-s1)}
/* 阶段胶囊固定高度：日志行文字折行时胶囊不再被网格拉伸成一条长条（真机踩过：40×50） */
.wbm-task-log-row .wbm-stage-pill{align-self:start;justify-self:start;height:19px;line-height:17px;white-space:nowrap}
.wbm-task-log{font-size:var(--wb-f-xs);max-height:180px;overflow:auto}
.wbm-task-log-row{display:grid;grid-template-columns:38px 40px minmax(0,1fr);gap:var(--wb-s1);padding:3px 0;border-bottom:1px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere}
.wbm-task-log-row .t{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
@container(max-width:520px){.wbm-bp-md-task{grid-template-columns:18px minmax(0,1fr)}.wbm-bp-md-task>.wb-sub{display:none}}
`;
		const liveLabel = (v) => ({
			running: "正在工作",
			idle: "空闲",
			cold: "未加载"
		})[v] ?? "未知";
		const showDate = (v) => v ? `${v.slice(5, 10)} ${v.slice(11, 13)}:${v.slice(13, 15)}` : "—";
		/** 状态色只走主题令牌（写实名字，contract.mjs 会逐项校验）。 */
		const LANE_COLOR = {
			running: "var(--dsw-alias-brand-primary, var(--dsw-alias-label-primary))",
			waiting: "var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-secondary))",
			blocked: "var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary))",
			closed: "var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary))"
		};
		const svg = (props, ...kids) => h("svg", {
			viewBox: "0 0 104 104",
			role: "img",
			...props
		}, ...kids);
		/** 状态分布环形图：总和 == dashboardCounts.total，探针可逐段断言。 */
		function Donut({ tasks }) {
			const slices = statusSlices(tasks).filter((s) => s.value > 0);
			const total = slices.reduce((n, s) => n + s.value, 0);
			if (!total) return h("div", {
				className: "wbm-chart-empty",
				"data-wbm-chart": "status"
			}, "还没有任务");
			const R = 38, C = 2 * Math.PI * R;
			let acc = 0;
			const circles = slices.map((s) => {
				const frac = s.value / total, dash = `${(frac * C).toFixed(2)} ${(C - frac * C).toFixed(2)}`;
				const off = -acc * C;
				acc += frac;
				return h("circle", {
					key: s.id,
					cx: 52,
					cy: 52,
					r: R,
					fill: "none",
					stroke: LANE_COLOR[s.id],
					strokeWidth: 13,
					strokeDasharray: dash,
					strokeDashoffset: off.toFixed(2),
					transform: "rotate(-90 52 52)",
					"data-wbm-slice": s.id,
					"data-wbm-slice-value": s.value
				});
			});
			return h("div", {
				className: "wbm-chart",
				"data-wbm-chart": "status",
				"data-wbm-chart-total": total,
				"aria-label": "任务状态分布"
			}, svg({ "aria-hidden": "true" }, h("circle", {
				cx: 52,
				cy: 52,
				r: R,
				fill: "none",
				stroke: "var(--dsw-alias-border-l1, var(--dsw-alias-label-tertiary))",
				strokeWidth: 13
			}), ...circles, h("text", {
				x: 52,
				y: 50,
				textAnchor: "middle",
				fontSize: 20,
				fontWeight: 650,
				fill: "var(--dsw-alias-label-primary)"
			}, String(total)), h("text", {
				x: 52,
				y: 66,
				textAnchor: "middle",
				fontSize: 10,
				fill: "var(--dsw-alias-label-secondary)"
			}, "任务")), h("div", { className: "wbm-chart-legend" }, ...statusSlices(tasks).map((s) => h("div", { key: s.id }, h("b", null, String(s.value)), " ", s.title))));
		}
		/** 最近 7 天活动趋势（折线 + 面积）：点值 == dailyActivity，不读 Date.now()。 */
		function Trend({ tasks, today }) {
			const pts = dailyActivity(tasks, String(today ?? ""));
			if (!pts.length) return h("div", {
				className: "wbm-chart-empty",
				"data-wbm-chart": "trend"
			}, "没有可统计的更新时间");
			const W = 240, H = 80, max = Math.max(1, ...pts.map((p) => p.value));
			const xy = pts.map((p, i) => ({
				x: 8 + i * (224 / Math.max(1, pts.length - 1)),
				y: 72 - p.value / max * 60,
				...p
			}));
			const line = xy.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
			const area = `${line} L${xy.at(-1).x.toFixed(1)},72 L${xy[0].x.toFixed(1)},72 Z`;
			return h("div", {
				className: "wbm-chart wbm-chart-trend",
				"data-wbm-chart": "trend",
				"data-wbm-chart-total": pts.reduce((n, p) => n + p.value, 0),
				"aria-label": "最近 7 天任务活动趋势"
			}, h("svg", {
				viewBox: `0 0 ${W} ${H}`,
				preserveAspectRatio: "none",
				role: "img"
			}, h("path", {
				d: area,
				fill: "var(--dsw-alias-brand-primary, var(--dsw-alias-brand-text))",
				opacity: .14
			}), h("path", {
				d: line,
				fill: "none",
				stroke: "var(--dsw-alias-brand-primary, var(--dsw-alias-brand-text))",
				strokeWidth: 2
			}), ...xy.map((p) => h("circle", {
				key: p.day,
				cx: p.x,
				cy: p.y,
				r: 2.5,
				fill: "var(--dsw-alias-brand-primary, var(--dsw-alias-brand-text))",
				"data-wbm-point": p.day,
				"data-wbm-point-value": p.value
			}))), h("div", { className: "wbm-chart-legend" }, h("b", null, `${pts.reduce((n, p) => n + p.value, 0)} 次更新`), h("span", { className: "wbm-label" }, `${pts[0]?.day.slice(5)} – ${pts.at(-1)?.day.slice(5)} · 峰 ${max}/天`)));
		}
		/** 闸门四态 stepper：与 thread().task.gates 同源（gateProgress 纯函数）。 */
		function GateStepper({ gates }) {
			const g = gateProgress(gates);
			if (!g.total) return null;
			return h("div", {
				className: "wbm-steps",
				"data-wbm-steps": g.total,
				"aria-label": `闸门进度 ${g.passed}/${g.total}`
			}, ...g.items.map((x) => h("span", {
				key: x.gate,
				className: "wbm-step",
				"data-state": x.state,
				"data-wbm-gate": x.gate,
				title: x.label
			}, `${x.gate} · ${x.label}`)));
		}
		const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;
		const BOTTOM_GT = 26;
		/**
		* v0.4.1 缩放控制（蓝图 / 甘特共用）：倍率状态 + 步进/重置/适配 + 百分比读数。
		* 只改 SVG 的 CSS transform，不触碰布局数据（投影仍只读）。倍率钳在 [0.5, 3]。
		*/
		function useZoom(initial = 1) {
			const [z, setZ] = react.useState(initial);
			const clamp = (v) => Math.min(3, Math.max(.5, Math.round(v * 100) / 100));
			return {
				z,
				zoomIn: () => setZ((v) => clamp(v + .25)),
				zoomOut: () => setZ((v) => clamp(v - .25)),
				reset: () => setZ(1),
				fit: () => setZ(1),
				label: Math.round(z * 100) + "%"
			};
		}
		function ZoomBar({ zm, onExpand, expanded }) {
			return h("div", {
				className: "wbm-zoombar",
				"data-wbm-zoombar": "1"
			}, h("button", {
				type: "button",
				className: "wbm-zbtn",
				"data-wbm-zoom": "out",
				title: "缩小",
				onClick: zm.zoomOut
			}, "−"), h("span", {
				className: "wbm-zval",
				"data-wbm-zoom-val": zm.label
			}, zm.label), h("button", {
				type: "button",
				className: "wbm-zbtn",
				"data-wbm-zoom": "in",
				title: "放大",
				onClick: zm.zoomIn
			}, "+"), h("button", {
				type: "button",
				className: "wbm-zbtn",
				"data-wbm-zoom": "reset",
				title: "重置为 100%",
				onClick: zm.reset
			}, "1:1"), onExpand && h("button", {
				type: "button",
				className: "wbm-zbtn",
				"data-wbm-gantt-expand": expanded ? "collapse" : "expand",
				title: expanded ? "还原" : "放大查看完整甘特",
				onClick: onExpand
			}, expanded ? "还原" : "放大"));
		}
		/**
		* v0.4.0 整体蓝图（项目级 DAG）——只在「蓝图」tab 激活时按需取数。
		* 服务端 buildPlan 已完成拓扑 / 关键路径 / 漂移校验，这里只做 SVG 布局。
		* data-wbm-blueprint 是只读投影锚点：绝不提供编辑 / 写回入口。
		*/
		/**
		* v0.6.1 蓝图 DAG 鼠标操作（全部只作用于客户端视图态，绝不回写权威）：
		*  - 空白处按住拖拽 = 平移画布；滚轮 = 以指针为中心缩放；
		*  - 按住节点拖拽 = 临时改位置（视图覆盖表 offsets，刷新/重新派生即失效）；
		*  - 单击节点 = 打开任务抽屉（原有行为）；双击节点 = 打开负责人会话；
		*  - 悬停节点 / 依赖边 = 浮层显示完整字段；
		*  - Shift+拖拽空白 = 框选多个节点（相交即入选），Esc 或点空白清空。
		* 布局函数 layoutBlueprint 仍是纯函数：位移只在 applyNodeOffsets 里叠加。
		*/
		function BlueprintSvg({ bp, onOpen, onOpenSession, selectedTask }) {
			const [view, setView] = react.useState({
				z: 1,
				tx: 0,
				ty: 0
			});
			const [offsets, setOffsets] = react.useState({});
			const [multi, setMulti] = react.useState([]);
			const [tip, setTip] = react.useState(null);
			const [marquee, setMarquee] = react.useState(null);
			const svgRef = react.useRef(null);
			const drag = react.useRef(null);
			const base = layoutBlueprint(bp);
			const prevL = react.useRef(null);
			const D = diffBlueprint(prevL.current, base);
			react.useEffect(() => {
				prevL.current = base;
			}, [bp]);
			react.useEffect(() => {
				setOffsets({});
				setMulti([]);
			}, [bp]);
			const L = react.useMemo(() => applyNodeOffsets(base, offsets), [base, offsets]);
			if (base.empty) return h("div", {
				className: "wbm-chart-empty",
				"data-wbm-blueprint": "empty"
			}, "还没有任务：先让总管派活，蓝图会自动画出依赖与分层。");
			/**
			* 屏幕坐标 → 画布坐标（SVG 用户单位）。
			* SVG 的 CSS 宽高 = viewBox 宽高（1 单位 = 1px），transform-origin 为 0 0，
			* 所以 screen = 元素原点 + 画布坐标 × z + t；而 getBoundingClientRect() 已含 transform，
			* 于是 canvas = (client - rect.left) / z —— rect 本身已经把平移吸收掉了。
			*/
			const toCanvas = (e) => {
				const el = svgRef.current;
				if (!el) return {
					x: 0,
					y: 0
				};
				const r = el.getBoundingClientRect();
				return {
					x: (e.clientX - r.left) / view.z,
					y: (e.clientY - r.top) / view.z
				};
			};
			const wrapRef = react.useRef(null);
			/** 浮层定位：换算到 wrap 的局部坐标（浮层是 wrap 的绝对定位子元素，与 SVG transform 无关）。 */
			const toWrap = (e) => {
				const el = wrapRef.current;
				if (!el) return {
					x: 0,
					y: 0
				};
				const r = el.getBoundingClientRect();
				return {
					x: e.clientX - r.left + el.scrollLeft,
					y: e.clientY - r.top + el.scrollTop
				};
			};
			const depsOf = /* @__PURE__ */ new Map();
			for (const e of L.edges) {
				if (!depsOf.has(e.to)) depsOf.set(e.to, []);
				depsOf.get(e.to).push(e.from);
			}
			const tipForNode = (n) => [
				`${n.id} ${n.title}`,
				`状态：${n.state} · 负责人：${n.owner || "—"}`,
				`分层：${n.layer}${n.gate ? " · 闸门：" + n.gate : ""}${n.budget ? " · 预算：" + n.budget : ""}`,
				`依赖：${(depsOf.get(n.id) ?? []).join("、") || "（无）"}`,
				...n.oracle ? [`oracle：${n.oracle}`] : [],
				...n.critical ? ["★ 关键路径"] : [],
				...n.cyc ? ["⚠ 成环"] : [],
				...n.missing ? ["⚠ 缺依赖"] : [],
				"单击看详情 · 双击打开负责人会话 · 拖拽可临时挪位"
			];
			const tipForEdge = (e) => [`依赖：${e.from} → ${e.to}`, e.critical ? "★ 关键路径" : e.missing ? "⚠ 缺依赖（目标任务不存在）" : e.cyc ? "⚠ 成环" : "普通依赖"];
			const onWheel = (e) => {
				e.preventDefault();
				const p = toCanvas(e);
				const factor = Math.exp(-e.deltaY * .0015);
				setView((v) => zoomAt(v, v.z * factor, p.x, p.y));
			};
			const onPointerDown = (e) => {
				if (e.button !== 0) return;
				const p = toCanvas(e);
				const id = hitTestNode(L, p.x, p.y);
				if (id) {
					const o = offsets[id] ?? {
						dx: 0,
						dy: 0
					};
					drag.current = {
						kind: "node",
						id,
						sx: e.clientX,
						sy: e.clientY,
						vx: view.tx,
						vy: view.ty,
						ox: o.dx,
						oy: o.dy,
						moved: false
					};
				} else if (e.shiftKey) {
					drag.current = {
						kind: "box",
						sx: e.clientX,
						sy: e.clientY,
						vx: view.tx,
						vy: view.ty,
						ox: p.x,
						oy: p.y,
						moved: false
					};
					setMarquee({
						x1: p.x,
						y1: p.y,
						x2: p.x,
						y2: p.y
					});
				} else drag.current = {
					kind: "pan",
					sx: e.clientX,
					sy: e.clientY,
					vx: view.tx,
					vy: view.ty,
					ox: 0,
					oy: 0,
					moved: false
				};
				setTip(null);
			};
			const onPointerMove = (e) => {
				const d = drag.current;
				if (!d) return;
				const dxPx = e.clientX - d.sx, dyPx = e.clientY - d.sy;
				if (!d.moved && Math.abs(dxPx) + Math.abs(dyPx) < 4) return;
				d.moved = true;
				const k = 1 / view.z;
				if (d.kind === "pan") setView((v) => ({
					...v,
					tx: d.vx + dxPx * k,
					ty: d.vy + dyPx * k
				}));
				else if (d.kind === "node" && d.id) setOffsets((o) => ({
					...o,
					[d.id]: {
						dx: d.ox + dxPx * k,
						dy: d.oy + dyPx * k
					}
				}));
				else if (d.kind === "box") {
					const p = toCanvas(e);
					setMarquee({
						x1: d.ox,
						y1: d.oy,
						x2: p.x,
						y2: p.y
					});
				}
			};
			const onPointerUp = (e) => {
				const d = drag.current;
				drag.current = null;
				if (!d) return;
				if (d.kind === "box") {
					const m = marquee;
					setMarquee(null);
					if (m) setMulti(nodesInRect(L, normalizeRect(m.x1, m.y1, m.x2, m.y2)));
					return;
				}
				if (!d.moved && d.kind === "pan") {
					setMulti([]);
					return;
				}
				if (!d.moved && d.kind === "node" && d.id) onOpen && onOpen(d.id);
			};
			const onPointerLeave = () => {
				setTip(null);
				if (drag.current && drag.current.kind !== "node") {
					drag.current = null;
					setMarquee(null);
				}
			};
			const zoomBy = (f) => setView((v) => zoomAt(v, clampZoom(v.z + f), L.width / 2, L.height / 2));
			const resetView = () => {
				setView({
					z: 1,
					tx: 0,
					ty: 0
				});
				setOffsets({});
				setMulti([]);
			};
			const kids = [];
			for (const l of L.layers) kids.push(h("text", {
				key: "layer-" + l.name,
				className: "wbm-plan-layer",
				x: l.x,
				y: 18,
				"data-wbm-layer": l.name
			}, `${l.name} · ${l.count}`));
			for (const e of L.edges) if (e.path) {
				const show = (ev) => {
					const p = toWrap(ev);
					setTip({
						x: p.x,
						y: p.y,
						lines: tipForEdge(e)
					});
				};
				kids.push(h("path", {
					key: `edge-${e.from}-${e.to}`,
					className: "wbm-plan-link",
					d: e.path,
					"data-critical": e.critical,
					"data-missing": e.missing,
					"data-cyc": e.cyc,
					"data-anim": D.addedEdges.includes(`${e.from}->${e.to}`) ? "new" : void 0,
					"data-wbm-edge": `${e.from}->${e.to}`
				}));
				kids.push(h("path", {
					key: `hit-${e.from}-${e.to}`,
					className: "wbm-plan-hit",
					d: e.path,
					"data-wbm-edge-hit": `${e.from}->${e.to}`,
					onPointerEnter: show,
					onPointerMove: show,
					onPointerLeave: () => setTip(null)
				}));
			}
			for (const e of L.edges) if (e.path && e.critical) kids.push(h("path", {
				key: `flow-${e.from}-${e.to}`,
				className: "wbm-plan-flow",
				d: e.path
			}));
			if (marquee) {
				const r = normalizeRect(marquee.x1, marquee.y1, marquee.x2, marquee.y2);
				kids.push(h("rect", {
					key: "marquee",
					className: "wbm-plan-marquee",
					x: r.x,
					y: r.y,
					width: r.w,
					height: r.h,
					"data-wbm-marquee": ""
				}));
			}
			for (const n of L.nodes) {
				const show = (ev) => {
					const p = toWrap(ev);
					setTip({
						x: p.x,
						y: p.y,
						lines: tipForNode(n)
					});
				};
				kids.push(h("g", {
					key: n.id,
					className: "wbm-plan-node-g",
					"data-wbm-node": n.id,
					"data-wbm-node-open": n.id,
					"data-wbm-mark": n.mark,
					"data-anim": D.addedNodes.includes(n.id) ? "spawn" : D.stateChangedNodes.some((x) => x.id === n.id) ? "state" : void 0,
					"data-sel": selectedTask === n.id ? "1" : "0",
					"data-multi": multi.includes(n.id) ? "1" : "0",
					"data-dragging": drag.current?.kind === "node" && drag.current.id === n.id ? "1" : "0",
					role: "button",
					tabIndex: 0,
					style: { cursor: "grab" },
					onPointerEnter: show,
					onPointerMove: show,
					onPointerLeave: () => setTip(null),
					onDoubleClick: () => n.owner && onOpenSession && onOpenSession(n.owner),
					onKeyDown: (e) => {
						if (onOpen && (e.key === "Enter" || e.key === " ")) {
							e.preventDefault();
							onOpen(n.id);
						}
					}
				}, h("rect", {
					className: "wbm-plan-node",
					x: n.x,
					y: n.y,
					width: n.w,
					height: n.h,
					rx: 6,
					"data-critical": n.critical,
					"data-cyc": n.cyc
				}), h("line", {
					className: "wbm-plan-eye",
					x1: n.x + 8,
					y1: n.y + 10,
					x2: n.x + 8,
					y2: n.y + 40,
					stroke: n.color,
					"data-mark": n.mark
				}), h("text", {
					className: "wbm-plan-label",
					x: n.x + 18,
					y: n.y + 18,
					fontSize: 11,
					fontWeight: 650,
					fill: "var(--dsw-alias-label-primary)",
					"data-wbm-node-id": n.id
				}, clip(n.id + " " + n.title, 22)), h("text", {
					className: "wbm-plan-sub",
					x: n.x + 18,
					y: n.y + 34,
					fontSize: 9,
					fill: "var(--dsw-alias-label-secondary)"
				}, clip((n.owner || "—") + (n.gate ? " · " + n.gate : "") + (n.budget ? " · " + n.budget : ""), 26)), n.oracle && h("text", {
					className: "wbm-plan-sub",
					x: n.x + 18,
					y: n.y + 45,
					fontSize: 8,
					fill: "var(--dsw-alias-label-tertiary)"
				}, clip("oracle: " + n.oracle, 26)), n.missing && h("text", {
					x: n.x + n.w - 12,
					y: n.y + 14,
					fontSize: 10,
					textAnchor: "end",
					fill: "var(--dsw-alias-state-warn-primary)"
				}, "?")));
			}
			const zm = {
				z: view.z,
				zoomIn: () => zoomBy(.25),
				zoomOut: () => zoomBy(-.25),
				reset: resetView,
				fit: resetView,
				label: Math.round(view.z * 100) + "%"
			};
			const moved = Object.keys(offsets).length;
			return h("div", {
				ref: wrapRef,
				className: "wbm-plan-wrap",
				"data-wbm-blueprint": L.source,
				"data-wbm-dag-pan": view.tx !== 0 || view.ty !== 0 ? "1" : "0",
				"data-wbm-dag-multi": multi.length
			}, D.changed && h("div", {
				className: "wbm-plan-diff",
				"data-wbm-blueprint-diff": ""
			}, h("span", { className: "wbm-dot-live" }), D.summary), h(ZoomBar, { zm }), h("div", { className: "wbm-plan-hint" }, h("span", null, "拖空白=平移 · 滚轮=缩放 · 点节点=详情 · 双击=会话 · 拖节点=挪位 · Shift+拖空白=框选"), multi.length > 0 && h("span", {
				className: "wbm-plan-multi-count",
				"data-wbm-multi-count": multi.length
			}, `已框选 ${multi.length} 项`), moved > 0 && h("button", {
				type: "button",
				className: "wbm-zbtn",
				"data-wbm-dag-reset-layout": moved,
				onClick: () => setOffsets({})
			}, `还原 ${moved} 个挪动`)), h("svg", {
				ref: svgRef,
				className: "wbm-plan-svg",
				viewBox: `0 0 ${L.width} ${L.height}`,
				role: "img",
				"aria-label": `项目蓝图：${L.nodes.length} 个任务`,
				"data-wbm-zoom-level": view.z,
				"data-wbm-dag-interactive": "1",
				style: {
					transform: `translate(${view.tx}px,${view.ty}px) scale(${view.z})`,
					transformOrigin: "0 0",
					width: L.width + "px",
					height: L.height + "px",
					cursor: drag.current?.kind === "pan" ? "grabbing" : "default"
				},
				onWheel,
				onPointerDown,
				onPointerMove,
				onPointerUp,
				onPointerLeave
			}, ...kids), tip && h("div", {
				className: "wbm-plan-tip",
				"data-wbm-tip": "",
				role: "tooltip",
				style: {
					left: tip.x + 14 + "px",
					top: tip.y + 14 + "px"
				}
			}, ...tip.lines.map((t, i) => h("div", {
				key: i,
				className: i === 0 ? "wbm-plan-tip-hd" : "wbm-plan-tip-ln"
			}, t))), h("div", { className: "wbm-plan-legend wbm-gantt-legend" }, h("span", null, "实线=依赖 · 粗线=关键路径 · 红虚线=成环 · 琥珀虚线=缺依赖"), h("span", null, "色条：绿=完成 / 蓝=进行中 / 红=受阻 / 灰=未开始")));
		}
		/**
		* v0.4.0 单任务甘特（闸门 / 事件沿时间轴）——只在任务抽屉打开时按需取数。
		* 服务端 buildGantt 已把事件折成 bars + 轴范围；这里只换算成像素，绝不冒充实测。
		*/
		function GanttSvg({ g }) {
			const zm = useZoom(1);
			const [expanded, setExpanded] = react.useState(false);
			const L = layoutGantt(g, expanded ? 1400 : 760);
			const prevL = react.useRef(null);
			const D = diffGantt(prevL.current, L);
			react.useEffect(() => {
				prevL.current = L;
			}, [g]);
			if (L.empty) return h("div", {
				className: "wbm-chart-empty",
				"data-wbm-gantt": "empty"
			}, "暂无时间数据：派活 / 回报 / 验收后，这里会画出闸门进度。");
			const kids = [];
			for (const t of L.axis) kids.push(h("line", {
				key: "tick-" + t.x,
				className: "wbm-gantt-axis",
				x1: t.x,
				y1: L.plotTop - 6,
				x2: t.x,
				y2: L.height - BOTTOM_GT
			}), h("text", {
				key: "tl-" + t.x,
				className: "wbm-gantt-tick",
				x: t.x,
				y: L.plotTop - 9,
				textAnchor: "middle"
			}, t.label));
			if (L.forecast) kids.push(h("rect", {
				className: "wbm-gantt-forecast",
				x: L.forecast.x,
				y: L.plotTop,
				width: L.forecast.w,
				height: L.height - L.plotTop - BOTTOM_GT
			}));
			for (const b of L.bars) kids.push(h("rect", {
				key: "row-" + b.key,
				className: "wbm-gantt-row",
				x: L.plotLeft,
				y: b.y - 3,
				width: L.plotRight - L.plotLeft,
				height: b.h + 6
			}), h("text", {
				key: "lab-" + b.key,
				className: "wbm-gantt-label",
				x: 6,
				y: b.y + b.h - 5,
				"data-wbm-bar-label": b.key
			}, clip(b.key + " " + b.title, 18)), h("rect", {
				key: "bar-" + b.key,
				className: "wbm-gantt-bar",
				x: b.x,
				y: b.y,
				width: b.w,
				height: b.h,
				fill: b.color,
				"data-enter": D.grownBars.some((x) => x.key === b.key) ? "1" : void 0,
				"data-wbm-bar": b.key,
				"data-wbm-bar-state": b.state,
				"data-noevents": !b.hasEvents,
				"data-wbm-bar-start": b.startLabel
			}), b.state === "current" && h("rect", {
				key: "stripe-" + b.key,
				className: "wbm-gantt-stripe",
				x: b.x,
				y: b.y,
				width: b.w,
				height: b.h
			}), b.state === "current" && h("circle", {
				key: "front-" + b.key,
				className: "wbm-gantt-front",
				cx: b.x + b.w,
				cy: b.y + b.h / 2,
				r: 3.5
			}));
			for (const m of L.milestones) kids.push(h("path", {
				key: "ml-" + m.x + "-" + m.label,
				className: "wbm-gantt-ml",
				d: `M ${m.x} ${m.y - 5} L ${m.x + 5} ${m.y} L ${m.x} ${m.y + 5} L ${m.x - 5} ${m.y} Z`,
				stroke: m.color,
				"data-anim": D.addedMilestones.includes(m.label) ? "new" : void 0,
				"data-wbm-milestone": m.label
			}));
			kids.push(h("line", {
				className: "wbm-gantt-now",
				x1: L.nowX,
				y1: L.plotTop - 6,
				x2: L.nowX,
				y2: L.height - BOTTOM_GT,
				"data-wbm-now": g.now
			}));
			return h("div", {
				className: "wbm-gantt-wrap",
				"data-wbm-gantt": g.task,
				"data-wbm-gantt-expanded": expanded
			}, h(ZoomBar, {
				zm,
				onExpand: () => setExpanded((v) => !v),
				expanded
			}), h("svg", {
				className: "wbm-gantt-svg",
				viewBox: `0 0 ${L.width} ${L.height}`,
				role: "img",
				"aria-label": `任务 ${g.task} 的甘特图`,
				style: {
					transform: `scale(${zm.z})`,
					width: zm.z !== 1 || expanded ? L.width * zm.z + "px" : void 0
				},
				"data-wbm-zoom-level": zm.z
			}, h("defs", null, h("pattern", {
				id: "wbmStripe",
				width: 14,
				height: 14,
				patternUnits: "userSpaceOnUse",
				patternTransform: "rotate(35)"
			}, h("rect", {
				width: 14,
				height: 14,
				fill: "var(--dsw-alias-brand-primary)"
			}), h("rect", {
				className: "wbm-stripe-move",
				width: 6,
				height: 14
			}))), ...kids), h("div", { className: "wbm-gantt-legend" }, h("span", null, "绿=通过 / 红=打回 / 蓝=进行中 / 灰=未验收 · 虚线框=尚无事件"), h("span", null, "◆=里程碑 · 蓝色竖虚线=现在 · 淡底=预算区间")));
		}
		/** Bot 协同编队：总管 + exec 成员的状态呼吸、实时工具气泡、派活/回报信号脉冲。 */
		function AgentSquadStrip({ status, onOpen }) {
			const master = status?.master;
			const members = status?.members ?? [];
			const bots = [master && {
				id: master.id,
				title: "总管",
				role: "master",
				live: master.live,
				doing: master.doing
			}, ...members.map((m) => ({
				id: m.id,
				title: m.title || m.id,
				role: "exec",
				live: m.live,
				doing: m.doing
			}))].filter(Boolean);
			if (!bots.length) return null;
			return h("div", {
				className: "wbm-squad",
				"data-wbm-agent-strip": ""
			}, ...bots.map((b) => {
				const initial = b.role === "master" ? "总" : String(b.id).replace(/^.*\./, "").slice(0, 1).toUpperCase();
				return h("div", {
					key: b.id,
					className: "wbm-bot",
					"data-wbm-bot": b.id,
					"data-live": b.live,
					"data-signal": "0"
				}, h("div", {
					className: "wbm-bot-av",
					"data-role": b.role
				}, h("span", { className: "wbm-bot-ring" }), initial), h("div", { className: "wbm-bot-main" }, h("div", {
					className: "wbm-bot-name",
					title: b.id
				}, b.role === "master" ? "总管 · " + b.id : b.id), h("div", {
					className: "wbm-bot-bubble",
					"data-live": b.live === "running" ? "1" : "0",
					title: b.doing || "空闲"
				}, b.doing || (b.live === "running" ? "正在工作" : "空闲"))), h("span", {
					className: "wbm-bot-sig",
					"data-on": "0"
				}, ""), h("button", {
					type: "button",
					className: "wb-link",
					style: {
						position: "absolute",
						inset: 0,
						opacity: 0
					},
					"aria-label": "打开 " + b.id,
					onClick: () => onOpen(b.id, "@" + b.id + " ")
				}, ""));
			}));
		}
		/** 6 阶段流水线日志：漏斗筛选 + Agent/任务/关键词过滤 + 实时滚动（最新在上）。 */
		function PipelineView({ entries, selectedTask, onSelectTask }) {
			const [filters, setFilters] = react.useState({ ...emptyPipelineFilters });
			const counts = pipelineStageCounts(entries);
			const shown = filterPipeline(entries, filters);
			const actors = [...new Set(entries.map((e) => e.actorId))].filter(Boolean);
			const tasks = [...new Set(entries.map((e) => e.task).filter(Boolean))];
			return h("div", { "data-wbm-pipeline": "" }, h("div", {
				className: "wbm-stages",
				"data-wbm-stagebar": ""
			}, h("button", {
				type: "button",
				className: "wbm-stage",
				"data-on": filters.stage ? "0" : "1",
				onClick: () => setFilters((f) => ({
					...f,
					stage: ""
				}))
			}, "全部 ", h("b", null, String(entries.length))), ...PIPELINE_STAGES.map((s) => h("button", {
				key: s.id,
				type: "button",
				className: "wbm-stage",
				"data-on": filters.stage === s.id ? "1" : "0",
				onClick: () => setFilters((f) => ({
					...f,
					stage: f.stage === s.id ? "" : s.id
				}))
			}, s.short + " ", h("b", null, String(counts[s.id]))))), h("div", { className: "wbm-pipe-filters" }, h("select", {
				className: "wb-select",
				"aria-label": "按 Agent 过滤",
				value: filters.actor,
				onChange: (e) => setFilters((f) => ({
					...f,
					actor: e.target.value
				}))
			}, h("option", { value: "" }, "全部 Agent"), ...actors.map((a) => h("option", {
				key: a,
				value: a
			}, a))), h("select", {
				className: "wb-select",
				"aria-label": "按任务过滤",
				value: filters.task,
				onChange: (e) => setFilters((f) => ({
					...f,
					task: e.target.value
				}))
			}, h("option", { value: "" }, "全部任务"), ...tasks.map((t) => h("option", {
				key: t,
				value: t
			}, t))), h("input", {
				className: "wb-input",
				type: "search",
				"aria-label": "搜索流水线日志",
				placeholder: "搜索日志 / 任务号",
				value: filters.query,
				onChange: (e) => setFilters((f) => ({
					...f,
					query: e.target.value
				}))
			})), h("div", {
				className: "wbm-pipe-list",
				"data-wbm-loglist": ""
			}, !shown.length && h("div", { className: "wbm-chart-empty" }, "没有符合条件的流水线日志"), ...shown.map((e) => h("div", {
				key: e.id,
				className: "wbm-log",
				"data-wbm-log": e.id,
				"data-sel": selectedTask && e.task === selectedTask ? "1" : "0",
				onClick: () => e.task && onSelectTask(e.task)
			}, h("span", { className: "wbm-log-time" }, pipelineTime(e.at)), h("span", {
				className: "wbm-stage-pill",
				"data-stage": e.stage
			}, PIPELINE_STAGES.find((s) => s.id === e.stage)?.short ?? e.stage), h("div", { style: { minWidth: 0 } }, h("span", {
				className: "wbm-log-actor",
				"data-role": e.actorRole
			}, e.actorId), " ", e.live && h("span", { className: "wbm-log-live" }), h("span", null, e.summary), e.task && h("span", { className: "wbm-log-task" }, "@" + e.task))))));
		}
		/** 底部常驻实时流水线 Dock：一行最新动态 + 可展开最近若干条。 */
		function PipelineDock({ entries }) {
			const [open, setOpen] = react.useState(false);
			const latest = entries[0];
			return h("div", {
				className: "wbm-dock",
				"data-wbm-pipeline-dock": ""
			}, h("span", { className: "wb-tag" }, h("span", { className: "wbm-dot-live" }), "实时流水线"), h("span", { className: "wbm-dock-latest" }, latest ? (PIPELINE_STAGES.find((s) => s.id === latest.stage)?.short ?? latest.stage) + " · " + latest.actorId + " — " + latest.summary : "暂无动态"), h("button", {
				type: "button",
				className: "wb-btn is-ghost",
				"data-wbm-dock-toggle": open ? "collapse" : "expand",
				onClick: () => setOpen((v) => !v)
			}, open ? "收起" : "展开"), open && h("div", {
				className: "wbm-pipe-list",
				style: {
					position: "absolute",
					right: "var(--wb-s4)",
					bottom: "44px",
					width: "min(560px,80%)",
					maxHeight: "240px",
					background: "var(--dsw-alias-bg-layer-1)",
					border: "1px solid var(--dsw-alias-border-l1)",
					borderRadius: "var(--wb-r-md)",
					boxShadow: "var(--wb-shadow,z-index)",
					zIndex: 5
				}
			}, ...entries.slice(0, 10).map((e) => h("div", {
				key: e.id,
				className: "wbm-log"
			}, h("span", { className: "wbm-log-time" }, pipelineTime(e.at)), h("span", {
				className: "wbm-stage-pill",
				"data-stage": e.stage
			}, PIPELINE_STAGES.find((s) => s.id === e.stage)?.short ?? e.stage), h("div", null, h("span", { className: "wbm-log-actor" }, e.actorId), " ", h("span", null, e.summary))))));
		}
		/** v0.6.0：蓝图 DAG ⇄ Markdown 列表 ⇄ 源码，三态共用同一份 /blueprint 只读投影。 */
		const BP_MARK_BOX = {
			done: "✓",
			running: "▸",
			blocked: "!",
			open: " "
		};
		const BP_MARK_TEXT = {
			done: "完成",
			running: "进行中",
			blocked: "受阻",
			open: "未开始"
		};
		function BlueprintMarkdownView({ bp, selectedTask, onSelectTask }) {
			const [source, setSource] = react.useState(false);
			const md = react.useMemo(() => buildBlueprintMarkdown(bp), [bp]);
			const lines = react.useMemo(() => buildBlueprintMarkdownLines(bp), [bp]);
			const [copied, setCopied] = react.useState(false);
			const copy = () => {
				try {
					navigator.clipboard?.writeText(md);
				} catch {}
				setSource(true);
				setCopied(true);
				setTimeout(() => setCopied(false), 1600);
			};
			return h("div", {
				className: "wbm-bp-md",
				"data-wbm-bp-md": ""
			}, h("div", { className: "wbm-bp-md-bar" }, h("span", { className: "wb-sub" }, "与 DAG 同源的分层列表 · 点任务打开右侧详情"), h("span", { className: "wb-spacer" }), h("button", {
				type: "button",
				className: "wb-btn is-ghost",
				"data-wbm-bp-md-source": source ? "list" : "source",
				onClick: () => setSource((v) => !v)
			}, source ? "☰ 返回列表" : "{} 查看源码"), h("button", {
				type: "button",
				className: "wb-btn",
				"data-wbm-bp-md-copy": "",
				onClick: copy
			}, copied ? "已复制 ✓" : "⧉ 复制 Markdown")), source ? h("textarea", {
				className: "wbm-bp-md-source",
				readOnly: true,
				"aria-label": "项目蓝图 Markdown 源码",
				value: md
			}) : h("div", {
				className: "wbm-bp-md-list",
				"data-wbm-bp-md-list": ""
			}, ...lines.map((l, i) => {
				if (l.kind === "task") return h("button", {
					key: "l" + i,
					type: "button",
					className: "wbm-bp-md-task",
					"data-wbm-bp-md-task": l.taskId,
					"data-sel": selectedTask === l.taskId ? "1" : "0",
					"aria-pressed": selectedTask === l.taskId,
					onClick: () => l.taskId && onSelectTask?.(l.taskId)
				}, h("span", {
					className: "wbm-bp-md-box",
					"data-mark": l.mark,
					"aria-hidden": "true"
				}, BP_MARK_BOX[l.mark ?? ""] ?? " "), h("span", { className: "wbm-bp-md-text" }, l.text.replace(/^- [.] /, "") + (l.cyc ? " · ⚠" : "")), h("span", { className: "wb-sub" }, BP_MARK_TEXT[l.mark ?? ""]));
				if (l.kind === "layer") return h("div", {
					key: "l" + i,
					className: "wbm-bp-md-layer"
				}, l.text.replace(/^## /, ""));
				if (l.kind === "title") return h("h3", {
					key: "l" + i,
					className: "wbm-bp-md-title"
				}, l.text.replace(/^# /, ""));
				if (l.kind === "warn") return h("div", {
					key: "l" + i,
					className: "wbm-plan-warn",
					"data-wbm-warning": "markdown"
				}, l.text.replace(/^> ⚠ /, ""));
				if (l.kind === "rule") return h("hr", { key: "l" + i });
				return h("div", {
					key: "l" + i,
					className: "wb-sub wbm-bp-md-note"
				}, l.text.replace(/^> /, "").replace(/^  - /, ""));
			})));
		}
		/** v0.6.0 主视图：项目蓝图（DAG / Markdown），带状态摘要与视图切换。 */
		function BlueprintBoard({ bp, view, onView, onOpen, onOpenSession, selectedTask }) {
			const nodes = bp?.nodes ?? [];
			const totals = {
				running: 0,
				done: 0,
				blocked: 0,
				open: 0
			};
			for (const n of nodes) if (n.mark in totals) totals[n.mark]++;
			const isEmpty = !!bp && (bp.nodes?.length ?? 0) === 0;
			return h("section", {
				className: "wbm-bp-board",
				"data-wbm-bp-board": view,
				...isEmpty || !bp ? { "data-wbm-blueprint": !bp ? "loading" : "empty" } : {},
				"aria-label": "项目蓝图"
			}, h("div", { className: "wbm-bp-board-hd" }, h("div", {
				className: "wbm-bp-summary",
				"data-wbm-bp-summary": ""
			}, h("strong", null, (bp?.total ?? 0) + " 项任务"), h("span", null, totals.running + " 进行中"), h("span", null, totals.done + " 已完成"), h("span", { "data-tone": totals.blocked ? "bad" : "" }, totals.blocked + " 受阻"), h("span", null, totals.open + " 未开始")), h("span", { className: "wb-spacer" }), h("div", {
				className: "wbm-viewswitch",
				"data-wbm-bp-viewswitch": view,
				role: "group",
				"aria-label": "蓝图视图切换"
			}, h("button", {
				type: "button",
				"data-view": "dag",
				"data-on": view === "dag" ? "1" : "0",
				"aria-pressed": view === "dag",
				onClick: () => onView("dag")
			}, "▦ DAG 图"), h("button", {
				type: "button",
				"data-view": "md",
				"data-on": view === "md" ? "1" : "0",
				"aria-pressed": view === "md",
				onClick: () => onView("md")
			}, "☰ Markdown 列表"))), !bp ? h("div", { className: "wbm-chart-empty" }, "正在加载蓝图…") : isEmpty ? h("div", { className: "wbm-chart-empty" }, "这个项目还没有任务蓝图。") : view === "md" ? h(BlueprintMarkdownView, {
				bp,
				selectedTask,
				onSelectTask: onOpen
			}) : h(BlueprintSvg, {
				bp,
				onOpen,
				onOpenSession,
				selectedTask
			}));
		}
		function createPanel(ctx, board) {
			return function Panel(props) {
				const [projectChoice, setProjectChoice] = react.useState();
				const [tab, setTab] = react.useState("overview");
				const [mode, setMode] = react.useState("board");
				const [filters, setFilters] = react.useState({ ...emptyFilters });
				const [actionError, setActionError] = react.useState("");
				const [aliasFor, setAliasFor] = react.useState("");
				const [aliasDraft, setAliasDraft] = react.useState("");
				const [busy, setBusy] = react.useState(false);
				/** v0.5.0：节点↔日志联动选中、动效降级开关。 */
				const [selectedTask, setSelectedTask] = react.useState("");
				const [reduce, setReduce] = react.useState(false);
				/** v0.6.0 蓝图主视图：DAG / Markdown 双态，默认 DAG（蓝图优先首屏）。 */
				const [bpMode, setBpMode] = react.useState("dag");
				const selectTask = (id) => setSelectedTask((v) => v === id ? "" : id);
				/** 只读示例态：装完还没开张时用来"看看长什么样"，不写状态库、不发 action。 */
				const [preview, setPreview] = react.useState(false);
				const lock = react.useRef(false);
				const ref = react.useRef(null);
				const previousFocus = react.useRef(null);
				const drawerRef = react.useRef(null);
				const n = board.useNav();
				const ps = board.usePoll(() => board.getJson("/api/vssaros-master/projects"), ["projects"], 3e3, !preview);
				const psView = preview ? board.demoProjects() : ps.data;
				const projects = psView?.projects ?? [];
				const sid = props.sessionId;
				const currentMaster = projects.find((p) => p.master === sid)?.master;
				const current = board.usePoll(() => board.getJson(board.withSession("/api/vssaros-master/whoami", sid)), ["whoami", sid], 3e3, !preview && !!sid && !currentMaster && projectChoice === void 0);
				const selected = projectChoice ?? (sid ? currentMaster ?? (current.data?.project || current.data?.role ? current.data.master : "") : projects[0]?.master) ?? "";
				const st = board.usePoll(() => board.getJson(board.withSession("/api/vssaros-master/state?view=all", selected)), ["state", selected], 3e3, !preview && !!selected);
				const data = preview ? board.demoState() : selected ? st.data : void 0;
				const tasks = data?.tasks ?? [];
				const counts = dashboardCounts(data);
				const visible = filterDashboardTasks(tasks, filters);
				const status = data?.statusBar;
				const sessions = data?.sessions ?? [];
				const bctx = react.useMemo(() => ({
					sid: selected,
					master: data?.master ?? selected,
					project: data?.project,
					gateIndex: data?.gateIndex ?? {},
					askIndex: data?.askIndex ?? {},
					readonly: !!data?.archived
				}), [selected, data]);
				react.useEffect(() => {
					if (data) board.configureSnapshot(data);
				}, [data]);
				react.useLayoutEffect(() => {
					const drawer = drawerRef.current;
					if (n.view !== "task" || !drawer) return;
					previousFocus.current = document.activeElement;
					let focusInside = true;
					const trackFocus = (event) => {
						focusInside = drawer.contains(event.target);
					};
					document.addEventListener("focusin", trackFocus);
					drawer.focus();
					return () => {
						document.removeEventListener("focusin", trackFocus);
						if (focusInside && (drawer.contains(document.activeElement) || document.activeElement === document.body) && previousFocus.current?.isConnected) previousFocus.current.focus();
					};
				}, [
					n.view,
					n.view === "task" ? n.task : void 0,
					selected
				]);
				const switchProject = (value) => {
					board.setNav({ view: "list" });
					setProjectChoice(value);
					setFilters({ ...emptyFilters });
					setActionError("");
				};
				const openTask = (id) => board.setNav({
					view: "task",
					task: id
				});
				const openSession = (sid, prompt) => board.openSessionWith(sid, prompt);
				const refresh = () => {
					st.reload();
					ps.reload();
					bp.reload();
					gt.reload();
				};
				const run = async (fn) => {
					if (lock.current) return;
					lock.current = true;
					setBusy(true);
					setActionError("");
					try {
						await fn();
						refresh();
					} catch (e) {
						setActionError(String(e.message ?? e));
					} finally {
						lock.current = false;
						setBusy(false);
					}
				};
				const create = () => {
					if (preview) return;
					run(async () => {
						const path = await ctx.uiWorkspace.pickDirectory();
						if (!path) return;
						const { workspaceId } = await ctx.workspaces.create({ path });
						await ctx.uiWorkspace.openWorkspace(workspaceId, void 0, { agentPreset: board.MASTER_PRESET_ID });
					});
				};
				const action = (body) => {
					if (preview) return Promise.resolve();
					return run(() => board.postJson(board.withSession("/api/vssaros-master/action", selected), body));
				};
				const taskAction = (body) => action(body).then(() => {
					if (body.action === "alias") setAliasFor("");
				});
				const taskActions = (t) => taskActionButtons(h, t, {
					readonly: !!data?.archived,
					busy,
					editing: aliasFor === t.id,
					aliasDraft,
					onAliasDraft: setAliasDraft,
					onFocus: () => taskAction({
						action: "focus",
						task: t.id,
						on: !t.focus
					}),
					onAliasStart: () => {
						setAliasDraft(t.alias ?? "");
						setAliasFor(t.id);
					},
					onAliasSave: () => taskAction({
						action: "alias",
						task: t.id,
						alias: aliasDraft
					}),
					onAliasCancel: () => setAliasFor(""),
					onViewAction: (viewAction) => taskAction({
						action: viewAction,
						task: t.id
					})
				});
				const setFilter = (key, value) => setFilters((f) => ({
					...f,
					lane: void 0,
					[key]: value
				}));
				const card = (label, value, detail, onClick) => h("button", {
					key: label,
					className: "wb-card",
					onClick,
					"data-wbm-metric": label
				}, h("span", { className: "wb-card-label" }, label), h("strong", { className: "wbm-metric" }, value), h("span", { className: "wb-card-sub" }, detail));
				const taskCard = (t) => h("div", {
					key: t.id,
					className: "wbm-task",
					"data-wbm-task": t.id
				}, h("button", {
					className: "wbm-link",
					"data-wbm-task-open": t.id,
					onClick: () => openTask(t.id),
					style: {
						display: "block",
						width: "100%"
					}
				}, h("div", { className: "wbm-mini" }, h("span", { className: "wb-code" }, t.focus ? "★ " + t.id : t.id), h("span", {
					className: "wb-badge wbm-tone",
					"data-tone": taskLane(t)
				}, t.openAsks ? "等你定 " + t.openAsks : t.state)), h("div", { className: "wbm-task-title" }, t.alias || t.title), t.lastLine && h("div", { className: "wbm-task-summary" }, t.lastLine), h("div", { className: "wbm-task-meta" }, h("span", null, t.owner), h("span", null, t.gate || showDate(t.updated)))), taskActions(t));
				const empty = (title, text, button) => h("div", { className: "wb-empty wbm-empty" }, h("h2", { className: "wbm-heading" }, title), h("p", null, text), button);
				const filterRow = h("div", {
					className: "wbm-filters",
					role: "search"
				}, h("input", {
					className: "wb-input wbm-search",
					type: "search",
					"aria-label": "搜索任务",
					placeholder: "搜索编号、标题、负责人、回报",
					value: filters.query,
					onChange: (e) => setFilter("query", e.target.value)
				}), h("select", {
					className: "wb-select",
					"aria-label": "任务状态",
					value: filters.state,
					onChange: (e) => setFilter("state", e.target.value)
				}, h("option", { value: "" }, "全部状态"), ...[...new Set(tasks.map((t) => t.state))].map((x) => h("option", {
					key: x,
					value: x
				}, x))), h("select", {
					className: "wb-select",
					"aria-label": "任务负责人",
					value: filters.owner,
					onChange: (e) => setFilter("owner", e.target.value)
				}, h("option", { value: "" }, "全部负责人"), ...[...new Set(tasks.map((t) => t.owner))].map((x) => h("option", {
					key: x,
					value: x
				}, x))), h("select", {
					className: "wb-select",
					"aria-label": "任务范围",
					value: filters.scope,
					onChange: (e) => setFilter("scope", e.target.value)
				}, ...[
					"active",
					"all",
					"archived",
					"hidden"
				].map((x, i) => h("option", {
					key: x,
					value: x
				}, [
					"当前任务",
					"全部任务",
					"已归档",
					"已收起"
				][i]))), h("label", { className: "wbm-date" }, "派出日期", h("input", {
					className: "wb-input",
					type: "date",
					"aria-label": "派出日期从",
					value: filters.from,
					onChange: (e) => setFilter("from", e.target.value)
				}), "至", h("input", {
					className: "wb-input",
					type: "date",
					"aria-label": "派出日期到",
					value: filters.to,
					onChange: (e) => setFilter("to", e.target.value)
				})), h("button", {
					className: "wb-btn is-ghost",
					onClick: () => setFilters({ ...emptyFilters })
				}, "清除筛选"));
				/** 验收标准：整段文字 → 逐条列表（纯展示拆分，原文不动）。拆不出多条时原样显示一段。 */
				const criteriaBlock = (raw) => {
					const items = criteriaItems(raw);
					if (!items.length) return h("div", { "data-wbm-criteria": "empty" }, h("span", { className: "wbm-label" }, "验收标准"), "尚未记录");
					return h("div", { "data-wbm-criteria": items.length > 1 ? "list" : "single" }, h("span", { className: "wbm-label" }, "验收标准" + (items.length > 1 ? " · " + items.length + " 条" : "")), items.length > 1 ? h("ol", { className: "wbm-criteria" }, ...items.map((it, i) => h("li", {
						key: i,
						"data-wbm-criterion": i + 1
					}, it.mark && h("span", { className: "wbm-criterion-mark" }, it.mark), h("span", { className: "wbm-criterion-text" }, it.text)))) : h("div", { className: "wbm-criteria-single" }, items[0]?.text ?? ""));
				};
				const specCard = (sp) => h("section", {
					className: "wbm-spec",
					"data-wbm-spec": ""
				}, h("h4", null, "任务书与验收标准"), h("div", null, h("span", { className: "wbm-label" }, "任务书"), sp.title), criteriaBlock(sp.criteria), h("div", null, h("span", { className: "wbm-label" }, "预计耗时"), sp.expected), h("div", null, h("span", { className: "wbm-label" }, "产物目录"), sp.output));
				/** v0.6.0 任务详情增强：产出清单（只列路径）/ 负责 Agent 实时状态 / 任务专属流水线日志。全部来自真实只读数据。 */
				const taskExtras = (taskId) => {
					const t = threadView.data?.task;
					const products = t?.products ?? [];
					const owner = t?.owner ?? tasks.find((x) => x.id === taskId)?.owner;
					const member = (status?.members ?? []).find((m) => m.id === owner);
					const logs = pipelineEntries.filter((e) => e.task === taskId);
					return h(react.Fragment, null, h("section", {
						className: "wbm-section",
						"data-wbm-task-products": taskId
					}, h("h3", { className: "wbm-spec h4" }, "任务产出 · " + products.length + " 项"), t?.output && h("div", { className: "wb-sub" }, "产物目录 ", h("code", null, t.output)), products.length ? h("ul", { className: "wbm-drawer-products" }, ...products.map((f) => h("li", { key: f }, h("code", null, f)))) : h("div", { className: "wb-sub" }, "还没有回报里出现过的产出文件。"), h("p", { className: "wb-sub" }, "路径来自任务书 output 与成员回报正文；这里只列路径，不读取文件内容。")), h("section", {
						className: "wbm-section",
						"data-wbm-task-agent": taskId
					}, h("h3", { className: "wbm-spec h4" }, "负责 Agent"), h("div", { className: "wbm-drawer-agent" }, h("span", {
						className: "wbm-live",
						"data-live": member?.live ?? "unknown"
					}), h("strong", null, owner || "未指派"), h("span", { className: "wb-sub" }, liveLabel(member?.live ?? "unknown")), member?.doing && h("span", { className: "wb-code" }, member.doing))), h("section", {
						className: "wbm-section",
						"data-wbm-task-log": taskId
					}, h("h3", { className: "wbm-spec h4" }, "任务专属流水线 · " + logs.length + " 条"), logs.length ? h("div", { className: "wbm-task-log" }, ...logs.map((e) => h("div", {
						key: e.id,
						className: "wbm-task-log-row"
					}, h("span", { className: "t" }, e.at.slice(11)), h("span", {
						className: "wbm-stage-pill",
						"data-stage": e.stage
					}, PIPELINE_STAGES.find((x) => x.id === e.stage)?.short ?? e.stage), h("span", null, e.actorId + " · " + e.summary)))) : h("div", { className: "wb-sub" }, "当前轮询窗口里没有此任务的流水线事件。")));
				};
				const threadTask = n.view === "task" ? n.task : "";
				const thread = board.usePoll(() => board.getJson(board.withSession(`/api/vssaros-master/thread?task=${encodeURIComponent(threadTask)}`, selected)), [
					"thread",
					threadTask,
					selected
				], 5e3, !preview && !!threadTask && !!selected);
				react.useEffect(() => {
					thread.root(ref.current);
				}, [thread.root, threadTask]);
				/** 示例态的任务详情：与 demoState 同源，只读，不发请求。 */
				const demoThread = react.useMemo(() => {
					if (!preview || !threadTask) return void 0;
					const t = tasks.find((x) => x.id === threadTask);
					if (!t) return {
						task: null,
						items: []
					};
					return {
						task: {
							...t,
							spec: t.kind === "heavy" ? board.DEMO_SPEC : null,
							gates: [{
								gate: "G1",
								state: "passed"
							}, {
								gate: "G2",
								state: "current"
							}],
							claims: null,
							products: [],
							reminders: []
						},
						items: [{
							kind: "event",
							type: "task/report",
							no: 1,
							at: t.updated,
							atMs: 1,
							session: t.owner,
							data: {
								line: t.lastLine,
								body: "示例回报全文：类型检查、完整单测与打包审计已通过。"
							}
						}]
					};
				}, [
					preview,
					threadTask,
					tasks
				]);
				const threadView = preview ? {
					data: demoThread,
					error: void 0,
					reload: () => {},
					root: (_n) => {}
				} : thread;
				/** v0.4.0：整体蓝图 / 单任务甘特是只读投影，各自独立端点、按需轮询，
				*  不进 3s 的 /state 轮询；示例态用 client.board.js 的同一份只读夹具。 */
				const bp = board.usePoll(() => board.getJson(board.withSession("/api/vssaros-master/blueprint", selected)), ["blueprint", selected], 1e4, !preview && (tab === "blueprint" || tab === "overview") && !!selected);
				const bpView = preview ? board.demoBlueprint() : bp.data;
				const gt = board.usePoll(() => board.getJson(board.withSession(`/api/vssaros-master/gantt?task=${encodeURIComponent(threadTask)}`, selected)), [
					"gantt",
					threadTask,
					selected
				], 1e4, !preview && !!threadTask && !!selected);
				const gtView = preview ? board.demoGantt(threadTask) : gt.data;
				/** v0.5.0 Agent 执行流水线：独立只读端点按需轮询（蓝图 tab 或流水线 tab 激活时），示例态用同一份夹具。 */
				const pl = board.usePoll(() => board.getJson(board.withSession("/api/vssaros-master/pipeline?limit=60", selected)), ["pipeline", selected], 6e3, !preview && (tab === "blueprint" || tab === "pipeline" || tab === "overview" || n.view === "task") && !!selected);
				const pipelineEntries = preview ? board.demoPipeline() : pl.data?.entries ?? data?.pipeline ?? [];
				/** planRev 变化 ⇒ 总管刚改动蓝图/任务：立即刷新蓝图、甘特、流水线，不等 10s 定时器。 */
				const lastRev = react.useRef("");
				react.useEffect(() => {
					const rev = preview ? board.demoPlanRev() : data?.planRev || "";
					if (rev && lastRev.current && rev !== lastRev.current) {
						bp.reload();
						gt.reload();
						pl.reload();
						st.reload();
					}
					lastRev.current = rev;
				}, [data?.planRev, preview]);
				const overview = h(react.Fragment, null, h("h2", { className: "wbm-heading" }, data?.project?.id || "项目概览"), h("p", { className: "wb-sub" }, "先看项目蓝图，从依赖与分层下钻任务详情；指标与活动概览在下方。"), h(BlueprintBoard, {
					bp: preview ? board.demoBlueprint() : bp.data,
					view: bpMode,
					onView: setBpMode,
					onOpen: openTask,
					onOpenSession: openSession,
					selectedTask
				}), h("p", { className: "wb-sub" }, "从任务派发到验收，掌握项目当前进展。"), h("div", { className: "wbm-grid wbm-section" }, card("进行中", counts.running, "正在推进的任务", () => {
					setFilters({
						...emptyFilters,
						scope: "all",
						lane: "running"
					});
					setTab("tasks");
				}), card("待决策", counts.asks, counts.approvals + " 项原生审批待处理", () => setTab("decisions")), card("受阻 / 失败", counts.blocked, "查看阻塞原因", () => {
					setFilters({
						...emptyFilters,
						lane: "blocked",
						scope: "all"
					});
					setTab("tasks");
				}), card("已结束", counts.closed, "已完成和已取消", () => {
					setFilters({
						...emptyFilters,
						scope: "all",
						lane: "closed"
					});
					setTab("tasks");
				})), h("div", { className: "wbm-overview wbm-section" }, h("section", { className: "wbm-card" }, h("h3", null, "总管动态"), h("div", { className: "wbm-mini" }, h("span", {
					className: "wbm-live",
					"data-live": status?.master?.live
				}), h("strong", null, liveLabel(status?.master?.live)), data?.paused && h("span", { className: "wb-badge" }, "巡检已暂停")), h("p", { className: "wb-sub" }, status?.master?.doing || "尚未记录工具调用。可打开总管对话开始派活。"), h("div", { className: "wbm-line" }, h("span", { className: "wbm-label" }, "下次巡检"), h("span", { className: "wb-code" }, showDate(status?.nextSchedule))), h("div", { className: "wbm-line" }, h("div", null, h("span", { className: "wbm-label" }, "下次提醒"), status?.nextReminder && h("div", { className: "wb-sub" }, status.nextReminder.text)), h("span", { className: "wb-code" }, showDate(status?.nextReminder?.at))), h("div", { className: "wbm-mini wbm-section" }, h("button", {
					className: "wb-btn is-primary",
					onClick: () => openSession(data?.master || selected)
				}, "打开总管对话"), data?.project && !data?.archived && h("button", {
					className: "wb-btn",
					disabled: busy,
					onClick: () => action({ action: data.paused ? "resume" : "pause" })
				}, data.paused ? "恢复巡检" : "暂停巡检"))), h("section", { className: "wbm-card" }, h("h3", null, "最近变化"), ...tasks.slice().sort((a, b) => (b.updated || "").localeCompare(a.updated || "")).slice(0, 5).map((t) => h("div", {
					className: "wbm-line",
					key: t.id
				}, h("div", null, h("button", {
					className: "wb-link wb-row-title",
					onClick: () => openTask(t.id)
				}, t.id + " " + (t.alias || t.title)), h("div", { className: "wb-sub" }, t.lastLine || t.state)), h("span", { className: "wb-code" }, showDate(t.updated)))), !tasks.length && h("p", { className: "wb-sub" }, "通过总管对话派发第一项任务后，变化会显示在这里。"))), h("div", { className: "wbm-charts" }, h("section", {
					className: "wbm-card",
					"data-wbm-chart-panel": "status"
				}, h("h3", null, "状态分布"), h(Donut, { tasks })), h("section", {
					className: "wbm-card",
					"data-wbm-chart-panel": "trend"
				}, h("h3", null, "最近 7 天活动"), h(Trend, {
					tasks,
					today: data?.now
				}))));
				const taskView = h(react.Fragment, null, h("div", { className: "wbm-mini" }, h("h2", { className: "wbm-heading" }, "任务"), h("span", {
					className: "wb-stat",
					"data-wbm-filter-count": ""
				}, visible.length + " / " + tasks.length), h("span", { className: "wb-spacer" }), h("button", {
					className: "wb-btn",
					onClick: () => openSession(data?.master || selected, "新任务：")
				}, "＋ 新任务"), ...["board", "list"].map((x, i) => h("button", {
					className: "wb-btn",
					key: x,
					"aria-pressed": mode === x,
					onClick: () => setMode(x)
				}, ["看板", "列表"][i]))), filterRow, visible.length ? mode === "board" ? h("div", {
					className: "wbm-kanban",
					"data-wbm-kanban": ""
				}, ...lanes.map((l) => h("section", {
					key: l.id,
					className: "wbm-lane",
					"data-wbm-lane": l.id
				}, h("div", { className: "wbm-lane-hd" }, l.title, h("span", { className: "wb-num" }, visible.filter((t) => taskLane(t) === l.id).length)), ...visible.filter((t) => taskLane(t) === l.id).map(taskCard), !visible.some((t) => taskLane(t) === l.id) && h("div", {
					className: "wb-sub",
					style: { padding: "12px" }
				}, "没有任务")))) : h("div", { className: "wbm-tablewrap" }, h("table", {
					className: "wb-table",
					"data-wbm-list": ""
				}, h("thead", null, h("tr", null, ...[
					"任务",
					"状态",
					"负责人",
					"闸门",
					"最近更新",
					"操作"
				].map((x) => h("th", { key: x }, x)))), h("tbody", null, ...visible.map((t) => h("tr", {
					key: t.id,
					"data-wbm-task": t.id
				}, h("td", null, h("button", {
					className: "wb-link",
					"data-wbm-task-open": t.id,
					onClick: () => openTask(t.id)
				}, t.id + " " + (t.alias || t.title))), h("td", {
					className: "wbm-tone",
					"data-tone": taskLane(t)
				}, t.state), h("td", null, h("button", {
					className: "wb-link",
					onClick: () => openSession(t.owner)
				}, t.owner)), h("td", null, t.gate || "—"), h("td", { className: "wb-code" }, showDate(t.updated)), h("td", { className: "wbm-actions-cell" }, taskActions(t))))))) : empty("没有符合条件的任务", "调整筛选条件，或打开总管对话派发新任务。", h("button", {
					className: "wb-btn",
					onClick: () => setFilters({
						...emptyFilters,
						scope: "all"
					})
				}, "显示全部任务")));
				const members = status?.members ?? [];
				const maxLoad = Math.max(1, ...members.map((m) => m.tasks.length));
				const membersView = h(react.Fragment, null, h("h2", { className: "wbm-heading" }, "成员与负载"), h("p", { className: "wb-sub" }, "负载按未结案任务数计算，条形长度相对于当前最忙成员。"), h("div", { className: "wbm-members wbm-section" }, ...members.map((m) => h("section", {
					className: "wbm-card",
					key: m.id,
					"data-wbm-member": m.id
				}, h("div", { className: "wbm-mini" }, h("span", {
					className: "wbm-live",
					"data-live": m.live
				}), h("strong", { className: "wb-row-title" }, m.title || m.id), h("span", { className: "wb-spacer" }), h("span", { className: "wb-badge" }, liveLabel(m.live))), h("p", { className: "wb-code" }, m.id), h("strong", null, m.tasks.length + " 项未结案 · " + m.tasks.filter((t) => t.state === "受阻").length + " 项受阻"), h("div", {
					className: "wbm-bar",
					role: "meter",
					"aria-label": m.id + " 未结案任务数",
					"aria-valuemin": 0,
					"aria-valuemax": maxLoad,
					"aria-valuenow": m.tasks.length
				}, h("span", { style: { width: m.tasks.length / maxLoad * 100 + "%" } })), h("div", { className: "wbm-member-tasks" }, ...m.tasks.map((t) => h("button", {
					key: t.id,
					className: "wb-btn",
					onClick: () => openTask(t.id)
				}, t.id + (t.gate ? " / " + t.gate : "")))), h("button", {
					className: "wb-btn wbm-section",
					onClick: () => openSession(m.id)
				}, "打开成员对话")))), !members.length && empty("还没有执行成员", "在总管对话中描述任务，让总管使用 master_spawn 建立团队。", h("button", {
					className: "wb-btn is-primary",
					onClick: () => openSession(data?.master || selected)
				}, "打开总管对话")), data?.unenrolled?.length > 0 && h("section", { className: "wbm-card wbm-section" }, h("h3", null, "未入编会话"), ...data.unenrolled.map((s) => h("div", {
					className: "wbm-line",
					key: s.session
				}, h("span", { className: "wb-code" }, s.session), h("button", {
					className: "wb-btn",
					onClick: () => openSession(s.session)
				}, "打开")))));
				const decisions = h(react.Fragment, null, h("h2", { className: "wbm-heading" }, "决策中心"), h("p", { className: "wb-sub" }, "回答总管提问，或前往原生对话完成审批。"), h("section", {
					className: "wbm-section",
					"data-wbm-decisions": ""
				}, ...(data?.asks ?? []).map((a) => h(board.AskCard, {
					key: a.id,
					a,
					onChanged: st.reload
				})), !(data?.asks ?? []).length && h("div", { className: "wbm-card" }, "没有待回答的提问。")), h("section", { className: "wbm-card wbm-section" }, h("h3", null, "原生审批 · " + counts.approvals), ...(data?.waiting ?? []).map((w) => h("div", {
					className: "wbm-line",
					key: w.session + ":" + w.since
				}, h("div", null, h("strong", null, w.session), h("div", { className: "wb-sub" }, w.tool || w.reason || "需要你在对话里确认"), h("div", { className: "wb-code" }, showDate(w.since))), h("button", {
					className: "wb-btn is-primary",
					onClick: () => openSession(w.session)
				}, "前往审批"))), !counts.approvals && h("p", { className: "wb-sub" }, "当前没有等待确认的工具调用。")), status?.counts?.asksOverdue > 0 && h("p", {
					className: "wbm-tone wbm-section",
					"data-tone": "waiting"
				}, status.counts.asksOverdue + " 项提问已等待超过 2 小时。"));
				/** v0.4.0 蓝图 tab：项目整体 DAG（依赖 / 分层 / 关键路径 / 漂移告警）。 */
				const bpWarnings = bpView?.warnings ?? [];
				const blueprintView = h(react.Fragment, null, h("h2", { className: "wbm-heading" }, "项目蓝图"), h("p", { className: "wb-sub" }, "长项目的整体依赖图：任务是只读投影，标记由执行状态派生。权威仍在任务状态、闸门、事件与任务书；这里不写回。"), h("div", {
					className: "wbm-plan-meta",
					"data-wbm-plan-meta": ""
				}, h("span", null, "数据源 ", h("b", null, bpView?.source === "spec" ? "任务书 ## 计划（真实依赖）" : "派生视图（按任务类型分层）")), h("span", null, "任务 ", h("b", null, String(bpView?.total ?? 0))), h("span", null, "分层 ", h("b", null, String((bpView?.layers ?? []).length))), h("span", null, "关键路径 ", h("b", null, String((bpView?.criticalPath ?? []).length) + " 跳")), h("span", null, "告警 ", h("b", null, String(bpWarnings.length)))), h(BlueprintBoard, {
					bp: bpView,
					view: bpMode,
					onView: setBpMode,
					onOpen: openTask,
					onOpenSession: openSession,
					selectedTask
				}), ...bpWarnings.map((w) => h("div", {
					key: w.kind + w.message,
					className: "wbm-plan-warn",
					"data-kind": w.kind,
					"data-wbm-warning": w.kind
				}, w.message)), h("p", { className: "wb-sub wbm-section" }, "在任务书里加 ## 计划 段（depends_on / layer / budget / oracle）即可补真实依赖、分层与关键路径；成环或指向不存在的任务会在上面标出，不会擅自断环。"));
				/** v0.5.0 流水线 tab：6 阶段 Agent 执行流水线实时日志。 */
				const pipelineView = h(react.Fragment, null, h("h2", { className: "wbm-heading" }, "Agent 执行流水线"), h("p", { className: "wb-sub" }, "从蓝图规划、派活、成员执行、回报、守卫拦截到闸门验收的实时联动日志；点日志行可联动高亮蓝图节点。"), h(PipelineView, {
					entries: pipelineEntries,
					selectedTask,
					onSelectTask: selectTask
				}));
				const error = actionError || st.error || ps.error;
				const bindPanel = react.useCallback((node) => {
					ref.current = node;
					ps.root(node);
					current.root(node);
					st.root(node);
				}, [
					ps.root,
					current.root,
					st.root
				]);
				return h(board.BoardCtx.Provider, { value: bctx }, h("div", {
					ref: bindPanel,
					className: "wbm wb-split",
					"data-vssaros-surface": "workbench",
					"data-vssaros-master-panel": "",
					"data-project": data?.project?.id || "",
					"data-reduce": reduce ? "1" : "0"
				}, h("section", { className: "wbm-business wb-pane" }, h("div", {
					className: "wb-toolbar wbm-toolbar",
					"data-dsh-workbench-toolbar": ""
				}, h("strong", { className: "wb-title" }, "vssaros-master"), h("span", { className: "wb-badge" }, "项目总管"), preview && h("span", {
					className: "wb-badge",
					"data-wbm-demo": "1",
					title: "只读示例数据，不会写入状态库"
				}, "示例 · 只读"), h("span", { className: "wb-spacer" }), h("select", {
					className: "wb-select wbm-project",
					"aria-label": "选择项目",
					value: selected,
					disabled: preview,
					onChange: (e) => switchProject(e.target.value)
				}, h("option", { value: "" }, "选择项目"), ...projects.map((p) => h("option", {
					key: p.id,
					value: p.master
				}, p.id)), psView?.legacyMaster && h("option", { value: psView.legacyMaster }, "旧总管")), preview ? h("button", {
					className: "wb-btn",
					"data-wbm-demo-exit": "1",
					onClick: () => {
						setPreview(false);
						setTab("overview");
						setFilters({ ...emptyFilters });
						board.setNav({ view: "list" });
						ps.reload();
					}
				}, "退出示例") : h(react.Fragment, null, h("button", {
					className: "wb-btn",
					onClick: refresh,
					"aria-label": "刷新项目数据"
				}, "↻"), h("button", {
					className: "wb-btn is-primary",
					disabled: busy,
					onClick: create
				}, busy ? "处理中…" : "＋ 创建项目"))), h("nav", {
					className: "wbm-nav",
					"aria-label": "主视图"
				}, h("span", { className: "wbm-nav-label" }, "主视图"), ...[
					["blueprint", "项目蓝图"],
					["tasks", "任务索引"],
					["pipeline", "项目流水线"]
				].map(([k, label]) => h("button", {
					key: k,
					type: "button",
					className: "wbm-nav-btn",
					"data-wbm-nav": k,
					"data-on": tab === k ? "1" : "0",
					"aria-pressed": tab === k,
					onClick: () => setTab(k)
				}, label)), h("span", { className: "wb-spacer" }), h("span", { className: "wbm-nav-label" }, "更多视图见下方标签")), h("nav", {
					className: "wbm-tabs",
					"aria-label": "工作台视图"
				}, ...[
					"overview",
					"tasks",
					"blueprint",
					"pipeline",
					"members",
					"decisions"
				].map((x, i) => h("button", {
					key: x,
					className: "wb-btn" + (tab === x ? " is-selected" : ""),
					"aria-pressed": tab === x,
					onClick: () => setTab(x),
					"data-wbm-tab": x
				}, [
					"概览",
					"任务",
					"蓝图",
					"流水线",
					"成员",
					"决策" + (counts.asks + counts.approvals ? " · " + (counts.asks + counts.approvals) : "")
				][i])), h("button", {
					type: "button",
					className: "wb-btn is-ghost",
					"data-wbm-reduce-toggle": reduce ? "on" : "off",
					title: "切换动效（无障碍降级）",
					onClick: () => setReduce((v) => !v)
				}, reduce ? "动效：降级" : "动效：完整")), error && h("div", {
					className: "wbm-error",
					role: "alert"
				}, error, h("button", {
					className: "wb-btn",
					onClick: () => {
						setActionError("");
						refresh();
					}
				}, "重试")), h("div", {
					className: "wbm-scroll wb-scroll",
					"data-vssaros-master-board": ""
				}, h(AgentSquadStrip, {
					status,
					onOpen: openSession
				}), !preview && !ps.data && !ps.error ? empty("正在加载项目", "获取项目列表…") : !preview && !selected ? empty("让总管协调你的项目", "选择项目目录创建总管会话；也可以先看看示例长什么样。", h("div", { className: "wbm-mini" }, h("button", {
					className: "wb-btn is-primary",
					disabled: busy,
					onClick: create
				}, "选择目录，创建项目"), h("button", {
					className: "wb-btn",
					"data-wbm-demo-enter": "1",
					onClick: () => {
						setPreview(true);
						setTab("overview");
						setFilters({ ...emptyFilters });
					}
				}, "载入示例看板"))) : !preview && !data ? empty("正在加载项目", "获取任务、成员和待决策事项…") : h(react.Fragment, null, data.archived && h("p", { className: "wb-badge" }, "项目已存档 · 只读"), tab === "overview" ? overview : tab === "tasks" ? taskView : tab === "blueprint" ? blueprintView : tab === "pipeline" ? pipelineView : tab === "members" ? membersView : decisions, h("div", {
					className: "wbm-refresh wbm-section",
					role: "status"
				}, "服务端时间 " + (data.now || "—") + " · 可见时每 3 秒刷新"))), h(PipelineDock, { entries: pipelineEntries })), n.view === "task" && (selected || preview) && h("div", {
					ref: drawerRef,
					className: "wbm-drawer dshm",
					role: "dialog",
					"aria-modal": false,
					"aria-label": "任务详情 " + n.task,
					tabIndex: -1,
					"data-wbm-drawer": n.task,
					onKeyDown: (e) => {
						if (e.key === "Escape") {
							e.stopPropagation();
							board.setNav({ view: "list" });
						}
					}
				}, h("div", { className: "wbm-assist-hd" }, h("span", { className: "wb-pane-title" }, "任务详情"), h("button", {
					className: "wb-btn",
					"aria-label": "关闭任务详情",
					onClick: () => board.setNav({ view: "list" })
				}, "✕")), h("div", { className: "wbm-drawer-body" }, threadView.data?.task?.spec && specCard(threadView.data.task.spec), h(GateStepper, { gates: threadView.data?.task?.gates }), h("section", {
					className: "wbm-section",
					"data-wbm-gantt-section": n.task
				}, h("h3", { className: "wbm-spec h4" }, "单任务甘特 · " + n.task), !gtView ? h("div", {
					className: "wbm-chart-empty",
					"data-wbm-gantt": "loading"
				}, "正在加载甘特…") : h(GanttSvg, { g: gtView }), ...(gtView?.warnings ?? []).map((wmsg, wi) => h("div", {
					key: wi,
					className: "wbm-plan-warn",
					"data-wbm-gantt-warning": ""
				}, wmsg))), taskExtras(n.task), h(board.TaskView, {
					key: selected + ":" + n.task,
					task: n.task,
					sessions,
					now: data?.now,
					onChanged: () => {
						if (!preview) {
							st.reload();
							thread.reload();
						}
					},
					onOpenDecisions: () => {
						setTab("decisions");
						board.setNav({ view: "list" });
					}
				})), h(board.RefCard, { sessions }))));
			};
		}
		function installStyle(ctx) {
			ctx.effect(() => {
				const style = document.createElement("style");
				style.textContent = CSS;
				document.head.appendChild(style);
				return () => style.remove();
			}, "vssaros-master: sidebar styling");
		}
		exports.CSS = CSS;
		exports.createPanel = createPanel;
		exports.installStyle = installStyle;
		return module.exports;
	}
});
