import { decodeGif, GIF_LIMITS } from './gif-media.js';

const ID = /^sha256:[0-9a-f]{64}$/;
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

export function gifSource(sessionId, ref) {
	if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || !ID.test(ref?.attachmentId ?? '')
		|| !Number.isSafeInteger(ref.bytes) || ref.bytes < 13 || ref.bytes > GIF_LIMITS.maxInputBytes) { return undefined; }
	return '/x/vssaros-images-gen/gif?' + new URLSearchParams({ sessionId, attachmentId: ref.attachmentId });
}

export async function readGifResponse(response, bytes, signal) {
	if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/gif'
		|| !Number.isSafeInteger(bytes) || bytes < 13 || bytes > GIF_LIMITS.maxInputBytes || !response.body) {
		await response.body?.cancel().catch(() => {});
		throw new Error('GIF unavailable');
	}
	const reader = response.body.getReader();
	const data = new Uint8Array(bytes);
	let offset = 0;
	try {
		for (;;) {
			signal?.throwIfAborted();
			const { done, value } = await reader.read();
			if (done) { break; }
			if (offset + value.byteLength > data.byteLength) { throw new Error('GIF size mismatch'); }
			data.set(value, offset);
			offset += value.byteLength;
		}
		if (offset !== data.byteLength) { throw new Error('GIF size mismatch'); }
		return { gif: decodeGif(data), data };
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
}

export function createGifViewer({ createElement: h, useEffect, useId, useRef, useState }) {
	return function GifViewer({ src, refInfo, inputActions, t }) {
		const [result, setResult] = useState(null);
		const [downloadUrl, setDownloadUrl] = useState(null);
		const [frame, setFrame] = useState(0);
		const [rate, setRate] = useState(1);
		const [playing, setPlaying] = useState(false);
		const [edits, setEdits] = useState({});
		const [notice, setNotice] = useState('');
		const [paintFailed, setPaintFailed] = useState(false);
		const loops = useRef(0);
		const canvas = useRef(null);
		const frameLabel = useId();
		useEffect(() => {
			const controller = new AbortController();
			const { signal } = controller;
			let objectUrl;
			void (async () => {
				try {
					const response = await fetch(src, { signal, credentials: 'same-origin', redirect: 'error' });
					const { gif, data } = await readGifResponse(response, refInfo.bytes, signal);
					if (!signal.aborted) {
						objectUrl = URL.createObjectURL(new Blob([data], { type: 'image/gif' }));
						setDownloadUrl(objectUrl);
						setResult({ gif });
					}
				} catch (error) {
					if (!signal.aborted) { setResult({ error: error?.code === 'GIF_LIMIT' ? 'gifLimit' : 'gifFailed' }); }
				}
			})();
			return () => {
				controller.abort();
				if (objectUrl) { URL.revokeObjectURL(objectUrl); }
			};
		}, [src, refInfo.bytes]);
		const gif = result?.gif;
		const count = gif?.frames.length ?? 0;
		useEffect(() => {
			if (!gif || !canvas.current) { return; }
			try {
				const context = canvas.current.getContext('2d');
				if (!context) { throw new Error('No canvas'); }
				const pixels = context.createImageData(gif.width, gif.height);
				pixels.data.set(gif.frames[frame].rgba);
				context.putImageData(pixels, 0, 0);
			} catch { setPaintFailed(true); }
		}, [gif, frame]);
		useEffect(() => {
			if (!playing || !gif || count < 2 || paintFailed) { return; }
			const timer = setTimeout(() => {
				if (frame + 1 < count) { setFrame(frame + 1); return; }
				if (gif.loopCount !== 0 && loops.current >= (gif.loopCount ?? 0)) { setPlaying(false); return; }
				loops.current++;
				setFrame(0);
			}, (gif.frames[frame].delayMs < 20 ? 100 : gif.frames[frame].delayMs) / rate);
			return () => clearTimeout(timer);
		}, [playing, gif, count, frame, rate, paintFailed]);
		const pickFrame = (next) => { setPlaying(false); setFrame(next); setNotice(''); };
		const canDraft = typeof inputActions?.insertText === 'function' && typeof inputActions?.captureInsertion === 'function';
		const edit = (edits[frame] ?? '').trim();
		const prepare = () => {
			if (!canDraft || !edit) { return; }
			const payload = { attachmentId: refInfo.attachmentId, frame: frame + 1, prompt: edit };
			try {
				const ok = inputActions.insertText('\n' + t('gifDraftPrompt', { payload: JSON.stringify(payload) }), inputActions.captureInsertion());
				setNotice(ok ? 'gifDraftReady' : 'gifDraftBusy');
			} catch { setNotice('gifDraftBusy'); }
		};
		return h('section', { 'aria-label': t('gifControls'), style: { display: 'grid', gap: 8, maxWidth: '100%' } },
			!result ? h('span', { role: 'status' }, t('gifLoading')) : null,
			result?.error || paintFailed ? h('span', { role: 'alert' }, t(result?.error ?? 'gifFailed')) : null,
			gif && !paintFailed ? h('div', { style: { display: 'grid', gap: 8 } },
				h('canvas', { role: 'img', 'aria-label': t('gifFrame', { frame: frame + 1, count }), ref: canvas, width: gif.width, height: gif.height, style: { maxWidth: '100%', maxHeight: 440, objectFit: 'contain' } }),
				h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
					h('button', { type: 'button', disabled: count < 2, onClick: () => {
						if (!playing && frame === count - 1) { loops.current = 0; setFrame(0); }
						setPlaying(!playing);
					} }, t(playing ? 'gifPause' : 'gifPlay')),
					h('button', { type: 'button', disabled: frame === 0, onClick: () => pickFrame(frame - 1) }, t('gifPrevious')),
					h('button', { type: 'button', disabled: frame + 1 >= count, onClick: () => pickFrame(frame + 1) }, t('gifNext')),
					h('select', { 'aria-label': t('gifSpeed'), value: rate, onChange: event => setRate(Number(event.target.value)) },
						RATES.map(value => h('option', { key: value, value }, value + '×')))),
				h('label', { htmlFor: frameLabel }, t('gifFrame', { frame: frame + 1, count })),
				h('input', { id: frameLabel, type: 'range', min: 1, max: count, step: 1, value: frame + 1, onChange: event => pickFrame(Number(event.target.value) - 1) }),
				canDraft ? h('div', { style: { display: 'grid', gap: 5 } },
					h('textarea', { 'aria-label': t('gifEditLabel'), placeholder: t('gifEditLabel'), maxLength: 8000, rows: 2, value: edits[frame] ?? '', onFocus: () => setPlaying(false), onChange: event => setEdits({ ...edits, [frame]: event.target.value }) }),
					h('button', { type: 'button', disabled: !edit, onClick: prepare }, t('gifPrepareEdit')),
					notice ? h('span', { role: 'status' }, t(notice)) : null) : h('small', null, t('gifEditUnavailable'))) : null,
			downloadUrl ? h('a', { href: downloadUrl, download: refInfo.name || 'animation.gif' }, t('gifDownload')) : null);
	};
}
