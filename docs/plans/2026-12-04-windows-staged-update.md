# Windows Staged App Update Implementation Plan

> Use disjoint implementation tasks and review their assembled changes in the isolated worktree.

**Goal:** Keep VsSaros and DSH usable until the user clicks “重启生效” on a fully staged update.
**Architecture:** Existing Inno flat staging directory; version-info capability tied to installer bytes, per-attempt ready/commit files, independent restart command; no layout migration.
**Tech Stack:** TypeScript/Electron, Inno Setup, Windows PowerShell, Node/jsdom.

### 1. Installer-side protocol
Modify build/win32/code.iss and extend build/saros/updater-lock.test.mjs. Supported installer PE FileDescription ends with ` (VsSaros-Staged-Update-v1)`. On /stageupdate="<base>", require /update and owner PID. Installer publishes <base>.ready with ASCII "ready" only after staging, acknowledges `<base>.restart` with ASCII `restart` by holding the launch mutex and writing `<base>.armed` with ASCII `armed`; accepts `<base>.commit` with ASCII `commit` only after the owner exits. Veto removes the restart request and releases that mutex without discarding the staged package. Never enter replacement without commit; cancellation/session end always wins. Legacy invocation stays compatible. Test installer gate before process/lock waits and replacement, unchanged foreground setup, no stop on stage.

### 2. Client capability and lifecycle
Modify src/vs/platform/update/electron-main/{updateService.win32,updateInstallHooks}.ts and dshHarnessChannel.ts. Verify all cached Saros user packages against feed SHA-256, then inspect PE Comments without executing them; fail closed with manual-install feedback. Generate unique transaction base, track native child, observe only its ready receipt; process failure cannot advance. Normal relaunch must not commit it. Restart alone drives the existing activity/ownership safety check. After preflight and successful lifecycle quit, write commit; on veto/no commit run explicit cleanup and restore the original Host runtime if this attempt stopped it. Test no suspension until manual restart, explicit commit only, veto/rejected prep, missing capabilities, stale progress and normal exit.

### 3. Card and bridge
Modify src/vs/sessions/contrib/dshHarness/{common/dshDesktopUpdate.ts,common/dshPageBridgeProtocol.ts,electron-main/dshDesktopUpdateController.ts,electron-main/dshHarnessChannel.ts,electron-main/dshViewHost.ts} as needed and dsh-plugins/vssaros-chat-surface/lib/client.appUpdate.js. Optional app.restartReady and app.busy maintain legacy client compatibility; desktop publishes explicit boolean and installing/verifying. Separate confirmed restart and start commands at the native boundary. Add tests for progress/ready/restart and stale clicks; preserve Fx workspace features.

### 4. Integration
Run npm run compile-check-ts-native before tests, scripts/test.bat for affected suites, node --test build/saros/updater-lock.test.mjs and targeted plugin tests, node build/saros/check-chat-surface-chunks.mjs and npm run valid-layers-check. Use isolated installer/launcher fixtures, not current installation; report all unverified native/UI capabilities honestly. Review final diff and packaging guard.
