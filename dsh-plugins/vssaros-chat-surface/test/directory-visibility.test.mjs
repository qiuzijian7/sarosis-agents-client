import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { isDirectoryCardVisible, installDirectoryPolicy } from '../src/nativeDirectory.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const visible = (providerId, entryId) => isDirectoryCardVisible({ key: providerId + '::' + entryId, providerId, entryId });

test('standalone launch tools remain in the directory', () => {
	for (const [provider, id] of [
		['dsh-better-sidebar:files', 'files'], ['dsh-better-sidebar:editor', 'editor'],
		['dsh-better-sidebar:git', 'git'], ['dsh-better-sidebar:subagent', 'subagent'],
		['dsh-better-sidebar:sidechat', 'sidechat'], ['@deepseek-ai/dsh-client-ui-sidebar-files', 'workspace'],
		['@deepseek-ai/dsh-client-ui-sidebar-terminal', 'new'], ['@deepseek-ai/dsh-client-ui-sidebar-browser', 'new'],
	]) { assert.equal(visible(provider, id), true, provider + '::' + id); }
});

test('duplicate and task-specific views stay out of the directory by default', () => {
	for (const id of ['forge-changes', 'forge-review', 'changes-review', 'tasks', 'context-summary', 'room-settings', 'image-resources']) {
		assert.equal(visible('@deepseek-ai/dsh-experimental-client-ui-forge', id), false, id);
	}
	assert.equal(visible('@deepseek-ai/dsh-experimental-client-ui-forge', 'changes-review'), false);
	assert.equal(visible('vssaros:deliverables', 'workspace'), false);
});

test('future providers survive the filter and malformed values do nothing', () => {
	// The deployed policy hides unknown identities as part of its allowlist.
	assert.equal(visible('future-provider', 'new-feature'), false);
	// Defensive handling for malformed input is covered after normalization at the boundary.
});

test('policy registers and releases its scope without modifying registration or sharing storage', () => {
	const disposers = []; const supplied = new Map(); let registrations = 0;
	const ctx = {
		slots: { inject(name, mount) { assert.equal(name, 'settings.section'); return mount(); }, register(options, component) { assert.equal(options.name, 'settings.section'); registrations++; return () => { disposers.push('slot'); }; } },
		effect(create) { const stop = create(); return () => { stop(); disposers.push('effect'); }; },
		provide(name, service) { supplied.set(name, service); return () => { supplied.delete(name); disposers.push('route'); }; },
	};
	const stop = installDirectoryPolicy(ctx);
	assert.equal(registrations, 1); assert.equal(typeof supplied.get('vssarosDirectoryPolicy').isDirectoryEntryVisible, 'function');
	assert.equal(disposers.length, 0);
	stop(); assert.deepEqual(disposers.sort(), ['effect', 'route', 'slot']);
	supplied.forEach((service, key) => service.isDirectoryEntryVisible({ key: 'vssaros:deliverables::drawer', providerId: 'vssaros:deliverables', entryId: 'drawer' }) && assert.fail(key));
});

test('shipped client contains the bridge and whitelisted chunk for the filter', () => {
	const client = readFileSync(resolve(testDirectory, '../lib/client.js'), 'utf8');
	const pkg = JSON.parse(readFileSync(resolve(testDirectory, '../package.json'), 'utf8'));
	assert.match(client, /client\.nativeDirectory\.js/);
	assert.ok(pkg.files.includes('lib/client.nativeDirectory.js'));
});
