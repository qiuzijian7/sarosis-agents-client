import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installBundle } from '../lib/installers.js';
import { listRollbackPoints, restoreRollbackPoint } from '../lib/upgradeBackup.js';
import { readInstalled, upsertInstalled } from '../lib/installedLedger.js';

test('真实安装与升级生成的分类型备份可列举、恢复，台账同步旧版本', async () => {
	const root = await mkdtemp(join(tmpdir(), 'marketplace-backup-'));
	const files = version => [{ path: 'SKILL.md', data: Buffer.from(`---\nname: same-id\nversion: ${version}\n---\n${version}`) }];
	try {
		await installBundle({ dataRoot: root, kind: 'skill', storeId: 'same-id', version: '1.0.0', files: files('1.0.0') });
		await installBundle({ dataRoot: root, kind: 'skill', storeId: 'same-id', version: '1.1.0', files: files('1.1.0'), upgrade: true });
		await upsertInstalled(root, { kind: 'skill', storeId: 'same-id', version: '1.1.0' });
		await installBundle({ dataRoot: root, kind: 'agent', storeId: 'same-id', version: '1.0.0', files: [{ path: '.agent.md', data: Buffer.from('old agent') }] });
		await installBundle({ dataRoot: root, kind: 'agent', storeId: 'same-id', version: '1.1.0', files: [{ path: '.agent.md', data: Buffer.from('new agent') }], upgrade: true });
		const points = await listRollbackPoints({ dataRoot: root });
		assert.deepEqual(points.map(point => point.kind).sort(), ['agent', 'skill']);
		const skill = points.find(point => point.kind === 'skill');
		const restored = await restoreRollbackPoint({ dataRoot: root, kind: 'skill', storeId: 'same-id', ts: skill.ts });
		assert.deepEqual({ ok: restored.ok, version: (await readInstalled(root))[0].version,
			body: await readFile(join(root, 'skills/same-id/SKILL.md'), 'utf8'), agent: await readFile(join(root, 'agents/same-id/.agent.md'), 'utf8') },
			{ ok: true, version: '1.0.0', body: files('1.0.0')[0].data.toString(), agent: 'new agent' });
		assert.equal((await listRollbackPoints({ dataRoot: root, kind: 'skill' })).length, 1);
	} finally { await rm(root, { recursive: true, force: true }); }
});
