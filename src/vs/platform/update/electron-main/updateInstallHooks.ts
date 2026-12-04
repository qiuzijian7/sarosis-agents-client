/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Preparation and rollback for the step that replaces live installation files. */

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import type { ILogService } from '../../log/common/log.js';

export type BeforeUpdateInstallHook = (token: CancellationToken) => Promise<void> | void;

/**
 * 单条钩子的超时。
 *
 * 覆盖两次活动查询与 Host 退出确认；超时取消准备并拒绝安装。
 */
export const BEFORE_UPDATE_HOOK_TIMEOUT_MS = 25_000;

const hooks = new Set<{ prepare: BeforeUpdateInstallHook; abort?: () => Promise<void> | void }>();

/** Register a pre-replacement hook and optional cleanup if quitting is cancelled. */
export function registerBeforeUpdateInstallHook(hook: BeforeUpdateInstallHook, onAbort?: () => Promise<void> | void): IDisposable {
	const entry = { prepare: hook, abort: onAbort };
	hooks.add(entry);
	return toDisposable(() => hooks.delete(entry));
}

/** Restore participants after a failed preparation or a window veto. */
export async function runAfterUpdateInstallAbortHooks(logService: ILogService): Promise<void> {
	for (const { abort } of [...hooks].reverse()) {
		try {
			await abort?.();
		} catch (error) {
			logService.error('update#abort preparation cleanup failed', error);
		}
	}
}

/** Preparation errors and timeouts veto installation; no installer is started on failure. */
export async function runBeforeUpdateInstallHooks(logService?: ILogService, timeoutMs = BEFORE_UPDATE_HOOK_TIMEOUT_MS): Promise<void> {
	for (const { prepare } of [...hooks]) {
		const cancellation = new CancellationTokenSource();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.resolve().then(() => prepare(cancellation.token)),
				new Promise<never>((_resolve, reject) => {
					timer = setTimeout(() => {
						cancellation.cancel();
						reject(new Error('stop-failed: update preparation timed out'));
					}, timeoutMs);
				}),
			]);
		} catch (e) {
			logService?.warn(`update#beforeInstall veto: ${String((e as Error)?.message ?? e)}`);
			throw e;
		} finally {
			if (timer !== undefined) { clearTimeout(timer); }
			cancellation.dispose(true);
		}
	}
}
