# @vssaros/dsh-folio

VsSaros 内置 Folio 右侧栏编辑器：agent 编辑器的 RML 可视化预览工具。右栏只保留一个 canvas 窗口与上方顶栏（最新修改下拉、Edit/Play 模式、开启 Folio Studio 按钮）。

- 不启动 Unreal Editor：复用项目内 Folio Studio 的 `folio_engine.wasm` 同源渲染器。
- 右栏顶栏「最新修改」下拉按磁盘 mtime 倒序列出 `UI/screens/*.rml`，可直接切换不同 RML；Edit/Play 决定 canvas 是选中编辑还是交互预览。
- 「开启 Folio Studio」按钮经 Host 有界路由启动 Folio 项目 `scripts/install_studio.ps1` 安装的 `Folio Studio.exe`；未安装时显示安装提示，不猜路径、不联网下载。
- Host 侧只读取确认项目中的白名单资源；文档写回按 mtime 拒绝覆盖外部改动。
- 首版优先从会话工作区发现 Folio 项目，本机 Dev 验收使用 AIDemo 项目自带引擎。
## Agent 工具与接口清单

### `folio_studio`（DSH Host 工具，agent 可直接调用，无需打开编辑器）

注册方式：`ctx.tools.register(folioToolDefinition(config))`（`lib/index.js` 的 `apply`，`lib/folio-tools.js`）。
参数 schema：`op` 必填，另有 `cwd`/`projectRoot`/`path`/`name`/`text`/`expectedMtimeMs`/`id`/`properties`/`tree`。

| op | 作用 | 证据 |
|---|---|---|
| `list` | 列出 `UI/screens/*.rml` | `folio-tools.js` `listDocuments` |
| `read` | 读 RML 正文、mtime、尺寸 | `folio-tools.js` `readBounded` |
| `write` | 按 `expectedMtimeMs` 原子替换 RML | `lib/index.js` `/api/document` PUT 同一语义 |
| `create` | 新建 RML（`blankDocument`，不覆盖同名） | `folio-files.js` `blankDocument`/`newDocumentPath` |
| `layout` | 按引擎 tree id 精确写回 left/top/width/height | `rml-layout.js` `layoutEdit` |
| `verify` | 无头渲染并返回 tree/diagnostics/checks/hitTest/PNG 截图 base64 | `lib/folio-tools.js` `headlessRender` |
| `trace` | 返回 5 个标准步骤、真实操作轨迹、JSONL 与演示轨迹（各 op 自动记录） | `lib/operation-trace.js` |
| `mockup` | 交互特效：生成可交互 HTML 效果页 + token，**不写 RML** | `lib/mockup.js` `writeMockup` |
| `apply` | 同意后携 token + `approved=true` 才写回特效 RCSS | `lib/folio-tools.js` 两阶段门禁 |

`verify` 通过 CDP 在 Dev 页面挂隐藏 iframe，用项目自带 `folio_engine.wasm` 渲染，不打开编辑器、不启动 UnrealEditor。
样式像素验收由 `dsh-vision-router` 的 `vision_activate` → `vision_pixel_diff` 完成；功能验收看 `diagnostics`（I-DATA-*）、`checks`（W-A11Y-*）、`hit`（命中链）。

### 既有 Host 路由 `/x/folio/api/*`（`lib/index.js`）

| 路由 | 方法 | 作用 |
|---|---|---|
| `/api/project` | GET | 项目根、文档清单、引擎路径 |
| `/api/recent` | GET | 按 mtime 倒序的 RML 清单（最新修改下拉） |
| `/api/launch-studio` | POST | 启动默认安装路径下的 `Folio Studio.exe` |
| `/api/engine` | GET | 引擎 JS 与 WASM(base64) |
| `/api/assets` | GET | 白名单资源镜像到 Emscripten FS |
| `/api/document` | GET | 读 RML（含 mtime/size） |
| `/api/document` | POST | 新建 RML |
| `/api/document` | PUT | 按 mtime 保存 RML |

### 真源参照（A9 查证）

- `F:/AIDemo_qiuzijian/AIDemo/Plugins/Folio/Tools/studio/app/src/commands.ts`：`runCommand` 49 个命令命中（mode-edit/mode-play、zoom-*、duplicate、delete、select-parent 等）。
- `shell/main.ts`：32 个 `ipcMain.handle`（read-file/write-file/list-tree/watch/reveal 等）。
- `app/src/panels/Canvas.tsx`：`sizeAxis`/`shift` 与拖拽写回；`app/src/edit/commands.ts`：`shiftLength`/`dpRatio`。
- `dream-mcp` 当前项目 AIDemo 无 `DreamMCP.json` 清单 ⇒ 无 Folio 插件工具；`unreal-official-mcp` 提供 100+ toolset（UMG/Slate/FileSystem/SceneCapture 等），与右栏编辑器无关。

## 交互特效 mockup 门禁

设计交互特效时必须两阶段：`mockup`（生成自包含 HTML：结构还原 + CSS 近似演示 transition/animation、播放/暂停/改前改后切换、RCSS 声明、folio-ui 合规提示、确认凭证）→ 向用户展示 → 用户同意后 `apply`（`token` 绑定目标文件+内容哈希+mtime，须 `approved=true` 且 effect 与 mockup 一致，文件被外部改动则失效）。`write`/`layout` 等普通编辑不经门禁。
## Agent 操作动画表现

调研文档见 `AGENT-OP-ANIMATION-RESEARCH.md`（业界一手来源 + 证据等级 + 实现方案）。mockup HTML 依次演示五类：AI 光标与目标高亮、操作步骤流/进度条、改动前后对比/差异高亮、轨迹回放/时间轴、同意门禁可视化；`AGENT_OP_SHOWCASE` 与 `playbackDemoSteps()` 分别提供清单与时间轴数据。
