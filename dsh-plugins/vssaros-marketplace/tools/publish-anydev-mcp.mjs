#!/usr/bin/env node
/**
 * 把 anydev-mcp 作为独立 kind=mcp 商品发布到 VsSaros 商城。
 *
 * 用法（在 dsh-plugins/vssaros-marketplace 下执行）：
 *   node tools/publish-anydev-mcp.mjs --dry   # 只组装/校验包，不写远端
 *   node tools/publish-anydev-mcp.mjs          # 建包 + 上传版本（幂等：已有同版本会由服务端拒绝）
 *
 * 商品包目录：tools/anydev-mcp/（config.json + bin/ + lib/，自包含零依赖 stdio server）。
 * 安装侧：registerMcpServer → toMcpEntry 写 <数据根>/mcp.json 的 servers["anydev-mcp"]；
 * config.json 的 ${VSSAROS_DATA_ROOT} 由 parseMcpServers 解析，stdio 显式 approved:true。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_MARKET_ENDPOINT } from '../lib/marketClient.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.resolve(HERE, '..', 'lib');
const SOURCE = path.join(HERE, 'anydev-mcp');
const SLUG = 'anydev-mcp';
const VERSION = '1.0.1';
const ENDPOINT = (process.env.MARKET_ENDPOINT || DEFAULT_MARKET_ENDPOINT).replace(/\/+$/, "");
const DRY = process.argv.includes("--dry");

const {
	createMarketClient, TOF_LOCAL_TICKET_REF, TOF_IDENTITY_REF,
} = await import(pathToFileURL(path.join(LIB, 'marketClient.js')).href);
const { publishVersion } = await import(pathToFileURL(path.join(LIB, 'publisher.js')).href);

/** 与 sync-official-mcp.mjs 同款：dev / 生产两套 home 都认。 */
function loadTofCredentials() {
	const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
	const candidates = [
		path.join(home, '.vssaros-dev', 'dsh-home', '.credentials.yaml'),
		path.join(home, '.vssaros', 'dsh-home', '.credentials.yaml'),
	];
	const store = new Map();
	for (const file of candidates) {
		if (!fs.existsSync(file)) { continue; }
		const text = fs.readFileSync(file, 'utf8');
		const grab = key => {
			const m = new RegExp(key + '[ \t]*:[ \t]*(.+)$', 'm').exec(text);
			return m ? m[1].trim().replace(/^['"]/, '').replace(/['"]$/, '') : undefined;
		};
		const ticket = grab('VSSAROS_TOF_TICKET_DSH');
		const identity = grab('VSSAROS_TOF_IDENTITY_DSH');
		if (ticket) { store.set(TOF_LOCAL_TICKET_REF, ticket); }
		if (identity) { store.set(TOF_IDENTITY_REF, identity); }
		if (ticket) { break; }
	}
	return store;
}

const kv = loadTofCredentials();
const credentials = {
	resolve: async ref => (kv.has(ref) ? { value: kv.get(ref) } : undefined),
	set: async (ref, value) => { kv.set(ref, value); },
	unset: async ref => { kv.delete(ref); },
};
const market = createMarketClient({ credentials, config: { marketEndpoint: ENDPOINT }, log: () => {} });

const description = [
	"司内研发环境(AnyDev) MCP：把 WorkBuddy 安装的 anydev CLI 包装成结构化工具，供 VsSaros agent 工具池自动发现。",
	"工具：anydev_status（版本/登录态，按 Logged in as 判定）、anydev_call（allowlist 命令 + -d JSON）、anydev_list_commands。",
	"命令族覆盖模板/环境/仓库/指标查询、创建环境、远程执行、上传、开启 SSH、部署与 preview。",
	'',
	"★ 安装前提（本商品只提供 MCP server，不安装 CLI）：",
	"  1. 本机已安装 WorkBuddy 5.1.0+ 的 AnyDev 连接器，或已有 anydev.exe（>=3.5.2）；",
	"  2. 默认落点 ~/.workbuddy/binaries/node/cli-connector-packages/anydev.exe，可用 ANYDEV_CLI 覆盖；",
	"  3. 已执行 anydev login（status 输出 Logged in as 即已连接），鉴权域名 devc.woa.com。",
	"未满足时工具会如实报错，不虚构环境状态。仅 iOA / 办公网环境可用。",
	'',
	"来源：WorkBuddy 官方连接器清单 id=anydev / cli.json / SKILL.md；server 为零依赖 Node stdio MCP 实现。",
].join('\n');

const meta = {
	name: 'AnyDev 云研发 MCP',
	category: 'MCP',
	description,
	tags: ['anydev', 'cloud-dev', 'first-party', 'stdio', 'iOA'],
};

// publishVersion 打包入口固定为 <dataRoot>/mcp/<slug>/ ⇒ 用临时数据根镜像商品包。
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vssaros-anydev-mcp-'));
try {
	const dir = path.join(dataRoot, 'mcp', SLUG);
	fs.mkdirSync(dir, { recursive: true });
	for (const entry of fs.readdirSync(SOURCE, { withFileTypes: true })) {
		const from = path.join(SOURCE, entry.name);
		const to = path.join(dir, entry.name);
		if (entry.isDirectory()) { fs.cpSync(from, to, { recursive: true }); }
		else { fs.copyFileSync(from, to); }
	}
	console.log(`包体：${SLUG} v${VERSION}  src=${SOURCE}`);
	console.log(`端点：${ENDPOINT}  mode=${DRY ? 'DRY' : 'WRITE'}`);
	if (DRY) {
		console.log('  DRY：只校验包体可组装，未写远端');
	} else {
		const r = await publishVersion({
			market, dataRoot, kind: "mcp", localId: SLUG, version: VERSION,
			changelog: '独立 AnyDev MCP 商品：自包含 stdio server + config.json',
			meta,
		});
		console.log(`  OK  ${SLUG} v${r.version} bytes=${r.bytes} created=${r.created} files=${r.fileCount}`);
	}
} finally {
	fs.rmSync(dataRoot, { recursive: true, force: true });
}
