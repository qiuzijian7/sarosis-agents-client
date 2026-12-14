import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { createRunsApprovalGate } from '../../dsh-plugins/vssaros-bridge/lib/runs.js';
import { apply as applyImages, createToolDefinitions } from '../../dsh-plugins/vssaros-images-gen/lib/index.js';

const version = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const installed = new URL(`../../dsh-runtime/${version}/node_modules/@deepseek-ai/`, import.meta.url);
const require = createRequire(new URL('dsh/package.json', installed));
const load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)).href);
const packages = [
	['dsh-user-approval', ['lib/index.js', 'lib/types/index.d.ts', 'lib/types/types.d.ts']],
	['dsh-api-remotes', ['lib/index.js']],
	['dsh-permission-presets', ['lib/index.js']],
	['dsh-base', ['cordis.patch.yml']],
	['dsh-client-ui-permission-presets', ['lib/client.js']],
];

async function fixtures(t) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-approval-test-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const base = join(root, 'node_modules', '@deepseek-ai');
	for (const [name, files] of packages) {
		for (const file of ['package.json', ...files]) {
			const target = join(base, name, file);
			mkdirSync(join(target, '..'), { recursive: true });
			copyFileSync(new URL(`${name}/${file}`, installed), target);
		}
	}
	if (!process.env.VSSAROS_APPROVAL_BASELINE) {
		const { patchDshFullAccessApproval } = await import('./patch-dsh-full-access-approval.mjs');
		patchDshFullAccessApproval(root);
		patchDshFullAccessApproval(root);
	}
	return async (name, links) => {
		const file = join(base, name, 'lib', 'index.js');
		const source = readFileSync(file, 'utf8').replace(/from "(@deepseek-ai\/[^"\n]+|zod)"/g, (_, spec) =>
			`from "${links[spec] ?? pathToFileURL(require.resolve(spec)).href}"`);
		const resolved = join(base, name, 'lib', 'fixture.mjs');
		writeFileSync(resolved, source);
		return pathToFileURL(resolved).href;
	};
}

async function boot(t, { mode = 'danger-full-access', policy = 'ask', managed = true } = {}) {
	const fixture = await fixtures(t);
	const approvalUrl = await fixture('dsh-user-approval', {});
	const permissionUrl = await fixture('dsh-permission-presets', { '@deepseek-ai/dsh-user-approval': approvalUrl });
	const remoteUrl = await fixture('dsh-api-remotes', {});
	const [{ Context }, { Session }, { checkSessionLog }, { ArraySessionData }, { SessionProjectionRegistry }, { SessionDataService },
		{ ApprovalService }, { PermissionPresetService }, { apply }, { scopeTarget }] = await Promise.all([
		load('cordis'), load('dsh-session-store'), load('dsh-session'), load('dsh-session-data'), load('dsh-session-projection'), load('dsh-session-data'),
		import(approvalUrl), import(permissionUrl), import(remoteUrl), load('dsh-scope'),
	]);
	const ctx = new Context();
	async function mount(plugin, config) { await ctx.plugin(plugin, config).await(); }
	// dsh 0.3.0: SessionProjectionRegistry now injects `sessionData`, so the data service must
	// be mounted before it. Without it the registry stays pending and every dependent service
	// (approval, permissionPresets) is invisible to the test harness.
	await mount(SessionDataService);
	await mount(SessionProjectionRegistry);
	const agents = { list: () => [] };
	ctx.provide('agents', agents);
	ctx.provide('sessions', new Map());
	ctx.provide('shell', { sandboxMode: mode });
	const definitions = new Map();
	const toolService = { register: definition => definitions.set(definition.name, definition), checkGuards: () => undefined };
	ctx.provide('tools', toolService);
	const { ToolExecutionPipeline } = await load('dsh-tools/pipeline');
	const pipeline = new ToolExecutionPipeline(ctx, { get: name => definitions.get(name) });
	await mount(ApprovalService, { policy: mode === 'danger-full-access' ? policy : 'ask', ...(managed && !process.env.VSSAROS_APPROVAL_BASELINE ? { vssarosFullAccess: true } : {}) });
	await mount(PermissionPresetService, { presets: {
		'read-only': { sandbox: 'read-only', approval: 'ask', name: 'Read only', description: '' },
		'workspace-write': { sandbox: 'workspace-write', approval: 'ask', name: 'Workspace', description: '' },
		'danger-full-access': { sandbox: 'danger-full-access', approval: policy, name: 'Full access', description: '' },
	} });
	const controller = new AbortController();
	const forwarded = [];
	let pump;
	ctx.provide('typertGateway', { registerRemoteEvents(source) {
		pump = (async () => {
			for await (const item of source(controller.signal)) {
				if (!item.resolve) { continue; }
				forwarded.push(item.event);
				item.resolve({ kind: 'result', value: 'rejected' });
			}
		})();
		return () => controller.abort();
	} });
	await mount({ inject: ['typertGateway'], apply });
	const runs = createRunsApprovalGate(handler => ctx.on('approval/request', handler));
	t.after(async () => { controller.abort(); await pump; });
	const session = Session.fromData(new ArraySessionData(checkSessionLog('test-full-access', undefined, undefined, undefined, 'snapshot')), { mode: 'create' });
	const agent = { id: session.id, session, ctx, inject() {} };
	const ask = (toolName, signal) => ctx.approval.request({ agent, toolName, ...(signal ? { signal } : {}) });
	const events = () => Array.from(session.snapshotEvents(0, session.seq));
	session.append('turn/start', { turn: 1 });
	const prepare = (name, args, options = {}) => pipeline.prepare({ name, arguments: args, agent, callId: `${name}-call`, signal: new AbortController().signal, ...options });
	const restore = () => Session.fromData(new ArraySessionData(checkSessionLog(session.id, session.header, events(), undefined, 'snapshot')), { mode: 'restore' });
	return { ctx, session, agent, ask, events, forwarded, runs, scopeTarget, definitions, toolService, pipeline, prepare, restore };
}

test('Windows full access grants without opening the approval card and leaves a distinct audit record', async t => {
	const h = await boot(t);
	assert.equal(h.ctx.permissionPresets.current(h.session), 'danger-full-access');
	assert.equal(await h.ask('vssaros_images_generate'), 'allowed-once');
	assert.deepEqual(h.forwarded, []);
	const [ask, decision] = h.events().filter(e => e.type === 'approval/asked' || e.type === 'approval/decided');
	assert.equal(ask.data.id, decision.data.id);
	assert.equal(decision.data.outcome, 'allowed-once');
	assert.equal(decision.data.source, 'full-access-policy');
});

test('normal full access over legacy never runs a mocked LightAI request and another tool', async t => {
	const h = await boot(t, { mode: 'workspace-write', policy: 'never' });
	assert.equal(h.ctx.permissionPresets.current(h.session), 'workspace-write');
	h.ctx.permissionPresets.set(h.session, 'danger-full-access');
	let submits = 0;
	const services = {
		vssarosLightAI: {
			status: async () => ({ signedIn: true }),
			models: async () => ({ models: [{ id: 'picture_gpt_image_2', name: 'mock' }] }),
			generate: async () => { submits++; return { images: [{ url: 'fixture' }] }; },
		},
		attachments: { saveImage: async () => ({ attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', bytes: 1, height: 1, width: 1 }) },
	};
	applyImages({ effect: fn => fn(), get: name => services[name], on: (...args) => h.ctx.on(...args), tools: h.toolService });
	const image = createToolDefinitions(name => services[name], async () => ({ mediaType: 'image/png', data: new Uint8Array([1]) }))[1];
	h.definitions.set(image.name, image);
	const native = await h.prepare(image.name, { prompt: 'Mock image' });
	assert.equal(native.kind, 'dispatch', JSON.stringify(native.result));
	const result = await h.pipeline.dispatch(native.exec);
	assert.equal(result.result.value.images.length, 1);
	assert.equal(submits, 1);
	const delegated = await h.prepare(image.name, { prompt: 'Mock inner image' }, { parent: native.exec, rootCallId: 'run-code-root', callId: 'run-code-inner' });
	assert.equal(delegated.kind, 'dispatch');
	assert.equal((await h.pipeline.dispatch(delegated.exec)).result.isError, false);
	assert.equal(submits, 2);
	h.toolService.checkGuards = () => ({ kind: 'deny', reason: 'hard policy' });
	const blocked = await h.prepare(image.name, { prompt: 'Must not be submitted' });
	assert.equal(blocked.kind, 'post-result');
	assert.match(blocked.result.content[0].text, /hard policy/);
	assert.equal(submits, 2);
	assert.equal(await h.ask('other_tool'), 'allowed-once');
	assert.deepEqual(h.forwarded, []);
	h.ctx.permissionPresets.set(h.session, 'workspace-write');
	assert.equal(await h.ask('other_tool'), 'rejected');
	assert.deepEqual(h.forwarded, ['approval/request']);
});

test('shipped bundle resolution selects the runtime even with profile-local copies', async t => {
	const { resolveBundleDir } = await load('dsh-app-boot');
	const profile = mkdtempSync(join(tmpdir(), 'vssaros-approval-profile-'));
	t.after(() => rmSync(profile, { recursive: true, force: true }));
	const bundles = { 'dsh-base': ['dsh-user-approval'], 'dsh-web-app': ['dsh-api-remotes', 'dsh-client-ui-permission-presets'] };
	for (const [bundle, dependencies] of Object.entries(bundles)) {
		for (const name of [bundle, ...dependencies]) {
			const duplicate = join(profile, 'node_modules', '@deepseek-ai', name);
			mkdirSync(duplicate, { recursive: true });
			writeFileSync(join(duplicate, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, version }));
		}
		const dir = resolveBundleDir('approval-test', `@deepseek-ai/${bundle}`, fileURLToPath(new URL('dsh/package.json', installed)), profile);
		assert.equal(dir, fileURLToPath(new URL(bundle, installed)));
		const fromBundle = createRequire(join(dir, 'package.json'));
		for (const name of dependencies) {
			assert.ok(fromBundle.resolve(`@deepseek-ai/${name}`).startsWith(fileURLToPath(new URL(`${name}/`, installed))));
		}
	}
});

test('managed approval retains background explicit denials, grants and cancellation', async t => {
	const h = await boot(t);
	h.runs.setPolicy(h.session.id, { allow: ['permitted'] });
	assert.equal(await h.ask('forbidden'), 'rejected');
	assert.equal(await h.ask('permitted'), 'allowed-once');
	assert.equal(await h.ask('permitted', AbortSignal.abort()), 'cancelled');
	assert.deepEqual(h.forwarded, []);
	assert.ok(h.events().filter(e => e.type === 'approval/decided').every(e => !e.data.source));
});

test('ordinary questions and unmanaged full access keep the existing path', async t => {
	const managed = await boot(t);
	await managed.ctx.waterfall(managed.scopeTarget(managed.agent, managed.agent), 'user-questions/request', { agent: managed.agent }, () => Promise.resolve('unavailable'));
	assert.deepEqual(managed.forwarded, ['user-questions/request']);
	const unmanaged = await boot(t, { policy: 'never', managed: false });
	assert.equal(await unmanaged.ask('other_tool'), 'rejected');
	assert.deepEqual(unmanaged.forwarded, []);
});

test('saved full access and Auto review are distinguished even with the same sandbox mode', async t => {
	const h = await boot(t, { mode: 'workspace-write', policy: 'never' });
	h.session.append('permission/preset', { preset: 'danger-full-access' });
	h.session.append('sandbox/mode', { mode: 'danger-full-access' });
	h.session.append('approval/policy', { policy: 'never' });
	h.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
	const restored = h.restore();
	assert.equal(h.ctx.permissionPresets.current(restored), 'danger-full-access');
	restored.append('turn/start', { turn: 2 });
	assert.equal(await h.ctx.approval.request({ agent: { ...h.agent, session: restored }, toolName: 'restored_tool' }), 'allowed-once');
	h.session.append('turn/start', { turn: 2 });
	await h.ctx.permissionPresets.registerAuto(() => {});
	h.ctx.permissionPresets.set(h.session, 'auto');
	assert.equal(h.ctx.permissionPresets.current(h.session), 'auto');
	assert.equal(await h.ask('auto_tool'), 'rejected');
	assert.deepEqual(h.forwarded, ['approval/request']);
});
