import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

const client = await fs.readFile(path.join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8');

test('精简后的工作台只保留顶栏与 canvas', () => {
	assert.match(client, /'data-vssaros-folio': 'designer'/);
	assert.match(client, /'data-vssaros-folio': 'topbar'/);
	assert.match(client, /'data-vssaros-folio': 'preview'/);
	assert.match(client, /'data-vssaros-folio': 'frame'/);
	assert.match(client, /'data-vssaros-folio': 'mode-edit'/);
	assert.match(client, /'data-vssaros-folio': 'mode-play'/);
	assert.match(client, /'data-vssaros-folio': 'recent'/);
	assert.match(client, /'data-vssaros-folio': 'launch-studio'/);
	assert.doesNotMatch(client, /data-vssaros-folio-tabs|TABS = \{|canvas-toolbar|project-picker|hintbar|canvasFullscreen|Exit Fullscreen|data-vssaros-folio-property/);
	assert.ok(!client.includes("h('textarea'") && !client.includes("h('footer'"));
});

test('最新修改下拉走 /api/recent 并切换不同 RML', () => {
	assert.ok(client.includes("api('/api/recent')"));
	assert.match(client, /'data-vssaros-folio': 'recent'/);
	assert.ok(client.includes('openDocument(path)'));
	assert.ok(client.includes('project.recent'));
});

test('开启 Folio Studio 按钮走 Host POST 路由', () => {
	assert.ok(client.includes("api('/api/launch-studio', { method: 'POST' })"));
	assert.ok(client.includes('开启 Folio Studio'));
});
