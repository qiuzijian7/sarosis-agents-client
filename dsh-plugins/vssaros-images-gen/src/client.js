import { createGifViewer, gifSource } from './gif-view.js';
import { createGalleryView, imagesForResult } from './gallery.js';
import { createImageResultDefinition, IMAGE_RESULT_KIND } from './image-result-node.js';
import { acquireChatImageStyles, imageIcons, imageToPng } from './chat-image-style.js';

const chatSlot = 'conversation.chat.node';
const emptyChat = { subscribe: () => () => {}, getSnapshot: () => undefined };
const indexedChatRows = new WeakMap();

function projectedMedia(source, seq) {
	const rows = source.getSnapshot()?.nodes?.values?.();
	if (!Array.isArray(rows)) { return undefined; }
	let bySeq = indexedChatRows.get(rows);
	if (!bySeq) {
		bySeq = new Map();
		for (const node of rows) {
			if (node.kind === IMAGE_RESULT_KIND && node.visibility === 'visible') { bySeq.set(node.data.seq, node.data.media); }
		}
		indexedChatRows.set(rows, bySeq);
	}
	return bySeq.get(seq);
}

window.__ModuleLoader__.load({
	id: 'vssaros-images-gen',
	factory(require) {
		const React = require('react');
		const { createElement: h, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } = React;
		const { createPortal } = require('react-dom');
		const GifViewer = createGifViewer(React);
		const namespace = 'vssaros-images-gen';
		const slot = 'tool.call.toolview';
		const creativeSlot = 'conversation.input.right';
		const mediaApi = '/x/vssaros-bridge/api/media/';
		const kindOrder = ['image', 'video', 'model3d', 'audio'];
		const toolNames = [
			'vssaros_images_generate', 'vssaros_images_batch', 'vssaros_images_edit',
			'vssaros_images_edit_gif_frame',
		];
		const dictionaries = {
			en: {
				preparing: 'Preparing image request…',
				generating: 'Generating images…',
				stopped: 'The image request was stopped.',
				failed: 'The image request failed.',
				empty: 'No images were returned.',
				shownInChat: 'Images are shown in the conversation.',
				loading: 'Loading image {number}…',
				imageFailed: 'Could not load image {number}.',
				imageAlt: 'Generated image {number}',
				creative: 'Create', creativeTitle: 'Creative models', image: 'Image', video: 'Video', model3d: '3D', audio: 'Audio',
				unavailable: 'Not connected yet',
				search: 'Search models…', current: 'Current: {model}', unset: 'No default selected',
				loadingCatalog: 'Loading creative models…', missingCatalog: 'Creative models require a compatible VsSaros Bridge.',
				catalogError: 'Could not load creative models.', saveError: 'Could not save the default model.',
				saving: 'Saving default model…', retry: 'Retry', close: 'Close',
				noMatches: 'No matching models.', emptyKind: 'No available models in this category.',
				count: '{shown} available · {hidden} unavailable', matching: '{shown} matching models',
				signIn: 'LightAI sign-in required',
				openModels: 'Open model settings', manualModels: 'Settings → Models → LightAI',
				expired: 'LightAI sign-in expired', signingIn: 'Signing in to LightAI…',
				galleryTitle: "Gallery",
				galleryFilter: "Media type",
				galleryAll: "All",
				galleryImages: "Images",
				galleryVideos: "Videos",
				galleryEmpty: "No archived creations in this conversation.",
				galleryEmptyLoaded: "No matching creations in loaded history.",
				galleryEmptyImages: "No archived images in this conversation.",
				galleryEmptyVideos: "No archived videos in this conversation.",
				galleryLoadOlder: "Load earlier history",
				galleryLoading: "Loading conversation history…",
				galleryHistoryError: "Could not load conversation history.",
				galleryUnavailable: "Conversation history is unavailable.",
				galleryVideoUnavailable: "This video cannot be played.",
				galleryVideoLabel: "Generated video {number}",
				gifControls: "GIF controls",
				gifLoading: "Loading the original GIF…",
				gifFailed: "Could not preview the GIF.",
				gifLimit: "This GIF exceeds the frame or size limit.",
				gifFrame: "Frame {frame} of {count}",
				gifPause: "Pause",
				gifPlay: "Play",
				gifPrevious: "Previous frame",
				gifNext: "Next frame",
				gifSpeed: "Playback speed",
				gifEditLabel: "Describe the edit for this frame",
				gifPrepareEdit: "Add frame edit to draft",
				gifDraftPrompt: "Please use vssaros_images_edit_gif_frame with the following arguments: {payload}",
				gifDraftReady: "Draft updated. Send it to request the edit; LightAI still requires approval.",
				gifDraftBusy: "The composer is busy or the draft changed. Try again.",
				gifEditUnavailable: "Frame editing requires an available conversation composer.",
				gifDownload: "Download original GIF",
				gifOpen: "Play or edit GIF frames",
				gifHide: "Hide GIF controls",
				previewImage: "View full image",
				downloadImage: "Download image",
				generatedImage: 'Generated image', copyImage: 'Copy image', imageCopied: 'Image copied',
				copyImageFailed: 'Could not copy image', openImageTab: 'Open image in a new tab',
			},
			zh: {
				preparing: '正在准备生图请求…',
				generating: '正在生成图片…',
				stopped: '生图请求已中止。',
				failed: '生图请求失败。',
				empty: '没有返回图片。',
				shownInChat: '图片已显示在聊天正文中。',
				loading: '正在加载第 {number} 张图片…',
				imageFailed: '无法加载第 {number} 张图片。',
				imageAlt: '生成图片 {number}',
				creative: '创作', creativeTitle: '创作模型', image: '图像', video: '视频', model3d: '3D', audio: '音频',
				unavailable: '尚未接入生成参数',
				search: '搜索模型…', current: '当前：{model}', unset: '尚未选择默认模型',
				loadingCatalog: '正在读取创作模型…', missingCatalog: '创作模型需要兼容版本的 VsSaros Bridge。',
				catalogError: '无法读取创作模型目录。', saveError: '无法保存默认模型。',
				saving: '正在保存默认模型…', retry: '重试', close: '关闭',
				noMatches: '没有匹配的模型。', emptyKind: '此类别暂无可用模型。',
				count: '可用 {shown} 个 · 暂不可用 {hidden} 个', matching: '匹配 {shown} 个模型',
				signIn: 'LightAI 未登录',
				openModels: '前往模型设置', manualModels: '设置 → 模型 → LightAI',
				expired: 'LightAI 登录已失效', signingIn: '正在登录 LightAI…',
				galleryTitle: "作品",
				galleryFilter: "作品类型",
				galleryAll: "全部",
				galleryImages: "图片",
				galleryVideos: "视频",
				galleryEmpty: "此会话还没有已归档的创作作品。",
				galleryEmptyLoaded: "已加载的历史中没有匹配作品。",
				galleryEmptyImages: "此会话还没有已归档的图片。",
				galleryEmptyVideos: "此会话还没有已归档的视频。",
				galleryLoadOlder: "加载更早记录",
				galleryLoading: "正在加载会话历史…",
				galleryHistoryError: "无法加载会话历史。",
				galleryUnavailable: "会话历史不可用。",
				galleryVideoUnavailable: "无法播放此视频。",
				galleryVideoLabel: "生成视频 {number}",
				gifControls: "GIF 控制",
				gifLoading: "正在加载 GIF 原件…",
				gifFailed: "无法预览 GIF。",
				gifLimit: "这段 GIF 超过了帧数或大小限制。",
				gifFrame: "第 {frame} 帧，共 {count} 帧",
				gifPause: "暂停",
				gifPlay: "播放",
				gifPrevious: "上一帧",
				gifNext: "下一帧",
				gifSpeed: "播放倍速",
				gifEditLabel: "描述这一帧的修改",
				gifPrepareEdit: "将改帧请求加入草稿",
				gifDraftPrompt: "请用 vssaros_images_edit_gif_frame 按以下参数修改 GIF 帧：{payload}",
				gifDraftReady: "已加入草稿；发送后才会请求改帧，LightAI 仍须审批。",
				gifDraftBusy: "输入框正忙或草稿已变更，请重试。",
				gifEditUnavailable: "逐帧编辑需要可用的会话输入框。",
				gifDownload: "下载 GIF 原件",
				gifOpen: "播放或编辑 GIF 帧",
				gifHide: "收起 GIF 控制",
				previewImage: "查看大图",
				downloadImage: "下载图片",
				generatedImage: '生成的图片', copyImage: '复制图片', imageCopied: '图片已复制',
				copyImageFailed: '无法复制图片', openImageTab: '在新标签页打开图片',
			},
		};

		function icon(name) {
			return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
				strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
				h('path', { d: imageIcons[name] }));
		}

		function ChatImageCard({ image, url, alt, name, t, originalSource, originalGif, inputActions }) {
			const [full, setFull] = useState(false);
			const [expanded, setExpanded] = useState(false);
			const [notice, setNotice] = useState('');
			const fullImage = useRef(null);
			const preview = useRef(null);
			const opener = useRef(null);
			const timer = useRef();
			const copyRequest = useRef(0);
			useEffect(() => () => { copyRequest.current++; timer.current?.(); }, []);
			function open() {
				if (typeof fullImage.current?.showModal === 'function') {
					fullImage.current.showModal();
					setFull(true);
				}
			}
			async function copy() {
				const request = ++copyRequest.current;
				const source = preview.current;
				const browser = source?.ownerDocument.defaultView;
				let message = 'copyImageFailed';
				try {
					if (source?.naturalWidth && browser?.ClipboardItem && browser.navigator.clipboard?.write) {
						// Copy only displayed pixels. Do not refetch a URL or open another attachment route.
						const item = new browser.ClipboardItem({ 'image/png': imageToPng(source) });
						await browser.navigator.clipboard.write([item]);
						message = 'imageCopied';
					}
				} catch { /* A download is still available if copying is denied. */ }
				if (request !== copyRequest.current) { return; }
				timer.current?.();
				setNotice(message);
				if (browser) {
					const timeout = browser.setTimeout(() => setNotice(''), 2000);
					timer.current = () => browser.clearTimeout(timeout);
				}
			}
			const action = (tag, label, glyph, props = {}) => h(tag, { className: 'vssaros-image-action',
				'aria-label': t(label), title: t(label), ...props }, icon(glyph));
			return h('section', { className: 'vssaros-chat-image', 'aria-label': t('generatedImage') },
				h('strong', { style: { fontSize: 14, fontWeight: 600 } }, t('generatedImage')),
				h('div', { className: 'vssaros-image-frame' },
					h('button', { type: 'button', ref: opener, className: 'vssaros-image-trigger',
						'aria-label': t('previewImage'), 'aria-haspopup': 'dialog', onClick: open }, React.cloneElement(image, { ref: preview, style: undefined })),
					h('div', { className: 'vssaros-image-toolbar' },
						action('button', 'copyImage', 'copy', { type: 'button', onClick: copy }),
						!originalSource && action('a', 'downloadImage', 'download', { href: url, download: name || '' }),
						action('a', 'openImageTab', 'open', { href: url, target: '_blank', rel: 'noopener noreferrer' }),
						originalSource && action('button', expanded ? 'gifHide' : 'gifOpen', 'play', { type: 'button', 'aria-expanded': expanded, onClick: () => setExpanded(value => !value) })),
					notice && h('span', { className: 'vssaros-image-notice', role: 'status' }, t(notice))),
				expanded && originalSource ? h(GifViewer, { key: originalSource, src: originalSource, refInfo: originalGif, inputActions, t }) : null,
				h('dialog', { ref: fullImage, className: 'vssaros-image-lightbox', 'aria-label': t('previewImage'),
					onClick: event => { if (event.target === event.currentTarget) { event.currentTarget.close(); } },
					onClose: () => { setFull(false); opener.current?.focus(); } },
					action('button', 'close', 'close', { type: 'button', onClick: () => fullImage.current?.close() }),
					full ? h('img', { src: url, alt }) : null));
		}

		function AttachmentPreview({ callId, attachment, loadImage, number, t, originalGif, sessionId, inputActions, chatCard }) {
			const [expanded, setExpanded] = useState(false);
			const [fullSrc, setFullSrc] = useState(null);
			const fullImage = useRef(null);
			const originalSource = gifSource(sessionId, originalGif);
			// The host owns URL lifetimes. Key local state to the current request so an old URL
			// cannot flash before the effect runs, nor be restored by a late response.
			const request = useMemo(() => ({ attachment, loadImage }), [callId, attachment, loadImage]);
			const [result, setResult] = useState(null);
			useEffect(() => {
				let active = true;
				async function load() {
					let url;
					try {
						url = await request.loadImage?.(request.attachment);
					} catch {
						// A failed attachment must not hide other items or their result text.
					}
					if (active) {
						setResult({ request, url: typeof url === 'string' && url.trim() ? url : null });
					}
				}
				void load();
				return () => { active = false; };
			}, [request]);

			if (result?.request !== request) {
				return h('span', { role: 'status' }, t('loading', { number }));
			}
			if (!result.url) {
				return h('span', { role: 'alert' }, t('imageFailed', { number }));
			}
			const image = h('img', {
				src: result.url,
				alt: attachment.name || t('imageAlt', { number }),
				loading: 'lazy', decoding: 'async',
				style: { display: 'block', maxWidth: '100%', maxHeight: 320, borderRadius: 6 },
				onError: () => setResult(current => current === result ? { request, url: null } : current),
			});
			if (chatCard) {
				return h(ChatImageCard, { key: result.url, image, url: result.url, alt: image.props.alt, name: attachment.name, t, originalSource, originalGif, inputActions });
			}
			return h('figure', { style: { margin: 0, display: 'grid', gap: 6, maxWidth: '100%' } },
				expanded && originalSource ? h(GifViewer, { key: originalSource, src: originalSource, refInfo: originalGif, inputActions, t }) : image,
				h('figcaption', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
					h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: () => { if (typeof fullImage.current?.showModal === 'function') { setFullSrc(result.url); fullImage.current.showModal(); } } }, t('previewImage')),
					!originalSource ? h('a', { href: result.url, download: attachment.name || '' }, t('downloadImage')) : null,
					originalSource ? h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => setExpanded(value => !value) }, t(expanded ? 'gifHide' : 'gifOpen')) : null),
				h('dialog', { ref: fullImage, onClose: () => setFullSrc(null), 'aria-label': t('previewImage'), style: { maxWidth: '95vw', maxHeight: '95vh', padding: 12, color: 'inherit', background: 'var(--color-background, Canvas)' } },
					h('form', { method: 'dialog' }, h('button', { type: 'submit' }, t('close'))),
					fullSrc === result.url ? h('img', { src: fullSrc, alt: attachment.name || t('imageAlt', { number }), style: { display: 'block', maxWidth: '90vw', maxHeight: '80vh', objectFit: 'contain' } }) : null));
		}

		const GalleryView = createGalleryView(React, { ImagePreview: AttachmentPreview });

		function ResultImages({ media, callId, loadImage, t, sessionId, inputActions }) {
			const row = useRef(null);
			useEffect(() => acquireChatImageStyles(row.current.ownerDocument), []);
			return h('div', { ref: row, className: 'vssaros-chat-images' }, media.map(item =>
				h(AttachmentPreview, { key: JSON.stringify([sessionId, callId, item.mediaKey]), callId, attachment: item.attachment,
					loadImage, number: item.number, t, sessionId, inputActions, originalGif: item.originalGif, chatCard: true })));
		}

		function ImageResultView({ node, loadImage, t, sessionId, inputActions }) {
			const { seq, media } = node.data;
			return h('div', { className: 'vssaros-images-gen-result' }, h(ResultImages, {
				media: media.map((item, index) => ({ ...item, number: index + 1 })), callId: seq, loadImage, t, sessionId, inputActions }));
		}

		function ImageToolView({ callId, toolName, phase, block, loadImage, t, sessionId, inputActions, chatSource = emptyChat, projectionReady }) {
			const readProjected = () => projectionReady?.() && phase === 'result' && Number.isSafeInteger(block?.seq) && typeof loadImage === 'function'
				? projectedMedia(chatSource, block.seq) : undefined;
			const projected = useSyncExternalStore(chatSource.subscribe, readProjected, readProjected);
			if (phase !== 'result') {
				return h('div', { role: 'status' }, t(phase === 'preparing' ? 'preparing' : 'generating'));
			}
			const content = Array.isArray(block?.content) ? block.content : [];
			const text = content
				.filter(part => part?.type === 'text' && typeof part.text === 'string')
				.map(part => part.text).filter(value => value.trim()).join('\n');
			const attachments = content
				.filter(part => part?.type === 'image' && typeof part.attachment?.attachmentId === 'string' && part.attachment.attachmentId)
				.map(part => part.attachment);
			const interrupted = block?.error?.code === 'interrupted';
			const meta = block?.meta;
			const archived = imagesForResult(toolName, content, meta);
			const archivedRefs = new Set(archived.map(item => item.attachment.attachmentId.toLowerCase()));
			// Keep the host's original image blocks on older receipts that lack current metadata.
			const legacy = attachments.filter(ref => !archivedRefs.has(ref.attachmentId.toLowerCase()))
				.map((attachment, index) => ({ attachment, mediaKey: `legacy:${index}` }));
			const images = [...archived, ...legacy].map((item, index) => ({ ...item, number: index + 1 }));
			const failed = block?.isError || block?.meta?.stopped === true;
			const covered = !interrupted && !failed && Array.isArray(projected) ? new Set(projected.map(item => item.mediaKey)) : undefined;
			const remaining = covered ? images.filter(item => !covered.has(item.mediaKey)) : images;
			const reason = interrupted || failed ? block.error?.reason : undefined;
			return h('div', { className: 'vssaros-images-gen-preview', style: { display: 'grid', gap: 8 } },
				interrupted ? h('div', { role: 'status' }, t('stopped')) : null,
				interrupted && reason ? h('div', null, reason) : null,
				!interrupted && failed ? h('div', { role: 'alert' }, reason || t('failed')) : null,
				text && text !== reason ? h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, text) : null,
				remaining.length ? h(ResultImages, { media: remaining, callId, loadImage, t, sessionId, inputActions }) : null,
				remaining.length < images.length ? h('small', null, t('shownInChat')) : null,
				!images.length && !interrupted && !failed ? h('div', { role: 'status' }, t('empty')) : null);
		}

		async function requestCatalog(operation, { selection, signal, location } = {}) {
			const headers = { accept: 'application/json' };
			const token = location ? new URLSearchParams(location.search).get('token') : null;
			if (token) { headers.authorization = `Bearer ${token}`; }
			if (selection) { headers['content-type'] = 'application/json'; }
			const reply = await fetch(mediaApi + operation, selection
				? { method: 'POST', headers, body: JSON.stringify(selection) } : { headers, signal });
			const jsonType = /json/i.test(reply.headers.get('content-type') || '');
			if (operation === 'catalog' && (reply.status === 404 || (reply.ok && !jsonType))) {
				return null;
			}
			const payload = jsonType ? await reply.json() : null;
			if (!reply.ok || payload?.ok !== true || !Array.isArray(payload.providers) || !payload.defaults) {
				throw new Error(typeof payload?.error === 'string' ? payload.error : '');
			}
			return payload;
		}

			function catalogKinds(catalog) {
				const names = kindOrder.filter(key => typeof dictionaries.en[key] === 'string');
				for (const key of Object.keys(catalog?.defaults ?? {})) {
					if (!names.includes(key) && typeof dictionaries.en[key] === 'string') { names.push(key); }
				}
				return names;
			}

			function catalogGroups(catalog, kind) {
			return (catalog?.providers ?? []).flatMap(provider => {
				const list = provider?.kinds?.[kind];
				if (typeof provider?.id !== 'string' || !Array.isArray(list)) { return []; }
				const models = list.filter(model => typeof model?.id === 'string' && model.id);
				return models.length ? [{ provider, models }] : [];
			});
		}

		function loginHint(provider) {
			if (provider.id !== 'lightai') { return null; }
			if (provider.status?.expired) { return 'expired'; }
			return provider.status?.signedIn === true ? null : provider.status?.signingIn ? 'signingIn' : 'signIn';
		}

		// Styles are scoped to nodes this slot owns; no selectors target host controls.
		const creativeStyles = [
			'.vssaros-create-chip,.vssaros-create-panel button{border:0;background:none;color:inherit;font:inherit;cursor:pointer;border-radius:6px}',
			'.vssaros-create-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 7px;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}',
			'.vssaros-create-chip:hover,.vssaros-create-chip[aria-expanded=true],.vssaros-create-panel button:hover,.vssaros-create-panel button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}',
			'.vssaros-create-panel{position:fixed;z-index:1000;box-sizing:border-box;display:grid;gap:8px;overflow:auto;padding:10px;border:1px solid var(--dsw-alias-border-l2,GrayText);border-radius:10px;background:var(--dsw-alias-bg-layer-1,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:0 8px 28px rgba(0,0,0,.2);font-size:13px;overflow-wrap:anywhere}',
			'.vssaros-create-panel button{padding:5px 8px}.vssaros-create-panel button:disabled{cursor:default;opacity:.55}',
			'.vssaros-create-heading,.vssaros-create-kinds,.vssaros-create-options,.vssaros-create-model{display:flex;align-items:center;gap:6px}',
			'.vssaros-create-heading,.vssaros-create-model{justify-content:space-between}.vssaros-create-kinds{flex-wrap:wrap}',
			'.vssaros-create-options{display:grid;gap:3px}.vssaros-create-model{width:100%;text-align:left}.vssaros-create-model small{display:block}',
			'.vssaros-create-panel small,.vssaros-create-panel footer{color:var(--dsw-alias-label-secondary,inherit)}',
			'.vssaros-create-panel input{box-sizing:border-box;width:100%;padding:5px 8px;font:inherit;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2,GrayText);border-radius:6px}',
		].join('\n');

		function CreativePicker({ t, openModelSettings }) {
			const id = useId();
			const trigger = useRef(null);
			const panel = useRef(null);
			const closeButton = useRef(null);
			const saving = useRef(false);
			const [anchor, setAnchor] = useState(null);
			const [kind, setKind] = useState('image');
			const [query, setQuery] = useState('');
			const [reload, setReload] = useState(0);
			const [catalog, setCatalog] = useState(null);
			const [status, setStatus] = useState('loading');
			const [error, setError] = useState('');
			const [saveError, setSaveError] = useState(null);
			const [navigationFailed, setNavigationFailed] = useState(false);
			const [busy, setBusy] = useState(false);
			const doc = anchor?.ownerDocument;
			const view = doc?.defaultView;

			function close(restoreFocus) {
				setAnchor(null);
				if (restoreFocus) { trigger.current?.focus(); }
			}

			useEffect(() => {
				if (!anchor || !view) { return; }
				const controller = new AbortController();
				async function load() {
					try {
						const next = await requestCatalog('catalog', { signal: controller.signal, location: view.location });
						if (!controller.signal.aborted) { setCatalog(next); setStatus(next ? 'ready' : 'missing'); }
					} catch (failure) {
						if (!controller.signal.aborted) { setError(failure.message); setStatus('failed'); }
					}
				}
				void load();
				return () => controller.abort();
			}, [anchor, reload, view]);

			useEffect(() => {
				if (!anchor || !doc || !view) { return; }
				function place() {
					const box = anchor.getBoundingClientRect();
					if (!panel.current) { return; }
					const width = Math.min(360, Math.max(0, view.innerWidth - 16));
					const above = box.top - 16;
					const below = view.innerHeight - box.bottom - 16;
					const upward = above >= 360 || above >= below;
					Object.assign(panel.current.style, {
						width: `${width}px`, left: `${Math.max(8, Math.min(box.right - width, view.innerWidth - width - 8))}px`,
						maxHeight: `${Math.min(420, Math.max(0, upward ? above : below))}px`,
						top: upward ? 'auto' : `${box.bottom + 8}px`,
						bottom: upward ? `${view.innerHeight - box.top + 8}px` : 'auto',
					});
				}
				function outside(event) {
					if (!anchor.contains(event.target) && !panel.current?.contains(event.target)) { setAnchor(null); }
				}
				place();
				closeButton.current?.focus();
				doc.addEventListener('pointerdown', outside);
				view.addEventListener('resize', place);
				view.addEventListener('scroll', place, true);
				return () => {
					doc.removeEventListener('pointerdown', outside);
					view.removeEventListener('resize', place);
					view.removeEventListener('scroll', place, true);
				};
			}, [anchor, doc, view]);

			async function pick(provider, model) {
				if (saving.current || loginHint(provider) || model.routable !== true) { return; }
				saving.current = true;
				setBusy(true);
				setSaveError(null);
				try {
					const next = await requestCatalog('default', { location: view?.location, selection: { kind, provider: provider.id, model: model.id } });
					if (next.defaults[kind]?.provider !== provider.id || next.defaults[kind]?.model !== model.id) { throw new Error(''); }
					setCatalog(next);
					close(Boolean(panel.current));
				} catch (failure) {
					setSaveError(failure.message);
				} finally {
					saving.current = false;
					setBusy(false);
				}
			}

			function toggle(event) {
				if (anchor) { close(false); return; }
				if (saving.current) { return; }
				setQuery(''); setError(''); setSaveError(null); setStatus('loading');
				setNavigationFailed(false);
				setAnchor(event.currentTarget);
			}

			function onKeyDown(event) {
				if (event.key === 'Escape' && anchor) { event.stopPropagation(); close(true); }
			}

			const kinds = catalogKinds(catalog);
			const groups = catalogGroups(catalog, kind);
			const current = catalog?.defaults[kind];
			const isCurrent = (provider, model) => current?.provider === provider.id && current?.model === model.id;
			const selected = groups.flatMap(({ provider, models }) => models.filter(model => isCurrent(provider, model)))[0];
			const needle = query.trim().toLowerCase();
			let available = 0;
			let hidden = 0;
			let shown = 0;
			const modelGroups = status === 'ready' ? groups.map(({ provider, models }) => {
				const hint = loginHint(provider);
				const filtered = hint ? [] : models.filter(model => [provider.name, model.name, model.id].join(' ').toLowerCase().includes(needle));
				const usable = filtered.filter(model => model.routable === true);
				available += usable.length;
				hidden += models.length - usable.length;
				shown += usable.length;
				return hint || filtered.length ? h('section', { key: provider.id, className: 'vssaros-create-options' },
					!hint ? h('small', null, [provider.name || provider.id, provider.route].filter(Boolean).join(' · ')) : null,
					hint ? h('small', null, t(hint)) : null,
					hint && hint !== 'signingIn' ? h('div', null,
						h('button', { type: 'button', onClick: () => {
							if (openModelSettings()) { close(false); }
							else { setNavigationFailed(true); }
						} }, t('openModels')),
						navigationFailed ? h('div', { role: 'alert' }, t('manualModels')) : null) : null,
					usable.map(model => {
						const row = [model.name || model.id, h('small', null, [model.id, ...(Array.isArray(model.tags) ? model.tags : [])].join(' · '))];
						if (Number.isFinite(model.price)) { row.push(h('small', null, `${model.price} ${model.unit || provider.unit || ''}`.trim())); }
						return h('button', {
							key: model.id, type: 'button', className: 'vssaros-create-model', disabled: busy,
							'aria-pressed': isCurrent(provider, model), onClick: () => void pick(provider, model),
						}, h('span', null, ...row));
					})) : null;
			}) : null;
			const loginOnly = available === 0 && groups.some(({ provider }) => loginHint(provider));

			return h('span', null,
				h('style', null, creativeStyles),
				h('button', {
					type: 'button', ref: trigger, className: 'vssaros-create-chip', disabled: busy && !anchor,
					'aria-haspopup': 'dialog', 'aria-expanded': Boolean(anchor), 'aria-controls': anchor ? id : undefined,
					onClick: toggle, onKeyDown,
				}, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'currentColor' },
					h('path', { d: 'M7 1l1.4 4.6L13 7l-4.6 1.4L7 13 5.6 8.4 1 7l4.6-1.4L7 1zm5 8 1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2z' }),
				), t('creative')),
				doc?.body && createPortal(h('div', {
					id, ref: panel, className: 'vssaros-create-panel', role: 'dialog', 'aria-labelledby': `${id}-title`, onKeyDown,
				},
					h('header', { className: 'vssaros-create-heading' },
						h('strong', { id: `${id}-title` }, t('creativeTitle')),
						h('button', { type: 'button', ref: closeButton, onClick: () => close(true) }, t('close'))),
					h('div', { className: 'vssaros-create-kinds', role: 'group', 'aria-label': t('creativeTitle') },
						kinds.map(value => h('button', { key: value, type: 'button', 'aria-pressed': kind === value, disabled: busy,
							onClick: () => { setKind(value); setQuery(''); setSaveError(null); },
						}, t(value)))),
					status === 'loading' ? h('div', { role: 'status' }, t('loadingCatalog')) : null,
					status === 'missing' || status === 'failed' ? h('div', null,
						h('div', { role: 'alert' }, t(status === 'missing' ? 'missingCatalog' : 'catalogError'), error ? ` ${error}` : ''),
						h('button', { type: 'button', onClick: () => { setError(''); setStatus('loading'); setReload(value => value + 1); } }, t('retry'))) : null,
					status === 'ready' ? h('div', { className: 'vssaros-create-options' },
						!loginOnly ? h('small', null, current?.model ? t('current', { model: selected?.name || current.model }) : t('unset')) : null,
						!loginOnly ? h('input', { type: 'search', 'aria-label': t('search'), placeholder: t('search'), value: query, onChange: event => setQuery(event.target.value) }) : null,
						busy ? h('div', { role: 'status' }, t('saving')) : null,
						saveError !== null ? h('div', { role: 'alert' }, t('saveError'), saveError ? ` ${saveError}` : '') : null,
						modelGroups,
						!loginOnly && shown === 0 ? h('div', null, t(needle ? 'noMatches' : 'emptyKind')) : null,
						!loginOnly ? h('footer', null, t(needle ? 'matching' : 'count', { shown: needle ? shown : available, hidden })) : null,
					) : null,
				), doc.body));
		}

		return {
			name: 'vssaros-images-gen-client',
			inject: ['slots', 'locale'],
			apply(ctx) {
				ctx.effect(() => ctx.locale.register(namespace, dictionaries));
				let projection;
				ctx.effect(() => ctx.slots.inject(chatSlot, () => {
					const conversation = ctx.get?.('uiConversation');
					if (typeof conversation?.events?.register !== 'function' || typeof conversation.binding !== 'function') { return () => {}; }
					let disposeRenderer;
					try {
						disposeRenderer = ctx.slots.register({ name: chatSlot, key: IMAGE_RESULT_KIND, locale: namespace }, ImageResultView);
						const disposeNode = conversation.events.register(createImageResultDefinition());
						projection = conversation;
						return () => { projection = undefined; try { disposeNode(); } finally { disposeRenderer(); } };
					} catch {
						disposeRenderer?.();
						return () => {};
					}
				}));
				for (const key of toolNames) {
					ctx.effect(() => ctx.slots.inject(slot, () => ctx.slots.register({
						name: slot, key, locale: namespace,
						inject: sessionId => {
							try { return { chatSource: ctx.get?.('uiConversation')?.binding?.(sessionId)?.target?.('chat') ?? emptyChat, projectionReady: () => !!projection }; }
							catch { return { chatSource: emptyChat }; }
						},
					}, ImageToolView)));
				}
				ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
					name: 'conversation.view', id: 'vssaros-creative-gallery', order: 30, locale: namespace,
					label: () => ctx.locale.bind?.(namespace)('galleryTitle') ?? dictionaries.en.galleryTitle,
					inject: sessionId => {
						const binding = ctx.get?.('sessions')?.binding?.(sessionId);
						const conversation = ctx.get?.('uiConversation');
						return { eventSource: binding?.eventSource, loadOlder: binding ? () => binding.session.loadOlder() : undefined,
							loadImage: conversation ? ref => conversation.imageUrl(sessionId, ref) : undefined };
					},
				}, GalleryView)));
				ctx.effect(() => ctx.slots.inject(creativeSlot, () => ctx.slots.register({
					name: creativeSlot, id: 'vssaros-creative', order: 10, locale: namespace,
					inject: () => ({ openModelSettings: () => {
						try {
							// The settings shell registers a shared handle whose create() returns its live instance.
							const store = ctx.slots.entriesOfSlot?.('sidebar.settings')?.[0]?.store;
							const actions = store?.create?.()?.actions;
							if (typeof actions?.openSection === 'function') { actions.openSection('models'); return true; }
							return ctx.get?.('vssarosSettingsNavigation')?.open('models') === true;
						}
						catch { return false; }
					} }),
				}, CreativePicker)));
			},
		};
	},
});
