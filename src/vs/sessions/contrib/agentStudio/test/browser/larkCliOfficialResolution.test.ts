/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Sarosis. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 统一飞书连接器 · IDE 侧 lark-cli 定位与接线守卫（2026-12-25）。
 *
 * 覆盖：
 *   ① `resolveOfficialLarkCliCandidates` 优先级：LARK_CLI_PATH / VSSAROS_LARK_CLI_PATH →
 *      DSH_HOME / `<dataRoot>/dsh-home` / `~/.dsh` 下 profile 的
 *      `node_modules/@larksuite/cli/bin/lark-cli(.exe)` → PATH 兜底 `lark-cli`；
 *   ② `findOfficialLarkCliPath` 注入 exists 的命中/未命中；默认 fs 探测（真实临时目录）；
 *   ③ 主进程通道用统一解析（resolve + run 都用官方 profile 的 CLI，不再裸调 PATH）；
 *   ④ UI 文案 / kb 设置页 / 同步链路引导到 @deepseek-ai/dsh-feishu。
 *
 * 跑法：node src/vs/sessions/contrib/agentStudio/test/browser/run-browser-test.mjs \
 *          src/vs/sessions/contrib/agentStudio/test/browser/larkCliOfficialResolution.test.ts
 */

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	LARK_CLI_BIN,
	LARK_CLI_DSH_DEFAULT_PROFILE,
	LARK_CLI_OFFICIAL_PLUGIN,
	findOfficialLarkCliPath,
	resolveOfficialLarkCliCandidates,
} from '../../common/larkCli.js';

const root = process.cwd();
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');

suite('统一飞书连接器 · lark-cli 候选解析（纯函数）', () => {

	test('优先级：env → DSH_HOME/dshHome/dataRoot/userHome 的 profile → PATH 兜底', () => {
		const opts = {
			env: {
				LARK_CLI_PATH: 'C:/env1/lark-cli.exe',
				VSSAROS_LARK_CLI_PATH: 'C:/env2/lark-cli.exe',
				DSH_HOME: 'C:/dsh-env',
			},
			dshHome: 'C:/dsh-explicit',
			dataRoot: 'C:/data-root',
			userHome: 'C:/user-home',
			profile: LARK_CLI_DSH_DEFAULT_PROFILE,
			platform: 'win32',
		};
		const list = resolveOfficialLarkCliCandidates(opts);
		assert.strictEqual(list[0], 'C:/env1/lark-cli.exe');
		assert.strictEqual(list[1], 'C:/env2/lark-cli.exe');
		assert.strictEqual(list[list.length - 1], LARK_CLI_BIN, 'PATH 兜底必须排在最后');
		const profilePaths = list.slice(2, -1);
		assert.strictEqual(profilePaths.length, 12, '应覆盖 4 个 home × 3 种 pnpm 落点');
		const layouts = [
			'/node_modules/.ignored/@larksuite/cli/bin/lark-cli.exe',
			'/node_modules/@deepseek-ai/dsh-feishu/node_modules/@larksuite/cli/bin/lark-cli.exe',
			'/node_modules/@larksuite/cli/bin/lark-cli.exe',
		];
		for (const p of profilePaths) {
			assert.ok(/^C:\/.*\/profiles[\\/]vssaros[\\/]/.test(p.replace(/\\/g, '/')), `profile 候选路径不对：${p}`);
			const normalized = p.replace(/\\/g, '/');
			assert.ok(layouts.some(suffix => normalized.endsWith(suffix)), `profile 候选缺三种 pnpm 落点之一：${p}`);
		}
		for (const p of [
			'C:/dsh-explicit/profiles/vssaros/node_modules/.ignored/@larksuite/cli/bin/lark-cli.exe',
			'C:/dsh-explicit/profiles/vssaros/node_modules/@deepseek-ai/dsh-feishu/node_modules/@larksuite/cli/bin/lark-cli.exe',
			'C:/dsh-explicit/profiles/vssaros/node_modules/@larksuite/cli/bin/lark-cli.exe',
		]) {
			assert.ok(profilePaths.includes(p), `缺少完整候选路径：${p}`);
		}
		assert.ok(profilePaths.some(p => p.includes('dsh-explicit')));
		assert.ok(profilePaths.some(p => p.includes('dsh-env')));
		assert.ok(profilePaths.some(p => /data-root[\\/]+dsh-home/.test(p)));
		assert.ok(profilePaths.some(p => /user-home[\\/]+\.dsh/.test(p)));
	});

	test('非 Windows 用 lark-cli（无 .exe）；完整 POSIX 绝对路径保留前导 /；profiles 列表可覆盖默认 profile', () => {
		const list = resolveOfficialLarkCliCandidates({
			env: {}, dataRoot: '/data', profiles: ['vssaros', 'other'], platform: 'linux',
		});
		assert.ok(list.includes('/data/dsh-home/profiles/vssaros/node_modules/.ignored/@larksuite/cli/bin/lark-cli'));
		assert.ok(list.includes('/data/dsh-home/profiles/vssaros/node_modules/@deepseek-ai/dsh-feishu/node_modules/@larksuite/cli/bin/lark-cli'));
		assert.ok(list.includes('/data/dsh-home/profiles/vssaros/node_modules/@larksuite/cli/bin/lark-cli'));
		assert.ok(list.includes('/data/dsh-home/profiles/other/node_modules/@larksuite/cli/bin/lark-cli'));
		assert.strictEqual(list.some(p => p.endsWith('.exe')), false);
		const posixUser = resolveOfficialLarkCliCandidates({
			env: {}, userHome: '/Users/alice', platform: 'darwin',
		});
		assert.ok(posixUser.includes('/Users/alice/.dsh/profiles/vssaros/node_modules/@larksuite/cli/bin/lark-cli'),
			'POSIX 绝对路径前导 / 不应被剥离');
		assert.ok(posixUser.includes('/Users/alice/.dsh/profiles/vssaros/node_modules/.ignored/@larksuite/cli/bin/lark-cli'));
	});

	test('Windows 盘符与 UNC 路径（\\\\server\\share）完整保留前缀与分隔符', () => {
		const win = resolveOfficialLarkCliCandidates({
			env: {}, dshHome: 'C:\\Users\\bob\\.dsh', platform: 'win32',
		});
		assert.ok(win.includes('C:\\Users\\bob\\.dsh\\profiles\\vssaros\\node_modules\\@larksuite\\cli\\bin\\lark-cli.exe'));
		assert.ok(win.includes('C:\\Users\\bob\\.dsh\\profiles\\vssaros\\node_modules\\.ignored\\@larksuite\\cli\\bin\\lark-cli.exe'));
		assert.ok(win.includes('C:\\Users\\bob\\.dsh\\profiles\\vssaros\\node_modules\\@deepseek-ai\\dsh-feishu\\node_modules\\@larksuite\\cli\\bin\\lark-cli.exe'));
		const unc = resolveOfficialLarkCliCandidates({
			env: {}, dshHome: '\\\\server\\share\\.dsh', platform: 'win32',
		});
		assert.ok(unc.includes('\\\\server\\share\\.dsh\\profiles\\vssaros\\node_modules\\@larksuite\\cli\\bin\\lark-cli.exe'),
			'UNC 前导 \\\\ 不应被剥离');
		assert.ok(unc.includes('\\\\server\\share\\.dsh\\profiles\\vssaros\\node_modules\\.ignored\\@larksuite\\cli\\bin\\lark-cli.exe'));
	});

	test('findOfficialLarkCliPath：注入 exists 命中第一个存在候选；全不存在返回 undefined', () => {
		const target = 'C:/data/dsh-home/profiles/vssaros/node_modules/@larksuite/cli/bin/lark-cli.exe';
		const hit = findOfficialLarkCliPath({
			env: {}, dataRoot: 'C:/data', platform: 'win32',
			exists: (p) => p === target,
		});
		assert.strictEqual(hit, target);
		assert.strictEqual(findOfficialLarkCliPath({ env: {}, dataRoot: 'C:/data', platform: 'win32', exists: () => false }), undefined);
		assert.strictEqual(
			findOfficialLarkCliPath({ env: {}, dataRoot: 'C:/data', platform: 'win32', exists: () => false, includePathFallback: true }),
			LARK_CLI_BIN,
		);
	});

	test('findOfficialLarkCliPath：默认 fs 探测真实临时 profile', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-cli-resolve-'));
		try {
			const binDir = path.join(tmp, 'dsh-home', 'profiles', 'vssaros', 'node_modules', '@larksuite', 'cli', 'bin');
			fs.mkdirSync(binDir, { recursive: true });
			const exe = path.join(binDir, process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli');
			fs.writeFileSync(exe, '#!/bin/sh\n');
			const found = findOfficialLarkCliPath({ env: {}, dataRoot: tmp });
			assert.strictEqual(found, exe);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});

suite('统一飞书连接器 · IDE 接线守卫', () => {

	test('主进程通道：统一解析 + run 不再裸调 PATH 的 lark-cli + resolve 通道', () => {
		const src = read('src/vs/sessions/contrib/agentStudio/electron-main/larkCliChannel.ts');
		assert.ok(src.includes('findOfficialLarkCliPath'), '通道必须用统一解析 ✓');
		assert.ok(src.includes('existsSync') && src.includes('DSH_HOME'), '必须扫 DSH_HOME 下的 profile ✓');
		assert.ok(src.includes('node_modules/@larksuite/cli/bin/lark-cli(.exe)') || src.includes('@deepseek-ai/dsh-feishu'));
		assert.ok(src.includes('validatedIpcMain.handle(LARK_CLI_RESOLVE_CHANNEL'), '必须暴露快速路径解析通道 ✓');
		assert.ok(/\[exe, \.\.\.args\]\.map\(quoteArg\)/.test(src), 'run 必须执行解析出的官方 CLI ✓');
		const app = read('src/vs/code/electron-main/app.ts');
		assert.ok(app.includes('new LarkCliChannel(this.logService, this.environmentMainService.userDataPath)'),
			'app.ts 必须把 userDataPath 传给通道（用于 <userData>/dsh-home 解析）✓');
	});

	test('渲染层服务：统一解析入口 + 透传 pathSource', () => {
		const svc = read('src/vs/sessions/contrib/agentStudio/browser/larkCliService.ts');
		assert.ok(svc.includes('resolveLarkCliExecutable'), '缺统一解析入口 ✓');
		assert.ok(svc.includes('LARK_CLI_RESOLVE_CHANNEL'));
		assert.ok(svc.includes('pathSource'));
		const sync = read('src/vs/sessions/contrib/agentStudio/browser/knowledge/feishuSyncCore.ts');
		assert.ok(sync.includes('resolveLarkCliExecutable'), 'detectLarkCli / 升级 / 列空间必须走统一解析 ✓');
		assert.ok(sync.includes('@deepseek-ai/dsh-feishu'), '缺失引导文案指向官方连接器 ✓');
	});

	test('kbImportController 的 docs +fetch 走主进程 run（官方 profile 优先）且提示官方连接器', () => {
		const src = read('src/vs/sessions/contrib/agentStudio/browser/kbImportController.ts');
		assert.ok(src.includes('runLarkCli(') && src.includes("['docs', '+fetch'"), 'docs +fetch 必须走 larkCliService.runLarkCli ✓');
		assert.ok(src.includes('@deepseek-ai/dsh-feishu'));
		const channel = read('src/vs/sessions/contrib/agentStudio/electron-main/larkCliChannel.ts');
		assert.ok(channel.includes('this.resolveOfficialCliPath()'), 'run 必须解析官方 CLI 而不是直接 lark-cli ✓');
	});

	test('UI 文案（editorpane / 聊天框 / KB 设置页）引导到 @deepseek-ai/dsh-feishu 且保留配置项', () => {
		for (const rel of [
			'src/vs/sessions/contrib/agentStudio/browser/larkCliSection.ts',
			'src/vs/sessions/browser/agentChat/agentChatPanel.dropdowns.ts',
			'src/vs/sessions/contrib/agentStudio/browser/kbSettingsEditorPane.ts',
			'src/vs/sessions/contrib/agentStudio/browser/agentSettingsEditorPane.ts',
		]) {
			const src = read(rel);
			assert.ok(src.includes('@deepseek-ai/dsh-feishu'), `${rel} 缺官方连接器引导`);
		}
		const kb = read('src/vs/sessions/contrib/agentStudio/browser/kbSettingsEditorPane.ts');
		for (const keep of ['启用飞书同步', '自动同步', '目录映射', 'kbsCliGuide']) {
			assert.ok(kb.includes(keep), `kbSettingsEditorPane 丢了业务配置 / 只读引导：${keep}`);
		}
		assert.ok(!kb.includes('kbsCliStatus'), 'kbSettingsEditorPane 仍残留独立 CLI 检测状态');
		const section = read('src/vs/sessions/contrib/agentStudio/browser/larkCliSection.ts');
		assert.ok(section.includes(LARK_CLI_OFFICIAL_PLUGIN) && section.includes('official-profile'));
	});

	test('冗余飞书配置入口已移除：KB 设置页 / 聊天框 Channel 页 / 知识库侧栏均不渲染凭证与安装/升级入口', () => {
		/* IDE 知识库设置页：移除可编辑 CLI 路径、升级按钮与独立检测行，只保留官方连接器只读引导 */
		const kb = read('src/vs/sessions/contrib/agentStudio/browser/kbSettingsEditorPane.ts');
		for (const gone of ['kbsCliUpgrade', '⬆️ 升级 lark-cli', '保存并检测', 'cliInput']) {
			assert.ok(!kb.includes(gone), `kbSettingsEditorPane 仍残留旧入口：${gone}`);
		}
		assert.ok(kb.includes('DSH 插件页 → 连接器 → 飞书'), 'kbSettingsEditorPane 缺统一连接器引导');
		assert.ok(kb.includes('kbsCliGuide'), 'kbSettingsEditorPane 应保留官方连接器只读引导');
		assert.ok(!kb.includes('kbsCliStatus'), 'kbSettingsEditorPane 不应再渲染独立 CLI 检测状态');

		/* 聊天框 Channel 页：移除安装/升级按钮与扫码创建机器人，保留只读状态 + 获取 chat_id */
		const dd = read('src/vs/sessions/browser/agentChat/agentChatPanel.dropdowns.ts');
		for (const gone of ['_onInstallLarkCli', '_onCreateFeishuBot', '创建机器人（扫码授权）', "'⬆ 升级'", "'⬇ 安装'", 'qrBox', 'showQrImage']) {
			assert.ok(!dd.includes(gone), `Channel 页仍残留旧入口：${gone}`);
		}
		assert.ok(dd.includes('DSH 插件页 → 连接器 → 飞书'), 'Channel 页缺统一连接器引导');
		assert.ok(dd.includes('获取 chat_id'), 'Channel 页应保留获取 chat_id 业务辅助');

		/* 知识库侧栏 webview：移除飞书应用下拉 / App Secret / 新增应用表单 / CLI 路径 / 升级按钮 */
		const tsxRaw = read('src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx');
		const tsx = tsxRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
		for (const gone of ['data-vssaros-kb-app-select', 'appOptions', '__new__', 'appIdDraft', 'newAppSecret', 'newAppId', 'newAppName', '保存应用', '保存并新增应用']) {
			assert.ok(!tsx.includes(gone), `kbSideview 仍残留应用凭证入口：${gone}`);
		}
		assert.ok(!/type="password"[^\n]{0,160}App Secret/.test(tsx), 'kbSideview 仍渲染 App Secret 输入框');
		assert.ok(!tsx.includes('CLI 路径'), 'kbSideview 仍渲染 CLI 路径输入');
		assert.ok(!/升级 lark-cli|升级<\/button>/.test(tsx), 'kbSideview 仍渲染升级按钮');
		assert.ok(tsxRaw.includes('data-kb-feishu-official') && tsxRaw.includes('DSH 插件页 → 连接器 → 飞书'),
			'kbSideview 缺官方连接器只读状态与引导');
		assert.ok(tsxRaw.includes('data-vssaros-kb-identity-select') && tsxRaw.includes('目录映射'),
			'kbSideview 丢了业务同步配置');

		/* 旧 larkCliSection 已不再被界面实例化（只保留模块文件，不挂载） */
		const pane = read('src/vs/sessions/contrib/agentStudio/browser/agentSettingsEditorPane.ts');
		assert.ok(!pane.includes('new LarkCliSection('), 'agentSettingsEditorPane 已不再实例化 LarkCliSection');
		assert.ok(!pane.includes('_buildLarkCliSection()'), 'agentSettingsEditorPane 已不再挂载旧飞书 CLI 区块');
	});

	test('同步脚本：检测到官方 profile 的绝对路径后直接作为 --cli 传给脚本，且两份脚本字节一致', () => {
		const cmd = read('src/vs/sessions/contrib/agentStudio/browser/knowledge/kbCommandService.ts');
		const tool = read('src/vs/sessions/contrib/agentStudio/browser/providers/tool/kbFeishuSyncTools.ts');
		assert.ok(cmd.includes('cli.executable') && tool.includes('cli.executable'), '必须把解析出的 CLI 路径传给同步脚本 ✓');
		const a = read('resources/.agents/kb/feishu-sync.mjs');
		const b = read('dsh-plugins/vssaros-kb/scripts/feishu-sync.mjs');
		assert.strictEqual(a, b, '两份 feishu-sync.mjs 必须字节一致');
		assert.ok(a.includes("CLI_LAUNCH_CACHE = { exe: CLI, prefix: [] }"), '同步脚本必须支持直接执行 .exe/原生入口 ✓');
	});
});
