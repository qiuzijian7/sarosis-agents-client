// check-better-sidebar-address-base.mjs ★ 聊天文件链接路径的前导反斜杠 回归守卫
//
// 现场（2026-12-08）：聊天里写成 `/F:/…` 的 Windows 绝对路径，官方 ui-chat 会构造成
// `dsh-resource://file/session/<id>//F:/…`；sidebar 的 `resolveAddressPath` 把前导 `/`
// 折成 `\` ⇒ 编辑器显示 `\F:\…` 并报「文件不存在」。修复在 address-base.ts 的
// `resolveAddressPath`：Windows 风格 base 下先剥掉盘符前多余的前导斜杠，与 html-route.ts
// 对 `/D:/…` 的既有保护同口径。本守卫直接执行三个 bundle 里的真实函数，钉住 bug 形状
// 与既有行为（相对路径 / 正常盘符 / UNC / POSIX / 无 base）。
//
// 跑法：node dsh-plugins/check-better-sidebar-address-base.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'dsh-plugins', 'dsh-better-sidebar', 'lib');
const BUNDLES = ['client.js', 'client-registry.js', 'client-editor.js'];

/** 从 bundle 里截出真实的 resolveAddressPath 函数源码（不复制实现 ⇒ 改坏了守卫必红）。 */
function sourceOf(file) {
	const text = readFileSync(join(LIB, file), 'utf8');
	const start = text.indexOf('function resolveAddressPath');
	if (start < 0) throw new Error(`${file}: 找不到 resolveAddressPath`);
	// 旧实现依赖 esbuild 的 `// src/client/resource-address.ts` 注释当结束锚点；
	// 2026-12-17 的 bundle 结构变化后该注释不再稳定 ⇒ 改用花括号配对截出整个函数体。
	let depth = 0, opened = false, end = -1;
	for (let i = text.indexOf('{', start); i < text.length; i++) {
		if (text[i] === '{') { depth++; opened = true; }
		else if (text[i] === '}') { depth--; if (opened && depth === 0) { end = i + 1; break; } }
	}
	if (end < 0) throw new Error(`${file}: resolveAddressPath 函数体不完整`);
	return text.slice(start, end);
}

/**：bundle 里的依赖桩，与 paths.ts 的 resolveSidebarPath / isAbsolutePath 同口径。 */
function isAbsolutePath(path) {
	return path.startsWith('/') || /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\');
}
function resolveSidebarPath(cwd, path) {
	if (isAbsolutePath(path)) return path;
	const base = cwd ?? '';
	if (base === '') return path;
	const separator = base.includes('\\') ? '\\' : '/';
	return `${base.replace(/[/\\]+$/, '')}${separator}${path}`;
}

/** [说明, base, address 路径, 期望结果] —— 第一条就是用户截图的形状。 */
const CASES = [
	['聊天链接 /F:/…（本次 bug）', 'F:\\AIDemo_qiuzijian\\AIDemo', '/F:/AIDemo_qiuzijian/AIDemo/Docs/specs/x.md', 'F:\\AIDemo_qiuzijian\\AIDemo\\Docs\\specs\\x.md'],
	['正常盘符绝对路径', 'F:\\AIDemo_qiuzijian\\AIDemo', 'F:/AIDemo_qiuzijian/AIDemo/Docs/specs/x.md', 'F:\\AIDemo_qiuzijian\\AIDemo\\Docs\\specs\\x.md'],
	['会话相对地址', 'F:\\AIDemo_qiuzijian\\AIDemo', 'Docs/specs/x.md', 'F:\\AIDemo_qiuzijian\\AIDemo\\Docs\\specs\\x.md'],
	['UNC 绝对路径保留双前缀', 'F:\\repo', '//server/share/a.md', '\\\\server\\share\\a.md'],
	['POSIX 根路径按 Windows base 折叠', 'F:\\repo', '/home/u/a.md', '\\home\\u\\a.md'],
	['POSIX base 不改路径', '/home/u', '/F:/a.md', '/F:/a.md'],
	['POSIX base 相对路径照常拼', '/home/u', 'a/b.md', '/home/u/a/b.md'],
	['无 base 不改路径', undefined, '/F:/a.md', '/F:/a.md'],
	['反斜杠根 base 仍剥掉多余斜杠', '\\u', '/F:/a.md', 'F:\\a.md'],
];

let failed = 0;
for (const file of BUNDLES) {
	const source = sourceOf(file);
	const resolveAddressPath = new Function('resolveSidebarPath', 'isAbsolutePath',
		`${source}\nreturn resolveAddressPath;`)(resolveSidebarPath, isAbsolutePath);
	for (const [label, base, path, want] of CASES) {
		const got = resolveAddressPath(base, path);
		if (got !== want) {
			failed += 1;
			console.log(`✗ ${file} | ${label} | got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
		}
	}
	console.log(`check-better-sidebar-address-base: ${file} ${CASES.length} 项`);
}
if (failed > 0) { console.log(`失败 ${failed} 项`); process.exit(1); }
console.log(`check-better-sidebar-address-base: ok（${BUNDLES.length} × ${CASES.length} 项）`);
