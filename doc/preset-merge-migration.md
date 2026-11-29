# P0：把 preset 数从 O(Bot) 降到 O(能力组合)

> 状态：**方案 + 迁移清单 + 回滚**（2026-11-28）。本次只落地"安全增量"（`lib/botSession.js` 单入口 + 身份记录 v2 + notes 指标），**不改注册链路**。
> 相关代码：`dsh-plugins/vssaros-agents/lib/core/agents.js`（`toPresetDefinition`）、`lib/index.js`（`syncPresets` / `register`）、`lib/core/botIdentity.js`（会话归属判据）。

## 1. 目标与非目标

**目标**：把"每个 bot 一个 preset"收敛为"每种**结构性组合**一个 preset"，降低启动与内存成本（实测注册约 650ms/个，`agentPresets.list()` 37 个），并让 bot 差异（persona / allowlist / skills）在运行期按会话取。

**非目标**：
- 不改 `.agent.md` 的数据格式与页面；
- 不改"bot 会话 = 一个 root Session"这一层；
- 不动官方 `agentPreset` 的会话语义（preset 首回合后锁定）。

## 2. 三条硬约束（决定了能收敛到多少）

1. **官方 `subagent` 的"点名"粒度是 preset id**，不是 bot id（`allowedAgentPresets` + `agent_preset` 参数）。
   ⇒ **凡是要被 subagent 点名的 bot，必须保留自己的 preset**。名单是 `.agent.md` 的 `subagent: true`（opt-in），其余 bot 本来就不在清单里 ⇒ 合并它们不损失官方语义。
2. **`restrict()` 拦不住本 preset 作用域内挂的行**（`toPresetDefinition` 注释、真机 2026-10-24）。
   ⇒ 结构性差异（例如"审查族不许开子代理"）今天只能靠"行不存在"表达；改成常挂 + 运行期闸后，执行面由 `tools.guard` 兜底，但**提示面**在 0.2.2（工具列表在 `system-prompt/assemble` 之后拼接，#814）不再可过滤 ⇒ 保证从"真的没有"降级为"模型看得见、调不动"。
   ⇒ 审查族（`subagents: false` 且 `subagent: true`）**保留独立 preset**，不参与合组。
3. **会话日志里已经落了 preset id**，且老会话只认当时的定义。
   ⇒ 任何被合并的 preset **不能立即删除**；必须走"双写期 → 观察期 → 退役期"，否则老会话打不开。

**结论（可达到的数字）**：可委派 bot 数（含审查族）+ 1 个非委派共享档 + 2 个自建模式档 ≈ **10~12**，不是个位数。再往下需要把官方 `subagent` 换成我们自己的 spawn 工具（产品决策，不在本期）。

## 3. 目标分组

| 组 | 成员 | preset id | 说明 |
|---|---|---|---|
| G-mode | — | `vssaros-standard` / `vssaros-ptc` | 不变（模式档） |
| G-bot | `subagent: true` 的 bot（含 `subagents: false` 的审查族） | `vssaros-<botId>` | 保留：官方 subagent 只能按 preset 点名 |
| G-shared | 其余 bot（不对外委派、自己可开子代理、**无 capabilities**） | `vssaros-shared`（新） | 唯一共享档：行集合 = 官方基座（含 delegation）；persona/tools/skills 运行期取 |
| G-cap | 声明了 `capabilities` 的 bot | 并入 `vssaros-shared` | 能力包展开已下移到运行期（`runtimeToolsOf/runtimeSkillsOf` 用同一份 `mergeCapabilities`）⇒ 不再需要独立档 |

> 若未来"审查族"愿意接受"看得见、调不动"，可再并入共享档：先合 `subagents: false`，再评估。

## 4. 迁移分期（每期都可独立发布、独立回滚）

### 期 1（**已落地**）：单入口 + 身份 v2 + 指标
- `lib/botSession.js`：`createBotSession(deps, { agent, place })`，同 preset 串行；身份绑定 fire-and-forget。
- 调用面全部改走它：`tools.js` / `agentSession.js` / `assignments.js` / `rooms.js`（仅成员影子会话）。
- 身份记录 v2：`name/role/icon/color` 展示快照；`BOT_PROJECTION_STATE_VERSION = 2`；v1 读兼容、缺快照时补写。
- `/x/agents`、`/api/home` 增加 `notesByKind`（`convergence` = 尚未运行期化的差异条数）。
- 验收：`node dsh-plugins/check-bot-identity.mjs`、`node dsh-plugins/vssaros-agents/test/run-agents-check.mjs`。
- 后续小项（不在本期）：展示端按记录里的 `name/icon/color` 兜底（capsule / 会话列表）。`sessionBotOf` 的逐字副本有 8 份，改一处必须同批同步 ⇒ 单独一批改动。

### 期 2：运行期人格（先不动 preset 数量）—— **已落地（默认未启用）**
- `toPresetDefinition(agent, { shared: true })` 生成 `vssaros-shared`：人设行 `persona: ''` + `runtimePersona: true`（保持 `typeof config.persona === 'string'` 的角色判据，不能删键）。
- 人设段文本顺序：`switchedPersonaText`（会话内热切换）→ `runtimePersonaOf`（按 `vssaros-bot` 投影取 bot 正文）→ `staticPersona`（兜底）。
- 保留静态声明路径逐字不变；`botDirectory` 存完整快照（`botOf`），不再只存展示字段。
- 验收：`run-agents-check` 的「P0 期 2/3」块（20 项）+ `check-bot-identity` 的接线断言。

### 期 3：运行期 allowlist / skills —— **已落地（默认未启用）**
- `installAllowlist` 新增 `runtimeTools` 分支：`waitForBotId`（最多 1s）→ `runtimeToolsOf` 取名单 → 再装 `watchAllowlist`；等不到记录**不装**（宁可宽，也不把别人的名单套错）。
- `vssarosSkills.pin` 在 `installSessionBinding` 里按 botId 登记（共享档的 preset 行对所有 bot 是同一份，不能静态声明）。
- 模型选择同样改为 `agentModelRouteOf(botId)`（共享档没有静态 `agentId`）。
- 验收：同上；静态路径行为逐字不变（`check-skill-write-service` ④ 已同步到新文本形状）。

### 期 4：登记共享档（灰度）—— **已落地，默认关闭**
- 开关：`config.presetGrouping: 'shared'`（不写 = 今天的行为；与 lazy 的 `presetMode` 是两个键）。
- 分组：`usesSharedPreset(agent)`（非委派 && 不是 `subagents: false`）**且未声明 `capabilities`** ⇒ 进共享档。
  - 可委派 bot 保留独立（官方 subagent 按 preset id 点名）；
  - 审查族保留独立（delegation 组"行不存在"才是真闸）；
  - 有 capability 包的 bot **也进共享档**：展开在运行期做（`mergeCapabilities` 同一函数），
    诊断仍按各自声明给出"未知能力包 / 能力预算"。
- 注册：共享档只 register 一次（`state.registered` 用 `SHARED_KEY`），成员在诊断里各占一行（`presetId = vssaros-shared`），首启即 eager。
- 解析：`lib/core/presetRouting.js` 的 `presetIdFor(botId)` 是唯一"bot → 实际 preset"；`botSession` / `rooms` / 展示面改用；身份记录写 `created.agentPreset`。
- 技能/能力包：`vssaros-skills` 从 `vssaros-bot` 投影取 botId（`botIdOfScope`），`attachmentsOf(preset, botId)` 优先用 botId；`skillSubsetFor` 支持 agentId hint。eager 模式下 botId 与 preset 后缀一致 ⇒ 行为不变。
- 验收（尚未真机）：
  - `agentPresets.list()` 数量下降、老会话不受影响；
  - 共享档会话的归属（`rowBelongsTo` / 未读 / 用量 / 记忆）正确；
  - 官方 subagent 仍能点名可委派 bot；
  - 共享档会话的 persona / tools deny / skills 子集与 `.agent.md` 一致。
- 未覆盖（后续）：
  - chat-surface 的 `personaId/presetId` 反查（Commands「Agent」行）已在**宿主侧**用会话身份记录兜底
    （`switchPersona` 的 botId fallback），客户端不用改；但如果将来有别的调用方凭 presetId 定位 bot，仍需改。
  - `presetIdOf` 仍在少数内部判据里使用（委派清单、`ensureLazyPreset` 等，语义正确），但新增代码必须走 `presetIdFor`。

**期 4 前置（本轮盘点出的阻塞项，必须在登记共享档之前处理）**
1. `presetIdOf()` 是"bot → preset"的唯一映射，被 `tools.js` / `agentSession.js` / `assignments.js` / `rooms.js` 的 `presetOf` / `botIdentityWriter` 使用 ⇒ 分组后必须统一走 `presetIdFor(botId)`（`usesSharedPreset` → `vssaros-shared`，否则 `vssaros-<id>`），且**创建结果里的实际 preset**（`created.agentPreset`）要写进身份记录（单入口已拿到，`bindCreatedBotIdentity` 现在还在用 `presetIdOf(botId)`）。
2. `vssarosAgents.attachmentsOf(preset)` 按 preset id 反查 agent（`vssaros-<id>`）⇒ 共享档查不到，技能/能力包展开会失效。改造方向：由创建入口在写身份记录时把 `skills/capabilities` 一并落记录，或把 `attachmentsOf` 改成按 botId 查询。
3. `isBotPresetId`（8 份逐字副本 + `check-bot-identity` 对拍）把 `vssaros-` 前缀当 bot 判据 ⇒ `vssaros-shared` 会被当成 bot。需要像 `MODE_PRESET_IDS` 一样加一份"非 bot 的 vssaros preset"清单（生成物 + 守卫），并同步 8 份副本。
4. 官方 seat 菜单会多出"共享档（VsSaros）"一项：需要与模式档一样给 `order`（建议 99）并确认观感（`presetOptions()` 不过滤 kind）。

### 期 5：退役（观察期之后）
- 至少一个发布周期后：从 `MODE_PRESET_IDS` 之外的清单里删掉已合并的 `vssaros-<bot>` 定义（**不删数据**）。
- 老会话若仍指向已删 preset：按现有语义拒绝恢复 ⇒ 必须确认用户口径（"老会话直接删除、不做兼容"）后再做。

## 5. 文件级改动清单（期 2~4）

| 文件 | 改动 |
|---|---|
| `lib/core/agents.js` | `toPresetDefinition` 增加 `grouped` 分支：persona/tools/skills 行留空或标 `runtime: true`；`presetIdOf` 之外新增 `groupOf(agent)` |
| `lib/index.js` | `applyPersona` 的 section 改为读会话记录（期 2）；`installAllowlist` 判据改 botId（期 3）；`syncPresets` 按分组注册（期 4）；`disposeAllPresets` 分批退役 |
| `lib/core/live.js` | 归属判据已是 `rowAgentKeyOf`，无需改（这是期 4 的前提，已就绪） |
| `lib/botSession.js` | **已改**：`presetIdFor(botId)`；`bindIdentity(sessionId, agent, actualPreset)` 写实际 preset |
| `lib/core/presetRouting.js` | **新增**：`setPresetRouting` / `presetIdFor` / 快照（Host 每次扫描刷新，卸载清空） |
| `lib/core/botDirectory.js` | 无需改（展示快照与会话归属解耦） |
| `test/run-agents-check.mjs` | 新增：合组后 `notesByKind.convergence` 下降断言；两 bot 共档的人设/allowlist 差异断言 |
| `dsh-plugins/check-bot-identity.mjs` | 新增：共享档 id 不属于 bot 判据（`MODE_PRESET_IDS` + 共享档清单） |
| `dsh-plugins/preset-sync.mjs` | 共享档若由基座生成，纳入生成物与 sha 锚点 |
| `dsh-plugins/vssaros-skills/lib/index.js` | **已改**：`botIdOfScope`（读 `vssaros-bot` 投影）+ `attachmentsFromAgentService(..., botId)` + provider `agentIdOfScope` |
| `dsh-plugins/vssaros-skills/lib/core/bundledProvider.js` | **已改**：`list()` 先按 scope 取 botId，再退回 preset 后缀 |
| `dsh-plugins/vssaros-skills/lib/core/agentSkills.js` | **已改**：`skillSubsetFor(options, dataRoot, agentIdHint)` |

## 6. 回滚方案

**触发条件**（任一）：
- 共享档下出现"会话归属错人 / 人设串台 / allowlist 未生效"；
- 官方 subagent 无法点名（`agent_preset` 拒绝）；
- 老会话打不开。

**回滚步骤（期 4 灰度期）**：
1. `config.presetMode` 置回 `eager`（或删掉该键）⇒ `presetIdOf()` 恢复"每 bot 一个 preset"，**新会话**立即回到今天的行为；
2. 保留的独立 `vssaros-<bot>` 定义**不要删**（双写期就是为了这一步）；
3. 重启 Host 让注册链路按旧分组重建；**不需要**迁移任何会话数据（日志里的 preset id 一直有效）；
4. 若共享档已写进会话：这些会话继续用共享档即可（人设/allowlist 仍由运行期注入），只是不再新建。

**不可回滚点**：期 5 删除独立预设之后。因此期 5 必须晚于观察期，且单独发布。

**数据侧兜底**：身份记录 v1/v2 都保留 `botId/presetId`，`resolveSessionBot` 在记录缺失时仍按 preset 推断 ⇒ 回滚不会让历史会话失去归属。

## 7. 风险表

| 风险 | 影响 | 缓解 |
|---|---|---|
| 共享档下 `agent/created` 早于身份记录 | 首轮 allowlist/persona 用错 bot | `createBotSession` 单入口 + 创建意图；记录迟到时重放；`tools.guard` 兜底 |
| #814 之后提示面无法过滤隐藏工具 | 审查族"看得见、调不动" | 审查族保留独立 preset（本期不做） |
| preset 行数与官方 YAML 漂移 | 共享档静默少行 | `preset-sync.mjs` 的 baseline sha 锚点 + `REQUIRED_BASE_ROW_IDS` 守卫 |
| 37 → 10 后官方 seat 菜单仍列 bot | UI 混淆 | 已有 `order: 100` 分层；共享档加 `name/description` |
| 记录写失败（`appendPluginRecord` 实例不一致） | 归属退回 preset 推断 | 单入口重试 + 每会话只写一次；文档保留"退回推断"路径 |

## 8. 本期验收命令

```sh
node dsh-plugins/check-bot-identity.mjs
node dsh-plugins/vssaros-agents/test/run-agents-check.mjs
node dsh-plugins/preset-sync.mjs --allow-offline
node dsh-plugins/check-plugin-files.mjs
```
