# anydev-mcp

VsSaros 商城独立 MCP 商品（kind=mcp，slug=anydev-mcp）。安装后包体落到 <数据根>/mcp/anydev-mcp/，
config.json 经 registerMcpServer → toMcpEntry 注册进 <数据根>/mcp.json 的 servers["anydev-mcp"]。

入口：bin/anydev-mcp.mjs（零依赖 Node stdio MCP server）；lib 内为 CLI 包装、命令 allowlist 与协议实现。
前置：本机已安装 WorkBuddy 的 anydev.exe（默认 ~/.workbuddy/binaries/node/cli-connector-packages/anydev.exe），
可用 ANYDEV_CLI 覆盖；需先 anydev login（status 输出 Logged in as 即已连接）。

config.json 的 ${VSSAROS_DATA_ROOT} 由 parseMcpServers 用进程环境解析；stdio 显式 approved:true。
