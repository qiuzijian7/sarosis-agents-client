# vssaros-master

vssaros 项目总管工作台，基于 dsh-master 0.2.4 完整复刻。总管派活、成员汇报、闸门验收、开发记忆、巡检、提醒和任务看板共用本机状态库。

## 开发

Node 22.19+，pnpm 10.28.2。运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm run pack`。安装包在 `dist/`。

## 使用

安装前通过 vssaros 工作台包预检；安装后按回执决定是否需要手动重启 Harness。在工作台启动器选择 vssaros-master，点击“创建项目”选择目录。新会话使用 vssaros-master 总管预设，成员由 master_spawn 创建。

项目首次开张成功后，总管会收到开张通知并自动开始首轮对话，无需先发送消息。已有总管或目录被其他实例占用时不会自动开聊。

状态目录为 `$DSH_HOME/vssaros-master/`（由 `cordis.patch.yml` 的 `dshHomePath('vssaros-master')` 解析，与 `~/.vssaros` 数据根不是同一个目录），项目文档为 `<项目根>/.vssaros-master/`；默认不创建旧全局总管。界面读取真实任务数据，不自动创建演示任务。

沙箱权限：项目总管默认 `workspace-write`，项目执行会话默认 `danger-full-access`（要完整权限才能编译与跑测试）；可用 `projectMasterPreset` / `projectMemberPreset` 调整，受管 Bot 始终强制 `workspace-write`。

## 使用项目已授权的 Bot

在项目总管中点名已配置 Bot。总管通过 `master_bots` 找到 ID，给 `master_dispatch` 传 `botId` 并省略 `to`。已有同 Bot 的空闲受管会话才会复用，忙碌则新建；用户已有的 Bot 聊天不入编。同一任务续派仍由原会话完成。

让总管自动选人时，新任务传 `botRequirements`，不传 `botId` 或 `to`。例如 `{"skills":["folio-ui"],"tools":["read"]}`；也可填 `capabilities`，所有声明 ID 都须精确匹配。工具会筛项目授权、所需工具和写入认领，优先复用空闲会话，其次选忙碌会话数较少的 Bot，再按稳定 ID 排序。回执有 `botId`、`to` 和 `botSelection`。没有匹配或无法通过复查时不静默改派。

同一项目根下再建总管预设会话会被记为「第二总管」并拒绝接管。若旧总管已归档，由当前总管调用 `master_handover`（to=新会话 ID，reason 可选）显式交接；工具会更新项目注册表与花名册、重挂总管工具，任务、认领、闸门和回报归属保持不变。

受管 Bot 默认在 `workspace-write` 档，可读取并在项目根、当前任务认领范围内增删改文件（含 `apply_patch`），使用 `master_report` 回报；不运行 Shell、不访问外部工具、不扩展多根写权限，也不绕过保护目录。需要上述工具或下述附件交付功能时仍使用普通成员。授权或身份验证失败时不会静默切换成员。

## 执行会话按需交付结论

用户或总管明确要求时，登记成员在执行任务收尾生成 HTML：背景、解决方案、离线 Mermaid 流程图和参考文献。附件和缩略卡片只在执行会话展示；总管仍通过原有回报接收产物路径和验证结果。普通回合和中间闸门不生成。

有可靠地址的引用可点击；缩略卡片中的「打开结论文档」打开本执行会话发布的同一份 HTML。

## 只读程序试点（默认关闭）

仅在独立测试配置中把 `vssaros-master` 插件的 `readonlyCode` 设为 `true`，已登记的项目执行成员才会看到 `master_readonly_run_code`。DSH 将 `run_code` 保留给注册表执行入口；这里使用独立工具名，不替换成员的原有工具注册表。

程序在独立 QuickJS/WASM 实例中执行，只有 `tools.read(相对文件路径)` 和 `tools.grep(相对文件路径, 搜索模式)` 两个宿主接口。两者返回文本；以字符串表达式作为最后一行。每次运行最多 5 秒、8 次宿主调用、8 KiB 输出。不能在程序内运行 Shell、写文件、操作后台作业或回报；仍在程序外调用 `master_report`。

## 来源

上游提交、版权与保留文档见 docs/UPSTREAM.md、docs/upstream/、LICENSE。完整 Git 历史保留。工蜂目标仓库为 zijianqiu/vssaros-master。

成员不能直接打断你，需要选择时由总管用 `master_ask_user` 代问。
