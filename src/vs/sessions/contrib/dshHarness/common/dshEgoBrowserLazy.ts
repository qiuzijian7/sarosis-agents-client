/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * `dsh-ego-browser` 启动期探测改为**首次使用时**进行（2026-11-28，Host 启动 CPU 采样定位）。
 *
 * 现场：它在 `apply()` 里 fire-and-forget 地跑一次 `ffmpegManager.check()`（连续 spawn
 * `ffmpeg -version` / 编码器 / 设备列表，实测 1.36s CPU）；设置层初次发布配置时 `pushConfig`
 * 又会 `ensureWorker()` 直接拉起录屏 worker（0.42s）。两件事都与"打开窗口 → 打字"无关。
 *
 * 对齐官方：`@deepseek-ai/dsh-sandbox-local` 的沙箱探测就是**首次使用才跑并缓存**
 * （`selectRunner()` 里 `this.selectedRunner ??= this.chainVerdict()`），激活期不起任何子进程。
 *
 * 改写（不改 vendored 字节——见 `dsh-plugins/dsh-ego-browser/VENDOR.md` 的"不改上游字节"承诺，
 * 与 `dshPluginMetaCache` / session-search 兼容补丁同一套 `--import` load hook）：
 *  1. 去掉 `apply()` 里那次预热 `check()`：所有真正要用 FFmpeg 的路径（拉 worker、设置页 `get`、
 *     `ffmpeg-check`、改 ffmpegPath）本来就各自 `await check()`，且 `check()` 自带 Promise 去重；
 *  2. `pushConfig` 只推给**已在运行**的 worker（上游注释原话："push the new config to a running
 *     worker"；worker 不在时配置本就在下次 spawn 时经 argv 生效）——`ensureWorker(true)` 只查不拉起。
 * 版本门控 + 每处形态校验：对不上就**整体跳过**并 warn，绝不半改。
 */

/** 本补丁核对过的上游版本（升级 vendored 包时必须重新核对三处形态再改这里）。 */
export const EGO_BROWSER_LAZY_VERSION = '0.14.1';

const REPLACEMENTS: ReadonlyArray<readonly [label: string, from: string, to: string]> = [
	[
		'apply-ffmpeg-warmup',
		'\tconst initialFfmpegConfig = resolveConfig(bridge.source());\n\tffmpegManager.check({\n\t\tconfiguredPath: initialFfmpegConfig.ffmpegPath,\n\t\trequestedEncoder: initialFfmpegConfig.ffmpegEncoder\n\t}).catch(() => {});\n',
		'\t/* vssaros: FFmpeg probe deferred to first use (see dshEgoBrowserLazy.ts) */\n',
	],
	[
		'ensureWorker-only-running',
		'\treturn async function ensureWorker() {\n\t\tconst running = await launchedWorkerPort();\n',
		'\treturn async function ensureWorker(onlyRunning) {\n\t\tconst running = await launchedWorkerPort();\n\t\tif (onlyRunning === true) return running;\n',
	],
	[
		'pushConfig-running-worker',
		'\treturn async function pushConfig(cfg) {\n\t\tawait ffmpegManager?.check({\n\t\t\tconfiguredPath: cfg.ffmpegPath,\n\t\t\trequestedEncoder: cfg.ffmpegEncoder\n\t\t}).catch(() => null);\n\t\tconst port = await ensureWorker();\n\t\tif (port === null) return;\n',
		'\treturn async function pushConfig(cfg) {\n\t\tconst port = await ensureWorker(true);\n\t\tif (port === null) return;\n\t\tawait ffmpegManager?.check({\n\t\t\tconfiguredPath: cfg.ffmpegPath,\n\t\t\trequestedEncoder: cfg.ffmpegEncoder\n\t\t}).catch(() => null);\n',
	],
];

/** 纯函数：三处都恰好命中一次才改写；否则抛错（预加载据此整体跳过）。 */
export function deferEgoBrowserStartupProbes(source: string): string {
	const text = source.replace(/\r\n/g, '\n');
	if (text.includes('vssaros: FFmpeg probe deferred')) {
		throw new Error('already patched');
	}
	let out = text;
	for (const [label, from, to] of REPLACEMENTS) {
		const count = out.split(from).length - 1;
		if (count !== 1) {
			throw new Error(`${label}: expected exactly one match, found ${count}`);
		}
		out = out.replace(from, () => to);
	}
	return out;
}

/** 渲染 `--import` 预加载片段（import 别名唯一，避免与其它补丁片段拼接冲突）。 */
export function renderEgoBrowserLazyPreload(): string {
	const replacements = JSON.stringify(REPLACEMENTS);
	return `import { registerHooks as registerEgoLazyHooks } from 'node:module';
import { readFileSync as readEgoLazyFile } from 'node:fs';
import { dirname as egoLazyDirname, resolve as egoLazyResolve } from 'node:path';
import { fileURLToPath as egoLazyFilePath } from 'node:url';
const EGO_LAZY_REPLACEMENTS = ${replacements};
const deferEgoBrowserStartupProbes = (source) => {
  const text = source.replace(/\\r\\n/g, '\\n');
  if (text.includes('vssaros: FFmpeg probe deferred')) throw new Error('already patched');
  let out = text;
  for (const [label, from, to] of EGO_LAZY_REPLACEMENTS) {
    const count = out.split(from).length - 1;
    if (count !== 1) throw new Error(label + ': expected exactly one match, found ' + count);
    out = out.replace(from, () => to);
  }
  return out;
};
registerEgoLazyHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith('file:') || !egoLazyFilePath(url).replaceAll('\\\\', '/').endsWith('/dsh-ego-browser/lib/index.js')) return result;
    let manifest;
    try { manifest = JSON.parse(readEgoLazyFile(egoLazyResolve(egoLazyDirname(egoLazyFilePath(url)), '../package.json'), 'utf8')); } catch { return result; }
    if (manifest.name !== 'dsh-ego-browser' || manifest.version !== ${JSON.stringify(EGO_BROWSER_LAZY_VERSION)}) {
      console.warn('[vssaros-ego-lazy] dsh-ego-browser ' + manifest.version + ' not verified; skip patch');
      return result;
    }
    const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
    let patched;
    try {
      patched = deferEgoBrowserStartupProbes(source);
    } catch (e) {
      console.warn('[vssaros-ego-lazy] source shape changed; skip patch: ' + String(e && e.message ? e.message : e));
      return result;
    }
    console.info('[vssaros-ego-lazy] startup FFmpeg probe / worker spawn deferred to first use');
    return { ...result, source: patched };
  }
});
`;
}
