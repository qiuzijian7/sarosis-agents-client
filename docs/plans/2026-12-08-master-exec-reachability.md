# Master 执行会话优化实施计划

**目标：** 减少前台空等与作业轮询，提供可核验的成员回报。
**架构：** 独立 JavaScript 守卫模块，在既有 `tools/pre-execute` 安全与认领检查后接入；利用宿主作业状态，仅处理登记成员。沿用 `master_report`。
**技术栈：** Node.js、Cordis、node:test。

1. 在 `dsh-plugins/test/master-exec-reachability.test.mjs` 先覆盖前台等待、作业窗口和角色/作业隔离，运行时应因守卫模块尚未添加而失败。
2. 创建 `dsh-plugins/vssaros-master/lib/exec-reachability.js`；在同目录 `index.js` 接入并修改执行成员提示；更新包版本和文件清单。
3. 运行 `node --test dsh-plugins/test/master-exec-reachability.test.mjs`、`node dsh-plugins/check-plugin-files.mjs`，核对原守卫顺序、回报协议以及预设预算，检查最终差异。
