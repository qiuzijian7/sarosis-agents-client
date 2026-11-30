/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { readFileSync } from 'fs';
import { connectStartupBridge } from '../../electron-main/dshStartupBridge.js';
import { IBridgeHello } from '../../common/dshBridgeProtocol.js';

const hello: IBridgeHello = { pid: 123, bridgeVersion: 2, pluginVersion: 'test', node: 'test', host: { port: 1234, bind: '127.0.0.1', origin: 'http://127.0.0.1:1234', authUrl: 'http://127.0.0.1:1234/?token=private' } };
const params = { token: 'private-token', instanceId: 'test' };

suite('Host启动桥握手有界重试', () => {
	test('晚启动与注册超时可以重试，失败连接释放，日志只记录阶段不泄漏令牌', async () => {
		let now = 0, calls = 0, disposed = 0;
		const logs: string[] = [];
		const result = await connectStartupBridge({ params, timeoutMs: 2000, isCancelled: () => false, now: () => now, sleep: async ms => { now += ms; }, log: line => logs.push(line),
			connect: async timeout => {
				assert.ok(timeout <= 2000);
				const call = ++calls;
				if (call === 1) { now += 200; throw new Error('not listening'); }
				return { register: async (actual, timeout) => {
					assert.deepStrictEqual(actual, params); assert.ok(timeout > 0);
					if (call === 2) { now += 200; throw Object.assign(new Error('private-token'), { code: -2 }); }
					return hello;
				}, dispose: () => { disposed++; } };
			} });
		assert.strictEqual(result.hello, hello);
		assert.strictEqual(calls, 3);
		assert.strictEqual(disposed, 1);
		assert.ok(logs.some(line => line.includes('phase=register') && line.includes('outcome=ok')));
		assert.ok(!logs.join('').includes('private'));
		result.bridge.dispose();
	});

	test('鉴权拒绝及畸形hello不重试，也不能假报握手成功', async () => {
		for (const code of [-32002, -3]) {
			let calls = 0, disposed = 0;
			await assert.rejects(connectStartupBridge({ params, timeoutMs: 1000, isCancelled: () => false, log() {},
				connect: async () => { calls++; return { register: async () => { throw Object.assign(new Error('rejected'), { code }); }, dispose: () => { disposed++; } }; }
			}), /rejected/);
			assert.deepStrictEqual({ calls, disposed }, { calls: 1, disposed: 1 });
		}
	});

	test('总预算耗尽停止重试，每轮请求都受剩余预算限制', async () => {
		let now = 0, disposed = 0, calls = 0;
		await assert.rejects(connectStartupBridge({ params, timeoutMs: 350, isCancelled: () => false, now: () => now, sleep: async ms => { now += ms; }, log() {},
			connect: async () => { calls++; return { register: async (_params, timeout) => { assert.ok(timeout <= 350 - now); now += 100; throw Object.assign(new Error('timeout'), { code: -2 }); }, dispose: () => { disposed++; } }; }
		}), /timeout|cancelled/);
		assert.ok(now <= 350);
		assert.strictEqual(calls, disposed);
		assert.ok(calls <= 2);
	});

	test('取消或URL fallback后迟到hello不再采用，连接被释放', async () => {
		let cancelled = false, disposed = 0;
		await assert.rejects(connectStartupBridge({ params, timeoutMs: 1000, isCancelled: () => cancelled, log() {},
			connect: async () => ({ register: async () => { cancelled = true; return hello; }, dispose: () => { disposed++; } })
		}), /cancelled/);
		assert.strictEqual(disposed, 1);
	});

	test('握手在飞时取消主动关闭，不等待10秒请求预算', async () => {
		let cancelled = false, disposed = 0;
		let reject: (error: Error) => void = () => {};
		const blocked = new Promise<IBridgeHello>((_resolve, no) => { reject = no; });
		const running = connectStartupBridge({ params, timeoutMs: 1000, isCancelled: () => cancelled, log() {},
			connect: async () => ({ register: () => blocked, dispose: () => { disposed++; reject(new Error('closed')); } }) });
		const rejected = assert.rejects(running, /cancelled/);
		await Promise.resolve(); cancelled = true;
		await rejected;
		assert.ok(disposed >= 1);
	});

	test('实际启动接线保留安静/最大预算、停止及fallback取消和真实hello作为就绪条件', () => {
		const source = readFileSync('src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts', 'utf8');
		const at = source.indexOf('connectStartupBridge({');
		assert.ok(at > 0);
		const block = source.slice(at, source.indexOf('\n\t\t\t}', at));
		assert.match(block, /timeoutMs: STARTUP_MAX_MS/);
		assert.match(block, /settled \|\| generation !== this\._generation \|\| child\.exitCode !== null/);
		assert.match(block, /then\(\(\{ bridge, hello \}\)/);
		assert.match(block, /finish\(\(\) => resolve/);
		assert.ok(source.includes('quietMs: STARTUP_TIMEOUT_MS'));
	});
});
