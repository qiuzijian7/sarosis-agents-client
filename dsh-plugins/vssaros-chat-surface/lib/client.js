// CHUNK_BUILD_STAMP 2026-12-25: 统一飞书连接器 R1 整改：Bot 绑定卡兼容存量本地凭据与官方连接器状态（legacy 回落提示 + B-1）；data-* 属性转小写与「选择应用」笔误修正（client.conversationViews.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-25: R1 整改：Bots 缓存无构建身份/损坏 JSON 时同步清理失效条目（client.workspaces.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-25: 统一飞书连接器收口：Bot 绑定卡彻底移除飞书应用下拉（新建/编辑），appId 留空复用官方默认账号（client.conversationViews.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-25: 统一飞书连接器（官方 @deepseek-ai/dsh-feishu）：Bot 绑定卡显示官方连接状态并移除手动 App ID/Secret 入口（client.conversationViews.js / client.channel.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-25: R2 收口：名册 reloader 在途 trailing 补拉（N-1）+ 窄轨 railOnly 门控与 attempts 重置（N-2/N-3）（client.workspaces.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-25: Bots 缓存按构建身份（产品版本 + 随包插件指纹）失效，禁止跨构建复用陈旧名册（client.workspaces.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-24: R2 收口 报告预览 404/403 友好错误提示（client.supervisorBoard.js 打开前 GET 预检受控端点，iframe 仍为 src 受控地址 + sandbox=""）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-24: R1 整改 M-3/M-4 + 第二阶段优化 P0-2/P1-2/P1-3/P1-4 看板（SSE 在途补拉、报告 iframe src 受控地址 sandbox=""、可派发/疑似停滞标识、取消/重试/终止计划二次确认、最近协调动态）（client.supervisorBoard.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-24: 右侧栏「总管任务看板」实时同步（SSE + 活跃 2s/空闲 5s 自适应轮询）与子任务「📄 查看报告」受控预览（client.supervisorBoard.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-24: 右侧栏「总管任务看板」（新增 client.supervisorBoard.js，左侧栏主管 Bot 改为「看板」入口；评审整改 M-2/L-1/L-2）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-20: 更新失败（tasks-changed）给出「停止会话并安装」按钮，用户确认后自动中断会话、安装并重启（client.appUpdate.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-19: 目录策略只放行已验证且显式贡献的内置工作台卡；普通注册与内部入口保持隐藏。
// CHUNK_BUILD_STAMP 2026-12-17: 目录默认入口过滤（client.teamHeader.js / client.teamNative.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11: 品牌 chunk 提到 ALWAYS_CHUNKS 无条件装载，无桥的远程 web 也换 VsSaros logo/title（client.brand.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11: 两处侧栏隐藏实现都排除官方插件页页头（修复重启后页签又消失；client.workbenchNav.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11: 侧栏隐藏行不得误伤官方插件页页头（保住「已安装/连接器」页签；client.workbenchNav.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11：账号菜单「意见反馈」缺桥/桥失败时开同一份问卷并明确提示（修「点击意见反馈没有反应」；client.account.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11：官方会话行 chunk 装载失败时不再永久显示「正在加载官方会话行…」，改成就地兜底行 + 错误原因 + 重试（client.workspaces.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-11：常驻页头 grid/动作区 flex 加 inline 兜底 + 样式按内容幂等替换（修装机版 Hero 三枚按钮左上角竖排；client.conversationHeader.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-10：会话行执行中转圈动画独立兜底，旋转官方 loader 的 rotor（client.sessionRow.js / sessionRow.module.css）。
// CHUNK_BUILD_STAMP 2026-12-10：会话菜单定向打开对应的 VsSaros IDE 工作区。
// CHUNK_BUILD_STAMP 2026-12-08：同一会话的 Forge 重连和工作树待探测不移除输入框标签。
// CHUNK_BUILD_STAMP 2026-12-08：聊天模型菜单不再注入创作三行。
// CHUNK_BUILD_STAMP 2026-12-07：回合积分标签按实际消耗显示，采样到达后实时刷新。
// CHUNK_BUILD_STAMP 2026-12-07：多根工作区会话行 hover 卡列出全部根（client.workspaces.js）；入口 rev 随改动刷新。
// CHUNK_BUILD_STAMP 2026-12-07：侧栏槽补注入 contextMenuOpener + 官方会话行转发 useContextMenuOpener（修「会话 / Bots」页签丢失；client.workspaces.js / client.sessionRow.js）；modelAccounts / interactionRecovery 改走 ctx.get 惰性取服务（修 cordis 4.2 下两块 chunk 每次启动都装不上）。
// CHUNK_BUILD_STAMP 2026-12-18: 会话顶部改走随包官方页头、模式标签与页签（client.conversationHeader.js 仅保留品牌和项目名显示）；入口 rev 随改动刷新。
// CLIENT_BUILD_STAMP 2026-12-25 R2 整改：名册 reloader 在途 trailing 补拉（N-1）+ 窄轨 railOnly 门控与 attempts 重置（N-2/N-3）；2026-12-25 R1 整改：rooms SSE abort/cancel + bots stale retry（M-1 在途去重与单调序号、L-1 cancel 拒接、L-2 attempts 重置、L-3 railOnly 门控）；2026-12-14 稀疏缓存读数诚实显示（client.usage.js）；2026-12-07 DSH 0.2.3-alpha.4 session row; 2026-11-19 单一目录生成投影 + P4 @image 文本 chip（client.imageTokens.js） @ 2026-11-19; 2026-12-05 置顶区固定到会话/Bots 页签上方（client.workspaces.js）；2026-12-06 移除工作区按全部根删登记且本地隐藏覆盖 flat 行（workspaceIdsOfRecord/hiddenWorkspaceKey）；rev 刷新
window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	factory: require => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const name = "vssaros-chat-surface-client";
		const CLIENT_BUILD_STAMP = "0.2.523/unify-feishu-connector-remove-app-select+0.2.516/official-conversation-header-and-presets+0.2.507/creative-settings-navigation+0.2.506/remove-creative-rows-from-chat-model-menu+2026-12-07/host-rpc-deadline-new-session-archive+2026-12-06/worktree-projection-fallback-row-projections-values+2026-12-06/worktree-projection-fallback-badge-and-replica+2026-12-05/pinned-zone-fixed-above-tabs+复刻官方Forge标记图标含真状态流并修行badge回退+0.2.497/审批会话行归约pendingInteraction.kind+2026-12-04/client.account.js/窄栏账号入口+窄栏状态修正与移除统计+2026-12-04/client.appUpdate.js/Windows两阶段更新与就绪提醒+0.2.495/删除vssaros两份preset+默认deep-ptc+0.2.494/workspace-project-chip-label+0.2.493/hero-select-created-workspace+0.2.492/project-workspace-receipts-and-subscription+2026-12-02/工作区下拉彻底取消自动展开/130+2026-12-01/创建项目弹窗按钮样式修复/129+2026-12-01/左下角账号与更新chunk逐个装载修打包EXE按钮丢失/128+2026-12-01/添加工作区创建项目弹窗合入main/127+2026-11-30/记忆预算设置与config导航回退合入main/126+2026-11-29/记忆预算设置与未注入config导航回退/125+2026-11-28/official-stop-fetch-and-feedback/125.1+2026-11-28/official-submission-and-compaction/124+2026-11-27/promptTransport桥变量改名避免页面桥守卫误判/123+2026-11-27/停止独立传输与撤销发送恢复编辑/122+2026-11-27/旧式问答面板缺失恢复/121+2026-11-27/提交独立传输与接收确认/120+2026-11-27/Bots请求独立超时与取消/119+0.2.464/2026-11-21/幂等前独立隐藏器/118+0.2.463/2026-11-21/幂等标记前重跑隐藏器/117+0.2.462/2026-11-21/左侧栏真实根+结构性隐藏+anchor桥/116+2026-11-21/Office安装可见反馈+无自有服务器收口/115+2026-11-21/依赖组件无自有服务器收口/114+2026-11-21/官方媒体+HuggingFace Whisper+随包Office/113+2026-11-21/依赖组件Host重启提示+静态清单回退/112+2026-11-21/依赖组件静态清单回退+源不可用重新检测/111+2026-11-21/依赖组件源不可用重新检测/110+2026-11-21/左侧栏设置依赖组件分区/109+2026-11-19/移除工作区下已隐藏空会话提示/107+2026-11-19/独立CSS命名空间修复工作区展开会话重叠/106+2026-11-19/分屏改图标并与底部面板及右栏入口同行/105+2026-11-19/Hero与活跃会话统一常驻Flex页头分屏入口/104+2026-11-18/全部工作台宿主AI助手及SSR承载/103+2026-11-18/SuperAgent执行会话及工作区可见性/102+2026-11-18/工作台作用域过滤与助手定向切区/101.1+2026-11-18/工作区locale惰性获取(修未声明服务导致侧栏不装)/100+2026-11-17/工作区行槽独立声明与官方动作镜像(修桌面注册冲突)/99+2026-11-17/工作区工具栏(内容搜索+视图八项+添加导航重试)/98+2026-11-17/Forge输入框只读工作树信息(官方快照+创建控件让位)/97+2026-11-17/官方SessionNodeItem适配(保留多根与本地操作)/97+2026-11-14/角标与列表共用可见会话集合(visibleSessionIdsOf+tabBadgeCounts第4参)/95+2026-11-14/Bots群聊新建入口与停止本轮(P0)/94+2026-11-14/工作区+新建会话补openWorkspaceSession第三参数(修agentPreset读undefined)/93+2026-11-13/删除会话后本地摘行(账本残留不影响显示)/92+2026-11-12/Dreaming 设置分组(5 个运行时键/最小增量 patch)/90+2026-11-11/移除废弃内置飞书应用(下拉统一显示默认应用)/89+2026-11-11/方案B页签角标(执行中+完成未查看/全局进度监听+快照订阅)/88+2026-11-10/移除主页工具工作台入口(offline+hidden四处同步)/87+2026-11-10/知识库根选择工具卡(模型+UI两条触发共用一张卡)/86+2026-11-10/群设置增加Channel绑定(group目标+入站进群)/85+2026-11-10/方案A hero根行只读+宿主可见失败+成功文案不谎报/84+2026-11-10/Bots行有IM连接显示气泡icon(绑定级真源)/83+2026-11-10/工作区item hover不弹tip(详情卡链路移除)/82+2026-11-10/工作区item chip展示多根+点击下拉/81+2026-11-10/P2-F 动作边界说明+hover延迟真源+裸色值收敛/80+2026-11-10/P1-E 术语统一(N 个根 + 三层隔离)/79+2026-11-10/hero首屏装载会话视图chunk(修编辑Bot右栏不弹+中栏当前不可用+入口收尾)/78+2026-11-10/P1-C 常驻多根列表+P1-D 统一切换反馈/77+2026-11-10/P0-A,B 状态驱动根集作用域条+多根受限清单(不谎报可写范围)/76+2026-11-10/创建绑定在新增应用时自动先保存(修静默无反应)/75+2026-11-10/hero下群设置改右栏内联页签(同编辑Bot)/74+2026-11-10/已绑定Channel项可展开编辑(回填+局部update)/73+2026-11-10/Bots页签bot与群行选中态(亮底+品牌竖条+互斥选中记忆)/72+2026-11-10/Channel绑定卡方案A(说明进tip+双行item+表单折叠)/71+2026-11-10/群设置与Bot设置统一走官方右栏页签(带关闭按钮)/70+2026-11-10/默认飞书应用统一命名/69+2026-11-10/hero下编辑Bot改右侧栏设置页签(可关闭)/68+2026-11-10/群会话retain判据+可见失败+rebind自愈+旁路统一+分工日志/67+2026-11-10/群设置UI复刻DSBot弹层(四档唤醒+头像+审批+清空解散+入口收尾)/66+2026-11-10/Channel绑定内选飞书应用+移除飞书配置卡/65+2026-11-10/群聊选中态上报+建群自动绑定+转投可见错误/64+2026-11-10/新建飞书绑定补groupPolicy(枚举来自channelDefs)/63+2026-11-09/选群跨工作区保持(显式选中态+rebind恢复群会话)/62+2026-11-09/移除渠道页签+Bot设置页飞书配置(全局应用池下拉)/61+2026-11-09/Bot设置页补Channel绑定(新建/启停/删除+人操作+fail-closed提示)/60+2026-11-09/hero下编辑Bot改中栏独立页(含GETdraft双层修复)/59+2026-11-09/移除设为主Bot(菜单+flags自愈+反向验证)/58+2026-11-09/Bot右键菜单事件时序修正/57+2026-11-09/渠道凭据保存就地反馈与掩码回显/56+2026-11-09/Bots页签Bot右键菜单复刻DSBot(10项+flags+编辑直达+守卫反向验证+入口收尾)/55+2026-11-09/渠道绑定去Bots配置改事件交接(修404白屏+守卫收紧)/54+2026-11-09/胶囊主页交接修复+IDE创建加固/52+2026-11-09/创建Bot链路修复(权威校验+registered+欢迎卡交接)/51+2026-11-09/群设置落官方右栏(独立页签+关闭)/50+2026-11-09/建群即时推送与401可见/49+2026-11-09/群设置改独立页(页签+页内关闭)/48+2026-11-09/本地Agent设置页入口与引擎徽标/47+2026-11-07/后台干活状态/46+2026-11-07/群聊选择卡/45+2026-11-07/群行实时状态/44+2026-11-07/入口交接提示与接管/43+2026-11-07/右栏开始页浏览器入口/42+2026-11-07/右栏浏览器交接卡与时限授权/41+2026-11-06/群工具卡成员回复按Markdown渲染/40+2026-11-06/忙的bot点行打开它在群里的会话/39+2026-11-06/群成员工具审批允许拒绝/38+2026-11-06/SuperAgent工作台前台不显示群tip/37+2026-11-06/工具卡认DSH收尾结果归档补全+事件带契约版本/36+2026-11-06/composer提示改群语义去掉错误按键/35+2026-11-06/群执行统一状态机+广播契约去重单例轮询+工具卡丢失收口/34+2026-11-06/群执行过程落盘重启恢复cut/33+2026-11-06/右栏已发到tip打开群成员会话时让位/32+2026-11-05/群成员会话composer活动行+回退对话乐观发送queueSteer/31+2026-11-05/Bots行DSBot状态动画(头像姿态+shimmer+彩点)/30+2026-11-05/第一批(@群intake跳过+状态节点错误兜底+只读MemberDock)/29+2026-11-05/P0P1(建群同步快路径幂等+Bots事件级即时刷新)/28+2026-11-05/@群执行UI(引用会话转投+全局进度浮层+Bots自动刷新+群卡完成态)/27+2026-11-05/右侧栏内嵌浏览器(client.rightbarBrowser.js)/26+2026-11-03/工作区记忆P3(记忆页内联历史:看某一版+回滚二次确认+差异行去列表符)/05+2026-11-03/工作区记忆P3(记忆页内联历史:看某一版+回滚二次确认)/04+2026-11-03/工作区记忆P2(完整页入口+历史徽标+认领旧记忆+自动提交开关可写)/03+2026-11-02/记忆页签加工作区维度(工作区|Bot分段+多根切换+新建/编辑)/02+2026-11-02/会话视图四页签(记忆/技能/待办/记忆设置)/01+2026-10-22/模式chip当前名称不冒充(P0-1)/03+第三方工作台固定到侧栏+空白会话预选Bot(P0-2)/04+固定行启动兜底也同步(重启后固定图标不丢)+2026-10-22/工作流页改左右两档(左列表右画布)+2026-10-22/工作台导航登记商城(主页不显示商城的修复)+2026-10-22/DEFAULT_ITEMS登记并行工作台+2026-10-22/模型下拉框加创作模型三行(S2)/07+2026-10-22/品牌改名Saroasis-harness(品牌位+页面title)+2026-10-23/中栏工作台面板不被救援抢回会话+2026-10-23/desktop窗口加更新入口(随包插件+一键升级应用)/02+2026-10-23/更新面板加五类资产升级检查(skill/mcp/agent/工作流/工作台)+2026-10-23/工作台导航登记萨罗斯平台(studio)+2026-10-23/页签支持拖拽排序/02+2026-10-23/更新行不透明且不压状态行+2026-10-23/LLM模型下拉移除创作模型三行(SHOW_IN_LLM_MENU=false)+2026-10-23/模型chip按方案B恢复创作模型分组(文字vs图片视频音频+二级面板搜索+首开聚焦)+2026-10-23/创作模型行直接绑click(文档级委托没命中的兜底)+2026-10-23/模型菜单选择器加结构匹配兜底(window.__vssarosCreative.probe)+2026-10-23/scan走findMenu(不再只认中文aria-label)+2026-10-23/更新行不透明不压状态行+无可升级内容时不显示更新UI+2026-10-24/账号行在所有surface接管(插件页不再露官方DeepSeek登录)+2026-10-24/侧栏隐藏官方插件行+2026-10-24/自动化任务收进工作台(侧栏那行隐藏)/02+2026-10-26/更新入口只算升级(未安装不计)+2026-10-26/侧栏工作区+按钮改走uiWorkspace.pickDirectory(修窗口模式点了没反应:旧读未声明的ctx.remote.directoryPicker+读res.value.path)+侧栏隐藏空会话(官方blank位)+页脚口径跟着剔空会话/03+2026-10-26/侧栏+变菜单:加单目录+从.code-workspace导入多根(走宿主桥importCodeWorkspace)+2026-10-28/侧栏会话item高亮跟随当前会话(官方selection优先+乐观高亮+失败撤回)/02+2026-10-28/启动不再自动展开右栏(删掉自动点expand:官方右栏默认收起,「开始」页是空栏被展开时播种的,且展开态会被持久化⇒每次启动都自动展开)+2026-10-28/「当前工作区」统一按会话cwd判(侧栏hover卡片根标记/chip名称/chip下拉三者同口径;dsh快照sessionIds只是分组记录,会话换过目录后可能挂在旧条目上)/02+2026-10-28/弹层夹视口(capsule菜单原right:0越左缘被裁+preset菜单原left:0越右缘⇒统一fitMenuBox)/02+2026-10-28/弹层改position:fixed(absolute的zIndex只在祖先层叠上下文内比较⇒被页签条压住=层级错误)/03+2026-10-29/升级面板与工作区选择器微调/04+2026-10-29/消息底部加导入到知识库按钮(client.msgImport)+endInfo)+2026-10-29/会话动作组加「新窗格」按钮(桥23 splitChatPane/同窗口左右分屏)+2026-10-29/hero空会话屏补「新窗格」入口(品牌行/只在blank时显示)+2026-10-29/会话动作组加「⋯」栏菜单(桥24 paneAction/移到最左最右最上最下+关闭这一栏)+2026-10-29/再加「⇔」拖动把手(页内拖拽移到方向)+菜单加比例项(左1/3|各半|左2/3)+2026-10-29/分屏右栏(chat-only)也装⇔与⋯(viewId前缀dsh-desk-split-识别/否则右栏无法移动关闭)+2026-10-30/按效果图:右侧格子操作移到宿主标题栏;页面去掉⇔与右栏⋯;主栏⋯改为「布局▾」(新窗格/主栏宽度/自动排列/平均分配/关闭全部)+2026-10-30/桌面独立格子(dsh-desk-split-)不显示会话页签条+2026-10-30/hero右上角新增窗口入口(判据data-content-phase=hero/贴官方打开侧边栏左侧不遮挡/几何自证)+移除顶部「布局▾」菜单(用户要求)+2026-10-29/导入落点改为库/raw+2026-10-29/导入落点库raw+修复body行+2026-10-29/导入落点库raw+修复body行+2026-10-30/侧栏工作区会话item加状态灯(运行中绿脉动/等你回答黄/空闲灰/读不到不画)+2026-10-30/desktop走dsh原生·IDE走IDE分流(shell.ide 唯一判据:tools/fileCards/cardActions/openInApp/subagents 五处早退+changes-review放行官方右栏)+2026-10-31/hero「新增窗口」改事件驱动(切工作台页同帧隐藏:workbenchPanelActive快速否+TAB_CHANGE_EVENT订阅,轮询400ms兜底)+2026-11-02/会话行UI对齐dsh-desktop(圆点状态灯+未读点+双击就地改名+时间戳绝对时间)+未读(本地集合/打开即已读/右键可切)+删除改用detachSession摘账本(不再污染归档)+菜单补分叉+2026-11-02/复刻官方会话行itemUI(行32px/leading16×20格/标题14px/时间10px悬停隐藏/图钉改SVG+悬停隐藏/悬停才出行尾⋯并接同一菜单/idle不画状态点/分组行34px)+2026-11-02/补官方会话行hover卡片(800ms延迟/标题+相对时间+绝对时间+根名+状态行+复制标题;菜单开或拖拽中禁用)+2026-11-02/会话行标题回落改官方口径「未命名」(不再显示session-uuid)+行原生title去掉(避免与hover卡片双浮层,id移进卡片)+工作区行改官方projectRow(folder图标hover换三角箭头,去掉「N个根」徽标)+2026-11-02/会话行标题回落改官方口径「未命名」(不再显示session-uuid)+行原生title去掉(避免与hover卡片双浮层,id移进卡片)+工作区行改官方projectRow(folder图标hover换三角箭头,去掉「N个根」徽标)+2026-11-02/会话行标题回落改官方口径「未命名」(不再显示session-uuid)+行原生title去掉(避免与hover卡片双浮层,id移进卡片)+工作区行改官方projectRow(folder图标hover换三角箭头,去掉「N个根」徽标)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)+2026-11-02/会话/工作区行补齐官方细节(标题溢出两端12px淡出data-scrolled/clipped+悬停横向滚动+官方data-row-key锚点)++2026-11-12/右栏浏览器浮钮改为无交接不渲染(方案A)/91";
		try { window.__vssarosChatSurfaceBuild = CLIENT_BUILD_STAMP; } catch { /* 极端环境 */ }
		// 注意：**不**把 `workspaces` 加进 inject —— 本仓库实测结论是 Cordis 4 的 inject 数组是
		// 硬依赖（object 形式没有 optional 语义），未就绪会让整个插件不 apply（比缺这个功能更糟）。
		// 工作区服务改在 alignWorkspace 里用 `ctx.get("workspaces")` **运行时可选**取（官方
		// settings-models 取 productAnalytics 用的也是这一手）。
		// ★ 2026-10-22（图标）：`client.workbenchNav.js` 与 `client.market.js` 各加了一张
		//   `WB_ICON_EMOJI`（`codicon:*` → emoji）。原因：注册表 icon 是**标识符**，而 dsh 前端
		//   没有 codicon 字体/CSS ⇒ 直接渲染只得到兜底 🧩。两张表**必须逐字一致**（同包两个 chunk
		//   不能同步 require 对方），由 `check-workbench-catalog.mjs` 比对 + 校验每个已注册工作台
		//   的图标都在表里，且**映射值不能是 🧩**（否则等于没修）✓。
		// ⚠ 改过这两个子块（哪怕是"改了又改回来"的变异测试）都要**再动一次本入口 + 升版本**。
		// 2026-10-17 加 sidebarRight / sidebarRightTabs / layout：工作台导航（client.workbenchNav.js）
		// 把页面开进**右侧栏页签**（openTab）并把中栏弹回会话（selectPanel(null)）用。
		// 都是官方随附服务（dsh-client-ui-sidebar-right / dsh-client-ui-layout）⇒ 硬依赖安全 ✓。
		// ⚠ 2026-10-18 **不要把 `locale` 加进静态 inject**（曾加过，随后真机出现
		//   `renderSlot('root') before any 'root' registration (boot order)` 与
		//   `Failed to fetch (dynamicCordisRunner/inventory)` —— 静态 inject 会改变本插件的
		//   启动时机，若在 root 槽注册前就跑到我们的槽注册，会把客户端 boot 顺序打乱 ✗）。
		//   语言切换改用**惰性获取**：`ctx.get("locale")`（服务已 provide，无需 inject）✓。
		const inject = ["uiWorkspace", "uiSession", "theme", "slots", "remote", "remote.agentPresets", "sessions", "workspaces", "sidebarRight", "sidebarRightTabs", "layout"];
		// Directory visibility only needs slots (and optional modules); settings is not
		// provided by every host, and blocking injection here would drop every card.
		const directoryInject = ["slots"];
		// 每个换皮部件一个 package-local chunk（见各文件头）。加载/注册失败的部件只影响它自己，
		// 不影响其它部件与聊天本身；失败原因记在 window.__vssarosChatSurface.partErrors。
		// 任务队列（排队消息）：**用 dsh 官方 QueueDock**（`conversation.input.dock` / id `queue` / order 20）。
		// 0.2.44 起不再有我们自己的 `client.queue.js` 提示条——它会与官方那枚重复表达"排队中"（2026-10-12 决策）。
		// ★ 2026-10-21（第二轮）：`client.preset.js` 曾**整块删除**（模式入口交回官方 `AgentPresetSeat`）——
		//   原因：官方那枚切不动（我们那版依赖宿主页面桥 `switchPreset`，无桥环境点了没反应 ✗）。
		// ★ 2026-10-21（第四轮，用户指令「把 agent 定位成 Bot，不要让 agent 作为 preset 呈现」）：**又接回来**，
		//   但换了一副实现 —— 官方 seat 的菜单 = roster 全量（只滤 `broken`）⇒ 22 个内置 agent + 用户 agent
		//   与「标准模式/PTC 模式」并排 ⇒ **官方无法满足"agent 不进模式菜单"** ⇒ 这一格由我们接管：
		//     · 只列**模式**（dsh 自带 4 个 + 我们的 3 个档）⇒ agent 全部剔除 ✓
		//     · 切换走**官方 remote API**（`ctx.remote.agentPresets.select`）⇒ 没有宿主桥也能切 ✓
		//   ⚠ 第五轮：它**不在** PART_CHUNKS 里（那儿有"无桥就整批不装"的早退 ⇒ desktop 里不生效 ✗）
		//   ⇒ 走上面那条**独立装载路径**（ALWAYS 部件）✓ ⇒ 这里不再列它。
		// ⚠ 只能由 apply(ctx) 调用：factory 顶层没有 `ctx`，真机曾因此在 web boot 抛
		// `ReferenceError: ctx is not defined` ⇒ 整个换皮包不激活、侧栏退回官方 deepseek 品牌。
		/** Load the filter independently of the desktop bridge; unregister on disposal. */
		function installDirectoryVisibilityPolicy(context) {
			context.effect(() => {
				let active = true; let sequence = 0; let current = null; let cleanup = null;
				const release = () => { try { cleanup?.(); } catch (error) { console.error('[vssaros] directory visibility release', error); } cleanup = null; };
				const install = async () => {
					const id = ++sequence; release();
					try {
						const part = await require.async('./client.nativeDirectory.js');
						if (!active || id !== sequence) { return; }
						const installPolicy = typeof part.installDirectoryPolicy === 'function' ? part.installDirectoryPolicy : current?.installDirectoryPolicy;
						current = part;
						if (typeof installPolicy === 'function' && typeof context.slots?.inject === 'function') { cleanup = installPolicy(context); }
					} catch (error) { console.error('[vssaros] directory visibility policy', error); }
				};
				context.inject(directoryInject, child => {
					const modules = child.get('modules');
					const off = modules?.subscribeModules ? modules.subscribeModules(install) : null;
					void install();
					return () => { active = false; sequence++; off?.(); release(); };
				});
			}, 'vssaros sidebar: directory visibility policy');
		}
		const PART_CHUNKS = ["./client.usage.js", "./client.tools.js", "./client.openInApp.js", "./client.settings.js", "./client.sessionLabel.js", "./client.sessions.js", "./client.agents.js", "./client.persona.js", "./client.fileCards.js", "./client.cardActions.js", "./client.imageTokens.js", "./client.todos.js", "./client.subagents.js", "./client.delegate.js", "./client.welcome.js", "./client.capsule.js", "./client.workbenchNav.js", "./client.sessionRow.js", "./client.workspaces.js", "./client.worktreeChip.js", "./client.market.js", "./client.scheduleCard.js",
			// 品牌行只走 ALWAYS_CHUNKS（无条件装载）；见守卫 ⑭-b。
			// 侧栏品牌区（client.brand.js）已移到 ALWAYS_CHUNKS：无桥的远程 web 也要换成 VsSaros，
			// 且不许与 PART_CHUNKS 双装载（同 id 重复注册会抛错）。见守卫 ⑭-b。
			// 工作流执行进度条（dock，2026-10-20）：消费 Host 的 `/x/workflow/api/run/status`。
			// 没有 running 时组件自己 return null ⇒ dock 不占位 ✓。
			"./client.workflowRun.js", "./client.msgImport.js",
			"./client.kbRootPicker.js",
			// ★ 2026-11-02（用户要求「在轨迹右侧加 记忆 / 技能 / 待办 / 记忆设置 四个页签」）：
			//   槽 `conversation.view`（list/session）—— 官方 chat=0、trajectory=10，
			//   我们取 20/30/40/50，稳定排在轨迹右侧 ✓（明细见该 chunk 头注释）。
			"./client.conversationViews.js",
			"./client.rightbarBrowser.js", "./client.supervisorBoard.js"];

		/** 菜单最小宽度（px）——见 fitMenuSize 里 minWidth 的说明。 */
		const MENU_MIN_WIDTH = 220;

		/**
		 * 把自绘菜单的尺寸夹在**页面视口**内。
		 *
		 * 为什么必须：dsh 页面跑在 `WebContentsView` 里，**超出视图矩形的 DOM 会被裁掉**——被裁的部分露出
		 * 后面的编辑器/工作台 DOM，用户看到的就是"下拉框被文本编辑器遮挡"（2026-10-11 实测截图）。
		 * 页面视口 `window.innerWidth/innerHeight` 正是视图矩形，所以夹到它即可，不需要任何桥数据。
		 *
		 * 取值：先按"留边"算（宽 −24、高 −72），再**同时不超过视口**（聊天框被拖得很窄时，宁可贴着
		 * 视口边缘也不溢出；不能低于 96 时以视口为准）。
		 *
		 * `minWidth`（2026-10-11 新增）：菜单是"绝对定位 + 宽自适应"，它的**包含块是我们那枚 chip**
		 * （`position:relative; display:inline-flex`，宽约 30–60px），而菜单条目普遍写 `width:100%`
		 * ⇒ 收缩到适配算出的可用宽只有几十像素，实测把「聊天框设置」菜单挤成**每行 1–2 个字**
		 * （截图：换皮样式/已开启…）。给下限即可恢复；下限本身也夹在 maxWidth 内，窄框不会溢出。
		 *
		 * ★ 2026-10-16（用户报"下拉框显示不全，工作区一多就点不到下面的按钮"）：**必须知道菜单从哪儿开始**。
		 *   从前只按"整页高 − 72"算 ⇒ 锚点在页面中部时（聊天 header / 输入框那两簇），算出来的高度**大于**
		 *   锚点到视口底部的距离 ⇒ 菜单的下半截（含「＋ 添加工作区…」与底部语义行）落到视口外；而它自己
		 *   又是**滚动容器** ⇒ 那一截**既看不到也滚不到** ✗（用户 4 个工作区 + 各根就顶出去了，截图实证）。
		 *   ⇒ 新增 `anchor`（**触发器 rect 的投影**，一处一处传）：
		 *     · 向下展开（`top:100%`）⇒ 传 `{ bottom }`：可用高 = 视口高 − bottom − 间隙 − 留边 ✓
		 *     · 向上展开（`bottom:100%`）⇒ 传 `{ up:true, top }`：可用高 = top − 间隙 − 留边 ✓
		 *     · 不传（老调用点 / 拿不到 rect）⇒ **保持既有口径**（整页 − 72），行为一字不变 ✓
		 *   ⚠ 向上展开那两个菜单（Agents / 人格）改用"自带确定上限"（见各自文件）：它们在 `fitMenu` **之后**
		 *     再写自己的 `maxHeight` ⇒ 不会被"整页 − 72"顶掉（那 320px 的用意从前正是被它覆盖掉的 ✗）。
		 * @param viewport - `{ width, height }`（传参形式便于单测）。
		 * @param anchor - 可选：`{ bottom }`（向下展开）或 `{ up: true, top }`（向上展开）。
		 * @returns 合并进菜单 style 的片段（`overflow` + 可选 `minWidth/maxWidth/maxHeight`）。
		 */
		function fitMenuSize(viewport, anchor) {
			const w = viewport && viewport.width > 0 ? viewport.width : 0;
			const h = viewport && viewport.height > 0 ? viewport.height : 0;
			const style = { overflowY: "auto", overflowX: "hidden" };
			if (w > 0) {
				const max = Math.min(w, Math.max(96, w - 24));
				style.maxWidth = max + "px";
				style.minWidth = Math.min(MENU_MIN_WIDTH, max) + "px";
			}
			if (h > 0) {
				let limit = h - 72;
				if (anchor) {
					// 间隙 4（菜单与触发器之间那 4~6px 的 margin）+ 边缘留边 12 ✓
					const GAP = 4, EDGE = 12;
					if (anchor.up === true) {
						limit = (typeof anchor.top === "number" ? anchor.top : h) - GAP - EDGE;
					} else if (typeof anchor.bottom === "number") {
						limit = h - anchor.bottom - GAP - EDGE;
					}
				}
				// 夹到视口内（低到 96 就贴着视口走，与 maxWidth 同口径 ✓）
				style.maxHeight = Math.min(h, Math.max(96, limit)) + "px";
			}
			return style;
		}
		/**
		 * 菜单互斥协调器：同一时刻只允许一个自绘菜单打开。
		 *
		 * 多个菜单叠在一起时，被视图矩形裁掉的部分同样会露出后面的编辑器 ⇒ 看起来像"被遮挡"；
		 * 而且叠着也没法用。用法：打开前 `closeOthers(id)`，打开期间 `register(id, () => setOpen(false))`
		 * （关闭时 `register(id, null)` 注销——React 里用 effect 的 cleanup 最省事）。
		 */
		function createMenuCoordinator() {
			const closers = new Map();
			return {
				closeOthers(id) {
					for (const [key, close] of closers) {
						if (key === id) { continue; }
						try { close(); } catch { /* 单个菜单关不掉不影响其它 */ }
					}
				},
				register(id, close) {
					if (typeof close === "function") { closers.set(id, close); return () => closers.delete(id); }
					closers.delete(id);
					return () => undefined;
				},
				/** 诊断/单测：当前登记为"打开着"的菜单数。 */
				openedCount() { return closers.size; },
			};
		}
		/** 宿主或工作台迟迟不到场时，退回 SSR 完整页的等待上限。 */
		const WORKBENCH_SURFACE_FALLBACK_MS = 10000;
		/**
		 * `surface=workbench` 的承载逻辑（见 apply 里的调用点注释）。状态写在 `state.workbench`，供宿主侧
		 * 页面自证与探针读取：`{ route, id, opened, fallback, lastError }`。
		 */
		function installWorkbenchSurface(ctx, bridge, state) {
			const route = String((bridge && bridge.workbenchRoute) || "");
			const m = /^\/x\/([a-z][a-z0-9-]*)\/$/.exec(route);
			const wb = state.workbench = { route: route || null, id: m ? "vssaros/" + m[1] : null, opened: false, fallback: null, lastError: null };
			if (!m) {
				wb.fallback = "bad-route";
				return;
			}
			let svc = null;
			let timer = 0;
			const fallBack = (why) => {
				if (wb.opened || wb.fallback) { return; }
				wb.fallback = why;
				try { window.location.replace(route + "?surface=editor"); } catch (e) { wb.lastError = String((e && e.message) || e); }
			};
			const tryOpen = () => {
				if (wb.opened || wb.fallback || !svc || typeof svc.has !== "function" || !svc.has(wb.id)) { return; }
				try {
					if (svc.open(wb.id)) {
						wb.opened = true;
						clearTimeout(timer);
					}
				} catch (e) {
					wb.lastError = String((e && e.message) || e);
				}
			};
			timer = setTimeout(() => fallBack("timeout"), WORKBENCH_SURFACE_FALLBACK_MS);
			try {
				ctx.inject(["desktopWorkbenches"], (c) => {
					svc = c.desktopWorkbenches;
					tryOpen();
					const off = svc && typeof svc.subscribe === "function" ? svc.subscribe(tryOpen) : null;
					if (typeof c.effect === "function") {
						c.effect(() => () => { if (off) { off(); } });
					}
				});
			} catch (e) {
				wb.lastError = String((e && e.message) || e);
				fallBack("inject-failed");
			}
		}
		/** One live project projection per page, separate from the official directory store. */
		function createProjectWorkspacesSource(EventStream) {
			let projects = [];
			let stream = null;
			const listeners = new Set();
			const hasText = value => typeof value === "string" && value.trim() !== "";
			const validProject = row => hasText(row?.id) && hasText(row.name) && hasText(row.codeWorkspacePath)
				&& hasText(row.revision) && Array.isArray(row.roots) && row.roots.length > 0
				&& row.roots.every(root => hasText(root?.path) && hasText(root.name) && typeof root.isPrimary === "boolean");
			return {
				getSnapshot: () => projects,
				subscribe(listener) {
					listeners.add(listener);
					if (!stream && typeof EventStream === "function") {
						const next = new EventStream("/x/chat-surface/api/projects/events");
						stream = next;
						next.onmessage = ({ data }) => {
							if (stream !== next) { return; }
							let incoming;
							try { incoming = JSON.parse(data)?.projects; } catch { return; }
							if (!Array.isArray(incoming) || !incoming.every(validProject)) { return; }
							projects = incoming;
							for (const notify of [...listeners]) { notify(); }
						};
					}
					return () => {
						listeners.delete(listener);
						if (listeners.size === 0 && stream) {
							const previous = stream;
							stream = null;
							previous.close();
						}
					};
				},
			};
		}

		function apply(ctx) {
			const bridge = window.vssarosDsh;
			installDirectoryVisibilityPolicy(ctx);
			const projectWorkspaces = createProjectWorkspacesSource(window.EventSource);
			const projectDialog = {};
			const state = window.__vssarosChatSurface = {
				loaded: true,
				surface: bridge && bridge.surface ? bridge.surface : null,
				sessionId: bridge && bridge.sessionId ? bridge.sessionId : null,
				opened: false,
				attempts: 0,
				authFailed: false,
				// `error` = **当前**是否坏着（成功打开会话时清空 ✓）；历史留 `lastError` / `lastOpenError`。
				error: null,
				lastError: null,
				lastOpenError: null,
				/** 会话连续 120 秒打不开、轮询主动放弃的次数（>0 说明"这一轮彻底没打开"）。 */
				openGiveUps: 0,
				themeTokens: 0,
				inserted: 0,
				insertDropped: 0,
				lastInsert: null,
				rebinds: 0,
				presetSwitches: 0,
				lastPresetError: null,
			};
			// ── 调试钩子：把 cordis 上下文挂到 window（2026-10-18）────────────────────────
			// 为什么需要：弹窗多次疑难（roster 恒 0 / openSession 静默失败）只能靠"改代码→重启→看日志"
			// 猜，一轮十几分钟。挂上 ctx 后可以用 CDP **在线**直接调 `sessions.create/openSession/
			// workspace.refresh` 验证哪条 RPC 通、返回值是什么 ⇒ 立刻定位，不用再猜 ✓。
			// 只在本插件自己的页面里存在（同源页面，无安全边界变化）；不写入任何持久存储。
			try { window.__vssarosCtx = ctx; } catch { /* 诊断钩子失败不影响任何功能 */ }

			// ── 输入诊断（2026-10-17 真机「输入框无法输入」，但自证显示 opened=true / disabled=false）──
			// 现在缺的判据只有三样：
			//   ① 键盘事件**有没有到页面**（keys=0 ⇒ 焦点在原生视图之外/窗口没接键盘）；
			//   ② 到了之后**焦点在谁身上**（activeTag/activeCls 不是 TEXTAREA ⇒ 被别的元素抢了焦点）；
			//   ③ 输入框本身允许不允许（disabled / readOnly / contenteditable / pointer-events / 尺寸，宿主侧采）。
			// ⚠ 只**记录**，绝不 preventDefault / 抢焦点 —— 诊断位不许改变被测行为 ✓。
			// 装一次（全局），`apply` 重跑只换引用。
			if (!window.__vssarosInputDiag) {
				const diag = window.__vssarosInputDiag = {
					keys: 0, downs: 0, before: 0, lastKey: null,
					activeTag: null, activeCls: null, hasFocus: null, at: null,
				};
				const snap = (kind, ev) => {
					try {
						diag.at = Date.now();
						if (kind === "keydown") { diag.keys += 1; diag.lastKey = ev && ev.key; }
						else if (kind === "mousedown") { diag.downs += 1; }
						else { diag.before += 1; }
						const a = document.activeElement;
						diag.activeTag = a && a.tagName ? String(a.tagName) : null;
						diag.activeCls = a && a.className ? String(a.className).slice(0, 48) : null;
						diag.hasFocus = typeof document.hasFocus === "function" ? document.hasFocus() : null;
					} catch { /* 诊断位不影响主流程 */ }
				};
				window.addEventListener("keydown", (e) => snap("keydown", e), true);
				window.addEventListener("mousedown", (e) => snap("mousedown", e), true);
				window.addEventListener("beforeinput", (e) => snap("beforeinput", e), true);
				// 页面自身的 focus/blur（窗口级）：与宿主侧 webContents FOCUS/BLUR 对照，
				// 能区分"窗口没焦点"与"视图没焦点"（2026-10-17 第二轮取证 ✓）。
				window.addEventListener("focus", () => { diag.pageFocus = true; diag.pageFocusAt = Date.now(); });
				window.addEventListener("blur", () => { diag.pageFocus = false; diag.pageBlurAt = Date.now(); });
			}
			state.inputDiag = window.__vssarosInputDiag;

			// ── 页面侧 JS 错误采集（诊断用，2026-10-12）─────────────────────────────
			// 为什么必须采：用户报"聊天框过一会儿 UI 消失"，而 IDE 日志里**只有我们自己的诊断**、
			// 看不到**应用本身**抛了什么 ⇒ 上一轮只能拿 `surface.error`（"inactive context"）推测，
			// 无法回答"应用为什么整个不渲染"（实测 `bodyText:""`、`bodyChildren:3`）✗。
			// 把 window.onerror / unhandledrejection 收进一个**全局**环形缓冲，由宿主侧白屏诊断
			// （`PAGE_BLANK_DIAGNOSTIC`）随诊断一起抓回日志 ⇒ 下次"应用为什么死"有原文可查 ✓。
			// 放全局而不进 state：`apply` 可能因 cordis 上下文重建而重跑，监听只该装一次；
			// 采集器写全局、读的永远是最新缓冲 ✓。
			if (!window.__vssarosJsErrors) {
				const buf = window.__vssarosJsErrors = [];
				const push = (msg, src) => {
					try {
						buf.push({
							t: Date.now(),
							src: String(src || "").slice(0, 60),
							msg: String(msg || "").replace(/\s+/g, " ").slice(0, 200),
						});
						if (buf.length > 5) { buf.shift(); }
					} catch { /* 采集失败绝不影响页面 */ }
				};
				window.addEventListener("error", (e) => push((e && (e.message || (e.error && e.error.message))) || "error", (e && e.filename) || ""));
				window.addEventListener("unhandledrejection", (e) => {
					const reason = e && e.reason;
					push((reason && (reason.message || reason)) || "unhandledrejection", "promise");
				});
			}
			// 主题同步（方案 5.13.2 P2）：VsSaros 把当前主题映射成 dsh token 覆盖层推过来，
			// 经 theme 服务的 overrideTokens 叠到活动调色板上（dsh 官方扩展点；浅/深两形态同值）。
			//
			// ★ 2026-11-02（"dsh 侧切换外观，跟随系统 → 浅色，部分页面没有一起切换"）：
			//   **空集 = 撤掉覆盖层**。宿主在 dsh 自主窗口（桌面 / 分屏 / 全窗）里不再钉 IDE 主题色
			//   ——那些窗口的明暗由用户在 dsh「外观」里定，钉死就会只剩"非 alias 部分"跟着变
			//   （侧栏 `--dsw-specific-sidebar-fill` 变浅、弹窗/正文仍是 IDE 深色）✗。
			//   `overrideTokens` 返回的 disposer 按 source 撤销**本层**（官方语义），所以这里
			//   自己记着它、空集时主动调 —— 不依赖"再叠一个空层"的副作用 ✓。
			const THEME_EVENT = "vssaros-dsh-theme";
			const applyTheme = (tokens) => {
				if (!tokens || typeof tokens !== "object") {
					return;
				}
				const names = Object.keys(tokens);
				try {
					if (state.themeDisposer) {
						state.themeDisposer();
						state.themeDisposer = undefined;
					}
					if (!names.length) {
						state.themeTokens = 0;
						return;
					}
					state.themeDisposer = ctx.theme.overrideTokens("vssaros", tokens);
					state.themeTokens = names.length;
				} catch (e) {
					state.error = String((e && e.message) || e);
				}
			};
			try {
				const stashed = document.documentElement && document.documentElement.dataset.vssarosTheme;
				if (stashed) {
					applyTheme(JSON.parse(stashed));
				}
			} catch { /* stash 损坏就等下一次推送 */ }
			document.addEventListener(THEME_EVENT, (e) => applyTheme(e.detail));

			// 插入文件引用（方案 5.5 onInsertReference）：inputActions 由 conversation 包经
			// ctx.uiSession.provide 注入到会话作用域绑定 —— 经 adapter.current 直接读当前绑定即可拿到。
			// 优先结构化 chip：会话作用域绑定带 ctx（ScopedStandardSourceBinding），
			// 在那里 emit 'slash/input-insert-reference'（bail 事件，输入机认领即返回 true）；
			// 未认领（输入机未挂载等）回退纯文本 @<path> —— chip 的序列化形态就是 @<path>
			// （dsh-client-ui-reference 的 codec: serialize = ref），发送语义一致。
			const INSERT_EVENT = "vssaros-dsh-insert";
			const buildMention = (d) => "@" + String(d.path).replace(/\\/g, "/");
			const lineSuffix = (d) => d.startLine ? "#L" + d.startLine + (d.endLine && d.endLine !== d.startLine ? "-L" + d.endLine : "") : "";
			document.addEventListener(INSERT_EVENT, (e) => {
				state.insertEvents = (state.insertEvents || 0) + 1;
				const d = e && e.detail;
				if (!d || typeof d.path !== "string") {
					state.insertDropped++;
					return;
				}
				try {
					const binding = ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current
						? ctx.uiSession.adapter.current.getSnapshot() : null;
					const actions = binding && binding.props ? binding.props.inputActions : null;
					const inputHook = binding && binding.hooks ? binding.hooks.input : null;
					const draft = inputHook ? ((inputHook.getSnapshot() || {}).draft || "") : "";
					if (!actions) {
						state.insertDropped++;
						return;
					}
					const mention = buildMention(d);
					const suffix = lineSuffix(d);
					const label = mention.slice(mention.lastIndexOf("/") + 1);
					// 结构化 chip（文件引用源是 dsh-client-ui-reference 注册的 "reference" codec）。
					let chip = false;
					if (binding.ctx) {
						try {
							chip = binding.ctx.emit("slash/input-insert-reference", {
								reference: { source: "reference", ref: mention, label, appearance: "file", clipboardText: mention + suffix },
								span: actions.captureInsertion(),
							}) === true;
						} catch { /* 事件契约变了就当没认领，走文本兜底 */ }
					}
					if (chip && suffix) {
						// chip 后补行号纯文本（draftRev 已变，重新取 span）。
						actions.insertText(suffix + " ", actions.captureInsertion());
					}
					if (!chip) {
						const span = actions.captureInsertion();
						const before = span && span.start > 0 ? draft.charAt(span.start - 1) : "";
						const text = (before && !/\s/.test(before) ? " " : "") + mention + suffix + " ";
						if (!actions.insertText(text, span)) {
							state.insertDropped++;
							return;
						}
					}
					state.inserted++;
					state.lastInsert = (chip ? "[chip]" : "") + mention + suffix;
				} catch (err) {
					state.error = String((err && err.message) || err);
				}
			});

			const PREFILL_EVENT = "vssaros-composer-prefill";
			document.addEventListener(PREFILL_EVENT, (e) => {
				const detail = e && e.detail;
				if (!detail || typeof detail.text !== "string") { return; }
				const result = detail.result && typeof detail.result === "object" ? detail.result : (detail.result = {});
				try {
					const binding = ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current
						? ctx.uiSession.adapter.current.getSnapshot() : null;
					const actions = binding && binding.props ? binding.props.inputActions : null;
					const inputHook = binding && binding.hooks ? binding.hooks.input : null;
					if (!actions || typeof actions.insertText !== "function") { result.applied = false; result.reason = "no-input"; return; }
					const snap = inputHook && typeof inputHook.getSnapshot === "function" ? (inputHook.getSnapshot() || {}) : {};
					if (snap.occurrences && snap.occurrences.length) { result.applied = false; result.reason = "busy"; return; }
					if (snap.phase && snap.phase !== "plain") { result.applied = false; result.reason = "phase"; return; }
					const draft = String(snap.draft || "");
					// 末尾插入（不改动用户已写的内容）；已有内容 → 空两行再追加
					const text = draft.trim() ? "\n\n" + detail.text : detail.text;
					const ok = actions.insertText(text, { start: draft.length, end: draft.length });
					result.applied = ok !== false;
					if (!result.applied) { result.reason = "rejected"; return; }
					state.prefilled = (state.prefilled || 0) + 1;
					state.lastPrefill = { from: String(detail.from || ""), chars: detail.text.length, appended: !!draft.trim() };
				} catch (err) {
					result.applied = false;
					result.reason = String((err && err.message) || err);
				}
			});

			/*
			 * ★ 2026-10-31（真机：知识库右键「添加到聊天框中」只能加**一篇**）：
			 *   上面两条通道都有"空输入框"的前提 —— `vssaros-dsh-insert` 在已有引用 chip 时 captureInsertion 失效，
			 *   `vssaros-composer-prefill` 则直接以 `occurrences.length > 0` 判 `busy` 拒绝 ✗
			 *   ⇒ 补一条**追加**通道：只要求「有输入器」，把文本追加到末尾（忽略 occurrences）。
			 *   用途：连续把多篇笔记加进同一个聊天框。
			 *   ⚠ 仍**不发送**；phase 明确不可输入（如审批/工具确认中）时如实回 `phase`。
			 */
			const APPEND_EVENT = "vssaros-composer-append";
			document.addEventListener(APPEND_EVENT, (e) => {
				const detail = e && e.detail;
				if (!detail || typeof detail.text !== "string") { return; }
				const result = detail.result && typeof detail.result === "object" ? detail.result : (detail.result = {});
				try {
					const binding = ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current
						? ctx.uiSession.adapter.current.getSnapshot() : null;
					const actions = binding && binding.props ? binding.props.inputActions : null;
					if (!actions || typeof actions.insertText !== "function") { result.applied = false; result.reason = "no-input"; return; }
					const inputHook = binding && binding.hooks ? binding.hooks.input : null;
					const snap = inputHook && typeof inputHook.getSnapshot === "function" ? (inputHook.getSnapshot() || {}) : {};
					// 只挡"确实不能输入"的 phase（审批 / 确认），不挡"已有引用"
					if (snap.phase === "approval" || snap.phase === "confirm") { result.applied = false; result.reason = "phase"; return; }
					const draft = String(snap.draft || "");
					const text = (draft && !/\s$/.test(draft) ? " " : "") + detail.text;
					const ok = actions.insertText(text, { start: draft.length, end: draft.length });
					result.applied = ok !== false;
					if (!result.applied) { result.reason = "rejected"; return; }
					state.appended = (state.appended || 0) + 1;
					state.lastAppend = { from: String(detail.from || ""), chars: detail.text.length };
				} catch (err) {
					result.applied = false;
					result.reason = String((err && err.message) || err);
				}
			});

			// 工作台导航（sidebar.panellist 图标 + main 中栏面板）：chat 形态由下方 PART_CHUNKS
			// 统一装载；**full 形态（弹出窗口）走不到那里** ⇒ 这里单独装。两个分支按 surface
			// 互斥（同一视图 surface 固定），不会双重注册 ✓。chat-only 形态侧栏被 CSS 裁掉，
			// 注册了也不可见（无害空转）；full 形态才是它的舞台（2026-10-17 用户要求）。
			// ★ 2026-10-18：弹窗改成「`surface=chat` + 保留官方 chrome」（chatOnly=0，复刻官方 desktop 布局）
			//   ⇒ 这套「工作台 + 多根工作区侧栏」也要在**带 chrome 的 chat 视图**里装，不能只认 full ✗。
			//   判据用 preload 写的 DOM 事实（`data-vssaros-chat-only`），不猜 CSS ✓。
			const hasOfficialChrome = (() => {
				try {
					if (bridge && bridge.surface === "full") { return true; }
					if (!bridge || bridge.surface !== "chat") { return false; }
					// ★ 首选 **bridge.chatOnly**（preload 在 document-start 就给了，同步可知）；
					//   DOM 标记 `data-vssaros-chat-only` 要等 DOMContentLoaded，而 apply() 往往更早 ⇒
					//   只用 DOM 标记会在真机上偶发判成 chat-only（截图实证：工作区摊平、无「工作台」行 ✗）。
					if (typeof bridge.chatOnly === "boolean") { return bridge.chatOnly === false; }
					return document.documentElement.dataset.vssarosChatOnly === "0";
				} catch { return false; }
			})();
			// ★★ 2026-10-30（用户要求「desktop 窗口用 dsh 原生交互，IDE 窗口用 IDE 交互」）：
			//   这里是**唯一**分流向：各换皮 chunk 一律读 `shell.ide`，不许各自猜（猜法一多就会漂）。
			//   · **IDE 聊天框** = `surface=chat` + `chatOnly=1`：右栏被 CHAT_ONLY_CSS 裁掉
			//     ⇒ 文件链接 / 交付卡 / 计划预览 / 子代理侧栏**必须改道 IDE**（否则是死按钮）；
			//   · **desktop 窗口主栏** = `surface=chat` + `chatOnly=0`（`dshFullWindowContribution` 的
			//     composed 形态）：官方右栏**还在** ⇒ 一律让官方自己开右栏（原生交互）；
			//   · `surface=full`（旧整页弹窗）同理按原生处理。
			//   ⚠ 判据**不是**"有没有 window.vssarosDsh"：desktop 视图也注入同一份 preload（只是 chatOnly=0）。
			//   ⚠ 与 `hasOfficialChrome` 是同一枚硬币的两面，但**不要合并**：那个问"有没有官方 chrome"，
			//     这个问"要不要把交互改道到 IDE"，将来加第三种承载形态时两者的答案可以不同。
			const isIdeChatView = (() => {
				try {
					if (!bridge || bridge.surface !== "chat") { return false; }
					if (typeof bridge.chatOnly === "boolean") { return bridge.chatOnly === true; }
					return document.documentElement.dataset.vssarosChatOnly === "1";
				} catch { return false; }
			})();
			// ★ 2026-10-18（复刻官方 desktop）：官方侧栏/顶栏的文案由 dsh 自己的 locale 决定，
			//   而 dsh 按 `navigator.languages` 选语言 —— 在 Electron 的 dsh 视图里实测是英文
			//   （`New Session / Plugins / Automation tasks / Workspaces`），与 VsSaros 的中文 UI 不一致。
			//   弹窗（带官方 chrome）里主动切到中文（设置项由 dsh 自己持久化；主窗口聊天框
			//   本来就是 chat-only，看不到这些文案，不会产生割裂）✓。
			if (hasOfficialChrome) {
				try {
					// 惰性取服务（不放进静态 inject，见 inject 处的说明）
					const loc = typeof ctx.get === "function" ? ctx.get("locale") : ctx.locale;
					if (loc && typeof loc.setLocale === 'function') {
						const cur = typeof loc.getLocale === 'function' ? String(loc.getLocale() || '') : '';
						if (!/^zh/i.test(cur)) { loc.setLocale('zh'); }
					}
				} catch { /* locale 服务缺席不影响功能 */ }
				// ⚠ 2026-10-28（用户报障「启动 app 后，聊天框右侧栏的『开始』页被自动打开」）：
				//   原来这里有一段**启动时自动点 official 的 expand 按钮**的逻辑（2026-10-18 加的，
				//   目的是"复刻官方 desktop：一进来右栏就是「开始」面板"）⇒ **删掉了** ✓。
				//
				//   为什么删：官方右栏的默认形态本来就是**收起**（`createSurface()`：collapsed / one pane /
				//   no tabs），「开始」页是官方 **settle rule** 在"**空栏被展开**"那一刻才播种的
				//   （`the settle rule seeds it when the column first expands still empty`）⇒
				//   我们一自动展开，就等于替用户"点开了右栏" ⇒ 右栏里凭空多出一个「开始」页 ✗，
				//   而且这个展开态会被官方按 session 持久化 ⇒ **每次启动都自动展开** ✗✗。
				//
				//   ⇒ 需求（用户原话）：**启动时默认不展开** ⇒ 这里什么都不做（右栏保持官方默认的收起态）✓。
				//   ⇒ 用户自己点右栏的 expand 按钮仍然照常工作（官方行为）✓；
				//     我们在「主页/工作台」入口里撑开右栏的那处（client.workbenchNav.js）**保留**
				//     —— 那是**用户点了某个入口**之后的动作，不是启动时自动做的 ✓。
			}
			// ★ 2026-10-21 真机取证（窗口模式：中间栏没有页签 + 打开的工作台没有页签）：
			//   这里的 require 列表与**下面的 `PART_CHUNKS` 有重叠**（workbenchNav / workspaces /
			//   workspace / brand 等当时两边都有）⇒ 2026-10-18 把弹窗改成
			//   「surface=chat + 保留官方 chrome」后，**两个分支同时命中**（不再是"按 surface 互斥"）
			//   ⇒ 同一 chunk 装载两遍 ⇒ keyed 槽重复注册报错 ⇒ **后续 main 槽的中栏面板注册全被跳过**
			//   ⇒ 工作台页签根本注册不出来 ✗。
			// ⇒ 改法：这个分支**只服务真正的 full 形态**（`surface === "full"`）；chat 形态（窗口模式 /
			//   IDE 聊天框）一律由 `PART_CHUNKS` 装（重叠部件都已在 PART_CHUNKS 里）。
			const isFullSurface = !!(bridge && bridge.surface === "full");
			if (isFullSurface) {
				void Promise.resolve()
					.then(() => Promise.all([
						require.async("./client.workbenchNav.js"),
						require.async("./client.sessionRow.js"),
						require.async("./client.workspaces.js"),
						// hero（空白会话屏）的「工作区」下拉在**全窗**里也必须与聊天框同一套 UI
						// （分组 + 多根 + 添加工作区）：2026-10-17 用户截图——“工作区下拉框要求和
						// vssaros dsh 聊天框 UI 中的工作区 UI 一致”。该部件对 shell 的依赖全是
						// state/bridge + 可选的 menus/fitMenu（内部已判空 ✓）⇒ 轻量 shell 可用。
						// 品牌行已由 ALWAYS_CHUNKS 无条件装载（见 ⑭-b），此处不再重复 require。
						require.async("./client.market.js"),
					]))
					.then((parts) => {
						for (const part of parts) {
							if (part && typeof part.install === "function") {
								part.install(ctx, { bridge, state, projectWorkspaces, projectDialog });
							}
						}
					})
					.catch((e) => {
						const msg = String((e && e.message) || e);
						state.partErrors = Object.assign({}, state.partErrors, { "full-surface-parts": msg });
						if (!state.officialSessionRow) {
							state.sessionRowError = msg;
							notifySessionRowError();
						}
						// ★ 2026-10-29：不许静默（见 loadParts 里那段注释）—— full 形态这批含 workbenchNav/workspace/workspaces
						try { console.error("[vssaros] chunk 装载失败（full-surface-parts）：" + msg); } catch { /* 无 console */ }
					});
			}

			// ★ 2026-10-21（第五轮，用户指令「agent 定位成 Bot，不要让 agent 作为 preset 呈现」）：
			//   **hero 的模式槽由我们接管**（官方 `AgentPresetSeat` 的菜单 = roster 全量 ⇒ 22 个内置 agent
			//   与「标准模式/PTC 模式」并排 ⇒ 官方满足不了）⇒ 但这一格**必须连无桥环境也装**：
			//   dsh desktop / dsh 全窗**没有** `window.vssarosDsh` 桥 ⇒ 下面的 `if (!bridge …) return;`
			//   会把 PART_CHUNKS 整批挡掉 ⇒ 我们的接管在**用户最初报障的那个环境里根本不生效** ✗✗。
			//   ⇒ 模式选择器走**独立的一条装载路径**（不依赖桥、不依赖会话、不依赖 surface ✓）。
			//   ⚠ 它的数据与切换都走**官方 remote API**（`ctx.remote.agentPresets.list/select`）⇒ 无桥也能用 ✓。
			//   ⚠ 放在 PART_CHUNKS 之外 ⇒ 不会与有桥环境重复安装（两处都装会出现两枚 chip ✗）。
			//   ⚠ 守卫（check-chat-surface-chunks）把本清单与 PART_CHUNKS **并集**当"已接线"清单 ⇒
			//   新增/漏接都能被抓到 ✓（清单写成常量是为了让守卫能逐字比对，不靠正则猜 ✗）。
			// ⚠ `client.botEntry.js`（Bots 入口）**只在没有宿主桥时**注册（它自己 gate）——
			//   有桥时那行由 `client.agents.js` 提供（同名命令会 fail loud ⇒ 绝不能同时注册 ✗）。
			// ★ 2026-10-22：新增 `client.modelAccounts.js`（设置 → 模型：CodeBuddy 账号条 + 账号服务入口）——
			//   设置对话框在任何 surface 都能打开、且无桥环境（dsh desktop）正是主要使用场景 ⇒ 必须走这条独立装载路径 ✓。
			// ★ 2026-10-24（用户：「左下角的 tof 登录按钮为什么会触发官方的登录」）：`client.account.js`
			//   **必须无条件装载**。它原先只在 PART_CHUNKS（有 sessionId 才装）与 full 分支里 ⇒ 插件页
			//   （`/x/skills/?surface=editor`，无 sessionId ⇒ 走 BLANK_SESSION_PARTS）里压根没被 require
			//   ⇒ 左下角是**官方账号行**，点它就走 dsh 官方 DeepSeek 授权 ✗✗。
			//   它自己用 `state.accountInstalled` 防重复 + `chrome` 判据决定是否真的注册 ⇒ 无条件装载是安全的 ✓。
			// ★ 2026-11-03：`client.openInAppMenu.js` 必须无条件装载 —— 它往官方「更多打开方式」
		//   下拉注入 VsSaros 项。放 PART_CHUNKS 会在 desktop 主栏（surface=full）完全不装 ✗
		//   （真机探针：有 `.OMoRSG_chevron` 的页面 performance 里查不到 openInApp chunk）。
		// ★ 2026-12-08（用户报：aidemo.editor 等待审批时「工作区内修改」权限 chip 点击没反应）：
		//   根因 = 官方 @deepseek-ai/dsh-client-ui-approval 接管 conversation.composer（chain），
		//   官方 renderer 把输入条 fallback 设为 display:none ⇒ 权限 chip 在 DOM 里但 0×0、点不到。
		//   本仓 approval 卡以 priority 0 遮蔽官方卡，却只在 PART_CHUNKS（要求 bridge.surface === 'chat'）
		//   ⇒ Web GUI / desktop full 形态根本没装 ⇒ 官方卡独占 composer。改走无条件装载：
		//   client.approval.js 自带 state.approvalCard 幂等，注册在 ctx.slots.inject 里按会话生效 ✓。
		// 品牌行（client.brand.js）必须**无条件装载**：远程 web 打开的 dsh 原生 Web GUI 没有
		// window.vssarosDsh 桥，PART_CHUNKS（要求 surface=chat/full）根本走不到 ⇒ 官方 deepseek 品牌露出 ✗。
		// 与账号行同解：ALWAYS_CHUNKS + chunk 内「除纯聊天框以外都装」的 chrome 判据。
		const ALWAYS_CHUNKS = ["./client.interactionRecovery.js", "./client.submissionControls.js", "./client.promptTransport.js", "./client.conversationHeader.js", "./client.botEntry.js", "./client.modelAccounts.js", "./client.upgrade.js", "./client.appUpdate.js", "./client.account.js", "./client.channel.js", "./client.openInAppMenu.js", "./client.hideBridgePing.js", "./client.botHistory.js", "./client.dependencies.js", "./client.createProject.js", "./client.forgeMarkers.js", "./client.approval.js", "./client.brand.js"];
		// 账号是首屏常驻入口；走首批独立装载，不等 idle 或其它补充功能。
		const DEFERRED_ALWAYS_SET = new Set(["./client.modelAccounts.js", "./client.upgrade.js", "./client.appUpdate.js", "./client.channel.js", "./client.botHistory.js"]);
		const DEFERRED_CHUNKS = ALWAYS_CHUNKS.filter(p => DEFERRED_ALWAYS_SET.has(p));
			Promise.resolve().then(() => require.async("./client.promptTransport.js"))
				.then(async part => {
					await part.install(ctx, { bridge, state, projectWorkspaces, projectDialog });
					if (state.partErrors) { delete state.partErrors["client.promptTransport.js"]; }
				})
				.catch(error => {
					state.partErrors = Object.assign({}, state.partErrors, { "client.promptTransport.js": String(error?.message || error) });
					console.error("[vssaros] prompt transport failed to load", error);
				});
			Promise.resolve().then(() => require.async("./client.interactionRecovery.js"))
				.then(part => part.install(ctx, { bridge, state, projectWorkspaces, projectDialog }))
				.catch(error => {
					state.partErrors = Object.assign({}, state.partErrors, { "client.interactionRecovery.js": String(error?.message || error) });
					console.error("[vssaros] interaction recovery failed to load", error);
				});
			Promise.resolve().then(() => require.async("./client.submissionControls.js"))
				.then(part => part.install(ctx, { bridge, state, projectWorkspaces, projectDialog }))
				.catch(error => {
					state.partErrors = Object.assign({}, state.partErrors, { "client.submissionControls.js": String(error?.message || error) });
					console.error("[vssaros] submission controls failed to load", error);
				});
			async function installNativeTeamHeader(ctx) {
				const modules = ctx.get("modules"); if (!modules || typeof modules.activeRecords !== "function" || typeof modules.subscribeModules !== "function") { return; }
				const resolve = () => [...modules.activeRecords()].find(row => row.id === "@nanmicoder/dsh-agent-teams/client" || row.id === "@nanmicoder/dsh-agent-teams");
				const reader = async owner => { const response = await fetch("/plugins/dsh-agent-teams/state?session=" + encodeURIComponent(owner) + "&summary=1", { credentials: "same-origin", cache: "no-store" }); if (!response.ok) { throw new Error("团队目录刷新失败（" + response.status + "）。"); } const payload = await response.json(); if (!Array.isArray(payload.teams) || !payload.teams.every(team => team && typeof team.teamId === "string" && typeof team.captainSessionId === "string")) { throw new Error("团队目录响应无效。"); } return payload; };
				return ctx.effect(() => {
					const owner = ctx.sessions.list; let record, stop, unsubscribe;
					const sync = () => {
						const next = resolve(); if (next === record && stop) { return; } if (stop) { stop(); stop = undefined; } record = next;
						const access = record?.exports?.__teamHeaderActivity; if (typeof access !== "function") { return; }
						const activity = access(); if (!activity || typeof activity.getSnapshot !== "function" || typeof activity.subscribe !== "function") { return; }
						const current = () => { const snapshot = owner.getSnapshot() || {}; return "current" in snapshot ? snapshot.current : Object.values(snapshot.byId || {}).find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id; };
						stop = require("./client.teamNative.js").installNativeHeader(ctx, { current, activity, apply: record.exports.__teamHeaderApply, open: (...args) => record.exports.__teamHeaderOpen(...args), readProvider: reader }).stop;
					}; sync(); unsubscribe = modules.subscribeModules(sync);
					return () => { unsubscribe(); stop?.(); };
				}, "agent teams: native conversation selector");
			}
			const loadAlwaysChunk = (file) => Promise.resolve()
				.then(() => require.async(file))
				.then((part) => {
					if (part && typeof part.install === "function") {
						part.install(ctx, { bridge, state, projectWorkspaces, projectDialog });
					}
					if (file === "./client.teamHeader.js") {
						void installNativeTeamHeader(ctx);
					}
				})
				.catch((e) => {
					const msg = String((e && e.message) || e);
					state.partErrors = Object.assign({}, state.partErrors, { [file]: msg });
					try { console.error("[vssaros] chunk 装载失败：" + file + " — " + msg); } catch { /* 无 console */ }
					return null;
				});
			const FIRST_CHUNKS = ALWAYS_CHUNKS
				.filter(p => !DEFERRED_ALWAYS_SET.has(p))
				.filter(p => p !== "./client.promptTransport.js")
				.filter(p => p !== "./client.interactionRecovery.js")
				.filter(p => p !== "./client.submissionControls.js");
			// 第一批：立刻挂、彼此独立；下面的兜底 catch 保留（install 之外的意外 + 守卫口径）
			Promise.all(FIRST_CHUNKS.map(loadAlwaysChunk))
				.catch((e) => {
					const msg = String((e && e.message) || e);
					state.partErrors = Object.assign({}, state.partErrors, { "always-parts": msg });
					// ★ 2026-10-29：不许静默（见 loadParts 里那段注释）—— 这批是"无条件装载"的部件
					try { console.error("[vssaros] chunk 装载失败（always-parts）：" + msg); } catch { /* 无 console */ }
				});

			// ★ 2026-12-01：延迟批改成**独立链**（不再挂第一批的 Promise.all，第一批卡住也带不走它）；
			//   idle 等待另加硬兜底定时器 —— 后台/隐藏的 WebContentsView 里 requestIdleCallback 可能永不回调。
			Promise.resolve()
				.then(() => new Promise((resolve) => {
					let done = false;
					let timer = null;
					const finish = () => {
						if (done) { return; }
						done = true;
						if (timer !== null) { clearTimeout(timer); }
						resolve();
					};
					// 硬兜底：后台/隐藏视图里 requestIdleCallback 可能永不回调 ⇒ 1.2s 后无条件继续
					timer = setTimeout(finish, 1_200);
					try {
						const ric = typeof window !== "undefined" && typeof window.requestIdleCallback === "function"
							? window.requestIdleCallback.bind(window) : null;
						if (ric) { ric(finish, { timeout: 1_200 }); }
					} catch { /* 老宿主：靠硬兜底 */ }
				}))
				.then(() => Promise.all(DEFERRED_CHUNKS.map(loadAlwaysChunk)))
				.catch((e) => {
					const msg = String((e && e.message) || e);
					state.partErrors = Object.assign({}, state.partErrors, { "deferred-parts": msg });
					try { console.error("[vssaros] chunk 装载失败（deferred-parts）：" + msg); } catch { /* 无 console */ }
				});

			// 会话绑定对 chat / full 两种 surface **都生效**（2026-10-17 真机：full 弹窗停在 hero
			// 「Choose workspace to start」——绑定被早退挡在门外 ⇒ 弹窗既不显示跟随的会话，
			// 工作台条目的右侧栏页签也没有会话可挂载 ✗✗）。
			// ⚠ **换皮部件仍只在 chat 装**（见下方"皮肤部件"段前的 return）：full 保持官方整页形态，
			//   只借用绑定这段（openSession 轮询 + alignWorkspace + rebind 监听）✓。
			// ⚠ **不能**再要求 `bridge.sessionId` 非空：新会话首屏（还没选工作区 ⇒ 宿主 `cwdAtBind`
			//   为空 ⇒ 绑定参数里没有会话 id）会因此**一个皮肤部件都不装**，hero 上的官方工作区
			//   浮层就原样露出（2026-10-17 用户截图："与 mockup 不一致" —— 看到的是官方那条
			//   英文扁平根列表，而不是我们主从两栏的面板）。⇒ 空白会话先装"不依赖会话"的部件，
			//   其余等首次重绑（拿到真会话 id）后补装；见 BLANK_SESSION_PARTS。
			// ★ 2026-10-22（doc/workbench-refactor-plan.md §5 步骤 4）：IDE 编辑区的 `surface=workbench` 视图 ——
			//   页面是 dsh 客户端根路径，preload 把模块路由放在 `bridge.workbenchRoute`。这里只做一件事：
			//   等宿主 `desktopWorkbenches` 到场且该工作台已注册 ⇒ `open('vssaros/<module>')` 整页打开；
			//   **不装**会话绑定与任何换皮部件（这个视图不是聊天框）。
			//   ⚠ 宿主 / 工作台 10 秒内没到场（没装、被停用、客户端报错）⇒ 退回 `<route>?surface=editor`
			//     的 SSR 完整页 —— 宁可是旧界面，也不给用户一个空白的 dsh 外壳 ✗。
			if (bridge && bridge.surface === "workbench") {
				installWorkbenchSurface(ctx, bridge, state);
				return;
			}
			const surfaceAllowsUiParts = !bridge || bridge.surface === "chat" || bridge.surface === "full";
			if (!surfaceAllowsUiParts) {
				return;
			}

			// 新会话首屏（绑定参数里没有会话 id）也必须装的部件：
			//   · `client.workspace.js` —— hero 上官方那条扁平根列表必须被我们的主从两栏面板顶掉
			//   · `client.hero.js` / `client.welcome.js` —— 首屏换皮
			// 其余部件要会话事实（roster / 人格 / 待办…），等首次重绑拿到真会话 id 再补装一次。
			// ★ 2026-12-11：`client.brand.js` 已移到 ALWAYS_CHUNKS（无条件装载），空白会话屏、
			//   full / plugin-page / 无桥的远程 web 都覆盖 ⇒ 不再挂在这份 hero 清单里 ✓。
			// ★ 2026-10-27 补 `client.workspaces.js`（用户截图：窗口模式下侧栏工作区是**官方平铺列表**、
			//   没有多根单条目）：它注册 `sidebar.workspaces`（priority -10）遮蔽官方 WorkspaceBrowser，
			//   只读 workspaces/sessions 快照、**完全不依赖会话**。漏了它的后果正是本次报障 ——
			//   会话没建起来（空白会话屏）⇒ 多根侧栏整支不装 ⇒ 用户看到官方把多根摊平成一堆条目 ✗。
			//   而"没有会话"恰恰是用户最需要先看到工作区列表来选一个的时刻 ⇒ 必须在这里 ✓。
			// ★ 2026-11-10 补 `client.conversationViews.js`（用户截图：hero 下「编辑 Bot」右栏不弹设置页签，
			//   中栏反倒多出「Bot 配置 · X」并报「当前不可用：可能还在加载…或安装后还没重启 Harness」）：
			//   这个 chunk 的 factory 顶层登记 `vssaros-bot-config` / `vssaros-room-settings` 两个中栏组件，
			//   install() 里注册官方右栏「群设置 / Bot 设置」页签类型并挂 window.__vssarosOpenRightXxx。
			//   hero（bridge.sessionId 为空）只走 BLANK_SESSION_PARTS ⇒ 漏了它 ⇒ 两个承载面同时缺席。
			//   放进这里后 rebind() 的 PART_CHUNKS.filter(…BLANK_SESSION_PARTS…) 自动去重，不会重复 install ✓。
			const BLANK_SESSION_PARTS = ["./client.welcome.js", "./client.workbenchNav.js", "./client.sessionRow.js", "./client.workspaces.js", "./client.conversationViews.js", "./client.worktreeChip.js", "./client.supervisorBoard.js"];
			let restPartsInstalled = !!(bridge && bridge.sessionId);

			// ── 会话绑定（含方案 5.15 的重绑）─────────────────────────────────
			// openSession 需要客户端把会话载入 roster；轮询到出现会话标记为止。
			// 重绑（切 preset 换专属会话）走同一条轮询：换 currentSessionId 即可，
			// 标记元素按新 id 重新判定。同 id 重发是幂等 no-op（视图重载后宿主会重发）。
			let currentSessionId = bridge && bridge.sessionId;
			let idleTicks = 0;
			let lastAlignAt = 0;
			const ALIGN_RETRY_MS = 8000;
			/**
			 * `openWorkspace()` 的**超时**（2026-10-19）：该调用可能永不 settle，而它挂着时
			 * `navState.connecting` 一直有值 ⇒ 连接与导航双双早退 ⇒ 界面永久停在
			 * 「正在打开会话…（已等待 N 秒）」（用户 38 秒截图）。取值与重试节流同量级（8s）。
			 */
			const ALIGN_TIMEOUT_MS = 8000;
			/**
			 * ★★ 2026-10-22（用户报「操作工作台过程中，突然切换到了会话页面」）：
			 *   轮询的"已打开"判据原本只有 **DOM 标记**（`[data-sidebar-right-session="<sid>"]`）——
			 *   用户切到**工作台页**（`/x/<module>/`）或**另一条会话**时，那枚标记自然不在 DOM 里
			 *   ⇒ 循环判定"我的会话没打开" ⇒ 退避后 `uiWorkspace.openSession(sid)` ⇒ **把人拽回会话页** ✗✗✗
			 *   （而且 2026-10-18 起它"永不放弃"，降频后每 30s 仍会抢一次 ⇒ 用户感觉是**突然**被切走）。
			 *
			 *   不变量：**只有页面真的空白（还停在 hero）时才抢**。
			 *     · 在别的路由（`/x/...` 工作台）⇒ 不抢；
			 *     · 页面上已经渲染了任何会话（哪怕不是"我这条"）⇒ 不抢（用户是**主动**切过去的 ✓）。
			 *   需要"重新抢"的正当场景只有：首次打开、换绑（rebind）、用户点状态条「重试」。
			 */
			const onOtherRoute = () => {
				try {
					const p = String(location.pathname || "/");
					// dsh 的会话页是根路径（无 /session/<id> 深链）；`/x/<module>/` 是工作台/插件页
					return p !== "/" && p !== "";
				} catch { return false; }
			};
			const looksBlankPage = () => {
				try {
					// ★★ 2026-10-28（用户报「点击会话 item 没有打开对应会话」）：
					//   **不许**把 `[data-composer-card]` 当成"已经有会话在渲染"。
					//   hero（还没打开任何会话）**本身就带输入框** ⇒ 那一项恒为真 ⇒ 本函数恒返回 false
					//   ⇒ 主包轮询每轮都在下面 `!looksBlankPage()` 处早退 ⇒ **navigate 一次都不发**
					//   （真机自证：`attempts=0 / opened=false / heroVisible=true / composer=true`）
					//   ⇒ 会话永远停在 hero；用户从侧栏点会话也只走一次性的 openSession，失败就没人再试 ✗✗。
					//   判据只认"**会话真的在渲染**"的证据：右侧栏会话条目 / 消息流 / 消息锚点
					//   （`opened` 判定用的也是 `[data-sidebar-right-session]`，两者口径一致 ✓）。
					//   正在看的**空会话**也带 right-session 节点 ⇒ 仍然不会被打扰 ✓。
					return !document.querySelector("[data-sidebar-right-session]")
						&& !document.querySelector("[data-chat-flow]")
						&& !document.querySelector("[data-chat-anchor-key]");
				} catch { return true; }
			};
			/**
			 * ★★ 2026-10-23（用户报「主页显示过程中，page 突然被切换成了聊天输入框」）：
			 *   中栏显示的是**我们自己的工作台面板**（主页 / 工作台页签）时，聊天 DOM 本来就不在 ——
			 *   上面 `looksBlankPage()` 会把这种"设计上的空白"误判成"会话没打开" ⇒ 救援轮询调用
			 *   `uiWorkspace.openSession()` ⇒ 官方 `replaceMain(…, 'reveal')` 里那句 `selectPanel(null)`
			 *   ⇒ **把主页换回聊天** ✗✗（用户看到的正是"主页显示到一半突然变成聊天输入框"）。
			 *   判据用面板自己的根标记：`makeTabPanel` / `PageOpenPanel` 只在被显示时才挂载
			 *   ⇒ 它存在 == `activePanelId` 是我们的键（不依赖官方未公开的 panelInfo 观测接口 ✓）。
			 */
			const workbenchPanelActive = () => {
				try {
					return !!(document.querySelector("[data-vssaros-wb-tabs]")
						|| document.querySelector("[data-vssaros-wb-full]"));
				} catch { return false; }
			};
			/**
			 * ★★ 2026-10-17（`roster:0 / openRetries:240 / giveUps:1`、页面停在 hero 的真因）：
			 * 官方 `uiWorkspace.openSession()` 内部是 `replaceMain()` ⇒ `layout.beginNavigation()`，
			 * 也就是**一次导航**；而 `openWorkspace()` 的连接会被**后到的导航 abort 掉**
			 * （`openWorkspaceSession()`：`if (navigation.aborted) return;`）⇒ 工作区永远连不上 ⇒
			 * 该工作区的会话永远进不了 roster ⇒ `retain: unknown session` 死循环。
			 * ⇒ 顺序必须是「**先只连、连完再只导航**」，且**连接在飞时一个导航都不许发**。
			 * 闸门跨块共享（本文件的主包轮询 + `client.workbenchNav.js` 的救援都会连工作区；
			 * 各自维护 pending 等于互相 abort —— 这两个块历史上正好各踩过一次 ✗）。
			 */
			const navState = (window.__vssarosNav = window.__vssarosNav || { connecting: null, aligned: null });
			/** 上一次触发 `sessions.refreshList()`（拉会话 roster）的时间，见循环里的注释 ✓ */
			let lastRosterRefreshAt = 0;
			/** 会话列表拉取是否在途（防重入，见循环里的注释 ✓） */
			let rosterRefreshPending = false;
			/** 至少有一次列表拉取**成功返回**（登记闸门要靠它判断"Host 到底有没有这条会话"）。 */
			let rosterListed = false;
			/** 列表拉取失败过（失败时放开 create 兜底，见登记处注释）。 */
			let rosterListFailed = false;
			/** 快速入册（只读本会话投影 + 占位行，见 tick 里的注释）：在途 / 已试过。 */
			let fastListPending = false;
			let fastListDone = false;
			/** 本页的会话是否已用 `sessions.create({sessionId, workspaceId})` 登记进 roster（诊断用）。 */
			let registered = false;
			/** 实际发出过几次 create（诊断；**不再设上限**，见下方策略说明）。 */
			let registerTries = 0;
			let registerPending = false;
			let registerStartedAt = 0;
			let registerNextAt = 0;
			let registerErrors = 0;
			let registerToken = 0;
			const REGISTER_REISSUE_MS = 60000;
			// ★★★ 2026-10-18 真机取证（**本轮最关键的一条**）：弹窗页里连
			//   `fetch('/api/settings/describe')` 都 25s 不返回，而 debugger 通道读本地状态却正常，
			//   且 `loadEventEnd: 0`（load 事件从未触发）。⇒ 不是"业务逻辑卡住"，是**该页到 Host 的连接池
			//   被"永不返回的请求"占满**：我们自己的 create / refresh 超时后**不取消**（Promise 无 abort），
			//   旧请求仍占着 socket；再发新的 ⇒ 第 7 个请求开始全部排队，连 reload 的主文档都排队
			//   （所以"重载也救不回来"）。
			//   ⇒ 必须**熔断**：长请求（create / refresh）全局只允许一个在途；连续 **2 次**超时后**完全停止**
			//   发长请求（`longCallsBroken`），只保留本地轮询与 `openSession`（它们是本地判断 + Host 推送，
			//   不发长请求）。恢复靠用户点「重试」或执行「重启 Host」——状态条会把原因写清楚，不再静默重试。
			let longCallPending = false;
			let longCallStartedAt = 0;
			let longCallTimeouts = 0;
			const LONG_CALL_TIMEOUT_MS_DEFAULT = 45000;
			/** 超时时长；e2e 可经 `__vssarosConnectTuning.longCallTimeoutMs` 缩短，生产不设。 */
			const longCallTimeoutMs = () => {
				try {
					const t = window.__vssarosConnectTuning;
					return t && typeof t.longCallTimeoutMs === "number" ? t.longCallTimeoutMs : LONG_CALL_TIMEOUT_MS_DEFAULT;
				} catch { return LONG_CALL_TIMEOUT_MS_DEFAULT; }
			};
			const LONG_CALL_MAX_TIMEOUTS = 2;
			const longCallsBroken = () => longCallTimeouts >= LONG_CALL_MAX_TIMEOUTS;
			/** 长请求超时（不取消，只记账并熔断）—— 见上面注释。 */
			const noteLongCallTimeout = () => {
				longCallTimeouts += 1;
				state.longCallTimeouts = longCallTimeouts;
				if (longCallsBroken()) {
					state.longCallsBroken = true;
					state.longCallError = "连续 " + longCallTimeouts + " 次超时（连接池已饱和）";
				}
				longCallPending = false;
			};
			/** 长请求成功 ⇒ 熔断计数归零。 */
			const noteLongCallOk = () => {
				longCallTimeouts = 0;
				state.longCallTimeouts = 0;
				state.longCallsBroken = false;
				state.longCallError = null;
				longCallPending = false;
			};
			/**
			 * 任何"服务端有回应"（成功**或**明确拒绝）都说明连接通了 ⇒ 解除熔断、释放闸门。
			 * 迟到的成功同样适用：先前超时时我们只是放弃等待，真请求还在飞，它回来就该恢复 ✓。
			 */
			const maybeLongOk = () => noteLongCallOk();
			const REGISTER_ERROR_BACKOFF_MS = [5000, 15000, 30000, 60000];
			// ★★ 2026-10-19（真机自证：首启卡 46~91 秒、`registerTries:0` / `registerError:null` /
			//   `lastOpenError: sessions.retain: unknown session …`）：
			//   自登记是"让会话秒进 roster"的唯一快路径（一次 create 只要 ~55ms），但失败后退避会走到
			//   **60 秒**一档；而首启本来就要 Host 24s + 连接阶梯 17.7s —— 等真正就绪时正好落在长退避里
			//   ⇒ 看起来"一直打不开"✗。
			//   ⇒ **首启 60 秒内把退避压平到首档（5s）**：宁可多问几次（create 幂等、55ms），也不要错过窗口。
			const registerBackoff = () => {
				const early = Date.now() - bindStartedAt < 60000;
				const idx = early ? 0 : Math.min(Math.max(registerErrors, 1) - 1, REGISTER_ERROR_BACKOFF_MS.length - 1);
				return REGISTER_ERROR_BACKOFF_MS[idx];
			};
			/** 本次绑定开始等待的时刻（状态条的"已等待 N 秒"从这里算；换绑重置）。 */
			let bindStartedAt = Date.now();
			/** roster 里有没有这条会话（`retain` 放行的充要条件之一）。 */
			const rosterHas = (id) => {
				try {
					const l = ctx.sessions && ctx.sessions.list ? ctx.sessions.list.getSnapshot() : null;
					return !!(l && l.byId && l.byId[id]);
				} catch { return false; }
			};
			/** RPC 通道就绪：`workspaces` 快照非空即说明客户端已与 Host 建立连接。 */
			const rpcReadyEarly = () => {
				try {
					const w = typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
					const ws = w && w.list ? w.list.getSnapshot() : null;
					return !!(ws && Array.isArray(ws.items) && ws.items.length > 0);
				} catch { return false; }
			};
			/** 拉取退避（738 条列表本身慢；短周期重发会把上一次作废 ⇒ 必须逐次拉长） */
			const ROSTER_BACKOFF_MS = [8000, 30000, 60000, 120000];
			let rosterBackoffMs = ROSTER_BACKOFF_MS[0];
			let rosterAttempts = 0;
			/** 当前生效的退避：e2e 旋钮 `__vssarosConnectTuning.rosterBackoffMs` 优先（首发前后都生效），生产不设。 */
			const effectiveBackoff = () => {
				try {
					const t = window.__vssarosConnectTuning;
					if (t && typeof t.rosterBackoffMs === "number") { return t.rosterBackoffMs; }
				} catch { /* 忽略 */ }
				return rosterBackoffMs;
			};
			// ★★ 2026-10-20（用户问「载入历史会话为什么这么慢」）：**分段打点**。
			//   主进程的 `page surface` 自证会把 `window.__vssarosChatSurface` 的字段 dump 进日志
			//   ⇒ 这里记下的每个里程碑都会自动出现在 `state.timing` 里，不用再靠猜"6.5 秒花在哪"。
			//   口径：全部相对**页面导航起始**（`performance.now()`）的毫秒数。
			const BOOT_T0 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
			const sinceBoot = () => Math.round(((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now()) - BOOT_T0);
			const markTiming = (name) => {
				try {
					if (!state.timing) { state.timing = {}; }
					if (state.timing[name] === undefined) { state.timing[name] = sinceBoot(); }   // 只记首次
				} catch { /* 打点不许影响主流程 */ }
			};
			const mark = () => {
				if (document.body) {
					document.body.dataset.vssarosSessionId = currentSessionId;
				}
				markTiming("opened");
			};
			/**
			 * 连接事件账本（用户消息定位条那次之后新增，2026-10-20）。
			 *
			 * 为什么需要：真机实测「载入历史要 2 秒」时，`ready in 5459ms` / `retry #1…#5` 全是**主进程**
			 * 从页面 console 里抓的二手信息，而真正原因（connection generation 就绪握手）的细节在页面内部。
			 * 这里把关键转折点记成结构化数组（最多 40 条），由主进程 `page surface` 带出 ⇒
			 * 下次不用再靠猜"重试发生在会话就绪之前还是之后"。
			 */
			const connLog = [];
			const pushConnLog = (kind, extra) => {
				try {
					if (connLog.length >= 40) { connLog.shift(); }
					connLog.push(Object.assign({ kind, t: sinceBoot() }, extra || {}));
					state.connLog = connLog;
				} catch { /* 记账不许影响主流程 */ }
			};
			pushConnLog("boot");

			/**
			 * dsh 实时事件连接：记状态变化 + 收到 IDE 的「mux 可用」后跳过剩余退避（2026-10-20）。
			 *
			 * 背景（读 dsh 源码 + 真机日志）：Host 冷启后页面的连接会走 0.5/1/2/4/8 s 退避，约 13 s
			 * 才连上；原因是 mux 路由要等 `appReady` 才注册，比 IDE 判 ready 晚。这段时间里历史能看（走
			 * HTTP RPC），但流式输出 / 运行状态这类实时事件收不到。
			 * IDE 主进程探到路由可用后派发 `vssaros-dsh-mux-ready`；这里如果连接还没连上，就调官方
			 * `connection.reconnect()`（清零计数、跳过退避、立即重连）。已连上就什么都不做。
			 * 全程 try/catch：这条加速坏了也只是退回原来的退避，不影响聊天。
			 */
			try {
				const conn = typeof ctx.get === "function" ? ctx.get("connection") : undefined;
				const snapshot = () => {
					try { return conn && conn.state ? conn.state.getSnapshot() : undefined; } catch { return undefined; }
				};
				if (conn && conn.state && typeof conn.state.subscribe === "function") {
					let last = snapshot();
					pushConnLog("state", { s: String(last) });
					if (last === "connected") { markTiming("connected"); }
					conn.state.subscribe(() => {
						const s = snapshot();
						if (s === last) { return; }
						last = s;
						pushConnLog("state", { s: String(s) });
						if (s === "connected") { markTiming("connected"); }
					});
				}
				const onMuxReady = (detail) => {
					// 同一次通知会经两条路到达（DOM 事件 + window 标记，是同一个对象）⇒ 按对象去重；
					// 以后 Host 再重启会是新对象，照样处理。
					if (!detail || detail === state.lastMuxReady) { return; }
					state.lastMuxReady = detail;
					const s = snapshot();
					pushConnLog("mux-ready", { after: detail && typeof detail.afterReadyMs === "number" ? detail.afterReadyMs : null, s: String(s) });
					if (conn && typeof conn.reconnect === "function" && s !== "connected") {
						state.muxKicks = (state.muxKicks || 0) + 1;
						conn.reconnect();
						pushConnLog("kick", { from: String(s) });
					}
				};
				document.addEventListener("vssaros-dsh-mux-ready", (ev) => onMuxReady(ev && ev.detail));
				// 事件在本插件装好之前就派发过了 ⇒ 补读主进程留下的标记
				if (window.__vssarosMuxReady) { onMuxReady(window.__vssarosMuxReady); }
			} catch { /* 连接加速失败 ⇒ 退回官方退避 */ }
			const exposeRegisterError = () => {
				try {
					if (!document.body) { return; }
					const err = state.registerError;
					if (err) {
						document.body.dataset.vssarosRegisterError = String(err).slice(0, 500);
					} else {
						delete document.body.dataset.vssarosRegisterError;
					}
				} catch { /* 诊断位不能影响主流程 */ }
			};
			// ⚠ 2026-10-20：这里原来直接 `mark()` —— 而 `mark()` 的语义是「**会话已到屏**」，
			//   在模块加载瞬间调用会把 `timing.opened` 记成 **0ms**（真机日志一直是 `opened:0`），
			//   让人误以为"会话 0 毫秒就打开了"。这里只记一个真正的启动时刻，别污染 `opened`。
			markTiming("boot");

			// ★★ 2026-10-20（用户：「右侧缺少用户消息定位 UI，官方 dsh 里有」）：
			//   官方那条是 **轮次导航**：`nav` + 每条刻度一个 `button[data-index]`，
			//   `position:absolute; right:12px`、宽约 28px，点击 = 「加载并跳转到第 N 轮」。
			//   实测（同一 Host、只改视口）：1520px 可见 12 个刻度 / 900px 被 dsh 自己 `display:none`
			//   ⇒ 我们的聊天框普遍 600~900px，所以**一直看不见**。
			//   skin 里已有一条 CSS 覆盖（`nav:has(button[data-index])`），但那儿有两个不确定：
			//     ① `:has()` 在某些 Electron 版本不支持；② 可能被更高优先级的官方规则压住。
			//   ⇒ 再加一道**运行时兜底**（不依赖 CSS 选择器能力）：每秒找一次，找到就 inline 强制显示；
			//     并把"找没找到 / 几个刻度 / 多大"记进 `state.rail`（主进程 page surface 会带出来，
			//     下次能一眼分清"没渲染"还是"渲染了但被藏"）。
			/**
			 * 自研「轮次导航」（用户消息定位条）。
			 *
			 * 为什么必须自研：官方那条（`nav[aria-label="轮次导航"]` + `button[data-index]`）在
			 * **IDE 聊天视图的宽度下根本不渲染** —— 真机自证 `rail: { found: false }`，连节点都没有
			 * （不是被 `display:none` 藏起来，那样 CSS/JS 还能救）。而它在 1520px 的独立页面里是存在的
			 * ⇒ 官方按可用宽度决定"渲不渲染"，我们的聊天框普遍 600~900px，永远落在"不渲染"那侧。
			 *
			 * 做法（不碰官方任何东西，纯新增一个浮层）：
			 *   · 挂进 `[data-slot="conversation.view"]`（自带定位上下文），absolute 贴右缘；
			 *   · 锚点用官方已有的 `data-chat-turn`（回退 `data-chat-anchor-key`）—— 每轮一个刻度；
			 *   · 位置按**文档流比例**算（相对滚动容器的 rect），点击 `scrollIntoView` 滚到那一轮；
			 *   · 每 3 秒补一次刻度（新回合进来后自动增加），窗口 resize 也重排；
			 *   · 全程 try/catch：这个浮层坏掉也绝不影响聊天本身。
			 */
			const installLocalRail = (view) => {
				if (state.localRail) {
					return state.localRail;
				}
				// ⚠ 挂到 `document.body` + `position:fixed`，**不动官方 DOM 结构**。
				//   早先想挂进 `[data-slot="conversation.view"]` 并把它改成 relative —— 那会改变
				//   官方 absolute 子元素的定位上下文（可能把右栏/浮层挪位置），风险不可控 ✗。
				const rail = document.createElement("div");
				rail.className = "vs-local-rail";
				rail.title = "轮次导航：点击定位到某一轮";
				rail.style.cssText = "position:fixed;width:12px;z-index:2147483000;pointer-events:none;display:none;";
				const inner = document.createElement("div");
				inner.style.cssText = "position:relative;width:100%;height:100%;";
				rail.appendChild(inner);
				document.body.appendChild(rail);

				const repaint = () => {
					try {
						const scroller = document.querySelector("[data-conversation-scroll]");
						const viewEl = document.querySelector('[data-slot="conversation.view"]');
						if (!scroller || !viewEl || !inner.isConnected) {
							rail.style.display = "none";
							return;
						}
						// fixed 浮层跟随聊天视图的位置（不依赖父级定位上下文）
						const vr = viewEl.getBoundingClientRect();
						if (vr.width < 240 || vr.height < 160) {
							rail.style.display = "none";
							return;
						}
						rail.style.display = "block";
						rail.style.left = Math.round(vr.right - 18) + "px";
						rail.style.top = Math.round(vr.top + 8) + "px";
						rail.style.height = Math.round(vr.height - 16) + "px";
						const seen = {};
						const nodes = [];
						const all = scroller.querySelectorAll("[data-chat-turn],[data-chat-anchor-key]");
						for (const n of all) {
							const k = n.getAttribute("data-chat-turn") || n.getAttribute("data-chat-anchor-key");
							if (!k || seen[k]) {
								continue;
							}
							seen[k] = 1;
							nodes.push(n);
						}
						const scrollTop = scroller.scrollTop || 0;
						const total = scroller.scrollHeight || 1;
						const baseRect = scroller.getBoundingClientRect();
						const h = inner.clientHeight || 1;
						inner.textContent = "";
						nodes.forEach((node, i) => {
							// 相对滚动容器的文档流偏移（比 offsetTop 可靠：不受中间定位祖先影响）
							const relTop = node.getBoundingClientRect().top - baseRect.top + scrollTop;
							const btn = document.createElement("button");
							btn.type = "button";
							btn.title = "第 " + (i + 1) + " 轮";
							btn.style.cssText = "position:absolute;right:0;width:12px;height:3px;padding:0;border:0;"
								+ "border-radius:1px;cursor:pointer;pointer-events:auto;opacity:.45;background:#9a9a9a;";
							btn.style.top = Math.max(0, Math.min(h - 3, Math.round((relTop / total) * h))) + "px";
							btn.addEventListener("click", (e) => {
								e.stopPropagation();
								e.preventDefault();
								node.scrollIntoView({ block: "start", behavior: "smooth" });
							});
							btn.addEventListener("mouseenter", () => { btn.style.opacity = "1"; btn.style.height = "6px"; btn.style.background = "#3794ff"; });
							btn.addEventListener("mouseleave", () => { btn.style.opacity = ".45"; btn.style.height = "3px"; btn.style.background = "#9a9a9a"; });
							inner.appendChild(btn);
						});
						state.rail = { found: false, local: true, marks: nodes.length };
					} catch { /* 浮层自身不许影响主流程 */ }
				};
				const handle = { repaint };
				state.localRail = handle;
				repaint();
				setInterval(repaint, 3000);
				window.addEventListener("resize", repaint);
				return handle;
			};

			const enforceRail = () => {
				try {
					const nav = document.querySelector('[data-slot="conversation.view"] nav')
						|| document.querySelector('nav[aria-label="轮次导航"]');
					if (!nav) {
						state.rail = { found: false, local: !!state.localRail };
						const view = document.querySelector('[data-slot="conversation.view"]');
						if (view) { installLocalRail(view); }
						return;
					}
					if (getComputedStyle(nav).display === "none") {
						nav.style.setProperty("display", "block", "important");
					}
					const r = nav.getBoundingClientRect();
					state.rail = {
						found: true,
						marks: nav.querySelectorAll('button[data-index]').length,
						w: Math.round(r.width),
						h: Math.round(r.height),
					};
				} catch { /* 兜底与诊断都不许影响主流程 */ }
			};
			enforceRail();
			setInterval(enforceRail, 1000);

			// ── 连接状态条（2026-10-18）──────────────────────────────────────────────
			// 为什么要有：真机上会话没打开时页面停在官方 hero，输入框被官方 `inert` 禁用，**界面上没有任何
			// 提示**——用户只能对着一个点不动的输入框猜（"输入框无法输入"的主观体验就是这么来的）。
			// 现在：会话没打开超过 3 秒就在顶部给一条小状态条，写明**正在等什么**与**已等多久**；
			// 超过 60 秒再露出「重试」按钮（立即重置所有退避，马上重来一轮）。会话一打开就移除。
			// 纯 DOM、不依赖 dsh 的槽位（hero 在官方 inert 区域里，插槽不一定渲染）✓。
			// 阈值可被 `window.__vssarosConnectTuning` 覆盖——仅供 e2e 缩短等待，生产不设。
			const markAuthFailed = () => {
				if (state.authFailed) { return; }
				state.authFailed = true;
				try { console.warn("[vssaros] Host 返回 401：登录已失效（Host 已重启 ⇒ token 已换），页面需要重载"); } catch { /* 忽略 */ }
			};
			try {
				if (!window.__vssarosFetchPatched) {
					window.__vssarosFetchPatched = true;
					const origFetch = window.fetch;
					if (typeof origFetch === "function") {
						window.fetch = function (...args) {
							return origFetch.apply(this, args).then(res => {
								try { if (res && res.status === 401) { markAuthFailed(); } } catch { /* 忽略 */ }
								return res;
							});
						};
					}
				}
			} catch { /* 忽略：观察器失败绝不影响页面 */ }
			const STATUS_ID = "vssaros-connect-status";
			const tune = () => (typeof window !== "undefined" && window.__vssarosConnectTuning) || {};
			const removeStatus = () => {
				try { const e = document.getElementById(STATUS_ID); if (e) { e.remove(); } } catch { /* 忽略 */ }
			};
			const retryNow = () => {
				// ★ 401 ⇒ 唯一有效的动作是**重载**（重新用当前 URL/cookie 换 token）；
				//   旧实现只重置退避 ⇒ 对"token 失效"这种情形是死路（点多少次都没用）✗
				if (state.authFailed) {
					try { location.reload(); } catch { /* 忽略 */ }
					return;
				}
				// 重置**所有**退避/节流，让下一个 tick 立刻重来；在途的请求不取消（取消=重蹈互相覆盖的覆辙）。
				registerNextAt = 0; registerErrors = 0;
				if (Date.now() - registerStartedAt > 5000) { registerPending = false; }
				lastRosterRefreshAt = 0; rosterBackoffMs = ROSTER_BACKOFF_MS[0];
				lastAlignAt = 0; navState.aligned = null;
				idleTicks = 0;
				// 手动重试 = 用户明确要求再来一次 ⇒ 解除熔断（否则按钮是死的）
				longCallTimeouts = 0; longCallPending = false;
				state.longCallsBroken = false; state.longCallError = null; state.longCallTimeouts = 0;
				state.manualRetries = (state.manualRetries || 0) + 1;
			};
			const statusText = () => {
				// ★ 401 必须**先于** "重新连接" 说：这不是"慢"，是"token 换了，重连永远好不了" ✗
				if (state.authFailed) { return "Host 已重启（登录已失效）—— 请从 IDE 重新打开，或点「重试」重载"; }
				if (!rpcReadyEarly()) {
					return state.everReady
						? "正在重新连接 Host…"
						: "Host 正在启动（首次约 20–30 秒）";
				}
				// 熔断：连续超时 ⇒ 已停止再发请求（再发只会继续占满连接）。必须写明原因与出路。
				if (longCallsBroken()) { return "与 Host 的连接无响应，已暂停重试——请点「重试」，或执行命令「DSH: 重启 Host」"; }
				if (state.alignTimeouts) { return "工作区连接超时，正在重试"; }
				if (state.registerWaitingOwner) { return "等待工作区就绪…"; }
				if (registerPending) { return "正在登记会话…"; }
				if (rosterRefreshPending) { return "正在载入会话列表…"; }
				// ★ 2026-10-19：把**真实原因**说出来（从前只说"失败" ⇒ 用户和排查者都无从下手 ✗）。
				//   本仓纪律：可见文案必须描述真发生的事。错误可能很长 ⇒ 截断到一行能放下的长度，
				//   完整原文仍写进 `body.dataset.vssarosRegisterError`（取证用，见 mark()）。
				if (state.registerError) {
					const why = String(state.registerError).replace(/\s+/g, " ").trim().slice(0, 70);
					return "登记会话失败：" + why + "（稍后自动重试）";
				}
				return "正在打开会话…";
			};
			const renderStatus = () => {
				if (!document.body) { return; }
				exposeRegisterError();   // 每帧把真实原因同步到 dataset（清空时也删掉）
				if (rpcReadyEarly()) { state.everReady = true; markTiming("rpc"); }
				const waited = Math.round((Date.now() - bindStartedAt) / 1000);
				const showAfter = typeof tune().showAfterMs === "number" ? tune().showAfterMs : 3000;
				const retryAfter = typeof tune().retryAfterMs === "number" ? tune().retryAfterMs : 60000;
				state.connectWaitedSec = waited;
				if (Date.now() - bindStartedAt < showAfter) { return; }
				let el = document.getElementById(STATUS_ID);
				if (!el) {
					el = document.createElement("div");
					el.id = STATUS_ID;
					el.setAttribute("data-vssaros-connect", "1");
					el.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483000;display:flex;align-items:center;gap:10px;padding:6px 14px;border-radius:999px;font:12px/1.4 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:var(--dsw-alias-label-secondary,#d0d0d0);background:var(--dsw-alias-bg-layer-2,#2a2a2a);border:1px solid var(--dsw-alias-border-l2,#3a3a3a);box-shadow:0 2px 10px rgba(0,0,0,.35);pointer-events:none;white-space:nowrap;";
					const dot = document.createElement("span");
					dot.style.cssText = "width:6px;height:6px;border-radius:3px;background:var(--dsw-alias-brand-primary,#297aa0);flex:0 0 auto;";
					const text = document.createElement("span");
					text.setAttribute("data-k", "text");
					const btn = document.createElement("button");
					btn.setAttribute("data-k", "retry");
					btn.type = "button";
					btn.textContent = "重试";
					btn.style.cssText = "display:none;pointer-events:auto;cursor:pointer;padding:2px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#4a4a4a);background:transparent;color:inherit;font:inherit;";
					btn.addEventListener("click", (ev) => { ev.stopPropagation(); retryNow(); });
					el.append(dot, text, btn);
					document.body.appendChild(el);
				}
				const textEl = el.querySelector('[data-k="text"]');
				const btnEl = el.querySelector('[data-k="retry"]');
				if (textEl) { textEl.textContent = statusText() + "（已等待 " + waited + " 秒）"; }
				if (btnEl) { btnEl.style.display = (Date.now() - bindStartedAt) >= retryAfter ? "inline-block" : "none"; }
				state.connectStatus = textEl ? textEl.textContent : null;
			};
			const timer = setInterval(() => {
				const sid = currentSessionId;
				if (!sid) {
					return;
				}
				try {
					const l = ctx.sessions && ctx.sessions.list ? ctx.sessions.list.getSnapshot() : null;
					state.rosterSize = l && l.byId ? Object.keys(l.byId).length : 0;
				} catch { /* 诊断位不能影响主流程 */ }
				// ★ 2026-10-20（量化"载入历史为什么 5.4s"）：每 tick 记一次**用户可感知的里程碑**。
				//   实测 `timing` 只有 `{opened:0, parts:104}` —— 因为 `rpc`/`aligned` 的打点都在"快速路径"
				//   上被跳过（DOM 首帧就有会话节点 ⇒ opened 立刻 true ⇒ 不走 renderStatus/connectFor）✗。
				//   ⇒ 在 tick 里补三个**一定会经过**的点：
				//     · rpc        = RPC 首次可用
				//     · firstTurn  = 第一条消息节点出现（真正的"历史开始渲染"）
				//     · composer   = 输入框出现（用户的"能用"）
				//   `markTiming` 只记首次 ✓
				if (rpcReadyEarly()) { markTiming("rpc"); }
				// ⚠ 2026-10-20 实测：`[data-chat-turn]` 在 **IDE 里的聊天框**没匹配到（真机 timing 只有
				//   parts/composer，firstTurn 从未出现）⇒ 用三个官方钩子任一命中即算"历史开始渲染"：
				//   `data-chat-anchor-key` / `data-chat-flow` 是每条消息/过程组都有的更基础钩子。
				if (document.querySelector('[data-chat-turn]')
					|| document.querySelector('[data-chat-anchor-key]')
					|| document.querySelector('[data-chat-flow]')) {
					markTiming("firstTurn");
				}
				if (document.querySelector('[data-composer-card]')) { markTiming("composer"); }
				const opened = !!document.querySelector('[data-sidebar-right-session="' + sid + '"]');
				if (opened) {
					try {
						const snap = ctx.sessions && ctx.sessions.list ? ctx.sessions.list.getSnapshot() : null;
						const inRoster = !!(snap && snap.byId && snap.byId[sid]);
						state.staleOpen = !inRoster && state.registered !== true;
					} catch { state.staleOpen = null; }
					if (state.lastOpenError) { state.staleLastOpenError = state.lastOpenError; state.lastOpenError = null; }
					if (!state.opened || state.sessionId !== sid) {
						state.opened = true;
						state.sessionId = sid;
						mark();
						document.body.dataset.vssarosOpened = "true";
					}
					// 打开成功 ⇒ 清掉"当前错误"（历史留 `lastError`）：从前成功后不清，
					// 白屏诊断里就会报陈旧的 "inactive context"，把已恢复读成还坏着 ✗。
					if (state.error) { state.lastError = state.error; state.error = null; }
					idleTicks = 0;
					state.degraded = false;
					removeStatus();
					return;
				}
				state.opened = false;
				// ★ 2026-10-22：**不许抢用户的导航** —— 切到工作台页 / 已经在看别的会话 ⇒ 本轮什么都别做。
				//   （这一条就是"操作工作台时突然被切回会话页"的修复；详细口径见 `looksBlankPage` 的注释。）
				if (onOtherRoute() || workbenchPanelActive() || !looksBlankPage()) {
					// 任一成立就**不抢**：别的路由（工作台/插件页）/ 中栏是我们的工作台面板 / 页面上已经有会话在渲染
					state.leftForOtherView = onOtherRoute() ? "route" : (workbenchPanelActive() ? "workbench-panel" : "other-view");
					removeStatus();   // 别把待打开状态条留在别人的页面上
					return;
				}
				state.leftForOtherView = null;
				renderStatus();
				idleTicks += 1;
				// 降频线（默认 240 tick = 120s；e2e 可经 `__vssarosConnectTuning.degradeAfterTicks` 缩短，生产不设）
				const degradeAt = typeof tune().degradeAfterTicks === "number" ? tune().degradeAfterTicks : 240;
				if (idleTicks === degradeAt + 1) {
					state.openGiveUps = (state.openGiveUps || 0) + 1;
					state.degraded = true;
					state.attempts = 0;
				}
				if (idleTicks > degradeAt && idleTicks % 60 !== 0) {
					return;
				}
				state.attempts++;
				try {
					// ★★ 2026-10-17 真机定位（弹窗停在 hero、输入框禁用；自证读数 `openRetries:68 roster:0`）：
					//   官方 `openWorkspace` 是"**后来的导航取代前一个**"语义（navigation 服务
					//   `beginNavigation` 会 abort 上一次）⇒ 本循环每 500ms 调一次，
					//   等于每 500ms 自我取消一次 ⇒ 工作区永远开不完 ⇒ 会话永远进不了 roster ✗✗
					//   （chat 视图没暴露这个 bug，是因为它的会话早就在 roster 里了）。
					//   ⇒ 改成"进行中不重发 + 至少隔 8s 再试"，并**等它完成**再 openSession ✓。
					// ★★ 会话 roster 的**拉取**（2026-10-17 真机最后一环）：`sessions.list` 快照有
					//   `phase: 'pending' | 'ready'`，官方注释原话 —— "pending（还没有成功拉取过 ——
					//   items 为空**不等于**没有会话，而是**什么都没到**）"。拉取靠 `refreshList()`；
					//   官方是**侧栏 WorkspaceBrowser** 在挂载时触发的，而全窗里那个组件被我们替换掉了
					//   ⇒ 全窗页面永远 pending、roster 恒空 ⇒ openSession 恒 "unknown session" ✗✗
					//   ⇒ 这里自己触发（节流 5s，失败不刷屏）。
					const rosterSize = (() => {
						try {
							const l = ctx.sessions && ctx.sessions.list ? ctx.sessions.list.getSnapshot() : null;
							return l && l.byId ? Object.keys(l.byId).length : 0;
						} catch { return 0; }
					})();
					state.rosterSize = rosterSize;
					// ★★★ 2026-10-18 在线实测给出的最终方案：**不再等全量列表**，先把自己登记进 roster。
					//   事实链（全部真机/源码取证）：
					//   · `sessions.refresh()` 在 757 条会话上**单次 ~22s**（主窗口 chat 页 `refreshMs:22115`），
					//     弹窗是新页面，必须自己再付一次 ⇒ 用户盯着 hero 22 秒 + 我们的重试/重建又把它打断；
					//   · `retain()` 放行条件（`resolveTarget`）= `sessions.has(id)` **或** `summaries` 里有该 id；
					//   · `manager.create({ sessionId })` 契约原文：*on success merge into summaries immediately
					//     (no wait for the next refresh)*，且 `sessionId` 是 "an optional blank Session to reuse"
					//     ——弹窗的会话正是 IDE 刚 `session.start` 的空会话 ⇒ **完美契合** ✓。
					//   ⇒ 对"我要开的这条"直接 `create({ sessionId })`：秒级进 roster、秒级 `openSession`，
					//     全量 `refresh()` 退为后台补全（侧栏标题/其它会话要靠它，但不再阻塞进入会话）。
					//   重试策略见声明处（在途单发 / 60s 未返回可重发 / 失败退避 / 无总次数上限）；
					//   结果全部进自证（registerMs/registerError/registerTries/…）。
					const nowT = Date.now();
					// ★★ 2026-10-20（首屏实测：openSession 白等全量列表 1708ms；1791 条会话）：**快速入册**。
					//   `retain()` 的放行条件只是"summaries 里有这一行"（session-controller `resolveTarget`）。
					//   而 `session/projections({sessionId})` 只读这一条会话（实测 16ms），能拿到 blank / title /
					//   lastPromptAt ⇒ 用官方自己的 `recordMutation({ kind: "placeholder" })` 插一行占位就能立刻打开。
					//   为什么用 placeholder 而不是 upsert：官方 `applyMutation` 规定 placeholder 遇到**已存在**的行
					//   只补缺失的元数据、不覆盖 running/agentAvailable ⇒ 全量列表回来时以它为准，不会被占位行污染 ✓
					//   （列表在途时 mutation 会被缓存并在基线上重放，同一条规则保证安全 ✓）。
					//   只读、不建会话；任何一步不可用（老版本 / 方法缺失 / 投影失败）就回到原路（等全量列表）。
					if (rpcReadyEarly() && !rosterHas(sid) && !fastListPending && !fastListDone) {
						const svc = ctx.sessions;
						const manager = svc && svc.manager;
						let owner = null;
						try {
							const w = typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
							const items = (w && w.list ? w.list.getSnapshot().items : null) || [];
							owner = items.find((x) => x && Array.isArray(x.sessionIds) && x.sessionIds.indexOf(sid) >= 0) || null;
						} catch { owner = null; }
						if (owner && svc && typeof svc.refreshProjections === "function"
							&& manager && typeof manager.recordMutation === "function" && typeof manager.projectionValues === "function") {
							fastListPending = true;
							const t0 = Date.now();
							void Promise.resolve(svc.refreshProjections(sid)).then(() => {
								const vals = manager.projectionValues(sid);
								const meta = vals && vals.sessionListMetadata ? vals.sessionListMetadata : null;
								// 投影里什么都没有 ⇒ Host 上很可能没这条会话 ⇒ 别插假行，交给原路（列表 + 必要时 create）
								if (!vals || !meta) { state.fastListSkipped = "no projections"; return; }
								if (!rosterHas(sid)) {
									manager.recordMutation({
										kind: "placeholder",
										summary: {
											sessionId: sid,
											agentAvailable: true,
											running: false,
											blank: meta.blank !== false,
											updatedAt: typeof meta.lastPromptAt === "number" ? meta.lastPromptAt : Date.now(),
											cwd: owner.path,
										},
									});
								}
								state.fastListMs = Date.now() - t0;
								state.fastListed = rosterHas(sid);
								pushConnLog("fast-list", { ms: state.fastListMs, has: state.fastListed });
								if (state.fastListed && currentSessionId === sid) {
									connectFor(sid);
									navigate(sid);
								}
							}).catch((e) => {
								state.fastListError = String((e && e.message) || e);
							}).then(() => {
								fastListPending = false;
								fastListDone = true;   // 每个会话只试一次；失败就走原路
							});
						}
					}
					if (rpcReadyEarly() && !rosterHas(sid) && (rosterListed || rosterListFailed) && !longCallsBroken() && !longCallPending
						&& nowT >= registerNextAt
						&& (!registerPending || nowT - registerStartedAt > REGISTER_REISSUE_MS)) {
						try {
							const svc = ctx.sessions;
							// ⚠ **必须带归属信息**：2026-10-18 实测只传 `{ sessionId }` 被 Host 拒绝 ——
							//   `session/conflict: session "…" belongs to "<工作区>", not "C:\Users\<用户>"`
							//   （Host 校验"会话 id ↔ 工作目录"归属，缺省时用进程 cwd 当目标 ⇒ 对不上）。
							//   ⇒ 从 `workspaces` 快照找**拥有这条会话**的工作区，传它的 `workspaceId`。
							let ownerWorkspaceId;
							try {
								const w = typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
								const items = (w && w.list ? w.list.getSnapshot().items : null) || [];
								const owner = items.find((x) => x && Array.isArray(x.sessionIds) && x.sessionIds.indexOf(sid) >= 0);
								ownerWorkspaceId = owner ? owner.workspaceId : undefined;
								state.registerOwner = ownerWorkspaceId || null;
							} catch { /* 取不到归属就不传 */ }
							if (!ownerWorkspaceId) {
								// 工作区快照里还没有这条会话（刚 session.start 的会话可能晚到）⇒ 本轮不发，下轮再来
								state.registerWaitingOwner = true;
							} else if (svc && typeof svc.create === "function") {
								state.registerWaitingOwner = false;
								const token = ++registerToken;
								registerPending = true;
								registerStartedAt = nowT;
								longCallPending = true;
								longCallStartedAt = nowT;
								registerTries += 1;
								state.registerTries = registerTries;
								// 超时只记账（真正的请求无法取消）；到期未完 ⇒ 计一次超时并放开闸门，
								// 连续 2 次后 `longCallsBroken()` 让后续**不再发**长请求 ✓
								const regTimer = setTimeout(() => {
									if (registerPending) {
										registerPending = false;
										noteLongCallTimeout();
									}
								}, longCallTimeoutMs());
								void Promise.resolve(svc.create({ sessionId: sid, workspaceId: ownerWorkspaceId })).then((res) => {
									clearTimeout(regTimer);
									state.registerMs = Date.now() - nowT;
									state.registerResult = (() => { try { return JSON.stringify(res).slice(0, 120); } catch { return String(res); } })();
									// Host 返回的 id 与请求的不同 ⇒ 它**另铸了一条空会话**（见登记闸门处的注释）。
									//   新闸门下不该再发生；万一发生，把它记下来，别再静默造垃圾。
									try {
										const got = res && typeof res === "object" ? (res.sessionId || (res.value && res.value.sessionId)) : undefined;
										if (got && got !== sid) {
											state.registerMinted = (state.registerMinted || 0) + 1;
											state.registerMintedId = got;
											pushConnLog("minted", { got: String(got).slice(-12) });
										}
									} catch { /* 诊断失败无所谓 */ }
									if (token === registerToken) { registerPending = false; }
									maybeLongOk();
									if (rosterHas(sid)) {
										registered = true; state.registered = true; state.registerError = null; registerErrors = 0;
									} else if (token === registerToken) {
										// 返回了，但 roster 里仍没有 ⇒ 按失败处理（退避后再来）
										registerErrors += 1;
										registerNextAt = Date.now() + registerBackoff();
									}
								}).catch((e) => {
									clearTimeout(regTimer);
									state.registerMs = Date.now() - nowT;
									state.registerError = String((e && e.message) || e);
									// 明确的拒绝（如 session/conflict）也是"有回应"——说明连接是通的，不算熔断超时
									maybeLongOk();
									if (token === registerToken) {
										registerPending = false;
										registerErrors += 1;
										registerNextAt = Date.now() + registerBackoff();
									}
								});
							} else {
								state.registerError = "ctx.sessions.create 不存在";
								registerNextAt = Number.MAX_SAFE_INTEGER;
							}
						} catch (e) { state.registerError = String((e && e.message) || e); }
					}
					// 拉到之后把退避归零（下一次若又空，从 8s 重新开始 ✓）
					// ⚠ 2026-10-18 修：条件曾是 `rosterSize > 0`——弹窗里 roster 常有**别的**会话（主窗口那条），
					//   于是"非空"恒成立，每个 tick 都把退避重置回 8s、`rosterAttempts` 清零 ⇒ 退避序列永远走不下去
					//   （e2e 里表现为第二次 refresh 发不出去；生产里表现为"永远 8s 一发"）。
					//   正确的“拉到了”= **本会话**已在 roster。
					if (rosterHas(sid) && rosterAttempts > 0) { rosterAttempts = 0; rosterBackoffMs = ROSTER_BACKOFF_MS[0]; }
					const rpcReady = (() => {
						try {
							const w = typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
							const ws = w && w.list ? w.list.getSnapshot() : null;
							return !!(ws && Array.isArray(ws.items) && ws.items.length > 0);
						} catch { return false; }
					})();
					if (!rosterHas(sid) && rpcReady && !rosterRefreshPending && !longCallsBroken() && !longCallPending
						&& Date.now() - lastRosterRefreshAt > effectiveBackoff()) {
						lastRosterRefreshAt = Date.now();
						try {
							// ⚠ 服务面上的方法名是 **refresh()**（内部才调 manager.refreshList()）——
							const svc = ctx.sessions;
							const fn = svc && (typeof svc.refresh === "function" ? svc.refresh
								: typeof svc.refreshList === "function" ? svc.refreshList : null);
							if (fn) {
								state.rosterRefreshVia = fn === svc.refresh ? "refresh" : "refreshList";
								// ★★ 防重入（2026-10-17 第二轮真机：`rosterVia=refresh` 但 `rosterAfter=null`、
								//   roster 恒 0 ⇒ 拉取**没完成**）。慢拉取（>5s）会被下一次调用覆盖 ⇒
								//   永远等不到结果，和 `openWorkspace` 自我取消是同一类坑 ✗。
								//   ⇒ 进行中不再发；完成后才允许下一次。
								rosterRefreshPending = true;
								state.rosterRefreshing = true;
								longCallPending = true;
								longCallStartedAt = Date.now();
								rosterAttempts += 1;
								rosterBackoffMs = ROSTER_BACKOFF_MS[Math.min(rosterAttempts, ROSTER_BACKOFF_MS.length - 1)];
								state.rosterAttempts = rosterAttempts;
								const settle = () => {
									rosterRefreshPending = false;
									state.rosterRefreshing = false;
								};
								const timer = setTimeout(() => {
									if (rosterRefreshPending) {
										settle();
										state.rosterRefreshTimeouts = (state.rosterRefreshTimeouts || 0) + 1;
										rosterListFailed = true;   // 超时 ⇒ 放开 create 兜底（见登记处注释）
										noteLongCallTimeout();
									}
								}, longCallTimeoutMs());
								const refreshStartedAt = Date.now();
								void Promise.resolve(fn.call(svc)).then(() => {
									const l = svc.list ? svc.list.getSnapshot() : null;
									state.rosterHasList = !!l;
									state.rosterState = l ? l.state : null;
									state.rosterPhase = l ? l.phase : null;
									state.rosterSizeAfterRefresh = l && l.byId ? Object.keys(l.byId).length : null;
									state.rosterRefreshMs = Date.now() - refreshStartedAt;
									rosterListed = true;
									state.rosterListed = true;
									pushConnLog("roster", { ms: state.rosterRefreshMs, has: rosterHas(sid) });
									maybeLongOk();
								}).catch((e) => {
									state.rosterRefreshError = String((e && e.message) || e);
									rosterListFailed = true;
									maybeLongOk();
								}).then(() => {
									clearTimeout(timer);
									settle();
									try {
										if (rosterHas(sid) && currentSessionId === sid) {
											connectFor(sid);
											navigate(sid);
										}
									} catch { /* 下一拍还会再来 */ }
								});
							} else {
								state.rosterRefreshError = "no refresh method on ctx.sessions";
							}
						} catch (e) { rosterRefreshPending = false; state.rosterRefreshError = String((e && e.message) || e); }
					}
					// ★ 见 navState 注释：先只连（成功前不导航），连上之后才导航。
					connectFor(sid);
					navigate(sid);
				} catch (e) {
					// `openSession` 在客户端会话 roster 尚未载入该会话时会抛（实测
					// `sessions.retain: unknown session <id>`）——这是**本轮询预期内的瞬时状态**
					// （轮询本身就是为等 roster 就绪而存在），不能写进 state.error：那是"插件出错"
					// 的信号，被它污染后界面自检与 e2e 都会误报。单独记重试次数。
					const msg = String((e && e.message) || e);
					if (/unknown session/i.test(msg)) {
						state.openRetries = (state.openRetries || 0) + 1;
						// 长时间不认这个会话 ⇒ 可能是"连上的其实是别的工作区"（换绑/多根场景）：
						// 每 60 次（约 30s）放开一次对齐闸门，让 connectFor 重连（它自带 8s 节流 ✓）。
						if ((state.openRetries || 0) % 60 === 0) { navState.aligned = null; }
					} else {
						state.error = msg;
						state.lastOpenError = msg;
					}
				}
			}, 500);
			window.addEventListener("pagehide", () => clearInterval(timer));

			/**
			 * 找"拥有该会话的工作区"（= VsSaros 当前工作区），只记账、不导航。
			 *
			 * 历史：这里原本会先 `uiWorkspace.openWorkspace()` 把页面的工作区选择对齐过去
			 * （当时实测选择器会落在别的工作区上）。2026-10-20 读官方源码确认：那个调用会让 Host
			 * **新建一条空会话**（详见函数体里的注释），而且官方的"当前工作区"本来就由选中会话推出 ⇒
			 * 现在只要 openSession(sid)，工作区自然正确。保留本函数是为了不动 connectFor 的闸门结构。
			 */
			const alignWorkspace = (sid) => {
				try {
					const workspaces = typeof ctx.get === "function" ? ctx.get("workspaces") : undefined;
					const snapshot = workspaces && workspaces.list ? workspaces.list.getSnapshot() : null;
					const items = (snapshot && snapshot.items) || [];
					const owner = items.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.indexOf(sid) >= 0);
					if (owner) {
						state.workspace = owner.workspaceId;
						// ★★ 2026-10-20（今天 60 个新会话目录里 52 个是空会话 —— 主要就是这里造的）：
						//   **不再调 `ctx.uiWorkspace.openWorkspace()`**。官方实现（dsh-client-ui-workspace）是
						//     openWorkspaceSession(id) → connectBlank(id, undefined) → sessions.create({ workspaceId })
						//   ⇒ **每调一次就让 Host 新建一条空会话**，再把页面导航过去；随后我们的 openSession
						//   又导航回本会话 —— 那条空会话就永久留在列表里 ✗（复现：调用报错原文
						//   `session create failed: … session/create failed`）。
						//   而"当前工作区"在官方里本来就是**由选中的会话推出来的**（ui-workspace
						//   `startSession`：`workspace.items.find(item => item.sessionIds.includes(current))`；
						//   ui-conversation 同理）⇒ 只要 openSession(sid)，工作区自然就对了，无需先"对齐"。
						//   这里只记下归属并立即放行（仍返回 Promise，保持调用方 connectFor 的闸门语义不变）。
						return Promise.resolve();
					}
				} catch (e) {
					state.workspaceError = String((e && e.message) || e);
				}
				return undefined;
			};

			/**
			 * 连接闸门（**唯一**的发起点）：只在"未连上 + 没有连接在飞 + 过了节流"时发一次
			 * `openWorkspace()`，成功后才把 `navState.aligned` 置真。
			 * ⚠ 一旦 aligned 就不再发连接 —— 重发等于把当前已连好的工作区再导航一次，
			 *   已开着的会话会被打断（官方语义：后来的导航取代前一个）。
			 */
			const connectFor = (sid) => {
				if (navState.connecting || navState.aligned) { return; }
				if (Date.now() - lastAlignAt <= ALIGN_RETRY_MS) { return; }
				lastAlignAt = Date.now();
				const p = alignWorkspace(sid);
				if (!p || typeof p.then !== "function") { return; }
				navState.connecting = p;
				// ★★ 2026-10-19（用户截图「正在打开会话…（已等待 38 秒）」+ 代码路径定位）：
				//   `openWorkspace()` 可能**永不 settle**（Host 侧挂住 / 连接池占满）。
				//   从前 `navState.connecting` 会一直有值 ⇒
				//     · `connectFor()` 每轮早退（不再发连接）
				//     · `navigate()` 也每轮早退（连接在飞时不许导航）
				//   ⇒ 界面永远停在「正在打开会话…」，**没有超时、没有重试、没有熔断** ✗✗
				//   这里加超时：到期清闸门并记账，下一轮自然重发（仍受 ALIGN_RETRY_MS 节流）。
				let settled = false;
				const timer = setTimeout(() => {
					if (settled) { return; }
					settled = true;
					navState.connecting = null;
					state.alignTimeouts = (state.alignTimeouts || 0) + 1;
					state.lastAlignError = "openWorkspace 超时（" + ALIGN_TIMEOUT_MS + "ms 未返回）";
				}, ALIGN_TIMEOUT_MS);
				void Promise.resolve(p).then(
					() => {
						if (settled) { return; }
						settled = true; clearTimeout(timer);
						navState.connecting = null; navState.aligned = true;
						state.alignTimeouts = 0; state.lastAlignError = null;
						markTiming("aligned");   // 工作区对齐完成（此后才允许 openSession）
					},
					() => {
						if (settled) { return; }
						settled = true; clearTimeout(timer);
						navState.connecting = null;
					},
				);
			};

			/**
			 * 导航（选择会话）。**连接在飞时一律不发**：`openSession` 内部是 `beginNavigation()`，
			 * 发一次就会把 `connectFor` 正在进行的连接 abort 掉（roster 永远填不满的根因）。
			 */
			const navigate = (sid) => {
				if (navState.connecting) { return; }
				const onRejected = (e) => {
					const msg = String((e && e.message) || e || "");
					if (!msg) { return; }
					if (/unknown session/i.test(msg) || /is released/i.test(msg)) {
						state.openRetries = (state.openRetries || 0) + 1;
						state.lastOpenError = msg;
						if (/unknown session/i.test(msg)) {
							rosterBackoffMs = ROSTER_BACKOFF_MS[0];
							rosterAttempts = 0;
							lastRosterRefreshAt = 0;
							registerNextAt = 0;
						}
						if (/is released/i.test(msg)) {
							const nowR = Date.now();
							if (nowR - (state.lastRetainAt || 0) > 2000) {
								state.lastRetainAt = nowR;
								try {
									const svc = ctx.sessions;
									if (svc && typeof svc.retain === "function") {
										state.retainTries = (state.retainTries || 0) + 1;
										void Promise.resolve(svc.retain(sid)).catch(() => undefined);
									}
								} catch { /* 下一轮还会再试 */ }
							}
						}
					} else {
						state.lastOpenError = msg;
					}
				};
				try {
					const r = ctx.uiWorkspace.openSession(sid);
					if (r && typeof r.then === "function") { r.then(undefined, onRejected); }
				} catch (e) { onRejected(e); }
				state.openCalls = (state.openCalls || 0) + 1;
				if (state.openCalls <= 3) { pushConnLog("open", { at: Date.now(), sid: sid.slice(-10) }); }
			};

			// 重绑事件（宿主 → preload → DOM）：切到另一个 preset 的专属会话。
			const rebind = (sid) => {
				if (!sid || (sid === currentSessionId && state.opened)) {
					return;
				}
				currentSessionId = sid;
				state.sessionId = sid;
				state.rebinds++;
				idleTicks = 0;
				state.degraded = false;
				// 换绑 = 全新的一次等待：登记状态/退避/计时全部归零，并让在途的旧 create 作废（token 递增）
				registerToken += 1; registerPending = false; registerNextAt = 0; registerErrors = 0;
				registered = false; state.registered = false; state.registerError = null; state.registerWaitingOwner = false;
				rosterListed = false; rosterListFailed = false; lastRosterRefreshAt = 0;
				fastListPending = false; fastListDone = false;
				bindStartedAt = Date.now();
				removeStatus();
				mark();
				// 空白会话首屏只装了不依赖会话的部件 ⇒ 首次拿到真会话 id 时把剩下的补齐（一次）。
				// ⚠ 只在 chat 形态补装：full 形态走到这里时 loadParts 尚未定义（TDZ），
				//   且 full 本来也不装换皮部件（2026-10-17 绑定提升后必须守这条 ✗）。
				if (!restPartsInstalled && bridge && bridge.surface === "chat") {
					restPartsInstalled = true;
					void loadParts(PART_CHUNKS.filter((f) => BLANK_SESSION_PARTS.indexOf(f) < 0)).then(() => markTiming("parts"));
				}
				try {
					// 换绑 ⇒ 会话可能落在另一个工作区：放开对齐闸门，允许重新连一次
					//（连接在飞时 connectFor 会自己跳过，不会并发把彼此 abort ✓）。
					navState.aligned = null;
					connectFor(sid);
					navigate(sid);
				} catch (err) {
					const msg = String((err && err.message) || err);
					// 同上：roster 未就绪的瞬时失败不算插件错误。
					if (/unknown session/i.test(msg)) {
						state.openRetries = (state.openRetries || 0) + 1;
					} else {
						state.error = msg;
					}
				}
			};
			document.addEventListener("vssaros-dsh-rebind", (e) => {
				const sid = e && e.detail && typeof e.detail.sessionId === "string" ? e.detail.sessionId : null;
				rebind(sid);
			});


			// ── 以下全部只在聊天框 surface 生效：full（官方整页）只借用上面的会话绑定 ──
			// （工作台导航 / 多根工作区侧栏等在 full 形态由**顶部那个 full-only 分支**装载；
			//   两个分支现在**互斥**（chat 走这里、full 走那边）⇒ 同一个 chunk 不会被装两遍 ✓
			//   —— 2026-10-21 真机：重叠过一次 ⇒ keyed 槽重复注册 ⇒ 中栏工作台面板全没注册 ✗）。
			if (bridge && bridge.surface !== "chat") {
				return;
			}

			// 皮肤部件：并行取回各自 chunk，再逐个安装。
			// shell.sessionId 是初始绑定（启动参数）；运行期的当前会话读 state.sessionId。
			const shell = {
				bridge, state, projectWorkspaces, projectDialog, sessionId: bridge && bridge.sessionId, mark, rebind,
				// ★ 2026-10-30：**唯一**分流开关 —— true = IDE 聊天框（把交互改道 IDE）；
				//   false = desktop 窗口 / full 整页（一切交回 dsh 官方，我们不接管）。
				//   消费方：client.tools.js / client.fileCards.js / client.cardActions.js /
				//   client.openInApp.js / client.subagents.js（各自在 install 开头早退）。
				ide: isIdeChatView,
				// 菜单尺寸夹到页面视口（= WebContentsView 矩形）；见 fitMenuSize。
				// ⚠ 传 `anchor`（触发器 rect 的投影）才能按"菜单从哪儿开始"算 —— 只按整页高算的菜单
				//   底部会落到视口外且滚不到 ✗（2026-10-16 用户报障）。拿不到 rect 就不传（退回旧口径 ✓）。
				fitMenu: (anchor) => fitMenuSize(typeof window === "undefined" ? null : { width: window.innerWidth, height: window.innerHeight }, anchor),
				// 菜单互斥协调器；见 createMenuCoordinator。
				menus: createMenuCoordinator(),
			};
			// 部件在 apply 之外异步装载，**apply 必须保持同步**：fiber 的注入服务在 apply 返回后才就绪，
			// 在 apply 里 await 会把整段皮肤卡在非活跃期（实测写成 async apply → ctx.uiWorkspace 等
			// 一律报 "inactive context"，且 apply 的 promise 悬挂会让插件一直不激活）。
			// 装载失败只记 partErrors，不影响聊天本身。
			/**
			 * 会话行 chunk 失败时不能停在「正在加载官方会话行…」：那行占位只在 install 派事件时消失，
			 * 而失败的 chunk 永远不会派。⇒ 把错误写进 state 并广播，让工作区侧栏立刻切到本地兜底行；
			 * state.sessionRowRetry 给用户一次「重试装载」的机会（require.async 成功即 install → 派 ready 事件）。
			 */
		const notifySessionRowError = () => {
			try { window.dispatchEvent(new window.Event("vssaros-official-session-row-error")); } catch { /* 无 window.Event ⇒ 下次渲染也读 state */ }
		};
		state.sessionRowRetry = async () => {
			if (state.officialSessionRow) { return; }
			try {
				const part = await require.async("./client.sessionRow.js");
				if (part && typeof part.install === "function") { part.install(ctx, shell); }
				delete state.sessionRowError;
				if (state.partErrors) { delete state.partErrors["./client.sessionRow.js"]; }
			} catch (e) {
				state.sessionRowError = String((e && e.message) || e);
				notifySessionRowError();
			}
		};
		const loadParts = (files) => Promise.all(files.map((file) => Promise.resolve()
				.then(() => require.async(file))
				.then((part) => {
					return part;
				})
				.catch((e) => {
					const msg = String((e && e.message) || e);
					state.partErrors = Object.assign({}, state.partErrors, { [file]: msg });
					if (file === "./client.sessionRow.js") {
						state.sessionRowError = msg;
						notifySessionRowError();
					}
					// ★★ 2026-10-29（真机：桌面窗口侧栏「🏠 主页」那一行消失，而**日志里一条线索都没有**）：
					//   chunk 装载失败原来**只写 state.partErrors**（页面内部字段）⇒ 既不 console、也不进宿主自证
					//   ⇒ 表现就是"某个部件悄悄不装、日志干干净净"✗✗（`client.workbenchNav.js` 就是这条路上的一员）。
					//   ⇒ 现在**必须打出来**：宿主会把 `page console(error)` 镜像进 main.log ✓
					try { console.error("[vssaros] chunk 装载失败：" + file + " — " + msg); } catch { /* 无 console */ }
					return null;
				})))
				.then((parts) => {
					for (const part of parts) {
						if (part && typeof part.install === "function") {
							try {
								part.install(ctx, shell);
							} catch (e) {
								state.error = String((e && e.message) || e);
							}
						}
					}
				});
			void loadParts(bridge && bridge.sessionId ? PART_CHUNKS : BLANK_SESSION_PARTS).then(() => markTiming("parts"));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		// 仅测试用：菜单视口适配 / 互斥协调器的纯逻辑（插件装载只读 apply/inject/name）。
		exports.__test = { fitMenuSize, createMenuCoordinator, createProjectWorkspacesSource };
		return module.exports;
	}
});
