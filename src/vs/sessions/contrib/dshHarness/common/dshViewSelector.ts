/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Bound the whole wait, including a renderer query that never settles during navigation. */
export function waitForViewSelector(query: () => Promise<boolean>, timeoutMs: number, isDisposed: () => boolean): Promise<boolean> {
	const budget = Math.max(0, timeoutMs);
	if (!budget || isDisposed()) {
		return Promise.resolve(false);
	}
	return new Promise<boolean>(resolve => {
		const startedAt = Date.now();
		let settled = false;
		let pollTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (ready: boolean): void => {
			if (settled) { return; }
			settled = true;
			clearTimeout(deadlineTimer);
			clearTimeout(pollTimer);
			resolve(ready);
		};
		const deadlineTimer = setTimeout(() => finish(false), budget);
		const poll = async (): Promise<void> => {
			if (settled) { return; }
			if (isDisposed()) { finish(false); return; }
			try {
				if (await query()) {
					finish(!isDisposed() && Date.now() - startedAt < budget);
					return;
				}
			} catch {
				// A frame may be unavailable while navigating; retry within the original budget.
			}
			if (settled) { return; }
			const elapsed = Date.now() - startedAt;
			if (isDisposed() || elapsed >= budget) { finish(false); return; }
			pollTimer = setTimeout(() => { void poll(); }, Math.min(elapsed < 2_000 ? 40 : 120, budget - elapsed));
		};
		void poll();
	});
}
