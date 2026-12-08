# VsSaros 完全权限自动审批 Implementation Plan

> **For Hermes:** Use the host approval seam, not individual tool allowlists.

**Goal:** Make DSH tool approvals automatic while a VsSaros chat displays Full access (including Windows fallback).

**Architecture:** Preserve the existing permission tuples for replay, including the upstream no-prompt rejection policy. During a request, read the authoritative session preset and enable automatic answers only with VsSaros managed configuration. Leave explicit answerers in front of the existing Remote-to-chat forwarding seam; otherwise settle automatically before opening a card. Record automatic grants separately from manual ones without changing the result vocabulary.

**Tech Stack:** Electron, TypeScript, DSH 0.2.3-alpha.4, Cordis, Node test runner.

---

### 1. Reproduce using the shipped Host modules

- Create `build/saros/patch-dsh-full-access-approval.test.mjs`. Drive the real approval module and Remote forwarding code with isolated session, projections and transport fixtures. Assert that full access sends no browser request, still logs a grant, a network-free image tool runs, and workspace mode/explicit denial/cancellation continue to work. A first run against the unmodified runtime must fail on the expected result.

### 2. Implement conditioned Host behavior

- Add `build/saros/patch-dsh-full-access-approval.mjs`. Version-check each reviewed package and exact patch anchor; validate all replacements before writing, and make repeated application safe. Preserve resolver behavior and record the deterministic grant origin; do not accept the auto marker from tool arguments. Update the full-access confirmation description for the shipped client.
- Wire the patch in `build/prepack-dsh-runtime.mjs` on both fresh and reused runtime paths; update the corresponding fixture in `build/saros/pack-optimization.test.mjs`. Keep the bridge run allowlist ahead of the browser forwarder.
- Enable at the bundled Host launch in `src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts`, leaving the existing normal and fallback permission tuples intact. Update comments and runtime diagnostics to reflect the new behavior.

### 3. Verify and report

- Run `npm run compile-check-ts-native`, `npm run valid-layers-check`, and `node --test build/saros/patch-dsh-full-access-approval.test.mjs build/saros/pack-optimization.test.mjs`. Run the relevant LightAI/bridge guards and validate the two runtime install paths.
- Audit native and delegated calls, Windows fallback, plain questions, transport, historical sessions and switch-away. Don’t send a real paid request, restart an active profile, or publish. Update the project record with measured outcomes only.
