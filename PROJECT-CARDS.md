<!-- deep-ptc:project-cards v1 next=R20,F5,Q1,T6 -->
# Project cards

> Maintained by Deep PTC in DeepSeek Harness: edit in a Deep PTC conversation, view 特点卡片 / Project cards.
> User-approved settings guide this project. Features and requirements are records that can be checked and corrected.

## 协作与验证工作流
<!-- card id=c1 kind=setting category=workflow rev=1 updated=2026-12-02T08:49:25.140Z -->

- **R1** 改动前先读相关 F/Q 记录并确认要保留的既有行为；改完跑相关测试与守卫再收尾。
- **R2** 单测走 scripts/test.sh（Windows 用 scripts/test.bat），集成测试走 scripts/test-integration.*；测试加进对应 suite，沿用既有 describe/test 模式。
- **R3** 每轮收尾按 vssaros-memory 约定：重要项目事实先查重再写 target=key；用 dtodo list 检查到期未完成项并在回复末尾提醒用户。
- **R4** 结论只报实测：未跑的检查标『未验证』，静态检查不算端到端通过；失败的工具如实列出，不臆测根因。


## 编码与命名约定（src/vs 内核）
<!-- card id=src-vs kind=setting category=conventions rev=1 updated=2026-12-02T08:51:58.362Z -->

- **R5** src/vs 内核代码缩进用 Tab（不用空格）；每个文件保留 Microsoft 版权头。
- **R6** 命名：类型与枚举值用 PascalCase；函数、方法、属性、局部变量用 camelCase；尽量用完整单词。
- **R7** 面向用户且需本地化的字符串用双引号并经 vs/nls 外置，禁止字符串拼接（用 {0} 占位）；其余字符串用单引号。
- **R8** 优先 async/await 而非 Promise.then；顶层用 `export function x()` 而非 `export const x = () =>`；循环与条件体一律加花括号。
- **R9** 不导出非跨组件共享的 type/function；不向全局命名空间新增类型或值；非绝对必要不用 any/unknown。


## 不得违反的约束
<!-- card id=c2 kind=setting category=constraints rev=1 updated=2026-12-02T08:55:21.370Z -->

- **R10** 不得让 src/vs/workbench 反向依赖 src/vs/sessions（分层单向）。
- **R11** 不得用 IEditorGroupsService.activeGroup.openEditor 打开编辑器，统一使用 IEditorService。
- **R12** 不得借用其它组件的 storage key 去修改其状态；服务依赖只在构造函数声明，不得在其它位置通过 IInstantiationService 获取。
- **R13** 不得用事件编排组件间控制流（事件仅用于广播状态变更与通知）；优先直接方法调用或服务交互。
- **R14** 不重复造轮子：新增逻辑前先查找并复用既有工具函数与模式；临时文件、脚本、helper 用完即清理。


## 技术栈与构建校验
<!-- card id=c3 kind=setting category=stack rev=1 updated=2026-12-02T08:58:38.452Z -->

- **R15** 本仓库是 VS Code 定制版 VsSaros（Electron + TypeScript）；源码分层为 src/vs/base → platform → editor → workbench → sessions，其中 sessions 可依赖 workbench，workbench 不得反向依赖 sessions。
- **R16** 修改 src/ 下 TypeScript 前后用 `npm run compile-check-ts-native` 做类型检查；禁止用 `npm run compile` 编译后再跑测试。
- **R17** 编译/类型错误未清零前，不跑任何测试、不宣告改动完成。
- **R18** 改动 extensions/ 内置扩展时用 `npm run gulp compile-extensions` 一并校验；用 `npm run valid-layers-check` 校验分层合法性。
- **R19** 运行环境基线为 Node.js ≥ 22.18.10、Electron 39.8.7、TypeScript 6.0（见 README 徽章）。


## Implemented features / 已实现功能
<!-- card id=features kind=features rev=3 updated=2026-12-03T03:03:38.770Z -->

- **F1** 左侧栏「工作区」会话置顶：点锚点/右键置顶后，会话跨工作区聚合显示在列表顶部独立「置顶」分组，原工作区分组不再重复；取消置顶回到原分组。入口 lib/client.workspaces.js 的 partitionPinnedRows（渲染层）+ [data-vssaros-pinned-zone]；状态仍走 uiWorkspace.pinSession/unpinSession。验证：node --check、纯逻辑断言、jsdom DOM（置顶区出现/无重复）、check-chat-surface-chunks.mjs（exit 0）。
- **F2** 置顶显示不改数据层：buildSidebar / orderGroupSessions / canDrop 仍按「置顶恒在组首」产出模型（check-chat-surface-chunks.mjs ⑤-h 钉住），拖拽顺序表与页签角标口径不变；搜索态不抽离置顶区。
- **F3** 2026-12-03 按用户要求移除置顶分组里的说明文字（pinnedHint 中英文案 + 样式 + 渲染节点）；置顶区标题/计数/会话行/原工作区名标签/取消置顶提示均保留。验证：node --check（exit 0）、check-chat-surface-chunks.mjs（exit 0）、jsdom DOM（置顶区文本不含说明、会话 4 不重复）、partitionPinnedRows 与 orderGroupSessions 口径不变。
- **F4** F4 vssaros-ptc preset 的 PTC executor 改为官方同款 tool-executor-ptc（原废弃 tool-presentation 在 host ptc executor disabled 时执行器悬空）；生成器 preset-sync.mjs 新增 executorPlaneProblems 守卫并接入 check 主链，--write 同步 cordis.presets.yml。验证：node --check、preset-sync --write/check、守卫 4 类反向用例、离线复现 dshPresetPlane 三断言、plugin-overrides.test.mjs 与 4 个 check-* 守卫全绿；check-agent-tools 的 3 项基线失败与本次改动无关；虚拟 DSH 端到端未测。


## Completed tasks / 已完成任务
<!-- card id=tasks kind=tasks rev=5 updated=2026-12-03T03:39:00.543Z -->

- **T1** [done] 默认采用深度 PTC 模式（Deep PTC）作为工作方式，除非用户另有指示 (12/03)
- **T2** [done] 优化左侧栏「工作区」中的会话 item：点击会话项的锚点（置顶）按钮后，该会话要在工作区上显示，参考 Codex 的置顶 — 移除置顶分组说明文字（pinnedHint 中英文案/样式/渲染节点），置顶区标题、会话行、去重、搜索态与数据层口径保持不变；node --check、chunk 守卫、jsdom DOM 验证通过。 (12/03)
- **T3** [done] 分析打包 exe 运行 agent 时报错「The selected tool executor is unavaila — 定位报错定义(dsh-tools/src/executor.ts:99)与唯一抛点(index.ts:365 selectExecutor)，给出抛出条件、executor 装配链与打包版/开发版差异；端到端未复现、日志无抛出记录已如实标注 (12/03)
- **T4** [done] 按照上轮结论修复 TOOL_EXECUTOR_UNAVAILABLE 根因：给 vssaros-standard / v — 按 A 方案修复：vssaros-ptc 换官方 tool-executor-ptc、生成器加 executorPlaneProblems 守卫并 --write 同步；G3 四份 preset 差异矩阵 + G4 隐藏可行性结论（ptc 可 UI 隐藏、standard 不可、禁用/删文件破坏 Deep PTC 与 SuperAgent）均带 file:line 交付；验证全绿，未改动文件的基线 (12/03)
- **T5** [done] 精简 dsh-plugins/vssaros-chat-surface/lib/client.js 等项目文件里大量的「 — 精简 vssaros-chat-surface/lib 全部 .js 的迭代流水账注释：19 文件删 671 行纯 // 注释（日期/touch/动入口刷 rev），保留机制/契约/警告与 CLIENT_BUILD_STAMP；代码正文逐字相同、node --check 全过、chunk 守卫 exit 0、用户置顶改动保留；基线失败经备份原件对照确认与本次无关。 (12/03)
