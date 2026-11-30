# PR 合并后复核

2026-11-30，将 GitHub `main` 的 `0349af6da32607fda13bbf53aa570c464634cdc6` 合入 `codex/memory-marketplace-fixes`。唯一文本冲突为聊天入口 `CLIENT_BUILD_STAMP`，保留两侧功能记录并更新入口指纹。商城两个旧测试断言对齐可选 agents 服务变量与显式 `checkUpdates` 参数；共享 profile 测试先摘除临时 junction，再删除测试目录，解决 Windows 清理失败。

| 检查 | 结果 |
|---|---|
| 主工程 `npm.cmd run compile-check-ts-native` | 通过，exit 0 |
| 记忆客户端 strict/noEmit 检查 | 46 文件、27 TSX、0 错误；保留 skipLibCheck |
| 相关记忆回归 | 767/767，0 失败、0 跳过 |
| 商城 run-*-check、Bot 插件安装及目标 runtime resolver | 81/81，0 失败、0 跳过 |
| Host 端口管理 | 7 通过 |
| 共享 profile | 10 通过 |
| 插件入口指纹 | 19 通过 |
| 更新准备 | 15 通过 |
| 聊天 chunk 守卫 | 装载、接线、注册、行为及官方会话行产物均通过 |
| 相对 main 的 Git diff 空白检查 | 通过 |

记忆回归沿用 `../memory-production-ui/validation-result.json` 的 includedFiles，使用 `node --test --test-concurrency=2`。首次默认并发运行的跨进程写入测试曾失败；该文件独立重跑 13/13，最终完整集合在两个并行测试文件下全部通过。没有因此改写记忆产品代码。

聊天守卫使用指向已安装 DSH 0.2.2-rc.5 的临时只读运行时联接和本地 npm 缓存中的 clsx；检查后移除这些临时路径。运行时及用户安装目录没有改写。

本次为合并后的类型与回归复核，没有重新执行此前的完整生产 UI 验收。生产 UI 的范围与限制仍以 REPORT.md 及记忆验收报告为准。最终商城 tgz 和截图对应原功能提交 `31f4b5a0d61`；合入 main 后的交付应按当前分支重新打包。
