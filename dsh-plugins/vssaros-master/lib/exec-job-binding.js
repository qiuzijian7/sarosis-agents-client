const EPOCH_EVENTS = ['task/dispatched', 'task/reviewed', 'task/user-cancel', 'task/user-done'];
const TERMINAL = new Set(['完成', '取消']);
const SHELL = new Set(['bash', 'pwsh']);
export const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function epoch(store, task) {
  return Math.max(0, ...EPOCH_EVENTS.map(type => store.events({ task, type, limit: 1 })[0]?.seq ?? 0));
}

export function jobBinding(store, jobId) {
  if (typeof jobId !== 'string' || !JOB_ID.test(jobId)) return undefined;
  const raw = store.getMeta(`exec-job:${jobId}`);
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.task === 'string' && typeof value.member === 'string' && (value.gate === null || typeof value.gate === 'string') && Number.isSafeInteger(value.epoch)) return value;
  } catch { /* Invalid metadata is not proof of ownership. */ }
}

export function jobBindingIsCurrent(store, binding, gate) {
  const current = store.getTask(binding.task);
  return !!current && !TERMINAL.has(current.state) && current.owner === binding.member
    && (current.gate ?? null) === binding.gate && gate === binding.gate && epoch(store, binding.task) === binding.epoch;
}

export function createExecJobBindings() {
  const pending = new WeakMap();
  return {
    start(unit, member, exec) {
      if (!unit || !SHELL.has(exec.name)) return;
      const tasks = unit.core.activeTasks(member);
      if (tasks.length !== 1) return;
      const [task] = tasks;
      const binding = { task: task.id, member, gate: task.gate ?? null, epoch: epoch(unit.store, task.id) };
      let calls = pending.get(exec.agent);
      if (!calls) pending.set(exec.agent, calls = new Map());
      if (typeof exec.callId !== 'string' || !exec.callId) return;
      calls.set(exec.callId, { unit, binding });
      if (calls.size > 64) calls.delete(calls.keys().next().value);
    },
    finish(unit, member, exec, result) {
      if (!exec?.agent) return;
      if (exec.name === 'job_output' && unit && !result?.isError) {
        const binding = jobBinding(unit.store, exec.arguments?.job_id);
        if (binding?.member === member) return describe(unit.store, binding, exec.arguments.job_id);
      }
      const calls = pending.get(exec.agent);
      const entry = calls?.get(exec.callId);
      calls?.delete(exec.callId);
      const value = result?.value;
      if (!entry || entry.unit !== unit || entry.binding.member !== member || result?.isError || !['background', 'promoted'].includes(value?.kind)) return;
      const jobId = value.jobId;
      if (typeof jobId !== 'string' || !JOB_ID.test(jobId)) return;
      const { store } = entry.unit;
      const binding = jobBinding(store, jobId) ?? entry.binding;
      if (binding === entry.binding) store.setMeta(`exec-job:${jobId}`, JSON.stringify(binding));
      if (binding.member === member) return describe(store, binding, jobId);
    }
  };
}

function describe(store, binding, jobId) {
  const target = `作业 ${jobId} 归属任务 ${binding.task}${binding.gate ? ` / 闸门 ${binding.gate}` : ''}。`;
  return jobBindingIsCurrent(store, binding, binding.gate)
    ? `${target} 用此作业作为回报依据时，在 master_report 填 job_id。作业结束不等于任务通过验收。`
    : `${target} 归属已过期；引用此作业的回报只留档，不推进任务。`;
}
