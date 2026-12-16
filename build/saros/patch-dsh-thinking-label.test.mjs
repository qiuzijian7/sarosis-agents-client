/*---------------------------------------------------------------------------------------------
	*  Copyright (c) Saros. All rights reserved.
	*  Licensed under the MIT License. See License.txt in the project root for license information.
	*--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { patchDshThinkingLabel } from './patch-dsh-thinking-label.mjs';

const PACKAGE = '@deepseek-ai/dsh-client-ui-chat';
const version = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const installed = new URL(`../../dsh-runtime/${version}/node_modules/${PACKAGE}/`, import.meta.url);
// The checked-in runtime may already carry this patch (or a staged runtime may be
// supplied), so the fixture always starts from the reviewed upstream wording.
const upstreamBundle = readFileSync(new URL('lib/client.js', installed), 'utf8').replaceAll('萨罗斯索中', '深度求索中');
const upstreamLocale = readFileSync(new URL('src/client/locale.ts', installed), 'utf8').replaceAll('萨罗斯索中', '深度求索中');
const bundle = upstreamBundle;
const locale = upstreamLocale;
const manifest = readFileSync(new URL('package.json', installed), 'utf8');

function fixture(t, source = bundle, localeSource = locale, packageManifest = manifest) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-thinking-label-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, 'node_modules', PACKAGE);
	mkdirSync(join(dir, 'lib'), { recursive: true });
	mkdirSync(join(dir, 'src/client'), { recursive: true });
	writeFileSync(join(dir, 'package.json'), packageManifest);
	writeFileSync(join(dir, 'lib/client.js'), source);
	writeFileSync(join(dir, 'src/client/locale.ts'), localeSource);
	return {
		root,
		bundle: () => readFileSync(join(dir, 'lib/client.js'), 'utf8'),
		locale: () => readFileSync(join(dir, 'src/client/locale.ts'), 'utf8'),
	};
}

test('replaces both zh-CN running labels in the locale source and the built bundle', t => {
	const f = fixture(t);
	assert.equal(patchDshThinkingLabel(f.root), 2);
	for (const text of [f.bundle(), f.locale()]) {
		assert.equal(text.includes('深度求索中'), false);
		assert.equal(text.split('萨罗斯索中').length - 1, 2);
		assert.match(text, /chat\.deepDiving.*萨罗斯索中/);
		assert.match(text, /chat\.deepDivingFor.*萨罗斯索中，用时 \{duration\}|萨罗斯索中，用时 \{duration\}.*chat\.deepDivingFor/);
	}
	assert.ok(f.bundle().includes('"chat.deepDiving":`萨罗斯索中`,"chat.deepDivingFor":`萨罗斯索中，用时 {duration} ···`'));
	assert.ok(f.locale().includes("'chat.deepDiving': '萨罗斯索中'"));
	assert.ok(f.locale().includes("'chat.deepDivingFor': '萨罗斯索中，用时 {duration} ···'"));
});

test('is idempotent and rejects drifted anchors or an unreviewed package version', t => {
	const f = fixture(t);
	assert.equal(patchDshThinkingLabel(f.root), 2);
	const patchedBundle = f.bundle();
	const patchedLocale = f.locale();
	assert.equal(patchDshThinkingLabel(f.root), 0);
	assert.equal(f.bundle(), patchedBundle);
	assert.equal(f.locale(), patchedLocale);
	const staged = process.env.VSSAROS_STAGED_DSH_RUNTIME;
	if (staged) {
		const stagedDir = new URL(`file:///${join(staged, 'node_modules', PACKAGE).replaceAll('\\', '/')}/`);
		assert.equal(readFileSync(new URL('lib/client.js', stagedDir), 'utf8'), patchedBundle, 'staged DSH runtime lacks the thinking label patch; rebuild full staging');
		assert.equal(readFileSync(new URL('src/client/locale.ts', stagedDir), 'utf8'), patchedLocale, 'staged DSH runtime locale lacks the thinking label patch; rebuild full staging');
	}
	const drifted = fixture(t, 'unexpected bundle');
	assert.throws(() => patchDshThinkingLabel(drifted.root), /anchor changed/);
	assert.equal(drifted.bundle(), 'unexpected bundle');
	const otherVersion = fixture(t, bundle, locale, JSON.stringify({ ...JSON.parse(manifest), version: '9.9.9' }));
	assert.throws(() => patchDshThinkingLabel(otherVersion.root), /requires @deepseek-ai/);
});
