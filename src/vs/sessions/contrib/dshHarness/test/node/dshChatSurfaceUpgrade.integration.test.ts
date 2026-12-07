/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash, randomUUID } from 'crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, parse } from 'path';
import * as tar from 'tar';
import { WebSocket } from 'ws';
import { DshHostSupervisor, redactSecrets } from '../../electron-main/dshHostSupervisor.js';
import { copyProfileSeed, writeProfileRuntimeMarker } from '../../electron-main/dshProfileRuntimeSync.js';
import { DshRuntimeManager } from '../../electron-main/dshRuntimeManager.js';

const runtimeVersion = '0.2.3-alpha.4';
const chatSurface = '@vssaros/dsh-chat-surface';
const chunk = 'client.workspaces.js';
const fixtureName = 'dsh-chat-upgrade-unrelated-fixture';
const syntheticMarker = 'dsh-chat-upgrade-candidate-content';
const profileName = 'vssaros';
const enabled = process.platform === 'win32' && process.env.DSH_CHAT_UPGRADE_RUN === '1';

interface Manifest {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
}

function json<T = Manifest>(file: string): T {
	return JSON.parse(readFileSync(file, 'utf8')) as T;
}

function writeJson(file: string, value: unknown): void {
	writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function input(name: string): string {
	const value = process.env['DSH_CHAT_UPGRADE_' + name];
	assert.ok(value && isAbsolute(value), 'DSH_CHAT_UPGRADE_' + name + ' must be an absolute path');
	return realpathSync.native(value);
}

function digest(algorithm: 'sha256' | 'sha512', file: string, encoding: 'hex' | 'base64'): string {
	return createHash(algorithm).update(readFileSync(file)).digest(encoding);
}

function chatDir(profile: string): string {
	return join(profile, 'node_modules', ...chatSurface.split('/'));
}

function chunkFile(profile: string): string {
	return join(chatDir(profile), 'lib', chunk);
}

function replaceOnce(text: string, old: string, next: string): string {
	const first = text.indexOf(old);
	assert.notEqual(first, -1, 'expected fixture text: ' + old);
	assert.equal(text.indexOf(old, first + old.length), -1, 'ambiguous fixture text: ' + old);
	return text.slice(0, first) + next + text.slice(first + old.length);
}

function readSpec(profile: string): string {
	const spec = json(join(profile, 'package.json')).dependencies?.[chatSurface];
	assert.match(spec ?? '', /^file:\.vssaros\/plugins\/vssaros-dsh-chat-surface-[\w.+-]+\.tgz$/);
	return spec!;
}

function archive(profile: string, spec: string): string {
	return join(profile, spec.slice('file:'.length));
}

function lockFile(profile: string): string {
	return join(profile, 'pnpm-lock.yaml');
}

function importerSpecLine(spec: string): string {
	return "      '" + chatSurface + "':\n        specifier: " + spec;
}

function fixtureSubprocessEnv(root: string): () => void {
	// The runner itself and all children use only fixture-owned homes and tmp. Do not
	// inherit production DSH extras, credentials, tunnels, or npm configuration.
	const before = { ...process.env };
	const osHome = join(root, 'os-home');
	const local = join(osHome, 'AppData', 'Local');
	const roaming = join(osHome, 'AppData', 'Roaming');
	const temp = join(root, 'tmp');
	for (const dir of [local, roaming, temp]) { mkdirSync(dir, { recursive: true }); }
	const allowed = /^(?:PATH|PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i;
	for (const key of Object.keys(process.env)) {
		if (!allowed.test(key)) { delete process.env[key]; }
	}
	Object.assign(process.env, {
		HOME: osHome, USERPROFILE: osHome, LOCALAPPDATA: local, APPDATA: roaming,
		TEMP: temp, TMP: temp, TMPDIR: temp, DSH_TELEMETRY_DISABLED: '1', VSSAROS_AGENTLENS_ENABLED: '0',
		VSSAROS_PROFILE_SHARED: '0', npm_config_offline: 'true', npm_config_ignore_scripts: 'true',
		XDG_CONFIG_HOME: join(osHome, '.config'), XDG_DATA_HOME: join(osHome, '.local', 'share'),
		// Match the private path computed by the Supervisor's metadata repair.
		PNPM_HOME: join(local, 'pnpm'),
	});
	return () => {
		for (const key of Object.keys(process.env)) { delete process.env[key]; }
		Object.assign(process.env, before);
	};
}

async function createCandidate(root: string, oldSeed: string, candidate: string, override?: string): Promise<string> {
	const oldSpec = readSpec(oldSeed);
	mkdirSync(dirname(chatDir(candidate)), { recursive: true });
	if (override) {
		const spec = readSpec(override);
		cpSync(join(override, 'package.json'), join(candidate, 'package.json'));
		cpSync(lockFile(override), lockFile(candidate));
		mkdirSync(dirname(archive(candidate, spec)), { recursive: true });
		cpSync(archive(override, spec), archive(candidate, spec));
		cpSync(chatDir(override), chatDir(candidate), { recursive: true, dereference: true });
		return spec;
	}
	// Create a deterministic same-version content change from the old shipped archive.
	// This deliberately does not claim coverage of the release packer's candidate output.
	const unpacked = chatDir(candidate);
	mkdirSync(unpacked, { recursive: true });
	await tar.x({ cwd: unpacked, file: archive(oldSeed, oldSpec), strip: 1, strict: true });
	const version = json(join(unpacked, 'package.json')).version;
	assert.ok(version);
	for (const file of ['client.js', chunk]) {
		const target = join(unpacked, 'lib', file);
		writeFileSync(target, '/* ' + syntheticMarker + ' */\n' + readFileSync(target, 'utf8'));
	}
	const pending = join(root, 'candidate.tgz');
	await tar.c({ cwd: unpacked, file: pending, gzip: true, portable: true, prefix: 'package', mtime: new Date(0) }, ['.']);
	const spec = 'file:.vssaros/plugins/vssaros-dsh-chat-surface-' + version + '-' + digest('sha256', pending, 'hex') + '.tgz';
	mkdirSync(dirname(archive(candidate, spec)), { recursive: true });
	renameSync(pending, archive(candidate, spec));
	const manifest = json(join(oldSeed, 'package.json'));
	manifest.dependencies![chatSurface] = spec;
	writeJson(join(candidate, 'package.json'), manifest);
	const oldIntegrity = 'sha512-' + digest('sha512', archive(oldSeed, oldSpec), 'base64');
	const newIntegrity = 'sha512-' + digest('sha512', archive(candidate, spec), 'base64');
	const lock = readFileSync(lockFile(oldSeed), 'utf8').replace(/\r\n/g, '\n');
	writeFileSync(lockFile(candidate), replaceOnce(lock.replaceAll(oldSpec, spec), oldIntegrity, newIntegrity));
	return spec;
}

function assertInstalled(homeProfile: string, candidate: string, spec: string, expectedChunk: Buffer): void {
	const hash = /-([a-f0-9]{64})\.tgz$/.exec(spec)?.[1];
	assert.ok(hash, 'candidate must name its archive digest');
	assert.equal(readSpec(homeProfile), spec, 'root dependency must point to the managed archive');
	assert.equal(digest('sha256', archive(homeProfile, spec), 'hex'), hash, 'copied archive bytes');
	const lock = readFileSync(lockFile(homeProfile), 'utf8').replace(/\r\n/g, '\n');
	assert.ok(lock.includes(importerSpecLine(spec) + '\n        version: ' + spec + '\n'), 'lock importer specifier and version');
	const lockKey = "  '" + chatSurface + '@' + spec + "':\n    resolution: ";
	const resolution = lock.split(lockKey)[1]?.split('\n')[0];
	assert.ok(resolution?.includes('sha512-' + digest('sha512', archive(candidate, spec), 'base64')), 'lock resolution integrity');
	assert.equal(json(join(chatDir(homeProfile), 'package.json')).version, json(join(chatDir(candidate), 'package.json')).version);
	assert.deepEqual(readFileSync(chunkFile(homeProfile)), expectedChunk, 'installed chunk must have candidate bytes');
	assert.deepEqual(readFileSync(join(chatDir(homeProfile), 'lib', 'client.js')), readFileSync(join(chatDir(candidate), 'lib', 'client.js')),
		'installed browser entry must have candidate bytes');
}

interface TestConnection { readonly authUrl: string; readonly origin: string }
interface WorkspaceSnapshot {
	readonly items: { workspaceId: string; sessionIds: string[] }[];
	readonly pinnedSessionIds: string[];
}

function localUrl(url: string, origin: string): URL {
	const parsed = new URL(url, origin);
	assert.equal(parsed.origin, origin, 'test must not redirect off its own Host');
	assert.equal(parsed.hostname, '127.0.0.1');
	assert.equal(parsed.protocol, 'http:');
	assert.ok(parsed.port);
	return parsed;
}

async function hostClient(connection: TestConnection) {
	const { origin } = connection;
	const auth = localUrl(connection.authUrl, origin);
	const res = await fetch(auth, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
	assert.equal(res.status, 303, 'only the isolated Host issues the auth cookie');
	const cookie = (res.headers.get('set-cookie') ?? '').split(';', 1)[0];
	assert.ok(cookie);
	const request = (path: string, options: RequestInit = {}) => fetch(localUrl(path, origin), {
		...options, headers: { cookie, origin, ...options.headers }, redirect: 'error', signal: AbortSignal.timeout(15_000),
	});
	return {
		async rpc<T>(endpoint: string, args: Record<string, unknown>): Promise<T> {
			const rpcId = randomUUID();
			const response = await request('/api/' + endpoint, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
			});
			assert.equal(response.status, 200, endpoint);
			const envelope = await response.json() as { type: string; rpcId: string; result: { ok: boolean; value: T; error?: unknown } };
			assert.equal(envelope.type, 'server-response');
			assert.equal(envelope.rpcId, rpcId);
			assert.equal(envelope.result.ok, true, endpoint + ': ' + JSON.stringify(envelope.result.error));
			return envelope.result.value;
		},
		async chunkText(): Promise<string> {
			const page = await request('/');
			assert.equal(page.status, 200);
			const html = await page.text();
			const boot = /globalThis\["__DSH_BOOT__"\]\s*=\s*(\{[^<]*\})<\/script>/.exec(html);
			assert.ok(boot, 'real Host must publish its browser boot graph');
			const graph = JSON.parse(boot[1]) as { entries: { id: string; rev: string }[] };
			const entry = graph.entries.find(item => item.id === chatSurface);
			assert.ok(entry?.rev, 'boot graph must compose chat-surface');
			const response = await request('/plugins/' + chatSurface + '/' + chunk + '?rev=' + encodeURIComponent(entry.rev));
			assert.equal(response.status, 200, 'exact revisioned browser chunk');
			assert.match(response.headers.get('content-type') ?? '', /^text\/javascript\b/);
			return response.text();
		},
		workspace(): Promise<WorkspaceSnapshot> {
			const url = localUrl('/api/remote.mux', origin);
			url.protocol = 'ws:';
			return new Promise((resolve, reject) => {
				const streamId = randomUUID();
				const socket = new WebSocket(url, { origin, headers: { cookie }, handshakeTimeout: 15_000, followRedirects: false });
				const deadline = setTimeout(() => finish(new Error('workspace/follow did not provide a baseline')), 15_000);
				const finish = (error?: Error, value?: WorkspaceSnapshot) => {
					clearTimeout(deadline);
					socket.terminate();
					if (error) { reject(error); } else { resolve(value!); }
				};
				socket.on('error', error => finish(error));
				socket.once('open', () => socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'workspace/follow', payload: { args: {} } })));
				socket.on('message', data => {
					try {
						const frame = JSON.parse(data.toString()) as { streamId: string; type: string; value?: { type: string; value: WorkspaceSnapshot }; error?: unknown };
						if (frame.streamId !== streamId) { return; }
						if (frame.type !== 'item' || frame.value?.type !== 'baseline') {
							finish(new Error('workspace/follow rejected: ' + JSON.stringify(frame.error ?? frame.type)));
						} else {
							finish(undefined, frame.value.value);
						}
					} catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
				});
			});
		},
	};
}

async function assertPinnedInBrowser(connection: TestConnection, sessionId: string, executablePath: string): Promise<void> {
	// The test runner bundles this fixture into TEMP; Playwright must keep its own package resolution.
	const requireFromRepo = createRequire(join(process.cwd(), 'package.json'));
	const { chromium } = requireFromRepo('playwright') as typeof import('playwright');
	const browser = await chromium.launch({ headless: true, executablePath });
	try {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		const origin = connection.origin;
		await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
		await page.goto(localUrl(connection.authUrl, origin).href, { waitUntil: 'domcontentloaded', timeout: 25_000 });
		assert.equal(new URL(page.url()).origin, origin);
		// The existing empty fixture session is intentionally not sent to a model.
		// Select it via the same official workspace service used by the sidebar.
		const context = (id: string) => {
			const ctx = (window as Window & { __vssarosCtx?: {
				sessions?: { list?: { getSnapshot(): { byId?: Record<string, object> } } };
				uiWorkspace?: { openSession(id: string): Promise<unknown> };
			} }).__vssarosCtx;
			return ctx?.sessions?.list?.getSnapshot().byId?.[id] && ctx.uiWorkspace ? ctx.uiWorkspace : undefined;
		};
		const workspace = await page.waitForFunction(context, sessionId, { timeout: 20_000 });
		await workspace.evaluate((service, id) => service!.openSession(id), sessionId);
		const item = '[data-session-item="' + sessionId + '"]';
		const pinned = page.locator('[data-vssaros-pinned-zone] ' + item);
		await pinned.waitFor({ state: 'visible', timeout: 20_000 });
		assert.equal(await pinned.count(), 1);
		await page.locator('[data-vssaros-session-list]').waitFor({ state: 'visible', timeout: 10_000 });
		assert.equal(await page.locator('[data-vssaros-session-list] ' + item).count(), 0);
		assert.equal(await page.locator('[data-vssaros-pinned-zone]').evaluate(zone => {
			const tabs = document.querySelector('[data-vssaros-sidebar-tabs]');
			return !!tabs && !!(zone.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING);
		}), true);
		await page.locator('[data-vssaros-sidebar-tab="bots"]').click();
		await pinned.waitFor({ state: 'visible', timeout: 10_000 });
		assert.equal(await pinned.count(), 1);
	} finally {
		await browser.close();
	}
}

function assertPinned(snapshot: WorkspaceSnapshot, workspaceId: string, sessionId: string): void {
	assert.deepEqual(snapshot.pinnedSessionIds, [sessionId], 'durable pin baseline has one occurrence');
	assert.deepEqual(snapshot.items.find(item => item.workspaceId === workspaceId)?.sessionIds, [sessionId], 'pin did not change workspace membership');
}

// Run only on explicit request through run-dshharness-tests.mjs --only dshChatSurfaceUpgrade.
// Required DSH_CHAT_UPGRADE_*: RUNTIME (version directory), NODE (node.exe),
// STORE (seed-compatible pnpm v11 store; only its content/index are read).
// METADATA optionally points to a pnpm-cache/v12 directory from the same registry;
// copy it without renaming registry scopes so offline supply-chain checks stay real.
// OLD_SEED defaults to RUNTIME/profile-seed/profiles/vssaros; NEW_SEED optionally
// points to a real candidate profile rather than the same-version synthetic archive.
// MIGRATION_ONLY=1 skips the unrelated installation, including its offline cache.
// ONLINE=1 permits the public npm registry for the private install only.
// BROWSER is an optional absolute Chromium executable path for a fresh-context DOM check.
(enabled ? suite : suite.skip)('dshHarness / alpha chat-surface upgrade (isolated real Host)', function () {
	this.timeout(600_000);

	test('same-runtime archive reconciliation survives an unrelated install and preserves a real pin', async () => {
		const runtimeSource = input('RUNTIME');
		const nodePath = input('NODE');
		const browserPath = process.env.DSH_CHAT_UPGRADE_BROWSER ? input('BROWSER') : undefined;
		const skipUnrelated = process.env.DSH_CHAT_UPGRADE_MIGRATION_ONLY === '1';
		const online = process.env.DSH_CHAT_UPGRADE_ONLINE === '1';
		const store = skipUnrelated ? undefined : input('STORE');
		const metadata = process.env.DSH_CHAT_UPGRADE_METADATA ? input('METADATA') : undefined;
		const oldSeed = process.env.DSH_CHAT_UPGRADE_OLD_SEED ? input('OLD_SEED') : join(runtimeSource, 'profile-seed', 'profiles', profileName);
		const newSeed = process.env.DSH_CHAT_UPGRADE_NEW_SEED ? input('NEW_SEED') : undefined;
		const runtimeBin = join(runtimeSource, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
		assert.equal(json(join(dirname(dirname(runtimeBin)), 'package.json')).version, runtimeVersion);
		const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-chat-upg-')));
		let restore = () => { };
		let supervisor: DshHostSupervisor | undefined;
		const diagnostics: string[] = [];
		try {
			// _repairSeededStoreMetadata follows pnpm's drive-root store preference.
			// Refuse rather than let a pnpm operation touch that shared store.
			assert.equal(existsSync(join(parse(root).root, '.pnpm-store', 'v11')), false, 'choose a fixture TMP volume without a shared drive-root pnpm store');
			restore = fixtureSubprocessEnv(root);
			const localStore = join(process.env.LOCALAPPDATA!, 'pnpm', 'store', 'v11');
			mkdirSync(localStore, { recursive: true });
			const home = join(root, 'home');
			const run = join(root, 'run');
			const dataRoot = join(root, 'data');
			const workspace = join(root, 'workspace');
			const bundledRoot = join(root, 'dsh-runtime');
			const candidate = join(bundledRoot, runtimeVersion, 'profile-seed', 'profiles', profileName);
			const profile = join(home, 'profiles', profileName);
			for (const dir of [home, run, dataRoot, workspace, candidate]) { mkdirSync(dir, { recursive: true }); }
			const oldSpec = readSpec(oldSeed);
			const candidateSpec = await createCandidate(root, oldSeed, candidate, newSeed);
			const pendingCandidateManifest = join(candidate, 'candidate-package.json');
			renameSync(join(candidate, 'package.json'), pendingCandidateManifest);
			cpSync(join(oldSeed, 'package.json'), join(candidate, 'package.json'));
			await copyProfileSeed(oldSeed, profile);
			// Default to offline. With explicit opt-in, only this private test profile
			// uses the public registry for pnpm's normal supply-chain checks.
			const pnpmConfig = join(profile, 'pnpm-workspace.yaml');
			const pnpmSettings = readFileSync(pnpmConfig, 'utf8');
			assert.doesNotMatch(pnpmSettings, /^(?:offline|fetchRetries|registry):/m);
			writeFileSync(pnpmConfig, pnpmSettings.trimEnd() + '\noffline: ' + String(!online) + '\nfetchRetries: 0\nregistry: https://registry.npmjs.org/\n');
			// Seed alpha.4's old bridge crashes on the removed authenticatedUrl method.
			// Exercise the product's stdout URL fallback, not the desktop bridge. The
			// fixture also skips unrelated autonomous worker initialization.
			writeFileSync(join(profile, 'cordis.patch.yml'), ['vssaros-bridge', 'dsh-superagent', 'vssaros-dsh-mcp'].map(id =>
				'- id: ' + id + '\n  disabled: true\n').join(''));
			await writeProfileRuntimeMarker(profile, runtimeVersion);
			const expectedChunk = readFileSync(chunkFile(candidate));
			// Release seeds can be canonically repackaged without changing the chunk's bytes.
			// When that happens, create stale content only in the isolated old installation.
			if (newSeed && expectedChunk.equals(readFileSync(chunkFile(profile)))) {
				const stale = '/* dsh-chat-upgrade-legacy-installed-content */\n';
				writeFileSync(chunkFile(profile), stale + readFileSync(chunkFile(profile), 'utf8'));
			}
			const oldChunk = readFileSync(chunkFile(profile));
			const legacyBytes = oldChunk.toString('utf8');
			assert.notDeepEqual(expectedChunk, oldChunk, 'candidate and stale installed chunk must be distinguishable');
			assert.equal(json(join(chatDir(profile), 'package.json')).version, json(join(chatDir(candidate), 'package.json')).version,
				'exercise same-version content drift, not a version bump');

			const runtime = new DshRuntimeManager(join(root, 'managed-node'), line => diagnostics.push(line), bundledRoot, runtimeVersion);
			supervisor = new DshHostSupervisor({
				runtime, runDir: run, defaultDshHome: home, instanceId: randomUUID(),
				bridgePluginDir: undefined, foundationPluginDir: undefined, chatSurfacePluginDir: undefined,
				modulePluginDirs: [], log: line => diagnostics.push(line),
			});
			const options = { runtimePath: runtimeBin, nodePath, dataRoot, workspaceRoot: workspace, profile: profileName };
			const boot = async () => {
				const status = await supervisor!.start(options);
				assert.equal(status.state, 'running', status.error);
				assert.equal(status.dshHome, home);
				assert.equal(status.dshVersion, runtimeVersion);
				assert.ok(status.pid && status.pid !== process.pid);
				assert.ok(supervisor!.connection);
				return { pid: status.pid, connection: supervisor!.connection, client: await hostClient(supervisor!.connection) };
			};
			const old = await boot();
			assert.equal(readSpec(profile), oldSpec);
			assert.ok((await old.client.chunkText()).includes(legacyBytes), 'legacy Host served the old browser chunk');
			const { workspace: { workspaceId } } = await old.client.rpc<{ workspace: { workspaceId: string } }>('workspace/create', { request: { path: workspace } });
			const { sessionId } = await old.client.rpc<{ sessionId: string }>('session/create', { request: { workspaceId, agentPreset: 'minimal' } });
			assert.ok(sessionId, 'Host must mint a real persisted session');
			await old.client.rpc('workspace/pinSession', { request: { sessionId } });
			assertPinned(await old.client.workspace(), workspaceId, sessionId);
			console.log('  baseline: isolated alpha Host served old chunk and returned one durable pin');
			await supervisor.stop();

			// Reproduce a half-migrated profile: manifest/archive and lock specifier new;
			// lock importer resolution and installed bytes still old. Only the supervisor
			// can now install and reconcile; the test never copies candidate files into node_modules.
			renameSync(pendingCandidateManifest, join(candidate, 'package.json'));
			const half = json(join(profile, 'package.json'));
			half.dependencies![chatSurface] = candidateSpec;
			writeJson(join(profile, 'package.json'), half);
			cpSync(archive(candidate, candidateSpec), archive(profile, candidateSpec));
			const oldLock = readFileSync(lockFile(profile), 'utf8').replace(/\r\n/g, '\n');
			writeFileSync(lockFile(profile), replaceOnce(oldLock, importerSpecLine(oldSpec), importerSpecLine(candidateSpec)));
			assert.deepEqual(readFileSync(chunkFile(profile)), oldChunk);
			const unrelatedDependency = '@vssaros/dsh-foundation';
			const preservedDependency = json(join(profile, 'package.json')).dependencies?.[unrelatedDependency];
			assert.ok(preservedDependency);
			const unrelatedLockLine = "      '" + unrelatedDependency + "':\n        specifier: " + preservedDependency + '\n        version: ' + preservedDependency + '\n';
			assert.ok(oldLock.includes(unrelatedLockLine));
			const upgraded = await boot();
			assert.notEqual(upgraded.pid, old.pid, 'upgrade must start a new owned Host');
			assert.equal(json(join(profile, 'package.json')).dependencies?.[unrelatedDependency], preservedDependency);
			assert.ok(readFileSync(lockFile(profile), 'utf8').replace(/\r\n/g, '\n').includes(unrelatedLockLine),
				'migration must preserve unrelated importer resolution');
			assertInstalled(profile, candidate, candidateSpec, expectedChunk);
			const upgradedChunk = await upgraded.client.chunkText();
			assert.ok(upgradedChunk.startsWith(expectedChunk.toString('utf8')), 'new Host served candidate browser bytes');
			assert.ok(!upgradedChunk.startsWith(legacyBytes), 'new Host did not serve the stale installation');
			assertPinned(await upgraded.client.workspace(), workspaceId, sessionId);
			console.log('  migration: candidate archive, importer, installed chunks, served chunk and cold pin agree');
			if (!store) {
				if (browserPath) { await assertPinnedInBrowser(upgraded.connection, sessionId, browserPath); }
				console.log('  unrelated install and post-install restart explicitly not requested');
				return;
			}

			// Stage the private cache only for the unrelated pnpm install. The
			// migration itself must work without any registry metadata or cached blobs.
			cpSync(join(store, 'files'), join(localStore, 'files'), { recursive: true, dereference: true });
			cpSync(join(store, 'index.db'), join(localStore, 'index.db'));
			if (metadata) {
				const cacheVersion = join(process.env.LOCALAPPDATA!, 'pnpm-cache', 'v12');
				mkdirSync(cacheVersion, { recursive: true });
				for (const kind of ['metadata', 'metadata-full']) {
					const registry = join(metadata, kind, 'https%3A+registry.npmjs.org');
					if (existsSync(registry)) {
						cpSync(registry, join(cacheVersion, kind, 'https%3A+registry.npmjs.org'), { recursive: true, dereference: true });
					}
				}
			}

			// Install without CI or confirmModulesPurge overrides; pnpm must fail closed
			// if it wants to replace the whole modules tree.
			const fixture = join(profile, '.vssaros', 'unrelated');
			mkdirSync(fixture);
			writeJson(join(fixture, 'package.json'), { name: fixtureName, version: '1.0.0', dsh: { bundle: { patch: ['./cordis.patch.yml'] } } });
			writeFileSync(join(fixture, 'cordis.patch.yml'), '[]\n');
			if (online) { delete process.env.npm_config_offline; }
			const installed = await supervisor.installPluginSpec('file:' + fixture.replace(/\\/g, '/'), fixtureName);
			if (!installed.ok) {
				console.error('  unrelated install failed (will still exercise restart): ' + redactSecrets(installed.error ?? 'no diagnostic'));
				const logPath = /diagnostics: ([^\r\n]+\bpnpm\.log)/.exec(installed.error ?? '')?.[1];
				if (logPath?.startsWith(join(profile, '.plugin-manager', 'logs') + '\\') && existsSync(logPath)) {
					console.error('  pnpm diagnostic: ' + redactSecrets(readFileSync(logPath, 'utf8')).slice(-4000));
				}
			}
			assertInstalled(profile, candidate, candidateSpec, expectedChunk);
			await supervisor.stop();
			const restarted = await boot();
			assert.notEqual(restarted.pid, upgraded.pid, 'post-install confirmation must use a fresh Host');
			assertInstalled(profile, candidate, candidateSpec, expectedChunk);
			assert.ok((await restarted.client.chunkText()).includes(expectedChunk.toString('utf8')), 'restarted Host still serves candidate bytes');
			console.log('  restart: same managed archive, served chunk and pin persist');
			if (browserPath) {
				await assertPinnedInBrowser(restarted.connection, sessionId, browserPath);
				console.log('  browser: one visible pin above tabs, no duplicate in Sessions, still visible in Bots');
			}
			assert.equal(installed.ok, true, 'unrelated plugin install: ' + installed.error);
			assert.equal(installed.changed, true);
			assert.equal(json(join(profile, 'node_modules', fixtureName, 'package.json')).version, '1.0.0');
		} catch (error) {
			const tail = diagnostics.filter(line => !line.includes('[plugin-resources]')).slice(-100);
			console.error(tail.map(redactSecrets).join('\n'));
			throw error;
		} finally {
			try { await supervisor?.stop(); } finally {
				supervisor?.dispose();
				restore();
				// Product may deduplicate dsh-app-boot to a junction pointing at the read-only
				// CLI tree. Remove the link itself before recursive fixture cleanup.
				const link = join(root, 'home', 'profiles', profileName, 'node_modules', '@deepseek-ai', 'dsh-app-boot');
				const fs = await import('fs/promises');
				if ((await fs.lstat(link).catch(() => undefined))?.isSymbolicLink()) { await fs.rmdir(link); }
				rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
			}
		}
	});
});
