/* A reachability hint, not a shell parser or permission boundary. In doubt, let the host run its normal checks. */
const WINDOW_MS = 10_000;
const MAX_POLLS = 3;
const MAX_TRACKED_JOBS = 1024;

function foregroundPauseMs(tool, command) {
  if (typeof command !== 'string') return 0;
  const source = command.trim();
  if (tool === 'bash') {
    const match = /^sleep[ \t]+(\d+(?:\.\d+)?)([smhd]?)(?:[ \t]+#[^\r\n]*)?$/.exec(source);
    return match ? Number(match[1]) * ({ s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 })[match[2] || 's'] : 0;
  }
  if (tool === 'pwsh') {
    const match = /^(?:Start-Sleep|sleep)[ \t]+(?:(-(?:Seconds|Milliseconds))[ \t]+)?(\d+(?:\.\d+)?)(?:[ \t]+#[^\r\n]*)?$/i.exec(source);
    return match ? Number(match[2]) * (match[1]?.toLowerCase() === '-milliseconds' ? 1 : 1000) : 0;
  }
  return 0;
}

export function createExecReachabilityGuard({ now = Date.now, jobsOf = () => undefined } = {}) {
  const polls = new Map();
  return (role, member, tool, args) => {
    if (role !== 'exec' || !member) return undefined;
    if (args?.run_in_background !== true && foregroundPauseMs(tool, args?.command) > 5000) {
      return '执行会话不允许超过 5 秒的前台空等。不要立即重试；继续独立工作，或让出回合等待托管作业通知。';
    }
    if (tool !== 'job_output' || typeof args?.job_id !== 'string') return undefined;
    let job;
    try {
      job = jobsOf()?.list?.(member)?.find(row => row.id === args.job_id);
    } catch {
      return undefined;
    }
    const key = JSON.stringify([member, args.job_id]);
    if (job?.status !== 'running') {
      polls.delete(key);
      return undefined;
    }
    const time = now();
    const recent = (polls.get(key) ?? []).filter(at => time - at < WINDOW_MS);
    if (recent.length >= MAX_POLLS) {
      return '同一个运行中的作业 10 秒内最多查询 3 次。不要立即重试；继续独立工作，或让出回合等待作业通知。';
    }
    polls.delete(key);
    polls.set(key, [...recent, time]);
    if (polls.size > MAX_TRACKED_JOBS) polls.delete(polls.keys().next().value);
    return undefined;
  };
}
