# LightAI 生图（vssaros-images-gen）

在 VsSaros 的 DeepSeek Harness 对话中生成、批量生成和编辑图片。与现有生图插件并行，不修改它的工具、设置或数据。

## 安装与使用

1. 在 VsSaros 的 LightAI 模型设置中登录。插件使用同一宿主的 `vssarosLightAI` 服务；不需要另外配置 API Key。
2. 支持此插件的 VsSaros 版本已随包分发；受管默认配置在新装或首次升级时默认启用一次，之后可在 DSH 插件管理器关闭。其他配置不会自动启用；若还未安装，可用 DSH 的「插件 → 添加插件」安装此目录，无需另装同名副本。运行环境：DSH 0.2.3-alpha.4 或兼容版本，以及提供 LightAI 宿主服务的 VsSaros Bridge。
3. 在对话里描述要生成的图片；如需修改参考图，先把它上传到**当前会话**，或使用本会话里之前的生成结果。支持正文图卡的宿主会把已归档图片直接显示在聊天正文中，收起工具过程后仍可查看大图或下载。无正文支持或无法确认结果归属时，仍在原工具结果卡中预览；运行、失败与取消信息保留在工具过程。会话顶部「作品」汇总本会话内已归档的生成结果，可筛选图片、视频并加载更早记录。
4. 此插件启用后，聊天输入框的文字模型旁会出现独立的「创作」入口。可查询图像、视频、音频模型并保存各自默认值；文字模型和推理等级不变。关闭此插件即移除入口，不清除已保存默认值。

「创作」沿用 VsSaros Bridge 的媒体目录与默认选择。缺少兼容 Bridge 时面板会提示并允许重试；LightAI 未登录或模型尚未接入时不可选。此插件不另加视频或音频生成工具。已有 `video_generate` 的新版视频回执在聊天与「作品」中播放媒体库同源归档；没归档或旧回执没有可播放引用时，不会自动加载临时外链。

| 工具 | 行为 |
| --- | --- |
| `vssaros_images_models` | 查询 LightAI 图片模型和登录状态；不提交生成任务。 |
| `vssaros_images_generate` | 使用一条提示词生成图片。 |
| `vssaros_images_batch` | 按输入顺序处理 1–10 条提示词，逐项报告结果；取消后不再提交后续任务。 |
| `vssaros_images_edit` | 使用当前会话内的一张图片作为参考图。 |
| `vssaros_images_edit_gif_frame` | 以本会话保存的 GIF 原件为基础，修改指定一帧，生成新 GIF，不覆盖原件。 |

LightAI 返回且本插件归档的 GIF 原件可在卡片里播放、调整倍速、定位帧及下载。选择一帧并输入修改说明，可把改帧请求加入当前聊天草稿；由用户发送，随后仍走宿主审批。生成、批量和编辑可能消耗额度。实际可用的参考图编辑模型由 LightAI 决定；上游未返回 GIF 或旧记录仅存了静帧时，不会伪造动图，也不回填旧原件。不包含上游的 Studio、画布、全局图库、灵感库或其他渠道。

开发时从仓库根运行 `node dsh-plugins/vssaros-images-gen/scripts/build-media.mjs` 更新随插件分发的客户端与 GIF 编解码产物；加 `--check` 可检查产物是否与源码一致。

## 排查生图失败

开发版加载新版插件后，在宿主日志中搜索 `download-failed`（产物下载）或 `image-generation-failed`（LightAI 建单、取凭证和轮询）。下载失败记录阶段、HTTP 状态和白名单内的媒体类型与编码；未知值标为 `other`，缺失值标为 `missing`。生成阶段记录可用的数字状态、轮询次数和本地生成的任务 ID。只在失败或上游调用取消时记终态，不记录签名 URL、凭据、提示词或响应正文。

若 LightAI 公网产物返回 `application/octet-stream`，插件仅在文件签名识别为 PNG、JPEG、WebP 或 GIF 时按该类型送入宿主附件校验。非公网地址、重定向、不受支持的内容编码和超限响应仍拒绝；通用二进制不是受支持的图片时，日志标为 `unknown-binary-format`。

## 参考来源

功能设计参考 [shanliuling/dsh-image-gen v0.12.7](https://github.com/shanliuling/dsh-image-gen/tree/bc40b00ba717c604a807e70260008f461ddb2c77)（Apache-2.0）。本插件基于 VsSaros 的 LightAI、审批及附件接口独立实现。
