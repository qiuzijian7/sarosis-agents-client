# 生产 UI 验证与完整插件 TSX 类型检查

记忆插件完整客户端类型检查、生产运行时 UI 交互与相关回归均通过。本轮修复已经保存在当前隔离工作树，客户端产物已重建。

## 验证范围

- 使用已安装的 DSH **0.2.2-rc.5** 正式运行时启动 web Host，加载工作树中的 `@vssaros/dsh-memory` 与产品 `@vssaros/dsh-chat-surface` 插件。
- 使用隔离 profile 和合成 Session Controller 回合；全部记忆内容带 `QA_` 标记，不调用模型。
- 产品设置页验证使用最小页面桥 `surface=chat, chatOnly=false, sessionId=<合成会话>`。真实生产模块、槽系统、React 组件和后端 API 均参与运行；没有使用 React 替身。
- 本轮验证覆盖生产运行时的 web UI；**没有验证已安装 Electron 窗口、preload、IDE 通信、系统文件打开或模型端到端执行**。代码未部署到已安装应用。
- 检查对象是记忆插件全部 `src/client/**/*.ts` / `*.tsx`，包括当前关闭模块的客户端代码。chat-surface 是 JavaScript 插件，另用 chunk 检查及实际加载验证。

## 最终结果

| 检查 | 结果 | 证据 |
|---|---|---|
| 记忆插件严格类型检查 | 46 个 TS/TSX 文件，27 个 TSX，0 错误 | `typecheck-result.json`, `typecheck.log` |
| 主项目 `compile-check-ts-native` | exit 0 | `root-typecheck.log` |
| 记忆客户端构建 | `lib/client.js` 重建成功 | 提交前工作树产物 |
| 相关记忆回归 | 767/767 通过，0 跳过 | `regression.log` |
| 生产工具 schema 验证 | 使用正式运行时校验器，参数及输出全部通过 | 回归中的 `production runtime accepts every registered memory tool schema` |
| 产品 chunk 检查 | 通过：加载、接线、注册、语法、包清单及行为 | `chat-surface-guards.log` |
| 记忆 IO、Dreaming、agents-memory、IDE memory retirement、bot identity | 5 项检查全部 exit 0 | 对应 `*-guards.log` |
| Git diff 空白检查 | exit 0 | 工作树检查 |

TypeScript 为 **6.0.3**，`strict=true`、`noEmit=true`。保留 `skipLibCheck`，因此“0 错误”指本插件完整客户端源代码，不代表第三方声明文件内部无错误。具体文件清单在 `typecheck-result.json`。

回归沿用此前已经验证的 73 个相关测试文件，并增加产品预算分组契约与正式工具 schema 测试。完整文件名单及此前排除的 Windows 问题模块见 `validation-result.json`。**没有宣称整个插件所有后端测试均通过**；Canvas、COI、同步等既存问题模块不属于这次运行的回归集合。

## 实际 UI 操作

| 操作 | 观察结果 | 证据 |
|---|---|---|
| 全局记忆手动新增、人工固定、编辑、取消固定 | 日期和内容正确，编辑保留固定状态 | `global-edited.png`, `files-before-edit.json` |
| 编辑后的旧 revision 写入 | HTTP 400，要求刷新，拒绝旧版本覆盖 | `stale-revision.json` |
| 归档、移回主记忆 | 主轨/归档计数正确，条目移回 | `final-memory-tab.json` 及合成存储证据 |
| 项目 KEY 手动新增并指定 main 分支 | 保存 `[branch:main]`，纯文本与漂亮视图一致 | `project-key.png`, `evidence-memory/projects/` |
| 搜索不存在内容 | 显示无匹配，清除搜索后恢复列表 | 交互已执行 |
| 新增建议采纳 | 从队列移除，写入长期记忆 | `queue-result.json` |
| 无 match 的替换建议采纳 | 显示错误，建议留在队列，原条目保留 | `queue-result.json` |
| 有效替换建议人工采纳 | 人工确认后替换成功，保留原条目 ID 和递增 revision | `evidence-memory/MEMORY.md.meta.json` |
| 非新增建议改分类 | 目标选择仅含原轨，无法改投其它轨 | `queue-result.json` |
| 主轨删除 | 确认后只删除选中 QA 条目 | `delete-result.json`, `global-final.png` |
| 产品设置页预算保存 | 8192 → 4096 → 8192；负数报错且后端保持 4096 | `settings-save.json` |
| 设置页刷新 | 注入方式 auto，预算 8192，partErrors 为空 | `settings-reload.json`, `settings-budget.png` |
| 390×844 窄屏 | document 宽度 390，条目操作组右缘最大约 350.4，无右侧裁切 | `mobile-layout-after.json`, `mobile-after.png` |

建议审批是明确的人工写入入口，所以有效 replace 在用户点击采纳后允许执行；不能把“自动整理不得替换人工记忆”错误理解为“人工审批也禁止替换”。

## 本轮修复

1. **生产注册兼容性**：工具参数中的 `anyOf` 改为正式运行时支持的 `oneOf`；移除运行时拒绝的 `minimum` schema 关键字，保留业务 revision 校验。此前这类 schema 会使整个记忆插件注册失败。
2. **完整 TSX 检查**：新增 `scripts/typecheck.mjs` 和 npm `typecheck` 命令，按目标运行时官方 package exports 解析真实类型，去掉某开发者 macOS 绝对路径。修正 Context 服务声明、可空选中项、枚举值、审查中状态类型与现有 JS 生命周期声明等错误；没有用全局 any 声明掩盖错误。
3. **客户端释放**：删除未定义的 `disposeSettingsTab` 调用，避免卸载时异常。
4. **窄屏操作组**：条目头部和操作组允许换行，并限制最大宽度，修复删除按钮超出 390px 视口的问题。
5. **产品设置页**：总预算加入“记忆注入”分组，明确 0 表示不注入；沿用真实 API 的逐项保存链路。
6. **产品导航加载**：缺少可注入 config 服务时，安全回退到 entry options / 默认值，避免导航 chunk 安装中断。
7. **Windows 检查稳定性**：会话行产物检查将 CRLF 归一为 LF 后比较；逐字内容完全相同，仍能发现真实产物过期。日志 i18n 测试使用与产品相同的本地日期，避免跨午夜错误读取 UTC 日期文件。

## 复核与环境清理

重复类型检查按插件 `docs/TYPECHECK.md` 操作；本地隔离类型依赖保留在被忽略的 `typecheck/`，可立即重跑。回归命令设置 `DSH_NODE_MODULES`，并使用 `validation-result.json` 中的 `includedFiles`。

产品 chunk 检查需要目标运行时源文件和官方会话行构建所需的 clsx。本次使用已安装的正式运行时，通过临时目录链接提供路径，并从 npm 本地缓存获取 clsx 2.1.1。运行时目录没有安装或改写依赖。

验证 Host 和浏览器空间已经关闭。临时回合脚本、夹具 profile、凭据、Host 日志和运行时链接已清理；仅保留合成记忆、截图、检查日志与结果。合成存储仅用于复核，不要导入真实用户记忆。
