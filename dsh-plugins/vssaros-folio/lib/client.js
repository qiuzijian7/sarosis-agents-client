window.__ModuleLoader__.load({
	id: '@vssaros/dsh-folio',
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const React = require('react');
		const h = React.createElement;
		const { frameHtml, FRAME_CONTRACT } = require('./frame.html.js');
		const { layoutEdit } = require('./rml-layout.js');
		const TAB_ID = 'vssaros-folio:design';
		const ROUTE = '/x/folio';

		function api(path, options = {}) {
			return fetch(ROUTE + path, options).then(async response => {
				const body = await response.json().catch(() => ({ ok: false, error: '响应不是 JSON' }));
				if (!response.ok || body.ok === false) { throw new Error(body.error || body.code || ('HTTP ' + response.status)); }
				return body;
			});
		}

		function useFolioState() {
			const [state, setState] = React.useState({
				phase: 'loading', message: '', project: null, documents: [], path: '', text: '', savedText: '',
				mtimeMs: 0, size: { width: 1280, height: 720 }, dirty: false, selection: null, tree: null,
				zoom: 1, newName: '', diagnostics: [], frameReady: false,
			});
			return [state, (patch) => setState(current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }))];
		}

		function FolioDesigner(props) {
			const [state, update] = useFolioState();
			const frameRef = React.useRef(null);
			const nonceRef = React.useRef('folio-' + Math.random().toString(36).slice(2));
			const stateRef = React.useRef(state);
			stateRef.current = state;
			const post = React.useCallback((type, payload = {}) => {
				const frame = frameRef.current;
				if (frame && frame.contentWindow) {
					frame.contentWindow.postMessage({ source: FRAME_CONTRACT.host, nonce: nonceRef.current, type, payload }, '*');
				}
			}, []);
			const openDocument = React.useCallback(async (path, text, mtimeMs, size) => {
				const current = stateRef.current;
				if (current.dirty && current.path !== path && !window.confirm('当前界面有未保存改动，切换后会丢失草稿。继续吗？')) { return; }
				let documentText = text;
				let baseline = mtimeMs;
				let dimensions = size;
				if (documentText === undefined) {
					const loaded = await api('/api/document?path=' + encodeURIComponent(path));
					documentText = loaded.text; baseline = loaded.mtimeMs; dimensions = loaded.size;
				}
				update({ path, text: documentText, savedText: documentText, mtimeMs: baseline, size: dimensions || { width: 1280, height: 720 }, dirty: false, selection: null, message: '' });
				post('open', { path, text: documentText, size: dimensions });
			}, [post]);

			React.useEffect(() => {
				let disposed = false;
				async function boot() {
					try {
						const project = await api('/api/project');
						if (disposed) { return; }
						if (!project.ok) { update({ phase: 'error', message: project.error }); return; }
						const [engine, assets] = await Promise.all([api('/api/engine'), api('/api/assets')]);
						if (disposed) { return; }
						update({ phase: 'renderer', project, documents: project.documents || [] });
						post('boot', { script: engine.script, wasm: engine.wasm, assets: assets.assets || [] });
					} catch (error) {
						if (!disposed) { update({ phase: 'error', message: String(error.message || error) }); }
					}
				}
				boot();
				return () => { disposed = true; post('dispose'); };
			}, [post]);

			React.useEffect(() => {
				const onMessage = event => {
					const data = event.data;
					if (!data || data.source !== FRAME_CONTRACT.source || data.nonce !== nonceRef.current) { return; }
					if (event.source !== frameRef.current?.contentWindow) { return; }
					const payload = data.payload || {};
					if (data.type === 'ready') {
						update({ phase: 'ready', frameReady: true, message: 'Folio 渲染器 ' + (payload.version || '') + ' 已就绪' });
						const current = stateRef.current;
						if (current.path) { post('open', { path: current.path, text: current.text, size: current.size }); }
						else if (current.documents[0]) { void openDocument(current.documents[0]).catch(error => update({ message: String(error.message || error) })); }
					} else if (data.type === 'selection') {
						update({ selection: payload, tree: stateRef.current.tree });
					} else if (data.type === 'tree') {
						update({ tree: payload.tree, diagnostics: payload.diagnostics || [] });
					} else if (data.type === 'layout') {
						const current = stateRef.current;
						if (!current.tree || !payload.id) { return; }
						const result = layoutEdit(current.text, current.tree, payload.id, payload.properties);
						if (!result.changed) { update({ message: '该元素没有可写的源码位置，未改动草稿' }); return; }
						update({ text: result.text, dirty: true, message: '布局已写入草稿，按保存写回磁盘' });
						post('draft', { text: result.text });
					} else if (data.type === 'error') {
						update({ message: String(payload.message || '预览失败'), phase: 'ready' });
					}
				};
				window.addEventListener('message', onMessage);
				return () => window.removeEventListener('message', onMessage);
			}, [openDocument, post]);

			const createDocument = async () => {
				try {
					const created = await api('/api/document', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: state.newName || 'untitled' }) });
					const project = await api('/api/project');
					update({ documents: project.documents || [], newName: '' });
					await openDocument(created.path, created.text, created.mtimeMs, created.size);
				} catch (error) { update({ message: String(error.message || error) }); }
			};
			const saveDocument = async () => {
				const current = stateRef.current;
				if (!current.path) { return; }
				try {
					const saved = await api('/api/document?path=' + encodeURIComponent(current.path) + '&expectedMtimeMs=' + encodeURIComponent(current.mtimeMs), {
						method: 'PUT', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: current.text,
					});
					update({ savedText: current.text, dirty: false, mtimeMs: saved.mtimeMs, message: '已保存到 ' + current.path });
				} catch (error) { update({ message: String(error.message || error) }); }
			};
			const setText = text => update({ text, dirty: text !== stateRef.current.savedText, message: '' });
			const setZoom = zoom => { update({ zoom }); post('zoom', { scale: zoom }); };
			const styles = {
				root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: 'var(--vscode-editor-background,#1f1f1f)', color: 'var(--vscode-editor-foreground,#ddd)', fontSize: '12px' },
				toolbar: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', padding: '7px', borderBottom: '1px solid #ffffff20' },
				button: { padding: '4px 9px', background: '#0e639c', color: '#fff', border: 0, borderRadius: '3px', cursor: 'pointer' },
				input: { padding: '4px 7px', minWidth: '90px', background: '#313131', color: '#eee', border: '1px solid #ffffff25', borderRadius: '3px' },
				select: { padding: '4px 7px', maxWidth: '180px', background: '#313131', color: '#eee', border: '1px solid #ffffff25', borderRadius: '3px' },
				split: { display: 'flex', flex: 1, minHeight: 0 },
				code: { width: '38%', minWidth: '180px', resize: 'none', padding: '8px', background: '#181818', color: '#ddd', border: 0, borderRight: '1px solid #ffffff20', fontFamily: 'monospace', fontSize: '12px', lineHeight: 1.45 },
				preview: { flex: 1, minWidth: 0, overflow: 'auto', background: '#1b1b1b' },
				frame: { border: 0, width: state.size.width + 20, height: state.size.height + 20, display: 'block' },
				inspector: { borderTop: '1px solid #ffffff20', padding: '6px 8px', maxHeight: '92px', overflow: 'auto', whiteSpace: 'pre-wrap', opacity: .88 },
				status: { padding: '4px 8px', color: '#e0b074', borderTop: '1px solid #ffffff18', minHeight: '18px' },
			};
			const selection = state.selection || {};
			const rect = selection.rect || [];
			const computed = selection.inspection?.computed || {};
			return h('div', { style: styles.root, 'data-vssaros-folio': 'designer' },
				h('div', { style: styles.toolbar },
					h('strong', null, 'Folio'),
					h('select', { style: styles.select, value: state.path, onChange: event => void openDocument(event.target.value).catch(error => update({ message: String(error.message || error) })), 'aria-label': 'Folio 界面' },
						h('option', { value: '' }, '选择界面'),
						state.documents.map(path => h('option', { key: path, value: path }, path.replace(/^UI\/screens\//, '')))),
					h('input', { style: styles.input, value: state.newName, placeholder: '新界面名称', 'aria-label': '新界面名称', onChange: event => update({ newName: event.target.value }) }),
					h('button', { style: styles.button, onClick: createDocument, 'data-vssaros-folio': 'create' }, '新建'),
					h('button', { style: styles.button, onClick: saveDocument, disabled: !state.dirty || !state.path, 'data-vssaros-folio': 'save' }, state.dirty ? '保存 *' : '保存'),
					h('label', null, '缩放', h('input', { type: 'range', min: .25, max: 1.5, step: .05, value: state.zoom, onChange: event => setZoom(Number(event.target.value)), 'aria-label': '缩放' }), ' ' + Math.round(state.zoom * 100) + '%')),
				h('div', { style: styles.split },
					h('textarea', { style: styles.code, value: state.text, spellCheck: false, 'data-vssaros-folio': 'source', onChange: event => { setText(event.target.value); post('draft', { text: event.target.value }); }, 'aria-label': 'RML 源码' }),
					h('div', { style: styles.preview, 'data-vssaros-folio': 'preview' },
						h('iframe', { ref: frameRef, style: styles.frame, title: 'Folio 离线渲染器', sandbox: 'allow-scripts', srcDoc: frameHtml(), src: 'about:blank?nonce=' + nonceRef.current, 'data-vssaros-folio': 'frame' }))),
				h('div', { style: styles.inspector, 'data-vssaros-folio': 'inspector' }, state.selection?.id
					? ['选中 ' + selection.id + ' · ' + (selection.inspection?.tag || '') + ' · 位置 [' + rect.map(value => Math.round(value)).join(', ') + '] · left ' + (computed.left || '-') + ' · top ' + (computed.top || '-') + ' · width ' + (computed.width || '-') + ' · height ' + (computed.height || '-') + '\n拖动元素调整位置，拖动右下角调整尺寸；改动写入草稿后按保存。',
						...(state.diagnostics || []).slice(0, 3).map(entry => entry.code + ' ' + entry.message)]
					: '点击预览中的元素查看布局；拖动元素或其右下角可调整布局。'),
				h('div', { style: styles.status, 'data-vssaros-folio': 'status' }, state.message || (state.phase === 'loading' ? '正在发现 Folio 项目…' : state.phase === 'renderer' ? '正在启动项目自带的 Folio Studio 渲染器…' : '')));
		};

		function activate(ctx) {
			const install = sidebar => {
				if (!sidebar || typeof sidebar.registerTab !== 'function') { return () => {}; }
				try {
					return sidebar.registerTab({
						id: TAB_ID, title: 'Folio', description: '不启动 UE 创建、编辑并调整 Folio 界面', order: 85, single: true,
						component: FolioDesigner,
					});
				} catch (error) { console.warn('[vssaros-folio] 右栏注册失败：' + String(error && error.message || error)); return () => {}; }
			};
			try {
				const existing = ctx.get?.('betterSidebar');
				if (existing) { return install(existing); }
			} catch { /* Proxy 假 ctx 的缺省行为 */ }
			if (typeof ctx.inject === 'function') { ctx.inject(['betterSidebar'], scoped => install(scoped.betterSidebar)); }
			return () => {};
		}

		exports.apply = activate;
		exports.inject = [];
		exports.name = 'vssaros-folio';
		return module.exports;
	},
});
