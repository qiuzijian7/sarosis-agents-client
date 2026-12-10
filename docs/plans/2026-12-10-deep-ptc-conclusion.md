# Deep PTC 按需结论 Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** 让随附深度 PTC 仅按明确请求交付离线 HTML 结论和聊天缩略卡片。

**Architecture:** 通过 `lib/model.mjs` 的 persona 增补短触发规则；通过 `lib/bundled-skills.mjs` 注册按需交付 Skill。保留现有 `present`、`ui_card`、任务卡与 Skill 卡。

**Tech Stack:** Node.js ESM、Markdown Skill、现有 Harness 工具、Node 测试及隔离 Web。

1. 在 `dsh-plugins/test/deep-ptc-conclusion.test.mjs` 用真实预设派生和 Skill 注册断言按需规则、作用域、交付顺序及失败回退；执行 `node --test dsh-plugins/test/deep-ptc-conclusion.test.mjs`，预期因能力不存在而失败。
2. 在 `dsh-plugins/dsh-deep-ptc-mode/lib/model.mjs` 和 `lib/bundled-skills.mjs` 接线；新增 `lib/bundled-skills/conclusion-delivery.md`，并补齐 `lib/client.js` 的中英文 Skill 简介。再次执行上一步，预期通过。
3. 更新包版本、`VENDOR.md`、`README.zh.md` 和 `dshPluginPackages.test.ts` 的随附版本断言。先运行 `npm run compile-check-ts-native`；通过后运行两个 Deep PTC 测试和包文件守卫。
4. 在隔离环境用明确请求和普通问答验收，检查四节、SVG、引用、附件与缩略卡片；回归 F33、F35。检查差异并清理临时验证进程与文件；不安装当前宿主。
