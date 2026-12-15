// @vssaros/dsh-folio — 路径与文档纯逻辑。
import path from 'node:path';
import fs from 'node:fs/promises';
export const ENGINE_DIRECTORY = 'Plugins/Folio/Tools/studio/engine/dist';
export const ENGINE_SCRIPT = ENGINE_DIRECTORY + '/folio_engine.js';
export const ENGINE_WASM = ENGINE_DIRECTORY + '/folio_engine.wasm';
const ASSET_PREFIXES = Object.freeze(['UI/', 'Plugins/Folio/rcss/', 'Plugins/Folio/fonts/', 'Plugins/Folio/examples/', ENGINE_DIRECTORY + '/']);
const ASSET_EXTENSIONS = new Set(['.rml', '.rcss', '.json', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ttf', '.otf', '.terms', '.fsm', '.wasm', '.js']);
export const ASSET_LIMITS = Object.freeze({ maxFiles: 400, maxTotalBytes: 24 * 1024 * 1024, maxDocumentBytes: 512 * 1024 });
export function safeRelative(input) {
	if (typeof input !== 'string' || !input || input.length > 300) { return null; }
	if (input.includes('\\') || input.includes('\0') || input.startsWith('/') || /^[A-Za-z]:/.test(input)) { return null; }
	const segments = input.split('/');
	if (segments.some(part => !part || part === '.' || part === '..')) { return null; }
	return segments.join('/');
}
export function normalizeRoot(input) {
	if (typeof input !== 'string' || !input.trim()) { return null; }
	const trimmed = input.trim().replace(/[\\/]+$/, '');
	if (!path.isAbsolute(trimmed)) { return null; }
	return path.resolve(trimmed);
}
export async function findEngineRoot(uiRoot) {
	let current = uiRoot;
	for (let depth = 0; depth < 8; depth++) {
		try { const stat = await fs.stat(path.join(current, ...ENGINE_DIRECTORY.split('/'))); if (stat.isDirectory()) { return current; } } catch { /* keep walking */ }
		const parent = path.dirname(current);
		if (parent === current) { break; }
		current = parent;
	}
	return null;
}
export function isAllowedPrefix(relative) { return ASSET_PREFIXES.some(prefix => relative.startsWith(prefix)); }
export function isDocumentPath(relative) { return relative.startsWith('UI/') && /\.rml$/i.test(relative); }
export function isAssetPath(relative, size) {
	if (!isAllowedPrefix(relative) || size > 6 * 1024 * 1024) { return false; }
	return ASSET_EXTENSIONS.has(path.posix.extname(relative).toLowerCase());
}
export function wasmPathOf(relative) {
	if (relative.startsWith('UI/')) { return '/project/' + relative; }
	if (relative.startsWith('Plugins/Folio/rcss/')) { return '/folio/rcss/' + relative.slice('Plugins/Folio/rcss/'.length); }
	if (relative.startsWith('Plugins/Folio/fonts/')) { return '/folio/fonts/' + relative.slice('Plugins/Folio/fonts/'.length); }
	if (relative.startsWith('Plugins/Folio/examples/')) { return '/folio/examples/' + relative.slice('Plugins/Folio/examples/'.length); }
	return null;
}
export function wasmDocumentOf(relative, root) {
	const wasm = wasmPathOf(relative);
	return wasm && root && wasm.startsWith(root + '/') ? wasm : null;
}
export function documentRootOf(relative) { return relative.startsWith('UI/') ? '/project' : '/folio'; }
export function documentName(input) {
	if (typeof input !== 'string') { return null; }
	const name = input.trim();
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/.test(name) ? name : null;
}
export function newDocumentPath(name) {
	const safe = documentName(name);
	return safe ? 'UI/screens/' + safe + '.rml' : null;
}
export function blankDocument(name, width = 1280, height = 720) {
	const safe = documentName(name) ?? 'untitled';
	const w = Number.isInteger(width) && width >= 320 && width <= 3840 ? width : 1280;
	const h = Number.isInteger(height) && height >= 240 && height <= 2160 ? height : 720;
	return `<rml>
<head>
	<title>${safe}</title>
	<meta name="folio-size" content="${w}x${h}"/>
	<link type="text/template" href="/folio/lib/lib.rml"/>
	<link type="text/rcss" href="/folio/themes/default.rcss"/>
	<style>
		body { width: 100%; height: 100%; nav: auto; }
		.folio-panel { display: flex; flex-direction: column; gap: 16dp; padding: 48dp; }
		.folio-title { font-size: 2rem; }
	</style>
</head>
<body class="screen c-sunken">
	<div id="folio-panel" class="folio-panel">
		<div id="folio-title" class="folio-title" data-loc folio-label="Title">${safe}</div>
		<div id="folio-action" class="btn" tab-index="auto" nav="auto" data-loc folio-label="Action">Start</div>
	</div>
</body>
</rml>
`;
}
export function documentSize(text) {
	const match = /<meta\s+name=["']folio-size["']\s+content=["'](\d{3,4})x(\d{3,4})["']/i.exec(text);
	if (!match) { return { width: 1280, height: 720 }; }
	const width = Number(match[1]); const height = Number(match[2]);
	return width >= 320 && width <= 3840 && height >= 240 && height <= 2160 ? { width, height } : { width: 1280, height: 720 };
}
