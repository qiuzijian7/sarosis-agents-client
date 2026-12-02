<!-- deep-ptc:project-cards v1 next=R20,F3,Q1 -->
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
<!-- card id=features kind=features rev=1 updated=2026-12-02T09:16:21.791Z -->

- **F1** 左侧栏「工作区」会话置顶：点锚点/右键置顶后，会话跨工作区聚合显示在列表顶部独立「置顶」分组，原工作区分组不再重复；取消置顶回到原分组。入口 lib/client.workspaces.js 的 partitionPinnedRows（渲染层）+ [data-vssaros-pinned-zone]；状态仍走 uiWorkspace.pinSession/unpinSession。验证：node --check、纯逻辑断言、jsdom DOM（置顶区出现/无重复）、check-chat-surface-chunks.mjs（exit 0）。
- **F2** 置顶显示不改数据层：buildSidebar / orderGroupSessions / canDrop 仍按「置顶恒在组首」产出模型（check-chat-surface-chunks.mjs ⑤-h 钉住），拖拽顺序表与页签角标口径不变；搜索态不抽离置顶区。
