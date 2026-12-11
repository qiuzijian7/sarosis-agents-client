// @vssaros/dsh-media — workbench chunk（注册式工作台 + 右侧对话列 + 聊天内视频/3D 工具卡）
//
// 生成产物：node scripts/build-client.mjs（three.js + GLTFLoader + OrbitControls 打进本包）。
// 3D 卡只认宿主投影里的媒体库 ID，从同源鉴权字节路由取 GLB，绝不读外链或凭据。

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

window.__ModuleLoader__.load({
	id: '@vssaros/dsh-media',
	factory: (require) => {
		const module = { exports: {} };
		const react = require('react');

		const SITE_PATH = '/x/media/';
		const COLLAPSE_KEY = 'vssaros.media.convCollapsed';
		const WIDTH_KEY = 'vssaros.media.convWidth';
		const CONV_WIDTH = '380px';
		const WB_ID = 'vssaros/media';
		const VIDEO_TOOL_SLOT = 'tool.call.toolview';
		const VIDEO_LOCALE = 'vssaros-media-video';
		const MODEL3D_LOCALE = 'vssaros-media-model3d';
		// Must match the host projection: ownStore issues randomUUID() IDs only.
		const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
		const videoLocales = {
			en: {
				preparing: 'Preparing video request…',
				running: 'Generating video…',
				stopped: 'The video request was stopped.',
				failed: 'The video request failed.',
				label: 'Generated video {number}',
				unavailable: 'This video is unavailable for preview.',
				unarchived: '{count} of {total} videos are not available in the media library.',
				noPreview: 'No video preview is available.',
			},
			zh: {
				preparing: '正在准备视频请求…',
				running: '正在生成视频…',
				stopped: '视频请求已中止。',
				failed: '视频请求失败。',
				label: '生成的视频 {number}',
				unavailable: '此视频当前无法预览。',
				unarchived: '{total} 个视频中，有 {count} 个未能从媒体库预览。',
				noPreview: '没有可用的视频预览。',
			},
		};
		const model3dLocales = {
			en: {
				preparing: 'Preparing 3D request…',
				running: 'Generating 3D model…',
				stopped: 'The 3D request was stopped.',
				failed: 'The 3D request failed.',
				label: 'Generated 3D model {number}',
				unavailable: 'This 3D model is unavailable for preview.',
				unarchived: '{count} of {total} models are not available in the media library.',
				noPreview: 'No 3D preview is available.',
				openViewer: 'Open interactive 3D preview',
				closeViewer: 'Close 3D preview',
				wireframe: 'Wireframe',
				resetView: 'Reset view',
				loadingModel: 'Loading 3D model…',
				previewHint: 'Drag to orbit · scroll to zoom · right-drag to pan',
			},
			zh: {
				preparing: '正在准备 3D 生成请求…',
				running: '正在生成 3D 模型…',
				stopped: '3D 生成请求已中止。',
				failed: '3D 生成请求失败。',
				label: '生成的 3D 模型 {number}',
				unavailable: '此 3D 模型当前无法预览。',
				unarchived: '{total} 个 3D 模型中，有 {count} 个未能从媒体库预览。',
				noPreview: '没有可用的 3D 预览。',
				openViewer: '打开交互式 3D 预览',
				closeViewer: '收起 3D 预览',
				wireframe: '线框',
				resetView: '复位视角',
				loadingModel: '正在加载 3D 模型…',
				previewHint: '拖动旋转 · 滚轮缩放 · 右键拖动平移',
			},
		};

		function archivedVideos(meta) {
			const preview = meta?.videoPreview;
			if (preview?.version !== 1 || !Number.isSafeInteger(preview.total) || preview.total < 0
				|| !Array.isArray(preview.assetIds) || preview.assetIds.length > Math.min(4, preview.total)
				|| preview.assetIds.some(id => typeof id !== 'string' || !ASSET_ID.test(id))) { return null; }
			return preview;
		}

		/** Only host-projected media-store IDs reach the chat node; never URLs or paths. */
		function archivedModels(meta) {
			const preview = meta?.model3dPreview;
			if (preview?.version !== 1 || !Number.isSafeInteger(preview.total) || preview.total < 0
				|| !Array.isArray(preview.assetIds) || preview.assetIds.length > Math.min(4, preview.total)
				|| preview.assetIds.some(id => typeof id !== 'string' || !ASSET_ID.test(id))) { return null; }
			const posters = Array.isArray(preview.posters)
				? preview.posters.filter(id => typeof id === 'string' && ASSET_ID.test(id)).slice(0, preview.assetIds.length)
				: [];
			return { ...preview, posters };
		}

		function VideoPreview({ id, number, t }) {
			const [failed, setFailed] = react.useState(false);
			if (failed) {
				return react.createElement('span', { role: 'status' }, t('unavailable'));
			}
			return react.createElement('video', {
				src: `/x/media/api/bytes/${id}?preview=video`,
				'aria-label': t('label', { number }),
				controls: true,
				playsInline: true,
				preload: 'none',
				style: { display: 'block', width: '100%', maxWidth: 480, maxHeight: 300, borderRadius: 6 },
				onError: () => setFailed(true),
			});
		}

		function VideoToolView({ callId, phase, block, t }) {
			if (phase !== 'result') {
				return react.createElement('div', { role: 'status' }, t(phase === 'preparing' ? 'preparing' : 'running'));
			}
			const content = Array.isArray(block?.content) ? block.content : [];
			const text = content
				.filter(part => part?.type === 'text' && typeof part.text === 'string')
				.map(part => part.text).filter(value => value.trim()).join('\n');
			const stopped = block?.error?.code === 'interrupted' || block?.meta?.stopped === true;
			const failed = block?.isError === true;
			const reason = (stopped || failed) && typeof block?.error?.reason === 'string' ? block.error.reason : '';
			const preview = stopped || failed ? null : archivedVideos(block?.meta);
			const missing = preview ? preview.total - preview.assetIds.length : 0;
			return react.createElement('div', { className: 'vssaros-video-tool-view', style: { display: 'grid', gap: 8, minWidth: 0 } },
				stopped ? react.createElement('div', { role: 'status' }, t('stopped')) : null,
				failed && !stopped ? react.createElement('div', { role: 'alert' }, t('failed')) : null,
				reason && !text.includes(reason) ? react.createElement('div', null, reason) : null,
				text ? react.createElement('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, text) : null,
				preview?.assetIds.map((id, index) => react.createElement(VideoPreview, { key: `${callId}:${id}:${index}`, id, number: index + 1, t })),
				missing > 0 ? react.createElement('div', { role: 'status' }, t('unarchived', { count: missing, total: preview.total })) : null,
				!text && !stopped && !failed && !missing && !preview?.assetIds.length
					? react.createElement('div', { role: 'status' }, t('noPreview')) : null,
			);
		}

		/**
		 * WebGL 视口：GLB 从同源鉴权路由取，react 卸载时释放 renderer / controls / 几何体。
		 * three.js 与 addons 已由构建脚本打进本 chunk（客户端加载器不给运行时拉包）。
		 */
		function Model3DViewer({ id, number, t }) {
			const hostRef = react.useRef(null);
			const [state, setState] = react.useState('loading');
			const [wireframe, setWireframe] = react.useState(false);
			const engine = react.useRef(null);

			react.useEffect(() => {
				const host = hostRef.current;
				if (!host) { return undefined; }
				let alive = true;
				let renderer, scene, camera, controls, frame, root;
				try {
					renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
					renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
					renderer.setSize(host.clientWidth || 420, 320);
					renderer.domElement.style.display = 'block';
					renderer.domElement.style.width = '100%';
					renderer.domElement.style.height = '320px';
					host.appendChild(renderer.domElement);
					scene = new THREE.Scene();
					scene.background = new THREE.Color(0x16161a);
					camera = new THREE.PerspectiveCamera(45, (host.clientWidth || 420) / 320, 0.01, 1000);
					camera.position.set(2.4, 1.8, 2.8);
					controls = new OrbitControls(camera, renderer.domElement);
					controls.enableDamping = true;
					scene.add(new THREE.AmbientLight(0xffffff, 1.6));
					const key = new THREE.DirectionalLight(0xffffff, 2.2);
					key.position.set(3, 5, 4);
					scene.add(key);
					const draw = () => {
						if (!alive) { return; }
						controls.update();
						renderer.render(scene, camera);
						frame = window.requestAnimationFrame(draw);
					};
					draw();
					const loader = new GLTFLoader();
					loader.load(`/x/media/api/bytes/${id}?preview=model3d`, (gltf) => {
						if (!alive) { return; }
						root = gltf.scene;
						const box = new THREE.Box3().setFromObject(root);
						const size = box.getSize(new THREE.Vector3());
						const center = box.getCenter(new THREE.Vector3());
						const scale = 2 / Math.max(size.x, size.y, size.z, 0.001);
						root.scale.setScalar(scale);
						root.position.copy(center).multiplyScalar(-scale);
						scene.add(root);
						engine.current = { root, controls, camera };
						setState('ready');
					}, undefined, () => { if (alive) { setState('failed'); } });
				} catch {
					if (alive) { setState('failed'); }
				}
				return () => {
					alive = false;
					if (frame) { window.cancelAnimationFrame(frame); }
					if (controls) { controls.dispose(); }
					if (root) {
						root.traverse(obj => {
							if (obj.geometry) { obj.geometry.dispose(); }
							if (obj.material) {
								for (const m of (Array.isArray(obj.material) ? obj.material : [obj.material])) { m.dispose(); }
							}
						});
					}
					if (renderer) { renderer.dispose(); renderer.domElement.remove(); }
					engine.current = null;
				};
			}, [id]);

			react.useEffect(() => {
				if (!engine.current) { return; }
				engine.current.root.traverse(obj => {
					if (obj.material) {
						for (const m of (Array.isArray(obj.material) ? obj.material : [obj.material])) {
							if ('wireframe' in m) { m.wireframe = wireframe; }
						}
					}
				});
			}, [wireframe, state]);

			if (state === 'failed') {
				return react.createElement('span', { role: 'status' }, t('unavailable'));
			}
			return react.createElement('div', { style: { display: 'grid', gap: 6 } },
				react.createElement('div', { ref: hostRef, 'aria-label': t('label', { number }), style: { borderRadius: 6, overflow: 'hidden', background: '#16161a' } }),
				state === 'loading' ? react.createElement('div', { role: 'status' }, t('loadingModel')) : null,
				react.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
					react.createElement('button', { type: 'button', 'aria-pressed': wireframe, onClick: () => setWireframe(v => !v) }, t('wireframe')),
					react.createElement('button', { type: 'button', onClick: () => {
						const e = engine.current;
						if (e) { e.camera.position.set(2.4, 1.8, 2.8); e.controls.target.set(0, 0, 0); e.controls.update(); }
					} }, t('resetView')),
					react.createElement('small', null, t('previewHint')),
				),
			);
		}

		function Model3DPreview({ id, posterId, number, t }) {
			const [open, setOpen] = react.useState(false);
			return react.createElement('div', { className: 'vssaros-model3d-preview', style: { display: 'grid', gap: 6 } },
				posterId && !open
					? react.createElement('img', {
						src: `/x/media/api/bytes/${posterId}?preview=video`,
						alt: t('label', { number }),
						style: { display: 'block', width: '100%', maxWidth: 420, borderRadius: 6 },
						onError: (ev) => { ev.currentTarget.style.display = 'none'; },
					})
					: null,
				react.createElement('button', { type: 'button', onClick: () => setOpen(v => !v) }, t(open ? 'closeViewer' : 'openViewer')),
				open ? react.createElement(Model3DViewer, { id, number, t }) : null,
			);
		}

		function Model3DToolView({ callId, phase, block, t }) {
			if (phase !== 'result') {
				return react.createElement('div', { role: 'status' }, t(phase === 'preparing' ? 'preparing' : 'running'));
			}
			const content = Array.isArray(block?.content) ? block.content : [];
			const text = content
				.filter(part => part?.type === 'text' && typeof part.text === 'string')
				.map(part => part.text).filter(value => value.trim()).join('\n');
			const stopped = block?.error?.code === 'interrupted' || block?.meta?.stopped === true;
			const failed = block?.isError === true;
			const reason = (stopped || failed) && typeof block?.error?.reason === 'string' ? block.error.reason : '';
			const preview = stopped || failed ? null : archivedModels(block?.meta);
			const missing = preview ? preview.total - preview.assetIds.length : 0;
			return react.createElement('div', { className: 'vssaros-model3d-tool-view', style: { display: 'grid', gap: 8, minWidth: 0 } },
				stopped ? react.createElement('div', { role: 'status' }, t('stopped')) : null,
				failed && !stopped ? react.createElement('div', { role: 'alert' }, t('failed')) : null,
				reason && !text.includes(reason) ? react.createElement('div', null, reason) : null,
				text ? react.createElement('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, text) : null,
				preview?.assetIds.map((id, index) => react.createElement(Model3DPreview, {
					key: `${callId}:${id}:${index}`, id, posterId: preview.posters[index], number: index + 1, t,
				})),
				missing > 0 ? react.createElement('div', { role: 'status' }, t('unarchived', { count: missing, total: preview.total })) : null,
				!text && !stopped && !failed && !missing && !preview?.assetIds.length
					? react.createElement('div', { role: 'status' }, t('noPreview')) : null,
			);
		}

		function savedWidth() {
			try {
				const v = localStorage.getItem(WIDTH_KEY);
				if (v && /^[0-9]+px$/.test(v)) { return v; }
			} catch (e) { /* ignore */ }
			return CONV_WIDTH;
		}

		/**
		 * 媒体库工作台面板：左 = 现有 /x/media/ 页面（iframe），右 = 官方对话（props.conversation）。
		 *
		 * 与外壳的契约（见 dsh-plugins/check-assistant-collapse.mjs）：
		 *   · 面板根写 data-vssaros-assist-collapsed（1 = 已收起）⇒ 外壳据此切换 « / »
		 *   · 监听 window 上的 vssaros:assist-expand / collapse（CustomEvent 只向上冒泡，挂子节点收不到）
		 */
		function MediaPanel(props) {
			const conversation = props && props.conversation ? props.conversation : null;
			const collapsedState = react.useState(() => {
				try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) { return false; }
			});
			const collapsed = collapsedState[0];
			react.useEffect(() => {
				const onToggle = (ev) => {
					const target = ev && ev.detail && ev.detail.workbench;
					if (target && target !== WB_ID) { return; }
					const open = ev.type === 'vssaros:assist-expand';
					collapsedState[1](!open);
					try { localStorage.setItem(COLLAPSE_KEY, open ? '0' : '1'); } catch (e) { /* ignore */ }
				};
				window.addEventListener('vssaros:assist-expand', onToggle);
				window.addEventListener('vssaros:assist-collapse', onToggle);
				return () => {
					window.removeEventListener('vssaros:assist-expand', onToggle);
					window.removeEventListener('vssaros:assist-collapse', onToggle);
				};
			}, []);


			const site = react.createElement('iframe', {
				src: SITE_PATH,
				title: '媒体库',
				'data-vssaros-media-site': '',
				style: { flex: '1 1 auto', width: '100%', height: '100%', border: 0, background: 'transparent' },
			});
			const siteWrap = react.createElement('div', { style: { flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex' } }, site);

			const rootStyle = { display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0, height: '100%', position: 'relative' };

			// 没有对话停靠点（宿主太旧）⇒ 整页就是媒体库，页面路由照常工作 ✓
			if (!conversation) {
				return react.createElement('div', {
					'data-vssaros-media-panel': '',
					'data-vssaros-assist-collapsed': '1',
					style: rootStyle,
				}, siteWrap);
			}

			// 拖动实现（挂 mousedown；拖动期间关掉 iframe 的 pointer-events，否则鼠标进 iframe 就收不到事件）
			const startDrag = (ev) => {
				ev.preventDefault();
				const el = ev.currentTarget;
				const aside = el.nextElementSibling;
				const left = el.previousElementSibling;
				if (!aside) { return; }
				const frames = left ? Array.prototype.slice.call(left.querySelectorAll('iframe')) : [];
				frames.forEach((f) => { f.style.pointerEvents = 'none'; });
				const startX = ev.clientX;
				const startW = aside.getBoundingClientRect().width;
				const onMove = (e) => {
					const w = Math.max(260, Math.min(720, startW + (startX - e.clientX)));
					aside.style.width = w + 'px';
				};
				const onUp = () => {
					frames.forEach((f) => { f.style.pointerEvents = ''; });
					document.removeEventListener('mousemove', onMove);
					document.removeEventListener('mouseup', onUp);
					try { localStorage.setItem(WIDTH_KEY, aside.style.width); } catch (e) { /* ignore */ }
				};
				document.addEventListener('mousemove', onMove);
				document.addEventListener('mouseup', onUp);
			};
			// 拖动条：纯 DOM 改 aside 宽度（不进 state ⇒ 不重渲染、不打断对话）
			const splitter = react.createElement('div', {
				'data-vssaros-media-split': '',
				title: '左右拖动调节宽度（双击复位）',
				onMouseDown: startDrag,
				style: {
					flex: '0 0 auto', width: '6px', cursor: 'col-resize',
					background: 'transparent', position: 'relative', zIndex: 5,
					display: collapsed ? 'none' : undefined,
				},
				onDoubleClick: (ev) => {
					const aside = ev.currentTarget.nextElementSibling;
					if (aside) { aside.style.width = CONV_WIDTH; try { localStorage.removeItem(WIDTH_KEY); } catch (e) { /* ignore */ } }
				},
			});

			const aside = react.createElement('aside', {
				'data-vssaros-media-conv': '',
				style: {
					flex: '0 0 auto', width: savedWidth(), minWidth: 0, minHeight: 0,
					display: collapsed ? 'none' : 'flex', flexDirection: 'column',
					borderLeft: '1px solid rgba(128,128,128,.22)',
				},
			}, conversation);

			return react.createElement('div', {
				'data-vssaros-media-panel': '',
				// 外壳据此决定「« 展开 / » 收起」
				'data-vssaros-assist-collapsed': collapsed ? '1' : '0',
				style: rootStyle,
			}, siteWrap, splitter, aside);
		}

		const DESCRIPTOR = {
			title: '媒体库',
			description: '媒体资产库；右侧内嵌 AI 助手对话（官方 chat-surface），默认 agent = 媒体库管家。',
			// vssaros: scheme ⇒ id 归一成 vssaros/media
			repository: 'vssaros:media',
			icon: 'codicon:file-media',
			// ★ 只有它为 true，宿主才会注入 props.conversation
			customFrame: true,
			layout: { businessSide: 'left' },
		};

		function apply(ctx) {
			// The Host first authenticates the browser at the application root.
			if (window.location.hash === '#vssaros-media') {
				window.location.replace('/x/media/');
				return;
			}
			ctx.effect(() => ctx.locale.register(VIDEO_LOCALE, videoLocales));
			ctx.effect(() => ctx.slots.inject(VIDEO_TOOL_SLOT, () => ctx.slots.register({
				name: VIDEO_TOOL_SLOT, key: 'video_generate', locale: VIDEO_LOCALE,
			}, VideoToolView)));
			ctx.effect(() => ctx.locale.register(MODEL3D_LOCALE, model3dLocales));
			ctx.effect(() => ctx.slots.inject(VIDEO_TOOL_SLOT, () => ctx.slots.register({
				name: VIDEO_TOOL_SLOT, key: 'generate_3d', locale: MODEL3D_LOCALE,
			}, Model3DToolView)));
			try {
				ctx.inject(['desktopWorkbenches'], (scope) => {
					const dw = scope.desktopWorkbenches || (scope.get && scope.get('desktopWorkbenches'));
					if (!dw || typeof dw.register !== 'function') { return; }
					scope.effect(() => dw.register(DESCRIPTOR, MediaPanel), 'vssaros-media: workbench');
				});
			} catch (e) {
				console.error('[vssaros-media] 注册工作台失败（页面仍可用）', e);
			}

			// ⚠ 2026-10-28：这里**不再**给 `layout.selectPanel` / `uiWorkspace.openSession` 打补丁。
		}

		module.exports = { apply, install: apply };
		module.exports.inject = ['slots', 'locale'];
		return module.exports;
	},
});
