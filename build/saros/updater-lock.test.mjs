/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const build = path.join(ROOT, '.build');
const makeTemp = prefix => { fs.mkdirSync(build, { recursive: true }); return fs.mkdtempSync(path.join(build, prefix)); };
const guard = read('build/win32/update-lock-guard.iss');
const installer = read('build/win32/code.iss');
function method(file, name) {
	const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
	let result;
	const visit = node => {
		if (ts.isMethodDeclaration(node) && node.name.getText(ast) === name) { result = node.getText(ast); }
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.ok(result, name);
	return result;
}

test('actual application mutex stays alive through shutdown joiners and repeated initialization is idempotent', async () => {
	const file = 'src/vs/code/electron-main/app.ts';
	const body = method(file, 'installMutex').replace("await import('@vscode/windows-mutex')", 'globalThis.WindowsMutex');
	const compiled = ts.transpileModule(`class App { ${body} } globalThis.App = App;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	let created = 0, released = 0;
	const listeners = [];
	const context = { App: undefined, isWindows: true, WindowsMutex: { Mutex: class { constructor() { created++; } release() { released++; } } }, Event: { once: event => fn => event(fn) } };
	vm.runInNewContext(compiled, context);
	const app = new context.App();
	Object.assign(app, { productService: { win32MutexName: 'vssaros' }, environmentMainService: { isBuilt: true }, lifecycleMainService: { onWillShutdown: fn => listeners.push(fn) }, logService: { error: assert.fail } });
	await app.installMutex(); await app.installMutex();
	for (const listener of listeners) { listener(); }
	assert.equal(created, 1);
	assert.equal(released, 0);
	assert.ok(app._processLifetimeMutex);
	assert.equal(listeners.length, 0, 'Application-exit proof must not be released in onWillShutdown');
});

test('installer captures original owner handle early, waits for termination and closes handles on cancellation', () => {
	assert.match(installer, /#include "update-lock-guard\.iss"/);
	assert.match(installer, /Result := CaptureUpdateOwner\(\);\s*if not Result then exit;/);
	assert.match(guard, /UpdateOpenProcess\(\$00100000, False, Owner\)/);
	assert.match(guard, /UpdateWaitForSingleObject\(UpdateOwnerHandle, 1000\)/);
	assert.match(guard, /\(Status <> 0\) and \(Status <> 258\)/);
	assert.match(guard, /until Status = 0/);
	assert.match(guard, /if UpdateLastError\(\) <> 87/);
	assert.match(guard, /procedure DeinitializeSetup\(\);[\s\S]*UpdateCloseHandle\(UpdateOwnerHandle\)/);
	assert.ok(!/TerminateProcess|taskkill|Stop-Process|PROCESS_TERMINATE/.test(guard));
	assert.match(read('src/vs/platform/update/electron-main/updateService.win32.ts'), /`\/updatepid=\$\{process\.pid\}`/);
});

test('archive preflight is read-only/exclusive and bounded; unsupported failures cannot authorize replacement', () => {
	assert.match(guard, /node_modules\.asar/);
	assert.match(guard, /UpdateCreateFile\(Archive, \$80000000, 0, 0, 3, 0, 0\)/);
	assert.match(guard, /for Attempt := 1 to 30/);
	assert.match(guard, /\(ErrorCode <> 32\) and \(ErrorCode <> 33\)/);
	assert.match(guard, /if UpdateCancelled\(\) then exit/);
	assert.ok(!/DeleteFile\(Archive|SaveStringToFile\(Archive|MoveFile|WriteFile|CREATE_ALWAYS|TRUNCATE_EXISTING/.test(guard));
	const part = installer.slice(installer.indexOf('UpdateReplacementFailed := True;'));
	assert.ok(part.indexOf('WaitForUpdateOwnerExit()') < part.indexOf('WaitForUpdateArchiveUnlock()'));
	assert.ok(part.indexOf('WaitForUpdateArchiveUnlock()') < part.indexOf("Log('Invoking inno_updater for background update')"));
});

test('helper startup or nonzero exit cannot be logged as success or launch an incomplete application', () => {
	const part = installer.slice(installer.indexOf('UpdateReplacementFailed := True;'));
	assert.match(part, /if not Exec\([\s\S]*?then\s*RaiseException\('Unable to start inno_updater/);
	assert.match(part, /if UpdateResultCode <> 0 then\s*RaiseException\('inno_updater failed/);
	assert.ok(part.indexOf('if UpdateResultCode <> 0') < part.indexOf('UpdateReplacementFailed := False;'));
	assert.ok(part.indexOf('UpdateReplacementFailed := False;') < part.indexOf("DeleteFile(ExpandConstant('{app}\\updating_version'))"));
	assert.match(installer, /function ShouldRunAfterUpdate\(\): Boolean;\s*begin\s*if UpdateReplacementFailed then begin\s*Result := False;/);
});

test('actual installer process failures are reported and late old-process events do not reset a new update', () => {
	const file = 'src/vs/platform/update/electron-main/updateService.win32.ts';
	const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
	const handlers = new Map();
	const visit = node => {
		if (ts.isCallExpression(node) && node.expression.getText(ast) === 'child.once' && ts.isStringLiteral(node.arguments[0]) && ['exit', 'error'].includes(node.arguments[0].text)) {
			const callback = node.arguments[1];
			handlers.set(node.arguments[0].text, `function (${callback.parameters.map(parameter => parameter.getText(ast)).join(',')}) ${callback.body.getText(ast)}`);
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.equal(handlers.size, 2);
	const available = {};
	function invoke(kind, state, values, replacement = available, stage) {
		const context = { availableUpdate: available, stage, StateType: { Restarting: 'restarting', Updating: 'updating' } };
		const code = ts.transpileModule(`globalThis.handler = ${handlers.get(kind)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		const callback = vm.runInNewContext(code + '\nhandler', context);
		const owner = {
			availableUpdate: replacement, state: { type: state }, logService: { error() {} },
			async failInstall(attempt, error) {
				assert.equal(attempt, available);
				this.state = { type: 'idle', error };
			}
		};
		callback.apply(owner, values);
		return owner;
	}
	assert.match(invoke('exit', 'ready', [7, null]).state.error, /code 7/);
	assert.match(invoke('exit', 'updating', [0, null]).state.error, /before completion/);
	assert.equal(invoke('exit', 'ready', [0, null]).state.error, undefined);
	assert.match(invoke('exit', 'ready', [0, null], available, {}).state.error, /before completion/);
	assert.equal(invoke('exit', 'restarting', [0, null]).state.type, 'restarting');
	assert.equal(invoke('exit', 'updating', [7, null], {}).state.type, 'updating');
	assert.match(invoke('error', 'updating', [new Error('cannot start')]).state.error, /cannot start/);
});

test('native module preflight precedes deletion and opts into helper release only after staged commit', () => {
	const part = installer.slice(installer.indexOf('UpdateReplacementFailed := True;'));
	assert.ok(part.indexOf('WaitForUpdateNativeResources(False)') < part.indexOf("Log('Invoking inno_updater for background update')"));
	assert.match(installer, /else if IsNotBackgroundUpdate\(\) and not WaitForUpdateNativeResources\(False\) then/);
	// 用完整的 FinishStaging 段（issRoutine 只截到第一个 \nend;，会漏掉后续 BeforeInstall 逻辑）。
	const finish = installer.slice(installer.indexOf('procedure FinishStaging'), installer.indexOf('function GetCustomSetupExitCode'));
	assert.ok(finish.indexOf('WaitForStagedUpdateCommit()') < finish.indexOf('WaitForUpdateNativeResources(True)'));
	assert.ok(finish.indexOf('StopVsSarosRuntimeProcesses(True)') > 0, '提交后的 FinishStaging 必须调用 helper 清理');
	assert.ok(finish.indexOf('StopVsSarosRuntimeProcesses(True)') < finish.indexOf('WaitForUpdateNativeResources(True)'),
		'staged 提交后必须先清掉托孤的本安装 helper，再做原生锁预检');
	assert.ok(finish.indexOf("CheckForMutexes('{#AppMutex}')") < finish.indexOf('WaitForUpdateNativeResources(True)'));
	assert.match(guard, /LoadStringFromFile\(LogPath, LogContents\)/);
	assert.match(guard, /if ReleaseBundledCua then\s*Params := Params \+ ' -ReleaseBundledCua';/);
	const script = read('build/saros/check-vssaros-update-locks.ps1');
	assert.ok(!/RmShutdown|TerminateProcess|Stop-Process|taskkill|Remove-Item/.test(script));
});

function issRoutine(source, name) {
	const start = source.indexOf(name + '(');
	assert.ok(start >= 0, name);
	return source.slice(start, source.indexOf('\nend;', start) + 5);
}

test('PE capability is reserved for the flat VsSaros user package', () => {
	assert.match(installer, /#if "user" == InstallTarget && "VsSaros" == NameShort && "" == VersionedResourcesFolder[\s\S]*?VersionInfoDescription=\{#NameLong\} \{#Version\} \(VsSaros-Staged-Update-v1\)/);
	assert.match(installer, /InitializeStagedUpdate\(\)/);
});

test('staging copies the entire payload before publishing ready and waits for explicit authorization before registry processing', () => {
	const files = installer.slice(installer.indexOf('[Files]'), installer.indexOf('\n[Icons]'));
	assert.match(files, /Source: "tools\\\*"; DestDir: "\{tmp\}\\staged-updater"/);
	const gate = files.indexOf('AfterInstall: FinishStaging; Check: IsStagedUpdate');
	assert.ok(gate > files.indexOf('DestDir: "{tmp}\\staged-updater"'));
	assert.ok(gate < files.indexOf('DestDir: "{app}\\tools"'));
	assert.match(files.slice(gate), /BeforeInstall: RequireStagedUpdateAuthorization/);
	const finish = issRoutine(installer, 'procedure FinishStaging');
	assert.ok(finish.indexOf('PublishStagedUpdateReady()') < finish.indexOf('WaitForStagedUpdateCommit()'));
	assert.match(finish, /if not WaitForStagedUpdateCommit\(\) then[\s\S]*?CancelStagedInstall\(\);/);
	const prepare = issRoutine(installer, 'function PrepareToInstall');
	assert.match(prepare, /if IsStagedUpdate\(\) then[\s\S]*?exit;[\s\S]*?StopVsSarosRuntimeProcesses\(True\)/,
		'全新安装/后台更新也必须在锁预检前清掉托孤的本安装 helper');
});

test('staged authorization requires an observed owner exit and exact ASCII commit and rejects cancellation', () => {
	assert.match(guard, /SaveStringToFile\([^\n]+, 'ready', False\)/);
	const commit = issRoutine(guard, 'function WaitForStagedUpdateCommit');
	assert.match(commit, /if UpdateOwnerHandle = 0 then exit;/);
	assert.match(commit, /if not WaitForUpdateOwnerExit\(\) then exit;/);
	assert.ok(commit.indexOf('WaitForUpdateOwnerExit()') < commit.indexOf('HasStagedCommitReceipt()'));
	assert.match(issRoutine(guard, 'function HasStagedCommitReceipt'), /LoadStringFromFile\([^\n]+ '\.commit', Content\)[\s\S]*?Content = 'commit'/);
	assert.match(guard, /UpdateCreateMutex\(0, False, '\{#AppMutex\}-stage-committing'\)/);
	assert.match(guard, /LoadStringFromFile\([^\n]+ '\.restart', Content\)[\s\S]*?Content = 'restart'/);
	assert.match(guard, /SaveStringToFile\([^\n]+ '\.armed', 'armed', False\)/);
	assert.match(commit, /StagedCommitMutex = 0/);
	assert.match(commit, /not UpdateCancelled\(\)/);
	assert.match(issRoutine(installer, 'function ShouldRunAfterUpdate'), /if IsStagedUpdate\(\) then[\s\S]*?StagedUpdateApplied[\s\S]*?UpdateCancelled\(\)/);
});

test('staged updater uses a temporary copy rather than holding the live or staged tools open', () => {
	const helper = issRoutine(installer, 'function PrepareStagedUpdater');
	assert.doesNotMatch(helper, /\{app\}/);
	assert.match(helper, /\{tmp\}\\staged-updater/);
	assert.match(helper, /vcruntime140\.dll/);
	assert.match(helper, /inno_updater\.exe/);
	assert.match(issRoutine(installer, 'procedure ApplyStagedUpdate'), /if not Exec\(StagedUpdaterPath,[\s\S]*?inno_updater failed with exit code/);
});

function runPowerShell(code) {
	return spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
		['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
		{ encoding: 'utf8', timeout: 20000, windowsHide: true });
}
const psQuote = value => "'" + value.replaceAll("'", "''") + "'";

test('actual PowerShell rejects locked/unknown owners, accepts release, preserves files and honors cancellation', { skip: process.platform !== 'win32' }, () => {
	const temp = makeTemp('native-lock-fixture-');
	try {
		fs.mkdirSync(path.join(temp, 'resources/app'), { recursive: true });
		fs.mkdirSync(path.join(temp, '_/resources'), { recursive: true });
		fs.writeFileSync(path.join(temp, 'resources/app/fixture.node'), 'unchanged');
		fs.writeFileSync(path.join(temp, '_/resources/staged.node'), 'staged');
		const script = read('build/saros/check-vssaros-update-locks.ps1');
		const functions = script.slice(script.indexOf("$ErrorActionPreference = 'Stop'"), script.lastIndexOf('\ntry {'));
		const code = '& { param($InstallationPath)\n' + functions + String.raw`
$fresh = @(Get-VsSarosUpdateResources -Root (Join-Path $InstallationPath 'not-installed'))
if ($fresh.Count -ne 0) { throw 'Fresh installation should have no locked resources' }
$files = @(Get-VsSarosUpdateResources -Root $InstallationPath)
if ($files.Count -ne 1 -or $files[0] -like '*\_\*') { throw 'Staged update included in live resources' }
function Get-VsSarosUpdateOwners { param($Files) @([pscustomobject]@{ Process = @{ ProcessId = 42 }; AppName = 'fixture'; Status = 1 }) }
try { Wait-VsSarosUpdateResources -Files $files -Seconds 0; throw 'Expected rejection' } catch { if ($_.Exception.Message -notlike '*still loaded*') { throw } }
function Get-VsSarosUpdateOwners { param($Files) throw 'owner enumeration failed' }
try { Wait-VsSarosUpdateResources -Files $files -Seconds 0; throw 'Expected rejection' } catch { if ($_.Exception.Message -ne 'owner enumeration failed') { throw } }
$script:ownerChecks = 0
function Get-VsSarosUpdateOwners { param($Files) $script:ownerChecks++; if ($script:ownerChecks -eq 1) { @([pscustomobject]@{ Process = @{ ProcessId = 42 }; AppName = 'fixture'; Status = 1 }) } }
Wait-VsSarosUpdateResources -Files $files -Seconds 2
$cancel = Join-Path $InstallationPath 'cancel'
Set-Content -LiteralPath $cancel -Value 'cancel'
try { Wait-VsSarosUpdateResources -Files $files -Seconds 0 -Cancel $cancel; throw 'Expected cancellation' } catch { if ($_.Exception.Message -notlike '*cancelled*') { throw } }
function Get-VsSarosUpdateOwners { param($Files) Set-Content -LiteralPath $cancel -Value 'cancel' }
Remove-Item -LiteralPath $cancel
try { Wait-VsSarosUpdateResources -Files $files -Seconds 0 -Cancel $cancel; throw 'Expected late cancellation' } catch { if ($_.Exception.Message -notlike '*cancelled*') { throw } }
if ((Get-Content -LiteralPath $files[0]) -ne 'unchanged') { throw 'Resource modified' }
} ` + psQuote(temp);
		const result = runPowerShell(code);
		assert.equal(result.status, 0, result.stdout + result.stderr || result.error?.message);
	} finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('Restart Manager rejects loaded DLL even when exclusive read passes, then accepts after unload', { skip: process.platform !== 'win32' }, () => {
	const temp = makeTemp('native-lock-real-');
	try {
		fs.mkdirSync(path.join(temp, 'resources/app'), { recursive: true });
		const modulePath = path.join(temp, 'resources/app/fixture.node');
		fs.copyFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/version.dll'), modulePath);
		const helper = psQuote(path.join(ROOT, 'build/saros/check-vssaros-update-locks.ps1'));
		const code = String.raw`Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class LockFixture { [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr LoadLibrary(string file); [DllImport("kernel32.dll")] public static extern bool FreeLibrary(IntPtr handle); }'
$module = ` + psQuote(modulePath) + String.raw`
$handle = [LockFixture]::LoadLibrary($module)
if ($handle -eq [IntPtr]::Zero) { throw 'DLL fixture failed to load' }
try {
	$stream = [IO.File]::Open($module, 'Open', 'Read', 'None'); $stream.Dispose()
	& ` + helper + ' -InstallationPath ' + psQuote(temp) + String.raw` -WaitSeconds 0
	if ($LASTEXITCODE -ne 1) { throw 'Loaded module was not rejected' }
	if (-not (Test-Path -LiteralPath $module)) { throw 'Module removed' }
} finally { [LockFixture]::FreeLibrary($handle) | Out-Null }
& ` + helper + ' -InstallationPath ' + psQuote(temp) + String.raw` -WaitSeconds 0
if ($LASTEXITCODE -ne 0) { throw 'Unloaded module should allow replacement' }
`;
		const result = runPowerShell(code);
		assert.equal(result.status, 0, result.stdout + result.stderr || result.error?.message);
	} finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('actual Inno lock guard compiles against the packaged compiler without executing an installer', { skip: process.platform !== 'win32' }, () => {
	const root = makeTemp('updater-lock-compile-');
	try {
		const file = path.join(root, 'check.iss');
		const start = installer.indexOf('UpdateReplacementFailed := True;');
		const end = installer.indexOf("Log('inno_updater completed successfully');", start);
		assert.ok(start > 0 && end > start);
		const replacement = installer.slice(start, end + "Log('inno_updater completed successfully');".length);
		fs.writeFileSync(file, [
			'#define VersionedResourcesFolder ""', '#define ExeBasename "Fixture"', '#define AppMutex "Fixture"', '[Setup]', 'AppName=Update Lock Guard Syntax', 'AppVersion=1',
			'DefaultDirName={tmp}\\UpdateLockGuard', 'Uninstallable=no', 'OutputBaseFilename=check', '[CustomMessages]', 'UpdatingVisualStudioCode=Updating', '[Code]',
			'function IsBackgroundUpdate(): Boolean;', 'begin', 'Result := True;', 'end;',
			'function IsStagedUpdate(): Boolean;', 'begin', 'Result := True;', 'end;',
			`#include "${path.join(ROOT, 'build/win32/update-lock-guard.iss')}"`,
			'procedure StopTunnelServiceIfNeeded(); begin end;', 'function LockFileExists(): Boolean; begin Result := True; end;',
			installer.match(/function BoolToStr\(Value: Boolean\): String;[\s\S]*?\nend;/)[0],
			'procedure CompileActualReplacement();', 'var UpdateResultCode: Integer;', 'begin', replacement, 'end;',
			'function InitializeSetup(): Boolean;', 'begin', 'Result := CaptureUpdateOwner();', 'end;',
		].join('\n'));
		const result = spawnSync(path.join(ROOT, 'node_modules/innosetup/bin/ISCC.exe'), ['/Q', `/O${root}`, file], { encoding: 'utf8', timeout: 45000, windowsHide: true });
		assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
		assert.ok(fs.existsSync(path.join(root, 'check.exe')));
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('actual package compiler emits the staged PE file description only for flat Saros user setup', { skip: process.platform !== 'win32' }, () => {
	const root = makeTemp('staged-package-compile-');
	try {
		const source = path.join(root, 'payload');
		const fixture = name => {
			const file = path.join(source, name);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, 'dummy compile-only payload');
		};
		for (const name of [
			'VsSaros.exe', 'VsSaros.VisualElementsManifest.xml', 'bin/saros.cmd', 'bin/saros', 'tools/inno_updater.exe', 'tools/vcruntime140.dll',
			'resources/app/product.json', 'resources/app/unrelated.txt', 'appx/context.appx', 'appx/context.dll', 'resources/app/dsh-runtime/fixture.node',
		]) {
			fixture(name);
		}
		const options = {
			RepoDir: ROOT, SourceDir: source, ProductJsonPath: path.join(source, 'resources/app/product.json'),
			NameLong: 'VsSaros', NameShort: 'VsSaros', ExeBasename: 'VsSaros', DirName: 'VsSaros',
			Version: '1.0.0', RawVersion: '1.0.0.0', NameVersion: 'VsSaros 1.0.0', Commit: 'fixturecommit',
			AppId: '{{F3BD92F3-47EE-44A5-AE59-49ED575610F2}', IncompatibleTargetAppId: '{{FBC56581-953E-4CC2-8ADF-F5F11CF54EBE}',
			AppUserId: 'VsSaros', AppMutex: 'vssaros', Quality: 'stable', RegValueName: 'VsSaros', ShellNameShort: 'VsSaros',
			ExeUrlProtocol: 'vssaros', ApplicationName: 'saros', TunnelApplicationName: 'saros-tunnel', TunnelMutex: 'saros-tunnel', TunnelServiceMutex: 'saros-tunnel-service',
			AppxPackage: 'context.appx', AppxPackageDll: 'context.dll', AppxPackageName: 'VsSaros',
			Arch: 'x64', ArchitecturesAllowed: 'x64', ArchitecturesInstallIn64BitMode: 'x64',
		};
		for (const [label, InstallTarget, VersionedResourcesFolder, expected] of [
			['flat-user', 'user', '', 'VsSaros 1.0.0 (VsSaros-Staged-Update-v1)'], ['versioned-user', 'user', 'fixture', 'VsSaros 1.0.0'], ['flat-system', 'system', '', 'VsSaros 1.0.0'],
		]) {
			const output = path.join(root, label);
			const args = Object.entries({ ...options, OutputDir: output, InstallTarget, VersionedResourcesFolder }).map(([key, value]) => '/D' + key + '=' + value);
			const result = spawnSync(path.join(ROOT, 'node_modules/innosetup/bin/ISCC.exe'), ['/Q', ...args, path.join(ROOT, 'build/win32/code.iss')], { encoding: 'utf8', timeout: 45000, windowsHide: true });
			assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
			const exe = path.join(output, InstallTarget === 'user' ? 'VsSarosUserSetup.exe' : 'VsSarosSetup.exe');
			const metadata = runPowerShell('[Diagnostics.FileVersionInfo]::GetVersionInfo(' + psQuote(exe) + ').FileDescription');
			assert.equal(metadata.status, 0, metadata.stderr || metadata.stdout || metadata.error?.message);
			assert.equal(metadata.stdout.trim(), expected);
		}
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// Runtime cases are explicit opt-in: they run a synthetic user install/uninstall
// under an isolated path/AppId, never a VsSaros install or a real app process.
test('isolated setup applies a committed update or reopens the old app if a file is still locked', { skip: process.platform !== 'win32' || process.env.VSSAROS_TEST_STAGED_INSTALLER !== '1', timeout: 80000 }, async () => {
	const workspace = fs.mkdtempSync(path.join(process.env.TEMP, 'saros-fixture-'));
	const children = new Set();
	const app = path.join(workspace, 'live');
	const source = path.join(workspace, 'payload');
	const tag = 'SarosFixture-' + randomUUID();
	const exeName = tag + '.exe';
	const image = path.join(app, exeName);
	let fixtureLog = path.join(workspace, 'setup.log');
	const appId = '{' + randomUUID() + '}';
	const registryKeys = ['HKCU\\Software\\' + tag, 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + appId + '_is1'];
	const expectedRegistryVersion = (version) => {
		for (const [index, key] of registryKeys.entries()) {
			const result = spawnSync('reg.exe', ['query', key, '/v', index === 0 ? 'Version' : 'DisplayVersion', '/reg:64'], { encoding: 'utf8', windowsHide: true });
			assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
			assert.equal(result.stdout.trim().split(/\s+/).at(-1), version);
		}
	};
	const failDetails = () => fs.existsSync(fixtureLog) ? fs.readFileSync(fixtureLog, 'utf8').slice(-9500) : '';
	const waitFor = async (condition, timeout, context) => {
		const deadline = Date.now() + timeout;
		while (!condition() && Date.now() < deadline) { await delay(40); }
		assert.ok(condition(), context + '\n' + failDetails());
	};
	function launch(file, args, extraEnv = {}) {
		const child = spawn(file, args, { windowsHide: true, stdio: 'pipe', cwd: workspace, env: { ...process.env, ...extraEnv } });
		children.add(child);
		child.output = '';
		child.stdout.on('data', data => child.output += data);
		child.stderr.on('data', data => child.output += data);
		child.finished = new Promise((resolve, reject) => {
			child.on('error', reject);
			child.on('exit', (code, signal) => { children.delete(child); resolve({ code, signal }); });
		});
		void child.finished.catch(() => {});
		return child;
	}
	async function finished(child, timeout = 15000) {
		await waitFor(() => child.exitCode !== null || child.signalCode !== null, timeout, 'fixture process did not exit: ' + child.spawnfile);
		return child.finished;
	}
	const appxAndRegistryFree = installer.replace(/\[Registry\][\s\S]*?\n\[Code\]/, [
		'[Registry]', '#define EnvironmentRootKey "HKCU"', '#define EnvironmentKey "Environment"',
		'Root: HKCU; Subkey: "Software\\{#RegValueName}"; ValueType: string; ValueName: "Version"; ValueData: "{#Version}"; Flags: uninsdeletekey', '[Code]',
	].join('\n')).replace('AfterInstall: DisableAppDirInheritance; ', '')
		.replace(/^DefaultDirName=.*$/m, 'DefaultDirName={tmp}\\' + tag)
		// Avoid Windows broadcasts to unrelated windows in the user's session.
		.replace('ChangesEnvironment=true', 'ChangesEnvironment=false')
		.replace('ChangesAssociations=true', 'ChangesAssociations=false');
	try {
		fs.mkdirSync(source);
		// A harmless executable whose only two effects are explicit fixture files.
		const cs = 'using System; using System.IO; using System.Threading; public static class Fixture { public static int Main(string[] args) { if (args.Length == 2) { File.WriteAllText(args[0], "alive"); while (!File.Exists(args[1])) { Thread.Sleep(25); } return 0; } var root = AppDomain.CurrentDomain.BaseDirectory; File.WriteAllText(Path.Combine(root, "fixture-launched.txt"), File.ReadAllText(Path.Combine(root, "resources/app/version.txt"))); return 0; } }';
		const csc = runPowerShell('Add-Type -TypeDefinition ' + psQuote(cs) + ' -OutputAssembly ' + psQuote(path.join(source, exeName)) + ' -OutputType ConsoleApplication');
		assert.equal(csc.status, 0, csc.stderr || csc.stdout || csc.error?.message);
		const fixture = (name, value) => {
			const target = path.join(source, name);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.writeFileSync(target, value);
		};
		fixture(tag + '.VisualElementsManifest.xml', '<Application/>');
		fixture('bin/saros-test.cmd', 'fixture'); fixture('bin/saros-test', 'fixture');
		fixture('resources/app/product.json', '{}');
		fixture('resources/app/version.txt', 'old');
		fixture('tools/inno_updater.exe', fs.readFileSync(path.join(ROOT, 'build/win32/inno_updater.exe')));
		fixture('tools/vcruntime140.dll', fs.readFileSync(path.join(ROOT, 'build/win32/vcruntime140.dll')));
		const helperPath = 'resources/app/dsh-runtime/fixture/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe';
		const otherHelperPath = 'resources/app/other/dsh-cua-windows.exe';
		const fixtureImage = fs.readFileSync(path.join(source, exeName));
		fixture(helperPath, fixtureImage);
		fixture(otherHelperPath, fixtureImage);
		const guardPath = path.join(workspace, 'update-lock-guard.iss');
		fs.writeFileSync(guardPath, guard.replace(" + ' -LogPath ' + AddQuotes(LogPath);", " + ' -LogPath ' + AddQuotes(LogPath) + ' -WaitSeconds 0';"));
		const scriptPath = path.join(workspace, 'fixture.iss');
		fs.writeFileSync(scriptPath, appxAndRegistryFree.replace('#include "update-lock-guard.iss"', '#include "' + guardPath + '"')
			// No production stop script can run in this fixture, even on a regression.
			.replace(/function StopVsSarosRuntimeProcesses\(\): Boolean;[\s\S]*?\nend;/, 'function StopVsSarosRuntimeProcesses(): Boolean; begin Result := True; end;')
			.replace(/function StopTunnelOtherProcesses\(\): Boolean;[\s\S]*?\nend;/, 'function StopTunnelOtherProcesses(): Boolean; begin Result := True; end;')
			.replace(/procedure StopTunnelServiceIfNeeded\(\);[\s\S]*?\nend;/, 'procedure StopTunnelServiceIfNeeded(); begin end;'));
		const options = {
			RepoDir: ROOT, SourceDir: source, ProductJsonPath: path.join(source, 'resources/app/product.json'),
			NameLong: tag, NameShort: 'VsSaros', ExeBasename: tag, DirName: tag, NameVersion: tag,
			Commit: 'fixture', AppId: '{' + appId, IncompatibleTargetAppId: '{{' + randomUUID() + '}',
			AppUserId: tag, AppMutex: tag, Quality: 'oss', RegValueName: tag, ShellNameShort: tag,
			ApplicationName: 'saros-test', TunnelApplicationName: tag + '-tunnel', TunnelMutex: tag + '-tunnel', TunnelServiceMutex: tag + '-tunnel-service',
			Arch: 'x64', ArchitecturesAllowed: 'x64', ArchitecturesInstallIn64BitMode: 'x64', InstallTarget: 'user', VersionedResourcesFolder: '',
		};
		function compileFixture(version) {
			const output = path.join(workspace, version);
			const args = Object.entries({ ...options, Version: version, RawVersion: version + '.0', OutputDir: output }).map(([key, value]) => '/D' + key + '=' + value);
			const result = spawnSync(path.join(ROOT, 'node_modules/innosetup/bin/ISCC.exe'), ['/Q', ...args, scriptPath], { encoding: 'utf8', timeout: 20000, windowsHide: true });
			assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
			return path.join(output, 'VsSarosUserSetup.exe');
		}
		const baseArgs = ['/verysilent', '/lang=english', '/suppressmsgboxes', '/norestart', '/nocloseapplications', '/noicons', '/dir=' + app, '/log=' + fixtureLog, '/sp-'];
		const first = compileFixture('1.0.0');
		const install = launch(first, [...baseArgs, '/tasks='], { __COMPAT_LAYER: 'RunAsInvoker' });
		assert.equal((await finished(install)).code, 0, install.output + failDetails());
		const datPath = path.join(app, 'unins000.dat');
		const oldUninstaller = fs.readFileSync(datPath);
		const stamp = path.join(app, 'resources/app/version.txt');
		const launchMarker = path.join(app, 'fixture-launched.txt');
		const toolPath = path.join(app, 'tools/sentinel.txt');
		fs.writeFileSync(toolPath, 'old tool');
		fixture('resources/app/version.txt', 'new');
		fixture('tools/sentinel.txt', 'new tool');
		const next = compileFixture('2.0.0');
		const artifact = (base, ext) => path.join(workspace, base + '.' + ext);
		async function stage(base) {
			const alive = artifact(base, 'alive');
			const stop = artifact(base, 'stop');
			const owner = launch(image, [alive, stop]);
			await waitFor(() => fs.existsSync(alive), 5000, 'fixture owner did not start');
			fs.writeFileSync(artifact(base, 'update'), 'flag');
			fixtureLog = artifact(base, 'log');
			const setup = launch(next, [...baseArgs.filter(arg => !arg.startsWith('/log=')), '/log=' + fixtureLog, '/mergetasks=runcode', '/update=' + artifact(base, 'update'), '/updatepid=' + owner.pid,
				'/cancel=' + artifact(base, 'cancel'), '/sessionend=' + artifact(base, 'sessionend'), '/stageupdate=' + path.join(workspace, base)], { __COMPAT_LAYER: 'RunAsInvoker' });
			await waitFor(() => fs.existsSync(artifact(base, 'ready')) || setup.exitCode !== null, 15000, 'staged setup produced no ready receipt');
			assert.equal(setup.exitCode, null, failDetails());
			assert.equal(fs.readFileSync(artifact(base, 'ready'), 'utf8'), 'ready');
			assert.equal(fs.readFileSync(stamp, 'utf8'), 'old');
			assert.equal(fs.readFileSync(toolPath, 'utf8'), 'old tool');
			assert.deepEqual(fs.readFileSync(datPath), oldUninstaller);
			expectedRegistryVersion('1.0.0');
			return { owner, stop, setup };
		}
		const noCommit = await stage('no-commit');
		assert.doesNotMatch(failDetails(), /Staged update status:/);
		fs.writeFileSync(noCommit.stop, 'exit');
		assert.equal((await finished(noCommit.owner)).code, 0);
		assert.notEqual((await finished(noCommit.setup)).code, 0, failDetails());
		assert.equal(fs.readFileSync(stamp, 'utf8'), 'old');
		assert.deepEqual(fs.readFileSync(datPath), oldUninstaller);
		assert.ok(!fs.existsSync(launchMarker));
		assert.ok(!fs.existsSync(path.join(app, '_')));
		expectedRegistryVersion('1.0.0');
		const shutdown = await stage('shutdown');
		fs.writeFileSync(artifact('shutdown', 'restart'), 'restart');
		await waitFor(() => fs.existsSync(artifact('shutdown', 'armed')), 5000, 'installer did not arm shutdown fixture');
		fs.writeFileSync(artifact('shutdown', 'commit'), 'commit');
		fs.writeFileSync(artifact('shutdown', 'sessionend'), 'closing');
		assert.notEqual((await finished(shutdown.setup)).code, 0, failDetails());
		assert.equal(shutdown.owner.exitCode, null, 'installer must never stop the running owner');
		fs.writeFileSync(shutdown.stop, 'exit');
		assert.equal((await finished(shutdown.owner)).code, 0);
		assert.equal(fs.readFileSync(stamp, 'utf8'), 'old');
		assert.ok(!fs.existsSync(launchMarker));
		expectedRegistryVersion('1.0.0');
		async function lockAppResource(relativePath, name) {
			const alive = artifact(name, 'alive');
			const stop = artifact(name, 'stop');
			const child = launch(path.join(app, relativePath), [alive, stop]);
			await waitFor(() => fs.existsSync(alive), 5000, 'locking fixture did not start');
			return { child, stop };
		}
		const helper = await lockAppResource(helperPath, 'helper');
		const unrelated = await lockAppResource(otherHelperPath, 'unrelated');
		const blocked = await stage('blocked');
		fs.writeFileSync(artifact('blocked', 'restart'), 'restart');
		await waitFor(() => fs.existsSync(artifact('blocked', 'armed')), 5000, 'installer did not arm blocked restart');
		fs.writeFileSync(artifact('blocked', 'commit'), 'commit');
		fs.writeFileSync(blocked.stop, 'exit');
		assert.equal((await finished(blocked.owner)).code, 0);
		assert.notEqual((await finished(blocked.setup, 25000)).code, 0, failDetails());
		await waitFor(() => fs.existsSync(launchMarker), 5000, 'old app was not relaunched after preflight failure');
		assert.equal(fs.readFileSync(launchMarker, 'utf8'), 'old');
		assert.equal(helper.child.exitCode, null, 'bundled helper must remain running when other owners block replacement');
		assert.equal(unrelated.child.exitCode, null, 'same-name executable outside the bundled helper path must remain running');
		expectedRegistryVersion('1.0.0');
		assert.ok(!fs.existsSync(path.join(app, '_')));
		assert.match(failDetails(), /Staged update status: StagedUpdateDiscarding, window visible: 1/);
		fs.unlinkSync(launchMarker);
		fs.writeFileSync(unrelated.stop, 'exit');
		assert.equal((await finished(unrelated.child)).code, 0);
		const commit = await stage('commit');
		fs.writeFileSync(artifact('commit', 'restart'), 'restart', { flag: 'wx' });
		await waitFor(() => fs.existsSync(artifact('commit', 'armed')), 5000, 'installer did not arm restart');
		assert.equal(fs.readFileSync(artifact('commit', 'armed'), 'utf8'), 'armed');
		fs.unlinkSync(artifact('commit', 'restart')); // simulate a veto and await disarm
		await waitFor(() => !fs.existsSync(artifact('commit', 'armed')), 5000, 'installer did not disarm after veto');
		fs.writeFileSync(artifact('commit', 'restart'), 'restart', { flag: 'wx' });
		await waitFor(() => fs.existsSync(artifact('commit', 'armed')), 5000, 'installer did not rearm after veto');
		fs.writeFileSync(artifact('commit', 'commit'), 'commit', { flag: 'wx' });
		await delay(1100);
		assert.match(failDetails(), /Staged update status: StagedUpdateWaitingForExit, window visible: 1/);
		assert.equal(commit.setup.exitCode, null, failDetails());
		assert.equal(helper.child.exitCode, null, 'the installer must leave the helper running until the original app exits');
		assert.equal(fs.readFileSync(stamp, 'utf8'), 'old');
		assert.equal(fs.readFileSync(toolPath, 'utf8'), 'old tool');
		assert.ok(!fs.existsSync(launchMarker));
		fs.writeFileSync(commit.stop, 'exit');
		assert.equal((await finished(commit.owner)).code, 0);
		assert.equal((await finished(commit.setup, 25000)).code, 0, failDetails());
		await finished(helper.child, 5000);
		expectedRegistryVersion('2.0.0');
		assert.equal(fs.readFileSync(stamp, 'utf8'), 'new');
		assert.equal(fs.readFileSync(toolPath, 'utf8'), 'new tool');
		assert.ok(!fs.existsSync(path.join(app, '_')));
		await waitFor(() => fs.existsSync(launchMarker), 5000, 'updated app was not relaunched');
		assert.equal(fs.readFileSync(launchMarker, 'utf8'), 'new');
		assert.match(failDetails(), /Staged update status: StagedUpdateStarting, window visible: 1/);
	} finally {
		const outstanding = [...children];
		for (const child of outstanding) {
			// Inno's bootstrap launches an inner setup child. Kill only the
			// descendants of our exact (still running) fixture process.
			if (child.pid && child.exitCode === null && child.signalCode === null) {
				spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
				if (child.exitCode === null) child.kill();
			}
		}
		await Promise.allSettled(outstanding.map(child => child.finished));
		// These are the only registry keys in the synthetic package. Explicitly
		// remove our GUID-scoped fixtures without running any uninstall too.
		for (const key of registryKeys) { spawnSync('reg.exe', ['delete', key, '/f', '/reg:64'], { windowsHide: true }); }
		try {
			fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10 });
		} catch (error) {
			// Do not hide a failing staged assertion with an AV cleanup lock.
			console.warn('Could not remove temporary fixture at ' + workspace, error);
		}
	}
});
