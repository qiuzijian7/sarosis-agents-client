# VsSaros 会话产物自动入库实施计划

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task. 执行需另获批准。

**目标：** VsSaros 默认不采集；用户启用后，把正式交付的文档和以 `【交付定稿】` 开头的最终聊天回复归档到选定的本地知识库分类。

**架构：** 知识库宿主从真实会话记录发现符合条件的新交付，直接提交给有界归档队列。归档服务复用现有库锁、路径围栏和索引刷新；设置和回执 UI 不参与触发写盘。

**技术栈：** Node.js、Cordis、React/TypeScript、`node:test`、知识库守卫脚本、官方 Windows 电脑操作。

设计依据：[首版设计](../superpowers/specs/2026-12-10-session-kb-auto-archive-design.md)（`d867eae1809`）。落实 Q6；保留 F31/F37/F39 的交付卡、媒体预览和去重，以及 Q1/Q3 的权限语义。

---

## 0. 建立隔离基线与事件夹具

- 读取已批准设计和工作树状态，使用隔离开发目录及临时 profile/vault。保留当前工作树的无关改动和暂存文件，禁用真实飞书发布，不在活动宿主安装或重启。编辑 `src/` TypeScript 前后执行 `npm run compile-check-ts-native`；类型错误未清零不跑测试；不使用 `npm run compile`。
- 使用同版隔离 DSH 和无敏感内容的受控模型回合，捕获真实 `present` 成功与失败、最终助手消息、正常/取消/错误/输出截断终态、子会话、重新打开行为；确认 `snapshotEvents` 边界、工作区根与用户触发身份。夹具只保留合成正文及可移植路径，不复制用户会话。入口定位：`dsh-plugins/dsh-better-sidebar/src/client/sidechat-transcript.ts:884–918,1267–1284`、`dsh-plugins/vssaros-bridge/lib/runs.js:72–97,154–179`、`dsh-plugins/vssaros-agents/lib/modelSelection.js:69`。当前静态证据不等于已验证宿主契约：缺乏正向证据时停止该入口，不用 DOM 或工具参数降级触发。
- 各阶段先补能精确失败的用例，再写最小实现、复跑并检查差异。新模块和测试名以下列文件为准；可用 `node --test --test-name-pattern=模式 <文件>` 分批验证。隔离提交只纳入本任务路径，提前核对提交钩子会改动的版本元数据，不绕过钩子。

## 1. 识别完成回合中的正式交付

**文件：** 新增 `dsh-plugins/vssaros-kb/lib/core/kbSessionArchiveCandidates.js` 和 `dsh-plugins/vssaros-kb/scripts/kb-session-archive-candidates.test.mjs`。

- [ ] 以真实事件夹具写红测：只有同轮权威 `deliverables/presented` 文件记录生效；失败调用、工具参数、其他回合、普通路径引用不生效。标记只接受最终回复中首个非空行；中间回复、用户消息、引用、代码块、无正文、取消、出错或截断均不入库。
- [ ] 实现纯函数 `collectArchiveCandidates({ sessionId, turn, events })`：只解析已限定的单轮窗口；需要正常完成，文件项仅取权威记录的路径/描述，正文仅取最后有效完成的助手回复（如果最终回复无标记，不向前回退）。例如标记纯函数：

```js
export function parseMarkedFinalText(value) {
  if (typeof value !== "string") return null;
  const lines = value.replace(/^\uFEFF/, "").split(/\r\n|[\n\r]/);
  const first = lines.findIndex(line => line.trim().length > 0);
  if (first < 0 || !/^ {0,3}【交付定稿】[ \t]*$/.test(lines[first])) return null;
  const body = lines.slice(first + 1).join("\n").trimEnd();
  return /\S/.test(body) ? body : null;
}
```

- [ ] 复跑：`node --test dsh-plugins/vssaros-kb/scripts/kb-session-archive-candidates.test.mjs`；退出 0，且解析模块无文件 I/O。

## 2. 固定目标并限制后台恢复

**文件：** 新增 `dsh-plugins/vssaros-kb/lib/core/kbSessionArchiveSettings.js`、`lib/core/kbSessionArchiveQueue.js`（同一包）和 `dsh-plugins/vssaros-kb/scripts/kb-session-archive-state.test.mjs`；修改 `dsh-plugins/vssaros-kb/lib/index.js` 的授权路由和 Host 安装入口。

- [ ] 写红测：无/坏配置关闭；当前页面切库不漂移；非所有者、无效分类和并发旧版本拒绝；重复通知只入队一次；停用或换目标后旧任务不能写；重启不回扫历史。
- [ ] 接入独立同源 `GET/POST /x/kb/api/session-archive-settings`。服务端按 `listAllVaults` 和 `noteCatalog` 精确验证 vault ID 与已存在分类，不接受机器路径、不调用会重定向到当前库的工具。POST 只接收 `enabled/vaultId/category/expectedRevision`，服务端维护代次；GET 提供可选目标与失效状态。使用产品数据根下独立设置文件，不进入原有 `/api/kb-settings` 全量保存流程。
- [ ] Host 只挂一个采集器。会话状态通知只用于发现新正常完成的回合，读取单轮有界持久化窗口，再直接调用队列；不在通知链等待归档。源会话须经阶段 0 证据确认是用户本机主会话。启用之前开始的回合不回填。队列仅记录回合标识和边界、归档键、代次以及状态；不另存正文和绝对路径。仅恢复明确持久化的待办，限制待办数量和单写者，注销即取消尚未开始的任务。
- [ ] 设置、目标切换与队列的并发顺序用现有锁和 `atomicWriteFile` 收敛，临近发布时再次核对代次与目标。写入失败或版本冲突应有可见状态；关闭成功后未发布的工作不得继续发布。
- [ ] 复跑：`node --test dsh-plugins/vssaros-kb/scripts/kb-session-archive-state.test.mjs`；退出 0，能区分重复通知、明确待办恢复与禁止历史回扫。

## 3. 保留原件、生成笔记并在重试时去重

**文件：** 新增 `dsh-plugins/vssaros-kb/lib/core/kbSessionArchiveWriter.js` 和 `dsh-plugins/vssaros-kb/scripts/kb-session-archive-writer.test.mjs`；复用 `dsh-plugins/vssaros-kb/lib/organize.js:206`、`lib/lock.js`、`lib/core/kbDocExtract.js:138` 和 `lib/index.js:6062`。

- [ ] 用临时 vault 写红测：工作区和库边界、兄弟目录/跨盘、junction 与符号链接、文件替换、超限、Windows 路径别名、同名人工笔记、原件已写但笔记失败。另测两种正文路径和抽取失败。
- [ ] 只处理已登记的本机普通文件：验证工作区根及候选真实路径、打开文件句柄后的 `stat` 与当前路径是否指向同一对象，读取过程加硬限额；工作区外源、非本机根、目录或越界链接不归档。不从正文派生文件路径、命令或权限。目的地同样校验真实库根、分类和原件目录，不自动创建替代分类。
- [ ] 依设计限制每轮 20 项、每件 20 MiB、合计 50 MiB、单笔记 262144 字。Markdown/TXT 提取正文；PDF/DOCX/EPUB 复用 `extractDocText`，不为归档请求外部内容；HTML/PPTX/XLSX 或无法提取的文件保留原件并生成「仅原件，未提取正文」笔记。不要把源文档的前置信息套作归档笔记的权限或同步元数据。
- [ ] 在库锁内以 `sessionId + turn + kind + 规范工作区相对身份` 计算稳定键。自动原件保存在 `数据源/raw/.session-archive/<key>/`，笔记放固定分类并关联本地原件；用打开校验和原子不覆盖的发布路径，遇到名字冲突不改人工文件。记受控前置信息 `sessionArchiveKey` / `sessionArchiveVisibility: local-only`、会话/回合与相对来源。恢复时检查已有原件及指纹并重用副本，旧人工文件不覆盖。
- [ ] 补专用素材目录的兼容测试：归档原件可经现有权限入口打开，但批量构建与转换不应把它再产成缺失本地标记的笔记。检查 `dsh-plugins/vssaros-kb/lib/core/kbDocExtract.js`、`lib/store.js` 和实际 IDE 素材扫描入口，已经排除的路径不重复修改。写入成功后沿用 `refreshDerived`；派生刷新失败单列，不回滚已有笔记也不重复复制。
- [ ] 复跑：`node --test dsh-plugins/vssaros-kb/scripts/kb-session-archive-writer.test.mjs`；退出 0，验证实际文件和字节，不只验证返回状态。

## 4. 将自动入库与自动发布隔开

**文件：** `resources/.agents/kb/feishu-sync.mjs`（真源）、`dsh-plugins/vssaros-kb/scripts/feishu-sync.mjs`（字节一致的副本）、`dsh-plugins/vssaros-kb/lib/index.js:6504,6574,6651`；新增 `dsh-plugins/vssaros-kb/scripts/kb-session-archive-feishu.test.mjs`。

- [ ] 用临时 vault 与假 CLI 写红测：自动模式不创建、更新或附带归档正文和原件；包括普通笔记引用本地归档原件、目录映射、剪存定时触发、曾手动同步过的笔记、`--prune` 和派生内容。显式同步普通笔记及手动发布的既有权限语义保持不变。
- [ ] 给所有后台同步入口透传明确自动模式。把完整本地清单和本次可发布清单分开：前者用于迁移和判断本地仍存在的记录，后者用于远端写入和派生输出；不能因为不发布而当作已删除。自动模式过滤作者不可冒用的本地归档标记，不上传本地归档附件或经相对路径/链接指向它的文件；不披露不可发布条目的标题、正文或链接到自动发布的目录/导图。真源与副本一起校验，不因自动过滤改变手动流程。
- [ ] 复跑：`node --test dsh-plugins/vssaros-kb/scripts/kb-session-archive-feishu.test.mjs`，以及 `node dsh-plugins/vssaros-kb/scripts/check-kb-feishu-clip.mjs` 和 `node dsh-plugins/vssaros-kb/scripts/check-kb-feishu-args.mjs`。均退出 0，假 CLI 不收到归档内容或删除请求，无真实远端写入。

## 5. 接入设置和回合回执

**文件：** `src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx`、`dsh-plugins/vssaros-kb/lib/client.js`、`dsh-plugins/vssaros-kb/lib/index.js`、`dsh-plugins/vssaros-kb/package.json`；新增 `dsh-plugins/vssaros-kb/scripts/check-kb-session-archive-ui.mjs`。生成文件按现有脚本产出，不手改压缩 bundle。

- [ ] 写两种承载入口的红测：默认关闭、必须选择已有目标、保存成功才显示生效、离线不可覆盖设置，旧手动导入仍可用。复用现有知识库表单和样式；在隔离 Host 核对 `conversation.chat.turnTail` 与会话投影真实契约后接回合回执。投影只聚合数据，不触发写盘；只展示 `archived/skipped/failed`、脱敏原因及现有本地笔记打开入口，不显示绝对路径。
- [ ] 补发布文件清单和适配范围；类型检查后构建知识库侧栏并同步：

```powershell
npm run compile-check-ts-native; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm --prefix src/vs/sessions/contrib/agentStudio/webview run build:kbSideview; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node dsh-plugins/vssaros-kb/scripts/sync-kb-sideview.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node dsh-plugins/vssaros-kb/scripts/check-kb-session-archive-ui.mjs; exit $LASTEXITCODE
```

- [ ] 核对两种承载设置口径、手动入口、现有交付卡及生成物差异。命令均须退出 0。

## 6. 验收并分开报告证据

- [ ] 在 `dsh-plugins/vssaros-kb/scripts/check-all.mjs` 接入适用守卫；根目录运行 `npm run compile-check-ts-native`、`npm run valid-layers-check`，通过后运行各阶段 `node --test`、`node dsh-plugins/vssaros-kb/scripts/check-all.mjs`、`node dsh-plugins/check-plugin-files.mjs`、`git diff --check`。TypeScript 目标回归走工作区既有测试入口；同步脚本需保持 SHA-256 相等，由 `src/vs/sessions/contrib/dshHarness/test/common/dshPluginPackages.test.ts` 的既有守卫核对。
- [ ] 打包候选并在隔离同版本 Host 验证真实交付，从当前设置、成功/跳过/失败回执、正文/原件、可检索性和禁传断言分别取证。验证重启恢复不重复、无效目标时依旧正常交付、未标记回复与历史回放不入库；保留手动导入和 F31/F37/F39 的显示行为。
- [ ] 使用**官方电脑操作**做独立桌面端到端，先检查能力、桌面锁定和应用授权，优先以窗口可访问性在后台操作。在隔离实例：关闭时交付不入库；开启、选库与分类后分别交付 Markdown 文件和聊天定稿；在知识库搜索并打开结果；重开确认不重复；关闭后再次交付不写；验证未标记回复和无效目标。若仍出现 `NATIVE_EXITED` / `NATIVE_CLEANUP` 等原生连接错误，停下并报告未验证；不以 DOM、接口、单测或手工结果充作桌面实测。
- [ ] 审核最终差异，分别记录自动回归、隔离 Host 及真实桌面结果，更新 Timeline 与 F/Q。未验证的要求保持打开，不安装或发布到当前用户宿主。

**执行预估：** 超过 20 分钟。须确认执行后才改功能代码；本计划不授权更新活动宿主、远端发布或更动已有暂存项。
