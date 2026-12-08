# vssaros-images-gen 首版设计

## 范围

参考 [dsh-image-gen v0.12.7](https://github.com/shanliuling/dsh-image-gen/tree/bc40b00ba717c604a807e70260008f461ddb2c77) 的对话单图、按提示词批量出图、参考图编辑和聊天预览。新包独立安装，与现有 `@vssaros/dsh-imagegen` 并行，不替换旧包、不迁移数据、不改默认 Profile。首版只接入 LightAI；不移植 Studio、画布、图库、GIF、灵感库和第三方渠道。

## 插件契约

- 包名 `vssaros-images-gen`，独立 Cordis 安装声明，支持当前 VsSaros 的 DSH 0.2.3-alpha.4。
- `vssaros_images_models`：查询 LightAI 图像模型、默认项和登录可用状态；不提交生成任务。
- `vssaros_images_generate`：一条提示词生成图像，可选 LightAI 模型。
- `vssaros_images_batch`：按输入顺序处理 1–10 条提示词，逐项报告成功或失败；取消后不再提交后续任务。
- `vssaros_images_edit`：按提示词修改一张聊天图片附件；使用宿主授权的会话附件，避免让模型传本地路径、任意 URL 或大段 Base64。

## 数据流与失败处理

生成、批量和编辑统一走 DSH 工具执行前审批 → `vssarosLightAI.generate` → DSH 附件 → 新工具名对应的聊天预览。LightAI 既有登录、模型、任务提交和轮询由宿主服务负责，插件不读写凭据、不回退到其他渠道。模型列表只暴露必要状态，不返回身份凭据。缺少服务、未登录、输入无效、模型不兼容、空回图或附件写入失败均提示明确原因，不把未存档图片记为成功。结果预览使用宿主附件加载器，不注册旧工具名、独立 HTTP 路由或付费旁路。

## 验证与交付

用模拟 LightAI 与附件服务验证输入映射、审批覆盖、取消、失败隔离、预览和旧插件共存；检查打包内容并尽可能在隔离 DSH 中挂载验收。真实 LightAI 付费调用和当前用户环境安装不作为默认验证动作，未执行时单独注明。最终交付源码、安装说明和本地插件包。
