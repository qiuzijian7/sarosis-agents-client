# vssaros-master

vssaros 项目总管工作台，基于 dsh-master 0.2.4 完整复刻。总管派活、成员汇报、闸门验收、开发记忆、巡检、提醒和任务看板共用本机状态库。

## 开发

Node 22.19+，pnpm 10.28.2。运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm run pack`。安装包在 `dist/`。

## 使用

安装前通过 vssaros 工作台包预检；安装后按回执决定是否需要手动重启 Harness。在工作台启动器选择 vssaros-master，点击“创建项目”选择目录。新会话使用 vssaros-master 总管预设，成员由 master_spawn 创建。

状态目录为 `$DSH_HOME/vssaros-master/`（由 `cordis.patch.yml` 的 `dshHomePath('vssaros-master')` 解析，与 `~/.vssaros` 数据根不是同一个目录），项目文档为 `<项目根>/.vssaros-master/`；默认不创建旧全局总管，总管和成员使用 workspace-write。界面读取真实任务数据，不自动创建演示任务。

## 来源

上游提交、版权与保留文档见 docs/UPSTREAM.md、docs/upstream/、LICENSE。完整 Git 历史保留。工蜂目标仓库为 zijianqiu/vssaros-master。

成员不能直接打断你，需要选择时由总管用 `master_ask_user` 代问。
