# 商城生产 UI 验证及插件类型检查

日期：2026-11-30。商城“已安装”读取链路和完整详情展示已修复。正式 DSH Host 上的安装、列表、资源升级、卸载与回滚已实际验证；运行时 HMR 修补后的热升级及激活失败恢复通过。完整记忆插件客户端类型检查和主工程类型检查通过。真实参考商城服务的发布、所有权、管理员审批和下架也已补测。改动保存在工作树，商城插件版本为 0.3.37，未替换用户安装目录。

## 修复内容

1. 本机清单默认只读本机台账与落地物，远端检查改为显式“检查更新”；升级请求有 8 秒截止时间，覆盖凭据和网络挂起。
2. 前端先提交已安装列表，再等 MCP 配置；MCP 延迟不再阻塞列表显示。读取失败保留上一次清单。
3. 插件显示实际 npm 包名，同时保留商城 slug；例如 `billion-context` 不再只显示不透明标识。
4. 升级预览优先使用明确的最新版本；指定版本不存在时不会悄悄回退。升级调用官方 `updateBundle`，成功后才记新台账，并检查商品包名归属。
5. 错误显示官方 diagnostic；运行中且无 HMR 的卸载拒绝给出操作说明。升级及恢复双重失败分别提示，避免谎报原版本已经恢复。
6. 生产验证发现回滚目录错误：安装器备份在 `<资源根>/.upgrade-backup`，旧回滚页只扫 `<数据根>/.upgrade-backup`。现按资源类型扫描，保留旧根兼容；恢复后同步版本台账并刷新页面。
7. 更新旧页面守卫：检查本机清单先显示和 MCP 后同步；知识库守卫用行为结果验证名称优先级。缺失的可选原型文件不会使生产校验假失败。
8. 对齐 `G:/SarosWorkspace/saros-marketplace/web/src/pages/PackageDetail.tsx` 及真实 API：保留 `detail_md`、来源和抓取时间；抽屉与已安装概要共用正文、元数据和包文件预览。显示标题、列表、代码、表格、图片、来源链接；技能/知识库按需读取包内文件，默认 SKILL.md，然后 README，再其他 Markdown。显示各版本说明、时间、发布源、大小及 SHA-256。包级有效 distribution 和版本 manifest 的优先级与参考项目一致。
9. 新增受版本及源码保护的构建期 `dsh-app-boot@0.2.2-rc.5` 修补，将 npm profile 包的目录变化纳入官方 resolver。新安装与同版本复用均接入。UI 验证通过临时 Node 26 preload 应用相同转换，没有改写用户运行时。

10. 旧商城审核队列缺少权限字段时，分批读取详情中的服务端裁决，恢复审批按钮，保留外部商品只读限制。
11. 插件写操作前后清空本机清单缓存；资源安装优先明确的最新版本；元数据更新补齐 cover 透传。
12. 删除版本成功后重新读取详情；已下架商品显示中文状态并关闭无效的详情和安装入口。
13. 真实随包种子物化遇到 Windows EPERM 后，对目录就位添加有限重试；失败仍保留恢复原联接的处理。

## 环境与边界

- 正式运行时：已安装 VsSaros 内的 DSH `0.2.2-rc.5`；真实 Cordis Host、官方 pluginManager 与 pnpm，加载工作树的生产 Marketplace/Foundation 文件。
- 使用隔离 profile、数据根、本地 catalog 和 registry；测试资源统一带 `QA` / `qa-`。正式用户数据和安装目录未改写。
- 用户正在使用的 Host 仅只读检查。当前实际台账已有 `billion-context@0.1.217`，实际 Host 能列出 40 个资源，含 2 个插件。因此本次没有把“未写台账”当作已证明的唯一根因。
- 正式运行时 Node 为产品随包的 26.13.1。桌面验证使用已安装 Electron 39.8.8 的隔离窗口，并通过仅作用于 QA 页面请求的路由转发显示工作树的正式商城页面；验证了正文、详情交互与布局。**早期只验证组件；最终已补测完整应用副本的首次 seed、preload、IPC 和 Host 生命周期，仍未重建安装程序**，也没有把原安装包的旧插件冒充为新版通过。
- 本地 catalog 的夹具验收已补充真实参考服务：实际 src 的 Express 路由和 SQLite 数据库，隔离作者/消费者/管理员身份；编译服务时只关闭 db.ts 的独立 CLI 初始化入口，路由逻辑保持原样。真实企业 TOF 和远端正式商城未连接。工作台夹具为最小 DSH bundle，未验证完整工作台业务页面。MCP 验证配置、开关、待批准状态，未验证真实 MCP 服务连接。

## 检查结果

| 检查 | 结果 | 证据 |
|---|---|---|
| 记忆插件完整客户端 TS/TSX | 46 文件、27 TSX、0 错误 | `../memory-production-ui/typecheck-result.json` |
| TypeScript 设置 | 6.0.3、strict、noEmit；官方目标运行时声明 | `../memory-production-ui/typecheck.log` |
| 商城回归 | 64 个测试条目通过，0 失败 | `regression-current.log` |
| 运行时修补回归 | 8 通过、0 失败、1 跳过；目标真实 resolver 测试通过 | `runtime-patch-tests.log` |
| 主工程 TypeScript | 通过 | `installer-typecheck.log` |
| 随包插件层同步 / 启动覆盖 | 23 + 3 通过 | `profile-sync-tests.log`、`seed-coverage-tests.log` |
| 实际随包共享 profile | 10 通过；创建 57ms、物化 11909ms | `shared-profile-workspace-tests.log` |
| 实际目标 runtime resolver | 3 通过、0 跳过 | `profile-moves-current.log` |
| 插件种子打包 / 首次复制 / 旧层更新 | 完整商城 payload 字节一致；保留用户文件 | `seed-payload-result.json` |
| 真实商城服务闭环 | 8 组通过；补充 UI 编辑/发布/审核/下架 | `live-service-result.json` |
| 页面脚本守卫 | 通过 | `client-guard.log` |
| 知识库跨插件守卫 | 16 项通过 | `knowledge-guard.log` |
| 修改的 JS/MJS 语法与 diff 空白 | 通过 | 最终执行记录 |

商城使用 JavaScript，无 TSX。TSX 完整检查针对此前修改的 `vssaros-memory/src/client`，覆盖文件清单见 JSON。启用了 `skipLibCheck`；0 错误指本插件源代码，不代表第三方声明内部全部无错误。64 为 Node 测试条目数，部分条目包含独立脚本内部断言。运行时回归跳过项为无工作树随包运行时的既有 pi-ai parser 测试，不涉及本次真实 resolver 验证。

## 实际 UI 与功能验证

| 功能 | 观察结果 | 证据 |
|---|---|---|
| 插件安装、刷新、重载、按包名搜索 | 1.0.0 安装后列表出现并保留 | `plugin-installed.png`、最终清单 |
| 慢网本机刷新 | 约 1012ms 显示本机列表 | `slow-network-result.json` |
| 升级接口挂起 | 8 秒超时提示，列表仍可见 | `slow-network-installed.png` |
| 无 HMR 插件升级 | 官方 API 成功，profile/台账 1.1.0，提示待重启 | `upgrade-result.json`、`plugin-upgraded.png` |
| 运行插件无 HMR 卸载 | 被 stop-profile 拒绝，台账保留 | 实测记录及错误文案回归 |
| 有 HMR 插件卸载 | 删除成功，插件列表 0 | `uninstall-result.json` |
| 六类安装 | plugin/skill/agent/mcp/knowledge/workbench 均安装并有列表记录 | `all-kinds-result.json`、安装截图 |
| 已安装分类、选择、状态筛选、排序 | 能筛选并显示对应详情 | `installed-final.png`、`installed-native.png` |
| 搜索无匹配及清空 | 无匹配提示，清空恢复 | `search-sort-result.json` |
| MCP 配置 | 开关关闭/恢复持久化；坏 JSON 拒绝；有效 JSON 保存并备份 | 合成 `evidence/mcp.json` 及 UI 实测记录 |
| 收藏 | 添加、创建/更名分组、清单复制导出/粘贴导入；坏 JSON 拒绝；刷新后保留 | `favorites-result.json`、`favorites.png` |
| 皮肤 | 原生/装饰切换和刷新持久化 | `favorites-result.json`、`installed-native.png` |
| 发布 | 实际服务 raw tar.gz 发布通过；UI 发布 1.2.0 成功 | `live-service-ui-publish.png` |
| 我的发布 | 实际作者/消费者过滤通过；作者 UI 修改持久化 | `live-service-author-edit.png` |
| 管理 | 非管理员拒绝；管理员 UI 审批、拒绝、推荐切换成功 | `live-service-admin-feature.png`、`live-service-admin-reviewed.png` |
| 商品与版本下架 | UI 删除版本、删除包成功；删除版本后详情更新；已下架按钮禁用 | `live-service-version-refresh.json`、`live-service-removed-ui.json` |
| 安全模式 | 实际批量停用 qa-support、qa-market-plugin 并恢复 2 个插件 | `node26-safe-mode-result.json`、`node26-safe-mode-restored.png` |
| 便携包 | 实际导出 Skill 并读回；同名冲突要求新 id；改名导入成功 | `qa-skill-portable.tgz`、`portable-result.json` |
| 资源升级/回滚 | Skill 1.0.0→1.1.0→1.0.0；文件、台账、列表一致 | `rollback-preview.json`、`rollback-result.json`、`rollback-restored.png` |
| 390px 窄屏 | 无横向溢出，详情返回资源列表成功 | `mobile-layout.json`、`mobile-installed.png`、`mobile-detail.png` |
| 详情正文与元数据 | 已安装侧栏和商品抽屉显示完整内容、来源、日期、发布源、版本 | `detail-result.json`、`detail-plugin-drawer.png` |
| 包文件预览 | 默认 SKILL.md；切换 README；失败提示及重新选择恢复 | `detail-files-result.json`、`detail-skill-files.png` |
| 新详情窄屏 | 390px 正文、代码、文件选择无页面横向溢出 | `detail-mobile-result.json`、`detail-mobile-body.png` |
| 桌面新版页面 | Electron 中完整详情显示，脚本未执行，无横向溢出 | `native-electron-result.json`、`native-electron-detail-drawer.png` |

## HMR 修补与验收边界

修补前在产品 Node 26 上仍复现 npm 插件 1.0.0→1.1.0 的旧路径 ENOENT，确认并非 PATH Node 22 的单独问题。修补后正式 `updateBundle` 成功：台账/profile 为 1.1.0，运行日志先 dispose 1.0.0、后 load 1.1.0。随后故意安装激活失败的 1.2.0，返回明确失败诊断，原 1.1.0 重新加载且台账仍为 1.1.0。同版本与降级 update 请求按官方规则拒绝；重复目录移动由真实上游 resolver 回归验证。

证据：`node26-hmr-before-result.json`、`node26-hmr-after-result.json`、`node26-hmr-sequence-result.json`。早期 `hmr-final-result.json` 和失败截图保留为修补前证据，已被本轮结果更新。

真实参考服务的发布/下架、所有权和管理员成功审批已通过。外部 GitHub 源在线升级、真实企业 TOF、真实 MCP 连接和完整工作台业务页面仍不属于本次 UI 通过项。相关模块既有本地回归不能替代这些生产验收。

## 重跑与交付

```powershell
$checks = Get-ChildItem dsh-plugins/vssaros-marketplace/test/run-*-check.mjs | Select-Object -ExpandProperty FullName
node --test @checks
node dsh-plugins/check-marketplace-client.mjs
node dsh-plugins/check-marketplace-knowledge.mjs
```

完整 TSX 检查按 `dsh-plugins/vssaros-memory/docs/TYPECHECK.md` 执行。新增离线清单、升级回执及真实备份闭环测试均可本地重跑，无网络依赖。

商城源代码补丁为 `marketplace-fix.patch`，包括 Host 端口、运行时构建修补和完整详情。最终插件包为 `vssaros-dsh-marketplace-0.3.37.tgz`：272283 bytes、45 个文件，SHA-256 `597cd8eb16017d53d22ec712e0e8b8edcb213234231f43067df5b207ca1e9bad`，全部文件逐字节与工作树核对通过。插件包不能单独提供 Host 端口及运行时修补，发布安装包时需包含应用侧改动。

完整客户端 TSX 检查与主工程检查通过；本轮新增 Host 端口 I/O 测试 7 项通过、商城回归 64 项通过。

## 最终完整应用原生验收（2026-11-30）

在隔离目录完整复制已安装应用（135808 文件、约 2.445 GB，复制 0 失败），放入最终生产商城文件、完整 profile seed、resolver 修补和从 TS 源码生成的端口分配函数。通过真实 Electron 启动、preload、IPC 和 DSH Host 打开商城 iframe，没有请求转发或网络拦截。它是完整安装产物副本加修复文件，尚未从整个源码重建，也未生成 Inno 安装程序。

本轮补充发现并修复两层根因：首次 Host 使用 --port 0 时，安装的 WebServer 热重载把 origin 改掉；即使固定端口，当前安装 HTTP 连接也会被热重载中断。因此首次启动先分配并释放一个明确回环端口；变更请求先返回任务编号，客户端查询真实完成回执。相同请求编号只执行一次，短暂断线不重复安装，失败保持真实诊断。任务在同一 Host 进程中保留 15 分钟；Host 整体重启会丢失任务回执，此时提示刷新清单核验。

原生第一次启动 bridge connected，安装 1.0.0 成功，已安装清单显示；应用重启后清单仍在并复用端口 6630。随后实际 updateBundle 升至 1.1.0，日志记录旧版 dispose 与新版 load；UI、台账、包版本一致。确认卸载后 UI 显示已卸载、清单 0，台账 []，包已移除。详见 staged-first-start-host.log、staged-final-host.log、staged-upgraded-ledger.json、staged-uninstalled-ledger.json。

详情显示作者、分类、下载量、包名、发布源、创建/更新时间、正文、来源、编号步骤、表格及两个版本的变更记录。低高度底部面板之前会把操作区压缩到不可点击，已改为可滚动的最小内容高度；真实面板的预检、确认、卸载均实际点击通过。截图见 staged-installed-final.png、staged-detail-final.png、staged-upgraded-final.png、staged-uninstalled-final.png。

测试服务曾因旧 tar 时间戳、多版本 registry 元数据和 QA 凭据重写导致失败，均已修正测试环境后重跑；未关闭产品供应链策略或鉴权。完整应用的原生安装/列表/重启/升级/卸载/详情已通过，其余功能沿用上表的真实服务及隔离 Host 验证。真实企业 TOF、外部 GitHub 在线升级、真实 MCP 连接和完整第三方工作台业务未验收。

用户安装目录及正式数据未改写。QA 进程已退出；清理详情见 validation-result.json。早期系统 Temp 的两个不可访问联接仍按 cleanup-remnants.json 保留，未递归进入目标。
