export const IMAGE_TOOLS = new Set(['vssaros_images_generate', 'vssaros_images_batch', 'vssaros_images_edit', 'vssaros_images_edit_gif_frame']);
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/i;
const VIDEO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FILTERS = [['all', 'galleryAll'], ['image', 'galleryImages'], ['video', 'galleryVideos']];
const EMPTY_HISTORY = Object.freeze({ entries: Object.freeze([]) });
const EMPTY_SOURCE = { subscribe: () => () => {}, getSnapshot: () => EMPTY_HISTORY };
const useEmptySession = () => undefined;
const readOpenState = session => session.openState;
const readHasMore = session => session.hasMore;
const readLoadingOlder = session => session.loadingOlder;
const readHistoryStatus = session => session.historyLoadStatus;

function isAttachmentId(value) {
	return typeof value === 'string' && ATTACHMENT_ID.test(value);
}

function isPositiveInteger(value) {
	return Number.isSafeInteger(value) && value > 0;
}

function isImageRef(ref) {
	return isAttachmentId(ref?.attachmentId) && IMAGE_TYPES.has(ref.mediaType)
		&& isPositiveInteger(ref.bytes) && isPositiveInteger(ref.width) && isPositiveInteger(ref.height);
}

function isGifFileRef(ref) {
	return isAttachmentId(ref?.attachmentId) && isPositiveInteger(ref.bytes) && typeof ref.name === 'string'
		&& ref.name.toLowerCase().endsWith('.gif') && !/[\x00-\x1f\x7f\\/:]/.test(ref.name);
}

export function imagesForResult(name, content, meta) {
	const images = [];
	const contentIds = new Set();
	const originals = new Set();
	function add(attachment, originalGif) {
		if (!isImageRef(attachment)) { return; }
		const id = attachment.attachmentId.toLowerCase();
		const gif = isGifFileRef(originalGif) ? originalGif : undefined;
		const key = `${id}:${gif?.attachmentId.toLowerCase() ?? ''}`;
		if (originals.has(key)) { return; }
		originals.add(key);
		contentIds.add(id);
		images.push({ kind: 'image', mediaKey: key, attachment, originalGif: gif });
	}
	// Meta survives PTC result-spilling; plain image blocks remain the compatibility
	// path for old results. Never mine text, URLs or paths for media.
	const rows = name === 'vssaros_images_batch'
		? Array.isArray(meta?.results) ? meta.results.filter(row => row?.ok === true) : []
		: [meta];
	for (const row of rows) {
		for (const item of Array.isArray(row?.images) ? row.images : []) {
			add(item?.attachment, item?.originalGif);
		}
	}
	for (const part of Array.isArray(content) ? content : []) {
		if (part?.type === 'image' && isImageRef(part.attachment) && !contentIds.has(part.attachment.attachmentId.toLowerCase())) {
			add(part.attachment);
		}
	}
	return images;
}

function videosForResult(meta) {
	// Same contract as the video_generate result view. Receipts carry only
	// archived asset IDs; an upstream URL or local path is never a video source.
	const preview = meta?.videoPreview;
	if (meta?.stopped === true || preview?.version !== 1 || !Number.isSafeInteger(preview.total) || preview.total < 0
		|| !Array.isArray(preview.assetIds) || preview.assetIds.length > Math.min(4, preview.total)
		|| preview.assetIds.some(id => typeof id !== 'string' || !VIDEO_ID.test(id))) { return []; }
	const videos = [];
	const seen = new Set();
	for (const assetId of preview.assetIds) {
		if (seen.has(assetId.toLowerCase())) { continue; }
		seen.add(assetId.toLowerCase());
		videos.push({ kind: 'video', mediaKey: assetId, assetId, src: `/x/media/api/bytes/${assetId}?preview=video` });
	}
	return videos;
}

function archivedMedia(entries) {
	const callsBySeq = new Map();
	const callsById = new Map();
	const newestLast = [];
	// The Controller publishes the contiguous journal window in ascending order.
	// Match direct results to the cited occurrence, not a possibly reused ID.
	for (const entry of entries) {
		if (entry?.type !== 'event') { continue; }
		const { type, seq, data, sourceEventSeqs } = entry.event ?? {};
		if (!Number.isSafeInteger(seq) || !data) { continue; }
		if (type === 'tool/call') {
			callsBySeq.set(seq, data);
			callsById.set(data.callId, data);
			continue;
		}
		let callId, name, content;
		if (type === 'tool/ptc-dispatch' && data.isError === false && !data.error) {
			({ subCallId: callId, name, content } = data);
		} else if (type === 'tool/result' && !data.error && data.message?.role === 'tool' && !data.message.isError) {
			({ toolCallId: callId, content } = data.message);
			const call = sourceEventSeqs?.length
				? callsBySeq.get(sourceEventSeqs[0]) : callsById.get(callId);
			if (call?.callId !== callId || call?.turn !== data.turn || call?.step !== data.step) { continue; }
			name = call?.name;
		}
		if (typeof callId !== 'string' || !callId) { continue; }
		const media = IMAGE_TOOLS.has(name) ? imagesForResult(name, content, data.meta)
			: name === 'video_generate' ? videosForResult(data.meta) : [];
		if (media.length) {
			newestLast.push(media.map((item, index) => ({ ...item, callId, seq, number: index + 1 })));
		}
	}
	return newestLast.reverse().flat();
}

const galleryStyle = { display: 'grid', gap: 16, padding: '16px clamp(12px, 3vw, 28px) 28px', minWidth: 0 };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 13rem), 1fr))', gap: 12, margin: 0, padding: 0, listStyle: 'none' };
const tileStyle = { display: 'grid', placeItems: 'center', minWidth: 0, minHeight: '7rem', padding: 8, border: '1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent))', borderRadius: 10 };
const controlStyle = { minHeight: 30, padding: '4px 12px', color: 'inherit', fontFamily: 'inherit', fontSize: 'inherit', border: '1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent))', borderRadius: 999, background: 'transparent' };
const activeStyle = { ...controlStyle, background: 'color-mix(in srgb, currentColor 13%, transparent)', fontWeight: 600 };
const videoStyle = { display: 'block', width: '100%', maxHeight: '18rem', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2, #171717)' };

/** Use the host's React and per-session event source; no mounted transcript is needed. */
export function createGalleryView(React, { ImagePreview, VideoPreview, t: fallbackTranslate } = {}) {
	const { createElement: h, useMemo, useRef, useState, useSyncExternalStore } = React;
	function GalleryVideo({ src, number, t }) {
		const [failed, setFailed] = useState(false);
		return failed ? h('span', { role: 'status' }, t('galleryVideoUnavailable')) : h('video', {
			src, controls: true, playsInline: true, preload: 'none', style: videoStyle,
			'aria-label': t('galleryVideoLabel', { number }), onError: () => setFailed(true),
		});
	}
	const Video = VideoPreview ?? GalleryVideo;

	function GallerySession({ sessionId, useSession = useEmptySession, eventSource, loadImage, loadOlder, inputActions, t }) {
		const source = eventSource ?? EMPTY_SOURCE;
		const store = useMemo(() => ({ subscribe: listener => source.subscribe(listener), getSnapshot: () => source.getSnapshot() }), [source]);
		const history = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
		const openState = useSession(readOpenState);
		const hostHasMore = useSession(readHasMore);
		const hostLoading = useSession(readLoadingOlder);
		const historyStatus = useSession(readHistoryStatus);
		const [filter, setFilter] = useState('all');
		const [pageStatus, setPageStatus] = useState('idle');
		const pending = useRef(false);
		const media = useMemo(() => archivedMedia(history.entries), [history.entries]);
		const visible = filter === 'all' ? media : media.filter(item => item.kind === filter);
		const hasMore = history.hasMore ?? hostHasMore;
		const loading = hostLoading || pageStatus === 'loading';
		const opening = openState === 'cold' || openState === 'loading';
		const failed = openState === 'error' || historyStatus === 'error' || pageStatus === 'error';
		const canLoad = eventSource && hasMore && typeof loadOlder === 'function';
		const emptyKey = !eventSource ? 'galleryUnavailable' : hasMore ? 'galleryEmptyLoaded'
			: filter === 'image' ? 'galleryEmptyImages' : filter === 'video' ? 'galleryEmptyVideos' : 'galleryEmpty';

		async function more() {
			if (!canLoad || loading || pending.current) { return; }
			pending.current = true;
			setPageStatus('loading');
			try {
				await loadOlder();
				setPageStatus('idle');
			} catch {
				setPageStatus('error');
			} finally {
				pending.current = false;
			}
		}

		return h('section', { className: 'vssaros-images-gallery', 'aria-label': t('galleryTitle'), style: galleryStyle },
			h('div', { role: 'group', 'aria-label': t('galleryFilter'), style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
				FILTERS.map(([kind, key]) => h('button', {
					key: kind, type: 'button', 'aria-pressed': filter === kind, onClick: () => setFilter(kind),
					style: filter === kind ? activeStyle : controlStyle,
				}, t(key)))),
			failed ? h('p', { role: 'alert', style: { margin: 0 } }, t('galleryHistoryError')) : null,
			visible.length > 0 ? h('ul', { role: 'list', style: gridStyle }, visible.map(item => h('li', { key: `${item.seq}:${item.mediaKey}`, style: tileStyle },
				item.kind === 'video' ? h(Video, { ...item, sessionId, t }) : h(ImagePreview, {
					callId: item.callId, attachment: item.attachment, originalGif: item.originalGif, number: item.number, sessionId, loadImage, inputActions, t,
				}),
			))) : !failed ? h('p', { role: 'status', style: { margin: 0 } }, t(opening || loading ? 'galleryLoading' : emptyKey)) : null,
			canLoad && !opening ? h('button', { type: 'button', disabled: loading, onClick: more, style: { ...controlStyle, justifySelf: 'start' } },
				t(loading ? 'galleryLoading' : 'galleryLoadOlder')) : null,
		);
	}

	return function GalleryView(props) {
		return h(GallerySession, { ...props, key: props.sessionId, t: props.t ?? fallbackTranslate ?? (key => key) });
	};
}
