window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	chunk: "client.createProject.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const CREATE_PROJECT_EVENT = "vssaros:open-create-project";
		// ★ 2026-12-01（用户拍板 B 稿）：左侧工作区 ⋯ 菜单首行「⚙️ 编辑工作区（管理文件夹）…」
		//   派发这个事件 ⇒ 同一个弹窗以编辑模式打开（预填名称 + 已有源文件夹，名称只读）。
		const EDIT_WORKSPACE_EVENT = "vssaros:open-edit-workspace";
		const MAX_FOLDERS = 32;
		const CREATE_API = "/x/chat-surface/api/create-project";
		const PICK_API = "/x/chat-surface/api/pick-project-folders";

		function baseName(path) {
			const parts = String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/);
			return parts[parts.length - 1] || String(path || "");
		}

		function uniquePaths(paths) {
			const seen = new Set();
			const out = [];
			for (const raw of paths) {
				if (typeof raw !== "string") { continue; }
				const path = raw.trim().replace(/[\\/]+$/, "");
				const key = path.replace(/\\/g, "/").toLowerCase();
				if (!path || seen.has(key)) { continue; }
				seen.add(key);
				out.push(path);
			}
			return out;
		}

		function validateDraft(draft) {
			const name = String(draft && draft.name || "").trim();
			const folders = uniquePaths((draft && draft.folders) || []);
			if (!name) { return "请输入项目名称"; }
			if (name.length > 120) { return "项目名称不能超过 120 个字符"; }
			if (folders.length === 0) { return "请至少添加一个源文件夹"; }
			if (folders.length > MAX_FOLDERS) { return "最多添加 32 个源文件夹"; }
			return "";
		}

		async function postJson(url, body) {
			const response = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body || {}),
			});
			let data = null;
			try { data = await response.json(); } catch { /* 非 JSON 回执按 HTTP 状态处理 */ }
			if (!response.ok || !data || data.ok !== true) {
				throw new Error((data && data.error) || ("HTTP " + response.status));
			}
			return data;
		}

		const STYLE = Object.freeze({
			overlay: {
				position: "fixed", inset: 0, zIndex: 1100,
				display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
				background: "rgba(0, 0, 0, .45)",
			},
			dialog: {
				boxSizing: "border-box", width: "min(520px, calc(100vw - 32px))",
				maxHeight: "calc(100vh - 40px)", overflowY: "auto", padding: "24px 24px 20px",
				borderRadius: 14, border: "1px solid var(--dsw-alias-border-l1, #3e3e3e)",
				background: "var(--dsw-alias-bg-base, #fff)",
				boxShadow: "0 24px 64px rgba(0, 0, 0, .32)",
				color: "var(--dsw-alias-label-primary, #222)",
			},
			head: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 22 },
			title: { margin: 0, fontSize: 20, fontWeight: 600, lineHeight: 1.3 },
			close: {
				border: 0, background: "none", cursor: "pointer", fontSize: 20, lineHeight: 1,
				color: "var(--dsw-alias-label-secondary, #737373)", padding: 4,
			},
			nameRow: {
				display: "flex", alignItems: "center", gap: 10, boxSizing: "border-box",
				width: "100%", height: 46, padding: "0 14px", borderRadius: 10,
				border: "1px solid var(--dsw-alias-border-l1, #4b89ff)",
				background: "var(--dsw-alias-bg-layer-1, transparent)",
			},
			icon: { flex: "none", opacity: .75, fontSize: 18 },
			input: {
				flex: "1 1 auto", minWidth: 0, border: 0, outline: "none", background: "none",
				color: "var(--dsw-alias-label-primary, #222)", fontSize: 14,
			},
			sectionLabel: { margin: "22px 0 10px", fontSize: 12, fontWeight: 600 },
			sourceBox: {
				boxSizing: "border-box", minHeight: 126, padding: "18px 14px",
				borderRadius: 10, border: "1px solid var(--dsw-alias-border-l1, #e5e5e5)",
				background: "var(--dsw-alias-bg-layer-1, transparent)",
			},
			emptyText: { textAlign: "center", fontSize: 13, color: "var(--dsw-alias-label-secondary, #737373)" },
			addButton: {
				display: "flex", alignItems: "center", gap: 6, margin: "12px auto 0",
				border: 0, borderRadius: 16, padding: "6px 13px", cursor: "pointer",
				background: "var(--dsw-alias-interactive-bg-active, #f0f0f0)",
				color: "var(--dsw-alias-label-primary, #222)", fontSize: 12,
			},
			folderList: { margin: "12px 0 0", display: "grid", gap: 6 },
			folderRow: {
				display: "flex", alignItems: "center", gap: 8, minWidth: 0,
				padding: "6px 8px", borderRadius: 7,
				background: "var(--dsw-alias-interactive-bg-active, #f4f4f4)", fontSize: 11,
			},
			folderPath: { flex: "1 1 auto", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
			remove: {
				flex: "none", border: 0, background: "none", cursor: "pointer",
				color: "var(--dsw-alias-label-secondary, #737373)", fontSize: 15, padding: "0 2px",
			},
			message: { minHeight: 18, margin: "10px 2px 0", fontSize: 11, color: "#f48771" },
			footer: { display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 28 },
			cancel: {
				appearance: "none", WebkitAppearance: "none", boxSizing: "border-box",
				display: "inline-flex", alignItems: "center", justifyContent: "center",
				flex: "0 0 auto", margin: 0, minWidth: 84, height: 36, padding: "0 16px",
				border: "1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))",
				borderRadius: "var(--dsw-radius-md, 10px)", background: "transparent", boxShadow: "none",
				cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 500,
				lineHeight: 1, textAlign: "center", whiteSpace: "nowrap",
				color: "var(--dsw-alias-label-primary, currentColor)",
			},
			submit: {
				appearance: "none", WebkitAppearance: "none", boxSizing: "border-box",
				display: "inline-flex", alignItems: "center", justifyContent: "center",
				flex: "0 0 auto", margin: 0, minWidth: 104, height: 36, padding: "0 18px",
				border: 0, borderRadius: "var(--dsw-radius-md, 10px)",
				background: "var(--dsw-alias-button-primary-fill, #0f1115)", boxShadow: "none",
				cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600,
				lineHeight: 1, textAlign: "center", whiteSpace: "nowrap",
				color: "var(--dsw-alias-label-primary-foreground, #fff)",
			},
		});

		/**
		 * ★ 2026-12-01：底部两枚按钮必须自洽。
		 * 真机现场：主按钮曾用 `--dsw-alias-bg-base`（浅色主题下 = #fff）配白字 ⇒ 整枚按钮白底白字消失；
		 * 取消按钮在部分宿主环境里被全局 `button` 规则撑成通栏大白块 ⇒ 两枚都不像按钮。
		 * 内联样式是兜底；下面这层带 `!important` 的作用域 CSS 用来压住宿主/页面注入的全局规则。
		 */
		const DIALOG_CSS = [
			"[data-vssaros-create-project] button[data-vssaros-create-project-cancel],",
			"[data-vssaros-create-project] button[data-vssaros-create-project-submit] {",
			"  -webkit-appearance:none!important; appearance:none!important; box-sizing:border-box!important;",
			"  display:inline-flex!important; align-items:center!important; justify-content:center!important;",
			"  flex:0 0 auto!important; float:none!important; position:static!important;",
			"  width:auto!important; max-width:none!important; height:36px!important;",
			"  min-height:0!important; max-height:none!important; margin:0!important;",
			"  border-radius:var(--dsw-radius-md, 10px)!important; box-shadow:none!important;",
			"  font-family:inherit!important; font-size:13px!important; line-height:1!important;",
			"  text-align:center!important; text-transform:none!important; letter-spacing:normal!important;",
			"  white-space:nowrap!important; outline:none!important; transform:none!important;",
			"  transition:none!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-cancel] {",
			"  min-width:84px!important; padding:0 16px!important;",
			"  border:1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))!important;",
			"  background:transparent!important; color:var(--dsw-alias-label-primary, currentColor)!important;",
			"  font-weight:500!important; cursor:pointer!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-submit] {",
			"  min-width:104px!important; padding:0 18px!important; border:0!important;",
			"  background:var(--dsw-alias-button-primary-fill, #0f1115)!important;",
			"  color:var(--dsw-alias-label-primary-foreground, #fff)!important;",
			"  font-weight:600!important; cursor:pointer!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-cancel]:hover:not(:disabled) {",
			"  background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-submit]:hover:not(:disabled) {",
			"  background:var(--dsw-alias-button-primary-hover, #43454a)!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-cancel]:disabled,",
			"[data-vssaros-create-project] button[data-vssaros-create-project-submit]:disabled {",
			"  opacity:.55!important; cursor:not-allowed!important;",
			"}",
			"[data-vssaros-create-project] button[data-vssaros-create-project-cancel]:focus-visible,",
			"[data-vssaros-create-project] button[data-vssaros-create-project-submit]:focus-visible {",
			"  outline:2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4176e6))!important;",
			"  outline-offset:2px!important;",
			"}",
		].join("\n");

		function FolderIcon() {
			return react.createElement("svg", {
				width: 17, height: 17, viewBox: "0 0 20 20", fill: "none",
				stroke: "currentColor", strokeWidth: 1.4, "aria-hidden": "true",
			}, react.createElement("path", { d: "M2.5 5.5h5l1.5 2h8.5v8.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" }));
		}

		function normalizeInitialDraft(raw) {
			const mode = raw && raw.mode === "edit" ? "edit" : "create";
			const name = String(raw && raw.name || "");
			const folders = uniquePaths((raw && raw.folders) || []).slice(0, MAX_FOLDERS);
			return { mode, name, folders };
		}

		function CreateProjectDialog(props) {
			const initial = normalizeInitialDraft(props && props.initialDraft);
			const isEdit = initial.mode === "edit";
			const [draft, setDraft] = react.useState({ name: initial.name, folders: initial.folders });
			const [message, setMessage] = react.useState("");
			const [busy, setBusy] = react.useState(false);
			const nameRef = react.useRef(null);
			const bridge = props && props.bridge;
			const useBridge = !!(bridge && typeof bridge.createProjectWorkspace === "function");
			const close = () => { if (!busy && props && props.onClose) { props.onClose(); } };

			react.useEffect(() => {
				if (nameRef.current) { nameRef.current.focus(); }
			}, []);
			react.useEffect(() => {
				const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
				window.addEventListener("keydown", onKey, true);
				return () => window.removeEventListener("keydown", onKey, true);
			});

			const pickFolders = async () => {
				if (busy) { return; }
				setMessage("");
				let picked = null;
				const api = bridge || (typeof window !== "undefined" ? window.vssarosDsh : null);
				if (api && typeof api.pickProjectFolders === "function") {
					picked = await api.pickProjectFolders();
				} else {
					const uw = props && props.uiWorkspace;
					if (uw && typeof uw.pickDirectory === "function") {
						picked = await uw.pickDirectory();
					}
				}
				if (!picked && typeof fetch === "function") {
					const result = await postJson(PICK_API, {});
					picked = result.folders;
				}
				if (picked && typeof picked.then === "function") { picked = await picked; }
				const list = Array.isArray(picked) ? picked : (typeof picked === "string" && picked ? [picked] : []);
				if (!list.length) { return; }
				const next = uniquePaths((draft.folders || []).concat(list)).slice(0, MAX_FOLDERS);
				setDraft({ name: draft.name, folders: next });
				if (list.length > MAX_FOLDERS - draft.folders.length) { setMessage("最多添加 32 个源文件夹"); }
			};

			const submit = async () => {
				if (busy) { return; }
				const error = validateDraft(draft);
				if (error) { setMessage(error); return; }
				setBusy(true);
				setMessage("");
				try {
					const foldersToCreate = uniquePaths(draft.folders);
					// ★ 编辑模式：名称只读 ⇒ 宿主按同名 .code-workspace 覆盖更新（不加 -2 副本），
					//   因此创建/编辑共用同一条桥命令与 Host 路由 ✓（不新增桥协议，零破坏）。
					if (useBridge) {
						await Promise.resolve(bridge.createProjectWorkspace(draft.name.trim(), foldersToCreate));
					} else {
						await postJson(CREATE_API, { name: draft.name.trim(), folders: foldersToCreate });
					}
					if (props && props.onCreated) { props.onCreated(draft.name.trim(), uniquePaths(draft.folders)); }
					if (props && props.onClose) { props.onClose(); }
				} catch (e) {
					setMessage((isEdit ? "保存失败：" : "创建项目失败：") + String((e && e.message) || e));
				} finally {
					setBusy(false);
				}
			};

			const folders = draft.folders || [];
			const submitLabel = busy ? (isEdit ? "正在保存…" : "正在创建…") : (isEdit ? "保存修改" : "创建项目");
			return react.createElement("div", {
				"data-vssaros-create-project-overlay": "1", role: "presentation", style: STYLE.overlay,
				onMouseDown: (e) => { if (e.target === e.currentTarget) { close(); } },
			}, react.createElement("div", {
				"data-vssaros-create-project": "1", role: "dialog", "aria-modal": "true",
				"aria-label": isEdit ? "编辑项目" : "创建项目",
				style: STYLE.dialog,
			},
				react.createElement("div", { style: STYLE.head },
					react.createElement("h2", { style: STYLE.title }, isEdit ? "编辑项目" : "创建项目"),
					react.createElement("button", {
						type: "button", "aria-label": "关闭", title: "关闭", style: STYLE.close,
						"data-vssaros-create-project-close": "1", onClick: close,
					}, "×")),
				react.createElement("div", { style: STYLE.nameRow },
					react.createElement("span", { style: STYLE.icon }, react.createElement(FolderIcon)),
					react.createElement("input", {
						ref: nameRef, type: "text", maxLength: 120, style: STYLE.input,
						"aria-label": "项目名称", placeholder: "项目名称",
						// 编辑模式下名称只读：宿主按「同名 .code-workspace」判定覆盖更新 ⇒ 改名会变成新建 ✗。
						readOnly: isEdit, title: isEdit ? "编辑已有工作区时不改名；这里只管理源文件夹" : "",
						"data-vssaros-create-project-name": "1", value: draft.name,
						onChange: (e) => { if (!isEdit) { setDraft({ name: e.target.value, folders }); setMessage(""); } },
						onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); void submit(); } },
					})),
				react.createElement("div", { style: STYLE.sectionLabel }, "源文件夹"),
				react.createElement("div", { style: STYLE.sourceBox, "data-vssaros-create-project-folders": "1" },
					folders.length === 0
						? react.createElement("div", { style: STYLE.emptyText }, "在此电脑上添加文件夹")
						: null,
					react.createElement("button", {
						type: "button", style: STYLE.addButton, disabled: busy,
						"data-vssaros-create-project-add": "1", onClick: () => { void pickFolders(); },
					}, "＋ 添加"),
					folders.length ? react.createElement("div", { style: STYLE.folderList },
						folders.map((path) => react.createElement("div", { key: path, style: STYLE.folderRow, "data-vssaros-create-project-folder": path },
							react.createElement("span", { style: { flex: "none" } }, react.createElement(FolderIcon)),
							react.createElement("span", { style: STYLE.folderPath, title: path }, baseName(path) + " · " + path),
							react.createElement("button", {
								type: "button", "aria-label": "移除 " + baseName(path), style: STYLE.remove,
								"data-vssaros-create-project-remove": path,
								onClick: () => setDraft({ name: draft.name, folders: folders.filter((f) => f !== path) }),
							}, "×")))) : null),
				react.createElement("div", { style: STYLE.message, role: "status", "aria-live": "polite" }, message),
				react.createElement("div", { style: STYLE.footer },
					react.createElement("button", {
						type: "button", style: STYLE.cancel, disabled: busy,
						"data-vssaros-create-project-cancel": "1", onClick: close,
					}, "取消"),
					react.createElement("button", {
						type: "button", style: STYLE.submit, disabled: busy,
						"data-vssaros-create-project-submit": "1", onClick: () => { void submit(); },
					}, submitLabel))));
		}

		function install(ctx, shell) {
			const bridge = (shell && shell.bridge) || (typeof window !== "undefined" ? window.vssarosDsh : null);
			try {
				const doc = typeof document !== "undefined" ? document : null;
				const root = doc && (doc.head || doc.documentElement);
				if (root && !(doc.querySelector && doc.querySelector('style[data-vssaros-create-project-css]'))) {
					const style = doc.createElement("style");
					style.dataset.vssarosCreateProjectCss = "1";
					style.textContent = DIALOG_CSS;
					root.appendChild(style);
				}
			} catch { /* 样式注入失败时仍保留内联兜底 */ }
			try {
			ctx.slots.inject("shell.overlay", () => {
				const Host = () => {
					// null = 关闭；否则是一份初始草稿（create / edit）⇒ 两种入口共用同一个弹窗。
					const [draft, setDraft] = react.useState(null);
					react.useEffect(() => {
						const onCreate = () => setDraft({ mode: "create", name: "", folders: [] });
						const onEdit = (e) => {
							const d = (e && e.detail) || {};
							setDraft({ mode: "edit", name: String(d.name || ""), folders: Array.isArray(d.folders) ? d.folders : [] });
						};
						window.addEventListener(CREATE_PROJECT_EVENT, onCreate);
						window.addEventListener(EDIT_WORKSPACE_EVENT, onEdit);
						return () => {
							window.removeEventListener(CREATE_PROJECT_EVENT, onCreate);
							window.removeEventListener(EDIT_WORKSPACE_EVENT, onEdit);
						};
					}, []);
					// key 带模式/名称 ⇒ 从创建切到编辑（或换一个工作区）时强制重建，
					// 否则 useState 会留着上一次的名称与源文件夹 ✗。
					return draft ? react.createElement(CreateProjectDialog, {
						key: draft.mode + ":" + draft.name,
						bridge,
						uiWorkspace: ctx.uiWorkspace,
						initialDraft: draft,
						onClose: () => setDraft(null),
						onCreated: (name, folders) => {
							try { window.dispatchEvent(new window.CustomEvent("vssaros:create-project-created", { detail: { name, folders } })); } catch { /* 诊断事件 */ }
						},
					}) : null;
				};
				return ctx.slots.register({ name: "shell.overlay", id: "vssaros-create-project", order: 105 }, Host);
			});
			} catch (e) {
				const state = shell && shell.state ? shell.state : {};
				state.createProjectError = String((e && e.message) || e);
			}
		}

		exports.install = install;
		exports.__test = { baseName, uniquePaths, validateDraft, normalizeInitialDraft, CREATE_PROJECT_EVENT, EDIT_WORKSPACE_EVENT, MAX_FOLDERS, CreateProjectDialog };
		return module.exports;
	}
});
