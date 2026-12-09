# vssaros-anydev-mcp

零依赖 stdio MCP server：把 WorkBuddy 安装的 AnyDev CLI（anydev.exe）包装成结构化工具，供 VsSaros 的 agent 工具池自动发现。

## 连接机制（来自 WorkBuddy 5.12.3 实测）

- 连接器清单 ~/.workbuddy/connectors-marketplace/.codebuddy-connector/connectors.json 中 id=anydev、type=cli、visible_in=["iOA"]。
- cli.json 的 init = npx -y @tencent/anydev-workbuddy-installer@latest；安装器把二进制落到 ~/.workbuddy/binaries/node/cli-connector-packages/anydev.exe（Windows），minVersion=3.5.2。
- 鉴权 anydev login（authUrlDomain=devc.woa.com），连接判据 status 输出含 Logged in as（statusMatch）。
- 业务动作 any dev ... -d <JSON>；SKILL.md 的版本与流程约束见 WorkBuddy 连接器包。

## 使用

ANYDEV_CLI 可显式指定二进制路径；缺省使用上面的 WorkBuddy 落点。只暴露 allowlist 里的命令，禁止任意 shell 拼接（见 lib/tools.js）。

工作区根 .mcp.json 声明：

```json
{ "mcpServers": { "anydev": { "command": "node", "args": ["dsh-plugins/vssaros-anydev-mcp/bin/anydev-mcp.mjs"] } } }
```

bundledMcpPresets.ts 里也注册了同名预设，便于从 MCP 配置界面一键选择。

## 工具

- anydev_status：version + status，按 Logged in as 判定 connected。
- anydev_call：按 allowlist 执行一条命令，data 转成 -d JSON（PowerShell 单引号包裹）。
- anydev_list_commands：列出只读/写命令及 CLI 路径。
