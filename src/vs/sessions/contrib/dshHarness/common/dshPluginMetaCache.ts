/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * `PluginPackages.metaOf` 的**短时缓存**补丁（2026-11-28，Host 启动期 CPU 采样定位）。
 *
 * 现场（`VSSAROS_HOST_CPU_PROF` 采样 25s）：`@deepseek-ai/dsh-app-boot` 自身发起 **7.9s 同步 I/O**，
 * 其中最大一笔来自 `readPluginMeta → dictionariesOf → readObject`：为了取插件的标题/描述，
 * 每次都把该包 `locale/*.json`（约 8 个）+ `package.json` **整份读盘并解析**。
 *
 * 放大倍数来自调用方：`dsh-host-plugin-inventory` 遍历**全部 loader entry + 全部 preset 的每一行**
 * （我们有 28 个 preset）逐行调 `metaOf`，而 `metaOf` 没有任何缓存（同类里的 `packageOf` 却有）
 * ⇒ 同一个包的同一批小文件被反复读几百上千次；Windows 上每次同步读都有固定开销。
 *
 * 补丁：只给 `metaOf` 加按 `(specifier, parentURL)` 的 **30 秒 TTL** 缓存。
 *  · 返回值只被调用方当作 `meta` 字段嵌入输出（已核对两个调用方，均不修改它）⇒ 共享同一对象安全；
 *  · TTL 保证运行期装/卸插件后最多 30 秒显示文字刷新，不会永久陈旧；
 *  · 版本门控 + 源码形态校验：对不上就**原样跳过**并 warn，绝不改坏官方装配。
 */

/** 纯函数：把官方源码里的 `metaOf` 改写为带 TTL 缓存的版本；形态不符时抛错（调用方据此跳过）。 */
export function cachePluginMetaOf(source: string): string {
	const pattern = /metaOf\(specifier, parentURL\) \{\s*return readPluginMeta\(specifier, parentURL\);\s*\}/g;
	const matches = source.match(pattern);
	if (!matches || matches.length !== 1) {
		throw new Error(`expected exactly one metaOf body, found ${matches?.length ?? 0}`);
	}
	return source.replace(pattern, [
		'metaOf(specifier, parentURL) {',
		'\t\tconst cache = this.__vssarosMetaCache ??= new Map();',
		'\t\tconst key = specifier + "\\u0000" + parentURL;',
		'\t\tconst now = Date.now();',
		'\t\tconst hit = cache.get(key);',
		'\t\tif (hit !== void 0 && now - hit.at < 30000) return hit.value;',
		'\t\tconst value = readPluginMeta(specifier, parentURL);',
		'\t\tcache.set(key, { at: now, value });',
		'\t\treturn value;',
		'\t}',
	].join('\n'));
}

/**
 * `getDshRuntimeVersion()` 的进程内记忆化（2026-11-28，CPU 采样：每个插件做兼容性检查都重读一次
 * app-boot 自己的 `package.json`，合计 ~0.6s 同步 I/O）。
 *
 * 安全性：它读的是 `dsh-app-boot` **自身**的 `package.json`（`new URL("../package.json", import.meta.url)`），
 * 进程存活期间不可能变化；只缓存成功结果（抛错不缓存，下次照常重试并抛出同样的诊断）。
 * 用 `var`（非 `let`）避免模块求值顺序带来的 TDZ。
 */
export function memoizeDshRuntimeVersion(source: string): string {
	const head = 'function getDshRuntimeVersion() {';
	const count = source.split(head).length - 1;
	if (count !== 1) {
		throw new Error(`expected exactly one getDshRuntimeVersion definition, found ${count}`);
	}
	if (source.includes('__vssarosUncachedRuntimeVersion')) {
		throw new Error('getDshRuntimeVersion already memoized');
	}
	return source.replace(head, [
		'var __vssarosRuntimeVersionCache;',
		'function getDshRuntimeVersion() {',
		'\tif (__vssarosRuntimeVersionCache === void 0) __vssarosRuntimeVersionCache = __vssarosUncachedRuntimeVersion();',
		'\treturn __vssarosRuntimeVersionCache;',
		'}',
		'function __vssarosUncachedRuntimeVersion() {',
	].join('\n'));
}

/** 渲染 `--import` 预加载片段（与 session-search 兼容补丁同一模式；import 别名唯一，避免拼接冲突）。 */
export function renderPluginMetaCachePreload(version: string): string {
	return `import { registerHooks as registerPluginMetaHooks } from 'node:module';
import { readFileSync as readPluginMetaFile } from 'node:fs';
import { dirname as pluginMetaDirname, resolve as pluginMetaResolve } from 'node:path';
import { fileURLToPath as pluginMetaFilePath } from 'node:url';
const cachePluginMetaOf = ${cachePluginMetaOf.toString()};
const memoizeDshRuntimeVersion = ${memoizeDshRuntimeVersion.toString()};
registerPluginMetaHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith('file:') || !pluginMetaFilePath(url).replaceAll('\\\\', '/').endsWith('/@deepseek-ai/dsh-app-boot/lib/index.js')) return result;
    let manifest;
    try { manifest = JSON.parse(readPluginMetaFile(pluginMetaResolve(pluginMetaDirname(pluginMetaFilePath(url)), '../package.json'), 'utf8')); } catch { return result; }
    if (manifest.name !== '@deepseek-ai/dsh-app-boot' || manifest.version !== ${JSON.stringify(version)}) {
      console.warn('[vssaros-plugin-meta-cache] runtime version mismatch; skip patch');
      return result;
    }
    const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
    let patched = source;
    const applied = [];
    for (const [label, transform] of [['metaOf', cachePluginMetaOf], ['runtimeVersion', memoizeDshRuntimeVersion]]) {
      try {
        patched = transform(patched);
        applied.push(label);
      } catch (e) {
        console.warn('[vssaros-plugin-meta-cache] ' + label + ' source shape changed; skip patch: ' + String(e && e.message ? e.message : e));
      }
    }
    if (!applied.length) return result;
    console.info('[vssaros-plugin-meta-cache] applied: ' + applied.join(', '));
    return { ...result, source: patched };
  }
});
`;
}
