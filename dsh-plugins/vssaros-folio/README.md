# @vssaros/dsh-folio

VsSaros 内置 Folio 右侧栏编辑器。

- 不启动 Unreal Editor：复用项目内 Folio Studio 的 `folio_engine.wasm` 同源渲染器。
- 右栏页签提供新建、打开、源码编辑、元素选中、拖动/尺寸调整、缩放与显式保存。
- Host 侧只读取确认项目中的白名单资源；文档写回按 mtime 拒绝覆盖外部改动。
- 首版优先从会话工作区发现 Folio 项目，本机 Dev 验收使用 AIDemo 项目自带引擎。
