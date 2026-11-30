/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { IBridgeHello, IClientRegisterParams } from '../common/dshBridgeProtocol.js';

interface IStartupBridge {
	register(params: IClientRegisterParams, timeoutMs: number): Promise<IBridgeHello>;
	dispose(): void;
}

export async function connectStartupBridge<T extends IStartupBridge>(options: {
	connect: (timeoutMs: number, cancelled: () => boolean) => Promise<T>;
	params: IClientRegisterParams;
	timeoutMs: number;
	isCancelled: () => boolean;
	log: (line: string) => void;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}): Promise<{ bridge: T; hello: IBridgeHello }> {
	const now = options.now ?? (() => performance.now());
	const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
	const deadline = now() + options.timeoutMs;
	const cancelled = () => options.isCancelled() || now() >= deadline;
	let attempt = 0;
	while (!cancelled()) {
		let bridge: T | undefined;
		let phase = 'connect';
		const started = now();
		const poll = setInterval(() => { if (cancelled()) { bridge?.dispose(); } }, 100);
		// ⚠ 与 dshHostSupervisor / dshViewHost 其它几处同口径：`TimeoutHandle` 类型上没有 `unref`
		// （Node/DOM 类型冲突，gulp 生产编译会报 Property 'unref' does not exist）⇒ 显式窄化后可选调用 ✓
		(poll as { unref?: () => void } | undefined)?.unref?.();
		try {
			bridge = await options.connect(Math.max(1, Math.min(10_000, deadline - now())), cancelled);
			if (cancelled()) { throw new Error('startup-bridge-cancelled'); }
			options.log(`startup bridge phase=connect attempt=${++attempt} outcome=ok durationMs=${Math.round(now() - started)}`);
			phase = 'register';
			const registeredAt = now();
			const hello = await bridge.register(options.params, Math.max(1, Math.min(10_000, deadline - now())));
			if (cancelled()) { throw new Error('startup-bridge-cancelled'); }
			options.log(`startup bridge phase=register attempt=${attempt} outcome=ok durationMs=${Math.round(now() - registeredAt)}`);
			return { bridge, hello };
		} catch (error) {
			bridge?.dispose();
			if (cancelled()) { throw new Error('startup-bridge-cancelled'); }
			const code = (error as { code?: unknown }).code;
			options.log(`startup bridge phase=${phase} outcome=error durationMs=${Math.round(now() - started)} retry=${phase === 'connect' || code === -1 || code === -2}`);
			if (phase === 'register' && code !== -1 && code !== -2) { throw error; }
		} finally { clearInterval(poll); }
		await sleep(Math.min(150, Math.max(0, deadline - now())));
	}
	throw new Error('startup-bridge-timeout');
}
