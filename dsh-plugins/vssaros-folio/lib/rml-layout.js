// @vssaros/dsh-folio — RML 源文本映射与最小布局写回。
const RAW_CONTENT = new Set(['style', 'script', 'text']);
const OPAQUE = new Set(['text', 'select', 'tabset']);
const LAYOUT_PROPERTIES = new Set(['left', 'top', 'width', 'height']);
const NUMBER_AND_UNIT = /^-?\d*\.?\d+(?:dp|px|%|vw|vh)$/;
export function parseRml(text) {
	const roots = []; const stack = []; let body = null; let index = 0;
	while (index < text.length) {
		const open = text.indexOf('<', index); if (open === -1) { break; }
		if (text.startsWith('<!--', open)) { const end = text.indexOf('-->', open + 4); index = end === -1 ? text.length : end + 3; continue; }
		if (text[open + 1] === '!' || text[open + 1] === '?') { const end = text.indexOf('>', open); index = end === -1 ? text.length : end + 1; continue; }
		if (text[open + 1] === '/') {
			const end = text.indexOf('>', open); const tag = text.slice(open + 2, end === -1 ? text.length : end).trim().toLowerCase();
			for (let depth = stack.length - 1; depth >= 0; depth--) {
				if (stack[depth].tag !== tag) { continue; }
				for (let closing = stack.length - 1; closing > depth; closing--) { stack[closing].closeStart = open; stack[closing].end = open; }
				stack[depth].closeStart = open; stack[depth].end = end === -1 ? text.length : end + 1; stack.length = depth; break;
			}
			index = end === -1 ? text.length : end + 1; continue;
		}
		const match = /^[A-Za-z_][\w:.-]*/.exec(text.slice(open + 1, open + 80)); if (!match) { index = open + 1; continue; }
		const element = { tag: match[0].toLowerCase(), start: open, end: text.length, openEnd: text.length, closeStart: text.length, selfClosing: false, attributes: [], children: [], parent: stack[stack.length - 1] ?? null };
		if (element.parent) { element.parent.children.push(element); } else { roots.push(element); }
		if (element.tag === 'body' && !body) { body = element; }
		let at = open + 1 + match[0].length;
		for (;;) {
			while (at < text.length && /\s/.test(text[at])) { at++; } if (at >= text.length) { break; }
			if (text[at] === '>') { at++; break; }
			if (text[at] === '/' && text[at + 1] === '>') { element.selfClosing = true; at += 2; break; }
			const name = /^[A-Za-z_:][\w:.-]*/.exec(text.slice(at, at + 80)); if (!name) { at++; continue; }
			const attribute = { name: name[0], start: at, end: at + name[0].length, value: '', valueStart: -1, valueEnd: -1 };
			at += name[0].length; while (at < text.length && /\s/.test(text[at])) { at++; }
			if (text[at] === '=') {
				at++; while (at < text.length && /\s/.test(text[at])) { at++; }
				const quote = text[at];
				if (quote === '"' || quote === "'") {
					at++; const finish = text.indexOf(quote, at); attribute.valueStart = at; attribute.valueEnd = finish === -1 ? text.length : finish; attribute.value = text.slice(attribute.valueStart, attribute.valueEnd); at = finish === -1 ? text.length : finish + 1;
				}
			}
			attribute.end = at; element.attributes.push(attribute);
		}
		element.openEnd = at; if (!element.selfClosing && !RAW_CONTENT.has(element.tag)) { stack.push(element); } index = at;
	}
	return { roots, body };
}
export function attributeOf(element, name) { return element.attributes.find(attribute => attribute.name.toLowerCase() === name.toLowerCase()) ?? null; }
export function mapTree(tree, body) {
	const byId = new Map(); if (!tree || !body || tree.tag !== body.tag) { return byId; }
	const walk = (node, element) => {
		byId.set(node.id, element); if (OPAQUE.has(element.tag)) { return; }
		const live = Array.isArray(node.children) ? node.children : []; let next = 0;
		for (const child of element.children) {
			if (attributeOf(child, 'data-for')) { continue; }
			const candidate = live[next]; if (!candidate || candidate.tag !== child.tag) { return; } next++; walk(candidate, child);
		}
	};
	walk(tree, body); return byId;
}
function styleDeclarations(value) {
	const out = []; let offset = 0;
	for (const part of value.split(';')) {
		const colon = part.indexOf(':');
		if (colon >= 0 && part.slice(0, colon).trim()) {
			const body = part.slice(colon + 1); const leading = body.length - body.trimStart().length; const textValue = body.trim(); const start = offset + colon + 1 + leading;
			out.push({ name: part.slice(0, colon).trim().toLowerCase(), from: start, to: start + textValue.length });
		}
		offset += part.length + 1;
	}
	return out;
}
export function setLayoutProperty(text, element, name, value) {
	if (!LAYOUT_PROPERTIES.has(name) || !NUMBER_AND_UNIT.test(value)) { return null; }
	const style = attributeOf(element, 'style');
	if (style && style.valueStart >= 0 && style.valueEnd > style.valueStart) {
		const found = styleDeclarations(style.value).find(entry => entry.name === name);
		if (found) { return { from: style.valueStart + found.from, to: style.valueStart + found.to, text: value }; }
	}
	const insertion = element.openEnd - (element.selfClosing ? 2 : 1);
	if (!style) { return { from: insertion, to: insertion, text: ` style="${name}: ${value};"` }; }
	if (style.valueStart < 0 || style.valueEnd === style.valueStart) { return null; }
	const separator = style.value.trim() && !style.value.trimEnd().endsWith(';') ? '; ' : ' ';
	return { from: style.valueEnd, to: style.valueEnd, text: `${separator}${name}: ${value};` };
}
export function applyLayoutEdits(text, edits) {
	const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to); let previous = 0;
	for (const edit of sorted) {
		if (!Number.isInteger(edit.from) || !Number.isInteger(edit.to) || edit.from < 0 || edit.to > text.length || edit.from > edit.to || edit.from < previous || typeof edit.text !== 'string') { return null; }
		previous = edit.to;
	}
	let out = text; for (const edit of sorted.reverse()) { out = out.slice(0, edit.from) + edit.text + out.slice(edit.to); } return out;
}
export function layoutEdit(text, tree, id, properties) {
	const document = parseRml(text); const element = mapTree(tree, document.body).get(id);
	if (!element || !properties || typeof properties !== 'object') { return { text, changed: false, reason: 'unmapped' }; }
	let current = text;
	for (const [name, value] of Object.entries(properties)) {
		if (!LAYOUT_PROPERTIES.has(name) || typeof value !== 'string') { return { text, changed: false, reason: 'property' }; }
		const documentNow = parseRml(current); const target = documentNow.body ? mapTree(tree, documentNow.body).get(id) : null;
		if (!target) { return { text, changed: false, reason: 'remap' }; }
		const edit = setLayoutProperty(current, target, name, value); if (!edit) { return { text, changed: false, reason: 'target' }; }
		const next = applyLayoutEdits(current, [edit]); if (next === null) { return { text, changed: false, reason: 'edits' }; } current = next;
	}
	return { text: current, changed: current !== text };
}
