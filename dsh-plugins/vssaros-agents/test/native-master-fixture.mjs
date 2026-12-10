// Isolated native alpha.4 services; never opens the installed profile or uses a real model.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const nativeInstallation = process.env.DSH_INSTALL_DIR || (process.env.DSH_RUNTIME_NM
	? join(process.env.DSH_RUNTIME_NM, '@deepseek-ai', 'dsh') : undefined);

export async function nativeMasterFixture(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'vssaros-master-bot-native-')));
	let ctx;
	t.after(async () => {
		try { await ctx?.fiber.dispose(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const req = createRequire(join(nativeInstallation, 'package.json'));
	const load = name => import(pathToFileURL(req.resolve(`@deepseek-ai/${name}`)).href);
	const { Context } = await load('cordis');
	ctx = new Context();
	const cwd = join(root, 'project');
	await mkdir(cwd);
	const packages = [
		['dsh-session-store', 'sessions'], ['dsh-session-data-persisted', 'sessionData'],
		['dsh-session-projection', 'sessionProjections'], ['dsh-system-prompt', 'systemPrompt'],
		['dsh-llm', 'llm'], ['dsh-tools', 'tools'], ['dsh-agent', 'agents'], ['dsh-agent-loop', 'agentLoop'],
		['dsh-tool-registry-native'],
		['dsh-fs-local', 'fs', { cwd }], ['dsh-working-directory', 'workingDirectory', { defaultDirectory: cwd }],
		['dsh-session-persistence-jsonl', 'sessionPersistence', { root: join(root, 'session-store'), compression: 'none' }],
		['dsh-session-query-sqlite', 'sessionQuery', { path: ':memory:', openAt: 'never' }],
	];
	for (const [name, service, config] of packages) {
		const module = await load(name);
		await ctx.plugin(module.default ?? module, config);
		if (service) { assert.ok(ctx.get(service), `Missing real service ${service}`); }
	}
	return { ctx, cwd, root, load };
}

export async function nativeMasterPermissions({ ctx, cwd, load }) {
	const policy = await load('dsh-sandbox-policy');
	const approval = await load('dsh-user-approval');
	const presets = await load('dsh-permission-presets');
	ctx.provide('shell', { get sandboxMode() { return ctx.get('sandboxPolicy').defaultMode; } });
	await ctx.plugin(policy.default, { mode: 'danger-full-access', workspaceRoot: cwd });
	await ctx.plugin(approval.default, { policy: 'never' });
	await ctx.plugin(presets.default, {
		presets: {
			'read-only': { sandbox: 'read-only', approval: 'ask' },
			'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
			'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
		},
		defaultPreset: 'danger-full-access',
	});
	assert.ok(ctx.get('sandboxPolicy'));
	assert.ok(ctx.get('permissionPresets'));
}
