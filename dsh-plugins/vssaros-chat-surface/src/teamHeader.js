/** Add a team roster menu alongside the existing official session actions. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { isDirectoryCardVisible } from './nativeDirectory.js';
export const TEAM_LINEAGE_PROVIDER = 'agent-teams-lineage';
export const ACTIONS_SLOT = 'conversation.session.header.actions';
const FLAG = '__vssarosTeamHeaderStyle';
function ensureStyle() {
 if (typeof document === 'undefined') { return; }
 const id = 'vssaros-team-header-css'; if (document.getElementById(id)) { return; }
 const css = ['[data-agent-team-lineage] { display:inline-flex; min-width:0; align-items:center; max-width:190px; }',
  '[data-agent-team-trigger] { border:0; background:transparent; color:inherit; display:inline-flex; align-items:center; gap:5px; min-width:0; max-width:100%; border-radius:6px; padding:4px 6px; font:inherit; cursor:pointer; }',
  '[data-agent-team-trigger]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }',
  '[data-agent-team-trigger] > span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
  '[data-agent-team-switcher] { position:fixed; z-index:9000; box-sizing:border-box; width:292px; max-width:calc(100vw - 16px); max-height:min(60vh,430px); overflow:auto; padding:6px; border:1px solid var(--dsw-alias-border-glass, var(--dsw-alias-border-l2, rgba(128,128,128,.28))); border-radius:14px; background:var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, #252525)); color:var(--dsw-alias-label-primary, #eee); box-shadow:0 14px 34px rgba(0,0,0,.22); font:inherit; -webkit-app-region:no-drag; }',
  '[data-agent-team-switcher] [role=menuitem], [data-agent-team-switcher] [role=group] button { display:flex; align-items:center; width:100%; min-height:32px; gap:8px; border:0; padding:6px 8px; border-radius:8px; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }',
  '[data-agent-team-switcher] [role=menuitem]:hover, [data-agent-team-switcher] [role=menuitem]:focus-visible, [data-agent-team-switcher] [role=group] button:focus-visible { background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.15)); outline:none; }',
  '[data-agent-team-switcher] [aria-disabled=true] { opacity:.48; cursor:default; }',
  '[data-agent-team-switcher] [data-agent-working=true] .t-dot { background:var(--dsw-alias-state-success-primary, #38a169); }',
  '.t-dot { width:6px; height:6px; flex:none; border-radius:50%; background:var(--dsw-alias-state-success-primary,#38a169); }',
  '.t-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .t-role,.t-status,.t-caption,.t-error { color:var(--dsw-alias-label-secondary,inherit); font-size:11px; white-space:nowrap; }',
  '.t-groups { border-bottom:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18)); margin-bottom:4px; padding-bottom:4px; }',
  '.t-caption,.t-error { display:block; padding:6px 8px; } .t-error { color:var(--dsw-alias-state-error-primary, #dc6b6b); white-space:normal; }'].join('\n');
 const node = document.createElement('style'); node.id = id; node.dataset.vssarosTeamHeaderStyle = '1'; node.textContent = css; document.head.appendChild(node);
}
export const __teamHeaderIsDirectoryVisible = card => isDirectoryCardVisible(card);
export function createTeamHeaderModel(activity) {
 let source; let popup; let generation = 0; let snapshot = { owner: undefined, teams: [], team: undefined, popup: undefined, loading: true };
 const listeners = new Set();
 const changed = () => {
  const raw = activity.getSnapshot(); const teams = (raw.teams || []).map(row => ({ teamId: row.teamId, name: row.name || row.teamName || row.teamId, captain: row.captainSessionId, phase: row.phase, archived: !!row.archived, members: (row.members || []).filter(member => typeof member?.id === 'string' && member.status !== 'removed' && member.stopping !== true).map(member => ({ ...member, ready: row.phase !== 'staged' && member.activity !== 'unstarted' && member.spawnError === undefined })) }));
  const owner = typeof source?.owner === 'function' ? source.owner() : raw.owner; const list = teams.filter(team => team.captain === owner); const team = list.find(team => team.teamId === (popup?.team || list[0]?.teamId)) || null;
  snapshot = Object.freeze({ owner, teams: Object.freeze(list), team: team && Object.freeze(team), popup: popup && Object.freeze({ ...popup }), loading: raw.updatedAt === undefined || raw.updatedAt === null });
  for (const listener of [...listeners]) { listener(); }
 };
 let detachSessions = () => {};
 const currentSnapshot = () => { if (source && typeof source.getSnapshot === 'function') { changed(); } return snapshot; };
 const detachStore = activity.subscribe(changed) || (() => {});
 const model = {
  getSnapshot() { if (source?.getSnapshot) { const next = source.getSnapshot(); if (next.owner !== snapshot.owner) { changed(); } } return snapshot; },
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  publish(next) { generation++; popup = next ? { ...next } : undefined; changed(); },
  close() { model.publish(undefined); },
  async refresh() { try { await source?.refresh(); } catch (reason) { if (source) { changed(); } throw reason; } finally { if (source) { changed(); } } },
  async open(route) { await source.open(route); },
  attach(next) { source?.close?.(); detachSessions(); source = next; detachSessions = source.subscribe?.(changed) || (() => {}); popup = undefined; changed(); return () => { source?.close?.(); detachSessions(); detachStore(); source = undefined; popup = undefined; changed(); }; },
 };
 return model;
}
export function installTeamHeader(ctx, model) {
 return ctx.effect(() => {
  const slots = ctx.slots; const effect = slots.inject(ACTIONS_SLOT, () => slots.register({ name: ACTIONS_SLOT, id: 'agent-teams-lineage', order: 65, inject: () => ({ source: model }) }, TeamLineageButton));
  return () => { effect(); model.close(); };
 }, 'agent teams: header team switcher');
}
export function TeamLineageButton({ sessionId, useSession, source }) {
 const snap = useSyncExternalStore(source.subscribe, source.getSnapshot);
// Effects refresh an opened team on a fresh model mount. Activity changes never drive a poll loop.
 const session = useSession(value => value);
 const requestRef = useRef(0); const root = useRef(null); const button = useRef(null);
 const [busy, setBusy] = useState(false); const [error, setError] = useState('');
 const open = !!snap.popup;
 const close = useCallback(() => { requestRef.current++; source.close(); setBusy(false); setError(''); button.current?.focus(); }, [source]);
 const lineageSessionId = sessionId;
 const refresh = useCallback(() => { ensureStyle(); source.refresh().catch(reason => setError(String(reason?.message || reason))); }, [source]);
 useEffect(() => { if (!snap.team) { refresh(); } }, [refresh, snap.team]);
 useEffect(() => {
  if (!open) { return undefined; }
  const scope = root.current; if (!scope) { return undefined; }
  const owner = scope.ownerDocument; const view = owner.defaultView;
  const keydown = event => {
   if (event.key === 'Escape' && (scope.contains(owner.activeElement) || owner.activeElement === button.current || owner.activeElement === owner.body)) { event.preventDefault(); event.stopPropagation(); close(); }
   else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && scope.contains(owner.activeElement)) {
    const rows = [...scope.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"]):not([aria-current="true"])')]; if (!rows.length) { return; } event.preventDefault(); event.stopPropagation();
    const offset = event.key === 'ArrowDown' ? 1 : -1; const current = rows.indexOf(owner.activeElement); const at = current < 0 ? (offset > 0 ? -1 : 0) : current; const next = rows[(at + offset + rows.length) % rows.length];
    if (next && next !== owner.activeElement) { next.focus(); }
   } else if (event.key === 'Tab' && scope.contains(owner.activeElement)) { event.preventDefault(); close(); }
  };
  const pointerdown = event => { if (!scope.contains(event.target) && !button.current?.contains(event.target)) { close(); } };

  const dismiss = () => close();
  owner.addEventListener('keydown', keydown, true); owner.addEventListener('pointerdown', pointerdown, true); view?.addEventListener('blur', dismiss);
  const id = view?.requestAnimationFrame(() => { if (!scope.contains(owner.activeElement)) { setTimeout(() => { if (scope.isConnected && !scope.contains(owner.activeElement)) { scope.querySelector('[role="menuitem"][tabindex="0"]')?.focus(); } }, 0); } });
  return () => { if (id !== undefined) { view?.cancelAnimationFrame(id); } owner.removeEventListener('keydown', keydown, true); owner.removeEventListener('pointerdown', pointerdown, true); view?.removeEventListener('blur', dismiss); };
 }, [open, close]);
 useEffect(() => { if (!snap.popup) { setError(''); } }, [snap.popup, lineageSessionId]);
 useEffect(() => { ensureStyle(); if (open && snap.team) { source.refresh().catch(reason => { if (source.getSnapshot().popup) { setError(String(reason?.message || reason)); } }); } }, [open, snap.team?.teamId, source]);

 if (!snap.team) { return null; }
 const team = snap.team; const teamId = team.teamId;
 const rows = [{ id: team.captain, name: team.name, isCaptain: true, ready: true, activity: 'idle' }, ...team.members.map(member => ({ ...member, isCaptain: false }))];
 const openMember = row => { if (!row || !row.ready || row.id === sessionId || busy) { return; } const token = ++requestRef.current; setBusy(true); setError(''); source.open({ parent: team.captain, child: row.id }).then(() => { if (requestRef.current === token) { setBusy(false); close(); } }, reason => { if (requestRef.current === token) { setBusy(false); setError(String(reason?.message || reason)); } }); };
 const trigger = event => { if (event.type === 'keydown' && event.key === 'Escape') { event.preventDefault(); close(); return; } if (event.type === 'keydown' && event.key !== 'ArrowDown') { return; } if (open) { return; } if (event.type === 'keydown') { event.preventDefault(); } ensureStyle(); source.publish({ key: teamId + ':' + team.captain, team: teamId, item: 'team' }); };
 return <div data-agent-team-lineage={teamId}>
  <button ref={button} type="button" className="agent-team-trigger" data-agent-team-trigger="" aria-label={'切换团队成员：' + team.name} aria-haspopup="menu" aria-controls={open ? 'agent-team-members' : undefined} aria-expanded={snap.popup?.team === teamId} onClick={trigger} onKeyDown={trigger}><span>{team.name}</span><span aria-hidden="true">⌄</span></button>
  {open ? createPortal(<div ref={root} className="agent-team-popover" data-agent-team-switcher="" data-agent-team-key={teamId + ':' + team.captain} role="menu" aria-label="团队成员" id="agent-team-members">
   {snap.teams.length > 1 && team.captain === snap.owner ? <div className="t-groups" role="group" aria-label="选择团队" onClick={event => { event.stopPropagation(); }}>{snap.teams.map(item => <button key={item.teamId} type="button" aria-pressed={item.teamId === teamId} onClick={event => { event.stopPropagation(); source.publish({ key: item.teamId + ':' + team.captain, team: item.teamId, item: 'team' }); }}>{item.name}</button>)}</div> : null}
   {snap.popup?.item !== 'team' && (snap.popup?.team !== teamId || snap.popup?.roster !== rows.length || snap.popup?.stale) ? <div className="t-caption" role="status">正在刷新团队成员…</div> : null}
   {rows.map(row => <button key={row.id} type="button" role="menuitem" tabIndex={row.id === (snap.popup?.item === 'team' ? team.captain : snap.popup?.item) ? 0 : -1} className="agent-team-member" aria-disabled={busy || row.id === sessionId || !row.ready ? 'true' : undefined} aria-current={row.id === sessionId ? 'true' : undefined} data-agent-member={row.id} data-agent-working={row.activity === 'working' && row.ready ? 'true' : 'false'} onClick={event => { event.preventDefault(); event.stopPropagation(); if (row.id === sessionId || busy) { return; } if (!row.ready) { setError('该成员尚未就绪，无法打开会话。'); return; } openMember(row); }}><span className="t-dot" aria-hidden="true"/><span className="t-name">{row.name}</span>{row.role ? <span className="t-role">{row.role}</span> : null}{!row.isCaptain && (row.id === sessionId || row.role || !row.ready) ? <span className="t-status">{row.id === sessionId ? '当前' : !row.ready ? '暂不可切换' : row.role}</span> : null}</button>)}
   {error ? <div className="t-error" role="alert">{error}</div> : null}
  </div>, document.body) : null}
 </div>;
}
function place(surface, anchor) {
 if (!surface || !anchor?.getBoundingClientRect) { return; }
 const rect = anchor.getBoundingClientRect(); const width = surface.offsetWidth || 292; const height = surface.offsetHeight || 320;
 const x = Math.max(8, Math.min(rect.left, Math.max(8, window.innerWidth - width - 8)));
 const y = Math.max(8, Math.min(rect.bottom + 5, Math.max(8, window.innerHeight - height - 8)));
 surface.style.left = Math.round(x) + 'px'; surface.style.top = Math.round(y) + 'px';
}