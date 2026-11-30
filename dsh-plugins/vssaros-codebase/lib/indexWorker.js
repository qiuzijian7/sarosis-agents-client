// 影子索引的**线程入口**（2026-11-29）。
//
// 支持两种运行方式：
//   ① 长驻请求-应答模式（`workerData.persistent === true`）：主线程经 `parentPort.postMessage({ id, config, options })`
//      派发任务，本线程跑完回 `{ id, result }` 并保持存活 ⇒ 线程内的 `hotIndexMemory`（含 `_internal` 分桶与
//      198MB 解析缓存）跨轮次复用，改函数体时免去 2s 读缓存与 5.8s 全量构图；主线程负责空闲超时回收线程。
//   ② 单次模式（兼容直接用 `workerData: { config, options }` 启动）：跑一次回 `{ result }` 即退出。
import { parentPort, workerData } from 'node:worker_threads';
import { flushPendingIndexCache, runShadowIndex } from './indexService.js';

async function executeOne(config, options) {
	try {
		return await runShadowIndex(config, options ?? {});
	} catch (e) {
		return { ok: false, kind: 'worker-error', why: String(e?.stack ?? e?.message ?? e).slice(0, 2000) };
	}
}

if (workerData?.persistent === true) {
	parentPort.on('message', async msg => {
		if (msg?.type === 'flush-and-exit') {
			await flushPendingIndexCache().catch(() => undefined);
			parentPort.postMessage({ id: msg.id, flushed: true });
			return;
		}
		const result = await executeOne(msg?.config, msg?.options);
		parentPort.postMessage({ id: msg?.id, result });
	});
} else {
	const { config, options } = workerData ?? {};
	const result = await executeOne(config, options);
	parentPort.postMessage({ result });
}
