// Run with: node --experimental-transform-types --disable-warning=ExperimentalWarning --test dsh-plugins/test/better-sidebar-html-references.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import * as preview from "../dsh-better-sidebar/src/client/html-preview-inline.ts";
import { SidebarError } from "../dsh-better-sidebar/src/wire.ts";
import { HTML_IFRAME_SANDBOX } from "../dsh-better-sidebar/src/client/html-preview.ts";

const sidebar = new URL("../dsh-better-sidebar/", import.meta.url);
const token = "12abcdef-1234-4567-8912-123456789abc";
const scriptNonce = "98abcdef-1234-4567-8912-123456789abc";
const url = "dsh-app://app/sidebar/html/s/workspace/docs/conclusion.html";

async function bundledSection(file, first, last) {
	const bundle = await readFile(new URL(`lib/${file}`, sidebar), "utf8");
	const start = bundle.indexOf(first);
	const end = bundle.indexOf(last, start);
	assert.ok(start >= 0 && end > start, `${file}: missing ${first} / ${last}`);
	return bundle.slice(start, end);
}

async function render(html, references) {
	const dom = new JSDOM();
	const oldParser = globalThis.DOMParser;
	globalThis.DOMParser = dom.window.DOMParser;
	try {
		const rendered = await preview.inlineHtmlDocument(html, url, async () => undefined, references);
		return new dom.window.DOMParser().parseFromString(rendered, "text/html");
	} finally {
		globalThis.DOMParser = oldParser;
		dom.window.close();
	}
}

test("the sandboxed document registers only marked relative files and leaves fragment anchors alone", async () => {
	const targets = [];
	const doc = await render(`
		<base href="https://other.example/">
		<a id="local" data-dsh-reference href="../src/%E5%8E%9F%20%23.ts#L12"><span>source</span></a>
		<a id="unmarked" href="../plain.txt">plain</a>
		<a id="file" data-dsh-reference href="file:///tmp/elsewhere">file</a>
		<a id="fragment" data-dsh-reference href="#part" target="_self">jump</a>
		<a id="web" href="https://example.com/?a=b#part" target="_top" rel="opener">web</a>
		<script nonce="author">throw new Error("author script")</script>
	`, { token, scriptNonce, targets });
	assert.deepEqual(targets, ["../src/%E5%8E%9F%20%23.ts#L12"]);
	assert.equal(doc.getElementById("local").getAttribute("href"), "#");
	// A deliberately foreign <base> must not turn an unmarked relative href into a bridge target.
	assert.equal(doc.getElementById("unmarked").hasAttribute("href"), false);
	assert.equal(doc.getElementById("file").hasAttribute("href"), false);
	assert.equal(doc.getElementById("fragment").getAttribute("href"), "#part");
	assert.equal(doc.getElementById("fragment").target, "_self");
	const web = doc.getElementById("web");
	assert.equal(web.getAttribute("href"), "https://example.com/?a=b#part");
	assert.equal(web.target, "_blank");
	assert.equal(web.rel, "noopener noreferrer");
	assert.deepEqual([...doc.scripts].map(script => script.getAttribute("nonce")), [scriptNonce]);
	assert.match(doc.querySelector("meta[http-equiv=Content-Security-Policy]").content, /script-src /);
});

test("ordinary HTML does not acquire a bridge or change authored script/link behavior", async () => {
	const doc = await render(`<a href="https://example.com" id="web">web</a><script nonce="author">run()</script>`, { token, scriptNonce, targets: [] });
	assert.equal(doc.scripts[0].textContent, "run()");
	assert.equal(doc.scripts[0].getAttribute("nonce"), "author");
	assert.equal(doc.getElementById("web").hasAttribute("target"), false);
	assert.equal(doc.querySelector("meta[http-equiv=Content-Security-Policy]").content, "object-src 'none'");
});

test("the bridge rejects synthetic, inactive, wrong-frame, wrong-origin, over-broad, and stale messages", async () => {
	const { referenceIndexFromMessage } = await import(new URL("src/client/html-preview-references.ts", sidebar));
	const frame = {};
	const data = { type: "dsh-sidebar-html-reference", token, index: 0 };
	const message = { isTrusted: true, source: frame, origin: "null", data };
	const index = (event = message, activated = true) => referenceIndexFromMessage(event, frame, activated, token, 1);
	assert.equal(index(), 0);
	assert.equal(index(message, false), undefined);
	for (const invalid of [
		{ ...message, isTrusted: false }, { ...message, source: {} }, { ...message, origin: "https://example.com" },
		{ ...message, data: { ...data, token: "stale" } }, { ...message, data: { ...data, index: 1 } },
		{ ...message, data: { ...data, index: -1 } }, { ...message, data: { ...data, index: "0" } },
		{ ...message, data: { ...data, url: "https://example.com" } },
	]) {
		assert.equal(index(invalid), undefined);
	}
});

test("resolver uses the document directory, decodes once, and rejects paths outside the canonical workspace", async () => {
	const { resolveHtmlReference } = await import(new URL("src/html-reference-path.ts", sidebar));
	const bundled = await bundledSection("index.js", "function hasControl(", "async function sessionCwdOf(");
	const bundledResolver = new Function("realpath", "stat", "dirname", "extname", "isAbsolute", "relative", "resolve", "sep", "SidebarError",
		`${bundled}; return resolveHtmlReference;`)(realpath, (await import("node:fs/promises")).stat, dirname, extname, isAbsolute, relative, resolve, sep, SidebarError);
	const temp = await mkdtemp(join(tmpdir(), "dsh-html-references-"));
	try {
		const root = join(temp, "work");
		const docs = join(root, "docs");
		const outside = join(temp, "work-other");
		await mkdir(docs, { recursive: true });
		await mkdir(outside);
		const report = join(docs, "conclusion.html");
		const source = join(root, "原 #100%.ts");
		const hidden = join(outside, "hidden.txt");
		await Promise.all([writeFile(report, "conclusion"), writeFile(source, "source"), writeFile(hidden, "outside")]);
		await symlink(outside, join(root, "jump"), process.platform === "win32" ? "junction" : "dir");
		await symlink(docs, join(root, "docs-link"), process.platform === "win32" ? "junction" : "dir");
		const path = await realpath(source);
		assert.deepEqual(await resolveHtmlReference(root, report, "../%E5%8E%9F%20%23100%25.ts#L12"), { path, line: 12 });
		assert.deepEqual(await bundledResolver(root, report, "../%E5%8E%9F%20%23100%25.ts#L12"), { path, line: 12 });
		await assert.rejects(bundledResolver(root, report, "../jump/hidden.txt"), { code: "forbidden" });
		assert.deepEqual(await resolveHtmlReference(root, report, "../%E5%8E%9F%20%23100%25.ts"), { path });
		assert.deepEqual(await resolveHtmlReference(root, join(root, "docs-link", "conclusion.html"), "../%E5%8E%9F%20%23100%25.ts"), { path });
		for (const href of ["../../work-other/hidden.txt", "../jump/hidden.txt", "../docs", "../missing", "../%2fhidden", "../%5chidden", "../%00", "#part", "x#part", "x?query", "file:///file", "http://example.com/x", "//server/share/path", "C%3A/path", "x#L9007199254740992", "x%ZZ"]) {
			await assert.rejects(resolveHtmlReference(root, report, href), error => error instanceof Error && error.code !== undefined, href);
		}
		await assert.rejects(resolveHtmlReference(root, report, "../jump/hidden.txt"), { code: "forbidden" });
		await assert.rejects(resolveHtmlReference(root, join(root, "jump", "conclusion.html"), "hidden.txt"), { code: "not-found" });
		await writeFile(join(outside, "conclusion.html"), "outside");
		await assert.rejects(resolveHtmlReference(root, join(root, "jump", "conclusion.html"), "hidden.txt"), { code: "forbidden" });
		if (process.platform === "win32") {
			await writeFile(join(root, "console.ts"), "valid prefix");
			assert.equal((await resolveHtmlReference(root, report, "../console.ts")).path, await realpath(join(root, "console.ts")));
			for (const href of ["../con.ts", "../NUL", "../COM1.txt", "../file.%20", "../file%3F.ts"]) {
				await assert.rejects(resolveHtmlReference(root, report, href), { code: "bad-request" });
			}
		}
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

// Opt-in to a real browser without deploying the plugin or touching a live profile.
test("a trusted opaque-frame click reaches the bundled bridge, but a synthetic click does not", { skip: !process.env.DSH_REFERENCE_BROWSER }, async () => {
	const { chromium } = await import("playwright");
	const browser = await chromium.launch({ executablePath: process.env.DSH_REFERENCE_BROWSER });
	try {
		const page = await browser.newPage();
		await page.route("http://127.0.0.1:18423/preview-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
		await page.goto("http://127.0.0.1:18423/preview-test");
		const diagnostics = [];
		page.on("console", message => diagnostics.push(message.text()));
		page.on("pageerror", error => diagnostics.push(error.message));
		const prelude = await bundledSection("client-editor.js", "function sameOrigin(a, b)", "// src/client/HtmlPreviewFrame.tsx");
		const generated = await page.evaluate(async ({ prelude, url, sandbox, token, scriptNonce }) => {
			const { inlineHtmlDocument, referenceIndexFromMessage } = new Function(`${prelude}; return { inlineHtmlDocument, referenceIndexFromMessage };`)();
			const targets = [];
			const html = await inlineHtmlDocument(`<button onclick="parent.postMessage('author', '*')">author</button>
				<a id="ref" data-dsh-reference href="../src/file.ts#L12"><span>source</span></a>
				<a href="#part">jump</a><div style="height:600px"></div><div id="part">part</div>`, url, async () => undefined, { token, scriptNonce, targets });
			const iframe = document.createElement("iframe");
			iframe.setAttribute("sandbox", sandbox);
			iframe.src = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
			window.addEventListener("message", event => {
				document.body.dataset.lastMessage = JSON.stringify({ data: event.data, active: navigator.userActivation.isActive, origin: event.origin, source: event.source === iframe.contentWindow, trusted: event.isTrusted });
				if (event.data === "author") document.body.dataset.author = "ran";
				const index = referenceIndexFromMessage(event, iframe.contentWindow, navigator.userActivation.isActive, token, targets.length);
				if (index !== undefined) document.body.dataset.clicked = targets[index];
			});
			document.body.append(iframe);
			return targets;
		}, { prelude, url, sandbox: HTML_IFRAME_SANDBOX, token, scriptNonce });
		assert.deepEqual(generated, ["../src/file.ts#L12"]);
		const frame = page.frameLocator("iframe");
		await frame.getByText("source", { exact: true }).dispatchEvent("click");
		await frame.getByRole("button", { name: "author" }).click();
		assert.equal(await page.locator("body").getAttribute("data-author"), null);
		assert.equal(await page.locator("body").getAttribute("data-clicked"), null);
		await frame.getByText("source", { exact: true }).click();
		try {
			await page.waitForFunction(() => document.body.dataset.clicked === "../src/file.ts#L12", null, { timeout: 3000 });
		} catch {
			assert.fail(JSON.stringify({ diagnostics, lastMessage: await page.locator("body").getAttribute("data-last-message"),
				csp: await frame.locator("meta[http-equiv=Content-Security-Policy]").getAttribute("content"),
				scriptNonce: await frame.locator("script").evaluate(script => script.nonce) }));
		}
		await frame.getByRole("link", { name: "jump" }).click();
		assert.equal(await frame.getByRole("link", { name: "jump" }).getAttribute("href"), "#part");
		assert.ok(await frame.locator("#part").evaluate(element => element.getBoundingClientRect().top < innerHeight));
	} finally {
		await browser.close();
	}
});
