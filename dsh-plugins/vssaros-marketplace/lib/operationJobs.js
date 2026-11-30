import { randomUUID } from 'node:crypto';

// Kept outside the injected webServer scope: rebuilding that service must retain receipts.
const jobs = new Map();
const retentionMs = 15 * 60 * 1000;
const maxJobs = 64;

export function startOperation(root, requestId, op, params, execute) {
	if (!root || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)) { throw new Error('商城操作缺少有效请求编号'); }
	const key = root + ':' + requestId;
	const signature = JSON.stringify({ op, params });
	const existing = jobs.get(key);
	if (existing) {
		if (existing.signature !== signature) { throw new Error('商城请求编号已用于另一操作'); }
		return { job: existing, run: existing.run };
	}
	for (const [id, job] of jobs) {
		if (job.result && Date.now() - job.finishedAt > retentionMs) { jobs.delete(id); }
	}
	if (jobs.size >= maxJobs) {
		const completed = [...jobs].find(([, job]) => job.result);
		if (completed) { jobs.delete(completed[0]); }
		else { throw new Error('商城操作队列已满，请等待当前操作完成'); }
	}
	const job = { id: randomUUID(), root, signature, result: null, started: false, finishedAt: 0 };
	jobs.set(key, job);
	job.run = () => {
		if (job.started) { return; }
		job.started = true;
		Promise.resolve().then(execute).then(result => {
			job.result = result || { ok: false, error: '商城操作没有有效回执' };
		}, error => {
			job.result = { ok: false, error: String(error?.message ?? error), ...(typeof error?.code === 'string' && error.code.startsWith('E_') ? { installCode: error.code, ...(error.backup ? { backup: error.backup } : {}) } : {}) };
		}).finally(() => { job.finishedAt = Date.now(); });
	};
	return { job, run: job.run };
}

export function operationStatus(root, id) {
	const job = [...jobs.values()].find(job => job.root === root && job.id === id);
	if (!job) { return { ok: false, error: '商城操作回执不存在或已过期，请刷新清单核验；不要重复提交安装' }; }
	return { ok: true, pending: !job.result, ...(job.result ? { result: job.result } : {}) };
}
