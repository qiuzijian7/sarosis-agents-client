// @vssaros/dsh-kb — 会话归档 HTML 交付件的可读正文提取（零外部依赖）。
//
// 背景：会话正式交付的结论文档多为自包含的 HTML 报告（F55 / F57 / Q7 / Q8）。
// 首版归档对 .html 只保留原件，笔记里只有「仅原件，未提取正文。」⇒ 知识库中看不到详细内容。
// 本模块把 HTML 的可见文本转成 Markdown 写进笔记；原件字节与归档身份都不变。
//
// 安全边界：纯字符串解析，不加载 DOM、不运行脚本、不请求远端资源；
// script / style / noscript / template / svg / iframe / head 等非正文整段跳过；
// 输出上限由调用方（MAX_NOTE_CHARS）截断。

const NAMED_ENTITIES = {
	amp: "&", lt: "<", gt: ">", quot: "\"", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
	hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»", bull: "•", middot: "·",
	lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™",
};
const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "video", "audio", "head", "title", "meta", "link", "base"]);
const VOID_TAGS = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const CONTAINER_TAGS = new Set(["div", "section", "article", "main", "aside", "header", "footer", "nav", "figure", "details", "dl", "form", "fieldset", "hgroup", "tbody", "thead", "tfoot", "table"]);
const LINE_TAGS = new Set(["p", "blockquote", "figcaption", "summary", "dt", "dd", "address", "li"]);

function decodeEntities(value) {
	const text = String(value ?? "");
	let out = "";
	let index = 0;
	while (index < text.length) {
		const amp = text.indexOf("&", index);
		if (amp < 0) { out += text.slice(index); break; }
		out += text.slice(index, amp);
		const semi = text.indexOf(";", amp + 1);
		if (semi < 0 || semi - amp > 12) { out += "&"; index = amp + 1; continue; }
		const name = text.slice(amp + 1, semi);
		const known = NAMED_ENTITIES[name.toLowerCase()];
		if (known !== undefined) { out += known; }
		else if (/^#[xX]?[0-9a-fA-F]+$/.test(name)) {
			const hex = name[1] === "x" || name[1] === "X";
			const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
			out += Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "&" + name + ";";
		} else { out += "&" + name + ";"; }
		index = semi + 1;
	}
	return out;
}

function plain(value) {
	return decodeEntities(value).replace(/\u00a0/g, " ").replace(/[ \t\r\n]+/g, " ");
}
function normalize(value) {
	return plain(value).trim();
}

function attrOf(attrs, name) {
	for (const part of String(attrs ?? "").split(/\s+/)) {
		const eq = part.indexOf("=");
		if (eq < 1 || part.slice(0, eq).toLowerCase() !== name) { continue; }
		return decodeEntities(part.slice(eq + 1).replace(/^["\x27]|["\x27]$/g, ""));
	}
	return "";
}

function appendText(node, text) {
	if (text) { node.children.push(text); }
}

/**：把 HTML 字符串解析成极小的节点树；容错优先，畸形标签忽略而不抛错。*/
function parseHtml(html) {
	const root = { name: "#root", attrs: "", children: [] };
	const stack = [root];
	let index = 0;
	while (index < html.length) {
		const lt = html.indexOf("<", index);
		if (lt < 0) { appendText(stack[stack.length - 1], html.slice(index)); break; }
		appendText(stack[stack.length - 1], html.slice(index, lt));
		if (html.startsWith("<!--", lt)) {
			const end = html.indexOf("-->", lt + 4);
			index = end < 0 ? html.length : end + 3;
			continue;
		}
		const gt = html.indexOf(">", lt + 1);
		if (gt < 0) { appendText(stack[stack.length - 1], html.slice(lt)); break; }
		const raw = html.slice(lt, gt + 1);
		index = gt + 1;
		if (raw.startsWith("<!") || raw.startsWith("<?")) { continue; }
		const inner = raw.slice(1, -1).trim();
		const closing = inner.startsWith("/");
		const body = closing ? inner.slice(1).trim() : inner;
		const match = /^([a-z][a-z0-9-]*)/i.exec(body);
		if (!match) { continue; }
		const name = match[1].toLowerCase();
		if (closing) {
			for (let k = stack.length - 1; k > 0; k--) {
				if (stack[k].name === name) { stack.length = k; break; }
			}
			continue;
		}
		const attrs = body.slice(match[1].length);
		const node = { name, attrs, children: [] };
		stack[stack.length - 1].children.push(node);
		// ★ 跳过的标签也要压栈：否则 <style> / <script> 的文本会落到父节点上被当正文渲染。
		// 渲染时 renderNode 对 SKIP_TAGS 直接返回 ⇒ 内容不会出现在笔记里。
		if (!VOID_TAGS.has(name) && !attrs.trim().endsWith("/")) { stack.push(node); }
	}
	return root;
}

function inlineOf(node) {
	if (typeof node === "string") { return plain(node); }
	if (node.name === "br") { return "\n"; }
	if (SKIP_TAGS.has(node.name)) { return ""; }
	if (node.name === "img") {
		const alt = normalize(attrOf(node.attrs, "alt"));
		return alt ? "[" + alt + "]" : "";
	}
	const inner = node.children.map(inlineOf).join("");
	if (node.name === "code" || node.name === "kbd" || node.name === "samp") { return "`" + inner.trim() + "`"; }
	if (node.name === "strong" || node.name === "b") { return "**" + inner.trim() + "**"; }
	if (node.name === "em" || node.name === "i") { return "*" + inner.trim() + "*"; }
	return inner;
}

function textOf(node) {
	if (typeof node === "string") { return decodeEntities(node); }
	return node.children.map(textOf).join("");
}

function renderList(node, out, ordered) {
	let ordinal = 0;
	for (const child of node.children) {
		if (typeof child === "string" || child.name !== "li") { continue; }
		ordinal++;
		let text = "";
		const nested = [];
		for (const part of child.children) {
			if (typeof part === "string") { text += plain(part); }
			else if (part.name === "ul" || part.name === "ol") { nested.push(part); }
			else { text += inlineOf(part); }
		}
		const line = normalize(text);
		if (line) { out.push((ordered ? ordinal + ". " : "- ") + line); }
		for (const sub of nested) { renderList(sub, out, sub.name === "ol"); }
	}
	out.push("");
}

function collectRows(node, rows) {
	if (node.name === "tr") {
		const cells = [];
		for (const child of node.children) {
			if (typeof child !== "string" && (child.name === "td" || child.name === "th")) { cells.push(inlineOf(child)); }
		}
		rows.push(cells);
		return;
	}
	for (const child of node.children) { if (typeof child !== "string") { collectRows(child, rows); } }
}

function renderTable(node, out) {
	const rows = [];
	collectRows(node, rows);
	if (!rows.length) { return; }
	const width = Math.max(...rows.map(row => row.length), 1);
	for (let r = 0; r < rows.length; r++) {
		const cells = [];
		for (let c = 0; c < width; c++) { cells.push(normalize(rows[r][c] ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")); }
		out.push("| " + cells.join(" | ") + " |");
		if (r === 0) { out.push("| " + Array(width).fill("---").join(" | ") + " |"); }
	}
	out.push("");
}

function renderNode(node, out) {
	if (SKIP_TAGS.has(node.name)) { return; }
	const name = node.name;
	if (/^h[1-6]$/.test(name)) {
		const line = normalize(inlineOf(node));
		if (line) { out.push("#".repeat(Number(name[1])) + " " + line); out.push(""); }
		return;
	}
	if (name === "ul" || name === "ol") { renderList(node, out, name === "ol"); return; }
	if (name === "table") { renderTable(node, out); return; }
	if (name === "pre") {
		const code = textOf(node).trim();
		if (code) { out.push("```"); out.push(...code.split("\n")); out.push("```"); out.push(""); }
		return;
	}
	if (name === "hr") { out.push("---"); out.push(""); return; }
	if (name === "br") { return; }
	if (LINE_TAGS.has(name)) {
		const line = normalize(inlineOf(node));
		if (line) { out.push(name === "blockquote" ? "> " + line : line); out.push(""); }
		return;
	}
	if (CONTAINER_TAGS.has(name) || BLOCK_WRAPPERS.has(name)) {
		for (const child of node.children) {
			if (typeof child === "string") { const line = normalize(child); if (line) { out.push(line); out.push(""); } }
			else { renderNode(child, out); }
		}
		return;
	}
	const line = normalize(inlineOf(node));
	if (line) { out.push(line); out.push(""); }
}

const BLOCK_WRAPPERS = new Set(["body", "html", "center", "span", "small", "label", "a", "font"]);

/** 从 HTML 字符串提取可读 Markdown；失败或无正文返回空串（调用方按「仅原件」兜底）。 */
export function htmlToMarkdown(html) {
	if (typeof html !== "string" || !html.trim()) { return ""; }
	const out = [];
	for (const child of parseHtml(html).children) {
		if (typeof child === "string") { const line = normalize(child); if (line) { out.push(line); out.push(""); } }
		else { renderNode(child, out); }
	}
	return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 与 extractDocText 同形状的入口：传字节或字符串，返回 { ok, text }，不落临时文件。 */
export async function extractHtmlText(bytes) {
	try {
		const html = Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes ?? "");
		return { ok: true, text: htmlToMarkdown(html) };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}