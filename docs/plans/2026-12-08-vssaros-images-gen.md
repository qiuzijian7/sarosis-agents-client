# vssaros-images-gen 实施计划

目标：按已批准规格交付独立 LightAI 插件。技术：Cordis、ESM、宿主 React、Node 测试。

1. 宿主：新增 `dsh-plugins/vssaros-images-gen/lib/index.js` 及 `dsh-plugins/test/images-gen-host.test.mjs`。先验证四个独立名称、付费拦截、附件归属、批次隔离与取消，再接 LightAI 和附件服务。
2. 客户端：新增 `dsh-plugins/vssaros-images-gen/lib/client.js` 及 `dsh-plugins/test/images-gen-client.test.mjs`。先证明仅新工具占槽，再接入宿主图片加载器，验证图片成功、失败及异步结果失效。
3. 包装：新增同目录 `package.json`、`cordis.patch.yml`、`README.md`，独立安装，无默认配置变更。
4. 集成：语法检查后执行 `node --test dsh-plugins/test/images-gen-host.test.mjs dsh-plugins/test/images-gen-client.test.mjs`，运行现有 LightAI 守卫，构建并检查包；若隔离宿主能力可用则实测挂载，无授权不发真实付费请求。
