/** Tool declarations exposed over MCP. Each maps to one bounded AnyDev CLI command. */
export const TOOLS = [
  {
    name: "anydev_status",
    description: "Check AnyDev CLI version and login state. Output containing Logged in as means connected.",
    inputSchema: { type: "object", properties: {} },
    command: () => ({ command: 'status' }),
  },
  {
    name: "anydev_call",
    description: "Run one allowlisted AnyDev CLI command, e.g. dev env list or preview env list. Pass structured data as -d JSON.",
    inputSchema: { type: "object", properties: {
      command: { type: "string", description: "Allowlisted AnyDev command (see anydev_list_commands)." },
      data: { description: "Optional -d JSON payload: object or JSON string." },
      args: { type: "array", items: { type: "string" }, description: "Optional trailing CLI arguments." },
    }, required: ["command"] },
    command: params => ({ command: String(params.command ?? ""), data: params.data, args: params.args }),
  },
  {
    name: "anydev_list_commands",
    description: "List the allowlisted AnyDev commands available through anydev_call.",
    inputSchema: { type: "object", properties: {} },
    command: () => ({ local: true }),
  },
];

/** Commands that only read state. */
export const READ_ONLY_COMMANDS = [
  'version', 'status',
  'dev env template recommend', 'dev env template query', 'dev env list', 'dev env status', 'dev env logs',
  'dev env agent status', 'dev env adjust range', 'dev env disk resize check', 'dev env info',
  'dev git projects', 'dev git branches',
  'dev metrics status', 'dev metrics list', 'dev metrics history', 'dev metrics alerts',
  'preview env list',
];

/** Commands with side effects (create, deploy, SSH, config change, remote exec). */
export const WRITE_COMMANDS = [
  'dev env create', 'dev env ssh', 'dev env agent init', 'dev env agent exec', 'dev env agent upload',
  'dev env convert', 'dev env adjust exec', 'dev env disk resize exec', 'dev env info update',
  'preview', 'login', 'logout', 'update',
];

export const ALL_COMMANDS = [...READ_ONLY_COMMANDS, ...WRITE_COMMANDS];

export function isAllowedCommand(command) {
  return ALL_COMMANDS.includes(String(command ?? "").trim());
}
export function isWriteCommand(command) {
  return WRITE_COMMANDS.includes(String(command ?? "").trim());
}
