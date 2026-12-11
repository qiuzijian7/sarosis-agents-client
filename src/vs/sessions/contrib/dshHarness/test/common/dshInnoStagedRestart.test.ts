/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 2026-12-11 真机：点「重启生效」后，安装器在等待应用退出时创建状态窗口抛
 * ERROR_NOT_ENOUGH_MEMORY (Code 8)，异常被 /suppressmsgboxes 压成 OK ⇒ FinishStaging
 * 中断、StagedUpdateAuthorized 未置位 ⇒ 没有 inno_updater、没有 [Run] 启动、应用不回来。
 *
 * 覆盖三道防线：
 * ① 状态窗口是可选反馈，创建失败只记日志，不许中断提交授权链；
 * ② 提交达成后记下「必须把应用带回来」，[Run] 成功接管则清除；
 * ③ 收尾时若授权仍未接管，显式用 --update-relaunch 兜底拉起。
 *
 * 保留 F8：取消/否决/系统会话结束（UpdateCancelled + CancelStagedInstall）不自动重拉；
 * 成功路径仍是 [Run] ShouldRelaunchStagedUpdate → StagedUpdateApplied，不重复启动。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs dshInnoStagedRestart
 */

import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';

const CODE = 'build/win32/code.iss';
const GUARD = 'build/win32/update-lock-guard.iss';

function read(rel: string): string {
	const abs = path.join(process.cwd(), rel);
	assert.ok(fs.existsSync(abs), 'source missing (cwd changed?): ' + abs);
	return fs.readFileSync(abs, 'utf8');
}

/** 取一个 Pascal Script 过程/函数的正文，到 next 之前（next 省略则到文件尾）。 */
function section(src: string, signature: string, next?: string): string {
	const start = src.indexOf(signature);
	assert.ok(start >= 0, '找不到 ' + signature);
	const end = next ? src.indexOf(next, start) : src.length;
	assert.ok(end > start, '边界签名顺序不对：' + (next ?? 'EOF'));
	return src.slice(start, end);
}

suite('staged 更新重启不许被状态窗口异常吞掉', () => {

	test('状态窗口创建失败只记日志，授权链继续走到 StagedUpdateAuthorized', () => {
		const guard = read(GUARD);
		const status = section(guard, 'procedure ShowStagedUpdateStatus', 'function CaptureUpdateOwner');
		assert.match(status, /try[\s\S]*CreateCustomForm\(\)[\s\S]*except/, '窗口创建必须包在 try/except 里');
		assert.match(status, /try[\s\S]*StagedUpdateStatus\.Caption := CustomMessage\(MessageName\)[\s\S]*except/, '显示与日志也必须在 try 里');
		assert.match(status, /except[\s\S]*StagedUpdateWindow := nil/, '半初始化的窗口不能留给 DeinitializeSetup 去 Free');
		assert.match(status, /Log\('Staged update status window unavailable: ' \+ GetExceptionMessage\)/, '异常必须落日志而不是被静默吞掉');

		const code = read(CODE);
		const finish = section(code, 'procedure FinishStaging', 'function GetCustomSetupExitCode');
		assert.match(finish, /ShowStagedUpdateStatus\('StagedUpdateCheckingFiles'\)[\s\S]{0,1600}StagedUpdateAuthorized := not UpdateCancelled\(\)/,
			'状态提示失败后仍必须走到重启授权，否则 ShouldRelaunchStagedUpdate 恒为假');
	});

	test('提交达成后置兜底标志，取消与 [Run] 成功接管时清除', () => {
		const guard = read(GUARD);
		const code = read(CODE);
		assert.match(section(guard, 'function WaitForStagedUpdateCommit', 'function WaitForUpdateArchiveUnlock'),
			/if Result then StagedRestartAuthorized := True/, 'commit 达成且未取消才记「必须把应用带回来」');
		assert.match(section(code, 'procedure CancelStagedInstall', 'procedure CancelButtonClick'),
			/StagedRestartAuthorized := False/, '取消/否决/会话结束不许兜底重拉（F8）');
		assert.match(section(code, 'function ShouldRelaunchStagedUpdate', '#ifdef ProxyMutex'),
			/if Result then StagedRestartAuthorized := False/, '[Run] 接管后清标志，避免二次启动');
	});

	test('DeinitializeSetup 在授权未被 [Run] 接管时兜底拉起，保留原有预检失败口径', () => {
		const deinit = section(read(GUARD), 'procedure DeinitializeSetup');
		assert.match(deinit, /\(ReopenAfterStagedPreflightFailure or StagedRestartAuthorized\) and not UpdateCancelled\(\)/);
		assert.match(deinit, /StagedRestartAuthorized := False/, '兜底只能执行一次');
		assert.match(deinit, /'--update-relaunch'/, '兜底启动必须带更新重启标记');
		assert.match(deinit, /Reopening the existing application after staged preflight failure\./, '既有预检失败日志不得丢失');
		assert.match(deinit, /DropStagedCommitMutex\(\)/, '启动闸门仍要释放');
	});

	test('成功路径仍是 [Run] 以 --update-relaunch 启动，且以 StagedUpdateApplied 为准（F8）', () => {
		const code = read(CODE);
		assert.match(code, /Parameters: "--update-relaunch"[^\r\n]*Check: ShouldRelaunchStagedUpdate/);
		assert.match(section(code, 'function ShouldRunAfterUpdate', 'function ShouldRunLegacyAfterUpdate'),
			/Result := StagedUpdateApplied and not UpdateCancelled\(\)/, '不许绕过替换成功判据');
		assert.match(section(code, 'function GetCustomSetupExitCode', 'procedure ApplyStagedUpdate'),
			/if IsStagedUpdate\(\) and not StagedUpdateApplied then Result := 1/, '替换失败仍报非零退出码');
	});
});
