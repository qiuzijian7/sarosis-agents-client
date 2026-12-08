// Chat-card layout follows the local dsh-image-gen 0.9.2 reference (a961b7f).
const chatImageStyles = `
.vssaros-chat-images{display:grid;gap:16px;min-width:0}
.vssaros-chat-image{display:grid;gap:10px;max-width:520px;min-width:0;margin:0}
.vssaros-image-frame{position:relative;display:inline-block;width:fit-content;max-width:100%;justify-self:start;border-radius:12px;overflow:hidden;line-height:0;isolation:isolate}
.vssaros-image-trigger{display:block;max-width:100%;appearance:none;padding:0;border:0;background:transparent;cursor:zoom-in}
.vssaros-image-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4c78ff);outline-offset:-2px;border-radius:12px}
.vssaros-image-trigger img{display:block;max-width:100%;max-height:520px;width:auto;height:auto;object-fit:contain;border-radius:12px;background:#f2f3f5}
.vssaros-image-toolbar{position:absolute;top:8px;left:8px;display:flex;align-items:center;gap:5px;padding:3px 5px;border-radius:8px;background:rgba(0,0,0,.65);backdrop-filter:blur(8px);opacity:0;pointer-events:none;transition:opacity .18s ease;z-index:2;line-height:1}
.vssaros-image-frame:hover .vssaros-image-toolbar,.vssaros-image-frame:focus-within .vssaros-image-toolbar{opacity:1;pointer-events:auto}
.vssaros-image-action{appearance:none;border:0;background:transparent;color:#fff;padding:5px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;transition:background .15s}
.vssaros-image-action:visited{color:#fff}
.vssaros-image-action:hover,.vssaros-image-action:focus-visible{background:rgba(255,255,255,.25);color:#fff}
.vssaros-image-notice{position:absolute;top:48px;left:8px;max-width:calc(100% - 16px);z-index:2;padding:4px 8px;border-radius:6px;background:rgba(0,0,0,.85);color:#fff;font-size:11px;line-height:1.4;pointer-events:none}
.vssaros-image-lightbox{box-sizing:border-box;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:20px;border:0;color:#fff;background:transparent;overflow:auto;cursor:zoom-out}
.vssaros-image-lightbox[open]{display:grid;place-items:center}
.vssaros-image-lightbox::backdrop{background:rgba(0,0,0,.88);backdrop-filter:blur(8px)}
.vssaros-image-lightbox img{display:block;max-width:86vw;max-height:78vh;object-fit:contain;border-radius:8px;box-shadow:0 24px 60px rgba(0,0,0,.7);cursor:default;user-select:none}
.vssaros-image-lightbox .vssaros-image-action{position:absolute;right:20px;top:20px;padding:8px}
@media(hover:none){.vssaros-image-frame .vssaros-image-toolbar{opacity:1;pointer-events:auto}}
@media(prefers-reduced-motion:reduce){.vssaros-image-toolbar,.vssaros-image-action{transition:none}}
`;

const documentStyles = new WeakMap();

export function acquireChatImageStyles(document) {
	let entry = documentStyles.get(document);
	if (!entry) {
		const element = document.createElement('style');
		element.textContent = chatImageStyles;
		document.head.append(element);
		entry = { element, references: 0 };
		documentStyles.set(document, entry);
	}
	entry.references++;
	return () => {
		if (--entry.references === 0) {
			entry.element.remove();
			documentStyles.delete(document);
		}
	};
}

export const imageIcons = {
	copy: 'M9 9h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V9ZM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
	download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
	open: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6m4-3h6v6m0-6L10 14',
	play: 'm8 5 11 7-11 7Z',
	close: 'm6 6 12 12M18 6 6 18',
};

export function imageToPng(image) {
	const canvas = image.ownerDocument.createElement('canvas');
	canvas.width = image.naturalWidth;
	canvas.height = image.naturalHeight;
	const context = canvas.getContext('2d');
	if (!context || !canvas.width || !canvas.height) { throw new Error('Image not ready'); }
	context.drawImage(image, 0, 0);
	return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png'));
}
