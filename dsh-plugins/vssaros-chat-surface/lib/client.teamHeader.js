window.__ModuleLoader__.load({ id: "@vssaros/dsh-chat-surface", chunk: "client.teamHeader.js", factory(require) { var module = { exports: {} }; var exports = module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// dsh-plugins/vssaros-chat-surface/src/teamHeader.js
var teamHeader_exports = {};
__export(teamHeader_exports, {
  ACTIONS_SLOT: () => ACTIONS_SLOT,
  TEAM_LINEAGE_PROVIDER: () => TEAM_LINEAGE_PROVIDER,
  TeamLineageButton: () => TeamLineageButton,
  __teamHeaderIsDirectoryVisible: () => __teamHeaderIsDirectoryVisible,
  createTeamHeaderModel: () => createTeamHeaderModel,
  installTeamHeader: () => installTeamHeader
});
module.exports = __toCommonJS(teamHeader_exports);
var import_react = require("react");
var import_react_dom = require("react-dom");

// dsh-plugins/vssaros-chat-surface/src/nativeDirectory.js
var WORKBENCH_PROVIDER_PREFIX = "dsh-better-sidebar:";
var WORKBENCH_TAB_IDS = /* @__PURE__ */ new Set([
  "vssaros-wb-kb",
  "vssaros-wb-memory-tab",
  "vssaros-wb-marketplace",
  "vssaros-wb-dashboard",
  "vssaros-wb-sessions",
  "vssaros-wb-session-tiles",
  "vssaros-wb-codebase",
  "vssaros-wb-media"
]);
var DIRECTORY_CARDS = /* @__PURE__ */ new Set([
  "dsh-better-sidebar:files::files",
  "dsh-better-sidebar:editor::editor",
  "dsh-better-sidebar:git::git",
  "dsh-better-sidebar:subagent::subagent",
  "dsh-better-sidebar:sidechat::sidechat",
  "@deepseek-ai/dsh-client-ui-sidebar-files::workspace",
  "@deepseek-ai/dsh-client-ui-sidebar-terminal::new",
  "@deepseek-ai/dsh-client-ui-sidebar-browser::new"
]);
function isDirectoryCardVisible(entry) {
  if (entry === null || typeof entry !== "object") {
    return true;
  }
  const providerId = String(entry.providerId ?? "");
  const entryId = String(entry.entryId ?? "");
  if (DIRECTORY_CARDS.has(providerId + "::" + entryId)) {
    return true;
  }
  return WORKBENCH_TAB_IDS.has(entryId) && providerId === entry.providerId && providerId === WORKBENCH_PROVIDER_PREFIX + entry.kind && entryId === entry.kind && entry.kind !== "vssaros-wb-guide" && entry.isContributedDirectoryCard === true;
}

// dsh-plugins/vssaros-chat-surface/src/teamHeader.js
var import_jsx_runtime = require("react/jsx-runtime");
var TEAM_LINEAGE_PROVIDER = "agent-teams-lineage";
var ACTIONS_SLOT = "conversation.session.header.actions";
function ensureStyle() {
  if (typeof document === "undefined") {
    return;
  }
  const id = "vssaros-team-header-css";
  if (document.getElementById(id)) {
    return;
  }
  const css = [
    "[data-agent-team-lineage] { display:inline-flex; min-width:0; align-items:center; max-width:190px; }",
    "[data-agent-team-trigger] { border:0; background:transparent; color:inherit; display:inline-flex; align-items:center; gap:5px; min-width:0; max-width:100%; border-radius:6px; padding:4px 6px; font:inherit; cursor:pointer; }",
    "[data-agent-team-trigger]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12)); }",
    "[data-agent-team-trigger] > span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
    "[data-agent-team-switcher] { position:fixed; z-index:9000; box-sizing:border-box; width:292px; max-width:calc(100vw - 16px); max-height:min(60vh,430px); overflow:auto; padding:6px; border:1px solid var(--dsw-alias-border-glass, var(--dsw-alias-border-l2, rgba(128,128,128,.28))); border-radius:14px; background:var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, #252525)); color:var(--dsw-alias-label-primary, #eee); box-shadow:0 14px 34px rgba(0,0,0,.22); font:inherit; -webkit-app-region:no-drag; }",
    "[data-agent-team-switcher] [role=menuitem], [data-agent-team-switcher] [role=group] button { display:flex; align-items:center; width:100%; min-height:32px; gap:8px; border:0; padding:6px 8px; border-radius:8px; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }",
    "[data-agent-team-switcher] [role=menuitem]:hover, [data-agent-team-switcher] [role=menuitem]:focus-visible, [data-agent-team-switcher] [role=group] button:focus-visible { background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.15)); outline:none; }",
    "[data-agent-team-switcher] [aria-disabled=true] { opacity:.48; cursor:default; }",
    "[data-agent-team-switcher] [data-agent-working=true] .t-dot { background:var(--dsw-alias-state-success-primary, #38a169); }",
    ".t-dot { width:6px; height:6px; flex:none; border-radius:50%; background:var(--dsw-alias-state-success-primary,#38a169); }",
    ".t-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .t-role,.t-status,.t-caption,.t-error { color:var(--dsw-alias-label-secondary,inherit); font-size:11px; white-space:nowrap; }",
    ".t-groups { border-bottom:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18)); margin-bottom:4px; padding-bottom:4px; }",
    ".t-caption,.t-error { display:block; padding:6px 8px; } .t-error { color:var(--dsw-alias-state-error-primary, #dc6b6b); white-space:normal; }"
  ].join("\n");
  const node = document.createElement("style");
  node.id = id;
  node.dataset.vssarosTeamHeaderStyle = "1";
  node.textContent = css;
  document.head.appendChild(node);
}
var __teamHeaderIsDirectoryVisible = (card) => isDirectoryCardVisible(card);
function createTeamHeaderModel(activity) {
  let source;
  let popup;
  let generation = 0;
  let snapshot = { owner: void 0, teams: [], team: void 0, popup: void 0, loading: true };
  const listeners = /* @__PURE__ */ new Set();
  const changed = () => {
    const raw = activity.getSnapshot();
    const teams = (raw.teams || []).map((row) => ({ teamId: row.teamId, name: row.name || row.teamName || row.teamId, captain: row.captainSessionId, phase: row.phase, archived: !!row.archived, members: (row.members || []).filter((member) => typeof member?.id === "string" && member.status !== "removed" && member.stopping !== true).map((member) => ({ ...member, ready: row.phase !== "staged" && member.activity !== "unstarted" && member.spawnError === void 0 })) }));
    const owner = typeof source?.owner === "function" ? source.owner() : raw.owner;
    const list = teams.filter((team2) => team2.captain === owner);
    const team = list.find((team2) => team2.teamId === (popup?.team || list[0]?.teamId)) || null;
    snapshot = Object.freeze({ owner, teams: Object.freeze(list), team: team && Object.freeze(team), popup: popup && Object.freeze({ ...popup }), loading: raw.updatedAt === void 0 || raw.updatedAt === null });
    for (const listener of [...listeners]) {
      listener();
    }
  };
  let detachSessions = () => {
  };
  const currentSnapshot = () => {
    if (source && typeof source.getSnapshot === "function") {
      changed();
    }
    return snapshot;
  };
  const detachStore = activity.subscribe(changed) || (() => {
  });
  const model = {
    getSnapshot() {
      if (source?.getSnapshot) {
        const next = source.getSnapshot();
        if (next.owner !== snapshot.owner) {
          changed();
        }
      }
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(next) {
      generation++;
      popup = next ? { ...next } : void 0;
      changed();
    },
    close() {
      model.publish(void 0);
    },
    async refresh() {
      try {
        await source?.refresh();
      } catch (reason) {
        if (source) {
          changed();
        }
        throw reason;
      } finally {
        if (source) {
          changed();
        }
      }
    },
    async open(route) {
      await source.open(route);
    },
    attach(next) {
      source?.close?.();
      detachSessions();
      source = next;
      detachSessions = source.subscribe?.(changed) || (() => {
      });
      popup = void 0;
      changed();
      return () => {
        source?.close?.();
        detachSessions();
        detachStore();
        source = void 0;
        popup = void 0;
        changed();
      };
    }
  };
  return model;
}
function installTeamHeader(ctx, model) {
  return ctx.effect(() => {
    const slots = ctx.slots;
    const effect = slots.inject(ACTIONS_SLOT, () => slots.register({ name: ACTIONS_SLOT, id: "agent-teams-lineage", order: 65, inject: () => ({ source: model }) }, TeamLineageButton));
    return () => {
      effect();
      model.close();
    };
  }, "agent teams: header team switcher");
}
function TeamLineageButton({ sessionId, useSession, source }) {
  const snap = (0, import_react.useSyncExternalStore)(source.subscribe, source.getSnapshot);
  const session = useSession((value) => value);
  const requestRef = (0, import_react.useRef)(0);
  const root = (0, import_react.useRef)(null);
  const button = (0, import_react.useRef)(null);
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [error, setError] = (0, import_react.useState)("");
  const open = !!snap.popup;
  const close = (0, import_react.useCallback)(() => {
    requestRef.current++;
    source.close();
    setBusy(false);
    setError("");
    button.current?.focus();
  }, [source]);
  const lineageSessionId = sessionId;
  const refresh = (0, import_react.useCallback)(() => {
    ensureStyle();
    source.refresh().catch((reason) => setError(String(reason?.message || reason)));
  }, [source]);
  (0, import_react.useEffect)(() => {
    if (!snap.team) {
      refresh();
    }
  }, [refresh, snap.team]);
  (0, import_react.useEffect)(() => {
    if (!open) {
      return void 0;
    }
    const scope = root.current;
    if (!scope) {
      return void 0;
    }
    const owner = scope.ownerDocument;
    const view = owner.defaultView;
    const keydown = (event) => {
      if (event.key === "Escape" && (scope.contains(owner.activeElement) || owner.activeElement === button.current || owner.activeElement === owner.body)) {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && scope.contains(owner.activeElement)) {
        const rows2 = [...scope.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"]):not([aria-current="true"])')];
        if (!rows2.length) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const offset = event.key === "ArrowDown" ? 1 : -1;
        const current = rows2.indexOf(owner.activeElement);
        const at = current < 0 ? offset > 0 ? -1 : 0 : current;
        const next = rows2[(at + offset + rows2.length) % rows2.length];
        if (next && next !== owner.activeElement) {
          next.focus();
        }
      } else if (event.key === "Tab" && scope.contains(owner.activeElement)) {
        event.preventDefault();
        close();
      }
    };
    const pointerdown = (event) => {
      if (!scope.contains(event.target) && !button.current?.contains(event.target)) {
        close();
      }
    };
    const dismiss = () => close();
    owner.addEventListener("keydown", keydown, true);
    owner.addEventListener("pointerdown", pointerdown, true);
    view?.addEventListener("blur", dismiss);
    const id = view?.requestAnimationFrame(() => {
      if (!scope.contains(owner.activeElement)) {
        setTimeout(() => {
          if (scope.isConnected && !scope.contains(owner.activeElement)) {
            scope.querySelector('[role="menuitem"][tabindex="0"]')?.focus();
          }
        }, 0);
      }
    });
    return () => {
      if (id !== void 0) {
        view?.cancelAnimationFrame(id);
      }
      owner.removeEventListener("keydown", keydown, true);
      owner.removeEventListener("pointerdown", pointerdown, true);
      view?.removeEventListener("blur", dismiss);
    };
  }, [open, close]);
  (0, import_react.useEffect)(() => {
    if (!snap.popup) {
      setError("");
    }
  }, [snap.popup, lineageSessionId]);
  (0, import_react.useEffect)(() => {
    ensureStyle();
    if (open && snap.team) {
      source.refresh().catch((reason) => {
        if (source.getSnapshot().popup) {
          setError(String(reason?.message || reason));
        }
      });
    }
  }, [open, snap.team?.teamId, source]);
  if (!snap.team) {
    return null;
  }
  const team = snap.team;
  const teamId = team.teamId;
  const rows = [{ id: team.captain, name: team.name, isCaptain: true, ready: true, activity: "idle" }, ...team.members.map((member) => ({ ...member, isCaptain: false }))];
  const openMember = (row) => {
    if (!row || !row.ready || row.id === sessionId || busy) {
      return;
    }
    const token = ++requestRef.current;
    setBusy(true);
    setError("");
    source.open({ parent: team.captain, child: row.id }).then(() => {
      if (requestRef.current === token) {
        setBusy(false);
        close();
      }
    }, (reason) => {
      if (requestRef.current === token) {
        setBusy(false);
        setError(String(reason?.message || reason));
      }
    });
  };
  const trigger = (event) => {
    if (event.type === "keydown" && event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.type === "keydown" && event.key !== "ArrowDown") {
      return;
    }
    if (open) {
      return;
    }
    if (event.type === "keydown") {
      event.preventDefault();
    }
    ensureStyle();
    source.publish({ key: teamId + ":" + team.captain, team: teamId, item: "team" });
  };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { "data-agent-team-lineage": teamId, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { ref: button, type: "button", className: "agent-team-trigger", "data-agent-team-trigger": "", "aria-label": "\u5207\u6362\u56E2\u961F\u6210\u5458\uFF1A" + team.name, "aria-haspopup": "menu", "aria-controls": open ? "agent-team-members" : void 0, "aria-expanded": snap.popup?.team === teamId, onClick: trigger, onKeyDown: trigger, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: team.name }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { "aria-hidden": "true", children: "\u2304" })
    ] }),
    open ? (0, import_react_dom.createPortal)(/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { ref: root, className: "agent-team-popover", "data-agent-team-switcher": "", "data-agent-team-key": teamId + ":" + team.captain, role: "menu", "aria-label": "\u56E2\u961F\u6210\u5458", id: "agent-team-members", children: [
      snap.teams.length > 1 && team.captain === snap.owner ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "t-groups", role: "group", "aria-label": "\u9009\u62E9\u56E2\u961F", onClick: (event) => {
        event.stopPropagation();
      }, children: snap.teams.map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", "aria-pressed": item.teamId === teamId, onClick: (event) => {
        event.stopPropagation();
        source.publish({ key: item.teamId + ":" + team.captain, team: item.teamId, item: "team" });
      }, children: item.name }, item.teamId)) }) : null,
      snap.popup?.item !== "team" && (snap.popup?.team !== teamId || snap.popup?.roster !== rows.length || snap.popup?.stale) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "t-caption", role: "status", children: "\u6B63\u5728\u5237\u65B0\u56E2\u961F\u6210\u5458\u2026" }) : null,
      rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", role: "menuitem", tabIndex: row.id === (snap.popup?.item === "team" ? team.captain : snap.popup?.item) ? 0 : -1, className: "agent-team-member", "aria-disabled": busy || row.id === sessionId || !row.ready ? "true" : void 0, "aria-current": row.id === sessionId ? "true" : void 0, "data-agent-member": row.id, "data-agent-working": row.activity === "working" && row.ready ? "true" : "false", onClick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (row.id === sessionId || busy) {
          return;
        }
        if (!row.ready) {
          setError("\u8BE5\u6210\u5458\u5C1A\u672A\u5C31\u7EEA\uFF0C\u65E0\u6CD5\u6253\u5F00\u4F1A\u8BDD\u3002");
          return;
        }
        openMember(row);
      }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "t-dot", "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "t-name", children: row.name }),
        row.role ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "t-role", children: row.role }) : null,
        !row.isCaptain && (row.id === sessionId || row.role || !row.ready) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "t-status", children: row.id === sessionId ? "\u5F53\u524D" : !row.ready ? "\u6682\u4E0D\u53EF\u5207\u6362" : row.role }) : null
      ] }, row.id)),
      error ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "t-error", role: "alert", children: error }) : null
    ] }), document.body) : null
  ] });
}

return module.exports; } });
