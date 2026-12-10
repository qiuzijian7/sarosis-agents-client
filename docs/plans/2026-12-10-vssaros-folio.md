# vssaros-folio Implementation Plan

**Goal:** 在独立 Git 工作树交付随包内置插件，使 VsSaros 右栏无需启动 Unreal Editor 便能创建、编辑、预览并调整 Folio UI。

**Architecture:** `dsh-plugins/vssaros-folio` 的 Host 半边提供有界文件与渲染器资产路由；客户端半边向 Better Sidebar 注册右栏页签，页签内以独立 iframe 加载 AIDemo 项目自带 `folio_engine.js/.wasm`，布局调整经文本位置映射回写 RML 草稿并显式保存。

**Tasks:** 1) 包清单与四处伴生接线；2) 路径围栏、文档模板与 Host 路由；3) 右栏编辑界面与 iframe 桥；4) RML 布局写回；5) 定向回归及构建守卫；6) Dev 真机验收。

**Verification:** 五项 `node --check` 与九项定向 `node --test` 已通过；改前 `compile-check-ts-native` 通过，改后受隔离工作树缺 node_modules 限制未通过（缺 tsgo/@types，非源码报错）；Dev 真机验收待执行。
