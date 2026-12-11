/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(plugin, 'package.json'), 'utf8'));
const { bundled } = JSON.parse(readFileSync(resolve(plugin, '../dsh-compat.json'), 'utf8'));
const modules = resolve(plugin, '../../dsh-runtime', bundled, 'node_modules');
const upstream = resolve(modules, '@deepseek-ai/dsh-client-ui-conversation');
const official = JSON.parse(readFileSync(resolve(upstream, 'package.json'), 'utf8'));
if (official.version !== bundled) { throw new Error('Official conversation header version does not match bundled runtime'); }
const outfile = resolve(plugin, 'lib/client.conversationHeader.js');
function replaceOnce(source, before, after) {
	if (source.split(before).length !== 2) { throw new Error(`Official conversation header contract changed: ${before}`); }
	return source.replace(before, after);
}
const result = await build({
	entryPoints: [resolve(plugin, 'src/conversationHeader.js')], outfile,
	bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022',
	jsx: 'automatic', minify: false, minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, legalComments: 'inline',
	external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/*', '@deepseek-ai/dsh-client-ui-primitives'],
	// ★ 2026-12-11：官方 ConversationHeader.tsx 依赖 clsx；随包 runtime 的 node_modules 是
	//   pnpm 隔离布局、根下没有 hoisted clsx，只有 profile-seed 的 hoisted node_modules 有。
	//   与 build-session-row.mjs 同口径补上种子路径 ⇒ --check 能真重产出产物（缺 clsx 时直接失败）。
	nodePaths: [resolve(plugin, 'node_modules'), modules, resolve(plugin, '../../dsh-runtime', bundled, 'profile-seed/profiles/vssaros/node_modules')],
	alias: { '@vssaros/official-conversation-header': resolve(upstream, 'src/client/skeleton/ConversationHeader.tsx') },
	define: { __DSH_CONVERSATION_HEADER_VERSION__: JSON.stringify(bundled), 'process.env.NODE_ENV': '"production"' },
	plugins: [{
		name: 'resident-header-actions',
		setup(builder) {
			builder.onLoad({ filter: /[\\/]ConversationHeader\.tsx$/ }, args => {
				let source = readFileSync(args.path, 'utf8');
				// ★ 2026-12-11（装机版报障：三枚页头动作在会话栏左上角竖排）：布局关键规则必须 inline。
				//   注入的 <style> 由 client-modules 管理，装机版归档同步 / HMR 清样式后它可能被摘掉；
				//   那时 <header> 没有 display:grid 就退化成 block ⇒ 三个子 div 自上而下堆叠。
				//   inline 的 grid + 第三列 Flex 保证「右上角水平排布」不依赖全局样式表是否还在。
				source = replaceOnce(source, 'data-window-drag>', 'data-window-drag data-vssaros-conversation-header="" style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto" }}>');
				source = replaceOnce(source, "renderSlot('conversation.header.leading'", "renderSlot('vssaros.conversation.header.leading'");
				source = replaceOnce(source, "renderSlot('conversation.session.header'", "renderSlot('vssaros.conversation.session.header'");
				source = replaceOnce(source, '    </header>', `      <div className={css.residentActions} data-vssaros-conversation-header-actions="" style={{ gridColumn: 3, gridRow: 1, display: "flex", alignItems: "center", gap: 8, minHeight: 30, marginLeft: 8, marginRight: -16, WebkitAppRegion: "no-drag" }}>
        {renderSlot('vssaros.conversation.header.actions', {})}
        {sessionId !== undefined && <div className={css.residentCorner} data-vssaros-conversation-header-bottom="">
          {renderSlot('vssaros.conversation.header.bottom', {})}
        </div>}
        {sessionId !== undefined && <div className={css.residentCorner} data-conversation-header-corner="">
          {renderSlot('vssaros.conversation.session.header.corner', {})}
        </div>}
      </div>
    </header>`);
				return { contents: source, loader: 'tsx', resolveDir: dirname(args.path) };
			});
			builder.onLoad({ filter: /\.module\.css$/ }, args => {
				let source = readFileSync(args.path, 'utf8');
				if (args.path.endsWith('ConversationRoot.module.css')) {
					source = replaceOnce(source, ':has(.tabs)', ':has([data-conversation-tabs])');
					source += `
.header > :global([data-slot='vssaros.conversation.session.header']) > :first-child { grid-column: 2; grid-row: 1; }
.header > .titleRow { grid-row: 1; }
.residentActions { grid-column: 3; grid-row: 1; display: flex; align-items: center; gap: 8px; min-height: 30px; margin-left: 8px; margin-right: -16px; -webkit-app-region: no-drag; }
.residentCorner { display: flex; align-items: center; }
.residentCorner:not(:has(button)) { display: none; }
.residentActions :global([data-vssaros-new-window]) { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; padding: 0; border: none; border-radius: 50%; background: transparent; color: var(--dsw-alias-label-secondary, currentColor); cursor: pointer; -webkit-app-region: no-drag; }
.residentActions :global([data-vssaros-new-window]):hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.residentActions :global([data-vssaros-new-window]):focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary, currentColor); outline-offset: 2px; }
`;
				}
				return { contents: source, loader: 'local-css', resolveDir: dirname(args.path) };
			});
		},
	}],
});
const js = result.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
// ★ 2026-12-11：样式注入必须按**内容**幂等，不能只按属性占位判存在。
//   装机版归档同步 / HMR 重建图时可能留下一个空的或旧版本的同名 <style>；
//   旧写法 `if(!document.head.querySelector(...))` 会直接跳过 ⇒ 全局 CSS Modules 永远回不来。
//   现在内容不同就原地替换 textContent（同名节点只留一个），保证每次装载都以本 chunk 的 CSS 为准。
const styleGuard = `const headerStyle=document.createElement("style");headerStyle.dataset.vssarosConversationHeader=${JSON.stringify(bundled)};headerStyle.textContent=${JSON.stringify(css)};headerStyle.setAttribute("data-vssaros-conversation-header-style","");const previousHeaderStyle=document.head.querySelector("[data-vssaros-conversation-header-style]");if(previousHeaderStyle){if(previousHeaderStyle.textContent!==headerStyle.textContent){previousHeaderStyle.textContent=headerStyle.textContent;}let staleHeaderStyle;while((staleHeaderStyle=document.head.querySelector("[data-vssaros-conversation-header-style]:not([data-vssaros-header-style-primary])"))!==null){if(staleHeaderStyle===previousHeaderStyle){previousHeaderStyle.setAttribute("data-vssaros-header-style-primary","");}else{staleHeaderStyle.remove();}}}else{document.head.appendChild(headerStyle);}`;
const artifact = `/* Generated from dsh ${bundled}; run npm run build:conversation-header in @vssaros/dsh-chat-surface. */\nwindow.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},chunk:"client.conversationHeader.js",factory:(require)=>{\nvar module={exports:{}};var exports=module.exports;\n${styleGuard}\n${js}\nreturn module.exports;}});\n`;
if (process.argv.includes('--check')) {
	if (readFileSync(outfile, 'utf8').replaceAll('\r\n', '\n') !== artifact) { throw new Error('client.conversationHeader.js is stale; rebuild the resident conversation header'); }
} else { writeFileSync(outfile, artifact); }
console.log(`Resident conversation header ${bundled}: ${process.argv.includes('--check') ? 'verified' : 'built'}`);
