#!/usr/bin/env node
// @vssaros/dsh-marketplace — S2c 发布/下架守卫（★ 2026-10-22）
//
// 守什么：`publish` / `deletePackage` / `deleteVersion` 在 **dsh 侧自持**完成
//   ① 打包成**目录镜像**（`<数据根>/<kind根>/<id>/` 整个进去），manifest 关键字段被强制覆盖
//   ② `manifest.id` 必须等于 slug、`kind` 一致（服务端 `validateManifestKind` 的硬要求）
//   ③ 建包 409（slug 已被占用）要**容忍**（那是在更新已有包），其它错误必须抛
//   ④ 上传走 raw tar.gz + `X-Changelog`（服务端 `/versions/raw` 的契约）
//   ⑤ 体积超上限要**提前拒**（别等服务端 413）
//   ⑥ 下架两个 op 打对应的 DELETE
//   ⑦ 排除依赖/备份目录（node_modules / .git / .upgrade-backup）
//
// 全程假 HTTP + 真临时目录，不联网、不启 Host ✓
// 跑法：node dsh-plugins/vssaros-marketplace/test/run-marketplace-publish-check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.resolve(HERE, '..', 'lib');

const { listTarGzEntries } = await import(pathToFileURL(path.join(LIB, 'tar.js')).href);
const { PUBLISHABLE_KINDS, preparePublishBundle, publishVersion, deletePackage, deleteVersion, collectDir, localRootOf } =
	await import(pathToFileURL(path.join(LIB, 'publisher.js')).href);

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
	if (ok) { pass++; console.log(`  ok   ${name}`); }
	else { fails.push(name); console.log(`  FAIL ${name}${detail ? `  — ${detail}` : ''}`); }
};

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vssaros-mp-pub-'));
console.log('★ S2c 发布/下架守卫（dsh 侧自持）\n');

/** 造一个本地 skill 目录（含作者写的 manifest、子目录、以及要排除的东西）。 */
function makeSkill(localId, version, extra = {}) {
	const dir = path.join(dataRoot, 'skills', localId);
	fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${localId}\ndescription: 演示\n---\n\n正文\n`);
	fs.writeFileSync(path.join(dir, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n');
	// 作者写的 manifest（name/description 应被**保留**，kind/id/version/files 应被覆盖）
	fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
		kind: 'skill', id: 'WRONG-ID', name: '作者起的名字', description: '作者写的介绍', version: '0.0.0',
		files: ['stale'],
	}));
	// 应被排除的目录
	fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'index.js'), 'x');
	fs.mkdirSync(path.join(dir, '.upgrade-backup'), { recursive: true });
	fs.writeFileSync(path.join(dir, '.upgrade-backup', 'old.md'), 'old');
	for (const [k, v] of Object.entries(extra)) { fs.writeFileSync(path.join(dir, k), v); }
	return dir;
}

// ── ① 目录镜像 + manifest 强制覆盖 ──────────────────────────────
{
	makeSkill('demo-skill', '1.2.0');
	const prepared = await preparePublishBundle({ dataRoot, kind: 'skill', localId: 'demo-skill', version: '1.2.0' });
	check('① manifest.id 被强制改成 slug（服务端要求 id===slug）', prepared.manifest.id === 'demo-skill', prepared.manifest.id);
	check('① manifest.kind 被强制写成 skill', prepared.manifest.kind === 'skill');
	check('① manifest.version 用本次发布版本（不是目录里那个 0.0.0）', prepared.manifest.version === '1.2.0', prepared.manifest.version);
	check('① 作者写的 name/description 被**保留**', prepared.manifest.name === '作者起的名字' && prepared.manifest.description === '作者写的介绍');
	check('① files 是实际打包的相对路径', Array.isArray(prepared.manifest.files) && prepared.manifest.files.includes('SKILL.md') && prepared.manifest.files.includes('scripts/run.sh'));

	const entries = (await listTarGzEntries(prepared.gzBuffer)).files.map(f => f.path).sort();
	check('① 包内是目录镜像（含 SKILL.md + scripts）', entries.includes('SKILL.md') && entries.includes('scripts/run.sh'), entries.join(','));
	check('① 包内只有一份 manifest.json（旧的不重复）', entries.filter(p => p === 'manifest.json').length === 1);
	check('① 排除了 node_modules / .upgrade-backup', !entries.some(p => p.startsWith('node_modules') || p.startsWith('.upgrade-backup')), entries.join(','));
	// ⚠ 解压是 async ⇒ 这个 IIFE 必须 async + await（不是笔误）
	const manifestInPack = await (async () => {
		const raw = (await listTarGzEntries(prepared.gzBuffer)).files.find(f => f.path === 'manifest.json');
		return JSON.parse(raw.data.toString('utf8'));
	})();
	check('① 包内 manifest.json 与返回值一致',
		manifestInPack.id === 'demo-skill' && manifestInPack.version === '1.2.0');

	// 确定性：同样内容 ⇒ 同样字节（发布前比对依赖它）
	const again = await preparePublishBundle({ dataRoot, kind: 'skill', localId: 'demo-skill', version: '1.2.0' });
	check('① 打包确定性（同内容同字节）', again.gzBuffer.equals(prepared.gzBuffer));
}

// ── ② workflow 已不是商品类型（2026-11-10）────────────────────
{
	let wfThrew = '';
	try { await preparePublishBundle({ dataRoot, kind: 'workflow', localId: 'demo-wf', version: '2.0.0' }); }
	catch (e) { wfThrew = String(e.message ?? e); }
	check('② workflow 不再可发布（如实报不支持这一类）', /不支持发布这一类/.test(wfThrew), wfThrew);

	// ⚠ agent **不可**由 dsh 侧发布（2026-10-22 收窄）：包格式是 `agent.json`，
	//   只有 IDE 侧 `agentInstaller.preparePack` 会正确组装（含嵌套 configHtml）⇒
	//   dsh 侧打目录镜像会让"别人装不上"✗
	fs.mkdirSync(path.join(dataRoot, 'agents', 'demo-agent'), { recursive: true });
	fs.writeFileSync(path.join(dataRoot, 'agents', 'demo-agent', '.agent.md'), '---\nname: demo-agent\n---\n\n人设\n');
	// ★ 2026-10-22 晚：agent **已可发布**（目录镜像含 `.agent.md`，IDE 侧安装器也已认它）
	const ag = await preparePublishBundle({ dataRoot, kind: 'agent', localId: 'demo-agent', version: '3.0.0' });
	check('② agent 可发布（目录镜像：.agent.md 原样进包）',
		ag.manifest.kind === 'agent'
		&& (await listTarGzEntries(ag.gzBuffer)).files.some(f => f.path === '.agent.md'));
	// ★ 2026-10-23：mcp 也能由 dsh 侧打包（目录镜像，入口 config.json）
	// ★ 2026-10-31：加 knowledge（服务端 kinds.ts 早已支持，且线上已有 2 个知识库包）
	check('② PUBLISHABLE_KINDS = skill / agent / mcp / knowledge',
		PUBLISHABLE_KINDS.join(',') === 'skill,agent,mcp,knowledge', PUBLISHABLE_KINDS.join(','));
}

// ── ③ 本地没有 / 空目录 / slug 非法 ⇒ 如实报错 ─────────────────
{
	let threw = '';
	try { await preparePublishBundle({ dataRoot, kind: 'skill', localId: 'nope', version: '1.0.0' }); }
	catch (e) { threw = String(e.message ?? e); }
	check('③ 本地没有这个资源 ⇒ 报错并给出路径', threw.includes('本地没有这个资源') && threw.includes('nope'), threw);

	fs.mkdirSync(path.join(dataRoot, 'skills', 'empty-skill'), { recursive: true });
	let threw2 = '';
	try { await preparePublishBundle({ dataRoot, kind: 'skill', localId: 'empty-skill', version: '1.0.0' }); }
	catch (e) { threw2 = String(e.message ?? e); }
	check('③ 空目录 ⇒ 拒绝发布空包', threw2.includes('没有文件'), threw2);

	let threw3 = '';
	try { await preparePublishBundle({ dataRoot, kind: 'workbench', localId: 'x', version: '1.0.0' }); }
	catch (e) { threw3 = String(e.message ?? e); }
	check('③ workbench 不走 bundle 发布（外部发布源）', threw3.includes('不支持发布这一类'), threw3);
}

// ── ④ 建包 409 容忍 / 其它错误抛出 / 上传契约 ──────────────────
{
	const calls = [];
	function fakeMarket({ createStatus = 200 } = {}) {
		return {
			request: async (method, urlPath, body) => {
				calls.push({ kind: 'request', method, urlPath, body });
				if (urlPath === '/packages') {
					if (createStatus === 409) { throw new Error('slug "demo-skill" 已被占用'); }
					if (createStatus === 500) { throw new Error('HTTP 500'); }
					return { ok: true };
				}
				return { ok: true };
			},
			upload: async (urlPath, buffer, opts) => {
				calls.push({ kind: 'upload', urlPath, bytes: buffer.length, changelog: opts?.changelog });
				// 服务端 `/versions/raw` 会回 `{ version }`；这里回 undefined 是**故意**的：
				// 用来验证 publisher 在"服务端没回版本"时会**回落到本地版本**（不写空串）✓
				return undefined;
			},
		};
	}

	const m1 = fakeMarket();
	const r1 = await publishVersion({ market: m1, dataRoot, kind: 'skill', localId: 'demo-skill', version: '1.2.0', changelog: '首个版本' });
	check('④ 新包：先建包再传版本（顺序正确）',
		calls[0]?.urlPath === '/packages' && calls[1]?.kind === 'upload', JSON.stringify(calls.map(c => c.urlPath ?? c.kind)));
	check('④ 上传走 /versions/raw 并带 changelog', calls[1]?.urlPath === '/packages/demo-skill/versions/raw' && calls[1]?.changelog === '首个版本');
	check('④ 回执带 created/version/bytes', r1.created === true && r1.version === '1.2.0' && r1.bytes > 0);

	calls.length = 0;
	const m2 = fakeMarket({ createStatus: 409 });
	// ⚠ 用 try/catch 包起来：拿掉容忍逻辑时这里会抛 ⇒ 要**优雅报红**而不是让整个脚本崩掉
	//   （崩溃会让后面的用例全不跑 ⇒ 守卫的信息量骤降 ✗）
	let r2;
	let takenThrew = '';
	try { r2 = await publishVersion({ market: m2, dataRoot, kind: 'skill', localId: 'demo-skill', version: '1.3.0' }); }
	catch (e) { takenThrew = String(e.message ?? e); }
	check('④ 建包 409（slug 已被占用）⇒ 容忍并继续发版本',
		!takenThrew && r2?.created === false && r2?.version === '1.3.0',
		takenThrew ? `抛出了：${takenThrew}` : JSON.stringify(r2));

	calls.length = 0;
	const m3 = fakeMarket({ createStatus: 500 });
	let threw = '';
	try { await publishVersion({ market: m3, dataRoot, kind: 'skill', localId: 'demo-skill', version: '1.4.0' }); }
	catch (e) { threw = String(e.message ?? e); }
	check('④ 建包 500 ⇒ 如实抛出（不假装发成功）', threw.includes('500') && !calls.some(c => c.kind === 'upload'), threw);
}

// ── ⑤ 下架两个 op ─────────────────────────────────────────────
{
	const calls = [];
	const m = {
		request: async (method, urlPath) => { calls.push({ method, urlPath }); return { ok: true }; },
		upload: async () => ({ ok: true }),
	};
	await deletePackage({ market: m, slug: 'demo-skill' });
	check('⑤ deletePackage 打 DELETE /packages/:slug', calls[0]?.method === 'DELETE' && calls[0]?.urlPath === '/packages/demo-skill');
	await deleteVersion({ market: m, slug: 'demo-skill', version: '1.0.0' });
	check('⑤ deleteVersion 打 DELETE /packages/:slug/versions/:v',
		calls[1]?.method === 'DELETE' && calls[1]?.urlPath === '/packages/demo-skill/versions/1.0.0');
	let threw = '';
	try { await deleteVersion({ market: m, slug: 'x' }); } catch (e) { threw = String(e.message ?? e); }
	check('⑤ 少参数如实报错', threw.includes('需要 slug 与 version'), threw);
}

// ── ⑥ collectDir 的排除规则（单独可测）─────────────────────────
{
	const dir = makeSkill('excl-skill', '1.0.0');
	const files = await collectDir(dir);
	check('⑥ collectDir 排除 node_modules / .upgrade-backup',
		!files.some(f => f.path.startsWith('node_modules') || f.path.startsWith('.upgrade-backup')),
		files.map(f => f.path).join(','));
	check('⑥ collectDir 用 / 分隔的相对路径', files.every(f => !f.path.includes('\\')));
	check('⑥ localRootOf 三类根正确',
		localRootOf(dataRoot, 'skill') === path.join(dataRoot, 'skills')
		&& localRootOf(dataRoot, 'agent') === path.join(dataRoot, 'agents')
		&& localRootOf(dataRoot, 'mcp') === path.join(dataRoot, 'mcp'));
	let wfRootThrew = '';
	try { localRootOf(dataRoot, 'workflow'); }
	catch (e) { wfRootThrew = String(e.message ?? e); }
	check('⑥ workflow 不再有本地发布根（商品类型已移除）', /不支持发布这一类/.test(wfRootThrew), wfRootThrew);
}

// ── ⑨ 本地可发布资源的枚举（发布表单的数据源）────────────────────
{
	const { listPublishables } = await import(pathToFileURL(path.join(LIB, 'localResources.js')).href);
	const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vssaros-mp-pubables-'));
	// 正常的 skill（frontmatter 带 version）
	fs.mkdirSync(path.join(root2, 'skills', 'ok-skill'), { recursive: true });
	fs.writeFileSync(path.join(root2, 'skills', 'ok-skill', 'SKILL.md'), '---\nname: ok-skill\nversion: 2.1.0\n---\n\n正文\n');
	// 缺 SKILL.md ⇒ 不该列出（发布必失败）
	fs.mkdirSync(path.join(root2, 'skills', 'no-entry'), { recursive: true });
	fs.writeFileSync(path.join(root2, 'skills', 'no-entry', 'README.md'), 'x');
	// 备份目录 ⇒ 跳过
	fs.mkdirSync(path.join(root2, 'skills', '.upgrade-backup', 'old'), { recursive: true });
	// ★ 2026-11-10：本机仍可能有 workflows 目录（工作流工作台），但不该被商城列为可发布资源
	fs.mkdirSync(path.join(root2, 'workflows', 'ok-wf'), { recursive: true });
	fs.writeFileSync(path.join(root2, 'workflows', 'ok-wf', 'workflow.json'), JSON.stringify({ id: 'ok-wf', version: '3.2.1' }));
	// 普通文件（不是目录）⇒ 跳过
	fs.writeFileSync(path.join(root2, 'skills', 'stray.txt'), 'x');
	// ★ 2026-10-22 晚：agent **可以**发布了 ⇒ 这个目录应该出现在列表里（入口是 `.agent.md`）
	fs.mkdirSync(path.join(root2, 'agents', 'some-agent'), { recursive: true });
	fs.writeFileSync(path.join(root2, 'agents', 'some-agent', '.agent.md'), '---\nid: some-agent\nname: a\nversion: 4.5.6\n---\n');

	const list = await listPublishables(root2);
	check('⑨ 列出正常的 skill（带 frontmatter 版本）',
		list.some(it => it.kind === 'skill' && it.localId === 'ok-skill' && it.version === '2.1.0'), JSON.stringify(list));
	check('⑨ 不再列出 workflow 资源（已不是商品类型）', !list.some(it => it.kind === 'workflow'), JSON.stringify(list));
	check('⑨ 跳过缺关键文件的目录（发布必失败的不列）', !list.some(it => it.localId === 'no-entry'));
	check('⑨ 跳过 `.upgrade-backup` 与普通文件', !list.some(it => it.localId === '.upgrade-backup' || it.localId === 'stray.txt'));
	// ★ 2026-10-22 晚：agent 已可发布 ⇒ **应该**列出（且版本从 `.agent.md` 的 frontmatter 读）
	check('⑨ **列**出 agent（入口 `.agent.md`，版本从 frontmatter 读）',
		list.some(it => it.kind === 'agent' && it.localId === 'some-agent' && it.version === '4.5.6'),
		JSON.stringify(list.map(i => `${i.kind}:${i.localId}@${i.version}`)));
	fs.rmSync(root2, { recursive: true, force: true });
}

// ── ⑩ 页面的"发布"入口：按钮 / 表单 / 事件必须齐全 ────────────────
//   背景：能力做了但**没有 UI 入口**，用户就"上传不了"（用户明确要求"可上传"）✗
//   ⇒ 源码级钉住：工具栏有发布按钮、表单有资源/版本/说明三个字段、事件有打开/关闭/提交 ✓
{
	const clientSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const idxSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
	// ⚠ 判据一律**契约级**（文案 / 调的 op / 组件职责），**不绑实现细节**。
	//   教训：这些断言原本写的是 `data-openpublish` / `vs-mp-pub-pick` 这类**DOM 属性名**，
	//   页面从原生 DOM 换成 React 后 **13 条全部假红** —— 绑实现细节的守卫会惩罚重构 ✗
	check('⑨ 页面有「发布」按钮（否则能力做了也没入口）',
		clientSrc.includes("'发布'") && clientSrc.includes("'发布中…'"));
	check('⑨ 发布表单三要素齐全（资源 / 版本 / 更新说明）',
		/\bpick\b/.test(clientSrc) && /\bversion\b/.test(clientSrc) && /\bchangelog\b/.test(clientSrc)
		&& clientSrc.includes('PublishDrawer'));
	check('⑨ 表单数据来自 Host 的 publishables op（不让用户手打 id）',
		clientSrc.includes("action('publishables'") && idxSrc.includes("'publishables'"));
	check('⑨ 版本为空时**前端就拦**（不发一个注定失败的请求）',
		/if \(!version\) \{[\s\S]{0,160}return;/.test(clientSrc));
	// ⚠ 契约级：不绑"一次写完参数字面量"的写法（重构后改成先构造 params 再传）
	check('⑨ 提交走 publish op 且参数含 kind / localId / version / changelog',
		/params\s*=\s*\{\s*kind:[^}]*localId:[^}]*version:/.test(clientSrc)
		&& clientSrc.includes("action('publish', params)"));
	check('⑨ GitHub 源模式下会把 source 一起提交（本体不打包）',
		/params\.source\s*=/.test(clientSrc));
}

// ── ⑫ 页面必须是 **React** 实现（2026-10-22 用户要求重写）──────────────
//   为什么守这条：自托管页**不在** dsh 的 chunk 装载器里 ⇒ 不能 `require("react")`
//   ⇒ 必须自带 UMD（vendor 两个文件 + 页面按序引入）⇒ 少了任何一个都是**白屏** ✗
{
	const clientSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const idxSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
	const vendorDir = path.resolve(HERE, '..', 'lib', 'vendor');

	check('⑫ 页面用 React（全局 React + createRoot）',
		clientSrc.includes('window.React') && /ReactDOM\.createRoot\(/.test(clientSrc));
	check('⑫ React 缺装载时**如实报错**（不静默白屏）',
		/clientSrc/.test('') === false && /没有装载成功/.test(clientSrc));
	check('⑫ vendor 里有 React 与 ReactDOM（自托管页自带，不依赖别人的 vendor）',
		fs.existsSync(path.join(vendorDir, 'react.production.min.js'))
		&& fs.existsSync(path.join(vendorDir, 'react-dom.production.min.js')));
	check('⑫ Host 有发 vendor 的路由', /vendor\/react\.js/.test(idxSrc) && /vendor\/react-dom\.js/.test(idxSrc));
	check('⑫ 页面按 react → react-dom → client.js 的**顺序**引入（顺序错就是白屏）', (() => {
		const m = /<\/body>/.test(idxSrc);
		const iReact = idxSrc.indexOf('vendor/react.js');
		const iDom = idxSrc.indexOf('vendor/react-dom.js');
		const iClient = idxSrc.indexOf('}/client.js');
		return m && iReact > 0 && iDom > iReact && iClient > iDom;
	})());
	check('⑫ client.js 是**普通 script**（不是 ESM：自托管页没有 import 解析）',
		!/^\s*import\s+[\s\S]{0,200}from\s+'/m.test(clientSrc) && !/^\s*export\s+/m.test(clientSrc));
}

// ── ⑪ 分页与编辑：页面与 Host 必须真的接上 ──────────────────────
{
	const clientSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const idxSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
	const mcSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketClient.js'), 'utf8');

	// 分页：商城里单类 500+ 条 ⇒ 不分页等于看不到大部分 ✗
	check('⑪ list 支持分页（page/pageSize 都发给服务端）',
		/qs\.set\('page',\s*String\(opts\.page\)\)/.test(mcSrc) && /qs\.set\('pageSize'/.test(mcSrc));
	check('⑪ Host 把 page 透传给 client', /params\.page > 0 \? \{ page: params\.page \}/.test(idxSrc));
	check('⑪ 页面有「加载更多」且是**追加**（不清空已看到的）',
		clientSrc.includes('加载更多') && /fetchPage\([^)]*,\s*true\)/.test(clientSrc));
	check('⑪ 换页签/改搜索时从第一页重来', /fetchPage\(1,\s*false\)/.test(clientSrc));
	check('⑪ 加载更多按真实页码判断，DOM 保留窗口有界',
		/pageRef\.current \* PAGE_SIZE < total/.test(clientSrc) && /mergePage\(prev, got\)\.slice\(-180\)/.test(clientSrc));

	// 编辑元数据（作者/管理员）—— "可维护"的另一半
	check('⑪ 页面有「编辑信息」按钮且按 permissions.canEdit 渲染',
		clientSrc.includes('编辑信息') && /perm\.canEdit === true/.test(clientSrc));
	check('⑪ Host 有 updatePackage op（纯 HTTP，服务端 assertAuthor 判权）',
		idxSrc.includes("op === 'updatePackage'") && mcSrc.includes('async function updatePackage'));
	// ⚠ 契约级：映射已收进 `shape.js` 的 `toPackageDetail`（不再写在 index.js 里）
	const shapeSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'shape.js'), 'utf8');
	// ⚠ 允许带第二参数：2026-10-29 起 detail 还要带上 `installedVersion`（详情抽屉标"已安装"）
	check('⑪ detail 带 visibility/featured（否则编辑表单回显错、可见性每次被重置）',
		/visibility: p\.visibility \?\? 'public'/.test(shapeSrc)
		&& /featured: p\.featured === true/.test(shapeSrc)
		&& /toPackageDetail\(pkg[,)]/.test(idxSrc));
	check('⑪ 编辑表单是**受控组件**（React 下 value+onChange ⇒ 不会再出现"打字被渲染吞掉"）',
		/EditDrawer/.test(clientSrc) && /onChange:\s*function \(e\) \{ props\.onChange\(\{ name:/.test(clientSrc));

	// 排序（服务端原生支持 recent|popular|name ⇒ 列表一长就必需）
	check('⑪ client 发 sort 参数', /qs\.set\('sort', opts\.sort\)/.test(mcSrc));
	check('⑪ Host **只透传三个合法值**（非法值不传 ⇒ 用服务端默认，不报错）',
		/params\.sort === 'recent' \|\| params\.sort === 'popular' \|\| params\.sort === 'name'/.test(idxSrc));
	check('⑪ 页面有排序下拉且切排序重新拉第一页',
		clientSrc.includes('最热') && /setSort\(e\.target\.value\)/.test(clientSrc));

	// 分类筛选（服务端 category 参数；分类清单从已加载列表累积提取，不加后端接口）
	check('⑪ 分类筛选把 category 传给 Host', /params\.category = category/.test(clientSrc));
	check('⑪ 分类清单**累积**提取（加载更多后下拉项不跳变）',
		/known\[c\] = true/.test(clientSrc) || /new Set\(state\.categories\)/.test(clientSrc));
	check('⑪ 切 kind 时清空分类（不同类型的分类是两套，留着会"选了就空列表"）',
		/setKind\(id\);[\s\S]{0,80}setCategory\(''\)/.test(clientSrc));
	check('⑪ 分类少于 2 个时不显示（只有一个分类是噪音）',
		/cats\.length < 2 && !category/.test(clientSrc));
}

// ── ⑬ 页面**必须自带底色**（2026-10-23 真机"白屏"的根因，防回归）──────────
//   实测：CSS 变量不跨 iframe 继承 ⇒ 页面原先没有自己的背景色 ⇒ 宿主给白底时
//   浅色文字落在白底上 ⇒ 对比度 ≈1.2:1 ⇒ **看着像白屏** ✗
//   ⇒ 页面必须自带不透明底色，不依赖宿主变量 ✓
//
// ★ 2026-11-10 更新判据（别绑实现细节）：底色改由**主题变量**提供，深浅各有一套
//   不透明兜底 ⇒ 既防"白屏"，也允许跟随 dsh「外观」。
//   旧断言要求 `background:#xxxxxx` / `color-scheme:dark` 写死 ⇒ 会把正确的
//   主题跟随实现判红（这正是"写死值导致颜色不跟随"的根因，守卫不该反过来保护它）。
{
	const css = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'page.css'), 'utf8')
		.replace(/\/\*[\s\S]*?\*\//g, '');
	// 抓 `html, body { ... }` 这一段（允许中间有换行与空格）
	const block = /html\s*,\s*body\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? '';
	check('⑬ page.css 定义了 html/body 块（页面自带底色，不靠宿主）', block.length > 0);
	check('⑬ html/body 的底色走主题变量（不是 transparent，也不是写死色）',
		/background\s*:\s*var\(--vs-mp-bg\)/.test(block), block.slice(0, 120));
	check('⑬ html/body 有明确的前景色（不能靠继承宿主的黑字）',
		/color\s*:\s*var\(--vs-mp-fg\)/.test(block));
	// 变量必须有**不透明兜底**：宿主变量缺失时若变成透明 ⇒ 白屏复发
	const lightBlock = /@media\s*\(prefers-color-scheme:\s*light\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
	check('⑬ 深浅两档的底色都有不透明兜底（变量缺失时仍不透明）',
		/--vs-mp-bg\s*:\s*var\([^)]*#[0-9a-fA-F]{6}/.test(css)
		&& /--vs-mp-bg\s*:\s*var\([^)]*#[0-9a-fA-F]{6}/.test(lightBlock), lightBlock.slice(0, 120));
	check('⑬ 深浅两档都声明 color-scheme（滚动条/表单控件跟着当前明暗）',
		/color-scheme\s*:\s*dark/.test(css) && /color-scheme\s*:\s*light/.test(css));
	check('⑬ #vs-mp-root 有 min-height（内容少时不露透明区 = 另一种"白屏"）',
		/#vs-mp-root\s*\{[\s\S]{0,160}min-height\s*:\s*100vh/.test(css));
}

// ── ⑭ 商品图标（2026-10-23：用户要"item 有图像显示，可懒加载"）────────────
//   实测服务端**没有封面字段**，`icon` 全是同一个默认 emoji ⇒ 光显示 icon 等于没有图像信息 ✗
	//   ⇒ 判据：图片走**原生懒加载**、失败要退回类型 emoji（不留空格子/破图/报错）、空值按类型兜底
{
	const page = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const css = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'page.css'), 'utf8');

	// 卡片一次 + 详情一次（至少两处调用）⇒ split 会得到 3 段
	const iconCallCount = page.split('h(PkgIcon').length - 1;
	check('⑭ 有图标组件 PkgIcon，且卡片/详情都用它',
		/function\s+PkgIcon\s*\(/.test(page) && iconCallCount >= 2,
		`定义=${/function\s+PkgIcon\s*\(/.test(page)} 调用=${iconCallCount}`);
	check('⑭ 图片走**原生懒加载**（loading=lazy + decoding=async）',
		/loading:\s*'lazy'/.test(page) && /decoding:\s*'async'/.test(page));
	const iconSrc = page.slice(page.indexOf('function PkgIcon(props)'), page.indexOf('function PkgCover(props)'));
	check('⑭ 原始图标失败退回类型 emoji，不显示失败文案',
		/onError:\s*function\s*\(\)\s*\{\s*failed\[1\]\(true\)/.test(iconSrc)
		&& iconSrc.includes('KIND_EMOJI') && !iconSrc.includes("'图标失败'"));
	check('⑭ 外链图片带 no-referrer（否则部分站点防盗链会 403）',
		/referrerPolicy:\s*'no-referrer'/.test(page));
	check('⑭ 只把 http(s)/data:image 当图片，其余（emoji/短文本）当文字',
		/\^\(https\?:\\\/\\\/\|data:image\\\/\)/i.test(page));
	check('⑭ 空 icon 按类型兜底 emoji，不留空格子',
		iconSrc.includes('KIND_EMOJI') && !iconSrc.includes("'无图标'") && !iconSrc.includes('vs-mp-asset-missing'));
	check('⑭ Logo 保留原始地址，图片样式无滤镜', iconSrc.includes('src: raw') && /\.vs-mp-icon img, \.vs-mp-cover img\s*\{[^}]*filter:\s*none/.test(css));
	check('⑭ 图标格尺寸固定，懒加载前后不跳版', /\.vs-mp-icon\s*\{[^}]*width:\s*38px[^}]*height:\s*38px/.test(css));
	check('⑭ 卡片顶部是「图标 + 标签/标题」横向布局',
		/\.vs-mp-card-top\s*\{[^}]*display:\s*flex/.test(css) && page.includes("'vs-mp-card-top'"));
}

// ── ⑮ 商品缩略图（2026-10-23：参考 colorskill 的 gallery 布局）──────────────
//   数据来源：`tools/fetch-covers.mjs` 从 Cola Skill 页面的 `og:image` 抓来写进 `icon`
//   （131 个商品已回填）。前端只要"icon 是图片地址"就渲染缩略图 ✓
{
	const page = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const css = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'page.css'), 'utf8');
	const toolPath = path.resolve(HERE, '..', 'tools', 'fetch-covers.mjs');
	const tool = fs.existsSync(toolPath) ? fs.readFileSync(toolPath, 'utf8') : '';

	check('⑮ 有缩略图组件 PkgCover，且卡片/详情都用它',
		/function\s+PkgCover\s*\(/.test(page) && page.split('h(PkgCover').length - 1 >= 2);
	check('⑮ 缩略图同样**懒加载**（一页几十张图，必须 lazy）',
		/loading:\s*'lazy'/.test(page) && /decoding:\s*'async'/.test(page));
	const card = page.slice(page.indexOf('function Card(props)'), page.indexOf('function Drawer(props)'));
	check('⑮ 图标和缩略图各司其职，都展示原始资源', card.includes('h(PkgCover') && card.includes('h(PkgIcon') && !/hasCover\s*\?\s*null\s*:\s*h\(PkgIcon/.test(card));
	check('⑮ 封面尺寸固定 16:9（懒加载前后不跳版）',
		/\.vs-mp-cover\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/.test(css));
	check('⑮ 封面完整展示原图，不裁切或染色', /\.vs-mp-icon img, \.vs-mp-cover img\s*\{[^}]*object-fit:\s*contain/.test(css));
	check('⑮ 卡片里封面贴边，抵消新卡片内距', /\.vs-mp-cover\s*\{[^}]*margin:\s*-14px\s+-14px/.test(css));

	// 抓取工具：必须从 Cola Skill 取 og:image，且幂等（只补没有真图的）
	check('⑮ 有抓取工具 tools/fetch-covers.mjs', tool.length > 0, toolPath);
	check('⑮ 抓取工具从 og:image 取图（twitter:image 兜底）',
		/og:image/i.test(tool) && /twitter:image/i.test(tool));
	check('⑮ 抓取工具只处理 Cola Skill 链接的商品（不瞎抓）',
		/colaskill\\?\.com/i.test(tool));
	check('⑮ 抓取工具**幂等**：已是图片地址就跳过（`--force` 才覆盖）',
		/--force/.test(tool) && /isImageIcon/.test(tool));
	check('⑮ 抓取工具用 OSS 缩略参数 w_480（不用 1920 原图拖慢列表）',
		/THUMB_WIDTH\s*=\s*480/.test(tool) && /x-oss-process/i.test(tool));
	check('⑮ 抓取工具是运维脚本（不进 files 白名单，不随插件分发）', (() => {
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
		return !pkg.files.some(f => f.startsWith('tools/'));
	})());
}

// ── ⑯ 公开市场工作台同步（2026-10-23：把「设置→工作台商城」的数据爬进我们商城）──
//   数据源 = `https://market.dshdesktop.com/index.json`（协议 v2）
//   IDE 的「设置→工作台商城」读的就是它；dsh Host 的 `/x/market/api/catalog` 只是它的快照+策展
{
	const toolPath = path.resolve(HERE, '..', 'tools', 'sync-market-workbenches.mjs');
	const tool = fs.existsSync(toolPath) ? fs.readFileSync(toolPath, 'utf8') : '';

	check('⑯ 有公开市场同步脚本', tool.length > 0, toolPath);
	check('⑯ 数据源是官方市场目录（可覆盖，便于换环境/测试）',
		/market\.dshdesktop\.com\/index\.json/.test(tool) && /MARKET_CATALOG/.test(tool));
	check('⑯ 读的是协议 v2 的 `workbenches`（也兼容 `items`）',
		/catalog\.workbenches/.test(tool) && /catalog\.items/.test(tool));
	check('⑯ slug 用 `owner-repo`（不同人同名仓库不会撞车）',
		/function slugOf\(/.test(tool) && /item\?\.id/.test(tool) && /replace\(\/\[\^a-z0-9\]\+\/g, '-'\)/.test(tool));
	check('⑯ distribution 三种都映射（github-source / github-release / npm）',
		/'github-release'/.test(tool) && /'github-source'/.test(tool) && /'npm'/.test(tool));
	check('⑯ 映射不了就**跳过**（不编造来源）',
		/return null;/.test(tool) && /来源无法映射/.test(tool));
	check('⑯ 缩略图取 `screenshots[0]` 并上传自持（不是存外链）',
		/screenshots/.test(tool) && /api\/v1\/covers/.test(tool) && /updatePackage\(slug, \{ icon/.test(tool));
	check('⑯ 只同步 listed / installable 的（下架与不可装的不入库）',
		/w\.listed === false/.test(tool) && /w\.installable === false/.test(tool));
	check('⑯ 幂等（已存在 ⇒ skipped；`--force` 才重发版本）',
		/--force/.test(tool) && /skip/.test(tool) && /409/.test(tool));
	check('⑯ 同步脚本是运维工具（不进 files 白名单）', (() => {
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
		return !pkg.files.some(f => f.startsWith('tools/'));
	})());

	// ★★ 2026-10-23 用户："内置的工作台不用在商城中展示，我们会随版本更新"
	//   ⇒ 「同步本机工作台」这个能力必须**已经移除**，否则误点一次就把 14 个内置
	//     插件又同步回商城（那正是被要求清掉的数据）✗
	check('⑯ **不再有**「同步本机工作台」能力（内置随版本更新，不进商城）', (() => {
		const idx = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
		const page = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
		const lib = path.resolve(HERE, '..', 'lib');
		return !idx.includes('syncWorkbenches')
			&& !page.includes('syncWorkbenches')
			&& !fs.existsSync(path.join(lib, 'workbenches.js'));
	})());
}

// ── ⑰ 文案兜底 + 卡片尺寸调整（2026-10-23 真机 bug + 用户需求）──────────
//   ① 公开市场的 `description` 是 `{zh,en}` 对象 ⇒ `String(obj)` 渲染成 `[object Object]` ✗
//      19/19 商品都中招（用户截图反馈）。Host 侧 `shape.textOf` + 页面 `textOf` 双兜底。
//   ② 用户要"item 大小调整按钮" ⇒ 三档（小/中/大）改 `--vs-mp-card-min`，auto-fill 自动重排。
{
	const shapeSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'shape.js'), 'utf8');
	const page = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const css = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'page.css'), 'utf8');
	const tool = fs.readFileSync(path.resolve(HERE, '..', 'tools', 'sync-market-workbenches.mjs'), 'utf8');
	const idxSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');

	// ① 多语言文本兜底
	check('⑰ Host 侧有 `textOf`（多语言对象 ⇒ 字符串）', /export function textOf\(/.test(shapeSrc));
	check('⑰ `baseOf` 的 name/description/author/category 都过 textOf（否则入库即 `[object Object]`）',
		/name: textOf\(p\.name\)/.test(shapeSrc)
		&& /description: textOf\(p\.description\)/.test(shapeSrc)
		&& /author: textOf\(/.test(shapeSrc)
		&& /category: textOf\(p\.category\)/.test(shapeSrc));
	check('⑰ 页面侧也兜一层（mock / 旧缓存也吃得下）',
		/function textOf\(v\)/.test(page) && /textOf\(pkg\.description\)/.test(page)
		&& /textOf\(d\.description\)/.test(page));
	check('⑰ 同步脚本用 `pickText` 处理 `{zh,en}`（不是 String 硬转）',
		/function pickText\(/.test(tool) && /description: pickText\(w\.description\)/.test(tool));
	check('⑰ 重跑同步会**顺手修正**已存在的脏文案（自动治愈，不用手工改库）',
		/fixedText/.test(tool) && /updatePackage\(slug, \{/.test(tool));

	// ② 卡片尺寸调整
	check('⑰ 页面有尺寸三档（小 / 中 / 大）',
		/var SIZES = \[/.test(page) && /label: '小'/.test(page) && /label: '中'/.test(page) && /label: '大'/.test(page));
	check('⑰ 选择**持久化**（localStorage，刷新不丢）',
		/vs-mp-card-size/.test(page) && /localStorage\.setItem/.test(page) && /localStorage\.getItem/.test(page));
	check('⑰ 网格列数由 `--vs-mp-card-min` + auto-fill 决定（档位一变自动重排）',
		/repeat\(auto-fill, minmax\(var\(--vs-mp-card-min/.test(css)
		&& /--vs-mp-card-min': sizeMin \+ 'px'/.test(page));
	check('⑰ 已删掉写死的 3 列 + 媒体查询（否则档位不生效）',
		!/\.vs-mp-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(css));
	check('⑰ 尺寸按钮有高亮态（.on）', /\.vs-mp-size-btn\.on/.test(css));

	// ③ 服务端字段映射仍是单一真源（这条与 ⑰ 同源，防止有人绕过 shape 直接拼）
	check('⑰ index.js 不自己拼 name/description（都走 shape）',
		!/description: pkg\.description/.test(idxSrc));
}

// ── ⑱ `cover`（16:9 缩略图）与 `icon`（小图标）**分离**（2026-10-24）──────
//   背景：此前把 16:9 大图塞进 `icon` ⇒ 只想要小图标的地方（侧栏/通知/弹窗）都得自己裁剪 ✗
//   约定：列表卡片用 `cover`；小图标位置用 `icon`；缺 cover ⇒ 走 emoji 兜底，**不拿大图顶替**
{
	const shape = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'shape.js'), 'utf8');
	const page = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const tool = fs.readFileSync(path.resolve(HERE, '..', 'tools', 'fetch-covers.mjs'), 'utf8');

	check('⑱ 服务端字段映射有 cover（detail/list 共用 shape）',
		/cover: p\.cover \?\? ''/.test(shape));
	check('⑱ PkgCover **只读 cover**（不再拿 icon 当大图）',
		/\(props\.pkg \|\| \{\}\)\.cover \|\| ''/.test(page) && !/\(props\.pkg \|\| \{\}\)\.icon \|\| ''/.test(page));
	check('⑱ 卡片"有没有封面"判定用 cover',
		/useCoverFallback\(pkg\.cover\)/.test(page));
	check('⑱ 抓取工具写 **cover** 而不是 icon',
		/updatePackage\(pkg\.slug, \{ cover: icon \}\)/.test(tool));
	check('⑱ 详情同时保留真实 Logo 与独立封面', /icon: h\(PkgIcon, \{ key: 'icon', pkg: d, large: true \}\)/.test(page) && /h\(PkgCover, \{ key: 'cover', pkg: d \}\)/.test(page));
}

// ── ⑲ 从 Cline MCP Marketplace 爬取（2026-10-24 用户需求）────────────
//   数据源查证：Cline 商城前端是 Next.js SSR（数据在服务端），开源仓库 `cline/cline`
//   只有调用代码 ⇒ **唯一可公开爬取的结构化数据**是提交仓库的 Issues：
//   `cline/mcp-marketplace`（3121 条：2868 open / 253 closed，issue body 里有
//   `### GitHub Repository URL` + `### Logo Image`）
{
	const toolPath = path.resolve(HERE, '..', 'tools', 'sync-cline-mcp.mjs');
	const tool = fs.existsSync(toolPath) ? fs.readFileSync(toolPath, 'utf8') : '';

	check('⑲ 有 Cline 商城同步脚本', tool.length > 0, toolPath);
	check('⑲ 数据源是 `cline/mcp-marketplace` 的 Issues', /cline\/mcp-marketplace/.test(tool) && /api\.github\.com/.test(tool));
	check('⑲ 支持 `GITHUB_TOKEN`（未认证只有 60 请求/h，253 条要 3 页）', /GITHUB_TOKEN/.test(tool));
	check('⑲ 默认只同步 **closed**（提交池 ≠ 已上架，open 是未审核）', /'closed'/.test(tool) && /\[&#39;open&#39;, &#39;closed&#39;, &#39;all&#39;\]|\[\\?'open\\?', \\?'closed\\?', \\?'all\\?'\]/.test(tool));
	check('⑲ 小节解析兼容 `##` / `###`（早期提交通常用二级标题）', /#\{2,4\}/.test(tool));
	check('⑲ logo 兼容 `<img src>` 与裸 URL 两种形态',
		/beskLogo/.test(tool) === false && /pickLogo/.test(tool) && tool.includes('src=[') && tool.includes('https?:'));
	check('⑲ slug 用 `owner-repo`（不同人同名仓库不撞车）',
		/function slugOf/.test(tool) && tool.includes('github.com/') && tool.includes('replace(/-+/g'));
	check('⑲ 封面写 **cover**（不是 icon），并上传自持', /updatePackage\(e\.slug, \{ cover: up\.url \}\)/.test(tool) && /api\/v1\/covers/.test(tool));
	check('⑲ 封面失败**不静默**（记录到 failures，而不是 `catch {}`）', /封面上传失败/.test(tool) && /写 cover 失败/.test(tool));
	check('⑲ 只认 github-source（repo 即安装源）', /'github-source'/.test(tool));

	// ★ 本轮真机踩到的客户端 bug：`updatePackage` 白名单漏了 cover ⇒
	//   调用方收到「没有要改的字段」这种风马牛不相及的报错 ✗
	const mc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketClient.js'), 'utf8');
	check('⑲ `marketClient.updatePackage` 白名单**含 cover**（漏了会报「没有要改的字段」）',
		/if \(typeof patch\.cover === 'string'\) \{ body\.cover = patch\.cover; \}/.test(mc));

	check('⑲ 同步脚本是运维工具（不进 files 白名单）', (() => {
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
		return !pkg.files.some(f => f.startsWith('tools/'));
	})());
}

// ── ⑳ MCP 版本对齐（2026-10-24 用户："去各自的 repo 读 package.json"）──────
//   背景：从 Cline 提交 Issue 同步时全部记成 `1.0.0` 占位（Issue 里没有版本）。
//   坑：服务端 `latest_version` 是**按 semver 最大**取，不是"最后发布的"
//       ⇒ 占位 `1.0.0` 永远压过真实版本 `0.2.0`（历史是 `0.2.0, 1.0.0` 但 latest=1.0.0）✗
//       ⇒ 发完真实版本必须**删掉占位 1.0.0**
{
	const toolPath = path.resolve(HERE, '..', 'tools', 'sync-mcp-versions.mjs');
	const tool = fs.existsSync(toolPath) ? fs.readFileSync(toolPath, 'utf8') : '';

	check('⑳ 有 MCP 版本对齐脚本', tool.length > 0, toolPath);
	check('⑳ 从 `distribution_meta.name`（owner/repo）取仓库',
		/distribution_meta\?\.name/.test(tool));
	check('⑳ 读 `package.json`（raw.githubusercontent，不占 API 额度）',
		/raw\.githubusercontent\.com/.test(tool) && /package\.json/.test(tool));
	check('⑳ 依次试 HEAD / main / master（默认分支不统一）',
		/\['HEAD', 'main', 'master'\]/.test(tool));
	check('⑳ 版本要像版本号（挡 `0.0.0` / 占位）', /function isRealVersion/.test(tool));
	check('⑳ **发完真实版本要删占位 1.0.0**（否则 semver 最大仍指向占位）',
		/needPrune = cur === '1\.0\.0' && real !== '1\.0\.0'/.test(tool) && /deleteVersion\(\{ market, slug: p\.slug, version: '1\.0\.0' \}\)/.test(tool));
	check('⑳ 顺手清掉 `_No response_`（Issue 表单占位符曾被当描述入库）',
		/PLACEHOLDERS/.test(tool) && /_No response_/.test(tool));
	check('⑳ 非 Node 项目**如实报**（不是静默跳过）', /没有 package\\?\.json/.test(tool));
	// ★ Releases 回退：非 Node 项目（Python/Go/Rust）没有 package.json，
	//   用 `github.com/<repo>/releases/latest` 的 **302 Location** 取 tag。
	//   为什么不打 `api.github.com/repos/:o/:r/releases/latest`：那**占 API 额度**
	//   （未认证 60/h，67 个项目直接撞墙）✗ 而普通跳转不占额度 ✓
	check('⑳ Releases 回退用 **302 Location** 取 tag（不占 GitHub API 额度）',
		/redirect: 'manual'/.test(tool) && tool.includes('/releases/tag/') && /readReleaseVersion/.test(tool));
	check('⑳ 剥掉 tag 的 `v` 前缀（`v1.2.3` → `1.2.3`）',
		/replace\(\/\^\(v\|ver\|release\[-_\]\?\)\/i/.test(tool));
	check('⑳ `--no-releases` 可关掉回退（只想读 package.json 时）',
		/USE_RELEASES/.test(tool) && /--no-releases/.test(tool));
	check('⑳ 幂等（真实版本已在 ⇒ same，不重复发）', /if \(real === cur\) \{/.test(tool));
	// 只清"**有内容且是占位符**"的描述：原条件含 `desc.length === 0` ⇒
	// 每次跑都会对空描述白调一次 `updatePackage({description:''})`（真机日志里看到）
	check('⑳ 只清「有内容且是占位符」的描述（空描述不反复调 updatePackage）',
		/const needDescFix = PLACEHOLDERS\.has\(desc\);/.test(tool)
		&& !/needDescFix = PLACEHOLDERS\.has\(desc\) \|\|/.test(tool));
	check('⑳ 是运维脚本（不进 files 白名单）', (() => {
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
		return !pkg.files.some(f => f.startsWith('tools/'));
	})());
}


// ── ㉑ 商城「AI/智能发布助手」：贴 GitHub 链接自动填写（2026-10-27）──────────
//   用户："增加一个 ai 助手…当用户发要发布一个 github 链接时，自动填写相关信息并上传"
//   ⚠ dsh 没有给页面暴露模型 API（查过 ctx.models/ctx.chat 都不存在）⇒ 这里是**规则驱动**：
//     从 GitHub 的 og 标签 / raw 文件 / releases 302 里抓元数据，不是 LLM 对话。
//   ★ 硬要求：**全程不占 GitHub API 额度**（未认证只有 60 请求/小时，试几次就 403）
{
	const inspectPath = path.resolve(HERE, '..', 'lib', 'githubInspect.js');
	const src = fs.existsSync(inspectPath) ? fs.readFileSync(inspectPath, 'utf8') : '';
	check('㉑ 有 GitHub 识别模块', src.length > 0, inspectPath);
	check('㉑ 元数据走 og 标签（不占 API 额度）', /og:title/.test(src) && /og:description/.test(src) && /github\.com\/\$\{repo\}/.test(src));
	check('㉑ 版本走 raw package.json（不占额度）', /raw\.githubusercontent\.com/.test(src) && /package\.json/.test(src));
	check('㉑ 版本兜底走 releases 的 302 Location（不占额度）',
		/redirect:\s*'manual'/.test(src) && /releases\/latest/.test(src) && src.includes('releases') && src.includes('tag') && src.includes('location'));
	check('㉑ **代码里**不出现 api.github.com（注释里说明原因是可以的）',
		!src.split(/\r?\n/).filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l)).some(l => l.includes('api.github.com')));
	check('㉑ tag 前缀剥离是**宽松**的（`cli-v0.3.3` → `0.3.3`）', /\^\[A-Za-z@\._\/-\]\*\(\?=\\d\)/.test(src) || src.includes('[A-Za-z@._/-]*(?='));
	check('㉑ kind 自动判定（SKILL.md ⇒ skill / 根或子包带 dsh ⇒ plugin）', /hasSkillMd/.test(src) && /rootHasDsh/.test(src) && /dshPkgs/.test(src));
	check('㉑ logo 用 owner 头像（真实且不占额度）', /github\.com\/\$\{owner\}\.png/.test(src));

	// 纯函数用例（不联网）
	const mod = await import(pathToFileURL(inspectPath).href);
	check('㉑ 链接归一化：完整 URL', mod.normalizeRepo('https://github.com/Tencent/BrowserSkill/') === 'Tencent/BrowserSkill');
	check('㉑ 链接归一化：owner/repo 简写', mod.normalizeRepo('Tencent/BrowserSkill') === 'Tencent/BrowserSkill');
	check('㉑ 链接归一化：带子路径只取前两段', mod.normalizeRepo('https://github.com/Tencent/BrowserSkill/tree/main/x') === 'Tencent/BrowserSkill');
	check('㉑ 链接归一化：无效输入返回空（不猜）', mod.normalizeRepo('not-a-repo') === '' && mod.normalizeRepo('') === '');
	check('㉑ slug 合法（小写 + 合法字符 + ≤64）', (() => { const x = mod.slugOfRepo('Tencent/BrowserSkill'); return /^[a-z0-9][a-z0-9_-]*$/.test(x) && x.length <= 64; })(), mod.slugOfRepo('Tencent/BrowserSkill'));

	// 接线：op 是**只读**（不该进写白名单），且 UI 有按钮
	const dispatchSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'dispatch.js'), 'utf8');
	const pageSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
	const idxSrc = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
	check("㉑ `inspectGithub` 在 LOCAL_READ_OPS（只读，不触发写审批）", /LOCAL_READ_OPS = new Set\(\[[^\]]*'inspectGithub'/.test(dispatchSrc));
	check("㉑ Host 有 `inspectGithub` 分支", /op === 'inspectGithub'/.test(idxSrc));
	check('㉑ 页面有「✨ 自动填写」按钮', pageSrc.includes('✨ 自动填写'));
	check('㉑ 自动填写只补空字段（不抢用户手填的）', /String\(pub\.slug \|\| ''\)\.trim\(\) \|\| r\.slug/.test(pageSrc));
	check('㉑ 识别结果看得见（成功/失败都有提示）', /st\.inspectNote/.test(pageSrc) && /正在识别/.test(pageSrc));
	check('㉑ 识别模块在 files 白名单里（否则装到用户机就缺文件）', (() => {
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
		return pkg.files.includes('lib/githubInspect.js');
	})());
}


// ── ㉒ 商城工作台：左侧商城页 + 右侧官方对话（2026-10-27）────────────────
//   用户："参考小红书、萨罗斯工作台的 ai 助手实现方式，生成解决方案" → "直接阶段 2-3"
//
//   ★ 调研结论（别再绕）：AI 助手**不是**页面自己调模型，而是
//     `customFrame: true` 的注册式工作台由宿主注入 `props.conversation`
//     （内部 = 官方 chat-surface 本体）。studio 已经把"自绘浮层 iframe 指向 dsh 根"
//     那版**删掉了** —— 会出现两套助手，且浮层里的客户端拿不到会话上下文 ✗
{
	const wbPath = path.resolve(HERE, '..', 'lib', 'workbench.js');
	const wb = fs.existsSync(wbPath) ? fs.readFileSync(wbPath, 'utf8') : '';
	const toolsPath = path.resolve(HERE, '..', 'lib', 'agentTools.js');
	const at = fs.existsSync(toolsPath) ? fs.readFileSync(toolsPath, 'utf8') : '';
	const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));
	const pageJs = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');

	check('㉒ 有工作台 chunk（workbench.js）', wb.length > 0, wbPath);
	check('㉒ chunk 走 `__ModuleLoader__`（不是页面脚本）', /__ModuleLoader__\.load\(/.test(wb));
	check('㉒ 用 `require(\'react\')`（chunk 才能这么拿 React）', /require\('react'\)/.test(wb));
	check('㉒ `customFrame: true`（只有它为真才注入 props.conversation）', /customFrame: true/.test(wb) && pkg.vssaros.workbench.customFrame === true);
	check('㉒ 声明 `dsh.client`（否则 chunk 不会被加载）', pkg.dsh?.client?.platform === 'web');
	check('㉒ `exports["./client"]` 指向 workbench.js', pkg.exports['./client'] === './lib/workbench.js');

	// ★ 页面脚本**不能被 chunk 顶掉**：它走 `/x/marketplace/client.js` 路由
	check('㉒ 页面脚本仍由路由 serve（不被 chunk 顶掉）', /\$\{ROUTE_PREFIX\}\/client\.js/.test(pageJs) || pageJs.includes('/client.js'));
	check('㉒ 左侧就是现有商城页（iframe 指向 /x/marketplace/）', wb.includes("'/x/marketplace/'") || wb.includes('\"/x/marketplace/\"'));
	check('㉒ 没有对话停靠点 ⇒ 优雅降级成整页（不报错）', /if \(!conversation\)/.test(wb));

	// 拖拽条的经典坑：iframe 是独立文档，鼠标一进去父文档收不到 mouseup
	check('㉒ 拖拽期间关掉 iframe 的 pointer-events（否则拖一半断）', /pointerEvents = 'none'/.test(wb));
	check('㉒ 拖拽收尾覆盖 blur（Alt+Tab 也要恢复）', /addEventListener\('blur', onUp/.test(wb));
	// 注册要能在缺少服务时跳过（老宿主 / 非工作台形态）
	check('㉒ 缺 desktopWorkbenches 时跳过注册（页面照常可用）', /typeof dw\.register !== 'function'/.test(wb));

	// ── 阶段 3：Agent 工具 ────────────────────────────────────
	check('㉒ 有 agentTools.js', at.length > 0, toolsPath);
	check('㉒ 只读工具 `market_inspect_github`', at.includes("'market_inspect_github'"));
	check('㉒ 写工具 `market_publish`', at.includes("'market_publish'"));
	check('㉒ 写工具的 slug/version/source 是**必填**（不给默认值）', /required: \['source', 'kind', 'slug', 'version'\]/.test(at));
	check('㉒ 写工具标记 `isConcurrencySafe: false`（同 slug 并发会撞 409）', /isConcurrencySafe: \(\) => false/.test(at));
	// ⚠ 2026-10-26 改：`ctx.tools` **必须**走 `ctx.inject(['tools'])`（直接访问会抛
	//   `cannot get property "tools" without inject`，被 catch 吞掉 ⇒ 工具静默不存在）
	check('㉒ 工具注册走 `ctx.inject([tools])`，缺服务时优雅跳过',
		pageJs.includes("ctx.inject(['tools']") && pageJs.includes('typeof tools.register !== \'function\''));
	check('㉒ 两个新文件都在 files 白名单（否则装到用户机就缺）', pkg.files.includes('lib/workbench.js') && pkg.files.includes('lib/agentTools.js'));

	// ── ㉓ 按 `doc/marketplace-workbench-github-flow.html` 完善（2026-10-27）──────
	//   §7 反面案例：monorepo（根 private:true、无 dsh）当 github-source 发 ⇒
	//   **发布成功但装不上**（pnpm 拒绝 + 根没有 dsh 字段 ⇒ 装了没效果）
	//   ⇒ 必须识别出「该用 npm 子包」
	{
		const gi = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'githubInspect.js'), 'utf8');
		const nlPath = path.resolve(HERE, '..', 'lib', 'npmLookup.js');
		const nl = fs.existsSync(nlPath) ? fs.readFileSync(nlPath, 'utf8') : '';

		check('㉓ 有 npm 反查模块', nl.length > 0, nlPath);
		check('㉓ 反查走 npm search（不占 GitHub API 额度）', /registry\.npmjs\.org/.test(nl) && nl.includes('/v1/search'));
		check('㉓ 用 `repository` 字段证明归属（不是碰巧同名）', nl.includes('links?.repository') || nl.includes('repository?.url'));
		check('㉓ 反查结果带 `hasDsh`（决定它是不是 dsh 插件）', nl.includes('hasDsh'));
		check('㉓ peerRange 由 peerDependencies 压出（服务端有该字段）', nl.includes('peerRangeOf') && nl.includes('peerDependencies'));

		check('㉓ 识别根 `private: true`（pnpm 拒绝的直接原因）', gi.includes('pkgPrivate = j.private === true'));
		check('㉓ 识别 monorepo（workspaces 或 pnpm-workspace.yaml）', gi.includes('hasWorkspaces') && gi.includes('pnpm-workspace.yaml'));
		check('㉓ 给出 `recommendedDistribution`（不让调用方去猜）', gi.includes('recommendedDistribution'));
		check('㉓ **根可装才给 github-source**（rootHasDsh && !pkgPrivate）', gi.includes('rootHasDsh && !pkgPrivate'));
		check('㉓ 根不可装时**优先给 npm 子包**', gi.includes("type: 'npm'") && gi.includes('best.name'));
		check('㉓ 推荐不出时**如实说明理由**（不猜）', gi.includes('recommendWhy'));
		check('㉓ slug 跟推荐发布源走（npm 名派生，与文档 §6 A1 一致）', gi.includes('slugFromNpm'));

		check('㉓ 写工具支持 `via`（npm / github-source）', at.includes('VIA_SET') && at.includes("'github-source'"));
		check('㉓ `via=npm` 必须给 npmName', at.includes('via=npm 时必须给 npmName'));
		check('㉓ 自动识别失败时**报错并给原因**（不静默降级）', at.includes('不能直接发布'));
		check('㉓ 用 `publishDistribution`（不是硬编码 github-source 的 publishExternal）', pageJs.includes('publishDistribution,'));
		check('㉓ npmLookup 在 files 白名单', pkg.files.includes('lib/npmLookup.js'));
	}
}


	// ── ㉔ 发布原子性（`doc/…github-flow.html` §10）：失败时回滚空包（2026-10-26）──
	//   发布是两次 HTTP（建包 → 发版本）；第二步失败会留下**用户能看到的空商品**
	//   （列表里有它、点进去没版本）⇒ 若包是这次**刚建**的，就回滚掉。
	{
		const pub = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'publisher.js'), 'utf8');

		check('㉔ 有 rollbackEmptyPackage 辅助函数', pub.includes('async function rollbackEmptyPackage('));
		check('㉔ 只回滚 `created === true`（**已存在的包绝不能删** —— 会连带删掉历史版本）',
			pub.includes('if (!created) { return { rolledBack: false, reason:'));
		check('㉔ 回滚失败时**如实说明**（不谎称干净了）', pub.includes('回滚失败') && pub.includes('需要手工删除'));
		check('㉔ 成功回滚时明确告知「商城无残留」', pub.includes('已回滚刚建的空包（商城无残留）'));
		// 两条发布路径都要回滚：external（登记来源）与 raw（打包上传）
		const calls = (pub.match(/rollbackEmptyPackage\(market, localId, created\)/g) || []).length;
		check('㉔ publishDistribution 与 publishVersion **两条路径都回滚**', calls >= 2, `实际 ${calls} 处`);
		check('㉔ 抛出的错误里带上回滚结论（rollbackNote）', pub.includes('rollbackNote(created, rb)'));
	}

	// ── ㉕ 文档 §10 剩余两项：commit 锁定 + peer 兼容性提示（2026-10-26）──────
	{
		const gs = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'githubSource.js'), 'utf8');
		const pub = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'publisher.js'), 'utf8');
		const hvPath = path.resolve(HERE, '..', 'lib', 'hostVersion.js');
		const hv = fs.existsSync(hvPath) ? fs.readFileSync(hvPath, 'utf8') : '';
		// ⚠ `pkg` 在 ㉒ 块里是 `const`（块级作用域）⇒ 本块必须自己声明一次
		const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));

		// ── ① github-source 锁 commit（防 force-push 漂移 / 可复现）
		check('㉕ 有 resolveCommitSha', gs.includes('export async function resolveCommitSha('));
		check('㉕ 用 `.atom` 取 sha（**不占 GitHub API 额度**）',
			gs.includes('/commits/') && gs.includes('.atom')
			// 只查代码行（注释里解释「为什么不用 API」是应该存在的，不算违规）
			&& !gs.split(/\r?\n/).filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l)).some(l => l.includes('api.github.com')));
		check('㉕ 抓不到 sha **返回空串**（不当失败）', gs.includes("return '';") && gs.includes('取不到返回'));
		check('㉕ `publishDistribution` 对 github-source 自动补 commit',
			pub.includes('resolveCommitSha(') && pub.includes("dist.type === 'github-source' && !dist.commit"));
		check('㉕ 抓不到 commit **不阻断发布**（注释写明）', pub.includes('不阻断发布'));
		check('㉕ 安装侧本来就会用 `dist.commit`（可复现闭环）',
			gs.includes("dist.commit ?? ''") || gs.includes('dist.commit'));

		// ── ② peerDependencies 兼容性：只提示、不阻断
		check('㉕ 有 hostVersion.js', hv.length > 0, hvPath);
		check('㉕ 宿主版本优先从 `process.argv[1]` 上溯（最可靠）',
			hv.includes('process.argv[1]') && hv.includes("'@deepseek-ai/dsh'"));
		check('㉕ 版本来源不可靠时**不报不兼容**（防误报 —— 多版本目录名未必是运行中的那个）',
			hv.includes('const reliable = ') && hv.includes('if (!reliable)'));
		check('㉕ satisfies 支持 `^` / `~` / `>=` / `||`',
			hv.includes("case '^':") && hv.includes("case '~':") && hv.includes("||'") || hv.includes('.split(\'||\')'));
		check('㉕ 看不懂的 range 返回 `null`（按「未知」处理，不当不兼容）',
			hv.includes('return null;') && hv.includes('看不懂'));
		// ⚠ cordis 的版本线是 4.x，而 currentDshVersion() 给的是 dsh 版本（0.2.1-*）
		//   ⇒ 拿 dsh 版本比 cordis 的 `^4.0.2` **必然误报**。所以 HOST_PEERS 只留 dsh。
		check('㉕ 只校验**能拿到准确版本**的包（cordis 版本线不同 ⇒ 不判，避免误报）',
			hv.includes('HOST_PEERS') && /HOST_PEERS = \['@deepseek-ai\/dsh'\]/.test(hv));
		check('㉕ 兼容性结论**只进 notes**（不阻断发布）',
			fs.readFileSync(path.resolve(HERE, '..', 'lib', 'githubInspect.js'), 'utf8').includes('peer 兼容性：'));
		check('㉕ hostVersion 在 files 白名单', pkg.files.includes('lib/hostVersion.js'));
	}

	// ── ㉖ 外部依赖写进商品介绍（文档 §10 最后一条，2026-10-26）──────────────
	//   商城只表达"装什么"，表达不了"装完还要装什么"。
	//   典型：BrowserSkill 的插件只给 `bsk_*` 工具，真正跑浏览器还要 bsk CLI + 扩展。
	//   ★ 原则：**只追加、不覆盖、不重复、可关** —— 作者的原文一个字都不动。
	{
		const gi = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'githubInspect.js'), 'utf8');
		const at2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'agentTools.js'), 'utf8');

		check('㉖ 有 detectExternalDeps 且已 export', gi.includes('export async function detectExternalDeps('));
		check('㉖ 检测走 raw（**不占 GitHub API 额度**）', gi.includes('readRaw(repo, f)') || gi.includes('readRaw(repo, readme)'));
		// 检测规则确实同时覆盖「脚本名」与「包管理器」两类信号（探针用 flat 字符串，避免正则转义踩坑）
		check('㉖ 只认**明确信号**：安装脚本 / 一行式安装命令 / 包管理器安装',
			['install.sh', 'setup.sh', 'cargo', 'brew'].every(k => gi.includes(k)));
		// ★ 关键：只匹配到 `pip install x` 这类**弱信号**时不写进介绍
		//   （实测 modelcontextprotocol/servers 的 README 里有 `pip install mcp-server-git`
		//     只是它收录的某个 server 的装法 ⇒ 写进介绍就是误导）
		check('㉖ **只有自带安装脚本才写进介绍**（弱信号不写，防误导）',
			gi.includes('files.length ? parts.join') && gi.includes('弱信号'));
		check('㉖ 拿不到明确信号返回 null（不编造）', gi.includes('if (!files.length && !installHint) { return null; }'));

		check('㉖ 只**追加**、不覆盖原文（空介绍不留前导空行）',
			at2.includes("const sep = finalDescription ? '\\n\\n---\\n' : ''") || at2.includes('const sep = finalDescription'));
		check('㉖ 作者已写明依赖时**不重复追加**', at2.includes('DEP_MENTIONED') && at2.includes('!DEP_MENTIONED.test(finalDescription)'));
		check('㉖ 可用 `includeDependencyNote: false` 关掉', at2.includes('includeDependencyNote !== false'));
		check('㉖ 追加内容**标明来源**（可编辑）', at2.includes('商城自动检测，发布后可编辑'));
		check('㉖ 检测失败**不影响发布**', at2.includes('检测失败不影响发布'));
		check('㉖ 介绍仍受 2048 上限约束', at2.includes('.slice(0, 2048)'));
	}

	// ── ㉗ 商城专用 agent（新建会话默认选中，2026-10-26）──────────────────
	//   用户："商城工作台中… 新建会话时，使用专门的商城 agent"
	//   ⚠ preset **只由 `vssaros-agents` 扫 `<数据根>/agents/*/.agent.md` 注册**
	//     ⇒ 本插件不直接 `ctx.agentPresets.register()`（那要深依赖它的 `toPresetDefinition`
	//       与 `presetBase.generated.js`，换装法路径就变了 ✗），而是**落一个 .agent.md**。
	{
		const maPath = path.resolve(HERE, '..', 'lib', 'marketAgent.js');
		const ma = fs.existsSync(maPath) ? fs.readFileSync(maPath, 'utf8') : '';
		const wb = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'workbench.js'), 'utf8');
		const pageSrc2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
		const pkg2 = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8'));

		check('㉗ 有 marketAgent.js', ma.length > 0, maPath);
		check('㉗ agent id = marketplace-bot', ma.includes("MARKET_AGENT_ID = 'marketplace-bot'"));
		check('㉗ preset id = `vssaros-marketplace-bot`（单前缀，多一层就永远 not-found）；宿主表里同 id',
			ma.includes("MARKET_PRESET = 'vssaros-marketplace-bot'")
			&& fs.readFileSync(path.resolve(HERE, '..', '..', 'vssaros-workbenches', 'lib', 'client.js'), 'utf8').includes("'vssaros/marketplace': 'vssaros-marketplace-bot'"));
		check('㉗ **不写 tools 白名单**（allowlist 会把没列的全 deny ⇒ 变哑巴）',
			!ma.includes('"tools"'));
		check('㉗ 落在 `<数据根>/agents/<id>/.agent.md`（与用户自建 bot 同构）',
			ma.includes("'agents'") && ma.includes("'.agent.md'"));
		check('㉗ **幂等**：已存在不覆写（用户可能改过人设）',
			ma.includes('if (await exists(file))'));
		check('㉗ 有 rescan 时立即生效（不用重启）',
			pageSrc2.includes('state.agentsRescan') && pageSrc2.includes('await state.agentsRescan()'));

		// ★★ 2026-11-02 根治（用户：「不同工作台中聊天框的 agent 使用不当，多轮修复始终反复出错」）：
		//   商城自己那套「设商城助手 + 预填 @商城助手 + 包 dw.newSession」已整体删除。它对**全局当前会话**下手，
		//   与知识库 / 媒体库 / 萨罗斯 / 宿主一共 5 个写入者互相覆盖。现在默认 agent **只由宿主设**（只改商城停靠的那条）。
		//   ⇒ 这里反过来守「商城别又自己设」；宿主那份的行为由 check-workbench-assistant.mjs（真 React + jsdom）守。
		const wbCode = wb.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
		check('㉗ 商城工作台**不再**包 `dw.newSession`（新会话的默认 agent 由宿主带）',
			!/dw\.newSession\s*=/.test(wbCode) && !wbCode.includes('origNewSession'));
		check('㉗ 商城工作台**不再**自己 select / 预填 / 带前台标志（agentPresets 是全局的，会抢别人的会话）',
			!/MARKET_PRESET|DRAFT_SEED|ensureMarketDefaults|tryApplyPreset|__vssarosMarketPreset|__vssarosMarketActive|agentPresets/.test(wbCode));
		// ★ 必须**无论 created 都 rescan**：文件已存在时（`created:false`）看似无事可做，
		//   但本次 Host 启动可能还没扫过它（插件后装 / 用户手动放文件）⇒ 不 rescan 就永远没 preset
		check('㉗ **无论 created 都 rescan**（否则文件早已存在时永远没 preset）',
			!pageSrc2.includes('!r.created || !state.agentsRescan'));
		check('㉗ marketAgent.js 在 files 白名单', pkg2.files.includes('lib/marketAgent.js'));
	}
// ── ㉘ 「＋ 新会话」按钮 + `vssarosAgents.rescan`（2026-10-26）────────────
//   用户两件事：① 商城工作台右侧**没有「＋ 新会话」按钮**（studio 有）
//              ② 让 `vssaros-agents` 补 `provide + rescan()`（否则装完插件要重启两次）
{
	const wb2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'workbench.js'), 'utf8');
	const agPath = path.resolve(HERE, '..', '..', 'vssaros-agents', 'lib', 'index.js');
	const ag = fs.existsSync(agPath) ? fs.readFileSync(agPath, 'utf8') : '';

	// ★ 2026-11-02：「＋ 新会话」（右上角）改由**宿主对话栏统一提供**（`vssaros-workbenches` 的 NewSessionButton，
	//   所有工作台一致、自带该工作台的默认 agent）。商城不再自画 ⇒ 这里反过来守「别又自己画一个」。
	//   宿主那份的行为由 `check-workbench-assistant.mjs`（真 React + jsdom）守。
	// 先去掉注释再匹配：注释里要写「这里为什么不画了」，不该因此被判成"又画了"
	const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
	check('㉘ 商城不再自画「＋ 新会话」（宿主对话栏统一提供）',
		!noComments(wb2).includes('＋ 新会话') && !noComments(wb2).includes('data-vssaros-market-neww') && !noComments(wb2).includes('mountNewButton'));
	check('㉘ 商城的默认 agent 仍由宿主 newSession 带（商城 preset 在宿主表里）',
		fs.readFileSync(path.resolve(HERE, '..', '..', 'vssaros-workbenches', 'lib', 'client.js'), 'utf8').includes("'vssaros/marketplace': 'vssaros-marketplace-bot'"));

	check('㉘ `vssaros-agents` 提供 `vssarosAgents` 服务', ag.includes("ctx.provide('vssarosAgents'"));
	check('㉘ 服务含 `rescan()`（重扫目录 + 增量注册）', ag.includes('rescan: async ()'));
	check('㉘ rescan 在 agentPresets 未就绪时**抛错**（调用方走重启兜底，不静默）',
		ag.includes('agentPresets 服务还没就绪'));
	check('㉘ 暴露 `agentsRoot()`（排查「文件放错地方」用）', ag.includes('agentsRoot: () => agentsRootOf(config)'));
}

// ── ㉙ AI 助手栏伸缩按钮（2026-10-26 用户：「AI 助手栏增加伸缩按钮」）──────
{
	const wb3 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'workbench.js'), 'utf8');

	// ★ 收起后**整个对话栏隐藏**（`display:none`），只留面板右上角一个小按钮。
	//   为什么不再用"30px 窄条"：竖排文字在真实主题下会被拆成两列（实测截图，很难看）✗
	check('㉙ 收起时整个对话栏隐藏（不是收成窄条）',
		wb3.includes("display: collapsed ? 'none' : 'flex'"));
	// ★ 隐藏 ≠ 卸载：DOM 还在 ⇒ 会话状态 / 滚动位置 / 正在流式的回复都保住
	check('㉙ 收起**不卸载**对话（`display:none`，保住流式与会话状态）',
		wb3.includes('collapsed ? \'none\' : \'flex\'') && !wb3.includes('collapsed ? null : conversation'));
	check('㉙ 面板是定位上下文（浮动按钮才能贴右上角）',
		wb3.includes("'data-vssaros-market-panel'") && wb3.includes("position: 'relative',"));
	// ★ 2026-11-02：展开按钮已按 2026-10-26 定稿**收归外壳**（`vssaros-workbenches` 的 S2 一体条），
	//   工作台侧不再自造 `data-vssaros-market-expand` 浮动按钮。现在的契约是"外壳渲染 + 工作台跟着开合"：
	//     ① 面板根写 `data-vssaros-assist-collapsed`（外壳据此切换「« 展开 / » 收起」）
	//     ② 监听外壳派发的 `vssaros:assist-expand` / `-collapse`（必须挂 window，子节点收不到）
	check('㉙ 收起态上报给外壳（`data-vssaros-assist-collapsed`），不再自造展开按钮',
		wb3.includes("'data-vssaros-assist-collapsed'") && !wb3.includes("'data-vssaros-market-expand'"));
	check('㉙ 收起/展开由外壳驱动（监听 assist-expand / assist-collapse）',
		wb3.includes("'vssaros:assist-expand'") && wb3.includes("'vssaros:assist-collapse'")
		&& wb3.includes('window.addEventListener'));
	// ★ 2026-11-02（用户：「AI 助手侧边栏左上角不要有收起按钮」）：商城不再自画「» 收起」，
	//   收起 / 展开只经外壳事件（见上一条）⇒ 也就没有独立的 `setCollapsed`。
	const wb3Code = wb3.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
	check('㉙ 左上角不再自画「» 收起」（收起统一走右侧浮动工具栏）',
		!wb3Code.includes('» 收起') && !wb3Code.includes('setCollapsed(true)') && !wb3Code.includes('data-vssaros-market-collapse'));
	check('㉙ 不再用竖排文字（`writing-mode: vertical-rl` 会被拆成两列）',
		!wb3.includes('vertical-rl'));
	check('㉙ 收起时藏起拖拽条（宽度由 state 控制，拖了会被覆盖 ⇒ 表现成"拖不动"）',
		wb3.includes("display: collapsed ? 'none' : undefined"));
	check('㉙ 收起状态持久化（关掉再打开还是上次那样）',
		wb3.includes('__vssarosMarketCollapsed') && wb3.includes('localStorage.setItem(COLLAPSE_KEY'));
	// （2026-11-02 根治：原先这里守「inject agentPresets / 轮询 12×400ms / obj 形态带 sessionId / 会话 id 三来源」——
	//   那整套是商城自己设 preset 的实现，已删除；默认 agent 只由宿主设。见 ㉗ 的「不再自己 select」。）
}

// ── ㉚ agent 必须 `source: custom`（2026-10-26 真机定位的根因）────────────
//   IDE 侧 `filterUserFacingAgents`：`source !== 'builtin'; USER_FACING_BUILTIN_AGENT_IDS.has(id)`
//   白名单只有 saros-claw / knowledge-base-expert / tob / mediaclawer
//   ⇒ 写 `builtin` 会被 **IDE 下拉框静默过滤**（dsh 的 /x/agents 反而能看到，两边规则不同）
{
		const ma2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketAgent.js'), 'utf8');
		check('㉚ agent 用 `source: custom`（不是 builtin，否则 IDE 下拉看不到）',
			ma2.includes("'source: custom'") && !ma2.includes("'source: builtin',"));
		check('㉚ 旧文件会**自动迁移** builtin→custom（只改这一行，保留用户改动）',
			ma2.includes("migrations.push('builtin→custom')") && ma2.includes('builtin'));
	}

// ── ㉛ preset 的官方形态是**双位置参数** `select(sessionId, presetId)`（2026-10-26 真机）──
//   ★ 2026-11-02 根治：商城不再自己调 select（只由宿主调，宿主那份用双参 + 看 ok）。这里改守宿主那份。
{
		const host4 = fs.readFileSync(path.resolve(HERE, '..', '..', 'vssaros-workbenches', 'lib', 'client.js'), 'utf8');
		check('㉛ 宿主用**双位置参数** `select(sessionId, preset)`（官方形态）',
			host4.includes('await svc.select(sessionId, preset)'));
		check('㉛ 宿主看 `ok`（官方失败返回 {ok:false}，不抛 ⇒ 只写 catch 永远抓不到）',
			host4.includes('result && result.ok === false'));
	}

// ── ㉜ 商城助手人设 + 专属建议卡（2026-10-26 用户：「重构商城助手的提示词」）──
{
		const ma3 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketAgent.js'), 'utf8');
		const wb3p = path.resolve(HERE, '..', '..', 'vssaros-chat-surface', 'lib', 'client.welcome.js');
		const w5 = fs.existsSync(wb3p) ? fs.readFileSync(wb3p, 'utf8') : '';

		check('㉜ 人设分「三类任务」（找 / 装 / 发），不是笼统介绍',
			ma3.includes('## 三类任务') && ma3.includes('### 一、找资源')
			&& ma3.includes('### 二、装 / 升级') && ma3.includes('### 三、发布 GitHub 项目'));
		check('㉜ 保留**三条硬规矩**（先 inspect / monorepo 用 npm / 发布前讲清）',
			ma3.includes('三条硬规矩') && ma3.includes('先 inspect 再 publish'));
		check('㉜ 有**能力边界**（不写代码、不替用户决定）', ma3.includes('## 你不做什么'));
		check('㉜ 旧人设会**自动升级**（只认旧版特征，用户改过就不动）',
			ma3.includes("migrations.push('persona-v2')") && ma3.includes('## 你能做什么'));

		check('㉜ 建议卡**按 preset 定制**（不是全局固定三条）',
			w5.includes('SUGGESTIONS_BY_PRESET') && w5.includes('function suggestionsOf('));
		check('㉜ 商城助手的三张卡是**商城话术**（查找 / 发布 / 安装）',
			w5.includes('vssaros-marketplace-bot') && w5.includes('把一个 GitHub 项目发布到商城'));
		// ⚠ 2026-10-26 升级为「三级兜底」后签名变 `suggestionsOf(presetId, own)`
	check('㉜ 用**外层 presetId**（cardModel 不返回它）', w5.includes('suggestionsOf(presetId,'));
		check('㉜ 其它 agent 仍走通用兜底', w5.includes('mapped.length ? mapped : SUGGESTIONS'));
	}

// ── ㉝ `.agent.md` 自带 `suggestions:`（2026-10-26 用户：「现在做」）──────
//   链路：`.agent.md` suggestions → vssaros-agents 解析 → /api/agents → 欢迎卡三级兜底
{
		const ma4 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketAgent.js'), 'utf8');
		const ag2 = fs.readFileSync(path.resolve(HERE, '..', '..', 'vssaros-agents', 'lib', 'core', 'agents.js'), 'utf8');
		const w6p = path.resolve(HERE, '..', '..', 'vssaros-chat-surface', 'lib', 'client.welcome.js');
		const w6 = fs.existsSync(w6p) ? fs.readFileSync(w6p, 'utf8') : '';
		const ideP = path.resolve(HERE, '..', '..', '..', 'src', 'vs', 'sessions', 'contrib', 'agentStudio', 'common', 'agentMdFormat.ts');
		const ide = fs.existsSync(ideP) ? fs.readFileSync(ideP, 'utf8') : '';

		check('㉝ .agent.md 模板写 `suggestions:`（YAML 列表）',
			ma4.includes("'suggestions:'") && ma4.includes('帮我找一个能自动操作浏览器的小工具'));
		check('㉝ 文案**不含半角逗号**（那是列表分隔符，会把一句切成两条）',
			!(/^\s*- .*[^，]、?.*,.*$/m.test(ma4)));
		check('㉝ 老文件会**自动补** suggestions（锚定 storeId，不动手写文件）',
			ma4.includes("migrations.push('suggestions')") && ma4.includes('storeId: ${MARKET_AGENT_ID}'));

		check('㉝ dsh 侧解析出 suggestions', ag2.includes('const suggestions = listValue(meta.suggestions)')
			&& ag2.includes('...(suggestions.length ? { suggestions } : {})'));

		check('㉝ 欢迎卡**三级兜底**：agent 自带 → 内置映射 → 通用',
			w6.includes('function suggestionsOf(presetId, own)') && w6.includes('SUGGESTIONS_BY_PRESET'));
		check('㉝ cardModel 带上 suggestions（API 给数组或逗号串都兼容）',
			w6.includes('suggestions: Array.isArray(agent.suggestions)'));

		// ★ 2026-11-02：类型里已有 `suggestions?: string | string[]`（54 行），
		//   不再需要 `(agent as any).suggestions` 这种绕过 —— 断言改为盯"回写 + 类型已声明"。
		check('㉝ IDE 侧**序列化回写**（否则编辑一次就丢）',
			ide.includes('fm.suggestions') && /suggestions\?:\s*string\s*\|\s*string\[\]/.test(ide));
		check('㉝ IDE 侧解析读出', ide.includes('suggestions: parseStringArray(raw.suggestions)'));
	}

// ── ㉞ 商品卡片显示**上传日期**（2026-10-26 用户：「为每个 item 加上上传日期」）──
{
		const pageJs2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'client.js'), 'utf8');
		const skPath = path.resolve(HERE, '..', '..', 'vssaros-skills', 'lib', 'index.js');
		const sk = fs.existsSync(skPath) ? fs.readFileSync(skPath, 'utf8') : '';

		check('㉞ 商城页面有 fmtUploadDate', pageJs2.includes('function fmtUploadDate(ms)'));
		check('㉞ 卡片 meta 里显示日期', pageJs2.includes('fmtUploadDate(pkg.created_at)'));
		check('㉞ 工具工作台也有 fmtUploadDate', sk.includes('function fmtUploadDate(ms)'));
		check('㉞ 工具工作台卡片显示日期', sk.includes('fmtUploadDate(it.created_at)'));

		// ★ 字段名必须是 **蛇形 `created_at`**（服务端就是这么返回的；用 createdAt 会永远拿不到）
		//    而且解析不了时必须给空串，**不能渲染 `Invalid Date`**（那是肉眼可见的 bug）
		check('㉞ 用**蛇形 `created_at`**（不是 createdAt）',
			pageJs2.includes('pkg.created_at') && sk.includes('it.created_at') && !pageJs2.includes('pkg.createdAt'));
		check('㉞ 解析失败返回空串（不渲染 Invalid Date）',
			pageJs2.includes('isNaN(d.getTime())') && sk.includes('Number.isNaN(d.getTime())'));
		// ⚠ 用**正向**断言：检查确实用本地时区三件套（`getFullYear/getMonth/getDate`）。
		//   不能反向查 `toISOString` —— 注释里写着"不用 toISOString"，会误报。
		check('㉞ 用**本地时区**拼日期（getFullYear/getMonth/getDate）',
			pageJs2.includes('d.getFullYear()') && pageJs2.includes('d.getMonth()') && pageJs2.includes('d.getDate()'));
	}

// ── ㉟ 发布时带上图标（2026-10-26 用户：「通过商城助手上传的 plugin，没有图片」）──
//   三层根因：① 工具没参数 ② meta 不透传 ③ ensurePackage 不带
{
		const at2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'agentTools.js'), 'utf8');
		const pub2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'publisher.js'), 'utf8');

		check('㉟ 工具参数有 icon / cover',
			at2.includes("icon: { type: 'string'") && at2.includes("cover: { type: 'string'"));
		check('㉟ ensurePackage 把 icon/cover 透传给服务端（服务端本来就接受）',
			pub2.includes('{ icon: meta.icon.trim() }') && pub2.includes('{ cover: meta.cover.trim() }'));

		// ★ 三级优先：显式 → inspect 的 logo → **从 source 现推 owner 头像**
		//   第三级不能少：`via` 显式给出时**不调 inspect**（info 为 null），没有它就又没图
		check('㉟ 图标三级优先（显式 → logo → 现推 owner 头像）',
			at2.includes('function iconOf({ explicit, logo, repo })')
			&& at2.includes('github.com/${owner}.png?size=200'));
		check('㉟ 拿不到 owner 时返回空（**不编造**假 URL）', at2.includes("return owner ? ") );

		// ⚠ `info` 在 `if (!distribution)` 块里是 `const` ⇒ 块外引用会 `info is not defined`
		//   （真机踩到）⇒ 必须在外面用 `logoFromInspect` 承接
		check('㉟ 用 `logoFromInspect` 承接（不在块外引用块内 const）',
			at2.includes('let logoFromInspect') && at2.includes('logoFromInspect = info.logo')
			&& !/^\s+info,$/m.test(at2));
	}

// ── ㊱ 商城助手能**安装**商品（2026-10-26 用户：「增加安装功能」）──
{
		const at3 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'agentTools.js'), 'utf8');
		const ix3 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'index.js'), 'utf8');
		const ma3 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketAgent.js'), 'utf8');

		check('㊱ 有 `market_install` 工具', at3.includes("'market_install'"));
		// ★ 2026-11-24：market_install 支持按名称先查商城 ⇒ slug 不再是唯一必填，
		//   但仍不允许 kind 由调用方传（类型由服务端登记决定）。
		check('㊱ 安装参数：slug 或 name/q 均可、kind 仍不由调用方传',
			/name: 'market_install'[\s\S]{0,4000}required: \[\]/.test(at3)
			&& /name: 'market_install'[\s\S]{0,4000}name: \{ type: 'string'/.test(at3)
			&& /name: 'market_install'[\s\S]{0,4000}类型（kind）由商城登记决定/.test(at3));
		check('㊱ 标记 `isConcurrencySafe: false`（同 slug 并发会互相覆盖目录）',
			/name: 'market_install'[\s\S]{0,9000}isConcurrencySafe: \(\) => false/.test(at3));
		check('㊱ 有 render（只写 schema 会抛）', /name: 'market_install'[\s\S]{0,1800}render:/.test(at3));

		// ★ 关键设计：**kind 由服务端登记决定**，不信调用方传的值（传错会装错目录）
		check('㊱ kind 从 `market().detail` 取（不信调用方）',
			ix3.includes('const detail = await market().detail(s)') && ix3.includes("const kind = String(detail?.kind ?? '')"));
		check('㊱ 按 kind 分派到两条已有路径（local-write / local-plugin）',
			ix3.includes('LOCAL_PLUGIN_KINDS.has(kind)') && ix3.includes('LOCAL_WRITE_KINDS.has(kind)'));
		check('㊱ 未知 kind **如实拒绝**（不让 Agent 以为装上了）',
			ix3.includes('暂不支持由 dsh 侧安装'));

		check('㊱ 人设提到 `market_install` 与「四类任务」',
			ma3.includes('`market_install`') && ma3.includes('## 四类任务'));
		check('㊱ 人设强调「只是看看时不要装」（写操作边界）',
			ma3.includes('不要') && ma3.includes('写操作'));
	}

// ── ㊲ 商城助手能**搜索**商品（2026-10-26 用户问「是否支持搜索」）──
//   分析结论：**之前不支持** —— 服务端 `q`/`kind`/`sort` 与 `marketClient.list`
//   一直都在、页面也在用，但**没暴露给 Agent** ⇒ 助手只能说「你去搜」✗
{
		const at4 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'agentTools.js'), 'utf8');
		const mc4 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketClient.js'), 'utf8');
		const ma4 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'marketAgent.js'), 'utf8');

		check('㊲ 有 market_search 工具', at4.includes(String.fromCharCode(39) + 'market_search' + String.fromCharCode(39)));
		// 全部可选：既能「按关键词搜」，也能「列出某类最新」
		check('㊲ 参数全可选', /name: 'market_search'[\s\S]{0,900}required: \[\]/.test(at4));
		check('㊲ kind 有 enum（不让模型瞎传）',
			/name: 'market_search'[\s\S]{0,1400}enum: \['skill', 'agent', 'mcp', 'plugin', 'workbench'\]/.test(at4));
		check('㊲ 只读 ⇒ isConcurrencySafe 为 true',
			/name: 'market_search'[\s\S]{0,3600}isConcurrencySafe: \(\) => true/.test(at4));

		// ★ 只回 Agent 决策要用的字段：整条商品（permissions / distribution_meta）会灌爆上下文
		check('㊲ 结果裁剪字段（不回 permissions / distribution_meta）',
			at4.includes('installable: it.installable !== false') && at4.includes('slug: String(it.slug'));
		check('㊲ limit 夹到 1..30（太多灌上下文、太少筛不到）',
			at4.includes('Math.max(1, Math.trunc(limitRaw))'));
		check('㊲ 空结果给友好提示（不说「搜索失败」）', at4.includes('商城里没有符合条件的商品'));

		check('㊲ 走已有 market().list（不新增网络代码）', at4.includes('await market().list('));
		check('㊲ marketClient.list 支持 q / kind / sort / pageSize',
			mc4.includes("qs.set('q'") && mc4.includes("qs.set('kind'")
			&& mc4.includes("qs.set('sort'") && mc4.includes("qs.set('pageSize'"));

		check('㊲ 人设「找资源」明确先搜再答',
			ma4.includes('`market_search`') && ma4.includes('搜一遍'));
		check('㊲ 人设禁止编造商品', ma4.includes('绝不凭印象编造商品'));
	}
// ── ㊳ 本地资源的版本读取（2026-10-26 用户：「本地 skill/agent/工作流/工作台/插件 默认版本都是 1.0.0」）──
{
		const lr = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'localResources.js'), 'utf8');

		// ★ 修：以前 JSON 分支**写死读 `workflow.json`** ⇒ `mcp`（入口 `config.json`）
		//   会去读一个不存在的文件、抛错被 catch 吞掉 ⇒ 版本永远空串 ✗
		check('㊳ JSON 类按 kind 取自己的入口（mcp 读 config.json，不是写死 workflow.json）',
			lr.includes('const entry = ENTRY_OF[kind]') && lr.includes('readFile(join(dir, entry)'));
		check('㊳ 不再写死 workflow.json', !/readFile\(join\(dir, 'workflow\.json'\)/.test(lr));

		// frontmatter 里可能写成 `version: "1.0.0"`（带引号）⇒ 必须去引号，否则商城里显示带引号的值
		check('㊳ markdown frontmatter 的 version 去引号',
			lr.includes(".replace(/^[\"']|[\"']$/g, '')"));

		// ⚠ `workbench` / `plugin` **没有本地目录**（它们是 dsh 插件，装在 node_modules）
		//   ⇒ `KIND_DIR` 不含它们是**设计如此**，不是漏；守卫在这记录一下防止有人误加
		check('㊳ 可发布种类仍只有落盘类（workbench/plugin 无本地副本，不列）',
			!/workbench:/.test(lr) && !/plugin:/.test(lr));
	}
// ── ㊴ 版本号**自动推导**（方案 A，2026-10-26 用户选的）──
//   背景：用户报「本地 skill/agent/工作流 默认版本都是 1.0.0」，真相是
//   ① 作者没写 version（workflow 大多如此）② 写了但建完没改过。
//   方案 A：**没写就推导**（`0.1.<YYYYMMDDHHmm>`，依据目录最新 mtime）——
//   确定性（同内容同版本）、能区分同日多次（分钟精度）、语义化 3 段合法。
{
		const lr2 = fs.readFileSync(path.resolve(HERE, '..', 'lib', 'localResources.js'), 'utf8');

		check('㊴ 有 deriveVersion 且导出', /export async function deriveVersion/.test(lr2));
		// ⚠ 用 mtime 而不是「今天」：用今天的话同一天发两次就是同一个版本 ⇒ 服务端撞 409
		check('㊴ 依据**目录最新 mtime**（内容改了就变，不用「今天」）',
			lr2.includes('latestMtimeMs') && lr2.includes('mtimeMs'));
		check('㊴ 格式 0.1.YYYYMMDDHH**mm**（分钟精度，能区分同日多次）',
			lr2.includes('0.1.${d.getFullYear()}') && lr2.includes('pad(d.getMinutes())'));

		// ★ 三个分支都要兜底：markdown（skill/agent）、JSON（workflow/mcp）、以及整体 catch
		check('㊴ markdown 分支没版本时推导', lr2.includes('return v || await deriveVersion(dir)'));
		check('㊴ JSON 分支没版本时推导', lr2.includes('return jv || await deriveVersion(dir)'));
		check('㊴ 读不到入口时也试一次推导', /catch \{[\s\S]{0,120}return deriveVersion\(dir\)/.test(lr2));

		// ⚠⚠ 踩过的坑：一开始跳过所有 `.` 开头的条目 ⇒ agent 入口 `.agent.md` 被跳过
		//     ⇒ agent 的推导版本永远空 ✗ 现在只跳过已知内部目录
		// ⚠ 跳过规则必须是**内部目录白名单**（`.upgrade-backup` / `.trash` / `.saros` / `.git`），
		//   不能 `startsWith('.')` 一刀切 —— agent 的入口就叫 `.agent.md`，会被跳过 ⇒ 版本永远空
		check('㊴ 只跳已知内部目录（不用 startsWith 一刀切）',
			lr2.includes('upgrade-backup|trash|saros|git'));
		check('㊴ 作者写了版本就用作者的（推导只是兜底）',
			lr2.includes('const v = m ?') && lr2.includes('return v || await'));
	}
fs.rmSync(dataRoot, { recursive: true, force: true });
console.log(`\n[marketplace publish] ${pass} passing / ${fails.length} failing`);
if (fails.length) { console.log('失败：' + fails.join('、')); }
process.exit(fails.length === 0 ? 0 : 1);
