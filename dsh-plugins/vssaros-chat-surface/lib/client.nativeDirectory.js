window.__ModuleLoader__.load({ id: "@vssaros/dsh-chat-surface", chunk: "client.nativeDirectory.js", factory(require) { var module = { exports: {} }; var exports = module.exports;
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

// dsh-plugins/vssaros-chat-surface/src/nativeDirectory.js
var nativeDirectory_exports = {};
__export(nativeDirectory_exports, {
  installDirectoryPolicy: () => installDirectoryPolicy,
  isDirectoryCardVisible: () => isDirectoryCardVisible
});
module.exports = __toCommonJS(nativeDirectory_exports);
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
function installDirectoryPolicy(ctx) {
  const applyPolicy = ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section",
    id: "vssaros-sidecard-directory-policy",
    order: 240,
    inject: () => ({ isDirectoryEntryVisible: (card) => isDirectoryCardVisible(card) })
  }, () => null));
  return ctx.effect(() => {
    const visible = (card) => isDirectoryCardVisible(card);
    const disposeRoute = typeof ctx.provide === "function" ? ctx.provide("vssarosDirectoryPolicy", { isDirectoryEntryVisible: visible }) : void 0;
    return () => {
      if (typeof disposeRoute === "function") {
        disposeRoute();
      }
      applyPolicy();
    };
  });
}

return module.exports; } });
