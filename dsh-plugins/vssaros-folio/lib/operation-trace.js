// @vssaros/dsh-folio — 工具层操作轨迹：记录、裁剪、JSONL 导出与演示数据。

export const MAX_TRACE_STEPS = 200;

function timestampOf(value) {
	if (typeof value === 'string' && Number.isFinite(Date.parse(value))) { return value; }
	return new Date().toISOString();
}

function normalizeStep(step, seq) {
	const source = step && typeof step === 'object' ? step : {};
	const entry = {
		seq,
		op: String(source.op ?? ''),
		path: String(source.path ?? ''),
		phase: String(source.phase ?? ''),
		at: timestampOf(source.at),
		durationMs: Number.isFinite(source.durationMs) ? source.durationMs : 0,
		ok: Boolean(source.ok),
		summary: String(source.summary ?? ''),
	};
	if (source.token !== undefined && source.token !== null) { entry.token = String(source.token); }
	return entry;
}

/** 内存轨迹仓库：seq 单调递增（clear 不重置），最多保留 MAX_TRACE_STEPS 条。 */
export function createTraceStore() {
	const steps = [];
	let seq = 0;
	return {
		record(step) {
			seq += 1;
			const entry = normalizeStep(step, seq);
			steps.push(entry);
			if (steps.length > MAX_TRACE_STEPS) { steps.splice(0, steps.length - MAX_TRACE_STEPS); }
			return entry;
		},
		list() { return steps.map(step => ({ ...step })); },
		clear() { steps.length = 0; },
		toJSONL() { return steps.map(step => JSON.stringify(step)).join('\n'); },
	};
}

/** agent 操作 RML 的 5 个标准步骤；每次返回新数组，调用间互不影响。 */
export function describeTraceSteps() {
	return [
		{ key: 'read', label: '读取 RML', phase: 'read' },
		{ key: 'mockup', label: '生成效果预览', phase: 'mockup' },
		{ key: 'approval', label: '等待用户同意', phase: 'approval' },
		{ key: 'apply', label: '写回 RML', phase: 'apply' },
		{ key: 'verify', label: '引擎验收', phase: 'verify' },
	];
}

/** HTML 时间轴演示用的静态示例轨迹（5–7 步，不依赖时钟或第三方包）。 */
export function playbackDemoSteps() {
	const target = 'UI/screens/main-menu.rml';
	return [
		{ op: 'folio_studio.read', path: target, phase: 'read', ok: true, summary: '读取 RML 源码与基准 mtime', durationMs: 42 },
		{ op: 'folio_studio.mockup', path: target, phase: 'mockup', ok: true, summary: '生成效果预览并签发确认 token', token: 'folio-mockup-demo', durationMs: 180 },
		{ op: 'user.approval', path: target, phase: 'approval', ok: true, summary: '等待用户同意改动', durationMs: 3200 },
		{ op: 'folio_studio.apply', path: target, phase: 'apply', ok: true, summary: '写回 RML 布局改动', durationMs: 65 },
		{ op: 'folio_studio.read', path: target, phase: 'read', ok: true, summary: '回读写回后的 RML 文本', durationMs: 30 },
		{ op: 'engine.verify', path: target, phase: 'verify', ok: true, summary: '引擎验收布局与动画表现', durationMs: 240 },
	];
}
