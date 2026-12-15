# Vision Router（t1）：供应链与最小接入范围

调查基线：工作区 `a607adf40fcb56998b283d3bdd0f162d9c40b637`，git 工作树干净。业务源码只读，未安装/替换插件，未改真实 profile、凭据、运行时、构建输入或团队数据。以下不构成实现或 E2E 验收。

## 1. 上游、实装与隔离来源

| 来源 | 核实结果与边界 |
| --- | --- |
| 上游 3.4.5 发布归档 | 默认 npm registry 的 `npm view dsh-vision-router@3.4.5` 返回 E404；版本表可见 3.4.0、3.5.0、3.6.x，没有 3.4.5。当前可访问路径未找到实际 3.4.5 tarball，不推断其他 registry 或本机曾经解压的内容。无 release integrity/SHA256 或逐文件对照证据，不能声称已在字节级与上游核对。 |
| 仓库登记来源 | `git show 0de4adb3fac:dsh-plugins/dsh-vision-router/package.json` 为 3.4.0；从该提交中登记的 3.4.0 随包基线到 HEAD，vision-router 子树共 10 文件、301 插入/31 删除，涉及 `lib/client.js`、`lib/settings-ia-client-prelude.js`、`lib/settings-native-card-layout.js`、`lib/web/dsh-settings-017-root-transport.js`、`lib/dsh-support-window.js`、`test/settings-guide.test.mjs`、`test/settings-model-picker.test.mjs`、`package.json`、`VENDOR.md` 和 `docs/architecture/client-ui-lifecycle-notes.md`。此差分不是对 3.4.5 npm 归档声称的差分。 |
| 最新本地改动链 | `660f2a2867a`（3.4.4）：模型选择器布局、prelude 与测试；`a607adf40fc`（3.4.5 声明）：在 `settings-ia-client-prelude.js:132-139` 增加 `remote.models.catalog → remote.session.modelCatalog → remote.invoke(models/catalog)` 回退和解包，在 `test/settings-model-picker.test.mjs:109-127` 添加两个入口夹具。此链是本地可追踪证据。 |
| 新环境 vs 现装 profile | 仓库版本/安装清单位于 `dsh-plugins/dsh-vision-router/package.json:3,54-56,78`：3.4.5 声明 Node ≥24.9.0、DSH `>=0.2.1-rc.5 <0.3.0-0`；代码 `lib/dsh-support-window.js:20` 放宽到 `<0.4.0-0`，两个口径不一致。当前默认 Node 22.22.1；随包 runtime 是 0.3.0-rc.1。实装 `C:/Users/qiuzijian/.vssaros/dsh-home/profiles/vssaros/node_modules/dsh-vision-router` 不是链接，读出的版本是 3.4.5，`lib/settings-ia-client-prelude.js` 的 SHA256 为 `BF31994C0CBFC3C1C4BE8F6677E46D9E6DB500DB440A565E0602B845DF5699B9`，与仓库当前文件相同。不能把当前运行的 DSH 运行时或该 profile 当作修复候选的验证沙箱。 |
| 版本留痕 | `dsh-runtime/0.3.0-rc.1` 位于 `.gitignore:384` 覆盖范围，`git ls-files dsh-runtime/**` 为 0；不是可独自复现的源码副本。VENDOR 仍称 3.4.0 且称 lib 未改，与当前版本和差分不符；不建议借范围外文档改写扩大实现任务。隔离验证应记录已核的基线 commit、与基线对比的精确补丁 SHA256，然后使用单独 Git worktree/分支、独立受管测试进程，以及新建临时 `DSH_HOME`/profile；不要把分支当作 OS 进程或配置隔离。 |

### 副本安排（供审核）

当前未创建源码副本：业务副本需要先有批准后的可验证差异；最小实验可直接从已核基线独立 worktree 出测试补丁，无需先复制大型运行依赖。原工作区保持不动。若批准后需要候选包，另将候选复制到同源独立 profile 并留 diff/包摘要；开发时用匹配的 Node（已有 DSH runtime 的 `node.exe` 时先核版本），不更改全局 Node/npm/pnpm，不覆盖运行的插件目录。

## 2. 真实入口与能力链路

- **登记与真实渲染**：`lib/index.js` 的安装入口把设置组件交给 `lib/web/model-picker.js:11-15` 的 controls。它装载 `lib/vision-model-visibility-boundary.js`、`lib/strict-live-model-client-prelude.js`、`lib/wrapper-scope-client-prelude.js`；`lib/client-script-carrier.js:68-89` 同时接线结构化 index-inject 与 `tapIndex`，因此只改一个注入点不够。`lib/client.js:3831-3933` 表明设置 UX 还包括 `extraVisionModels`；另有 `textProvider` 是文字模型，不能和识图模型混为一谈。当前 `settings-model-picker.test.mjs` 使用 `settings-native-card-layout.js` 派生后的组件，`settings-guide.test.mjs` 用原 `lib/client.js`；应明确内外入口及遗留完整面板的消费者。
- **0.3.0-rc.1 原生 API**：`dsh-api-settings-controller/lib/types/models.d.ts:12-26` 的 `ModelController.catalog()` 实际在 `ctx.remote.models`，类型 `lib/typert.remote-client.d.ts:18-34` 给出 `remote.models.catalog() → Promise<RemoteResult<ModelCatalog>>` 和 `models/catalog`。同包 `lib/index.js:261-311` 从 live registry 读 providers/listModels/resolveModelInfo，按提供者隔离失败，最终过滤空模型组，不要求选择 Session。生成客户端未暴露旧 `remote.session.modelCatalog`；`dsh-api-remotes/lib/types/client/index.d.ts:24` 选择注册来自 `dsh-api-settings-controller/remote`。因此先适配稳定可用的新 `remote.models.catalog()`；旧 `session.modelCatalog` 只能作为旧 Host 兼容，不能作为 0.3.0-rc.1 的必需依赖。
- **设置页读取现状**：`settings-ia-client-prelude.js:129-140` 优先 `connection.api.llm.models`，否则 `remote.models.catalog`，再 `remote.session.modelCatalog`，再 `remote.invoke(models/catalog)`；`catalogSource` 是原先取得的 llm，不一定是新 models。通过 `helpers.unwrapModelsResult` 解旧 `{result:{ok,value}}`，错误会被抛出。`{ok,value}/{ok,error}` 也需在适配层正常解包。最内层强制兼容 `lib/client-host-compat-prelude.js:41-54` 会包装 `session.modelCatalog` 返回旧 `{result}`；合并时按数据源统一，不能再套一层或把错误当空列表。RemoteResult 失败必须显式失败并保留已选值，不能拿模型选择器当作保存已生效的证明。
- **当前刷新缺口（静态推导）**：原生 0.3 UI 在 `dsh-client-ui-model-selection/lib/client.js` 的 `ModelCatalogDirectory` 首装调用 `remote.models.catalog()`，监听 `llm/adapters-updated`、`llm/models-updated`、`settings/document-updated`、`credentials/record-updated`、`credentials/reference-updated`，连接重置另处理；实际界面读 `modelDirectories.directoryFor(sessionId)`。与上面 `settings-ia-client-prelude.js:147` 的默认订阅（仍 `credentials/updated`）和 `lib/client.js:792-801` 的辅助订阅不同，且包裹器监听对象也不是同一个服务层；`settings-ia-client-prelude.js:146` 中 `invalidateCatalog` 只在已有 ready 组时立即重读，新出目录的空页/失败需要明确的重试或刷新路径。重构时可考虑接共同目录来源/配置就绪通知，避免仅靠改动监听名字掩盖时序，不能假设事件一定能让读请求穿过旧缓存。
- **两套实时补全**：`live-model-discovery.js:15-23,377-408,483-553` 只针对配置的 pi 提供者中 `openai-completions` / `openai-responses`、baseURL 可解析且凭据就绪的候选，经提供者 `/models` 拉取按连接指纹保存；不等于 Host 自带注册表完整目录。`strict-live-model-client-prelude.js:8-109` 才把 Host 目录和 live 快照按 active provider 身份合并、去重、保留 Host 组，新 live id 标记 `visionRouterLiveDiscovered`。活跃但没有枚举的组在 `live-model-client-prelude.js:223-233` 提供手动哨兵（需交互输入真实 ID），该哨兵不可写入/执行。原生 rc.1 `ModelController` 没有读取这份私有 live 状态；需要决定“只发现进识图选择器”还是“也写回 Host 通用目录”。后一种会改/扩 Host 契约，不宜当最小接入默认做。
- **能力过滤不是输入模态过滤**：`lib/client.js:804-821` 仅对已知正 `attemptable === false` 剔除模型；未知/没有图像指示仍显示；不按 `inputModalities`/vision badge 永真过滤。排除 `vision-http`、`vision-chain`、内部规则名、`deepseek-official-native`、`*-vision` 等 wrapper；允许有自身 ID 的普通供应商。`/model-capabilities` 拉取失败时页还能保留候选，不能据此承诺可执行。真实能否投图、错误回退、多模态识别及实时补全需要单独验证，不以 API 已有 groups 或界面已有选项代替。
- **不是只改目录读取就能闭环**：`settings-ia-client-prelude.js:142-145` 能力数据仍经本地 `/_dsh/vision-router/model-capabilities`；`lib/settings-client-017-compat.js` 和 `lib/web/dsh-settings-017-root-transport.js` 另影响 0.3 Cordis 根 scope 的本地设置桥、乐观读回和 Cordis 安装。现装同版文件已经匹配，但真实兼容状态未验；不修改生产凭据或配置。

## 3. 最小实现候选清单（尚未实施）

| 位置 | 建议最小动作/边界 |
| --- | --- |
| `dsh-plugins/dsh-vision-router/lib/settings-ia-client-prelude.js` | 收敛目录 source 的失败/载荷语义和 `loadCatalog`、`invalidateCatalog`、重试；保持已有 hand-off、设置草稿及保存行为。 |
| `dsh-plugins/dsh-vision-router/lib/web/model-picker.js`、`lib/client-script-carrier.js`、`lib/settings-client-loader-lifecycle.js` | 优先复用现有统一双 carrier/lifecycle，不在页面或宿主另写第二套注入；按根 scope 验证真实加载顺序。 |
| `dsh-plugins/dsh-vision-router/lib/strict-live-model-client-prelude.js`、`lib/client-host-compat-prelude.js`、`lib/client.js`（目录读取/refresh/filter 邻域） | 明确 0.3 的 live 合入与刷新所有权、各适配层不覆盖或不兼容包装；保留默认过滤与本地设置桥。仅当验证定位到响应结构/过滤/刷新代码时触及对应文件。 |
| 仅有明确证据的附加热修 | `settings-native-card-layout.js` 的变换锚点：当前是编译期派生，改 UI 必须在其变换前做；不改两套文件来重复修补同一段。`settings-limit-client-prelude.js`、`lib/web/dsh-settings-017-root-transport.js` 等兼容层需单独回归才能评估是否动。 |
| `dsh-plugins/dsh-vision-router/test/settings-model-picker.test.mjs`（新增姊妹回归可） | 覆盖真实源壳、合法 RemoteResult 成功/失败、仅已知不可执行过滤、配置变更、重连和重新列出、已保存选择、取消旧请求、两 carrier；回归现有切换、保存、只显示目录/能力缺失。 |
| `dsh-plugins/dsh-vision-router/test/settings-guide.test.mjs` + 新增 live 测试 | 保留设置引导；为 discovery 到筛选后的识图选择补端到端用例，而不是只验证 Host 返回列表。若在现有 prelude 改文案，检查 `settings-guide` 和布局锚点。 |
| `package.json` / `product.json`（若改，仅版本标识别名） | 只有后续提交包时按既有 release guard 约定一起核对，不先改依赖清单或发布配置；本轮未改。 |

**非目标**：向普通聊天模型选择器泄漏 DVR 内部路由/不合法模型；将手动哨兵当真正模型；重新引入另一源注册表；修改生产 profile、全局版本、凭据、`dsh-runtime`、历史 VENDOR 承诺或其他项目设置。

## 4. 相关验证与基线

- 已运行（未改文件前，Node 22.22.1）：`node --check` 对上述五个当前已加载/关联的 prelude/client JS（实际命令见报告）；`node --test dsh-plugins/dsh-vision-router/test/settings-model-picker.test.mjs` exit 0，6 tests / 6 pass。此回归有已存选项、切换和保存、错误保留、原生结果、`remote.models.catalog`、`remote.invoke` 及样式锚点；未测真实的 `RemoteResult` 嵌套/能力失败、live 合并及异步失效。运行有 React key/act warnings，不能当作无警告。
- 尚未运行：`settings-guide.test.mjs`、live discovery/组合层、客户端兼容与生命周期专项、`npm run check:dsh-plugins` / `check:dsh-release`。仓库根 `npm run` 通用测试脚本不是这些随包独立 ESM 测试的入口；本轮没有为它们伪造通用 suite 入口。
- 后续建议先 A 类：证据核对（记录 Node、源码/补丁摘要、原生生成契约），B 类：定向 node:test（实际 React + 两个 carrier），C 类：fresh profile 对已构建运行时执行只读/临时 wire 检查，验证由真实目录出现可选择的模型、改变配置/恢复凭据目录更新、恢复可解析、包与使用处身份一致。真实外部供应商/付费识图与当前生产 profile 端到端不在本轮动作内。
- 项目卡现有 F/Q 未见这一目录接通功能的既有结果；保留通用设置、目录失败时保存值、视觉默认路由和权限；无已登记相关行为需声明已端到端验证。