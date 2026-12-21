<!-- deep-ptc:project-cards v1 next=R22,F61,Q17 -->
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
<!-- card id=features kind=features rev=63 updated=2026-12-19T01:43:15.637Z -->

- **F1** 左侧栏「工作区」会话置顶：点锚点/右键置顶后，会话跨工作区聚合显示在列表顶部独立「置顶」分组，原工作区分组不再重复；取消置顶回到原分组。入口 lib/client.workspaces.js 的 partitionPinnedRows（渲染层）+ [data-vssaros-pinned-zone]；状态仍走 uiWorkspace.pinSession/unpinSession。验证：node --check、纯逻辑断言、jsdom DOM（置顶区出现/无重复）、check-chat-surface-chunks.mjs（exit 0）。
- **F2** 置顶显示不改数据层：buildSidebar / orderGroupSessions / canDrop 仍按「置顶恒在组首」产出模型（check-chat-surface-chunks.mjs ⑤-h 钉住），拖拽顺序表与页签角标口径不变；搜索态不抽离置顶区。
- **F3** 2026-12-03 按用户要求移除置顶分组里的说明文字（pinnedHint 中英文案 + 样式 + 渲染节点）；置顶区标题/计数/会话行/原工作区名标签/取消置顶提示均保留。验证：node --check（exit 0）、check-chat-surface-chunks.mjs（exit 0）、jsdom DOM（置顶区文本不含说明、会话 4 不重复）、partitionPinnedRows 与 orderGroupSessions 口径不变。
- **F4** F4 vssaros-ptc preset 的 PTC executor 改为官方同款 tool-executor-ptc（原废弃 tool-presentation 在 host ptc executor disabled 时执行器悬空）；生成器 preset-sync.mjs 新增 executorPlaneProblems 守卫并接入 check 主链，--write 同步 cordis.presets.yml。验证：node --check、preset-sync --write/check、守卫 4 类反向用例、离线复现 dshPresetPlane 三断言、plugin-overrides.test.mjs 与 4 个 check-* 守卫全绿；check-agent-tools 的 3 项基线失败与本次改动无关；虚拟 DSH 端到端未测。
- **F5** 工作区项目创建与编辑：Host 确认各根登记及 .code-workspace 落盘后才回成功；侧栏与聊天下拉订阅同一项目快照并沿用官方目录订阅。受管理项目按 ID 和版本编辑；旧 Host 项目可读回，IDE 项目保留既有投影。Windows 轻量窗失败保留/成功关闭、隔离 DSH 无刷新、重连和磁盘恢复已验证。
- **F6** Hero 工作区 chip：从该入口创建项目时，只在 Host 返回已确认项目、且主根出现在官方目录快照后选中主根；创建失败保留原选择，其他入口不触发选中。React/JSDOM 成功与失败回归、聊天界面守卫及发布守卫通过；隔离预览安装失败，未做真机 UI 验证。
- **F7** Hero 与已登记会话工作区 chip 优先显示关联项目名称，不把主根文件夹名当项目名；Hero 随官方选中 ID、项目名称和目录快照更新，未关联项目时保留官方标题。组件回归覆盖 test3/utils、切换、改名和回退；45 项目标测试、聊天界面守卫、发布一致性检查通过，未部署、未做真机 UI 验证。
- **F8** Windows 用户级整包两阶段更新：隔离分支 windows-update-staged-restart，提交 f6a4dddfe54、65cb9bc1346。约 745 MB 隔离产品包下载和真实 Inno 暂存期间，聊天输入框均发消息并收流，应用与 Host PID 不变、旧载荷仍运行；真实就绪后点击「重启生效」，2.2.26338 退出，Inno 替换并自动重拉 2.2.26339，注册表和新进程核对成功。真实小型 Inno 夹具覆盖普通退出回滚、否决、系统会话结束。TypeScript、桌面构建及 28 项更新回归通过。继任夹具包不含最后追加的 Electron 兼容补丁，未核对新版再次更新；上游侧栏安装提示仍沿用旧文案。未部署。
- **F9** 官方 Forge 标记图标补位：client.forgeMarkers.js 在官方 forge 贡献缺席时复刻行尾 worktree 分支图标/变更请求图标与会话头部按钮；client.workspaces.js 的 worktree 行 badge 回退读 forgeWorktree 投影；守卫、4 项新回归及相关既有测试通过，未部署。
- **F10** F10 修复 Host 意外退出导致的 dsh 侧白屏：dshViewHost._showHostUnavailable 删除「无 pageSurface ⇒ about:blank」分支，聊天页与插件页统一加载 unavailablePageUrl 本地状态页；hostUnavailable 标记保持 setConnection 恢复自动重载，_checkPageAlive 在 !connection 时跳过体检避免看门狗误判。同步改 common/dshViewHostUnavailable.ts 注释与 dshViewHostUnavailable.test.ts 接线守卫（新增 2 项断言）。验证：改动前后 compile-check-ts-native 均 exit 0；目标单测 13 passing；反向突变（改回 about:blank）守卫按预期变红；check-desktop-caption-menu 11 项通过。真机/虚拟 DSH 端到端未测，未部署。
- **F11** F11 任务要求重启 Host 时显示重启状态页：dshHarnessChannel 加 _hostWasRunning 标志，在 supervisor 状态进入 starting 且曾运行过时自动调用 _views.beginHostRestart()，覆盖显式重启命令与 Host 意外退出后被自动重拉；beginHostRestart 加幂等；error 且重启中由 showHostRestartError 显示原因，setConnection 恢复时自动重载。dshViewHostUnavailable.test.ts 新增 2 项接线断言。验证：改动前后 compile-check-ts-native exit 0；目标单测 13 passing；反向突变（移除 starting 挂钩）守卫按预期变红；caption 守卫 11 项通过。真机/虚拟 DSH 端到端未测，未部署。
- **F12** F12 Build #359 打包门禁 4 个回归失败修复（runtime 0.2.3-alpha.4 升级后测试/守卫同步）：pack-optimization.test.mjs 补 patchDshSessionSurface vm 桩；page-route-owners.test.mjs 按 dsh-compat.json 的 bundled 动态定位 WebServer；client-registration.test.mjs 用 registration 数组 + parseBootManifest wire；check-chat-surface-chunks.mjs 把该测试加回内嵌单测列表。验证：generate-exe.ps1:63 完整清单 230 项 pass 229 / fail 0 / skip 1 / EXIT=0；守卫 EXIT=0；#64 反向突变按预期变红。首次并发跑出现 #124 EBUSY（Inno 编译后 exe 瞬时锁）与改动无关，无并发重跑全绿。未改生产代码，未部署。
- **F13** F13 Build #373 修复 @nut-tree/nut-js 撤包导致的 npm install 404：撤包前原始 tarball（43582 字节）vendored 到 build/saros/vendor/nut-js-4.2.0.tgz，package.json/package-lock.json 与三个 extensions/*/package-lock.json 改 file: 指向，.gitignore 放行，.ci/scripts/install-deps.ps1 加存在性与 SHA512 硬校验。验证：干净缓存等价 CI 安装 1906 包成功、真实工作区安装 exit 0、232 项打包门禁 pass 231/fail 0/skip 1、compile-check-ts-native 与守卫通过；真机 CI 重新出包未验证、未部署。
- **F14** F14 修复 valid-layers-check 基线失败：layersChecker.ts 在 preload 规则之后补 '**/vs/sessions/**' 的 skip 规则（178 处 NATIVE_TYPES 误报全在该顶层定制层），4 个 build/checker/tsconfig.{worker,node,electron-main,electron-utility}.json 的 exclude 补 '**/*.test.ts' 与 '**/__tests__/**'，worker 补 types:['node']，worker/node 移除 editContext.d.ts 排除。验证：完整 valid-layers-check EXIT=0、6 个 tsconfig 各 0 错误、compile-check-ts-native EXIT=0、HEAD 反向突变复现 178 违规+124 错误；另确认上轮所称 ERESOLVE 为误报（根 .npmrc 已有 legacy-peer-deps=true，干净缓存等价 CI 安装 EXIT=0）。
- **F15** F15 修复 project_cards 工具『未就绪』：根因是 profile 装 dsh-deep-ptc-mode@2.3.1 而宿主 DSH 0.2.3 把 appendPluginRecord 从 dsh-session 迁到 dsh-session-store，install() 首行失败使 projectRuntime.api 永不赋值。用 plugin_manager install_bundle 官方通道升级到宿主 seed 自带的 2.3.2（含 sessionRecords 兼容），文件与 seed 逐字节一致；重启 DSH 后验证：project_cards read 成功、include:deep-ptc-settings 行 fiberPhase=active。
- **F16** F16 修复 Build #374 的『Dependency cache planning failed』：build/saros/dependency-cache.cjs 的 inputKey 原先只把 file: 依赖当目录读 package.json，F13 vendored 的 nut-js-4.2.0.tgz 是 tarball 文件 ⇒ ENOENT 读 <tgz>/package.json 使 --plan 失败。现在按 statSync 判断：文件型用 tarball 字节 sha256 作缓存身份（不计 lock 的 packages[key]），目录型保留原 manifestInput 行为；dependency-cache.test.mjs 新增 tarball 回归（键敏感于 tarball 字节变化）。验证：真实工作区 --plan EXIT=0、反向突变精确复现 ENOENT、19 项 dependency-cache 测试全过、233 项打包门禁 pass 232/fail 0/skip 1、compile 相关守卫未受影响。
- **F17** VsSaros 受管默认配置改用随附 DSH 的官方自动电脑操作：受支持宿主新装或首次升级时只默认启用一次，之后关闭及 runtime 换版保留用户选择。退役旧 dsh-computer 及其专用中继、托盘和探针；不改变官方应用授权、系统输入默认策略或远程被控及 nut-js。类型、分层、53 项配置回归、74 项打包/缓存回归通过。已按当前源码重建种子（修订 8、51 个插件），种子检查和发行守卫通过；安装候选包、真机首启与键鼠未验收，未部署。
- **F18** Master 执行会话 0.6.11：仅已登记成员拦截明确超过 5 秒的前台空等，同成员同运行中作业 10 秒内最多查询 3 次。沿用托管后台、审批、认领和闸门，master_report 区分产物、实测结果与未验证项。新增 5 项回归纳入 Windows 出包门禁；与启动回归共 6 项通过，插件文件守卫 128/128。未部署，未做真实 Host 端到端。
- **F19** Master 0.6.12：登记成员只有一项活跃任务时，Bash/PowerShell 后台或转后台回执持久绑定作业、成员、任务、闸门和派活/验收代次。回报可引用 job_id，过期结果留档、不推进任务；不自动杀进程，不改变未引用作业的旧回报。目标回归 11 项、插件文件 128/128 通过；新版真实 Host 链路未测、未部署。
- **F20** vssaros-images-gen 0.1.0 独立可安装，与旧生图插件并行，复用宿主 LightAI 登录，提供模型列表、单图、批量、参考图编辑及聊天预览。新回归 14 项、旧 LightAI 守卫 13 组、DSH 0.2.3-alpha.4 真实调度器内存审批与包内容校验通过；未安装、未实测真实付费出图及实际聊天界面。
- **F21** Master 0.6.12：登记成员只有一项活跃任务时，Bash/PowerShell 后台或转后台回执持久绑定作业、成员、任务、闸门和派活/验收代次。回报可引用 job_id，过期结果留档、不推进任务；不自动杀进程，不改变未引用作业的旧回报。目标回归 11 项、插件文件 128/128 通过；隔离 DSH Host 离线模拟模型实测绑定、完成唤醒、闸门验收及重派旧回报留档通过，未部署。
- **F22** 聊天创作 Chip 由可选 vssaros-images-gen 0.2.0 在会话输入框官方右侧槽提供，支持图像、视频、音频的现有 LightAI 默认模型选择；chat-surface 0.2.506 移除旧菜单注入。18 项目标测试、旧菜单守卫、两个 LightAI 守卫及双包检查通过；未部署，完整发布检查仍需刷新本地 profile 种子，chat-surface 全守卫另受缺 clsx 阻挡。
- **F23** Master 0.6.13 增加默认关闭的 QuickJS/WASM 只读试点，仅登记项目成员可用。单次最多五秒、八次调用、输出八 KiB；只桥接登记工作区内显式文件的读取与搜索，不开放写入、命令、后台作业或回报。隔离真实宿主正反开关、取证合并、路径拒绝、超时和输出上限通过；取消传播通过桥接夹具。十二项目标回归及候选包离线安装通过；未部署，未验证真实会话取消、生产模型总体收益及整包。
- **F24** 创作弹窗在 LightAI 未登录或登录失效时提供前往模型设置，复用聊天界面既有设置导航；导航不可用时保留弹窗和手动指引，正常可用或登录中不显示该按钮。20 项插件回归通过；已打双包，未验证新版真机点击。
- **F25** 创作弹窗 0.2.2：LightAI 登录失效或未登录且无可用模型时，仅保留简短状态和设置入口；优先调用宿主模型设置动作，不依赖账号菜单挂载。20 项回归与归档检查通过，未部署、未验真机。
- **F26** Master 0.6.14：首次成功登记项目后通过 followup 投递开张通知，自动开始总管首轮；重复总管和被其他实例占用的目录仍只留通知。真实隔离 DSH Host 配本地模拟模型验证首次开聊恰好一次、两种拒绝不唤醒及已开始会话不能切预设；13 项目标回归和候选包干跑通过。未部署、未验证桌面界面与 Windows 整包。
- **F27** F5 并发启动：同一 Host 主管在启动中持有插件事务锁时，后到请求复用同一启动结果；无启动在途的事务锁、应用更新和显式插件补丁继续拒绝启动。定向用例旧版复现 stop-failed、新版通过，类型检查通过，开发版重开后 Host 就绪；最终聊天控件未验，未部署正式版。
- **F28** 内置浏览器 @vssaros/dsh-browser 在受管 F5 与产品配置新装或首次升级时默认启用一次；以已实装入口为前提，手动关闭后重启及 runtime 换版保留。不改权限、登录与创作默认策略。前后类型检查、58 项配置回归及 13 组 LightAI 守卫通过，未重启用户实例、未发布。
- **F29** LightAI 登录：静默会话预检失败后清理专用窗口并尝试可见登录；过期状态展示实际开窗错误。两套 LightAI 守卫通过，隔离真实 Chrome 可见连接通过，当前开发版未重启、账号登录未实测。
- **F30** LightAI 专用 Chrome 改用系统动态端口，校验专属配置发布的回环端点，不再依赖 Windows 可能保留的固定端口；导航错误如实返回。旧端口 9244 绑定实测被拒，隔离真实 Chrome 打开测试页、13 组登录守卫通过；新版开发窗和真实账号未验。
- **F31** 聊天媒体展示一次性交付：创作插件 0.3.0 提供图片大图/下载、会话作品画廊、GIF 倍速与逐帧改图；媒体插件 0.7.34 在聊天内播放已归档视频。改帧仅经审批上传所选帧，产生新 GIF，未改默认模型或旧工具。49 项回归通过，含真实 DSH 会话查询回放；系统 Chrome 隔离夹具验证大图、视频播放、画廊筛选、GIF 倍速、改帧草稿及原件下载。双包已构建，未安装或发布，真实付费链路未测。
- **F32** LightAI 生图脱敏诊断：创作插件 0.3.1 在产物拒绝时记录阶段、HTTP 状态、白名单媒体类型及编码，区分 MIME 与编码拦截；Bridge 0.2.60 记录建单、取凭证、轮询失败及取消的终态和数字状态。不记录签名地址、凭据、提示词、响应正文；不改变校验、审批和默认模型。51 项媒体回归、LightAI 与创作守卫、包清单干跑通过；未重启或实测付费请求。
- **F33** 随附 Deep PTC 2.3.3：聊天末尾「本次任务」默认收为一行标题、条数和箭头，整行或键盘可展开/收起；同轮任务更新不重置，新会话或新轮默认收起。保留详情、确认操作和侧栏。两项组件回归、131 项插件文件守卫、类型检查及 Edge 中英文窄屏夹具通过；未安装到当前宿主。
- **F34** VsSaros 受管内置 DSH 的完全权限：宿主按会话有效预设自动批准工具授权，覆盖 LightAI、Windows 兼容模式及旧会话恢复；保留自动批准来源、显式拒绝、独立授权和普通提问。切回普通模式恢复原策略。预打包新装和复用均应用版本化补丁。6 项最终专项、61 项合并回归、补充接线与编码检查、类型与分层及 LightAI、创作、宿主配置守卫通过；未部署或重启当前实例，未跑真实付费和桌面整包验收。
- **F35** 随附 Deep PTC 2.3.3 的「当前上下文中的 Skill」默认整行收起，保留标题、已加载数量和待移除提示；窄屏显示短提示。点击或键盘可展开、收起，逐项与批量操作沿用原命令；不影响「本次任务」。两项新增与两项原有组件回归、131 项插件文件检查和 Edge 中英文窄屏验证通过；未安装到当前宿主。
- **F36** 创作插件 0.3.2 兼容 LightAI 公网产物的 application/octet-stream：读取受大小和超时限制的正文，仅按 PNG/JPEG/WebP/GIF 文件签名判型后交宿主附件校验。公网 DNS、TLS、重定向、内容编码、已声明图片类型一致性和审批不变；未知二进制仍拒绝，日志仍脱敏。54 项媒体回归和四项守卫通过，打包清单验证通过；未重启 Dev 或触发真实付费生图。
- **F37** 创作插件 0.3.3 将已归档图片显示在原回合正文，折叠工具过程仍可见；打开工具卡时只去除同一结果的重复预览，旧回执和不兼容宿主继续原预览。保留图片下载、GIF、作品页、LightAI 与审批。68 项回归及随附真实聊天组件离线验收通过，候选已打包；未合并、部署或实测付费。
- **F38** 聊天输入框只读工作树标签在 Forge 流结束、重连及同一工作树目录待探测时保留最后确认结果；会话切换、离开目录、工作树缺失及确认主仓仍即时清空，确认改分支原位更新。工作树守卫 59 项、Forge 标记 5 项、工作区项目 27 项通过；隔离 Edge 16 次连续取样 0 次移除。聊天分块守卫内 52 项测试通过，但完整守卫缺 clsx；未部署、未验当前桌面实例。
- **F39** 创作插件 0.3.4 在 main 对照本地 dsh-image-gen 0.9.2（a961b7f）复刻聊天正文及工具图卡：12px 圆角、图片点击灯箱、悬浮/聚焦图标栏；可复制、下载静态图与打开新标签，GIF 原件仍经鉴权播放器。保留作品页、归档、去重、旧结果回退及审批。71 项媒体回归、131 项插件检查与 Edge 760/375 宽度预览下载验证通过；未部署或提交。
- **F40** F40 修复聊天超链接点击后右侧栏文件预览路径多出前导反斜杠：dsh-better-sidebar 的 address-base.ts 与三个 bundle 的 resolveAddressPath 在 Windows 风格 base 下剥掉 /<盘符>:/ 的多余前导斜杠；新增 check-better-sidebar-address-base.mjs 并接入 check:dsh-plugins。验证：3×9 项路径形状回归（含 /F:/… 截图形状）、反向突变按预期变红、node --check×3、compile-check-ts-native、run-checks.test、check-plugin-files 通过；未部署、未做真机点击端到端。
- **F41** Windows EXE 打包门禁的浏览器与创作插件启动测试先等待异步诊断日志写完，再删除临时目录；Windows 暂态删除错误有限重试，永久错误仍失败。新增确定性回归旧顺序失败、修复后通过，目标套件 33 项、本地门禁 326 通过/1 跳过、前后类型检查及分层通过。42259b687e6 已推送工蜂与 GitHub main；未核验蓝盾实际出包。
- **F42** 技能插件 0.7.89：显式空 skillAutoload 关闭全文注入但不关闭目录兜底，缺省保留随包名单；兜底持久条目与预算后可见目录一致，用户技能根每次扫描只枚举一次；新建/提升要求短横线分段技能名与正文声明一致，保留旧目录维护与写审批。十二项定向守卫、二十二项冒烟断言、二十六项名称用例、四项组件回归、随附 DSH 配置正反合成及工具快照通过；未安装、重启、提交或推送。
- **F43** 技能插件 0.7.89：显式空 skillAutoload 关闭全文注入但保留目录，缺省用随包名单；兜底持久条目与预算后可见目录一致，用户技能根每次只枚举一次；新建/提升要求技能名与正文声明一致，保留旧目录维护与写审批。十二项定向守卫、二十二项冒烟断言、二十六项名称用例、四项组件回归、配置正反合成及工具快照通过。另用同版本隔离 DSH（候选归档、临时配置、本地模拟模型）验证默认全文注入、显式关闭保留目录、名称不匹配拒绝及草稿提升后才进模型目录。未安装到当前宿主，未做桌面真机验收，未重启、提交或推送。
- **F44** 技能插件 0.7.90 修复 Windows 换行导致 frontmatter 末行丢失：扫描兼容 LF 和 CRLF，保留原始技能文件字节与正文内部换行。F42/F43 的加载、草稿提升与名称校验回归通过。旧版定向 CRLF 失败、修复后技能测试 28 项及相关检查 9 条通过；三个 DreamGUI 原始 CRLF 文件经真实导入与扫描，描述和正文均可读。未更新或重启运行中的 Dev，未部署正式版。
- **F45** 内置 DSH 0.2.3-alpha.4 的斜杠技能目录随 skills/change 更新：无载荷转发，仅使候选缓存失效，保留会话可见范围和草稿。0.7.91 在技能目录尚不存在时监听上级，覆盖首次导入。95 项相关回归、商城守卫和 22 项装载冒烟通过；隔离 DSH + Edge 真正商城首次导入 CRLF 技能，展开菜单原位新增，移除后原位消失。已接预打包，未部署当前桌面宿主。
- **F46** F46 商城工作台 P0 修复：安装技能 Windows EPERM —— writeFilesAtomic 由 rename(staging,targetDir) 改 cp（staging 写完整后逐文件复制、finally 清 staging），保留覆盖保护/失败清理/升级备份；图标失败与空 icon 改按类型 emoji + 按 slug 稳定色相渐变兜底，不再显示「图标失败」「无图标」。验证：node --check×4、安装预检守卫 22/0、发布守卫 317/0（含新增图标/原子落盘断言）、独立进程在真实 skills 目录落盘成功且无 staging 残留；源码、运行版 profile、工作区种子三处同步。当前桌面 Host 未重启，真机点击安装/图标显示端到端未验。
- **F47** F47 商城工作台已安装页行内开关：Skill/MCP/插件三类 item 拆出独立开关，状态分别取 SKILL.md.disabled、mcp.json disabled、profile bundles enabled；Skill 新增 setSkillEnabled 动作，点击后清单与行状态同步。源码、profile、种子、激活安装目录四处同步。验证：check-marketplace-client、dispatch 97/0、row-switch 3/0、ui-state 13/0；dev 真机 47 行 16 开关，Skill 点击落盘并还原，未提交/未发布。
- **F48** F48 修复 dev 关闭 MCP 开关触发「IDE 能力 marketplace 超时（20000ms）：renderer 没有回执」：dispatch 把 setMcpEnabled/setSkillEnabled 固定为 local-write（缺 kind 也不落 IDE），index 的 local-plugin 分支对 pluginState/setPluginEnabled 在 pluginManager 缺席时直接给可读错误而非退回 IDE；dispatch 守卫新增 4 项「开关不落 IDE」。源码、profile、种子、激活安装目录四处同步。验证：check-marketplace-client、dispatch 101/0、row-switch 3/0、ui-state 13/0；dev 真点 anydev-mcp 开关 → mcp.json disabled=true 且 UI 变已停用、无 IDE 超时，随后还原。未提交/未发布。
- **F49** F49 按产品口径「mcp.json 注册即算已安装」：installedState 以 mcp.json.servers 为 MCP 存在判据，config.json 只取版本（包内→entry→台账→?），resolveInstalledVersions 与 installed 页面都补进「注册但未记台账」的服务器；未注册/目录残留仍不列出。源码、profile、种子、激活安装目录四处同步。验证：check-marketplace-client、installer 41/0、mcp-install 25/0、dispatch 101/0、row-switch 4/0（新增注册判据用例）、ui-state 13/0；dev 页面 installed 返回 4 个已注册 MCP，knot-mcp-gongfeng-mcp-5 渲染为「已注册 v1.0.0」带开关。未提交/未发布。
- **F50** F50 商城「已安装」插件分类按产品口径显示 dsh 随包自带插件与已安装第三方插件：installed 以 options.bundles（listBundles）中 installed:true 为补集真源，带 builtin/removable 标记透传到形状层；随包内置/不可移除 bundle 的卸载按钮禁用、详情按钮显示「随包内置插件」。源码、profile、种子、激活安装目录四处同步。验证：check-marketplace-client（新增 pluginBundles 守卫）、installer 41/0、mcp-install 25/0、dispatch 101/0、row-switch 4/0、ui-state 13/0；dev 插件分类 49 行（41 内置 + 8 第三方/台账），含 @vssaros/dsh-foundation 与 dsh-better-sidebar。未提交/未发布。
- **F51** F51 商城「已安装」本机未发布技能详情补删除按钮：client.ui.js 的 actions 对 isLocal 加「删除…」，确认抽屉切为「删除到回收站」并在确认时调用 onDeleteLocal；client.js 的 onDeleteLocal 走既有 run(trash)，把本机目录移到 .trash-<时间戳> 并清台账（可恢复），商城卸载路径不变。源码、profile、种子、激活安装目录四处同步。验证：check-marketplace-client（新增删除接线守卫）、installer 41/0、mcp-install 25/0、dispatch 101/0、row-switch 5/0、ui-state 13/0；dev 点开 dream-gui-create 本地技能详情出现「删除…」与「删除到回收站」确认抽屉，未实际删除用户数据。未提交/未发布。
- **F52** 修复 Windows EXE Build #390 技能菜单门禁：首次安装技能的测试夹具先取消计时器、关闭并等待目录监听结束，再异步限次删除临时树；永久错误仍令门禁失败。原顺序确定性反例和修复后探针验证通过，同版 Node/Windows 真实监听连续三十轮零失败。保留 F45 的首次导入刷新和现有斜杠菜单行为；不改生产代码和门禁阈值，未推送或重跑蓝盾整包。
- **F53** 桌面权限菜单：Master 0.6.15 仅在桌面官方权限菜单定位异常时重算坐标和尺寸，仍被覆盖时将原节点升到浏览器弹层顶层；正常桌面、Web、模态对话框及权限审批规则不变。旧实现两个回归失败，新版二十二项目标回归、插件清单一百三十四项与前后类型检查通过。同版 Electron 39.8.8 隔离夹具确认遮挡和零尺寸均恢复点击，网页和模态不提升。候选包干跑通过，尚未替换当前桌面插件或验收原会话。
- **F54** 知识库插件 0.5.95 新增默认关闭的会话产物自动入库：仅成功正式交付文件及【交付定稿】最终回复，固定本地库和分类，保留原件、回执及重启去重；不回填或自动同步飞书，手动导入不变。隔离宿主与回归 44 项、双界面 8 项、插件清单 134 项、类型及分层检查通过，候选已打包；隔离桌面缺 winregistry.node 未完成验收，未部署。
- **F55** 随附 Deep PTC 2.3.4 按明确请求交付 HTML 结论文档（显式非 HTML 格式优先）：背景、解决方案、离线 Mermaid 设计框架及参考文献，复用文件附件与缩略卡片；普通回合不触发，保留 F33/F35。7 项回归、134 项打包守卫及类型检查通过；隔离 DSH 用本地模拟模型验证正负流程，浏览器核对 HTML，未装当前宿主或验证线上模型。
- **F56** 聊天界面 0.2.509：会话顶部「在应用中打开 → VsSaros」按菜单捕获的会话定向打开 IDE。多根项目使用原 .code-workspace，独立工作树使用自身目录；匹配窗口优先还原，否则新开，左上角 IDE 入口不变。31 项菜单与项目回归、85 项宿主专项（含真实 IPC 接线夹具）、42 项 Windows Electron 桥协议通过；完整聊天守卫缺 clsx，未部署或点验当前桌面。
- **F57** 随附 Master 0.6.16：执行成员按明确请求在收尾交付四节离线 HTML 和聊天缩略卡，附件和卡只在执行会话。轻任务完成回报前交付；重任务终闸门前准备候选、通过后展示。保留 master_report、认领和作业规则。22 项回归、134 项插件文件守卫通过；隔离原生工具及本地模拟模型验证一份附件、一张卡、总管零副本、规范路径拒绝，浏览器核验 HTML。未安装当前宿主；候选打包及清理由当前守卫拒绝。
- **F58** F58 vssaros-folio 离线设计插件：独立 Git 工作树交付 @vssaros/dsh-folio 内置插件；/x/folio 有界 Host 路由、AIDemo 自带 Folio WASM 渲染器、VsSaros Dev 右栏设计器、RML 源码与布局写回、客户端注入与 Cordis bundle 接线。Dev 真机验收右栏页签、项目发现、引擎/117 个资源、新建/编辑/保存/重开/同名保护、1280×720 WASM canvas 与截图；唯一 UnrealEditor 为 19:13 外部任务既有进程，Folio 未启动新 UE。9 项定向回归和 5 项 node --check 通过；改后 compile-check-ts-native 与 valid-layers-check 受隔离工作树工具链缺失未验证。
- **F59** F59 知识库插件按用户要求把「会话产物自动入库」改为默认开启：首次装载时在第一个有效本地库自动建「知识库列表/会话交付」专用分类并通过既有指纹/CAS 校验写入启用状态，用户手动关闭或改目标后不重开；F54 的候选、回执、重启去重、不回填、不自动同步飞书及手动导入行为不变。验证：状态 15 项、双端 UI 8 项、隔离 Host 11 项、语法检查、compile-check-ts-native、valid-layers-check 通过；check-all 全集中 check-kb-kblist 与 check-kb-doc-route 的失败经 HEAD 基线对照为既有问题。只改仓库，未写当前运行宿主状态。
- **F60** F59 vssaros-folio 右栏复刻 Folio Studio 2.1.0 编辑器骨架：TopBar、左侧 Files/Library、中央 Canvas/Docs、下方 Code/Problems/Activity/Screen Reader/Terminal、右侧 Outline/Properties/Data、底部 Hint/Messages，沿用目标深色主题与 28px 页签；全局单例避免多槽位重复 iframe。Dev 真机核对 1 个 designer、1 个 iframe、12 个页签、1280×720 WASM canvas、Outline 4 行，源码编辑保存成功；截图 docs/folio-studio-replica.png。9 项回归和 node --check 通过；未跑 compile-check-ts-native/valid-layers-check。


## Completed tasks / 已完成任务
<!-- card id=tasks kind=tasks rev=58 updated=2026-12-06T11:39:47.543Z -->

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
- **T21** [done] 把当前工作区改动提交并推送到远端 — 提交 3101d01baa2（Forge 标记补位+回归+项目卡+hook 版本号）并推送工蜂/GitHub，两端 main 与本地一致 (12/05)
- **T22** [done] 查清 pjdb_main 工作区的 GeSkill 编辑器 UI 会话为什么仍弹访问权限 UI。 — 查清 GeSkill 会话弹权限：workbench-master 创建执行会话只传单个 cwd、不携带根集合，foundation 多根注册从未被调用；与上一轮 Windows 第二根修复无关（该修复已生效）。 (12/05)
- **T23** [done] 修复 workbench-master 创建执行会话时只传单个 cwd、不携带工作区根集合，导致 foundation — 修复 workbench-master 执行会话不带根集合：ensureSession 后调 foundation 绑定全部工作区根；新增 4 项回归测试，typecheck + 667 测试全过；未部署（profile 装 0.6.4，源码 0.6.3）。 (12/05)
- **T24** [done] 分析「当前工作区插件失效」的原因，给出有证据的结论。 — workbench-master 插件失效根因：插件于 22:01:37 重新部署，但 DSH Host（PID 53072）启动于 21:39:59 且未重启，内存里跑的是旧代码；插件本身已正确登记在 bundles，与本轮源码改动无关。 (12/05)
- **T25** [done] 查清为什么升级 IDE 后没有使用最新版本的 workbench-master 插件（运行 profile 是 0.6. — 查清升级 IDE 不更新 workbench-master 的原因：它不随 IDE 打包，profile 依赖指向本机 worktree 的 0.6.4 tgz；升级 IDE 只更新指向 IDE 安装目录的那些插件。 (12/05)
- **T26** [done] 查清 worktree（fix-master-right-sidebar-063）上的修改是否已提交和推送。 — worktree 0.6.4 侧栏改动已提交 f32d276 并推送；main 多根修复 86090b9 提交后 --no-ff 合并得 809350a 并推送，远端一致；合并后 typecheck + 669 测试全过。 (12/05)
- **T27** [done] 把 workbench-master 仓库的 origin 改成 SSH URL，使以后直接 git push 就能用。 — workbench-master 仓库 origin 已改为 SSH URL（仅该仓库，未动全局配置）；main 与 worktree 实测裸 git push 均成功，worktree 上游跟踪已修好。 (12/05)
- **T28** [done] 分析本工作区（sarosis-agents-client）几个会话今天的改动在升级 IDE 后为何全部未生效（升级前生效 — 今天三个改动升级 IDE 后未生效的根因：IDE 目录与源码一致（未被覆盖），但运行 profile 的 chat-surface 仍是 0.2.475 旧版、缺 forgeMarkers.js；修法是用 dsh-plugin-deploy 同步 profile。 (12/05)
- **T29** [done] 给出「源码 → IDE 安装包 → 运行 profile」三层产物不一致问题的根本解决方案，避免以后每次升级 IDE 后 — 给出三层产物不一致的根治方案：根因是 profile 里的插件是实体拷贝、升级 IDE 不重装；方案含 dsh-plugin-deploy 同步、升级后自动校验守卫、以及改用 IDE 目录直连三种路径与各自代价。 (12/05)
- **T30** [done] 改的是运行环境的加载方式，必须先在虚拟 DSH 验证通过，再应用到当前 profile；不得直接改活动 profile。 — 盘点今天 3 个提交：foundation 多根修复已生效；chat-surface 的两项改动（侧栏审批状态、Forge 标记补位）均未生效，因运行 profile 仍是 0.2.475 旧版且缺 forgeMarkers.js。 (12/05)
- **T31** [done] 给出完整操作流程的步骤分解，并逐方案说明该流程如何变化、仍需人工做什么、有什么未验证风险。 — 把修复方案放回完整操作流程对比：发现 IDE 的 profile-seed 用 tgz 依赖（自带 0.2.497），而活动 profile 是 file: 指向 IDE 目录——升级 IDE 不会覆盖已有 profile，故 B 方案需额外注意 seed 语义。 (12/05)
- **T32** [done] 找到 seed.json / generatorRevision / fingerprints 的消费代码，给出升级时是 — 澄清 B 方案关键未验证点：seed.json 运行时不读、installedReconcile 刻意只读、marketplace 唯一 writeFile 只写临时目录——升级 IDE 不会改写已有 profile 依赖声明，B 不会被改回；剩余风险仅 IDE 换路径导致 junction 失效。 (12/05)
- **T33** [done] 兜底脚本只检测与重建 junction，不改依赖声明；同步走 dsh-plugin-deploy，不手工改 profil — GeSkill 会话仍需审批的根因：运行 profile 的 workbench-master 0.6.4 不含多根修复（grep bindWorkspaceRoots 无命中），源码 main 有但从未构建部署；Host 已重启（PID 35496）故非缓存问题。 (12/05)
- **T34** [done] 重启 DSH Host 会中断所有会话，需用户确认后才执行；构建与部署可先做。 — workbench-master 多根修复已构建打包并部署到运行 profile（依赖改指向 main/dist 新 tgz，pnpm install 后 profile 含 bindWorkspaceRoots）；install 冲掉了 chat-surface 已补同步回 0.2.497；Host 未重启（用户选择自行决定）。 (12/05)
- **T35** [done] 分析 codebase（代码图谱）是否生效 — 实测判定 codebase 生效：workspace 落点 + treesitter 真解析 + 保鲜监听，结构/符号/依赖/追踪/变更查询全通过；已给出 20000 上限与近似口径边界 (12/05)
- **T36** [done] 把左侧栏的「置顶」会话 UI 移到会话/bots tab 栏上方，作为固定在左侧栏的区域（切换 tab 不消失） — 置顶区已固定到会话/Bots页签上方；守卫、回归与反向突变验证通过 (12/05)
- **T37** [done] 给出该会话仍需审批的真实原因（带证据），区分「未重启」「会话未重建」「根集合为空」等可能。 — GeSkill 会话仍需审批的根因：Host（PID 35496，23:05:42 启动）早于部署（23:14:31）8.8 分钟，内存里跑的是旧版 workbench-master；磁盘上两处修复都已在 profile 里。 (12/05)
- **T38** [done] 分析「分析执行过程中，dsh 侧白屏，重启才能恢复」的根因，给出带证据的结论 — 定位白屏根因为分析会话 5 次 Stop-Process -Force 强杀 DSH Host，视图被清成 about:blank，仅新 Host 连接可重载恢复；日志与源码证据齐备，未验证项已标注。 (12/06)
- **T39** [done] 修复「分析执行过程中 dsh 侧白屏、重启才能恢复」的问题（承接上轮根因结论） — 修复 Host 意外退出时 dsh 侧白屏：聊天页与插件页统一显示本地占位页并保留自动重载；类型检查前后通过、目标单测 13 passing、反向突变守卫按预期变红、caption 守卫 11 项通过；真机端到端未测。 (12/06)
- **T40** [done] 回答「host 为什么会被强杀」：还原 5 次 Stop-Process -Force 的动机与决策链，给出带证据的结论 — 还原 Host 被强杀的动机：用户批准「改 active profile 插件源码、重启 Host 后长期生效」后，会话为加载 5 轮 codebase 补丁，在 dsh.restart 桥探测返回 -32601、IDE 命令/CLI 不可达后，自主用 Stop-Process -Force 触发 supervisor 自动重拉；证据为会话日志逐行 + IDE 日志，已标注未核实项。 (12/06)
- **T41** [done] 让「任务本身要求重启 Host」时显示重启状态页（Harness 正在重启），而不是空白/通用占位页 — 任务要求重启 Host 时改为显示「Harness 正在重启」状态页：dshHarnessChannel 按 supervisor starting + _hostWasRunning 自动进入重启态，覆盖显式重启与自动重拉；类型检查、13 项单测、反向突变与 caption 守卫均通过，真机端到端未测。 (12/06)
- **T42** [done] 定位删除链路（IPC/Host 回执/订阅刷新）的真实缺口，给出带 file:line 的根因；若可修则改完跑相关守卫与 — 定位「移除工作区不生效/UI不更新」根因：delete 只摘 dsh 登记，IDE 记录仍在→buildSidebar 重建分组行，仅靠 wsRemoved localStorage 本地隐藏兜底；删除/通知/订阅链路本身均正常。 (12/06)
- **T43** [done] 分析开源 DSH 中如何处理「由任务出发的 restart host」，给出带 file:line 证据的链路结论 — 分析开源 DSH 0.2.2-rc.5 处理「由任务出发的 restart host」：官方无该 API，只有 plugin_manager 的 restart-required 提示与 HMR fullReload → loader.exit()；CLI/桥均无 restart 方法。已给出 file:line 链路并区分 fork 定制与官方机制，未拉上游最新代码核对。 (12/06)
- **T44** [done] 复用既有模式（工作台分支的 ids 计算），不改工作台模式的 hiddenWorkspaces 语义；不动置顶区布局与数 — 修复移除工作区不生效：多根行按全部根路径删除所有 dsh 登记，本地隐藏键覆盖 group/flat 且工作台模式也生效；守卫、回归测试、离线复现全通过，已同步运行 profile。 (12/06)
- **T45** [done] 分析「重启还是白屏」的最新日志，定位根因并给出带证据的结论 — 定位「重启还是白屏」：F10/F11 修复只在工作区源码，安装版 out/main.js（12/5 20:17 旧产物）仍把聊天页清成 about:blank 且无 _hostWasRunning 挂钩；Host 重启不替换 IDE 主进程代码，故 09:46 强杀后空窗期仍白屏。日志/进程/安装版代码三方证据齐备。 (12/06)
- **T46** [done] 分析开源 DSH 源码中 VS Code/desktop 的部署流程，并对比本项目的差异 — 对比开源 DSH Desktop 部署流程与本项目：上游把打包/签名/发布/灰度拆成独立人工授权链路（apps/desktop packaging/publishing/desktop-publisher 文档），Desktop 是 Electron 壳+独占 desktop profile；本项目是 VS Code fork 自带 dshHarness，用 .ci/package-win-exe (12/06)
- **T47** [done] 判断直接把修改部署到安装版 resources/app/out 是否合理，并说明 dsh 源码中如何处理安装代码更新 — 判定直接改安装版 out 只适合临时验证：out 属安装包资产、checksums 不含 main.js 故短期能跑，但绕过发布守卫/签名、下次整包升级会覆盖。上游 dsh 把签名后不可变的安装代码（app.asar/dsh + integrity sealing）与按版本/指纹协调的可变 profile 分开治理；内核 out/main.js 无热更通道，只能整包发版。 (12/06)
- **T48** [done] 开始修复：把已完成的 F10/F11 白屏修复落地到运行中的 VsSaros，使重启/强杀场景不再白屏 — 按用户批准 A 方案把 F10/F11 补丁精确写入安装版 out/main.js 并重启 IDE；两轮强杀实测：断线显示本地占位页/重启状态页而非白屏，且数秒内自动重载恢复。类型检查、13 项单测、node --check 均通过；当前运行版页面正常。属本机热修，下次整包升级会被覆盖。 (12/06)
- **T49** [done] 分析 dsh 侧左下角「账户信息 UI」丢失的原因，给出带证据的结论 — 定位左下角账户信息 UI 丢失：运行 profile 的 chat-surface 被回退到 0.2.475 实体拷贝，账号 chunk 仍走旧延迟批，GUI 实证跑的是旧版 (12/06)
- **T50** [done] 分析左侧栏「置顶」会话 UI 丢失的原因，给出有证据的结论 — 定位置顶 UI 丢失为运行 profile 的 chat-surface 被 pnpm 按 lock 回退到 0.2.475；源码与 IDE 目录均含置顶区，Host 未重载非主因；未改代码/未部署/未重启 (12/06)
- **T51** [done] 升级 dsh runtime 到最新版本 — 仓库内 bundled 升到 0.2.3-alpha.4 并完成 prepack/守卫/隔离 Host+GUI 验证；发现 cordis 4.2 下随包插件不兼容，未部署运行版 (12/06)
- **T52** [done] 修复 dsh 侧左下角「账户信息 UI」丢失：把运行 profile 的 chat-surface 同步到已验收的 0. — 用 dsh-plugin-deploy --changed 把 chat-surface 0.2.499 同步到运行 profile；真机 GUI 已显示 vssaros 账号入口、rev=5e3fb85e18c6，未重启 Host (12/06)
- **T53** [done] 修复 0.2.3-alpha.4 runtime 下隔离 DSH 启动时随包插件的报错 — 修复 alpha runtime 下 4 类插件报错（surface 导出/root 访问/tool registry 竞态/bridge 静态 inject），bump 4 个插件版本并重建种子；隔离 DSH 四类报错清零、Web GUI HTTP 200、守卫与类型检查全绿，未部署运行版 (12/06)
- **T54** [done] 修复运行 profile 的 chat-surface 回退问题，避免下次升级 IDE 后重启时置顶 UI 再次丢失 — 运行 profile lock 已重算自洽、真机 GUI 置顶区恢复；源码新增启动期漂移检测+随包 pnpm --lockfile-only 重算与 4 项回归，typecheck 与 27 项单测全绿，未重启 Host (12/06)
- **T55** [done] 说明如何从根本上解决置顶 UI 在升级后、重启时复发的问题。 — 给出产品级根治方案：随包产物单一真源、兼容旧 profile 的事务迁移、安装后统一对账和真实 Windows N→N+1 发版门禁；未实施或发布。 (12/06)
- **T56** [done] 查清 session-feee9475-5afb-4774-85dc-296da4ab5a43 在 worktree 中 — 查明该会话 worktree 图标缺失根因：create_worktree 与官方 Forge 投影体系不相交，附会话日志、源码 file:line 与 GUI DOM 实证 (12/06)
- **T57** [done] 修复 worktree 图标不显示：让会话行的 badge 与补位图标在 forgeWorktree 为空时回退读官方 — 修复 worktree 图标：两处渲染入口回退读 row.projections.values.worktree.created[]，单测/守卫/离线复现/真机 GUI 全验收 (12/06)
- **T58** [done] 提交当前改动、push 到远端、merge 到 main — 两个提交推送到工蜂与 GitHub 的 main；本地/工蜂/GitHub 三方 main 均为 7cce15eb2b0，工作区干净，类型检查与守卫通过，无需额外 merge（本就在 main） (12/06)


## User requirements / 用户要求
<!-- card id=requirements kind=requirements rev=21 updated=2026-12-21T02:18:26.275Z -->

- **Q1** [done] 桌面助手仅使用官方自动电脑操作；旧 dsh-computer 及专用中继、托盘退役，远程被控和 nut-js 保留。受支持的 VsSaros 默认配置在新装和首次升级时默认启用一次，用户之后关闭不重开，不预授应用访问或系统键鼠权限。
- **Q2** [done] Master 项目首次成功开张后须通过 followup 自动开始总管首轮，无需用户先发消息；已有总管和目录占用的拒绝分支不唤醒会话。
- **Q3** [done] 凡聊天显示「完全权限」（含 Windows 兼容降级），自动批准所有 DSH 会话工具授权（含 LightAI 生图）；不代答普通提问，不预授登录、独立应用访问或系统权限。
- **Q4** [done] 深度 PTC 聊天末尾的「本次任务」默认显示为一行缩略卡，用户点击整行才展开完整内容，再点收起。
- **Q5** [done] 深度 PTC 的「当前上下文中的 Skill」卡片默认整行缩略，点击整行展开和收起；保留加载数、待移除提示及原有技能操作。
- **Q6** 将会话产出的报告、总结和文档自动沉淀到知识库，作为 VsSaros 产品功能实现，不以会话提示规则替代。
- **Q7** [done] 随附 Deep PTC 仅在用户明确要求时生成结论：复用交付 Skill、HTML 文件交付和聊天卡片；正文含背景、解决方案、离线 Mermaid 设计框架和参考文献。仓库实现须隔离验证，不安装到当前运行宿主。
- **Q8** [done] Master 登记执行成员仅在用户或总管明确要求时，于任务收尾交付含背景、解决方案、离线 Mermaid 流程图及参考文献的 HTML。附件和缩略卡只在执行会话展示；沿用既有回报、闸门与认领，改动只在仓库及隔离环境验证。
- **Q9** [done] 会话顶部「在应用中打开 → VsSaros」打开该菜单所属会话的工作区；优先复用匹配的 IDE 窗口，无匹配时新开，不聚焦无关工作区；左上角 IDE 快捷入口保持原行为。
- **Q10** [done] 插件管理页签须随包安装：官方 @deepseek-ai/dsh-client-ui-plugin-manager（settings.section 注册者）必须完整随 dsh-runtime 分发，dev 与正式包都不得依赖用户外部安装；构建期自愈与发布守卫共同保证。
- **Q11** [done] 官方插件页的「已安装」等页签须随包可用：@deepseek-ai/dsh-client-ui-connectors（plugins.tab 贡献者）必须随种子安装并登记进 bundles；构建期与发布守卫防止再次丢失。
- **Q12** [done] VsSaros 自建「官方插件」页也须有「已安装/连接器」页签：与官方 plugins 面板同款页签栏，已安装视图沿用内置配置/实验性分区，连接器视图读 Host listBundles 真源。
- **Q13** dev 与安装包共用仓库根 profile-seed 的官方实验 bundle 默认口径；prepack、增量种子、发布守卫、首启覆盖守卫须对账同一清单，防止 dev 新装时与正式包漂移。
- **Q14** 时间线（@deepseek-ai/dsh-timeline）作为产品默认开启的实验性插件，与 Forge/会话搜索/语音输入一同列入官方实验 bundle 单一真源，并随 profile-seed 分发；dev 与安装包共用该口径。
- **Q15** [done] 插件管理入口须随包可用：官方 @deepseek-ai/dsh-client-ui-plugin-manager 必须完整随 dsh-runtime 分发；0.3.0-rc.1 上游移除 settings.section 后，构建期补丁须恢复「设置 → 插件管理」并随运行时与 profile-seed 分发，dev 与正式包都不得依赖用户外部安装；构建期自愈与发布守卫共同保证。
- **Q16** [done] F60 知识库修复会话交付 HTML 文档看不到详细内容：新增零依赖 HTML→Markdown 正文提取并接入归档写入器；启动持库锁时按归档键给历史「仅原件，未提取正文。」托管笔记补正文，同一键重放也补写。验证：真实库副本 18/18 补写、写入器 9/9、插件清单 137/137、作用域 12/12、源码完整性 21/21、类型与分层检查通过；宿主回归与 check-all 各 2 项失败经 HEAD 基线对照为既有问题。未部署、未重启宿主。


## 右侧栏目录的入口范围
<!-- card id=c4 kind=setting category=product rev=1 updated=2026-12-17T09:14:31.655Z -->

- **R20** 右侧栏目录默认按稳定身份只展示常用独立入口，不展示任务专用、重复或无独立用途的卡片；保留页面注册、既有资源/任务打开能力与用户偏好。
- **R21** 新增目录入口需随所属插件显式确认可独立使用，来源未确认的目录卡片默认隐藏且不删除。
