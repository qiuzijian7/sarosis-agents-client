# @vssaros/dsh-agents 版本记录

2026-11-06 起，版本说明写在这里，不再追加到 package.json 的 description：插件管理器的 `list_bundles` 会把 description 原样交给模型，之前这段累计到 2 万多字。

## 0.2.407（2026-12-24）

- **主管（supervisor）链路**：新增 supervisor / supervisorReport / supervisorTools 与对应回归，入口登记新的随包产物；chat-surface 侧补 supervisorBoard 与工作区 UI 覆盖。
- **版本快照同步**：两个 HTML 的 `data-agents-version` / `data-chat-surface-version` 跟随本次 bump。

## 0.2.406（2026-12-14）

- **随包团队插件**：新增 vendored agent-teams 包并同步插件清单与发布守卫口径；master 相关入口与回归按新装配调整。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` 跟随本次 bump。

## 0.2.405（2026-12-14）

- **随包 dsh 0.3.0-rc.1**：官方包结构与依赖口径同步，patch 锚点与实验 bundle 清单按新版复核；版本快照与工具口径保持一致。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` 跟随本次 bump。

## 0.2.404（2026-12-12）

- **飞书官方 CLI 通道**：新增 feishuCliTransport 适配与官方 CLI 回归，飞书凭据与适配层同步；保留既有入站链路。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` 跟随本次 bump。

## 0.2.403（2026-12-11）

- **Master Bot 会话接线**：botSession 与执行成员作业策略、路由回归同步；随包插件版本与工具快照保持一致。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` 跟随本次 bump。

## 0.2.402（2026-12-10）

- **随包插件与宿主启动链路同步**：botSession / index 与 dshHostSupervisor、dshPluginActivation、profile 种子一同更新；模式清单与工具快照保持一致。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` / `data-chat-surface-version` 跟随本次 bump。

## 0.2.401（2026-12-06）

- **随包插件版本收口**：配合 `0.2.3-alpha.4` bundled runtime 升级与随包产物统一，preset 生成物与清单保持与生成器真源一致。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` / `data-chat-surface-version` 跟随本次 bump。

## 0.2.400（2026-12-03）

- **删除两份 VsSaros 自定义 preset，回归官方四档**：`cordis.presets.yml` 收成空 patch（`[]`），`vssaros-standard` / `vssaros-ptc` 不再生成；`preset-sync.mjs` 的 `MODE_PRESET_IDS` 只保留 `standard / ptc / minimal / cordis`，并移除 `OUR_PRESET_ID` / `OUR_PRESET_NAME` 等常量。`modePresetIds.generated.js`、bot 身份副本、chat-surface 头部/胶囊/会话视图与宿主侧投影一并同步。
- **版本快照同步**：两份 HTML 的 `data-agents-version` / `data-chat-surface-version` 跟随本次 bump。

## 0.2.399（2026-12-03）

- **修 `TOOL_EXECUTOR_UNAVAILABLE`（PTC 档执行器悬空）**：`cordis.presets.yml` 里 `vssaros-ptc` 的 PTC 执行器由已废弃的 `tool-presentation(mode: ptc)` 兼容选择器换成官方同款 `tool-executor-ptc`（`@deepseek-ai/dsh-tool-executor-ptc`）；host plane 的 `tool-executor-ptc` 是 `disabled: true`，旧写法让 `selectExecutor()` 抛错。生成器 `dsh-plugins/preset-sync.mjs` 同步换稿，并新增 `executorPlaneProblems` 守卫接入 check 主链。
- **版本快照同步**：`doc/agent-team-frameworks.html` / `doc/superagent-mockups/agent-team-usage.html` 的 `data-agents-version` 跟随本次 bump。

## 0.2.398（2026-11-28）

- **P0 收口（消除 `waitForBotId` 1s 轮询与 fail-open 权限降级）**：
  - `lib/core/presetRuntime.js` 新增两张进程内同步表：`creatingBotByPreset`（`createBotSession` 单飞 `sc.create` 在飞期间有效，`agent/created` 0ms 同步命中）与 `sessionBotHints`（`sessionId → botId` 有界缓存，在 `writeBotIdentity` 的 `setImmediate` 落盘完成前无缝桥接）。持久化投影 `vssaros-bot` 仍是最高优先级真源。
  - `lib/botSession.js` 在单飞锁内包裹 `beginBotCreationIntent(want, botId)` 并在创建返回时登记 `rememberSessionBot(sid, botId)`。
  - `installAllowlist` 改为 **fail-closed**：万一外部绕过单入口直调 `sc.create({ agentPreset: 'vssaros-shared' })` 导致无 bot 身份，或者花名册找不到该 bot，不再跳过 allowlist，而是传空列表 `[]` 收窄全部 host 扩展工具（只留基座官方工具）。
  - `watchAllowlist` 新增 `tools.guard` 执行面同步拦截：在 `restrict({ deny })` 之上按 `applied` 集合在派发前同步校验，防 `tools/change` 800ms 去抖窗口内的竞态调用。
- **8 份客户端身份副本同步 + 消费 v2 展示快照**：
  - `botIdentity.js` 与 `preset-sync.mjs --write-registry` 生成的 8 份 `sessionBotOf` 副本同步升级：① `vssaros-shared` 无身份记录时返回 `isBot: false, source: 'none'`（绝不把 `"shared"` 切出来当 Bot 名字）；② 有记录时把 `name / role / icon / color` 透出。
  - `client.capsule.js` 与 `client.botHistory.js` 在花名册找不到该 Bot（已删除或 API 404）时直接用 v2 展示快照兜底渲染。
- **清理工作区既有测试红灯**：重新生成 `presetBase.generated.js` 对齐 `0.2.2-rc.5` 基座锚点；同步 `doc/*.html` 的版本快照；更新 `run-agents-check.mjs` 中 `syncSerial` / `P2` / `P0-2` 的静态守卫以兼容计时探针，全量回归 **0 failing**。

## 0.2.397（2026-11-28）

- **修 `refreshPresetRouting` 入参（合组此前从未生效）**：调用方传的是 `scan.agents`，函数签名却是 `(scan, config)` ⇒ `scan.agents` 恒为 undefined ⇒ `sharedIds` 永远空、共享档一次都没注册过。新增的行为测试直接抓到了它（静态守卫抓不到：字面量 `refreshPresetRouting(scan` 是匹配的）。
- **测试补齐**：
  - `test/plugin-source.test.mjs` 新增 2 个行为用例：① 合组注册（共享档只注册一次、可委派 / 审查族独立、成员不再有自己的 preset、路由、运行期 persona/tools、`attachmentsOf(preset, botId)`、卸载清路由）；② 合组 + **lazy 默认模式**（共享档仍在首轮注册，成员不逐个注册）。
  - `run-agents-check` 新增：单入口按路由表请求 preset、身份绑定拿到**实际** preset（含 mismatch 场景）、共享档运行期 tools 含能力包展开。
- 结果：`plugin-source` 24/24、`run-agents-check` 307 passing（4 项既有失败）、`rooms` 81 / `rooms-restart` 5、`check-bot-identity` 107/107。

## 0.2.396（2026-11-28）

- **P0 期 4 补完（仍默认关闭）**：`capabilities` 不再排除出共享档 —— 能力包展开下移到运行期（`core/presetRuntime.js` 的 `effectiveOf` 用同一份 `mergeCapabilities` + `toDshTools`）；共享档成员的诊断仍按各自声明给出"未知能力包 / 能力预算"。
- `botDirectory` 快照增 `capabilities`（运行期展开的输入）。
- 人格热切换在**宿主侧**补 botId 兜底：共享档会话的 `presetId` 反查不到 bot 时，用 `vssaros-bot` 记录定位 agent（chat-surface 不用改，8 份逐字副本不动）。
- 守卫：`run-agents-check` 增 4 项（capabilities 不再排除 / 共享档诊断 / 人格兜底 / 运行期展开顺序）。

## 0.2.395（2026-11-28）

- **P0 期 4（默认关闭）**：`config.presetGrouping: 'shared'` 时，把"非委派、可开子代理、**未声明 capabilities**"的 bot 并入 `vssaros-shared`（只注册一份定义）；可委派 bot、审查族（`subagents: false`）、有 capability 包的 bot 保留独立 preset。不写该键 ⇒ 行为与 0.2.394 逐字一致。
- 新增 `lib/core/presetRouting.js`：`presetIdFor(botId)` / `setPresetRouting` / 快照；`botSession`（创建）、`rooms`（成员影子会话）、身份绑定统一走它（没有路由表时等价于 `presetIdOf`）。
- 身份记录写**实际 preset**：单入口把 `created.agentPreset` 传给 `bindIdentity`；`bindCreatedBotIdentity` 不再自算 `presetIdOf(botId)`（合组后会算错）。
- `attachmentsOf(preset, botId)`：共享档的 preset 后缀不是 bot id ⇒ 优先用调用方给的 botId。
- 共享档成员补诊断行（页面每个 agent 都要能显示 presetId）；共享档首启即 eager（否则每个新会话要等 10s 补齐）。
- **vssaros-skills 0.7.87**：`botIdOfScope`（读 `vssaros-bot` 投影）+ provider `agentIdOfScope`；`attachmentsFromAgentService` 支持第 5 个 `botId`；`skillSubsetFor` 接受 agentId hint。eager 模式下 botId 与 preset 后缀一致 ⇒ 行为不变。
- ⚠ 合组仍未真实开启（默认 off）：先按 `doc/preset-merge-migration.md` 的期 4 做一次真机灰度（共享档会话的归属/人设/工具面/技能子集四项）。

## 0.2.394（2026-11-28）

- **P0 期 2/3（运行期 persona / tools / skills，默认不启用）**：`toPresetDefinition(agent, { shared: true })` 生成**共享档**定义（`vssaros-shared`）——官方基座（含 delegation）+ 一条"运行期人设行"（`persona: ''` 保持角色判据、`runtimePersona/runtimeTools: true`），不再写本 bot 的 persona/tools/skills。静态分支逐字不变（零回归）。
- **新增 `lib/core/presetRuntime.js`**：`botIdOfAgent` / `waitForBotId` / `runtimePersonaOf` / `runtimeToolsOf` / `runtimeSkillsOf`，全部"拿不到就退回静态"，不抛。
- **`lib/core/botDirectory.js` 扩展为完整快照**（`setBotDirectory(agents)` + `botOf`）：展示字段 + `persona/tools/skills` 一份目录；身份写入与运行期差异共用同一个源，Host 每次扫描刷新（缓存命中路径也刷）。
- **`applyPersona`**：共享档的人设段按会话（`vssaros-bot` 投影）取 bot 正文，再退回静态；静态正文为空但 `runtimePersona` 时也注册 section（否则共享档没人设段）。
- **`installSessionBinding`**：共享档没有固定 `agentId` ⇒ 等身份记录（`waitForBotId` 最多 1s）后按 botId 写身份 v2、选会话模型、把 `skills` 登记给 `vssarosSkills`（preset 行对所有 bot 是同一份，不能静态声明）。
- **`installAllowlist`**：`runtimeTools` 模式下名单按会话的 bot 记录取（等不到记录就不装，宁可宽也不装错）；静态模式行为逐字不变。
- **分组判据 `usesSharedPreset(agent)`**：`subagent: true`（官方按 preset 点名）与 `subagents: false`（组不存在才是真闸）都保留独立 preset，其余可共享。`NOTE_KINDS` 增 `shared-preset` / `shared-delegation-conflict` 两类。
- ⚠ **本期不登记 `vssaros-shared`**（`presetIdOf()` 与注册链路不变）：期 4 还需要处理 `attachmentsOf(preset)`（按 preset 反查 agent 的旧口径）与 `isBotPresetId`（共享档不能当 bot 判据），见 `doc/preset-merge-migration.md`。

## 0.2.393（2026-11-28）

- **P0 安全增量（不改注册链路）**：新增 `lib/botSession.js` —— Bot 会话的唯一创建入口（preset 解析 / `sc.create` / 身份绑定 / 失败归一 / 同 preset 串行）。`tools.js` 的 `agent_open_session`、`agentSession.js` 的 IM 派发、`assignments.js` 的委派、`rooms.js` 的成员影子会话全部改走它；群自己的会话（无 bot 身份）保留 `sc.create` 直连。目的：P0 合组后 preset id 不再能推出 botId，创建点不必再逐个改。
- **身份记录 v2**：`plugin:vssaros/bot-identity` 除 `botId/presetId` 外携带 `name/role/icon/color` 展示快照（`lib/core/botDirectory.js` 由 Host 每次扫描刷新，`agentDisplayOf` 派生 `color`）⇒ 花名册删/改名后，读取方（页面 / 会话列表）有数据可兜底（当前 UI 仍优先按名册匹配，接线是后续项）。v1 老记录照收（`v` 缺省 = 1）；`writeBotIdentity` 在"同判据但缺展示快照"时补写一次，已有快照则**改名不重写**（不产生每重启一条的记录）；投影 `stateVersion` 1 → 2（wire 形状变了，缓存必须失效）。
- **notes 指标化**：`core/agents.js` 新增 `NOTE_KINDS` / `CONVERGENCE_NOTE_KINDS` / `noteKindOf` / `noteCountsOf`；`/x/agents` 与 `/api/home` 的 JSON 多一个 `notesByKind`（`total / convergence / byKind / unclassified`）⇒ "还有多少类声明期差异"从翻日志变成可读数字，`convergence` 下降即收敛进度。
- **守卫**：`check-bot-identity` 增加 v2 记录/投影/wire 形状 + 单入口接线（含"包清单必须含两个新文件"）；`run-agents-check` 增加单入口行为（preset 解析 / place 透传 / mismatch / 缺服务 / 串行 / 身份绑定不阻塞 / 调用面）与 notes 归类（真实 notes 全覆盖 + `notes.push` 字面前缀静态扫描 + 未归类反向自证）。
- **P0 合组迁移清单与回滚**见 `doc/preset-merge-migration.md`（本次不动注册链路，等拍板）。

## 0.2.392（2026-11-21）

- **P0-1 keepAlive 常驻**：`hostSelfWatch.js` 识别 owner 记录「未来 mtime = 优雅分离」，且只接受 `hostPid` 属于本 Host 的标记；`detachedUntil` 未过期时不因旧父进程退出而自退，过期/崩溃/别的 Host 仍按真孤儿回收。补 3 项行为测试（未来 mtime、看护放行、过期回收）。
- **P0-2 preset 同步提速**：新增 `quickScanSignatureOf()`，只做 agent 根目录 + `.agent.md` 的 `mtimeMs/size` stat，不读正文；`syncPresets` 前置短路直接复用 `registrar.cache`，省掉重复的 6s 扫描、定义构造和 O(N²) 注册。签名不再含 `registeredKeys / eagerKeys / lazyFilled` 等运行期输出态；页面 GET 与删除后台同步走 100ms trailing debounce；lazy 补齐仍 `force` 真扫；卸载清定时器与缓存。
- **启动诊断守卫**：`dshPresetPlane` / `run-agents-check` 更新到稳定签名、缓存、force 与 provider 组合的口径。

## 0.2.391（2026-11-16）

- **发布收口 / 状态模型 / 可观测性**：新增只读 `GET /x/agents/api/rooms?diagnostics=1`，把运行生命周期、任务/验收生命周期、durable dispatch intent、存储租约与写错误分开投影；`schema=1` 独立于对外 `ROUND_SCHEMA=1`，不污染 progress / active / 工具结果。每个运行写穿稳定 `runId / attempt / cancelReason / trigger`；`followup` 前先落盘 `prepared` 派发意图，发送后转 `sent`，回合结束转 `settled`，取消转 `cancelled`，强杀重启把未确认意图收口为 `cut` 并明确「不自动重放」。`rebindRoom` 同步迁移 `runId` 与意图的 `roomId`。
- **P1 官方执行树 gate**：新增默认关闭、只读的 `official-team-spike.test.mjs` 与静态契约；必须从 `remote.agentPresets.list()` 动态生成 `allowedAgentPresets` 候选，不得手抄 18 个 Bot preset；门禁仍维持 `P1 gate=BLOCKED`，不写存量群、不双写 `group_goal`、不伪造 owner/caller、不替换独立影子会话。
- **P3 成本/写范围闸**：新增 `maxTurns / maxEstimatedTokens / maxWallMs / idleRelayLimit` 逐群设置与 `round.metrics`（prompt/output/token/工具调用/接力估算）；引入 `writeScopes` 的纯函数重叠判定和同文件写范围串行派发。预算超限输出可解释状态，不静默截断；CAS 语义仍只保护任务状态，不当作文件锁。
- **P2 三栏方案效果图**：新增 `doc/superagent-mockups/group-three-pane.html`，只做「对话 / 任务 / 验收」状态分离与只读官方任务板的效果稿，未落生产界面代码；浏览器按 1440 / 900 / 500 宽度验收。★ 文件名刻意不带 `mockup`：`.gitignore` 的 `*mockup*.html` 会把它挡在 CI 干净检出之外，静态门禁会假红。
- **发布门禁**：新增 `check-rooms-release.mjs` 并插入根 `check:dsh-plugins` 链；对两份 Team HTML 做版本快照校验，固定 9 项目标回归与 CDP smoke 清单；`check-plugins-tracked.mjs` 仍按并发改动约定只 `git add` 本轮自己的新增文件。

## 0.2.390（2026-11-14）

- **飞书 IM 会话归属**（并发工作区版本）：`ensureAgentSession` 新建会话带 `workspaceId`（取 `workspaceRegistry.list()` 首个工作区；无则 `ensure(dataRoot)`；再无退 `cwd`，与 `cwd` 互斥），并对新建/复用两条路径做幂等 `attachSession` 兜底 ⇒ 会话进入 `workspace.sessionIds`，不再成为侧栏孤儿。`run-agents-check` 增加 12 项归属/幂等/失败不阻断/反向突变行为断言。此条为发布收口补记，避免 `package.json` 版本已推进但 CHANGELOG 缺版本记录。

## 0.2.389（2026-11-14）

- **P3 群派发成本闸**：新增 `maxConcurrentTurns`（默认 4，可逐群 1–12 收紧，也可由 `createRooms({ maxConcurrentTurns })` 注入部署默认值）。`relay` 派发泵在 `running.size < maxConcurrentTurns` 时才启动下一位成员，释放一个名额才补一个；`@所有人` 不再一次把整组成员全部推给模型，排队成员不丢。建群/更新接口与 `roomView` 同步该字段；老房间回落默认 4。`rooms.test.mjs` 补归一化/HTTP/真成员限流行为，`run-agents-check.mjs` 补静态钉，去掉 `running.size < maxConcurrentTurns` 的反向突变已判红并恢复。
- **P1 官方 Team 运行时核验**（只读 CDP 探针，未改运行时）：当前 dev Host 已装载 `@deepseek-ai/dsh-client-ui-agent-team`，`remote.agentTeams` 仅暴露 `setEnabled`；`remote.subagents` 仅暴露 `prompt` / `interruptByUser`；`remote.agentPresets.list()` 返回 37 个 preset（含 `vssaros-coder` 等 Bot preset），但客户端没有「按 Bot preset 创建 continuable 后代」的公开方法。结合 `dsh-base` 默认未开放 `agent_preset` allowlist，`official-team-compat.test.mjs` 的 `P1 gate=BLOCKED` 继续成立：不迁移存量群、不双写任务板、不伪造调用方身份。后续若要迁移，需先做 Host 侧动态 `allowedAgentPresets` 配置与真实 subagent 生成/权限回归。

## 0.2.388（2026-11-14）

- **队伍群聊 P0 正确性**：① 群记录冻结、租约失效、落盘失败不再吞掉错误或返回成功；写口返回 409/503，后台保存统一捕获并允许恢复写队列。② 所有写动作先校验存储可写；`create` 串行化、`relay` 按 `callId` 并发/完成/重启重放幂等，不重复派发。③ 用户待派发消息、汇总计数与到期时间随 `agent-rooms.json` 持久化；`digest` 按实际消息条数累计并按「最长等待」定时派发，重启恢复计时、只唤醒一次。④ 同名群只在同一 workspace/cwd 内复用或判重。⑤ 同一成员影子会话创建 single-flight、回合串行，避免并发 relay 重复建会话/重复 `followup`。⑥ 新增 `POST /api/rooms { action:'cancel', id, callId? }`：中止在途轮次并调用官方 `Agent.cancel({kind:'user'})` 停成员活动回合，清理回叫、审批、等待与后台项；用户待派发消息保留。回归 `rooms.test.mjs` 74 项、`rooms-restart.test.mjs` 5 项、`run-agents-check.mjs` 227 项全绿，含保存失败与取消动作的反向突变。

## 0.2.387（2026-11-14）

- **「启用智能体团队协作」打开后 Bot 仍拿不到团队工具**：官方 `team_task_create/list/get/update` 由 `dsh-base` 注册在 host 层（带 `when: agentTeams.isEnabled(agent)`），而写了 `tools:` 的 Bot 会被 `allowlistDenyOf` 把没声明的 host 层全局工具 deny 掉 ⇒ 开关打开了模型也看不到工具。与 `mcp__*` 同口径改为默认放行 `team_task_*`（覆盖内置 Bot 与用户自建 Bot，不必逐个改 18 份 `tools[]`）；真不要的 Bot 写 `!team_task_*` 排除，官方 `when` 仍保证开关关闭时工具不可见，不扩大默认工具面。守卫 `check-agent-tools.mjs` 判据 D + `test/run-agents-check.mjs` 钉住放行行为与官方工具名漂移（去掉放行即红）。

## 0.2.384（2026-11-12）

- 删除 agent preset 里遗留的 `tool-subagent-list-agents` 行：rc.2 的 `@deepseek-ai/dsh-tool-subagent-control` 已无 `./list-agents` 子路径导出，该行在 preset plane 判 `never started` ⇒ `agent-preset/invalid`，新建会话被拒。`list_agents` 由主包 `apply()` 自己注册，无需单独一行。

## 0.2.350（2026-11-06）

- `/api/rooms` 群视图的 `members[]` 加 `sessionId`（该成员在这个群里的会话，开过才有）：侧栏点「正在群里干活」的 bot 时，chat-surface 据此直接打开它在群里的那条会话（用户报「正在执行任务的 bot，点 item 没有打开对应的对话窗口」）。只增字段。

## 0.2.349（2026-11-06）

- **群聊：迟到回复里 @ 的人没人叫**（真机：「@番茄钟 H5 开发团队 开发H5 番茄钟」）：管理员 Coder 被放行到后台写了 5 分钟，迟到回复里 `@Designer` 设计统计页、`@Tester` 验收首页，但 `noteTurnEnd` 只叫回「派活的人」（这次是用户，不是成员 ⇒ 谁也没叫），两人从没被叫到，需求停在半路。改为对齐 DS Bot `lateRoomReply`「派活的人和它点到的人接着答」：迟到回复里 @ 到的成员合成一条「新开一轮」去做（`callNamed`，判据同本轮接力的 `callsFrom`）；relay 里按点人的成员成批，这批做完叫回它看结果。回归测试 `rooms.test.mjs`（去掉调用即红）。

## 0.2.348（2026-11-06）

- DS Bot 导入：本机真实团队预览发现 DS Bot 的 id 是 `session-<hex>`（DSH 会话 id）⇒ 起 id 时先去掉 `session` 前缀（原来都成了 `dsbot-session…`，8 位里只剩 1 位有区分度）。

## 0.2.347（2026-11-06）

适配层（superagent v2 第 8 项）。
- **团队总线契约修订 2**（`lib/teamBus.js`）：`version` 仍是 1（老消费者只认 1，改它等于把老版 SuperAgent 踢出去，违背「只增不改」）；新增 `revision: 2`、`features`、`presetOf(botId)`（与本插件注册 preset 同一个函数，SuperAgent 不必再照抄命名规则）、`describeBot(ref)`（名册卡片含 model / preset / 工作区）。老总线原地补齐，订阅不丢。
- **DS Bot 团队离线导入**：`vssaros-agent import-ds-bot [--ds-home <目录>] [--apply] [--json]`（规划 `lib/core/dsBotImport.js`、读写 `lib/importDsBotTeam.js`）。导：名字、角色、人设、工作目录、skill 能力（含 pack 里的，落成 `dsbot-<名>` 技能）、记忆事实（进收件箱）；不导：密钥（只列名字）、MCP 能力、私密 Bot、模型（报告写明原模型）、会话数据；群只列出（成员换成新 id）。默认只预览；`.agent.md` 带 `imported-from: ds-bot:<原 id>`，重复导入全部跳过。
- NOTICE 补 `lib/core/dsBotImport.js`；agents 自检纳入 `team-bus` / `step-memory` / `ds-bot-import` 三个包内单测（此前没跑）。

## 0.2.346（2026-11-06）

团队步骤技能改由模型提炼（superagent v2 第 7 节的核心承诺；以前按模板把报告原样拼成 SKILL.md）。
- **提炼**：`lib/stepDistill.js` 一次性调用 `llm.stream()`（不开会话、90 秒超时），模型按「什么时候用 / 做法 / 踩过的坑 / 怎么验证」写，并自报风险；提示与解析在 `lib/core/skillDistill.js`（纯函数）。模型依次取：插件配置 `distillProvider` + `distillModel` → 步骤会话当时的模型（证据新增 `sessionId`）→ bot 在 .agent.md 里的模型。
- **相似去重发版本**：与该 bot 已有技能（生效 + 草稿）比对，模型点名（`sameAs`）或文字相似度 ≥ 0.6 ⇒ 不新建：已生效的出 `version + 1` 草稿，批准后替换生效版、旧版留 `SKILL.v<N>.md`；还没批的草稿直接用新证据更新。
- **风险分级**：模型自报与规则判定（密钥 / 发布推送 / 删除 / 外发 ⇒ high；跑命令 / 联网 / 装依赖 ⇒ medium）取较高，连同理由写进 frontmatter（`metadata.risk`、`riskReasons`），返回给 superagent 面板显示；所有草稿仍要人批准。
- **退回模板如实标记**：模型不可用或答得不对 ⇒ 模板草稿 + `distilled: template` + 原因（`distillError`），不装作提炼过。
- `rememberStep` 改为 async；`skillDraftOf` 删除（全仓只剩这一条写技能文件的路径）。

## 0.2.345（2026-11-06）

- **群目标（对齐 DS Bot `group_goal`）**：`lib/core/goals.js`（纯函数）+ `group_goal` 工具，挂在每位成员的影子会话上、只有当前管理员能用。`start` 写下目标 / 完成标准 / 规则 / 按顺序的阶段（每阶段有完成标准和分给成员的任务）；`pass` 附证据进入下一阶段，`rework` 写明缺什么把任务退回，`revise` 只改未通过的阶段，`complete` 要求全部阶段通过。管理员的群提示词带整份账本与职责，成员只看自己在当前阶段的任务；任务状态随「管理员 @ 它 ⇒ 进行中」「它交回 ⇒ 已交付」推进。每次操作记一行进群聊记录。
- **自动催进**：一轮结束、群里没人在干活、目标还没完成 ⇒ 往群会话投一条「目标检查」，新开一轮叫醒管理员；有进展（用户说话、成员干活）清零，连续 2 次没进展或管理员回 [PASS] ⇒ 停下等用户（`goal.idle`）。
- **长任务提前放行（P2，对齐 DS Bot ROOM_WORK_GRACE_MS）**：成员开始调用工具后 `ROOM_RELEASE_MS`（2 分钟）还没干完 ⇒ 这一轮不再等它（`working` 节点），本轮照常结束；它干完时结果记进群聊，并往群会话投一条「新开一轮」的消息（`form: room-callback`，不进人的收件箱），叫回派活的人（没有派活人时、有进行中的目标就叫管理员）。同一批里有被放行的成员时，本轮不提前叫回派活人。

## 0.2.344（2026-11-06）

群聊接力闭环（对齐 DS Bot `groups.js`）：让「开发 → 测试 → 打回开发 → 复测」能在一轮里跑完。
- **做完自动叫回派活的人**：成员 @ 了一批人，这批人都说完、至少一位调用过工具（`turnWorked`）、且都没再 @ 别人 ⇒ 把派活的人重新叫进本轮（提示「X 完成了你交代的工作」），状态节点记一行「叫回 …」。
- **只拦空转，不拦有效返工**：去掉写死的「每人 2 次、bot 互叫 6 次」；改为连续 `ROOM_IDLE_RELAY_LIMIT`（6）次「叫人的一方没调用工具」的接力就停（状态节点 `paused`），有人干活就清零。总上限放宽为每人 12 次、互叫 40 次，只防失控。
- **接力规则进群提示词**：先 @ 下一位并请他做完再 @ 下一位；你 @ 的人做完会交回给你处理，返工就 @ 对方写清问题；被要求做事就当场调用工具，结尾写证据。

## 0.2.343（2026-11-06）

- 建群按名字去重（真机：两个「番茄钟 H5 开发团队」并排）：给了群名、且已有同名群（去首尾空白、不分大小写）时，不再另建，而是在那个群里编辑——成员换成这次给的（加进新的、移出没列的，被移出成员的影子会话照旧归档），给了公告 / 模式 / 管理员才改，原管理员还在群里就保留，被藏起来的群重新露出。返回值带 `reused: true` 与 `added` / `removed`（成员名）。没给群名（自动起名）的照常新建；同一个 `originTriggerId` 的幂等不变。
- 改名撞上已有群名 ⇒ 409 拒绝。

## 0.2.342（2026-11-06）

- MCP 工具默认对 bot 可见：以前写了 `tools:` 的 bot 会把全部 `mcp__*` 一起藏掉（白名单只认精确名，MCP 工具名因用户而异）。现在 `mcp__` 开头的默认保留，bot 不要时写 `!mcp__*` 或 `!mcp__某服务__*`。
- `tools:` 支持 `prefix*` 通配（如 `workflow_*`）与 `!name` / `!prefix*` 排除（排除优先），见 `core/agents.js toolRulesOf`。
- 群成员的工具审批由群接住（对齐 DS Bot「等你审批」）：`approval/request` 以 prepend 挂在 DSH 自带审批框之前，群成员影子会话的请求挂起成待审批，轮次输出新增 `approvals`、状态节点新增 `approval`；`POST /api/rooms { action:'approve', id, choice:'allow'|'reject' }` 回答。等审批期间不算「没有进展」；最多等 15 分钟（`ROOM_APPROVAL_MAX_MS`），过时按拒绝；请求撤销按取消。有待审批的群一直出现在 `?active=1` 里（那一轮已被清理时补一条 `approvals:<群>` 活动项），群已不等的迟到成员也能被批。

## 0.2.341（2026-11-06）

- 修真机「开始制作番茄钟 H5 应用」没结果：Coder 写了约 12 分钟代码，群聊在第 240 秒判它超时、本轮回复为 0，它随后完成的回复无人接收而丢失。
  - 成员等待改为按进展计时：成员会话每产生一个事件就重新计时，240 秒毫无动静才算超时；硬上限 30 分钟（`ROOM_REPLY_MAX_MS`）。
  - 群已不再等待、成员之后才完成的回复记进群聊记录（`late: true`），下一轮成员能看到，Bots 行预览也会显示。
- 群这一轮结束后把成员回复写成助手正文（`relayAnswerText`）。DSH 会把结束回合的过程折叠成「已完成，用时 …」，原来正文为空，折叠后什么都看不到。

## 0.2.340（2026-11-06）

- description 缩成一段现状摘要（20651 → 644 字），原有内容移到本文件；`run-agents-check` 新增守卫：description ≤ 1000 字、CHANGELOG.md 随包发出。

## 0.2.336 – 0.2.339（2026-11-06，群聊一致性）

- 统一轮次状态 `roundStatusOf`（sent / replying / done / cut / failed，中断优先于失败），工具结果、`?progress=`、`?active=1` 同口径带 `schema / status / statusLabel` 和关联 id（`originTriggerId / fromSession / sourceMessageId`）。
- `agent-rooms.json`：同拍合并写、`flush()` / `close()`、读到更高版本只读冻结、载入时裁剪；单写者租约 `agent-rooms.json.owner`（最新载入的实例接管，被接管的实例转只读）。
- 被重启打断的轮次按群归档（每群 20 轮，删群一起删），工具卡可从 `?progress=` 补回回复。
- `postToRoom` 幂等：id = `room-post:<来源会话>:<来源消息>`，转投前查群会话的待处理队列和历史。
- 建群拒绝两个同名成员。
- 跨插件契约：`dsh-plugins/contracts/group-activity.schema.json`。

## 0.2.339 之前

下面是 0.2.339 之前 description 的原文（只在每条新版本处断开段落）。

VsSaros agents module for DeepSeek Harness: registers ~/.vssaros/agents/<id>/.agent.md as dsh agent presets (persona via a system-prompt section, model as a per-session selection (lib/modelSelection.js)), in-session persona hot switching, lifecycle tools (agent_list/open_session/switch_persona/stop/message/read_chat), dual-surface page (sideview roster + editor detail with 委派/授权/群聊/记忆 tabs), assignment runtime (concurrency cap 8, durable ledger), group chat (steer dispatch + turn-stopping transcript), approval templates, memory with optional Git versioning, workspace grants (cwd gate), durable outbox (unknown-outcome never auto-resend). Data contract: src/vs/sessions/contrib/agentStudio/common/agentMdFormat.ts. 2026-10-19 (0.2.42): dsh 侧现在也列得出**内置 agent** —— 新增 `config.agentsBuiltinRoot`（Host 启动期由代码真源 `common/builtinAgents.ts` 生成 md 副本到 runDir，再由覆盖层注入该绝对路径；`resources/.agents/agents/` 已随「单一真源」收敛删除，Host 读不到产品源码 ⇒ 只能这样交付，与 skills 的 `bundledSkillDir` 同一类道理）。扫描改为 `scanAgentsFromConfig`：内置 + 自定义两个根合并，**同 id 时自定义优先**（用户改过的内置 agent 必须赢）；没注入内置根 ⇒ 退回只列自定义（不报错）。

0.2.68 修人格切换的显示名匹配：agent_switch_persona 原先只按 agent id 精确匹配（knowledge-base-expert），而模型常传中文显示名（知识库专家）⇒ 直接报「未知人格」，模型于是误判「没有这个 agent」（接着调 agent_list 看到的是英文 id，仍然对不上）。现在 id 优先、找不到再按 name 匹配一次，且失败时的错误消息会列出全部「id（name）」对照供模型自我纠正。

0.2.69 修 frontmatter 解析器不支持 YAML 块列表（严重）：buildAgentMd 把 tools/skills 写成多行列表（key 换行后跟若干缩进 - item），而 parseFrontmatter 只有行级标量正则 ⇒ 列表项整段被丢弃（meta.tools/meta.skills 都是空串 ⇒ listValue 得 []）⇒ 每个 agent preset 的 persona 行都没有 tools allowlist（等于全开，安全边界形同虚设）。实测 knowledge-base-expert：tools 本应 18 项、skills 本应 10 项，两者原来都读成 0。

0.2.70 修 0.2.69 的连带回归：tools 读出来后暴露了另一层问题 —— .agent.md 的 tools 是 VS Code 口径（file_read / file_write / search_files / terminal / patch），dsh 完全不认识（真机日志「agent knowledge-base-expert 的 tools 里有 dsh 不认识的名字，已忽略：file_write, file_read, search_files, terminal…」），整批被忽略等于 allowlist 变空。现在 toDshTools 做口径映射（file_read→read、file_write→write、patch→edit、search_files→glob+grep、terminal→bash），且映射名与原名一起传（原生同名的 kb_* / codebase / feishu_* / browser / unreal_* 靠原名生效，真不存在的 vision_analyze 被忽略也不影响其它）—— 最坏情况只是多几个被忽略的名字，不会把 allowlist 弄空。实测 knowledge-base-expert：18 项 → 23 项，persona.config.tools 前 5 项 write/file_write/read/file_read/glob。

0.2.71 把映射表补全（按 Host 日志「不认识的名字」逐条核对，覆盖全部 18 个 agent）：① codebase 系旧名 9 个（search_code/search_graph→codebase_search、query_graph→codebase_deps、trace_path→codebase_trace、get_architecture→codebase_architecture、get_code_snippet→codebase_snippet、get_graph_schema→codebase_schema、index_repository→codebase_index、index_status→codebase_index_status）；② 用户自建 workflow agent 的 Claude/Cursor 风格 6 个（read_file→read、write_to_file→write、replace_in_file→edit、list_dir→glob、grep_search→grep、use_skill→skill）。刻意不映射（无对等物，映射即撒谎）：detect_changes（插件只有 hotspots＝入度/出度最高，语义不同）、manage_adr、check_index_coverage、web_search、web_extract、clarify。vision_analyze/video_analyze/extract_video_frames 本来就存在，无需映射。现在块列表会被拼成逗号分隔串（下游 listValue 口径不变，同时兼容旧的单行 skills: a, b 写法）。

0.2.76（2026-10-20，记忆线）：① 记忆口径收成**单一真源** lib/core/memoryLimits.js（此前 frontmatter 解析 / 草稿校验 / 夹值三处各写一份，改一处忘一处时页面显示的上限与实际注入的上限会静默分叉）；② 修**人设正文为空的 agent 记忆与 tools allowlist 双双失效**（角色判定从「persona 非空」改成「有 persona 键」——toPresetDefinition 无条件生成人设行，空正文的那些行原先会落到 applyTopLevel（在 preset 作用域里重跑顶层逻辑）；症状就是记忆页签写着「常驻注入 40 字符」而 agent 完全读不到）；③ 记忆页签显示**装配时的真实口径**（served / frozenSessions / ready，与上限对账，不一致会提示 preset 可能未重建）；④ gitLogOf 复用同一次 git status（一次页面加载少 4~5 个 git 子进程）+ 历史条数支持 ?limit=（缺省 20、上限 100）；⑤ memory-chars:0 时不再起 60s 定时器，裸写 memory-chars 不再被当成关闭；⑥ 文案点明「与 AgentMemory 检索库互不写入」。新增守卫 dsh-plugins/check-agents-memory.mjs（62 项，含反向突变验证）。

0.2.77（2026-10-20，记忆线 P1）：① 记忆页签新增「从记忆库导入草稿…」—— 从 AgentMemory 网关 POST /provider/searchMemory 拉一批条目拼成 MEMORY.md 草稿，**只填进编辑框、不落盘**（人删改后按「保存」才写，沿用「提交只能人按」的纪律）；网关地址只认 config.agentMemoryGatewayUrl / VSSAROS_MEMORY_GATEWAY_URL / AGENTMEMORY_URL / AGENTMEMORY_PORT，**不猜端口**（猜错会读到别人的库）；空库如实说，不冒充成功。② 守卫扩到 62 项（导入契约 + IDE 侧注入开关三处对齐）。

0.2.100（2026-10-21，群聊页布局重做）：群聊页（/x/agents/group/<id>）按 DeepSeekBot v3 桌面版重做 —— 左栏 236（Agent 列表 + 群聊列表，可折叠）/ 中间栏（**居中岛屿胶囊 header**（不是实心条）+ 消息栈 min(560px, calc(100% - 84px))（不是居中大列）+ **胶囊 composer**（radius 25 / min-height 50 / 发送键 34×34 圆钮绝对右下）+ 底部工具条）/ 右栏 320（**记忆 / 演化 / 版本 / 分支** 四个 DSB 标签 + 我们另有的 成员 / 工作）；响应式：≤1080 右栏变「点开才覆盖」的抽屉、≤860 左栏自动折叠。消息分组口径改成 DSB 的 message-groups.ts（同作者 + 同天 + 相邻 ≤15s + 组跨度 ≤180s + 每组 ≤8 条 + at 不得倒流）—— 此前用的是自定的 5 分钟合并，与 DSB 不一致。补齐：建群 / 邀请 / 移出 / 待确认区 / 解散 / 群头像（居中裁方 256×256 后压到 96KB 以内）/ 四档唤醒策略（all·mentions·digest·silent）/ digest 阈值 / 未读红点 / 已读上报 / 工作四组 / 记忆首屏自动加载。⚠ 内联 onclick 用到的函数必须挂 window（定义在 IIFE 里不挂出来 ⇒ 按钮点了静默无反应且不报错）。守卫：p3-153 静态契约扩到 25 项 + 新增 p3-166 真浏览器几何与交互 22 项（含 8 条反向突变验证：改宽度 / 改分组阈值 / 改组大小上限 / 改组跨度 / 摘 window 绑定 / 删标签 / 改胶囊半径 / 抽屉不绝对定位 —— 全部能被抓住）。

0.2.108（2026-10-21，**把群聊页接进 agent 工作台的中间栏**）：此前 DSB v3 三栏群聊页只挂在独立路由 /x/agents/group/<id>，而 AGENTS 工作台的「群聊」签仍是 2026-10-16 那套旧的内联面板（左群列表 + 右 transcript + 建群表单）⇒ 用户「打开 agent 工作台」看到的是旧 UI ✗。现在：① 「群聊」签的内容换成**同源 iframe 承载 /x/agents/group/<id>**（同一个群聊只留一套 UI）；② **默认落点改为群聊签**（有群时概览签收起）—— DSB v3 桌面版的中间栏就是群聊页；③ 旧的内联群面板与其脚本（groupSend / groupCreate / renderGroupList / renderTranscript）**下线**（p3-06 加了反向断言钉住它不许复活）；④ 焦点交接 group:<id> 改为切 iframe 的 src；⑤ 一个群都没有时群聊页直接以「新建群」弹层开场。⚠ 承载用 iframe 而非内联：groupPage 的脚本会挂 window.*（note / openNewDialog…），内联会与详情页的 note() 抢全局 ⇒ iframe 天然隔离 ✓。

0.2.109（2026-10-21，**群聊页跟随宿主主题**）：群聊页原先自带一套写死的浅色皮（--gp-bg:#f7f7f8 等 10 个变量 + 30 余处硬编码色）⇒ 塞进 IDE 的深色外壳里就是一块白底 ✗。现在 --gp-* 全部指向 --vscode-*（VS Code 主题变量：editor/sideBar 背景、foreground/description、panel/input 边框、button/list/focus/textLink/charts/diffEditor…），字体改用 --vscode-font-family/-size；不在 IDE 里（浏览器直开 / dsh 全窗）⇒ 落到 fallback（默认深色，系统浅色时用 prefers-color-scheme 覆盖）。⚠ **iframe 是独立文档，拿不到父页面的 --vscode-* 变量** ⇒ detail.js 加 syncThemeToFrame()：把 40 个主题变量从父页面灌进 iframe 根元素（同源可写），并在 iframe load / 1.2s 轮询里重复同步（IDE 换配色也跟着变）。守卫：新增 p3-167（真浏览器：注入深/浅两套变量，断言变量传进了 iframe 且 iframe 背景 == 宿主背景）。

0.2.110（2026-10-21，主题化收尾）：fallback 分层 —— 媒体查询只改 --gp-fb-*（fallback 值）这一层，--gp-* 主链永远是 var(--vscode-*, var(--gp-fb-*)) ⇒ 此前 @media(prefers-color-scheme: light) 直接写 --gp-bg:#ffffff 会**盖掉**主题变量（有主题也变浅色）✗，现已修正。

0.2.112（2026-10-21，agents 页对齐 mockup：使用 A + 补齐活动与时间线）：① 「活动」签（mockup 款 C）：此刻 feed（委派创建/进行中/已回报、群回收回复、审批在途、会话）+「待你处理」聚合（审批 N · unknown-outcome N · 委派 N 在跑）；数据由纯函数模块 lib/activity.js 构建（可单测），页面侧用 toString 内联以支持轮询重建 feed（不重载整页）。② 「时间线」签（mockup 款 D）：委派 + 会话 + 记忆快照串成一条线（记忆快照客户端拉 /x/agents/api/memory?agent=… 的 Git 提交后追加）。③ 群聊页响应式改为**优先牺牲左栏、保住右栏**（≤1080 左栏折叠 + 右栏收窄到 280 常驻；≤760 才把右栏也收成抽屉）—— 之前 ≤1080 直接隐藏右栏 ⇒ 嵌在 IDE 中栏（~840px）时「记忆/演化/版本/分支」永远看不见（用户报缺少记忆）。④ 抽屉入口由 🧠 emoji 改为文字「面板」（该字体缺字形 ⇒ 按钮静默空白）。⑤ 群聊页右栏「记忆」签补 Git 历史 + 常驻文件标记（mockup 款 A：记忆面板 = 文件 + 历史）。⑥ agents 页 hero 身份条恢复显示（此前在群聊签下被收掉 ⇒ 页面看着空）。守卫：dsh-plugins/check-agents-group-page.mjs 40 项（新建）+ 探针 p3-153 26 / p3-166 25 / p3-97 20（含 E6c/E6d 活动·时间线断言）。

0.2.112（2026-10-21，agents 页对齐 mockup：使用 A + 补齐活动与时间线）：① 「活动」签（mockup 款 C）：此刻 feed（委派创建/进行中/已回报、群回收回复、审批在途、会话）+「待你处理」聚合（审批 N · unknown-outcome N · 委派 N 在跑）；数据由纯函数模块 lib/activity.js 构建（可单测），页面侧用 toString 内联以支持轮询重建 feed（不重载整页）。② 「时间线」签（mockup 款 D）：委派 + 会话 + 记忆快照串成一条线（记忆快照客户端拉 /x/agents/api/memory?agent=… 的 Git 提交后追加）。③ 群聊页响应式改为**优先牺牲左栏、保住右栏**（≤1080 左栏折叠 + 右栏收窄到 280 常驻；≤760 才把右栏也收成抽屉）—— 之前 ≤1080 直接隐藏右栏 ⇒ 嵌在 IDE 中栏（~840px）时「记忆/演化/版本/分支」永远看不见（用户报缺少记忆）。④ 抽屉入口由 🧠 emoji 改为文字「面板」（该字体缺字形 ⇒ 按钮静默空白）。⑤ 群聊页右栏「记忆」签补 Git 历史 + 常驻文件标记（mockup 款 A：记忆面板 = 文件 + 历史）。⑥ agents 页 hero 身份条恢复显示（此前在群聊签下被收掉 ⇒ 页面看着空）。守卫：dsh-plugins/check-agents-group-page.mjs 40 项（新建）+ 探针 p3-153 26 / p3-166 25 / p3-97 20（含 E6c/E6d 活动·时间线断言）。

0.2.115（2026-10-22，**修 agents 页白屏**）：新增的 lib/activity.js 没进 package.json 的 files 白名单 ⇒ 打包时被裁掉 ⇒ 插件 import 失败 ⇒ 整个 agents 插件加载不起来 ⇒ Agents 页签**白屏**（用户报的）。本版补齐 files（并加守卫 check-plugin-files.mjs：lib/ 下每个 .js 都必须在 files 里，漏了直接报红 ⇒ 这类"整页白屏"不再靠人眼发现）。

0.2.124（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.125（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.126（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.127（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.128（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.129（2026-10-23，**agents 页改成 v3 三栏结构**，用户指定）：顶部页签从 8 个收敛为 **4 个**（名册/用量/委派/授权）；「名册」变成三栏工作台 —— 左 236（Agents 已注册/未注册 + 群聊混在同一个名册里）、中弹性（选中 agent ⇒ 它的会话列表 + 发起会话；选中群聊 ⇒ iframe 群聊窗口，带 ?embed=1 让群聊页隐藏自带的左右栏）、右 320（**最近会话/记忆/演化/版本/分支** 五个常驻子 tab）。群聊不再占顶部签（并入左栏）；概览/活动/时间线三个签下线，活动与时间线的能力并入右栏（最近会话=会话+委派混合流，演化=记忆提交时间线），旧面板收进 #legacyPanes(hidden) 不再可达。

0.2.130（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.131（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.132（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.133（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.134（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.135（2026-10-23，工作台 UI 重构：A 款名册 IM + W4 两级页签）：① 主区改**主从分栏**——左栏名册（按注册状态分组、未注册给"为什么+下一步"、行带会话数/待处理角标/运行状态点），右栏 agent 档案（身份条 + 发起会话/委派/设置 + 四格统计 + 最近会话 + 收件箱 + 记忆/演化入口）；原来点行是**行内展开 drawer**（把列表撑开、看不到全貌）。② 页签改**两级**（名册+计量 / 协作 / 知识，任一级 ≤3 项）—— 7 个签平铺在窄容器（工作台可能只有 400 宽）会被压到 ~52px、文字全截断。③ **修「点了没反应」**：`完整页 ↗`/`群聊应用 ↗`/群人打开 原来是 `<a href="/x/agents/">`，工作台是宿主渲染的 React ⇒ 不走桥 ⇒ 既不导航也不报错；改成 `window.vssarosDsh.openModulePage()`（与 chat-surface 同一条路），桥不在时退化成新窗口 + 明确提示（不静默）。④ 刷新按钮补 `wb-btn` 与进行中态（`aria-busy` + 文案「刷新中…」）—— 原来裸 button、数据没变时看着像没点。

0.2.281（2026-10-31，记忆演化链补齐，对齐 DeepSeekBot）：① **回合结束自动提交** —— 此前 installMemoryBackupWatcher 只备份不提交（注释里写着「提交仍然是人按按钮，这是刻意的权限边界」）⇒ agent 用文件工具改了记忆，演化页上却一个点都没有（演化链是断的）；现在备份之后由 **Host** 在回合末落成一条提交（权限边界没变：提交口仍然不对模型开放，人照样能按「提交快照」），没启用 Git / 机器没装 git 时只备份不提交（降级不变），关闭口 config.memoryAutoCommit=false；② **Git 分道图** —— 新增 lib/core/gitLanes.js（纯函数，轨道布局 + SVG path，单一真源在服务端，页面只拼 path，不在前端重算）与 gitGraphOf（GET /api/memory?graph=1，带父提交/分支/版本/轨道），演化面板的提交历史改画分道图（HEAD 节点高亮、分支与版本徽标）。⚠ sha 一律用全长匹配（%h 与 %(objectname:short) 的缩写长度都随 core.abbrev 浮动，两边拼不上是静默的）。

0.2.282（2026-10-31，**修一段死代码**）：`GET /api/memory` 的「首次读取即初始化」`await ensureMemoryRepo(...)` 原先被写在 `if (!agentId) { throw … }` 的**大括号里面、throw 之后** ⇒ 永远执行不到 ⇒ 从没被读过的 agent（内置 agent 尤其）记忆目录**永远不会被 git 初始化** ⇒ 演化 / 版本 / 分支三个页签恒空（这正是「记忆没内容」的最后一环；CDP 实测 `gitEnabled:false` 才暴露出来）。现在把它移出该块，与 `const agentId` 同层。守卫新增一条按**缩进层级**判定的断言（正则写不出哪一层），反向突变已验红。

0.2.283（2026-10-31，**右栏记忆四页签按 DeepSeekBot 演化面板重做**）：① 记忆 = 状态条（分支 / 提交数 / 未提交数 / 自动快照开关）+ 未提交改动按「已有记忆的更新 / 新记忆 / 已删除」分组（后端 gitStatusOf 新增 changes 带 kind，dirtyFiles 兼容不变）；② 演化 = 真实**分道图**（轨道与 SVG path 由服务端 gitGraphOf 算出，前端只渲染 —— 行高 46 == gitLanes.js 的 ROW_H）；③ 版本 / 分支 = 只读展示真实 tag 与分支（数据一直有，之前只显示占位文案）；⚠ 写动作（打 tag / 删 tag / 切分支 / 从提交开分支）仍在完整页 —— 右栏 320 塞不下确认，且「设置」弹层已有一套版本/分支写 UI，再写一套就是两套并存。右栏请求改为带 versions=1&branches=1&graph=1。

0.2.284（2026-10-31，**群聊下 记忆/演化/版本/分支 也能看**）：根因不是样式而是**数据主体** —— 右栏记忆类页签取数用的是 curAgent，而群选中时 curAgent 为 null ⇒ 永远不拉数据，且群分支对这四个页签直接 return 只列一遍成员（用户看到的就是「页签没生效」）。现在新增 memAgent（群 = 群里挑中的成员，默认第一个），取数/渲染/完整页跳转都用它，群分支对记忆类页签不再 return；右栏页签下方加成员选择条（写明「看的是谁 · 群没有自己的记忆库」）。⚠ 不动 curAgent —— 它还决定中间栏渲染 midGroup 还是 midAgent，把群当 agent 会把群聊 iframe 换成单个 bot 档案页。

0.2.285（2026-10-31，**群聊三件套：agent_group_create / agent_group_invite / agent_group_leave**）：对齐 DeepSeekBot 的 group_create / group_invite_bot / group_leave（`dsh-bot-agent-adapter.ts:2787+`），让 Bot 能自己拉起协作；但**比 DSB 更严**：① 建群者**不是群主**（DSB 是 ownerBotSlug 自己拿）⇒ 群主只能由人指定，防 bot 互相提权；② 建群过审批闸（占群配额 50），拉人/退群不过闸（拉人有群级「加入需确认」兜底，退群只影响自己）；③ 三个工具都要先取当前会话身份，拿不到就拒绝；④ 退群只能退自己。工具层**不另写群逻辑** —— 只调 groups.js 的 createGroup / addGroupMembers / removeGroupMember，权限/上限/去重/待确认全在服务层。改工具后已重跑 tools-snapshot --write（163 个工具）。

0.2.286（2026-10-31，**群聊写口的幂等 + 陈旧防护**，P2；对齐 DSB 的 channel_management_operations）：新增 lib/core/groupOps.js（判定是纯函数可单测）—— operationKey 命中且参数一致 ⇒ 回放既有结果（不重复建群/不重复拉人）；同 key 换参数 ⇒ 409（绝不静默覆盖）；只在**成功后**记账（失败不回放一个失败）；拉人另加 expectedUpdatedAt 乐观并发校验（拿旧快照覆盖 ⇒ 409 stale）。只接 createGroup / addGroupMembers 这两个会被重试的写口；两个群工具透传 operationKey（可选，不传则行为不变）。

0.2.287（2026-10-31，幂等的**位置**修正，真机抓到）：幂等原先放在"写入前" ⇒ 第二次同 key 重放先被「已有同名群」拦成 409 ⇒ **幂等形同虚设**。现在建群的幂等提到**所有校验之前**（DSB 的 lookupCreate 也在最前），拉人的幂等提到**陈旧判断之前**（重放不该被 stale 挡住）。已加两条顺序断言（含 `>= 0` 防 indexOf(-1) 假绿）+ 反向突变验证。

0.2.288（2026-10-31，**群成员上限对齐 DSB**，P3）：成员上限 20 ⇒ **100**（DSB 建群时初始成员 ≤100；20 太紧，拉几个人讨论就到顶）。⚠ **群数上限仍保持 50**（DSB 没有这条，我们刻意保留 —— 群多了左栏没法看）。超限回执改成带"现在几个 / 上限几个"（原来只说"成员最多 20 个"，用户不知道为什么被拒）：建群 / 拉人 / 确认加入三处都带上当前数量。上限由 `listGroups` 回传 `maxMembers` ⇒ 前端建群与群设置两处显示"n / 上限"，**前端不写死数字**（两处各写一个数必然漂移；守卫已钉死"前端不得出现写死的上限"）。

0.2.289（2026-10-31，**invitation-first**，P1；对齐 DSB 的 invitation-first + auto-accept）：补上"被邀的 Bot 自己能看见、能决定"这一层 —— 以前 Bot 是被静默塞进 members 的（谁拉的我、什么时候都没记录，它自己也不知道）。① 待确认条目带上 `kind` 与 `by`（人 / 哪个 Bot 邀请的）⇒ 待确认区显示"被 X 邀请"；② 新增群级开关 `botAutoAccept`（**默认开** ⇒ 邀请即加入，与以前一致，不强迫多一步）：关掉后邀请先进待确认，由它自己用 agent_group_invite_respond 决定；③ 新增服务口 `respondGroupInvite`（action: invite-respond）与两个 Bot 工具agent_group_invites（查发给我的邀请）/ agent_group_invite_respond（接受或拒绝）；④ ⚠ **开了「加入需确认」的群，Bot 不得自己放行**（403）—— 否则该开关对 Bot 邀请路径形同虚设；人批准仍走既有的 join-decide（向后兼容）。⚠ 自动接受时**不唤醒** Bot（DSB 同款）：加人只是"以后会收到消息"，不是"现在就得说话"。

0.2.290（2026-10-31，**工作台群设置补「待确认区」**）：此前待确认区只在 SSR 群聊页有 ⇒ 在工作台里群设置半天，却看不见"还有几个人等着进群"（邀请发出去像石沉大海）。现在群设置里多一块：一行一条，显示**谁** + **谁邀请的**（人 / 哪个 Bot）+ **等谁点头**（开了「加入需确认」⇒ 等你批准；只关了 botAutoAccept ⇒ 等它自己回应），右侧 ✓ / ✕ 两个口。⚠ 与 SSR 页共用同一个 pending 结构和同一个 join-decide 口 ⇒ 两边不各写一份决定逻辑。

0.2.291（2026-10-31，**工作台群设置补「加入方式」两个开关**）：「加入需确认」与「Bot 自动接受邀请」此前只在 SSR 群聊页有 ⇒ 只在工作台里操作时，待确认区永远是空的（要产生待确认项得先去群聊页翻开关）—— 这是"两套 UI 各有一半"的同一类问题。现在工作台群设置里多一块「加入方式」：两个 checkbox，**即时生效**（各发一条 approval 请求），不跟着「保存」走；默认 Bot 自动接受**开**（邀请即进群，与以前一致，不强迫多一步）。⚠ 两个闸主体不同（人 / Bot 自己），`requireApproval` 优先（它开着时 Bot 不得自己放行，403）。

0.2.292（2026-10-31，**回滚不再静默丢数据**；对齐 DSB 的「恢复只往前追加」）：`restoreMemoryFile` 原来直接把旧内容覆盖写回工作区再提交 ⇒ 该文件里**未提交的改动被抹掉**，且提交时工作区已是旧内容 ⇒ 那些改动在 Git 里彻底消失（连"回滚前长什么样"都查不到）。现在回滚**先**把未提交改动落成一条提交（`回滚前备份：…`），再写回旧内容 —— 所有能回去的点都在同一张图里，永不 `reset --hard <旧的>` 改写历史。备份失败不中断回滚（如实回传原因）。新增 test/memory-restore.test.mjs（7 项，已验证去掉备份那步 ⇒ 测试红）。

0.2.293（2026-10-31，**导出/导入带记忆历史**，P1；对齐 DSB 的 `.botharness/git-history.bundle`）：以前包里只有"最后一次的记忆内容" ⇒ 换台机器装回来，演化 / 回滚 / 版本名全没了。现在 `exportAgent({includeHistory:true})` 会带上 `memory-history.bundle`（`git bundle create --all`⇒ 全部分支与 tag 都在），导入时装回对象与 refs。⚠ **默认不带**：历史里还留着删掉过的内容，属于比当前记忆更敏感的数据 ⇒ 必须显式勾选。⚠ 导入**不动工作区**（不做 reset --hard ⇒ 不会覆盖包里的文件，也不会删掉历史里没有的文件）；机器上没有 git ⇒ 如实返回"只装回文件，历史没带回来"，不伪装成功。⚠ 不能直接 `fetch` 进当前检出分支（git 会拒）⇒ 走 remote-tracking + update-ref。新增 test/memory-bundle.test.mjs（7 项）。

0.2.294（2026-10-31，导出历史**接到接口上**）：0.2.293 只做了库函数，`GET /x/agents/api/export` 与 `POST /x/agents/api/export {action:"save"}` 都没传 includeHistory⇒ 库里有能力、没人够得着（死配置）。现在 GET 支持 `&history=1`、POST 支持 `history:true`，落盘导出的回执也会带上 `history`（带没带、多大、没带是因为没启用 Git）。仍**默认不带**。

0.2.295（2026-10-31，**右栏记忆页签的布局与内容重做**，照截图问题 + mockup 落地）：① 页签**不换行** —— 5 个页签在窄栏会换行（「分支」掉到第二行贴在成员选择条旁边）⇒ nowrap + 短标签（「最近会话」→「最近」）+ 10px 字号，图标移进 title；② 成员选择条从"页签行与内容区之间"移进**内容区顶部**（灰底块），不再和掉下来的页签黏成一团；③ **初始提交降级** —— 服务端 `isInitCommit` 打标（初始提交是建库时自动写的，不算演化），页面灰掉这一行，且"全是初始化提交"时明说"这还不算演化"；版本页签里把初始化自动打的 tag 标成「初始化自动」；④ **AgentMemory 折叠成一行** —— 网关没内容时那两块「拿不到」占掉半屏把演化时间线挤没 ⇒ 默认折叠，在线且有内容时自动展开，人也能手动开合；⑤ meta 瘦身（分支/版本徽标各最多 1 个、当天只显时刻）+ 长文案改短（窄栏里会被截成半句）。

0.2.296（2026-10-31，右栏两处用户反馈）：① **隐藏宿主外壳的浮动工具栏** —— 截图右缘那两个圆按钮（「展开 AI 助手 / 在浏览器打开」）排查过出处：类名 vssWbActions 由宿主插件 @vssaros/dsh-workbenches 注入，不在本插件 ⇒ 在本工作台页面内 CSS 隐藏（本 chunk 只在 Bots 工作台页面加载 ⇒ 作用域天然限定；想恢复删那条 CSS 即可）；② 「来自 AgentMemory」头部**重新布局** —— 原来标题 + 状态（含网关 URL）+ 刷新挤一行 ⇒ 标题行只放名称 + 状态徽标 + 刷新（靠右），网关地址单独一行截断（title 看全文）。

0.2.306（2026-11-03，**bot 模型改为会话级选择**）：dsh 0.2.1-rc.2 源码核对 —— preset 里的 `@deepseek-ai/dsh-agent-default-model` 行只在 preset 作用域提供 agentDefaultModel，而 API 会话的模型选择读的是 host 层那份、子代理继承父会话模型 ⇒ `.agent.md` 的 `model:` 与 `model-assignment`（`-assign` 派生 preset）**从未生效**。现在：① preset 不再带模型行，`-assign` 派生 preset 整个删除（一个 agent 只注册一个 preset）；② 新会话在 `agent/created` 时按 `model:` 做会话级选择（走官方 `sessionController.agents.selectForNextRequest`，与 composer 换模型同一条路，但**不改全局默认模型**；只在会话从没选过、从没请求过时生效，子代理不碰）；③ 委派在 steer 之前按 `model-assignment`（回落 `model`）显式选上，选不上写进台账 error。

0.2.307（2026-11-03，**会话的 Bot 身份**）：新增 lib/core/botIdentity.js（唯一判据 resolveSessionBot + 模式 preset 唯一真源 MODE_PRESET_IDS，含 vssaros-full）与 lib/botIdentityWriter.js —— 本 preset 的会话在 agent/created 时写一条 dsh plugin record `plugin:vssaros/bot-identity`（ignorable：模型不可见、不认识的读取方跳过、fork/resume 带走；老会话恢复时补写），并注册带 wire 的投影 `vssaros-bot`（页面 projectionValues 可读）。判据：记录里的 presetId == 会话当前 preset 才采信，否则退回 presetId 推断。appendPluginRecord 以 Host 入口 process.argv[1] 为锚解析（profile 里解析不到 dsh-session，且必须与 Host 同一模块实例）。sideview/detail 的「已注册」计数不再把模式 preset 算进去。

0.2.308（2026-11-03，**Host 侧会话归属收口**）：core/live.js 的 sessionRowOf 带上已校验的 botId（投影 vssaros-bot，记录的 presetId 与当前 preset 一致才采信），新增 rowAgentKeyOf / rowBelongsTo / rowAgentOf；首页 / 未读 / 用量 / agent_list / agent_message（发送者与防发错人）/ workspace_memory scope=bot / relay 显示名 / 记忆回合末提交 / 群成员会话绑定与选取 / 群发言人名全部改走它 ⇒ 多个 bot 共用一个 preset 时也分得开（第 3 步的前提）；没有记录的老会话照旧按 preset 归属。

0.2.315（2026-11-03 修真机「join is not defined」）：补回 import { join } from node:path —— applyPersona 的记忆提示（拼 MEMORY.md 绝对路径）一直调用 join() 但从未导入；只有 bot 有记忆内容时装配系统提示词才执行到该行，故潜伏至今。同步在包内自检加断言：任何裸 join( 必须有 node:path 导入。
