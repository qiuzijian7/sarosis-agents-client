# vssaros-folio Implementation Plan

**Goal:** 在独立 Git 工作树交付随包内置插件，使 VsSaros 右栏无需启动 Unreal Editor 便能创建、编辑、预览并调整 Folio UI。

**Architecture:** `dsh-plugins/vssaros-folio` 的 Host 半边提供有界文件与渲染器资产路由；客户端半边向 Better Sidebar 注册右栏页签，页签内以独立 iframe 加载 AIDemo 项目自带 `folio_engine.js/.wasm`，布局调整经文本位置映射回写 RML 草稿并显式保存。

**Tasks:** 1) 包清单与四处伴生接线；2) 路径围栏、文档模板与 Host 路由；3) 右栏编辑界面与 iframe 桥；4) RML 布局写回；5) 定向回归及构建守卫；6) Dev 真机验收。

**Verification:** 五项 `node --check` 与九项定向 `node --test` 已通过；改前 `compile-check-ts-native` 通过，改后受隔离工作树缺 node_modules 限制未通过（缺 tsgo/@types，非源码报错）；Dev 真机验收待执行。

## Dev 验收状态（2026-12-10）

- 已通过官方 `dsh plugin add` 把 `@vssaros/dsh-folio` 装入 Dev 专用 profile；`dsh.profile.bundles` 与 `node_modules` 均已核实。
- 运行中的 Host 仍需在 Dev 内执行「重启 Host」（或下次启动）才加载新 bundle；当前 `/x/folio/api/project` 为 404，故右栏 UI 端到端操作未完成。
- 改前 `compile-check-ts-native` 通过；改后受隔离工作树缺 `tsgo`/`@types` 依赖限制未通过，缺依赖为主，未观察到本次改动的源码类型错误。
- 五项 `node --check` 与九项定向 `node --test` 通过，覆盖路径围栏、WASM 路径、模板、RML 写回、项目发现、引擎资源、新建不覆盖、mtime 冲突保护。
- 本机另一测试任务在 18:32 启动了 UnrealEditor（命令行带 `T010-G4-Visible.log`），不是 Folio 插件启动；因此当前进程状态不能作为「未启动 UE」的正面证据。
- 自动操作已用于观察 Dev 窗口、CDP 页面与键盘路径；未重启共享 Dev 应用，也未关闭其它任务的 UnrealEditor。
