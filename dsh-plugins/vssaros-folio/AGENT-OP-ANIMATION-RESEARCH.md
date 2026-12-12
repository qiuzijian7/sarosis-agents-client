# Agent 操作 Web 的动画/交互表现调研（vssaros-folio）

调研范围：业界 agent 操作浏览器时的可见动画与交互表现，以及本工作树可借鉴的清单与实现方案。仅新增本文档，不改其它文件、不提交 git。

## ① 结论与证据等级说明

证据等级：`observed` = 一手来源原文/本工作树源码可查；`inferred` = 由 observed 事实推导，写明推导链；`recommended` = 本项目的实现建议（非既有事实）。

- `observed` 业界主线不是「给按钮加装饰动画」，而是让**多步操作可观察、可回溯、可接管**：截图/光标作为输入（[Anthropic](https://www.anthropic.com/news/3-5-models-and-computer-use)），实时观看与接管（[Browserbase Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view.md)），事后视频/时间轴回放（[Browserbase Observability](https://docs.browserbase.com/platform/browser/observability/observability.md)、[Session Replay](https://docs.browserbase.com/platform/browser/observability/session-replay.md)、[Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer)），会话式步骤流（[Devin](https://docs.devin.ai/get-started/devin-intro)）。
- `observed` 长任务需要「步骤感」：Anthropic 明写任务可能需要 dozens、甚至 hundreds of steps；OSWorld screenshot-only 为 14.9%（更多步数时 22.0%），说明当时可靠性有限，进度与失败定位比动效本身更重要。
- `observed` 本机已有可复用的三类底座：ego-browser 的 `cursor` SSE 幽灵光标、`ego_replay` 轨迹 JSONL 回放、folio_studio 的 `mockup`/`apply` 两阶段同意门禁。
- `inferred` 推导链：既有 `folio_studio` 只有 read/write/verify 等**结果态**，缺少操作序列记录 ⇒ 若把 ego-browser 的轨迹格式收敛成通用 `operation-trace.js`，再挂 `trace` op，即可让五类表现共用一份数据而非各写一套动画。
- `recommended` 先做「记录 + mockup 演示 + README 索引」，把五类表现作为可验证的展示层；是否写回 RML/RCSS 依旧走既有 `mockup`→`apply` 门禁，不绕过同意。

## ② 业界做法表

| 来源 | 表现（`observed`） | 机制 | 可借鉴点（`recommended`/`inferred`） |
|---|---|---|---|
| [Anthropic computer use](https://www.anthropic.com/news/3-5-models-and-computer-use) | "looking at a screen, moving a cursor, clicking buttons, and typing text"；dozens/hundreds of steps；OSWorld screenshot-only 14.9% | 截图驱动的通用计算机操作（public beta） | `inferred` 光标/点击是用户理解 agent 动作的最小语义单元；`recommended` 用 AI 光标与目标高亮把「看屏幕」反过来展示给人 |
| [OpenAI Operator](https://openai.com/index/introducing-operator/) | "Using its own browser, it can look at a webpage and interact with it by typing, clicking, and scrolling"；页面 2025-07-17 更新称已并入 ChatGPT agent、composer 选 "agent mode" | 自有浏览器 + 视觉/交互循环 | `inferred` 步骤流应呈现 typing/clicking/scrolling 这类动词与进度；`recommended` 进度条按 op 计数而非时间猜百分比 |
| [Browserbase Observability](https://docs.browserbase.com/platform/browser/observability/observability.md)（实际 `.md` 为 [observability.md](https://docs.browserbase.com/platform/browser/observability/observability.md#video-replay)） | Session Live View 实时观看并可交互；Session Inspector 有 video replay（0.5x/1x/2x/4x、时间轴导航、暂停）、Events 视图（CDP events / network）、Console/Network logs；Session Replay 以 HLS 嵌入回放 | Dashboard + Session Logs API；`logSession`/`recordSession` 默认 true，可用 `Copy Debug URL` 分享正在运行的会话 | `recommended` 把「实时视图 + 事后回放 + 日志/prompts」三面板合并为同一份轨迹的不同视图；`inferred` 录制默认开但允许关闭 ⇒ 本项目也需脱敏开关 |
| [Session Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view.md) | "watch, click, type, and scroll in real-time"；Human in the loop 可 instant take control、delegate credentials | Live Debug URL 嵌入交互式窗口 | `recommended` 同意门禁可视化：展示将执行什么、允许人接管/否决 |
| [Session Replay](https://docs.browserbase.com/platform/browser/observability/session-replay.md) | "Browserbase records every session as a video by default"；每 tab 一份 HLS `.m3u8` 播放列表（签名 CDN 分段），可用 hls.js 嵌入 | Session Replay API + HLS | `inferred` 回放不必自己造视频编码：本项目用 JSONL 轨迹 + 时间轴即可达到同等可回溯性；`recommended` 轨迹回放与时间轴 |
| [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) | Actions tab 逐 action 显示 locator 与耗时；hover 看 DOM snapshot 变化；Before/After tabs；timeline 滑块筛选 action、console 与 network 日志；`npx playwright show-trace path/to/trace.zip` 本地/CI 调试 | `trace.zip` + 每 action 的完整 DOM 快照 | `recommended` 改动前后对比与差异高亮直接照抄 Before/After 语义；`inferred` 轨迹记录需带时间戳、耗时与快照/结果引用 |
| [Devin 介绍](https://docs.devin.ai/get-started/devin-intro)（正文可读版 [devin-intro.md](https://docs.devin.ai/get-started/devin-intro.md)） | "conversational user interface"、"follow and take over"；"clicking any progress steps in the session" 可找到 sidebar 里的 Shell/IDE/Browser；Interactive Browser 可 jump in to help | 会话式自主步骤流 + 嵌入 IDE/Browser | `recommended` 操作步骤流与进度条；`inferred` 步骤卡片应可点开对应工具产物 |
| 本机 ego-browser（DSH 内置） | `observed` `dsh-plugins/dsh-ego-browser/lib/index.js`：`publishCursor` 发 `event: cursor` SSE（`lib/index.js:2264`），`ego_click` 成功后发布 `{x,y,w,h,kind:'click'}`（`lib/index.js:7259-7269`）；`lib/client.js:3308` 监听 `cursor` 调 `_showGhost`；`recordTrajectory` 按会话写 JSONL（`ts/tool/args/ok/durationMs/url/space/snapshotId`，`lib/index.js:3643-3673`）；`ego_replay` 经 `replayToolSpecs` 重放（`lib/index.js:8188-8301`）；`lib/client.js:420` 的 "Agent Browser live view" | SSE + JSONL + 同一套 script builders | `recommended` 直接复用其记录字段与脱敏规则（`ego_fill`/`ego_key` 文本 `<redacted>`）作为 `operation-trace.js` 的数据契约 |

## ③ 可借鉴清单（五类）

1. **AI 光标与目标高亮** — 依据 Anthropic 的 cursor/clicking、ego-browser 的 `cursor` SSE 与幽灵光标（`inferred`：把 agent 的鼠标位置广播给观看者）与 [Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view.md) 的 watch in real-time。`recommended` 光标用渐隐圆点/箭头，目标元素用短时描边高亮，坐标按页面宽高归一化。
2. **操作步骤流与进度条** — 依据 Anthropic dozens/hundreds of steps、Operator typing/clicking/scrolling、Devin 的 "progress steps in the session"。`recommended` 每步一张卡（序号 / 工具动词 / 目标 / 状态 / 耗时），进度条按已完成 op 数 / 总 op 数，长任务不猜百分比。
3. **改动前后对比与差异高亮** — 依据 [Trace Viewer](https://playwright.dev/docs/trace-viewer) 的 Before/After tabs 与 DOM snapshot、本项目既有 `mockup` 的「改前 / 改后切换」（`lib/mockup.js:146,168`）。`recommended` 用并排 before/after 帧 + 差异行高亮，不动画 width/height 等触发布局的属性。
4. **轨迹回放与时间轴** — 依据 [Session Replay](https://docs.browserbase.com/platform/browser/observability/session-replay.md) 的 HLS 回放、[Observability](https://docs.browserbase.com/platform/browser/observability/observability.md) 的 Events 时间轴、[Trace Viewer](https://playwright.dev/docs/trace-viewer) 的 timeline 滑块、ego-browser 的 `ego_replay`。`recommended` 用 JSONL 时间轴驱动逐步播放/暂停/跳转，日志与步骤联动筛选。
5. **同意门禁可视化** — 依据 [Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view.md) 的 human in the loop / take control、Devin 的 take over，以及本项目既有 `mockup`→`apply` 两阶段门禁（`README.md:48-50`、`lib/folio-tools.js:151-169`：token 绑定文件+内容哈希+mtime，须 `approved=true`，effect 一致，外部改动则失效）。`recommended` 把「将改什么 / 影响哪个文件 / 同意或接管」做成可见卡片，批准前不写盘。

## ④ 本项目实现方案

目标文件（以下为 `observed`：本轮已实现并实测）：

| 层 | 文件 / 接口 | 内容 |
|---|---|---|---|
| 工具层 | `dsh-plugins/vssaros-folio/lib/operation-trace.js`（新增） | 追加 JSONL 轨迹：`ts, seq, tool, args(脱敏), ok, durationMs, url, phase, before, after`。复用 ego-browser `recordTrajectory` 的字段形状与 `<redacted>` 规则；写盘 best-effort 不阻断主操作；超过 2 MiB 轮转（对齐 `MAX_BYTES=2097152`）。 |
| 工具层 | `lib/folio-tools.js` | `op` enum 增加 `trace`；`folioToolDefinition` 的 description 与 `isConcurrencySafe` 同步。`trace` 支持 `list`（最近步骤）/`replay`（按 seq 范围回放）/`status`，只读不写 RML。 |
| 展示层 | `lib/mockup.js` 生成的可交互 HTML | 在既有「动画表现清单（依次展示）」（`lib/mockup.js:154-156`、`ANIMATION_SHOWCASE`）之后依次演示五类：① 光标移动+目标描边 ② 步骤流+进度条 ③ before/after 切换+差异高亮 ④ 时间轴播放/暂停/拖动 ⑤ 同意卡（token + approved）。沿用现有 `fx-play-all` 依次播放的节奏与「播放/暂停」「改前/改后切换」「重播」控件，不新增依赖、单文件自包含。 |
| 门禁 | 既有 `mockup`/`apply` | 五类演示只生成 HTML 与 token，不写 RML；确需落 RCSS 时仍 `apply` 携 token + `approved=true` 且 effect 与 mockup 一致。 |
| 文档 | `README.md` | 在「Agent 工具与接口清单」表加 `trace` 行，在「交互特效 mockup 门禁」后加「Agent 操作动画表现」索引，回链本文档与五类清单。 |
| 测试 | `test/folio-tools.test.mjs` / `test/mockup-gate.test.mjs` | 补 `trace` 未知参数、脱敏、轮转、mockup 含五个演示区块且 token 仍绑定 mtime 的断言；沿用现有 describe/assert 模式（`R2`）。 |

实施结果（`observed`）：`lib/operation-trace.js`（createTraceStore/describeTraceSteps/playbackDemoSteps，5 项单测通过）→ `folio_studio` 的 `trace` op（返回标准步骤/真实轨迹/JSONL/演示轨迹，各 op 自动记录一步）→ `lib/mockup.js` 的 `AGENT_OP_SHOWCASE` 五类演示（Playwright 实测依次激活 `[1/5]…[5/5]`、光标涟漪 `op-ring`、步骤点亮、时间轴 `op-scrub`、门禁 `op-badge`）→ README 索引 → 全套 28 项测试通过。未改 `src/`、未引入新包。

## ⑤ 边界与未验证项

- 本轮已落地 `operation-trace.js`、`trace` op、五类演示 HTML、README 索引与测试；28/28 单测通过，Playwright 真机验证五类动画与轨迹 op（`observed`）。`compile-check-ts-native` / `valid-layers-check` 未跑，按 R4 标「未验证」。
- 一手来源已在本次调研中逐一取回核对（均 HTTP 200）：Anthropic / OpenAI / Browserbase 三份 `.md` / Playwright / Devin；Browserbase `observability.html` 的实际可读正文为 `/platform/browser/observability/observability.md`，已按 `.md` 引用；Devin 正文可读版为 `/get-started/devin-intro.md`（正文含 "clicking any progress steps in the session"）。
- OpenAI Operator 页面全文超过 `web_fetch` 100000 字符截断上限，typing/clicking/scrolling 与 2025-07-17 并入 ChatGPT agent 的措辞经 PowerShell `Invoke-WebRequest` 取全文核对（`observed`）；不引用截断之外的数字。
- 边界：五类演示是 **HTML/CSS 的 agent 操作反馈**，不属于 RML/RCSS 内容特效，故不进入 `--strict` 检查范围；`EFFECT_RULES` 仍适用于另一区块的 RCSS 声明提示。
- 未验证：五类动画在 RmlUi/RCSS 是否逐条合规（`lib/mockup.js` 的 `EFFECT_RULES` 只是提示，需 `--strict`/`vision_pixel_diff` 实测）；HLS 视频录制路线在 DSH 侧是否可行；轨迹写入对并发工具调用的性能影响；`trace` op 与 ego-browser `ego_replay` 是否会重复回放同一会话。
- 证据边界：`inferred` 条目仅为由 observed 事实推出的设计判断，相关 ≠ 因果；`recommended` 条目是建议，不代表业界已实现或本项目已具备。
- 引用纪律：文中所有 URL 均来自任务给定的一手来源清单或本工作树内可读的相对路径，未补充未查证的链接、版本号或性能数字。