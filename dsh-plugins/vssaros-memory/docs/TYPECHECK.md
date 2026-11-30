# 完整客户端类型检查

`npm run typecheck` 对 `tsconfig.json` 中全部客户端 TS/TSX 文件运行 strict、noEmit 检查。构建使用 esbuild，构建成功不能代替类型检查。检查保留 `skipLibCheck`，不检查官方依赖声明文件内部的实现一致性。

先安装与目标 DSH 版本一致的官方类型包和 TypeScript。依赖可放在插件自己的 `node_modules`，也可放在独立目录，避免影响仓库或生产运行时的依赖。

```powershell
npm.cmd install --prefix reports/memory-production-ui/typecheck --no-save --ignore-scripts typescript@6.0.3 @types/react@18.3.31 @types/react-dom@18.3.7 @deepseek-ai/dsh-client-ui-slots@0.2.2-rc.5 @deepseek-ai/dsh-client-ui-primitives@0.2.2-rc.5 @deepseek-ai/dsh-client-store@0.2.2-rc.5
$env:DSH_NODE_MODULES = 'D:/Program Files/VsSaros/resources/app/dsh-runtime/0.2.2-rc.5/node_modules'
$env:DSH_TYPECHECK_NODE_MODULES = (Resolve-Path reports/memory-production-ui/typecheck/node_modules).Path
$env:DSH_TYPECHECK_REPORT = (Join-Path $pwd reports/memory-production-ui/typecheck-result.json)
node dsh-plugins/vssaros-memory/scripts/typecheck.mjs
```

`DSH_NODE_MODULES` 指向目标运行时的实际 `node_modules`；未设置时使用 `DSH_SOURCE/node_modules`，`DSH_SOURCE` 默认是 `~/.dsh/source/current`。`DSH_TYPECHECK_NODE_MODULES` 指向 TypeScript、React 和补充官方声明包所在目录，默认使用插件目录下的 `node_modules`。脚本按官方 package exports 的 `types` 路径解析声明，包括 `/client` 子路径，不生成接口替身。

设置 `DSH_NODE_MODULES` 后，`tests/plugin.test.js` 还会用该运行时的实际工具 schema 校验器验证参数及输出 schema。这项测试直接覆盖生产运行时拒绝 `anyOf`、`minimum` 导致插件注册失败的问题；未指定运行时时单独跳过该项。
