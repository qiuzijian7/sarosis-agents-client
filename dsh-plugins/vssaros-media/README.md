# 媒体库（@vssaros/dsh-media）

`/x/media/` 媒体库工作台、`media_*` 工具，以及聊天里的生成结果预览。

## 聊天内 3D 预览（generate_3d）

在对话里调用 `generate_3d` 后：

1. `vssarosLightAI.generate('model3d', …)` 在 Host 里跑混元 3.5 的建任务/轮询；
2. 返回的 GLB 与预览图下载进 dsh 侧媒体库（`kind: 'model3d'` 与 `image`），自动归档；
3. `presentationMeta` 只把**媒体库资产 ID**写进会话投影（`model3dPreview`），不写外链、签名 URL 或归档路径；
4. 客户端 `tool.call.toolview` 的 `generate_3d` keyed 卡先显示静态预览图，点「打开交互式 3D 预览」后用 three.js 的 `GLTFLoader` + `OrbitControls` 渲染 WebGL 视口（旋转/缩放/平移/线框/复位）；
5. GLB 从同源鉴权字节路由 `/x/media/api/bytes/<id>?preview=model3d` 读取，路由按 `kind` 与 MIME 白名单拦非法类型，并带 `nosniff` / `no-store`。

开发：`node scripts/build-client.mjs` 由 `src/client.js` 重建 `lib/client.js`（内含 three.js 0.169.0，许可证见 `THIRD_PARTY_NOTICES.txt`）；`node scripts/build-client.mjs --check` 校验产物。回归用例见 `dsh-plugins/test/video-preview.test.mjs`。
