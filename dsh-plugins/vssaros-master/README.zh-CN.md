# vssaros-master

vssaros 项目总管工作台，基于 dsh-master 0.2.4 完整复刻。总管派活、成员汇报、闸门验收、开发记忆、巡检、提醒和任务看板共用本机状态库。

## 开发

Node 22.19+，pnpm 10.28.2。运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm run pack`。安装包在 `dist/`。

## 使用

安装前通过 vssaros 工作台包预检；安装后按回执决定是否需要手动重启 Harness。在工作台启动器选择 vssaros-master，点击“创建项目”选择目录。新会话使用 vssaros-master 总管预设，成员由 master_spawn 创建。

项目首次开张成功后，总管会收到开张通知并自动开始首轮对话，无需先发送消息。已有总管或目录被其他实例占用时不会自动开聊。

状态目录为 `$DSH_HOME/vssaros-master/`（由 `cordis.patch.yml` 的 `dshHomePath('vssaros-master')` 解析，与 `~/.vssaros` 数据根不是同一个目录），项目文档为 `<项目根>/.vssaros-master/`；默认不创建旧全局总管，总管和成员使用 workspace-write。界面读取真实任务数据，不自动创建演示任务。

## 执行会话按需交付结论

用户或总管明确要求时，登记成员在执行任务收尾生成 HTML：背景、解决方案、离线 Mermaid 流程图和参考文献。附件和缩略卡片只在执行会话展示；总管仍通过原有回报接收产物路径和验证结果。普通回合和中间闸门不生成。

## 只读程序试点（默认关闭）

仅在独立测试配置中把 `vssaros-master` 插件的 `readonlyCode` 设为 `true`，已登记的项目执行成员才会看到 `master_readonly_run_code`。DSH 将 `run_code` 保留给注册表执行入口；这里使用独立工具名，不替换成员的原有工具注册表。

程序在独立 QuickJS/WASM 实例中执行，只有 `tools.read(相对文件路径)` 和 `tools.grep(相对文件路径, 搜索模式)` 两个宿主接口。两者返回文本；以字符串表达式作为最后一行。每次运行最多 5 秒、8 次宿主调用、8 KiB 输出。不能在程序内运行 Shell、写文件、操作后台作业或回报；仍在程序外调用 `master_report`。

## 来源

上游提交、版权与保留文档见 docs/UPSTREAM.md、docs/upstream/、LICENSE。完整 Git 历史保留。工蜂目标仓库为 zijianqiu/vssaros-master。

成员不能直接打断你，需要选择时由总管用 `master_ask_user` 代问。
