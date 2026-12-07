# Chat-surface 随包产物与升级迁移

- 基线：隔离 worktree 中的 DSH 0.2.3-alpha.4；不部署或重启活动 IDE/Host。
- 仅迁移产品随包的 @vssaros/dsh-chat-surface。其他插件、会话置顶和工作区数据沿用既有逻辑。
- 种子构建把 chat-surface 归档保存为带版本及 SHA-256 的相对路径；首次安装和同 runtime 的旧 profile 修复都使用这份归档。增量构建不得把同版本旧内容或老命名判成已就绪。
- 启动对比随包归档、根依赖声明、pnpm 锁记录和已装内容。旧副本同版也须对账，只在需要时持有 profile 写租约、物化共享 profile；原子落位单包并事务化更新其元数据，失败时恢复。
- 实施修订：真实 pnpm 11 全量安装会在跨盘 profile 请求清整树，lockfile-only 在冷缓存仍会检查其他包的 registry 元数据。构建期仍用固定 pnpm 产生真实锁和实装副本；运行期只移植随包锁中这一个自包含归档的三条记录，不重新解析其他依赖。
- 受管包不得再走仅复制或覆盖依赖声明的旧路径；正常安装其他包后保留同一依赖解析。开发环境没有同版本种子时保留既有源目录逻辑。
- 回归：持旧 profile 的同 runtime 升级、后续安装无关插件、重启后保留同一条置顶会话且不重复，同时对比 manifest、lock 和文件。测试须区别真实整包、隔离 Host 和组件断言。

## Windows 隔离验收

使用仓库的 opt-in Host 夹具。不运行 Inno，不使用活动 profile。旧种子、新种子、runtime 和 pnpm 缓存只作为输入，夹具将需要写入的内容放到自己的临时 profile。需要核对真实侧栏时，使用已安装的 Chrome/Chromium 和独立浏览器上下文。

```powershell
$env:DSH_CHAT_UPGRADE_RUN = '1'
$env:DSH_CHAT_UPGRADE_RUNTIME = '<旧 alpha.4 runtime 版本目录>'
$env:DSH_CHAT_UPGRADE_NODE = '<与 alpha.4 兼容的 node.exe>'
$env:DSH_CHAT_UPGRADE_NEW_SEED = '<新种子的 profiles/vssaros 目录>'
$env:DSH_CHAT_UPGRADE_STORE = '<与种子兼容的 pnpm v11 store 目录>'
$env:DSH_CHAT_UPGRADE_BROWSER = '<chrome.exe 绝对路径>'
$env:DSH_CHAT_UPGRADE_ONLINE = '1' # 仅临时 profile 的 pnpm 安装访问官方 registry
Remove-Item Env:DSH_CHAT_UPGRADE_MIGRATION_ONLY -ErrorAction SilentlyContinue
node src/vs/sessions/contrib/dshHarness/test/run-dshharness-tests.mjs --only dshChatSurfaceUpgrade.integration
```

默认离线；此时可通过 `DSH_CHAT_UPGRADE_METADATA` 提供同一官方 registry 的真实 pnpm 元数据缓存。若 pnpm 因 `minimumReleaseAge` 拒绝 alpha 依赖，应等锁里的依赖满足既有门槛后再跑，不放宽策略。安装被拒时，夹具仍检查冷重启后的数据和可选的 Chrome 置顶表现，但最后必须报失败，不能记为「成功安装后不回退」。`DSH_CHAT_UPGRADE_MIGRATION_ONLY=1` 只用于诊断迁移，不能作为整条链路的验收。

当前旧种子的根锁中，已核对 203 个 `0.2.3-alpha.4` registry 包。官方 npm 的最晚发布时间来自 `@deepseek-ai/dsh-tool-session-control`，为 `2026-12-05T14:21:50.591Z`。按固定 pnpm 的 24 小时门槛，已知最早复跑下限是 `2026-12-06T14:21:50.591Z`（UTC+8 为 22:21:50.591）。这不是整个依赖树一定可安装的保证；其它版本与其余供应链检查仍以完整测试退出码为准。
