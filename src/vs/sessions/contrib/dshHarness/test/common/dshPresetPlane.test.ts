/*---------------------------------------------------------------------------------------------
 *  dsh 的"agent preset plane"（报告 2.7 ⑤ / R13）—— 第 ① 步的守卫：**我们的 preset 生成物**。
 *
 *  背景（实测，2026-10-12）：preset 就是**一整行**（`- id: preset-standard` + `config.plugins: [完整行列表]`），
 *  而 `--patch` 打 preset 是**整份替换 config** ✗（只写一行我们的模块 ⇒ 官方那些行全没了 ✗）
 *  ⇒ 想给会话"官方能力 + 我们的能力"，只能**把官方 preset 逐字复制一份再追加我们的行** ✓。
 *
 *  本套件守三件事（都**离线**可跑 ✓ —— 官方的原件在 runtime 里、机器相关的路径不适合进守卫 ✓）：
 *    ① `cordis.presets.yml` 必须**恰好**等于 `baseline + preset-vssaros.rows.yml`（手改 / 漏重生成 ⇒ 红 ✓）；
 *    ② 我们的行的**行名集合**必须**恰好**等于工具面快照里"注册了工具的模块插件"（多一个少一个都红 ✓）
 *       —— 这就把报告 7.3 要的"每个 preset 的工具面 = 期望集合"接上了一半（另一半要等默认切换后才能真验 ✗）；
 *    ③ 清单接线：`vssaros-agents` 的 `dsh.bundle.patch` 必须收录这个 preset 文件、`files` 必须覆盖它
 *       （不收录 ⇒ 文件装了也没人加载 ✗；不覆盖 ⇒ 包里根本没有它 ✗）。
 *
 *  ⚠ 与 runtime 的比对（baseline 是否还等于官方那一版）**不在这里** ✗ —— 那要读 `.runtime/`（被 gitignore、
 *  且与机器有关 ✓）。它由 `node dsh-plugins/preset-sync.mjs`（check 模式）负责 ✓，生成器里会打印用了哪个版本 ✓。
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PLUGINS_REL = 'dsh-plugins';
const AGENTS_REL = 'dsh-plugins/vssaros-agents';
const AGENTS_LIB = 'dsh-plugins/vssaros-agents/lib/index.js';

function repoRoot(): string | undefined {
	return fs.existsSync(path.join(process.cwd(), PLUGINS_REL, 'preset-sync.mjs')) ? process.cwd() : undefined;
}

/** 从我们的行文件里抽出被追加的行名（`name: '@vssaros/…'` ✓）。 */
function rowNamesOf(rowsText: string): string[] {
	return [...rowsText.matchAll(/^\s+name:\s*'(@vssaros\/[^']+)'\s*$/gm)].map(m => m[1]).sort();
}

/**
 * 例外名单：这些模块**有意不写进 preset 行** —— 它们的工具由 **host plane** 注册、全局可见。
 *
 * 判据（写清理由，否则下一任会以为漏了 ✗）：
 *   · `@vssaros/dsh-imagegen`：**有页面 + 路由**（画布工作台 `/x/imagegen/`），而 host 层已挂同一 id
 *     ⇒ preset 里再挂一次会让 preset 那次 `never started` ⇒ 会话打不开；工具由 host 行提供 ✓。
 *   · 2026-11-21 方案 A 后 `@vssaros/dsh-sessions` 默认零工具（`session_search` 归官方 group），
 *     不再属于「工具面快照里注册了工具的模块」⇒ 不进这张表，也不进 preset rows。
 *
 * ⚠ 纯工具插件（`view.kind: none`，如 `@vssaros/dsh-pele` / `@vssaros/dsh-web-content-import`）
 *   **不许**进这个名单：它们重复注册只是幂等顶掉，漏进 rows 才是真 bug（`render_diagram` 就因此缺席过 ✗）。
 */
const HOST_PLANE_ONLY_ROWS: ReadonlyMap<string, string> = new Map([
	['@vssaros/dsh-imagegen', '有页面+路由（画布工作台 /x/imagegen/），preset 内二次挂载会 never started；工具由 host 行提供'],
]);

/**
 * 剥注释后再扫源码 —— **必须**：本仓的注释里经常正写着被禁/被要求的写法名（例如
 * "用 `ctx.reflect.get(name, false)` 探一次"），不剥的话断言会被**自己的注释**满足 ⇒
 * 反向突变假绿 ✗（2026-10-16 实测：本文件那条 provide 幂等守卫第一版就这么假绿了 ✓）。
 */
function stripComments(text: string): string {
	return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

suite('dsh preset plane（R13 ①：我们的 preset 生成物）', () => {

	test('★ cordis.presets.yml == baseline + 我们的行（手改或漏重生成即红）', async function () {
		const root = repoRoot();
		if (!root) { this.skip(); }
		const sync = await import(pathToFileURL(path.join(root!, PLUGINS_REL, 'preset-sync.mjs')).href) as {
			BASELINE_PATH: string; ROWS_PATH: string; PRESET_PATH: string; OUR_PRESET_ID: string;
			expectedPresetText: (a: string, b: string) => string;
			samePresetContent?: (a: string, b: string) => boolean;
		};
		for (const p of [sync.BASELINE_PATH, sync.ROWS_PATH, sync.PRESET_PATH]) {
			assert.ok(fs.existsSync(p), `缺文件：${path.relative(root!, p)}（跑 \`node dsh-plugins/preset-sync.mjs --write\`）`);
		}
		const baseline = fs.readFileSync(sync.BASELINE_PATH, 'utf8');
		const rows = fs.readFileSync(sync.ROWS_PATH, 'utf8');
		const actual = fs.readFileSync(sync.PRESET_PATH, 'utf8');

		// baseline 得是"官方 preset 的完整副本"：抽查几条官方标志行（防它被截断/被换成别的东西 ✗）
		for (const signature of ["name: '@deepseek-ai/dsh-agent-preset'", '        plugins:', '- id: tool-pwsh', '- id: skill-filesystem', '- id: tool-skill']) {
			assert.ok(baseline.includes(signature), `baseline 里缺官方标志行 \`${signature}\` ⇒ 它已经不是你以为的那份副本了 ✗`);
		}
		// 关键：官方 preset 的 `!!js` 标签必须**逐字保留**（解析成数据再写回来会把它变成普通字符串 ✗）
		assert.ok(/!!js/.test(baseline) && /!!js/.test(actual),
			'`!!js` 标签必须逐字保留（配置里的平台判定等靠它 ✓；被"解析再写回"就成了普通字符串 ✗）');

		// ⚠ 比对必须**EOL 无关**（2026-10-21）：生成器统一把生成物写成 LF（`preset-sync.mjs --write`
		//   里的 `normEol`），而 rows / baseline 文件在 Windows checkout 下是 CRLF ⇒ 逐字比对（`!==`）
		//   会把"内容完全一样"判成"被手改过" ✗（干净 worktree / 新克隆必红 ⇒ 守卫自己变成噪声 ✗）。
		//   生成器那边已经给了 `samePresetContent`（EOL 无关）+ 一条自检钉住它 ⇒ 这里必须用同一个口径 ✓。
		const expected = sync.expectedPresetText(baseline, rows);
		const sameContent = sync.samePresetContent ? sync.samePresetContent(actual, expected) : actual === expected;
		assert.ok(sameContent,
			'`cordis.presets.yml` 与"baseline + 我们的行"不一致 ⇒ 跑 `node dsh-plugins/preset-sync.mjs --write` 并把 diff 一起进 PR ✓');
		assert.ok(actual.includes(`id: ${sync.OUR_PRESET_ID}`), `生成物里应有 \`id: ${sync.OUR_PRESET_ID}\`（会话保存的 preset 标识 ✓）`);

		// ★ YAML 缩进下限：`plugins:` 段里的**每一行**（含注释 ✓）都必须 ≥ 10 空格。
		//   为什么非要有这条 ✗：块序列里"注释比后续项浅"会被 YAML 判为 `bad indentation of a mapping entry`，
		//   而**离线字符串比对完全看不出来** ✗ —— 2026-10-12 就是这个错让真机 `dsh plugin add` 直接拒绝安装 ✗
		//   （好在 dsh 自己把 package.json / lock / node_modules 回滚了 ✓）。这条把它提前到单测里 ✓。
		const lines = actual.split(/\r?\n/);
		const start = lines.findIndex(l => /^ {8}plugins:\s*$/.test(l));
		assert.ok(start > 0, '生成物里找不到 `        plugins:` 段 ⇒ 生成器结构变了 ✗');
		const shallow: string[] = [];
		for (let i = start + 1; i < lines.length; i++) {
			const line = lines[i];
			if (line.trim() === '') { continue; }
			if (!/^ {10}/.test(line)) {
				if (/^- /.test(line)) { break; } // 出了 preset（下一个顶层行）✓ 正常结束
				shallow.push(`${i + 1}: ${line.slice(0, 60)}`);
			}
		}
		assert.deepStrictEqual(shallow, [],
			`\`plugins:\` 段里有行缩进 < 10 空格（含注释）⇒ YAML 会报 bad indentation、真机直接拒绝安装 ✗：\n${shallow.join('\n')}`);
	});

	test('★ 我们的行 == 工具面快照里"注册了工具的模块插件"（多一个少一个都红）', async function () {
		const root = repoRoot();
		if (!root) { this.skip(); }
		const snapshot = JSON.parse(fs.readFileSync(path.join(root!, PLUGINS_REL, 'tools-snapshot.json'), 'utf8')) as {
			plugins: Record<string, unknown[]>;
		};
		const rowsText = fs.readFileSync(path.join(root!, AGENTS_REL, 'preset-vssaros.rows.yml'), 'utf8');

		// 快照里每个"注册了工具"的插件目录 → 它的包名 + **是不是模块插件**（`vssaros.module` 判定 ✓）
		const packages = Object.keys(snapshot.plugins).map(dir => {
			const manifest = JSON.parse(fs.readFileSync(path.join(root!, PLUGINS_REL, dir, 'package.json'), 'utf8')) as {
				name?: string; vssaros?: { module?: unknown };
			};
			assert.ok(manifest.name, `${dir} 的 package.json 没有 name`);
			return { dir, name: manifest.name!, isModule: typeof manifest.vssaros?.module === 'string' && manifest.vssaros.module.length > 0 };
		});
		// ⚠ 判据只收**模块插件** ✓：非模块插件（`vssaros-browser` / `vssaros-unreal` ✓）**不随包安装** ✗，
		//   把它们的行写进 preset 会让 preset 指向一个**没装的包** ⇒ 组合期就坏 ✗（第一次跑这条守卫就是被
		//   `@vssaros/dsh-unreal` 顶红的 ✓ —— 那次失败其实是守卫在提醒"判据要说清收哪一批" ✓）。
		const expectedNames = packages.filter(p => p.isModule).map(p => p.name).sort();
		assert.ok(expectedNames.length >= 7, `只算出 ${expectedNames.length} 个模块插件 ⇒ 判据可疑（下限 7）：${expectedNames.join(', ')}`);
		// 豁免名单自己也要被守：① 它点的名字必须**真的**在快照里注册了工具（否则是烂条目）；
		// ② 它点过的名字**不许**同时出现在 rows 里（两边都写 = 语义自相矛盾 ✗）；③ 名单不许膨胀。
		for (const [name, why] of HOST_PLANE_ONLY_ROWS) {
			assert.ok(expectedNames.includes(name), `例外名单里的 ${name} 已不在工具面快照里 ⇒ 删掉这条例外（理由：${why}）`);
			assert.ok(!rowNamesOf(rowsText).includes(name), `${name} 是 host-plane-only 例外，不许再写进 rows ✗（理由：${why}）`);
		}
		assert.ok(HOST_PLANE_ONLY_ROWS.size <= 2, `例外名单涨到 ${HOST_PLANE_ONLY_ROWS.size} 条 ⇒ 太容易变成"漏行就加例外"的抽屉，请重新核对 ✗`);
		const expectedRows = expectedNames.filter(name => !HOST_PLANE_ONLY_ROWS.has(name));
		assert.deepStrictEqual(rowNamesOf(rowsText), expectedRows,
			'我们的 preset 行名单与工具面快照不一致：\n'
			+ `  快照里"注册了工具的**模块**插件"=${expectedNames.join(', ')}\n`
			+ `  其中 host-plane-only 例外=${[...HOST_PLANE_ONLY_ROWS.keys()].join(', ') || '(none)'}\n`
			+ `  preset 行=${rowNamesOf(rowsText).join(', ')}\n`
			+ '⇒ 新增/删掉一个"给模型用"的模块时，两边都要改（这正是"每个 preset 的工具面 = 期望集合"的名单 ✓）');

		// 反向：非模块插件**不许**进 preset（它们不随包安装 ⇒ 列进去 = 组合期指向不存在的包 ✗）
		const nonModule = packages.filter(p => !p.isModule).map(p => p.name);
		for (const name of nonModule) {
			assert.ok(!rowNamesOf(rowsText).includes(name),
				`${name} 不是模块插件（不随包安装）⇒ 不能写进我们的 preset ✗（组合期会指向不存在的包）`);
		}
	});

	/**
	 * ★ PTC 实验 preset（2026-10-20）：它**必须**与 native 那份只差一行 `tool-presentation`。
	 *
	 * 为什么单独守：A/B 结论的有效性全靠"只有一个变量"。如果哪天有人往其中一份里加了行（或 rows 只写进一份），
	 * 两边就不再可比 —— 但那**不会**报错，只会让"PTC 省了 X token"变成一句无从归因的话 ✗。
	 */
	test('★ PTC 实验 preset 与 native 只差 `tool-presentation` 一行（否则 A/B 不可比）', function () {
		const root = repoRoot();
		if (!root) { this.skip(); }
		const text = fs.readFileSync(path.join(root!, AGENTS_REL, 'cordis.presets.yml'), 'utf8');
		// 按顶层 patch 项切块（每块以行首 `- insert:` 开始）
		const blocks = text.split(/\n(?=- insert:)/).filter(b => /^- insert:/.test(b));
		// ★ 2026-11-21：生成物是 **恰好 2 个** patch 项（native / ptc；`vssaros-full` 已退役删除）。
		//   按 preset id 认块保证 A/B 单变量可比；同时**钉住块数** —— 只按 id 认块时
		//   第三档被重新加回来不会红（而生成器自比断言会跟着一起变，见质量复盘 P2-1）✗。
		assert.strictEqual(blocks.length, 2, `生成物应恰好 2 个 patch 项，实际 ${blocks.length} 个（多出来的档位要先审 diff）`);
		const idOf = (block: string): string => {
			const m = block.match(/^[ \t]+- id: (preset-[\w-]+)[ \t]*$/m);
			return m ? m[1] : '';
		};
		const byId = new Map(blocks.map(b => [idOf(b), b]));
		for (const id of ['preset-vssaros-standard', 'preset-vssaros-ptc']) {
			assert.ok(byId.has(id), `生成物应有 ${id} 这个 patch 项（实际 ${[...byId.keys()].join('/')}）`);
		}
		const idsOf = (block: string): string[] => [...block.matchAll(/^ {10}- id: (\S+)\s*$/gm)].map(m => m[1]);
		const presentationOf = (block: string): unknown => {
			const m = block.match(/^ {10}- id: tool-presentation[\s\S]*?^ {14}mode: (\S+)\s*$/m);
			return m ? m[1] : undefined;
		};
		const native = byId.get('preset-vssaros-standard') ?? '';
		const ptc = byId.get('preset-vssaros-ptc') ?? '';
		const nativeIds = idsOf(native);
		const ptcIds = idsOf(ptc);
		assert.deepStrictEqual(presentationOf(native), undefined, 'native preset 不许带 `tool-presentation`（那会把它也变成 ptc ✗）');
		assert.strictEqual(presentationOf(ptc), 'ptc', 'PTC preset 的 `tool-presentation` 必须是 `mode: ptc`');
		assert.deepStrictEqual(ptcIds.filter(id => id !== 'tool-presentation'), nativeIds,
			'PTC preset 的行集合必须与 native 完全一致（只允许多出 `tool-presentation`）⇒ 否则 A/B 不是单变量 ✗');
		assert.ok(ptcIds.includes('tool-presentation'), 'PTC preset 里找不到 `tool-presentation` 行');
		assert.ok(ptcIds.length === nativeIds.length + 1, `PTC 只该多一行：native=${nativeIds.length}、ptc=${ptcIds.length}`);
	});

	test('★★ 双 plane 挂载的插件：`ctx.provide` 必须**幂等**（否则预设一激活就抛 ⇒ 会话整个起不来）', function () {
		// 为什么单列这条：同一个模块**既**在 host plane（`dsh-plugins/*/cordis.patch.yml` 插进 profile，
		// 启动即装）**又**在 preset plane（`preset-vssaros.rows.yml` ⇒ 生成物 `cordis.presets.yml`，
		// 会话选中它时**再 apply 一次**）—— `preset-vssaros.rows.yml` 的头部注释早就记着这个隐患
		// （"它们会被**重复挂载** ✗（页面/服务重复）"），但**没有守卫** ✗ ⇒ 2026-10-16 真机栽了：
		// 工作流 3.1 给插件加了 `ctx.provide('vssarosWorkflowEngine', …)` ⇒ 第二次 apply 抛
		// `service "…" has been registered` ⇒ **整个 preset 被判 invalid** ⇒ 凡是带它的会话
		// `session.start` 全失败（表现="点工作区 / worktree 切不过去"、界面上一句提示都没有 ✗✗）。
		// 判据：`ctx.provide(` 之前必须先**探测**一次（`ctx.reflect.get(name, false)` = 文档口径的
		// "不经 inject 要求地读"、不抛 ✓；`ctx.has(` 也算 ✓）。
		const root = repoRoot();
		if (!root) { this.skip(); }
		// ① host plane：谁有 `cordis.patch.yml`（有 = 启动即装；`disabled: true` = 那行已停用 ✓）
		const hostPlane: { name: string; dir: string; disabled: boolean }[] = [];
		for (const entry of fs.readdirSync(path.join(root!, PLUGINS_REL), { withFileTypes: true })) {
			if (!entry.isDirectory()) { continue; }
			const patchPath = path.join(root!, PLUGINS_REL, entry.name, 'cordis.patch.yml');
			if (!fs.existsSync(patchPath)) { continue; }
			const patch = fs.readFileSync(patchPath, 'utf8');
			for (const m of patch.matchAll(/^\s+name:\s*'(@vssaros\/[^']+)'\s*$/gm)) {
				hostPlane.push({ name: m[1], dir: entry.name, disabled: /^\s+disabled:\s*true\s*$/m.test(patch) });
			}
		}
		// 防空跑：patch 文件是这一族的采集面（少于 10 个 ⇒ 写法变了、本守卫静默失效 ✗）
		assert.ok(hostPlane.length >= 10, `只从 cordis.patch.yml 里认出 ${hostPlane.length} 个 host plane 行 ⇒ 采集面缩水 ✗`);
		const byName = new Map(hostPlane.map(h => [h.name, h]));
		const rows = rowNamesOf(fs.readFileSync(path.join(root!, AGENTS_REL, 'preset-vssaros.rows.yml'), 'utf8'));
		const twice = rows.map(n => byName.get(n)).filter((h): h is { name: string; dir: string; disabled: boolean } => !!h && !h.disabled);
		const disabledCount = rows.filter(n => byName.get(n)?.disabled === true).length;
		// 第 ③ 步（host 那几行 `disabled: true`）落地后本守卫自动变成"无可检"，但**采集面自检仍在** ✓
		if (disabledCount === 0) {
			assert.ok(twice.some(h => h.dir === 'vssaros-workflow'),
				'vssaros-workflow 应在"双 plane"名单里（这条守卫就是被它顶出来的 ✓）；名单变了请确认判据没失效 ✗');
		}
		// ② 逐个扫这些插件的源码：每个 `ctx.provide(` 之前必须有探测
		const offenders: string[] = [];
		const walkJs = (dir: string, out: string[] = []): string[] => {
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, e.name);
				if (e.isDirectory()) { walkJs(full, out); continue; }
				if (e.name.endsWith('.js')) { out.push(full); }
			}
			return out;
		};
		for (const { dir } of twice) {
			const libDir = path.join(root!, PLUGINS_REL, dir, 'lib');
			if (!fs.existsSync(libDir)) { continue; }
			for (const file of walkJs(libDir)) {
				// ⚠ 必须先剥注释（见 `stripComments` 的注释：本仓注释里就写着探测写法 ⇒ 不剥会假绿 ✗）
				const text = stripComments(fs.readFileSync(file, 'utf8'));
				// ★ 2026-11-11 收紧：`ctx.provide?.(` 也算注册（原来只认 `ctx.provide(` ⇒
				//   `vssaros-mcp` 的 OSV 服务从守卫眼皮底下溜过去，真机报「新建会话失败」✗✗）。
				for (const m of text.matchAll(/ctx\.provide(\?\.)?\(/g)) {
					const before = text.slice(Math.max(0, (m.index ?? 0) - 400), m.index ?? 0);
					// 合法幂等形态：探测后注册（reflect.get / has / get?.）或紧邻的 try{…}catch 兜住重复异常
					if (!/reflect\.get\(|ctx\.has\(|ctx\.get\?\.\(|ctx\.get\(|try\s*\{\s*$/.test(before)) {
						offenders.push(`${dir}/${path.basename(file)}：\`ctx.provide\` 之前没有探测（reflect.get / has / get）`);
					}
				}
			}
		}
		assert.deepStrictEqual(offenders, [],
			'双 plane 挂载的插件里 `ctx.provide` 必须先探测再提供 —— 第二次 apply 会抛 `has been registered`，'
			+ '整个 preset 被判 invalid、该 preset 的会话全部起不来 ✗：\n' + offenders.join('\n'));
		// ★ 2026-11-11 真机专项：`agent-preset/invalid: vssaros-mcp (@vssaros/dsh-mcp): service
		//   "vssarosMcpOsv" has been registered at <vssaros-mcp>` ⇒ 用户连「新建会话」都失败。
		//   上面是通用判据，这里再钉住 OSV 这一个具体服务，防止有人把探测删掉。
		const mcpSrc = stripComments(fs.readFileSync(
			path.join(root!, PLUGINS_REL, 'vssaros-mcp', 'lib', 'index.js'), 'utf8'));
		const mcpProvideAt = mcpSrc.indexOf("ctx.provide?.('vssarosMcpOsv'");
		assert.ok(mcpProvideAt > 0, 'vssaros-mcp 必须提供 vssarosMcpOsv 服务（商城的 OSV 预检依赖它）✗');
		assert.ok(/reflect\.get\('vssarosMcpOsv',\s*false\)/.test(mcpSrc.slice(0, mcpProvideAt)),
			'vssaros-mcp 的 OSV provide 前必须先 reflect.get 探测：本包 host/preset 双 plane 各 apply 一次，'
			+ '重复 provide 会让 cordis 抛错 ⇒ 整个 preset invalid ⇒ 新建会话失败 ✗');
	});

	test('★ 清单接线：bundle.patch 收录 preset 文件、files 覆盖生成物（否则装了也不加载 / 包里没有）', function () {
		const root = repoRoot();
		if (!root) { this.skip(); }
		const pkg = JSON.parse(fs.readFileSync(path.join(root!, AGENTS_REL, 'package.json'), 'utf8')) as {
			dsh?: { bundle?: { patch?: string[] } };
			files?: string[];
		};
		const patch = pkg.dsh?.bundle?.patch ?? [];
		assert.ok(patch.includes('./cordis.presets.yml'),
			`vssaros-agents 的 dsh.bundle.patch 必须收录 './cordis.presets.yml'（不收录 ⇒ profile 组合里不会有我们的 preset ✗）：现在=${patch.join(', ')}`);
		for (const f of ['preset-standard.baseline.yml', 'preset-vssaros.rows.yml', 'cordis.presets.yml']) {
			assert.ok((pkg.files ?? []).includes(f),
				`files 必须覆盖 ${f}（否则装出来的包里没有它 ⇒ 生成物白做 ✗）：现在=${(pkg.files ?? []).join(', ')}`);
		}
	});

	test('★ syncPresets 必须跨 apply 共享注册属主、前置稳定签名短路并去抖', function () {
		const root = repoRoot();
		if (!root) { this.skip(); }
		const src = stripComments(fs.readFileSync(path.join(root!, AGENTS_LIB), 'utf8'));
		assert.match(src, /function createRegistrar\(/, '缺少跨 apply 的注册属主工厂');
		assert.match(src, /const state = createState\(existingAgentsSvc\?\.registrar\);/, '第二次 apply 必须复用既有服务的 registrar');
		assert.match(src, /registrar: state\.registrar,/, 'vssarosAgents 服务必须把 registrar 暴露给后续 plane');
		const quickAt = src.indexOf("const sourceSig = await measure('source-signature', () => quickScanSignatureOf(config));");
		const scanAt = src.indexOf("const scan = await measure('agent-scan', () => scanAgentsFromConfig(config, undefined));");
		assert.ok(quickAt > 0 && scanAt > quickAt, '廉价稳定签名必须在全量扫描之前计算，外层计时不改变顺序');
		assert.match(src, /r\.sourceSig === sourceSig && cache && state\.registered\.size > 0/, '必须有前置稳定签名短路');
		assert.match(src, /mark\('跳过（扫描签名未变）'\)/, '签名未变时必须明确记录跳过');
		assert.match(src, /r\.cache = \{/, '成功轮必须缓存 scan/diagnostics/roster');
		assert.match(src, /r\.dirty = false;/, '成功轮必须清 dirty；失败轮保持 dirty');
		assert.ok(!/registeredKeys|eagerKeys\s*\?\s*\[|lazyFilled:/.test(src.slice(src.indexOf('const signature = sourceSig'), src.indexOf('const gate ='))),
			'稳定签名不许再包含 registeredKeys / eagerKeys / lazyFilled 等运行期输出态');
		assert.match(src, /const SYNC_DEBOUNCE_MS = 100;/, '页面/后台同步必须走有界 trailing debounce');
		assert.match(src, /syncSerial\(state, state\.presets, config, \{ force: true, reason \}\)/, 'lazy 补齐必须 force 绕过缓存并保留触发来源');
		assert.match(src, /phase === 'phase2\/fill' \? Math\.min\(3, work\.length\) : 1/, '只有后台 fill 可有界并发，启动两阶段仍串行');
		assert.match(src, /await Promise\.all\(Array\.from\(\{ length: concurrency \}, worker\)\)/, '并发必须等全部完成再算同步结束');
		assert.match(src, /for \(const findings of ordered\)/, '诊断必须按原顺序归并，不能按完成顺序');
		assert.match(src, /state\.registrar\.pendingBootSync = reason/, 'appReady 前的页面请求只能排队，不能启动 CPU 密集补齐');
		assert.match(src, /flushPendingBootSync\(\)/, 'boot 完成后必须兑现排队的首轮补齐');
		assert.ok(!/await syncPresets\(state, state\.presets, config\)/.test(src),
			'写操作后不许再裸调 syncPresets（会绕过 syncing 去重，起并发全量注册）');
		assert.match(src, /await syncSerial\(state, state\.presets, config\)/, '写操作后的刷新必须走串行同步');
	});
});
