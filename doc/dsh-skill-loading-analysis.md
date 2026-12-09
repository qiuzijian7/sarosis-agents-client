# DSH 技能装载源码分析、差异对比与优化方案

> 版本口径：DSH runtime 0.2.3-alpha.4（D:\Program Files\VsSaros\resources\app\dsh-runtime\0.2.3-alpha.4）；工作区 G:\SarosWorkspace\sarosis-agents-client；profile vssaros。
> 证据等级：observed=源码/命令实测；inferred=由实测推导（附推导链）；recommended=建议；unknown=材料未覆盖。本次只读分析，未改任何生产文件。

## 0. 结论速览（recommended）

- 官方「装技能」不是一步安装，而是 4 跳：配置行挂载 provider → ctx.skills 分层收集/裁决 → dsh-tool-skill 发布 available_skills 目录与 skill 工具 → skill 工具或 /name 手势按需加载正文。技能文件放对目录、frontmatter 合规，其余全由 registry 驱动。
- VsSaros 在官方 4 跳之上叠了第二个技能平面：vssaros-skills 插件注册两个自研 provider（用户目录 + 174 个随包技能）、9 个自研工具、tier/attach/覆盖策略、autoload、目录兜底与预算。核心动机（observed，源码注释）：官方 provider 无「按 scope 收窄」字段，global 层 173 个技能会让目录永远 230 行；且模型实测几乎不主动调 skill 工具。
- 主要痛点不是「装不上」，而是三套目录语义并存（官方 catalog / 定制 catalog-fallback / skill_manage 写路径 invalidate）、两份 frontmatter 解析器（官方 yaml vs 定制标量正则）、两条全文注入路径（skillAutoload 与 skill_context）与 host/preset 双平面带来的事故面。
- 建议优先级：P0 修 check-agent-skills 的 3 项基线失败（守卫字符串漂移）并把 host 平面禁用状态做成机器断言；P1 统一预算/解析口径、收敛 catalog-fallback；P2 把 attach/tier 上移到官方 excludedSkills 能表达的形态，减少自造机制；P3 补齐安装 UX 与可观测性。

## 1. 官方 DSH 如何装技能（4 跳，observed）

地图：cordis.patch.yml / preset plugins 行 → dsh-skill-filesystem 根扫描 → dsh-skill 分层 registry → dsh-tool-skill 目录+工具 → skill 工具或 /name 取正文。

### Hop 1 装配：把 provider 行挂进 Loader（决定从哪些目录读）

- dsh-plugins/vssaros-agents/preset-standard.baseline.yml:37-43：preset standard 的 config.plugins 带 skill-filesystem（config.customSkillDirs 指向已安装 @deepseek-ai/dsh-agent-preset/skills）与 tool-skill 两行。官方真源 R/dsh-web-app/presets/standard.patch.yml:37-43 与 ptc.patch.yml:37-43 同形；生成器 dsh-plugins/preset-sync.mjs:154-160,228-242,358-388 从 runtime baseline 抓行并 --write 重生成 presetBase.generated.js:55-67。
- dsh-plugins/vssaros-agents/preset-vssaros.rows.yml:13-14：VsSaros preset 再插入 - id: vssaros-skills / name: @vssaros/dsh-skills。
- dsh-plugins/vssaros-skill-bundle/cordis.patch.yml:16-28：原本用官方 bundledSkillDir 挂 173 个随包技能的行已注释停用（一键回退保留），原因是 host 平面 = global 层会无条件并进每个 agent。
- dsh-plugins/vssaros-skills/cordis.patch.yml:13-28,29-39：插件自身行（带 config.skillAutoload: [help-me-understand]），并注明 host 平面 tool-skill 保持 disabled: true。
- 实测：dsh --profile vssaros --dump-config 中 host 平面 - id: skill-filesystem / - id: tool-skill 均为 disabled: true，preset 内两行不带 disabled。补证：check-skill-scope.mjs 的「全局 bundled filesystem 行已停用」「builder 的 tool-skill / skill-filesystem 基座行未被禁用」通过。
- 自定义根标准写法：dsh-plugins/vssaros-archify/cordis.patch.yml:4-10 用 includeDefaultRoots:false + bundledSkillDir 从 npm 包身份解析，避免拼字符串到 baseUrl。

### Hop 2 扫描：dsh-skill-filesystem（决定哪些文件算技能）

- R/dsh-skill-filesystem/src/index.ts:41-48：rank 常量 PROJECT_DSH=100 / PROJECT_AGENTS=200 / CUSTOM=300 / USER_DSH=400 / USER_AGENTS=500，BUNDLED_SKILL_RANK=600 来自 dsh-skill（越低越优先）。
- 同文件:287-307 roots()：.dsh/skills(100)、.agents/skills(200) → customSkillDirs(300) → DSH_HOME/skills(400, skipSystem)、AGENTS_HOME/skills(500) → DSH_BUNDLED_SKILL_DIR(600, trustedHost)。项目根由 findProjectRoot 向上找 .git（:1015-1025）。
- 同文件:787-818 discoverRoot()：目录下 <name>/SKILL.md（目录型）或根下任意 *.md（扁平型）；parseSkillFile 要求 YAML frontmatter 的 name + 非空 description，名称符合 /^[a-z0-9]+(?:-[a-z0-9]+)*$/，输出 whenToUse / invocation / metadata / content。
- 同文件:1070-1115 parseInvocationPolicy()：只认 disable-model-invocation 与 user-invocable（布尔/1/0/yes/no/on/off），显式拒绝旧键 disableModelInvocation / modelInvocable / userInvocable；metadata 只收对象。
- 同文件:146-159 apply()：ctx.skills.registerProvider(...) + Chokidar SkillWatchManager（control.invalidate）+ fs/observed 观察第一方写工具；:206-230 list() 逐根容错，单根失败把 observation 标 complete=false。watch 细节 :331-652：depth=1、awaitWriteFinish 200/100ms、maxProjects=128。
- 产物形状同文件:804-816：{ name, description, whenToUse?, invocation, provider, source, rank, locator, resourceBase:{kind:'directory',path}, path, metadata? }。

### Hop 3 裁决：dsh-skill registry（决定同名谁赢、目录长什么样）

- R/dsh-skill/src/index.ts:255-284：SkillProvider { name, list(options), get(candidate, options) } + SkillProviderControl { signal, invalidate }；:399-437 registerProvider() 按 scopeOf(ctx) 落到 global 层或 preset 层，同层同名抛错；:448-469 register() 运行时技能 rank=250。
- 同文件:564-577 collectFresh()：[global, ...chainLayers(scope)]，最近层的同名条目直接覆盖远层；:580-594 层内按 compareIndexedCandidates（rank → 注册序 → 本地序）排序后 first-wins。
- 同文件:530-562 collect()：缓存键 {cwd, scopeChain, revision}，MAX_COLLECT_ATTEMPTS=2，collectCacheMaxEntries=128；非本地 environment 不缓存。
- 同文件:597-631 listLayerCandidates()：provider.list() 抛错 ⇒ 整个 provider 被 skip 且 cacheable=false（官方仅 warn）；:720-752 validateCandidate() 逐条校验 name/description/invocation/source/rank/provider，任何一条违约会抛错并结束本回合。这正是定制插件注释里「173 个技能全丢」「回合在 turn/start 后立刻收尾」两类事故的机制来源。
- 同文件:634-673：invalidateCache() 递增 revision、清缓存、发 skills/change；get()（:511-528）从 winning candidate 调 provider.get() 并 validateDefinition()。

### Hop 4 发布与加载：dsh-tool-skill（决定模型看不看得见、怎么取正文）

- R/dsh-tool-skill/src/index.ts:85-182：skill 工具 = defineTool，先 ctx.skills.list(lookup) 校验 isModelInvocable 与 excludedSkills，再 ctx.skills.get(name)，返回 {name, provider, resourceBase, content}；renderSkillContent 把正文包成 <skill_content>（R/dsh-skill/src/index.ts:179-192）并附 resourceBase 指引。
- 同文件:198-225：用户显式 /<name> 手势（source.kind==='user' 才认）走 ctx.skills.get() + isUserInvocable，是 disable-model-invocation 技能的唯一入口。
- 同文件:230-265：第二个 agent/pre-step 监听器取 ctx.skills.snapshot(lookup)，filter(isModelInvocable && !excludedSkills)，用 digestCatalogEntries(entries, incomplete) 与会话历史比对：digest 相同不动；首次发布 renderCatalogMessage，之后 renderCatalogUpdate 替换；!published && skills.length===0 && !incomplete 会删除已有 catalog 消息（cordis.patch.yml:31-37 记录的双实例事故正是命中此分支）。
- 同文件:268-350：<system-reminder> + <available_skills> + 每行「- `name`: description」，描述截到 catalogDescriptionMaxLength=500，incomplete 时附「只列已确认技能，下轮重试」提示；source 带 kind:'skill-catalog', form:'catalog', entries，供 catalogHistory() 非模型消费者读取。目录只有一行 name+description，正文只在 get() 时加载。

### 官方装技能通道（横向，observed）

1. 文件系统根：把 <name>/SKILL.md 放入上述六类根之一，watcher/invalidate 触发下次 collect 即进目录。
2. customSkillDirs：preset-standard.baseline.yml:39-41 用一行配置把 @deepseek-ai/dsh-agent-preset/skills 加为 rank 300 的 custom 根。
3. 运行时注册：ctx.skills.register(skill)（rank 250，first-wins，随 Cordis effect 生命周期）。
4. upstream-skills：R/dsh-upstream-skills/src/index.ts:76-91 register() 按 pinned GitHub commit 下载目录到 DSH_HOME/cache/<name>/skills-<sha16>，校验后在文件到位期间列出 entry skill（candidate source='bundled'/rank=600，:121-164）；:175-190 install(signal) 可重试；:199-211 prune 删其它 pin；archive.ts:121-175 下载+sha256 校验。注意：runtime 内 grep 未见 upstreamSkills.register(...) 实际调用方，dsh-skill-office 走自己 provider（R/dsh-skill-office/src/index.ts:110-138），此项标「未验证有无启用」。
5. 用户直接调用：/name（不需要目录可见，只需 userInvocable）；skill 工具（需要目录可见 + modelInvocable）。

## 2. VsSaros 定制平面（observed）

### 2.1 装配与 provider

- dsh-plugins/vssaros-skills/lib/index.js:4156-4214 apply()：进程内 createSkillWriteService（lib/core/skillWriteService.js:38-88）、绑定 vssarosAgents / sessionProjections / vssarosFoundation 服务、installSkillAutoload、tools/pre-execute 审批闸（skill_manage 必问，:4223-4236）、消费者探测（:4238-4810，hostHalf 时不注册工具，:4196-4201,4798）。
- 同文件:4816-4836：ctx.inject(['skills'], ...registerProvider(createBundledProvider({ index: BUNDLED_TIER_INDEX, mode: attached|legacy, dataRoot: 惰性, sessionAttachments, attachmentsForAgent })))；lib/core/bundledProvider.js:85-172 的 list() 按 options.scope 求 attach 集，未 attach 的技能 modelInvocable:false（不删 candidate，保住 ctx.skills.get() 与 /name），get() 用 parsedCache 读盘。rank 恒 600，source 'bundled'，metadata:{tier,attached}。
- 同文件:4866-4915：第二个 provider（用户技能根 <dataRoot>/skills，lib/store.js:24-28,54-93 每次 list() 重扫 + 目录名指纹；ensureSkillWatcher() 用 fs.watch + 200ms 防抖调 control.invalidate()，:4838-4862）；list() 内按 skillSubsetFor(options, dataRootOf(config), agentId) + filterSkillsForAgent 做 .agent.md skills[] 与 owner: bot:<id> 隔离，再 map(toCandidate)。
- lib/core/skills.js:23,43,49-56,174-199：VSAROS_SKILL_RANK=600、source:'vssaros'、ACTIVATION_POLICY（manual→仅 userInvocable；auto/always→两者皆可）、toCandidate() 逐字段对齐官方 validateCandidate；:234-239 toDefinition 追加统一执行纪律。
- lib/core/capabilityLibrary.js:23-62,90-114：能力包 core(40)/all(174)/领域包，「只加不减」，缺省挂 core；lib/core/capabilityTools.js:17-19,63-95：会话级 capability_attach 上限 40，searchCapabilities 上限 20；lib/core/bundledSkills.js:19-29,87-107：SKILL_CORE_LIMIT=40、partitionCatalog、extendedHint。

### 2.2 工具与注入

- 自研 9 个工具（index.js:4343-4794）：capability_search / capability_attach / skill_search(BM25) / skill_manage(create/edit/patch/delete，跨进程写锁 :4587) / read_skill(支持文件 + 随包兜底 :4655-4686) / list_skills / skill_context(always/auto 正文，单条 4000 字/总量 20000 字) 等；刻意不叫 skill，不遮蔽原生工具（:1-10）。
- installSkillAutoload（:3871-4149）：config.skillAutoload 缺省为空时读自己包内 cordis.patch.yml 的手写小解析器（:3838-3855，因为 preset 行已存在导致 patch 的 config 被跳过）；ctx.inject(['agents'], ...) 把 agent/pre-step 挂进 agent 作用域；injectedAgents WeakSet 每会话只注一次；<skill_content name=...> 全文注入（上限 60_000 字符，:3750,4102-4105）；落盘 <dataRoot>/skill-autoload.log 四段日志（boot/registered/enter/inject，:3792-3796）。
- ensureSkillCatalog（:3948-4029）：目录安全网——会话里没有可见 skill-catalog 且 snapshot.complete 时，自己复刻官方 available_skills 格式（SKILL_CATALOG_DESCRIPTION_MAX=500、planCatalogLines、tier 分区、always 摘要行）发一条；catalogPublished WeakSet 每 agent 每进程最多一次。
- lib/core/overridePolicy.js:16-54：随包 override: true 才允许覆盖同名用户技能，用户技能写 override 判红；裁决真源是 IDE 侧 skillRoots.ts 的根顺序，运行时同名裁决交给官方 rank。

### 2.3 实测状态（node dsh-plugins/check-*.mjs，本次执行）

| 守卫 | 结果 | 关键事实 |
|---|---|---|
| check-skill-frontmatter.mjs | EXIT=0 | 174 个随包技能都能被 DSH 加载（yaml 取自 0.2.3-alpha.4）；5 个用户技能名与目录名不一致仅提示不判失败 |
| check-skill-bundle.mjs | EXIT=0 | core 40 / extended 134；IDE 旧根已删、dsh 侧新根唯一真源；安装链落点与 provider 扫描根同为 <数据根>/skills |
| check-skill-tier.mjs | EXIT=0 | 分级、检索语料、同名用户优先、相对路径检查器、反向突变全绿 |
| check-skill-scope.mjs | EXIT=0 | 174 candidate / 40 modelInvocable / get() 仍可拿未 attach 全文；双根服务、形状非法兜底、dataRoot 惰性 |
| check-agent-skills.mjs | EXIT=1（3 项基线失败） | subsetWired 静态判据仍查字面量 skillSubsetFor(options, dataRootOf(config))（:96-97,194,211,225），而实现已改为带第三参 agentId 的 index.js:4892；M1 反向突变因此 changed=false，基线全绿断言连带失败 |

## 3. 差异对比（三种口径）

### 3.1 官方链路 vs VsSaros 定制插件

| 维度 | 官方 | VsSaros | 差异性质（inferred） |
|---|---|---|---|
| 技能来源 | 1 个 filesystem provider + 6 类 rank 根 | 官方 filesystem + vssaros-skills(rank 600) + vssaros-bundled(rank 600) 共 3 provider | 为按 scope 收窄而复制 provider 契约（bundledProvider.js:4-19 写明官方 Config 无过滤字段） |
| frontmatter | yaml 库解析、字段白名单、旧键显式拒绝 | parseFrontmatter 只认顶层标量正则 + field() 正则（skills.js:67-91 / bundledProvider.js:29-53） | 两套解析器；守卫 check-skill-frontmatter.mjs:11-18,59-97 逐条照搬官方口径来兜住偏差（57 个技能曾被静默丢弃） |
| 可见性控制 | invocation(model/user) + excludedSkills | tier / capabilities 包 / .agent.md skills[] / owner / session attach → 统一折算成 modelInvocable | 定制侧把收窄做在 provider 内，官方目录天然收窄（capabilityTools.js:9-11）；语义等价但状态机更复杂 |
| 目录发布 | dsh-tool-skill 唯一发布者，digest 去重 | 另有 ensureSkillCatalog 兜底复刻同格式消息 | 双发布者；靠 catalogHistory 同口径 + WeakSet 防重（index.js:3916-3925）；doc/skill-authoring-standard.md:180-185,222-224 已承认兜底非常态 |
| 目录预算 | 描述截 500 字，无总行数预算 | planCatalogLines(20000 字) + core≤40 + extendedHint | 定制侧为 174 个技能补了预算；skillBudget.js:4-7 说明算法来自已退役 IDE 实现，不是官方 tool-skill 配置 |
| 全文注入 | 只在 skill 工具 / /name 调用后 | skillAutoload（会话首轮自动全文）+ skill_context（模型主动取）+ read_skill（直读文件） | 三条取正文路径并存；autoload 是「唯一全文特例」（cordis.patch.yml:23-24） |
| 变更感知 | Chokidar + fs/observed + control.invalidate | fs.watch + 200ms 防抖 + 每次 list() 重扫指纹 + 写后 invalidate() | 定制侧重扫成本更高、watch 更弱（注释自认「最小实现」index.js:4838-4843）；parsedCache 无失效（bundledProvider.js:76-83） |
| 写/装 | 官方无写工具（配置/文件放进去即可） | skill_manage 带审批闸 + 跨进程锁；marketplace 安装链（check-skill-bundle 断言同落点） | 定制侧补齐「用户/模型自助装技能」；但写锁只防 dsh 写者（index.js:4584-4586） |
| 故障面 | provider 抛错 → skip + incomplete 提示 | provider 抛错 → 整 provider skip；attach 形状错曾让 173 个技能全丢（bundledProvider.js:101-109 已加形状校验） | 官方 validateCandidate 对任何违约是「抛错结束回合」，定制侧用注释+守卫积累防御 |
| 正文交付 | renderSkillContent 只包 <skill_content> + <skill_resources>（R/dsh-skill/src/index.ts:179-223） | toDefinition 在正文末尾追加 deliveryNoteFor「本机执行约定」（skills.js:211-239） | 定制侧改写正文补偿官方 resourceBase 提示，属额外语义 |

### 3.2 装技能通道横向对比（9 条主干 + 冲突）

| 通道 | 落点 | 谁扫描/注册 | 何时可见 | 优先级 | 持久化/失效 | 证据 |
|---|---|---|---|---|---|---|
| 官方六类根 | .dsh/skills、.agents/skills、customSkillDirs、DSH_HOME/skills、AGENTS_HOME/skills、bundledSkillDir | dsh-skill-filesystem | 下次 collect（watcher/invalidate 触发） | 100/200/300/400/500/600 | 文件常驻；chokidar + fs/observed | filesystem src/index.ts:287-308,146-159,713-739 |
| preset 行 | config.plugins | Loader → apply() | 会话选该 preset 即生效 | 层由 scope 决定 | 配置常驻；preset 切换换层 | preset-standard.baseline.yml:37-43；dsh-skill/src/index.ts:354-363 |
| ctx.skills.register | 进程内存 | registry.runtime | 注册即进 snapshot | 250（同层 first-wins） | Cordis effect 卸载即消失 | dsh-skill/src/index.ts:448-469,704-717 |
| upstream-skills | DSH_HOME/cache/<name>/skills-<sha16> | UpstreamSkillProvider | pinned 文件到位期间列出 entry skill | 600 | 按 commit pin，prune 旧 pin；install() 重试 | dsh-upstream-skills/src/index.ts:76-91,94-134,175-211；archive.ts:121-175 |
| <数据根>/skills 用户目录 | ~/.vssaros/skills/<id>/SKILL.md | vssaros-skills provider | list() 重扫 / watcher / 写后 invalidate | 600 | 文件常驻；skill_manage 写锁 | store.js:24-28,54-93；index.js:4866-4915,4587-4604 |
| 随包 174 个 | @vssaros/dsh-skill-bundle/skills | createBundledProvider | attach 集内才进 available_skills；get()/read_skill 始终可达 | 600 | 随产品发布；skillScopeMode: legacy 一键全量 | bundledProvider.js:85-172；index.js:4812-4836 |
| skill_manage | 同上用户目录（草稿区 .drafts + promote） | 同用户 provider | create 只进草稿不生效；promote/edit/patch/delete 后 invalidate 当回合可见 | 600 | 跨进程文件锁；每次调用过审批闸 | index.js:4537-4605,4223-4236；core/skillManage.js:28-37,110-192；页面 /api/manage 只允许 create/promote |
| capability_attach | 会话内存 Map<sessionId,Set<name>> | bundledProvider list() 合并 extra | attach 后 invalidateBundled() ⇒ digest 变 ⇒ 官方重发目录 | 600 | 不落盘，重启/新会话失效；上限 40 | capabilityTools.js:63-95；index.js:4397-4436；bundledProvider.js:111-117 |
| .agent.md skills/capabilities | <dataRoot>/agents/<id>/.agent.md | agentSkills.js / vssarosAgents.attachmentsOf | provider.list() 按 scope 收窄 | 600 | 文件常驻；服务未就绪退缺省 core | agentSkills.js:89-116；index.js:90-116,4884-4898；vssaros-agents/lib/index.js:397-407,2023-2043 |
| skillAutoload | 会话消息（非文件） | agent/pre-step 注入 | 会话首轮即全文可见 | 不走目录 | 配置常驻 patch；每 agent 每进程一次 | cordis.patch.yml:27-28；index.js:3871-3888,4031-4131 |
| /name 手势 | 会话消息 | dsh-tool-skill pre-step | 用户发 /name 当轮注入 | 不看 rank 可见性 | 一次性 | dsh-tool-skill/src/index.ts:184-225 |
| 商城/插件包安装 | <dataRoot>/skills/<id>/SKILL.md | 同用户 provider | installBundle 校验 sha256 + SKILL.md 后当回合可见 | 600 | 台账 upsertInstalled；Bot 包 skills/ 子目录进技能根 | vssaros-marketplace/lib/agentTools.js:250-380；installers.js:88-96,537-596；botPack.js:74,119-147；dispatch.js:43-45,145-147 |

**通道之间的重叠与冲突点（observed 证据）**：

1. rank 600 大撞车：官方 bundled(600)、vssaros-bundled(600)、vssaros-skills 用户技能(600)、dsh-skill-office(R/dsh-skill-office/src/index.ts:121)、upstream(600)、skillScopeMode=legacy 复活行也是 600 ⇒ 同层由 providerOrder 注册顺序裁决，跨层 global→scope 就近直接覆盖（dsh-skill/src/index.ts:564-595,820-824）。
2. 双 tool-skill 实例事故：host 平面 H 与 preset 平面 P 同活，P 遮蔽 H 的 skill 注册 ⇒ H 判快照空 ⇒ waterfall 外层 H 命中「!published && skills.length===0 ⇒ 删 skill-catalog」把 P 发的目录删掉，模型 0 技能（cordis.patch.yml:29-39、index.js:3916-3924）。修法：host 平面保持 disabled。
3. patch insert 与 preset 同名 id：skillAutoload 配置因 id 已存在被跳过，只能读自己 patch 兜底（index.js:3820-3855）；同病见 vssaros-kb 注释。DOC/composition-reference.md:9-18 的 config 整体替换不深合并是根因。
4. 两套技能根互不知：官方根(.dsh/.agents/~/.dsh/~/.agents/custom/bundled) 与 VsSaros <dataRoot>/skills 不同；market_install、skill_manage、商城、stepMemory 全写后者，需 IDE --patch overlay 注入 dataRoot/skillsRoot 或 customSkillDirs 才能进官方 registry（cordis.patch.yml:6-9）；官方 standard 的 customSkillDirs 指向 dsh-agent-preset/skills 又是第三处根。
5. providerName 重名：同层重名注册抛错（dsh-skill/src/index.ts:343-345,399-437）；vssaros-skill-bundle/cordis.patch.yml:7-10,22-28 注释掉的 filesystem 行 providerName 也是 vssaros-bundled，复活即与 bundledProvider 撞名。
6. activation:always 四处承接不一致：ACTIVATION_POLICY 只给 modelInvocable、catalogSummaryLine 一行摘要、skill_context 模型主动取全文、skillAutoload 名单全文注入；core/skills.js:7-13 直言 dsh 无自动注入等价物。
7. 两个 catalog 发布者：ensureSkillCatalog 自造与 dsh-tool-skill 逐字同形的 skill-catalog 消息，靠 catalogHistory/visible 判据互斥（index.js:3919-3925,3933-3947）；scope 形状变化可能双目录或丢目录。
8. 写锁只防 dsh 写者：skill_manage 的 <skillsRoot>.lock 挡不住 IDE skillInstaller（index.js:4584-4586）、stepMemory 不用该锁（vssaros-agents/lib/stepMemory.js:6-14,32-35）、商城 installBundle 走自己的 sha256/备份 ⇒ 并发仍可能丢更新。
9. 可见性收窄机制叠加：skills[]、capabilities 包、tier core/extended、capability_attach、skillWriteService.pin、skillScopeMode legacy 共 6 层；attach 集形状非 Set 时保守退回全量、其它错误会让整个 provider 被 skip ⇒ 173 个技能全丢（bundledProvider.js:99-123）。
10. 生效门槛不同：skill_manage create 只进 .drafts 需人工 promote；商城/Bot 包/installSkillContent 直接落 <dataRoot>/skills/<id>/SKILL.md 当回合可见；promote 另查 owner bot 是否存在（core/skillManage.js:144-160）。
11. upstream pin 互删：profile 内注册成功后删其它 skills-* pin，不同版本进程可能互删再重下（dsh-upstream-skills/src/index.ts:192-211）；且 runtime 内未见调用方。
12. 工具/技能目录重复注册：双 plane 挂载（hostHalf）时工具行只在 preset 那次注册（index.js:4196-4201,4798），页面路由用 Symbol owners 去重（:165-179），provider 名同源常量（:180-181）——任一处失配会静默顶掉。

### 3.3 与官方规范/上游标准的差距

- frontmatter 口径：官方用 yaml + 白名单字段（filesystem src/index.ts:987-999,1070-1115）；定制用标量正则（skills.js:67-91）并额外认 activation/tier/override/owner/storeId/displayName/match/category/version。check-skill-frontmatter.mjs 直接引用官方 lib 行为作为判据（:11-18），说明差距靠守卫弥补而非统一实现。官方四包全文检索 allowed-tools 出现 0 次，而仓库 dsh-plugins/vssaros-skill-bundle/skills/workflow-node-dev/SKILL.md:9 有一处 Claude 风格 allowed-tools: Bash(...) —— inferred 属无效字段（官方未知字段静默忽略）。observed+inferred。
- 工具设计规范：DOC/tool-design.md:1-14 要求「最小上下文、显式发现、有界输出、每个事实只说一次、比较首轮 prompt tokens」；定制侧 9 个工具 + autoload 正文 + catalog-fallback 在多处重复「用 skill_search / read_skill 取正文」的指引，skill_manage 描述数组 8 行（index.js:4538-4546）属于规范里「描述行为而非实现/每个事实一次」的偏离。DOC/host-plugin.md:3,38,62-67,75 与 composition-reference.md:9-18 的 bundle/Config 规范基本一致；C/package.json:36-42 的 dsh.bundle.patch 用数组形式，官方文档示例是字符串（inferred 可能为 Loader 扩展，未验证）。
- provider 契约：bundledProvider.js:18-19 自述「逐字段对齐官方 dsh-skill-filesystem/lib/index.js:599-614，满足 validateCandidate()」；check-skill-scope.mjs 有专条断言。属于对齐而非偏离，但 list 恒返回数组、从不报 complete:false（bundledProvider.js:148），get 忽略 options.signal/cwd（:150），parsedCache 无失效（:76-83），overridePolicy.js 另立裁决真源与官方 rank/layer 并存。observed+inferred。
- 目录语义：官方 catalogDescriptionMaxLength=500 与 durable source.entries（tool-skill src/index.ts:65-77,349-365）在定制兜底里被复刻（index.js:3926-3931,4018），但兜底消息 source.entries 是全量 entries 而文本只列 budgeted.kept（:3968,3998,4009,4018）——官方 digestCatalogEntries 会按 entries 计算，潜在「文本与 durable 记录不一致」。observed（代码事实），影响 inferred。
- 规范文档差距：doc/skill-authoring-standard.md:30-43 的 frontmatter 表混入 IDE 私有字段；:21-24 根表把「内置 resources/.agents/skills」并列，而官方根是 .dsh/skills、.agents/skills、DSH_HOME/skills、DSH_BUNDLED_SKILL_DIR；:26-27 只说目录型，未提官方也认扁平 .md（filesystem:798-799）；:49 靠 deliveryNoteFor 与 skillDir 工具字段补偿官方 resourceBase.directory 提示；:181-185,222-224 承认官方目录唯一发布方、catalog-fallback 只是兜底，却仍保留自造预算。observed+inferred。
- 守卫体系：package.json:19 的 check:dsh-plugins 链含 10 个技能守卫；check-skill-frontmatter.mjs:114 明确「没装 dsh-runtime/yaml ⇒ 跳过 YAML 解析」是已知缺口；known-test-failures.json:6-48 登记 6 项既存红，F4 记「check-agent-tools 的 3 项基线失败」。本次实测 check-agent-skills 的 3 项失败是静态字符串判据与实现参数升级不同步；check-skill-scope 用真跑 provider + 反向突变，健壮性明显更高。observed。
- 可观测性：官方目录靠 durable skill-catalog source；定制 autoload 因为「dsh 会话正文不落盘、ctx.logger 不进 main.log」自建 skill-autoload.log（index.js:3783-3796）。属官方能力缺口（observed 注释），非规范违背。

## 4. 优化方案（四轴 × 优先级，recommended）

### P0 可靠性：先让守卫全绿、把事故面变成机器断言

1. 修 check-agent-skills 3 项基线失败：把 subsetWired 判据从字面量改为三参字面量/正则（允许后续参数），M1 反向突变同步；agentSrc 的 return names.length ? names : null 判据保留。改守卫、不改实现；验收：node dsh-plugins/check-agent-skills.mjs EXIT=0 且 M1 反向突变仍变红。
2. 把「host 平面 tool-skill/skill-filesystem 必须 disabled、preset 两行必须活」从注释升级为守卫断言（现仅 check-skill-scope 部分覆盖）；验收：在 check:dsh-plugins 链内加静态断言 + 反向用例。
3. 给 bundledProvider.list() 的 attach 形状校验补结构化告警（现有 console.warn 可能同样不落盘，可复用 skill-autoload.log），避免「保守退回全量」静默发生；补 list 返回 {candidates, complete} 的能力，使官方 incomplete 提示链路可用。
4. 补齐 parsedCache 失效（bundledProvider.js:76-83）：随包 SKILL.md 在产品内基本静态，但等级/正文热更新时与 list() 结果不一致；按 control.invalidate 或 stat.mtime 清缓存。

### P1 上下文开销与加载性能

5. skillAutoload 名单收敛或改摘要：当前 help-me-understand ≈3.6KB/会话首轮全文（cordis.patch.yml:23-24 自注 ≈900 tokens/轮）；建议默认置空、只对用户显式选择的技能走 skill_context，或把全文上限从 60_000 降到与 SKILL_BODY_MAX 同量级并复用 planSkillInjections。
6. 用户 provider 的 list() 每次重扫 + fingerprintOf 再 readdir（index.js:4878-4883、store.js:39-46,92）合并为一次扫描；把 fs.watch 换成官方同款 chokidar/fs/observed 思路，或至少让 watcher 与指纹共用一次结果。
7. ensureSkillCatalog 收敛为「只观察、不发布」：官方 dsh-tool-skill 已是唯一发布者（doc/skill-authoring-standard.md:180-185 已承认），双发布者带来 digest/entries 不一致风险；若保留兜底，令 source.entries 与 budgeted.kept 同源并加守卫断言。
8. 目录预算统一：官方 catalogDescriptionMaxLength=500、定制 SKILL_CATALOG_MAX_CHARS=20000、SKILL_CORE_LIMIT=40、capabilityLibrary.js:179-180 的 40/18000 四处常量分散；建议集中到 skillBudget.js 并由一处导出（现有 planCatalogLines 已在那里）。

### P2 架构收敛 / 去重复

9. 把自定义 frontmatter 解析收敛到「官方 yaml 口径 + 扩展元数据」：parseFrontmatter 换用与官方同形解析（复用 bundledProvider.parseBundledSkill 的字段提取或加 yaml 依赖），check-skill-frontmatter.mjs 的 skillProblems() 从「照搬」升级为「直接 import 共享函数」，消灭两套口径；清理 workflow-node-dev/SKILL.md:9 的 allowed-tools 无效字段。
10. tier/attach 上移：官方 tool-skill 已有 excludedSkills 配置（tool-skill src/index.ts:65-77,89-92）；可评估用 preset-level excludedSkills 表达「core 可见集」，把 partitionCatalog/catalog-fallback 的分级逻辑退役，只保留 modelInvocable 作为唯一开关。注意：这会改变「非 vssaros preset 不收窄」语义，需先与用户确认。
11. 统一 invalidate 句柄：现在 invalidateBundled（模块级单例，index.js:62,4817）、state.providerControl（每次挂载一份）、createSkillWriteService.invalidate 三套并存在双 plane 挂载下可能互相顶掉；建议按 createState() 收拢为实例级，并把 skillWriteService 也改为 per-apply（现在 activeSkillWriteService 是模块级，:4151-4164）。
12. 把 skillAutoloadFromOwnPatch() 的手写 patch 解析（:3838-3855）改为从已挂载 Config 读取（或在 preset 行显式带 config），消除「读自己包内文件补配置」这条隐式通道；与 composition-reference.md:9-18 的 config 整体替换语义对齐。
13. overridePolicy.js 的「单一裁决真源」与官方 rank/layer 裁决并存：建议把 override 降级为守卫/文档契约（现状已是），不再在运行时另做解释，避免两套裁决语义漂移。

### P3 安装与使用体验

14. skill_manage 的 name 描述允许 _（:4551），但官方 SKILL_NAME 只认小写字母/数字/连字符（dsh-skill src/index.ts:25）；用户技能 S1P4HelperSkill 等名与目录名不一致已在守卫提示里出现。建议 create/promote 落盘前就用 isSkillName + name==目录名校验，把「装完看不见」前移为「装时报错」。
15. capability_attach 满 40 的文案让模型「先 detach」（index.js:4430），但工具面没有 detach 工具；建议补 capability_detach（或让 capability_attach 接受清空参数），避免死胡同文案。
16. skill_search 的 description 仍指向原生 skill 工具（:4440），而 render 已改为引导 read_skill（:4481-4484）；工具快照按 descriptionHash 生成，改描述需同步重生成快照——建议一并做，消除「描述说 A、结果说 B」。
17. 安装后可见性反馈：把 skill_manage/商城安装成功与「下一个 available_skills 是否真的包含它」关联（复用 skill-autoload.log 或新增 catalog 日志），让「装了没生效」可查。
18. 写锁覆盖：IDE skillInstaller、stepMemory、商城 installBundle 与 skill_manage 共用 <skillsRoot>.lock 或同一原子写协议（现 index.js:4584-4586 明说挡不住 IDE 写者），消除并发丢更新。

## 5. 可落地的补丁草案（不实施，文件/行号级）

> 按「改动文件 → 具体位置 → 改法 → 保留行为 → 验收」列出；实施顺序 P0→P3，改前先跑 node dsh-plugins/check-skill-*.mjs 留基线。

### 草案 A（P0，最小、零功能风险）：修守卫漂移

文件：dsh-plugins/check-agent-skills.mjs

- :96-97：indexSrc.includes('skillSubsetFor(options, dataRootOf(config))') → indexSrc.includes('skillSubsetFor(options, dataRootOf(config), agentId)')（与 index.js:4892 当前实现逐字一致），agentSrc.includes(...) 不变。
- :194：subsetWired 同样改为三参字面量（或 /skillSubsetFor\(options, dataRootOf\(config\), agentId\)/）。
- :211：M1 替换目标改为三参字面量 s.replace('skillSubsetFor(options, dataRootOf(config), agentId)', 'null')。
- 保留：M2–M5、预算/清单/退役/反向突变全部判据不变；不改 vssaros-skills/lib/index.js。
- 验收：node dsh-plugins/check-agent-skills.mjs 从「3 项失败」变 EXIT=0；把 index.js:4892 临时改回两参（内存副本即可）应让 M1 变红；check-skill-scope.mjs / check-skill-tier.mjs 保持 EXIT=0。

### 草案 B（P0）：双平面状态守卫

文件：新增 dsh-plugins/check-skill-planes.mjs，并接入根 package.json 的 check:dsh-plugins 链（与 check-agent-skills.mjs 同款接入方式，package.json:19）。

- 判据：读 dsh-plugins/vssaros-skills/cordis.patch.yml、preset-standard.baseline.yml、vssaros-skill-bundle/cordis.patch.yml，断言 host 平面两行 disabled 语义仍在、preset 内两行未被禁用、随包 filesystem 行仍注释；反向突变（放开 host 行）必须判红。
- 保留：skillScopeMode: legacy 一键回退、vssaros-skill-bundle 注释里的回退说明。
- 验收：新守卫 EXIT=0；check-skill-scope.mjs ① 两条断言不受影响。

### 草案 C（P1）：目录兜底 entries 与文本同源

文件：dsh-plugins/vssaros-skills/lib/index.js

- :3968 const entries = skills.map(...) 保持（官方 catalogHistory 用它判 digest）；在 :4018 之前新增 const publishedEntries = budgeted.kept 对应条目（由 listed/ordered 与 budgeted.kept 一一映射），把 source.entries 改为 publishedEntries，让 durable 记录与 available_skills 文本一致。
- 配套 dsh-plugins/check-agent-skills.mjs ③ 区新增断言：source.entries 在 :4001-4019 块内派生自 budgeted.kept；反向突变（改回 entries）应判红。
- 保留：system-reminder 框架、tier 分区、always 摘要行、extendedHint、catalogPublished WeakSet、incomplete 时不发布。
- 验收：check-agent-skills / check-skill-tier / check-skill-scope 全绿；隔离 DSH 里开一个空 catalog 会话，比对 decision.messages 文本行与 source.entries。

### 草案 D（P1）：autoload 预算与名单

文件：dsh-plugins/vssaros-skills/cordis.patch.yml、dsh-plugins/vssaros-skills/lib/index.js

- cordis.patch.yml:27-28：把 skillAutoload: [help-me-understand] 改为 skillAutoload: []（缺省完全不介入）；保留注释里「唯一全文特例」说明与 installSkillAutoload 的 fallback 解析（空列表即 no-op）。
- index.js:3750 SKILL_AUTOLOAD_MAX_BODY = 60_000 → 改为从 ./core/skillBudget.js 导出的 SKILL_TOTAL_MAX（20000），并在 :4102-4105 复用；或在 installSkillAutoload 注入时用 planSkillInjections 对 always 名单做一次贪心预算。
- 保留：boot/registered/enter/inject 四段日志、injectedAgents WeakSet、skill_content 格式、ensureSkillCatalog 仍挂同一 pre-step。
- 验收：scripts/smoke-skill-autoload.mjs 现有用例（含空配置不注入）；check-agent-skills ③「全文链路仍是显式特例」断言要求 patch 仍含 skillAutoload: 与「唯一的全文特例」字样——改列表为空仍满足。

### 草案 E（P2）：frontmatter 单一口径

文件：dsh-plugins/vssaros-skills/lib/core/skills.js、dsh-plugins/check-skill-frontmatter.mjs、dsh-plugins/vssaros-skills/package.json

- skills.js:67-91 的 parseFrontmatter 改为「调用与官方同形的 YAML 解析」（官方用 yaml 包；本仓库可在 package.json 加依赖或直接复用 check-skill-frontmatter.mjs:43-52 的 loadDshYaml 思路），skillFromFile 后续 meta.* 读取保持标量兼容。
- check-skill-frontmatter.mjs:59-97 skillProblems() 改为 import 共享解析（若只在守卫侧则保持现样，但把 SKILL_NAME / LEGACY_KEYS / BOOLEAN_WORDS 从共享模块导出），使「守卫判据」与「provider 解析」同源。
- 保留：activation/tier/override/owner/storeId/displayName/match/category/version 扩展字段、DEFAULT_ACTIVATION='manual'、isSkillName、toCandidate 的契约。
- 验收：174 个随包技能 + 用户技能扫描结果与改动前逐条一致（先导出一份基线 JSON）；5 个名/目录不一致仍只提示；check-skill-bundle/tier/scope 全绿；顺带删 workflow-node-dev/SKILL.md:9 的 allowed-tools 行。

### 草案 F（P3）：安装时校验 + detach + 写锁覆盖

文件：dsh-plugins/vssaros-skills/lib/core/skillManage.js、dsh-plugins/vssaros-skills/lib/index.js、dsh-plugins/vssaros-skills/lib/core/capabilityTools.js

- skillManage.js 的 create/promote 落盘前增加 isSkillName(name) && name === 目录名 校验（复用 core/skills.js:59-61），拒绝时返回带原因的结果而不是写盘；index.js:4551 的 name 描述同步改为「小写字母/数字开头，只含 - 与数字/小写字母，且与目录名一致」。
- capabilityTools.js:63-95 createCapabilityAttachments 已有 detach/clear 但工具面未暴露：在 index.js:4397 附近新增 capability_detach（参数 name, all?:boolean），执行后同样 invalidateBundled?.()；:4430 的满额文案改为指向 capability_detach。
- 把 acquireFileLock(lockFileFor(skillsRootOf(config))) 的协议文档化并推广到 vssaros-agents/lib/stepMemory.js 与 vssaros-marketplace/lib/installers.js 的同目录写入（或统一走 skillManage 的 atomicWriteSync）。
- 保留：审批闸只拦 skill_manage（capability_attach/detach 属会话内存，不写盘）；CAPABILITY_ATTACH_MAX=40、attachProblems。
- 验收：新增守卫断言「工具清单含 capability_detach」+ 反向突变；check-skill-scope ⑦ 端到端（真服务 + 真 provider）不受影响；工具快照 tools-snapshot.json/descriptionHash 需按仓库既有流程重生成。

## 6. 边界与未验证项

- 本报告的官方源码取自随附 runtime 0.2.3-alpha.4 的 src/index.ts（npm 包同时含 lib/index.js 与 src/），与运行中的 Host 是否逐字节一致未验证；--dump-config 是运行态证据。
- upstream-skills 在 runtime 内未见 register() 调用方，是否启用未验证；dsh-skill-office 走自己 provider。
- 商城后端、Bot 包安装链仅由子代理逐行读源码取证（vssaros-marketplace/lib/agentTools.js:250-380 等），未做真实安装端到端。
- 所有补丁草案均未实施、未跑端到端；「验收」列是实施时应执行的检查，不是本次已通过的结论。
- 守卫实测仅列出本次跑过的 5 个脚本；check:dsh-plugins 全链、compile-check-ts-native、valid-layers-check 未在本次分析中运行（未改 src/ 下 TypeScript，按 R16/R18 不触发）。
