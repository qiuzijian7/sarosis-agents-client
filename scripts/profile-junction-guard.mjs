/*---------------------------------------------------------------------------------------------
 *  profile-junction-guard — B 方案（profile 依赖改 link: 直连 IDE 目录）的兜底守卫。
 *
 *  为什么需要它：B 方案把 profile/node_modules/@vssaros/<pkg> 变成指向 IDE 安装目录的
 *  目录联接（junction）。联接会静默失效 —— IDE 换安装路径、被卸载、或有人手工把它换回
 *  实体拷贝时，宿主会读到旧字节或直接找不到插件，而症状是「改动又没生效」，极难定位。
 *
 *  本脚本只做两件事：
 *    1. 检测：声明为 link: 的依赖，在 node_modules 里必须是「指向声明目标且目标存在」的联接；
 *    2. 修复（--fix）：把断裂/退化的联接重建回声明目标。
 *  它**从不修改依赖声明**，也从不碰未声明为 link: 的依赖（那些仍由 pnpm 正常安装）。
 *
 *  用法：
 *    node scripts/profile-junction-guard.mjs                 # 只检测，有问题则非零退出
 *    node scripts/profile-junction-guard.mjs --fix           # 检测并重建断裂的联接
 *    node scripts/profile-junction-guard.mjs --profile <dir> # 指定 profile 根（默认取运行中的那份）
 *    node scripts/profile-junction-guard.mjs --json          # 机器可读输出
 *--------------------------------------------------------------------------------------------*/

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 运行中的打包版 profile（与 dsh-plugin-deploy 的候选一致，取第一个存在的）。 */
const defaultProfile = () => {
	const candidates = [
		path.join(os.homedir(), '.vssaros-dev', 'dsh-home', 'profiles', 'vssaros'),
		path.join(os.homedir(), '.vssaros', 'dsh-home', 'profiles', 'vssaros'),
	];
	return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
};

const parseArgs = (argv) => {
	const out = { fix: false, json: false, profile: undefined };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--fix') { out.fix = true; continue; }
		if (a === '--json') { out.json = true; continue; }
		if (a === '--profile') { out.profile = argv[++i]; continue; }
		throw new Error(`Unknown argument ${a}. Usage: node profile-junction-guard.mjs [--fix] [--json] [--profile <dir>]`);
	}
	return out;
};

/**
 * Windows 路径比较：不区分大小写，且要认 8.3 短名（`QIUZIJ~1`）与长名是同一个目录。
 * 字节比对会把完好的联接误报成 wrongTarget —— 临时目录、系统目录都会命中。
 * 所以两侧都先解析成物理路径再比；解析失败（目标不存在）时退回字面比较。
 */
const physical = (p) => { try { return fs.realpathSync.native(p); } catch { return undefined; } };
const samePath = (a, b) => {
	const pa = physical(a);
	const pb = physical(b);
	if (pa !== undefined && pb !== undefined) { return pa.toLowerCase() === pb.toLowerCase(); }
	return path.resolve(a).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(b).replace(/[\\/]+$/, '').toLowerCase();
};

const inspect = (profileDir, name, declaredTarget) => {
	const linkPath = path.join(profileDir, 'node_modules', ...name.split('/'));
	const base = { name, declaredTarget, linkPath };
	let st;
	try { st = fs.lstatSync(linkPath); } catch { return { ...base, state: 'missing' }; }
	if (!st.isSymbolicLink()) { return { ...base, state: 'notJunction' }; }
	let target;
	try { target = fs.readlinkSync(linkPath); } catch { return { ...base, state: 'unreadable' }; }
	const resolved = path.resolve(path.dirname(linkPath), target);
	if (!samePath(resolved, declaredTarget)) { return { ...base, state: 'wrongTarget', actualTarget: resolved }; }
	if (!fs.existsSync(resolved)) { return { ...base, state: 'broken', actualTarget: resolved }; }
	return { ...base, state: 'ok', actualTarget: resolved };
};

const rebuild = (entry) => {
	// 只在声明目标确实存在时才重建，否则会把用户留在一个必然失败的联接上。
	if (!fs.existsSync(entry.declaredTarget)) { return { ...entry, fixed: false, reason: 'declared target missing' }; }
	try { fs.rmSync(entry.linkPath, { recursive: true, force: true }); } catch { return { ...entry, fixed: false, reason: 'cannot remove existing entry' }; }
	fs.mkdirSync(path.dirname(entry.linkPath), { recursive: true });
	fs.symlinkSync(entry.declaredTarget, entry.linkPath, 'junction');
	return { ...entry, fixed: true };
};

const main = () => {
	const args = parseArgs(process.argv.slice(2));
	const profileDir = args.profile ?? defaultProfile();
	const pkgFile = path.join(profileDir, 'package.json');
	if (!fs.existsSync(pkgFile)) { throw new Error(`profile package.json not found: ${pkgFile}`); }
	const deps = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).dependencies ?? {};
	const declared = Object.entries(deps)
		.filter(([, spec]) => typeof spec === 'string' && spec.startsWith('link:'))
		.map(([name, spec]) => [name, path.resolve(profileDir, spec.slice('link:'.length))]);
	const results = declared.map(([name, target]) => inspect(profileDir, name, target));
	if (args.fix) {
		for (let i = 0; i < results.length; i++) {
			if (results[i].state !== 'ok') { results[i] = rebuild(results[i]); }
		}
	}
	const bad = results.filter((r) => r.state !== 'ok');
	if (args.json) { console.log(JSON.stringify({ profileDir, declared: declared.length, bad: bad.length, results }, null, 2)); }
	else {
		console.log(`profile: ${profileDir}`);
		console.log(`link: 依赖 ${declared.length} 个，问题 ${bad.length} 个`);
		for (const r of results) {
			const mark = r.state === 'ok' ? 'ok  ' : r.fixed ? 'FIXED' : 'BAD ';
			console.log(`  ${mark} ${r.name}  state=${r.state}${r.actualTarget ? '  actual=' + r.actualTarget : ''}${r.reason ? '  reason=' + r.reason : ''}`);
		}
	}
	process.exitCode = bad.length === 0 ? 0 : 1;
};

main();
