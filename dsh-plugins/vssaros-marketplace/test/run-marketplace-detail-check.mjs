/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import { toPackageDetail, toPackageSummary } from '../lib/shape.js';
import { createMarketClient, MARKET_JWT_REF } from '../lib/marketClient.js';
import { resolveOp, WRITE_OPS } from '../lib/dispatch.js';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('', { url: 'http://127.0.0.1:9000/x/marketplace/' });
const sandbox = vm.createContext({ window: { location: dom.window.location, React: {} }, DOMParser: dom.window.DOMParser, URL, Set });
vm.runInContext(await readFile(new URL('../lib/client.detail.js', import.meta.url), 'utf8'), sandbox);
const detail = sandbox.window.MarketplaceDetail;

test('detail preserves reference marketplace rich fields without bloating list summaries', () => {
	const raw = { slug: 'qa', detail_md: { zh: '# 使用说明' }, detail_source: 'https://example.test/docs', detail_fetched_at: 123, source: 'upstream', versions: [{ version: '1', created_at: 456, distribution: { type: 'npm', name: 'qa' }, manifest: {} }] };
	const value = toPackageDetail(raw);
	assert.deepEqual({ body: value.detail_md, source: value.detail_source, fetched: value.detail_fetched_at, version: value.versions[0].created_at, distribution: value.versions[0].distribution }, { body: '# 使用说明', source: raw.detail_source, fetched: 123, version: 456, distribution: raw.versions[0].distribution });
	assert.equal('detail_md' in toPackageSummary(raw), false);
	const versionDistribution = { type: 'npm', name: 'version-package' };
	const effective = { type: 'npm', name: 'latest-package' };
	const rich = toPackageDetail({ ...raw, distribution: effective, distribution_meta: { type: 'npm', name: 'old-package' }, versions: [{ version: 'old' }, { version: 'latest', is_latest: true, distribution: { type: 'npm', name: 'old-version' }, manifest: { distribution: versionDistribution } }] });
	assert.deepEqual({ package: rich.distribution, version: rich.versions[1].distribution, selected: detail.latestOf(rich).version }, { package: effective, version: versionDistribution, selected: 'latest' });
});

test('HTML sanitization retains structured content and resolves source-relative links safely', () => {
	const output = detail.detailHtml('<h2>使用</h2><script>alert(1)</script><iframe src="/x"></iframe><img src="./image.png" onerror="evil()"><a href="java\tscript:alert(1)">bad</a><a href="/docs">guide</a><table><tr><td>works</td></tr></table>', 'https://example.test/pkg/qa');
	const parsed = new JSDOM(output).window.document;
	assert.deepEqual({ heading: parsed.querySelector('h2').textContent, forbidden: parsed.querySelectorAll('script,iframe,[onerror],a[href^="javascript"]').length, image: parsed.querySelector('img').src, guide: parsed.querySelectorAll('a')[1].href, table: parsed.querySelector('td').textContent }, { heading: '使用', forbidden: 0, image: 'https://example.test/pkg/image.png', guide: 'https://example.test/docs', table: 'works' });
});

test('Markdown displays headings, code, lists and source links while escaping literal code HTML', () => {
	const output = detail.detailHtml('# Usage\n- **step**\n```js\n<img onerror="bad()">\n```\n[guide](./guide)\n![bad](javascript:alert)', 'https://example.test/docs/qa');
	const parsed = new JSDOM(output).window.document;
	assert.deepEqual({ heading: parsed.querySelector('h1').textContent, item: parsed.querySelector('li strong').textContent, code: parsed.querySelector('pre code').textContent.trim(), link: parsed.querySelector('a').href, badImage: parsed.querySelector('img').hasAttribute('src') }, { heading: 'Usage', item: 'step', code: '<img onerror="bad()">', link: 'https://example.test/docs/guide', badImage: false });
});

test('authenticated file API preserves plain text, encodes paths and rejects traversal before fetch', async () => {
	const calls = [];
	const client = createMarketClient({ credentials: { resolve: async ref => ({ value: ref === MARKET_JWT_REF ? 'qa' : '' }) }, config: { marketEndpoint: 'https://example.test' }, fetchImpl: async (url, options) => { calls.push({ url, token: options.headers.authorization }); return new Response(url.includes('/content?') ? '{"literal": true}\n# README' : JSON.stringify({ files: ['SKILL.md'] })); } });
	assert.deepEqual(await client.packageFiles('qa/name', '1.0'), { files: ['SKILL.md'] });
	assert.equal(await client.packageFiles('qa/name', '1.0', 'scripts/a b.js'), '{"literal": true}\n# README');
	assert.ok(calls[1].url.includes('/qa%2Fname/versions/1.0/files/content?path=scripts%2Fa%20b.js'));
	assert.equal(calls[1].token, 'Bearer qa');
	for (const file of ['../secret', '/absolute', 'C:\\secret', 'nested\\..\\secret']) { await assert.rejects(() => client.packageFiles('qa', '1', file), /路径无效/); }
	assert.equal(calls.length, 2);
	assert.deepEqual({ route: resolveOp('packageFiles'), write: WRITE_OPS.has('packageFiles') }, { route: 'local-read', write: false });
});

test('Markdown renders ordered steps and tables from the reference detail body', () => {
	const parsed = new JSDOM(detail.detailHtml('1. Install\n2. Verify\n\n|Capability|Notes|\n|---|---|\n|List|**visible**|')).window.document;
	assert.deepEqual({ steps: [...parsed.querySelectorAll('ol li')].map(node => node.textContent), headings: [...parsed.querySelectorAll('th')].map(node => node.textContent), value: parsed.querySelector('td strong').textContent }, { steps: ['Install', 'Verify'], headings: ['Capability', 'Notes'], value: 'visible' });
});
