# 聊天正文生图结果移植方案

**目标：**复现上游最重要的行为：生图成功后，图片作为聊天正文中的独立结果出现，不必展开工具过程。

**架构：**保留现有 LightAI、审批、图片下载和宿主附件链路。只在 `vssaros-images-gen` 客户端增加「结果事件 → 聊天节点」的投影，继续复用现有预览、GIF 与会话作品界面。

**技术栈：**项目现有 JS/React 插件、DSH 0.2.3-alpha.4 `uiConversation`、官方 keyed slot、esbuild 与 Node 测试。

## 证据与差异

以上游 [v0.12.7 固定提交](https://github.com/shanliuling/dsh-image-gen/tree/bc40b00ba717c604a807e70260008f461ddb2c77) 为基准；核对了当前 HEAD 的核心节点及图卡源码，内容一致。本地基线是工作区 `vssaros-images-gen` 0.3.2。以下是源码对照，不是两边真机像素比对。

| 维度 | 上游 | 本项目 |
| --- | --- | --- |
| 消息位置 | [正文结果节点](https://github.com/shanliuling/dsh-image-gen/blob/bc40b00ba717c604a807e70260008f461ddb2c77/src/client/image-result-node.ts#L75-L145)：普通 `tool/result` 和 PTC `tool/ptc-dispatch` 独立投影，按事件顺序插入正文；支持正文投影时，工具视图不再重复画大图。 | [工具结果视图](../../dsh-plugins/vssaros-images-gen/src/client.js#L185-L226) 挂 `tool.call.toolview`，图片仍属于工具过程；[作品页](../../dsh-plugins/vssaros-images-gen/src/client.js#L438-L452) 另有本会话入口，并非正文。 |
| 基本图卡 | [上游图卡](https://github.com/shanliuling/dsh-image-gen/blob/bc40b00ba717c604a807e70260008f461ddb2c77/src/client/image-result-view.tsx#L292-L510) 支持打开大图、下载、复制，并视条件提供打开已保存文件与版本切换。 | [附件预览](../../dsh-plugins/vssaros-images-gen/src/client.js#L135-L185) 已支持独立加载、图片失败隔离、大图与静态图下载；不需要重写。 |
| 多图和回放 | 按工具结果组织单图、批量结果；依据历史事件重建，不依靠助手再输出 Markdown 图片。 | [宿主回执](../../dsh-plugins/vssaros-images-gen/lib/index.js#L178-L202) 已有 `attachment`、`originalGif` 及 `presentationMeta`；[作品页筛选](../../dsh-plugins/vssaros-images-gen/src/gallery.js#L22-L108) 已支持普通调用、PTC、分页以及会话内关联。欠缺的是同一事实在正文中的呈现。 |
| GIF 与编辑 | [上游说明](https://github.com/shanliuling/dsh-image-gen/blob/bc40b00ba717c604a807e70260008f461ddb2c77/README.md#L232-L265) 有更完整的时间轴、暂停选帧、不同导出方式和原位版本；编辑能力因 Provider 而异。 | [本地 GIF 视图](../../dsh-plugins/vssaros-images-gen/src/gif-view.js#L87-L129) 已支持播放、倍速、选帧和原件导出，改帧经聊天草稿及宿主审批；不等同于原位整段重绘与版本栈。 |

## P0：先交付正文图卡

### 1. 先用真实宿主 API 验证插入位置，再接业务数据

- 在隔离 DSH 0.2.3-alpha.4 用一条带本地 PNG 的合成结果验证：调用 `uiConversation.events.register` 注册业务节点，使用 `conversation.chat.node` 同 kind 的 keyed slot 渲染。该插槽和 `loadImage` 已从随附宿主源码核对；客户端是否在目标产品组合中可用，仍须跑隔离宿主。
- 使用唯一 kind（建议 `vssaros-image-result`），按源事件 `anchorSeq` 排序。上游用 `location: { kind: "session" }` 避开工具过程折叠；在本项目版本先验收该行为和历史排序，再决定是否采用。不要把新插槽挂到输入框，也不要扫描 DOM 或替换整条聊天流。
- 只有事件定义与渲染插槽均可用时才启用正文投影；两者生命周期绑定，卸载或 HMR 需共同释放。旧宿主、注册失败、未识别的历史记录继续走原工具预览。

### 2. 增加结果适配层，复用现有归档事实

- 建议新增 `dsh-plugins/vssaros-images-gen/src/image-result-node.js`。从浏览器端的会话事件读取，不新增写日志、数据库、HTTP 下载路由，也不重存附件。
- 仅接收 `vssaros_images_generate`、`vssaros_images_batch`、`vssaros_images_edit`、`vssaros_images_edit_gif_frame`。普通 `tool/result` 校验成功并识别工具来源；历史无明确来源时，复用现有作品页的调用关联规则，优先按引用事件序号；不能证实来源就不投影。PTC 按 `name` 和 `subCallId` 识别；随附版本的 `tool/ptc-dispatch` 已可携带 `meta`，应优先取它，不照搬上游对文本反馈的解析。
- 共用 [作品页现有解析](../../dsh-plugins/vssaros-images-gen/src/gallery.js#L22-L61) 中的图片引用校验和元数据优先规则；旧记录可回退到标准 image block。批量仅投影成功项，保留顺序；部分失败继续在工具视图中可见。运行、停止、失败、无有效附件或退出的请求不画成功卡。
- 普通结果以源事件序号作为稳定标识；PTC 在会话内按子调用身份去重。单次调用内去重用图片附件 ID 加 GIF 原件 ID；相同图片若属于两次独立调用，不跨调用抹掉。刷新、翻页、重连不能改变排序或凭空出现重复卡。

### 3. 复用预览，同时保证任意一处失效不丢图

- 修改 [客户端入口](../../dsh-plugins/vssaros-images-gen/src/client.js#L135-L226)：新正文渲染和原工具视图共用现有 `AttachmentPreview`，让宿主提供会话归属下的 `loadImage`。会话作品及 GIF 原件鉴权保持原样；不给浏览器传上游签名地址、凭据或本机任意路径。
- 工具过程继续显示运行态、失败、取消、批次摘要。只有同一个结果已经成功投影为正文节点，才把工具过程中的大图替换成简短提示；不能只看一个全局“启用正文”的开关。若当前宿主不能可靠判断对应节点已成立，先保底保留工具预览，补证据后再启用去重。
- 首版纳入点开大图、下载已归档文件及既有 GIF 能力。单图加载失败仅显示该图的错误占位，不影响同行图片或原结果文字；切换会话不得闪出旧图。

## P1 / 暂缓范围

- **P1（可独立交付）：**补复制图片、窄窗批量布局与大图键盘切换。剪贴板不可用时保留下载；只导出宿主可读的归档文件。可再评估 GIF 时间轴、当前帧和倍速导出。
- **另立需求：**原位改 Prompt 与版本切换、整段 GIF 多帧编辑、SVG、Studio、全局图库、上游多 Provider。若做版本链，采用本项目会话级持久记录，用户明确提交后复用现有审批/生成工具；不调用上游 Studio 下载、认证或生成接口。若复制上游源码，按 [Apache-2.0](https://github.com/shanliuling/dsh-image-gen/blob/bc40b00ba717c604a807e70260008f461ddb2c77/LICENSE) 保留适用的署名和许可。
- **不与当前下载故障混修：**21:57 的 `dns/non-public-address` 出现在 HTTP 连接前，未归档的结果没有图片可展示；正文图卡不会令它出图。不要迁入上游普通下载的宽松规则，不从外链补画假成功卡。

## 验收清单

1. 新增事件投影测试（建议 `dsh-plugins/test/images-gen-result-node.test.mjs`）：普通单图、批量部分成功、编辑、PTC 的 meta-only 与旧 image block、同一 PTC 子调用重复终态、重复 call ID、坏引用、未归档、非本插件工具和取消。
2. 补 [客户端测试](../../dsh-plugins/test/images-gen-client.test.mjs#L61-L174) 和 [回放/作品测试](../../dsh-plugins/test/images-gen-gallery.test.mjs#L74-L135)：过程收起时正文可见；展开不重复大图；无插槽或缺历史时仍见原预览；单图坏链、跨会话迟到响应、历史分页和 HMR 不丢状态。
3. 运行 `node dsh-plugins/vssaros-images-gen/scripts/build-media.mjs` 重建分发产物，再用 `--check`；跑 `images-gen-*.test.mjs`、`video-preview.test.mjs` 及 LightAI、创作入口、插件打包守卫。保留 F20/F31/F32/F34/F36 上述旧行为。
4. 用隔离真实 Host 的本地图像夹具验收 Web 与 Windows Dev：折叠工具过程、单/多图、大图和下载、刷新/重开、两插件并存、禁用正文后恢复旧图卡。先不需要真实付费调用；公网产物成功下载及真实账单链路另做验收。

**交付边界：**此次只提供方案；未修改插件、宿主、配置或现有测试，未运行生图。
