<!-- deep-ptc:project-cards v1 next=R20,F10,Q1,T21 -->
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
<!-- card id=features kind=features rev=10 updated=2026-12-05T11:45:41.560Z -->

- **F1** 左侧栏「工作区」会话置顶：点锚点/右键置顶后，会话跨工作区聚合显示在列表顶部独立「置顶」分组，原工作区分组不再重复；取消置顶回到原分组。入口 lib/client.workspaces.js 的 partitionPinnedRows（渲染层）+ [data-vssaros-pinned-zone]；状态仍走 uiWorkspace.pinSession/unpinSession。验证：node --check、纯逻辑断言、jsdom DOM（置顶区出现/无重复）、check-chat-surface-chunks.mjs（exit 0）。
- **F2** 置顶显示不改数据层：buildSidebar / orderGroupSessions / canDrop 仍按「置顶恒在组首」产出模型（check-chat-surface-chunks.mjs ⑤-h 钉住），拖拽顺序表与页签角标口径不变；搜索态不抽离置顶区。
- **F3** 2026-12-03 按用户要求移除置顶分组里的说明文字（pinnedHint 中英文案 + 样式 + 渲染节点）；置顶区标题/计数/会话行/原工作区名标签/取消置顶提示均保留。验证：node --check（exit 0）、check-chat-surface-chunks.mjs（exit 0）、jsdom DOM（置顶区文本不含说明、会话 4 不重复）、partitionPinnedRows 与 orderGroupSessions 口径不变。
- **F4** F4 vssaros-ptc preset 的 PTC executor 改为官方同款 tool-executor-ptc（原废弃 tool-presentation 在 host ptc executor disabled 时执行器悬空）；生成器 preset-sync.mjs 新增 executorPlaneProblems 守卫并接入 check 主链，--write 同步 cordis.presets.yml。验证：node --check、preset-sync --write/check、守卫 4 类反向用例、离线复现 dshPresetPlane 三断言、plugin-overrides.test.mjs 与 4 个 check-* 守卫全绿；check-agent-tools 的 3 项基线失败与本次改动无关；虚拟 DSH 端到端未测。
- **F5** 工作区项目创建与编辑：Host 确认各根登记及 .code-workspace 落盘后才回成功；侧栏与聊天下拉订阅同一项目快照并沿用官方目录订阅。受管理项目按 ID 和版本编辑；旧 Host 项目可读回，IDE 项目保留既有投影。Windows 轻量窗失败保留/成功关闭、隔离 DSH 无刷新、重连和磁盘恢复已验证。
- **F6** Hero 工作区 chip：从该入口创建项目时，只在 Host 返回已确认项目、且主根出现在官方目录快照后选中主根；创建失败保留原选择，其他入口不触发选中。React/JSDOM 成功与失败回归、聊天界面守卫及发布守卫通过；隔离预览安装失败，未做真机 UI 验证。
- **F7** Hero 与已登记会话工作区 chip 优先显示关联项目名称，不把主根文件夹名当项目名；Hero 随官方选中 ID、项目名称和目录快照更新，未关联项目时保留官方标题。组件回归覆盖 test3/utils、切换、改名和回退；45 项目标测试、聊天界面守卫、发布一致性检查通过，未部署、未做真机 UI 验证。
- **F8** Windows 用户级整包两阶段更新：隔离分支 windows-update-staged-restart，提交 f6a4dddfe54、65cb9bc1346。约 745 MB 隔离产品包下载和真实 Inno 暂存期间，聊天输入框均发消息并收流，应用与 Host PID 不变、旧载荷仍运行；真实就绪后点击「重启生效」，2.2.26338 退出，Inno 替换并自动重拉 2.2.26339，注册表和新进程核对成功。真实小型 Inno 夹具覆盖普通退出回滚、否决、系统会话结束。TypeScript、桌面构建及 28 项更新回归通过。继任夹具包不含最后追加的 Electron 兼容补丁，未核对新版再次更新；上游侧栏安装提示仍沿用旧文案。未部署。
- **F9** 官方 Forge 标记图标补位：client.forgeMarkers.js 在官方 forge 贡献缺席时复刻行尾 worktree 分支图标/变更请求图标与会话头部按钮；client.workspaces.js 的 worktree 行 badge 回退读 forgeWorktree 投影；守卫、4 项新回归及相关既有测试通过，未部署。


## Completed tasks / 已完成任务
<!-- card id=tasks kind=tasks rev=20 updated=2026-12-05T11:45:51.196Z -->

- **T1** [done] 默认采用深度 PTC 模式（Deep PTC）作为工作方式，除非用户另有指示 (12/03)
- **T2** [done] 优化左侧栏「工作区」中的会话 item：点击会话项的锚点（置顶）按钮后，该会话要在工作区上显示，参考 Codex 的置顶 — 移除置顶分组说明文字（pinnedHint 中英文案/样式/渲染节点），置顶区标题、会话行、去重、搜索态与数据层口径保持不变；node --check、chunk 守卫、jsdom DOM 验证通过。 (12/03)
- **T3** [done] 分析打包 exe 运行 agent 时报错「The selected tool executor is unavaila — 定位报错定义(dsh-tools/src/executor.ts:99)与唯一抛点(index.ts:365 selectExecutor)，给出抛出条件、executor 装配链与打包版/开发版差异；端到端未复现、日志无抛出记录已如实标注 (12/03)
- **T4** [done] 按照上轮结论修复 TOOL_EXECUTOR_UNAVAILABLE 根因：给 vssaros-standard / v — 按 A 方案修复：vssaros-ptc 换官方 tool-executor-ptc、生成器加 executorPlaneProblems 守卫并 --write 同步；G3 四份 preset 差异矩阵 + G4 隐藏可行性结论（ptc 可 UI 隐藏、standard 不可、禁用/删文件破坏 Deep PTC 与 SuperAgent）均带 file:line 交付；验证全绿，未改动文件的基线 (12/03)
- **T5** [done] 精简 dsh-plugins/vssaros-chat-surface/lib/client.js 等项目文件里大量的「 — 精简 vssaros-chat-surface/lib 全部 .js 的迭代流水账注释：19 文件删 671 行纯 // 注释（日期/touch/动入口刷 rev），保留机制/契约/警告与 CLIENT_BUILD_STAMP；代码正文逐字相同、node --check 全过、chunk 守卫 exit 0、用户置顶改动保留；基线失败经备份原件对照确认与本次无关。 (12/03)
- **T6** [done] 让新建会话默认使用深度 PTC 模式（Deep PTC） — 新建会话默认档改为 deep-ptc：仅覆盖当前 profile 的 agent-preset-registry.config.default；YAML 解析、modes-list、真实点击与会话投影均实测生效。 (12/03)
- **T7** [done] 修复：切换会话 item UI 时，dsh 聊天窗口上方的工作区 chip 不要自动打开工作区下拉框 UI。 — 对比官方 DSH 工作区回执、快照和增量流；核对安装版 desktop-only 创建命令转发后即返回成功的缺口，给出分级建议；未改代码、未跑端到端。 (12/03)
- **T8** [done] 执行上一轮工作区创建与列表更新优化。 — 工作区 P0–P2 已带回 main；Windows 轻量窗真实回执、浏览器同页双列表刷新、旧 Host 项目与重连/重建恢复已验收。未部署。 (12/03)
- **T9** [done] 从 Hero 页的工作区 chip 新建工作区成功后，chip 默认选中新建的工作区。 — Hero 创建成功后通过官方选择回调选中主根；失败保持原选择。已带回 main，44 项目标测试和两项守卫通过；未部署，隔离预览安装失败未做真机 UI 验证。 (12/03)
- **T10** [done] 工作区 chip 显示当前工作区名称，而不是其根文件夹名。 — 工作区 chip 优先显示项目名；组件复现并验证 test3 替代 utils，切换及回退通过。带回 main；45 项目标测试和两项守卫通过，未部署。 (12/03)
- **T11** [done] 分析当前打包 exe 开启识图功能后是否能正常使用。 — 已给出打包版识图可用性判断：装配链路通、实测默认 OVH 免费后端 4×429 导致语义识图失败，附已核验链路/运行结果/未验证边界。 (12/03)
- **T12** [done] 实现下载和安装不打断使用、安装完毕后由用户手动重启生效的流程。 — Windows 用户级整包 3/3 实测通过：下载和 Inno 暂存期间均可发聊收流，点「重启生效」后从 2.2.26338 切换至 2.2.26339；清理了隔离副本，未部署。 (12/04)
- **T13** [done] 将已验收的 Windows 更新改动提交并推送，合并到 main。 — 四个已验收的 Windows 更新提交快进合入 main；正常推送工蜂与 GitHub，并查证三个 main 均为 65cb9bc1346。类型检查与 38 项回归通过，未发版。 (12/04)
- **T14** [done] 分析当前版本（本仓库打包/运行的 VsSaros + DSH 聊天框）是否支持图像生成：用户能否在聊天框里让 agent — 聊天框生图：插件链路齐备但本机 profile 未列入 bundles，当前会话无 image_generate，实测不可用 (12/04)
- **T15** [done] 查清多根工作区下，写第二根（F:\PJDB_qiuzijian_main\S1Game\Plugins\GeSkillA — 定位并修复 Windows 多根工作区第二根不授权：physicalRootPath 拒绝盘符路径导致 S1Game 从未注册为可写根；已改源码仓库并通过单测（21 pass / 0 fail / 1 skip），未部署到运行 profile。 (12/05)
- **T16** [done] 把多根工作区 Windows 第二根授权的修复提交并推送到远端。 — 多根工作区 Windows 第二根授权修复已提交并推送：main 739da743fdf，工蜂与 GitHub 均已更新，远端核对一致；未部署到运行 profile。 (12/05)
- **T17** [done] 分析 DSH 源码：有审批（approval）等待的会话，左侧栏的会话 item UI 没有任何表现，找出原因并给出处理 — 定位审批对象→字符串归约缺口，交付真实链路、离线/jsdom 复现、修复方案与验证路径；未改代码/未部署 (12/05)
- **T18** [done] 修复上轮定位的审批对象→字符串归约缺口（toSessionNode 读 .kind），重建 lib/client.ses — 修复审批状态归约、重建生成物、补回归、全守卫通过、提交并推送工蜂与 GitHub（39c0cfbe8af）；未部署 (12/05)
- **T19** [done] 修复 bug：左侧工作区中的会话 item UI，点击锚点后没有置顶；并分析根因 — 定位为运行 profile 插件版本滞后（0.2.475 无置顶分组），已用 dsh-plugin-deploy 同步 0.2.496 并刷新 rev；置顶区出现、守卫与文件一致性通过；按用户选择未重启 Host (12/05)
- **T20** [done] 分析 DSH 源码中「会话 item UI 的标记显示」和「聊天框的图标显示」逻辑，找出 worktree 工作区版本缺 — 分析 DSH 官方标记图标显示逻辑并复刻：新增 forge 补位 chunk、行 badge 回退、4 项回归与守卫通过 (12/05)
