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

## Dev 真机验收结果（2026-12-10 20:10）

- 通过 `__DSH_BOOT__` 确认 `@vssaros/dsh-folio` 客户端 entry 已进入 application batch；`dsh-plugin-deploy --changed` 负责刷新 Dev/prod profile 的客户端 rev。
- 右栏「Folio」页签已在 VsSaros Dev 中打开，含文档选择、新建、保存、缩放、RML 源码、inspector 与预览 iframe；截图见 `docs/folio-dev-acceptance.png`。
- Dev 页面认证上下文下 `/x/folio/api/project` 返回 AIDemo 项目与 3 个 RML；`/api/engine` 返回项目自带 Folio WASM 脚本；`/api/assets` 返回 117 个资源；新建、读取、编辑保存、重开、同名 409 均实测通过。
- iframe 中 `createFolioEngine` 为函数、canvas 为 1280×720、无错误状态；nonce 与父子消息桥一致。真实 WASM 渲染器来自 AIDemo 的 `Plugins/Folio/Tools/studio/engine/dist`。
- 右栏源码编辑把 `Start` 改为 `Start Layout`，保存按钮点亮后点击保存，状态栏显示「已保存到 UI/screens/folio-dev-acceptance.rml」，磁盘文件已核对含 `Start Layout`。
- 重新启动后的 Dev 中，唯一 UnrealEditor 进程仍是 19:13 外部任务启动的实例；Folio API、右栏、WASM 渲染、编辑保存全过程没有启动新的 UE 进程。
- 五项 `node --check` 与九项定向 `node --test` 在最终代码上重跑通过；截图与进程证据均已留档。

## Folio Studio 编辑器复刻（2026-12-10 22:00）

- 目标真源为 `G:/CustomWorkspaces/AIProjects/Folio/Tools/studio`（Folio Studio 2.1.0）的 `App.tsx`、`dock.ts`、`styles.css` 与 `panels/*`；读取确认其顶部栏、Dockview 面板布局、深色主题、文件页签和底部提示栏。
- 右栏客户端已复刻主要布局：TopBar（Folio Studio / 项目 / Saved / Edit-Play / 状态 / v2.1.0）、左侧 Files/Library、中央 Canvas/Docs、下方 Code/Problems/Activity/Screen Reader/Terminal、右侧 Outline/Properties/Data、底部 Hint/Messages；沿用目标编辑器的配色、28px 页签和分组尺寸。
- 保留真实 AIDemo Folio WASM 渲染器、RML 源码编辑、保存、mtime 冲突保护和布局消息桥；Outline 会显示渲染树，Properties 显示选中元素属性，Problems 显示诊断。
- 右栏可能被同时挂到多个槽位，新增全局单例包装：只渲染一份主编辑器与一个 iframe，重复槽位显示占位。
- Dev 真机核对：chunk rev `33d097db6c6d`；1 个 designer、1 个 iframe、12 个页签、源码 724 字符、Outline 4 行；WASM canvas 1280×720 且 `createFolioEngine` 为函数；源码 `Start Layout → Start Studio` 后保存按钮点亮并成功写回。截图见 `docs/folio-studio-replica.png`。
- 9 项定向回归与 `node --check` 通过；本轮未跑 `compile-check-ts-native`/`valid-layers-check`（仅改 CommonJS 客户端 chunk，隔离工作树工具链仍缺依赖）。

## Canvas 全屏显示（2026-12-11）

- 顶栏新增 `⛶ Fullscreen` 按钮；进入后用 `position:fixed; inset:0` 覆盖层只显示 Canvas 与 Edit/Play 控件，提供 `⤡ Exit Fullscreen` 退出。
- 全屏时 Canvas iframe 仍只有 1 个，普通布局的 Canvas 位置显示占位；退出后恢复完整 Studio 布局。
- iframe 新增 `fullscreen` 消息，按视口尺寸等比缩放 surface；父页在进入/退出及 iframe ready 后补发缩放状态。
- Dev 真机核对：chunk rev `c5be3a009aca`；全屏层、退出按钮、1 个 iframe、1280×720 WASM canvas 与 `createFolioEngine` 均正常；退出后 preview 恢复。截图 `docs/folio-canvas-fullscreen.png`。
- 9 项定向回归与 `node --check` 通过；本轮未跑 compile-check-ts-native/valid-layers-check。

## 打包安装与功能测试（2026-12-11）

- 在插件目录内执行 `pnpm pack`，产出 `.dist/vssaros-dsh-folio-0.1.0.tgz`（23010 字节，8 个文件：package.json、README.md、cordis.patch.yml、5 个 lib/*.js）。首次误在工作树根打包的 97MB 仓库包已删除，`.gitignore` 增加 `.dist/`。
- 用官方 `dsh plugin --profile vssaros add file:<tgz>` 安装到 Dev profile；依赖由源码目录切换为 tarball，`dsh.profile.bundles` 保留 `@vssaros/dsh-folio`。7/8 已装文件与源码 SHA256 一致，package.json 仅 pnpm 缩进规范化、语义一致。
- 重启 Dev 后 chunk rev `ce15851520be`，启动清单含 Folio entry；右栏 12 个页签、1 个 iframe、AIDemo `/x/folio/api/project` 正常。
- 真机交互：WASM canvas 1280×720 且 `createFolioEngine` 可用；源码 `Start Studio → Packed Test` 后保存按钮点亮并写回磁盘（文件已核对含 `Packed Test`）；Play 切换生效；全屏进入/退出后 iframe 始终 1 个；测试期间无 UnrealEditor 进程。
- 截图 `docs/folio-pack-install-test.png`。

## 全屏留白修复（2026-12-11）

- 用户截图反馈全屏时右侧/下方有空白。实测根因：iframe 固定 1300×740、WASM canvas 固定 1280×720，覆盖层为 2560×1358；`client.js` 内联的 frame 模块早先被截断，与 `frame.html.js` 不同步，`viewport`/`fullscreen` 消息未生效。
- 修复：iframe 全屏时用 `100vw × calc(100vh - 38px)` 铺满；父页在 ping/ready/open 后发送 `viewport`（含实际 iframe 高度）；iframe 用 `engine.resize(w,h)` 让 WASM 直接以视口尺寸渲染，取消 CSS 缩放；全屏层、包裹层、iframe body、canvas 背景统一 `#161616`；重新完整内联最新 frame 模块到 client.js；修复 `S.frame` 引用 `ui` 的 TDZ 崩溃与 ping 时重发 boot。
- Dev 真机最终实测：canvas 2560×1320，surface 无 transform/偏移，body 背景 rgb(22,22,22)，`createFolioEngine` 正常；截图 `docs/folio-canvas-fullscreen.png` 中全屏画布铺满视口，无右侧/下方异色留白。
- 9 项定向回归与 node --check 通过；pre-commit 钩子照例自动更新版本号。
