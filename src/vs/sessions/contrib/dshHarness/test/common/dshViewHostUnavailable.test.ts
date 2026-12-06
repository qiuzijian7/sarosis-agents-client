/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 「Host 未运行」占位页的守卫（2026-10-20）。
 *
 * 两件事必须钉住：
 *   ① **纯逻辑**：生成的 `data:` 页面里有"谁不在 / 怎么恢复 / 不是插件报错"三句话，且路由做
 *      HTML 转义（`route` 是外部输入，未来可能来自配置）；
 *   ② **接线**：`dshViewHost._load` 在 `!conn` 时**不能**再静默 `return`（那是"整片纯白 +
 *      IDE 日志零痕迹"的病根），必须走 `_showHostUnavailable`；断线出口（含聊天页）不许再
 *      `loadURL('about:blank')` —— 2026-12-06 真机 5 次 Host 意外退出 ⇒ dsh 侧白屏就是这条路径。
 *      electron-main 文件跑不了单测 ⇒ 用源码扫描钉住接线。
 *
 * 反向突变：把 `_load` 的 `!conn` 分支改回 `return`，第 ① 条接线断言必须变红。
 */

import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { join } from '../../../../../base/common/path.js';
import { hostRestartingPageHtml, hostRestartingPageUrl, shouldReloadHostUnavailableView, unavailablePageHtml, unavailablePageUrl } from '../../common/dshViewHostUnavailable.js';

suite('dshHarness / Host 未运行占位页', () => {

	test('页面说清三件事：谁不在、怎么恢复、不是插件报错', () => {
		const html = unavailablePageHtml({ route: '/x/memory/' });
		assert.ok(html.includes('dsh Host 没有在运行'), '必须点明是 Host 不在（别让人以为插件坏了）');
		assert.ok(html.includes('自动重新加载'), '必须说明会自愈，否则用户只会去重启 IDE');
		assert.ok(html.includes('不是插件页面报的错'), '必须澄清插件与数据都没问题');
		assert.ok(html.includes('/x/memory/'), '要带上路由，页面与日志能对上号');
	});

	test('标题可覆盖；空白标题回落默认（不出现空 h1）', () => {
		assert.ok(unavailablePageHtml({ title: '记忆库暂时不可用' }).includes('<h1>记忆库暂时不可用</h1>'));
		assert.ok(unavailablePageHtml({ title: '   ' }).includes('<h1>页面暂时不可用</h1>'));
		const html = unavailablePageHtml({ title: '</h1><script>alert(1)</script>' });
		assert.ok(!html.includes('<script>'), '自定义标题也必须 HTML 转义（title 与 h1 两处）');
		assert.ok(html.includes('&lt;/h1&gt;&lt;script&gt;'), '转义后的标题要仍然可读');
	});

	test('★ 路由必须 HTML 转义（不拼未转义的外部字符串）', () => {
		const html = unavailablePageHtml({ route: '</code><script>alert(1)</script>' });
		assert.ok(!html.includes('<script>'), '不能出现原样标签');
		assert.ok(html.includes('&lt;script&gt;'), '应转义成实体');
	});

	test('data: URL 前缀固定、整段编码、可逆', () => {
		const url = unavailablePageUrl({ route: '/x/memory/' });
		const prefix = 'data:text/html;charset=utf-8,';
		assert.ok(url.startsWith(prefix), 'Electron 认这个前缀');
		const encoded = url.slice(prefix.length);
		assert.ok(!encoded.includes('<'), 'HTML 必须整段编码（否则 #/& 会被当成 URL 结构）');
		assert.strictEqual(decodeURIComponent(encoded), unavailablePageHtml({ route: '/x/memory/' }));
	});

	suite('Harness 重启状态页（2026-12-01 安装版白屏）', () => {
		test('不依赖 Host：data: 页面自带说明/自动恢复/日志入口与稳定 DOM 标记', () => {
			const html = hostRestartingPageHtml();
			assert.ok(html.includes('Harness 正在重启'), '必须说明正在重启，而不是留一片纯白');
			assert.ok(html.includes('自动重新加载'), '必须说明 Host 回来后会自动恢复');
			assert.ok(html.includes('IDE 查看日志'), '长时间不动要给出查看日志的入口');
			assert.ok(html.includes('data-vssaros-host-restarting="1"'), '页面要有可断言的本地状态标记');
			const url = hostRestartingPageUrl();
			const prefix = 'data:text/html;charset=utf-8,';
			assert.ok(url.startsWith(prefix), '必须是零外部资源的 data: URL');
			assert.strictEqual(decodeURIComponent(url.slice(prefix.length)), html);
		});

		test('启动失败要显示原因，且外部文本必须 HTML 转义', () => {
			const html = hostRestartingPageHtml({ error: '</code><script>alert(1)</script> port busy' });
			assert.ok(html.includes('Harness 重启失败'), '失败时不能继续显示"正在重启"');
			assert.ok(!html.includes('<script>'), '错误文本不得原样注入 HTML');
			assert.ok(html.includes('&lt;script&gt;'), '错误文本必须转义');
			assert.ok(html.includes('port busy'), '要保留可读的原因');
			const long = hostRestartingPageHtml({ error: 'x'.repeat(1000) });
			assert.ok(!long.includes('x'.repeat(241)), '错误文本必须限长，避免 data: URL 膨胀');
		});

		test('★ 连接恢复：origin/authUrl 恰好相同但视图停在状态页时仍要重载', () => {
			assert.strictEqual(shouldReloadHostUnavailableView(true, false), true, '普通换代照旧重载');
			assert.strictEqual(shouldReloadHostUnavailableView(false, true), true, '停在状态页不能因 !changed 早退而永久卡住');
			assert.strictEqual(shouldReloadHostUnavailableView(false, false), false, '正常同连接不触发无意义重载');
			assert.strictEqual(shouldReloadHostUnavailableView(false, undefined), false, '旧槽位无标记时保持原行为');
		});
	});

	suite('dshViewHost 接线', () => {
		const REPO = process.env.DSH_TEST_REPO_ROOT ?? process.cwd();
		const REL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts';
		const source = (() => {
			const abs = join(REPO, REL);
			return existsSync(abs) ? readFileSync(abs, 'utf8') : '';
		})();

		test('★ 接线守卫：_load 在没有连接时必须走占位（不许静默 return）', () => {
			assert.ok(source.length > 0, `读不到 ${REL}（cwd=${process.cwd()}）——守卫不能空跑`);
			assert.ok(
				/if \(!conn\) \{\s*\n\s*this\._showHostUnavailable\(slot\);\s*\n\s*return;/.test(source),
				'_load 的 !conn 分支必须调 _showHostUnavailable 再 return（改回 return 就是退回"整片纯白"）',
			);
		});

		test('★ 接线守卫：所有视图都加载占位页（聊天页不再 about:blank）', () => {
			assert.ok(
				/unavailablePageUrl\(\{ route: slot\.route \}\)/.test(source),
				'断线出口必须加载占位页 URL',
			);
			const unavailable = source.match(/private _showHostUnavailable\(slot: IViewSlot\): void \{[\s\S]*?\n\t\}/);
			assert.ok(unavailable, '读不到 _showHostUnavailable 方法体——守卫不能空跑');
			assert.ok(
				!unavailable[0].includes('→ about:blank：Host 连接已消失'),
				'断线主路径不许再把视图清成 about:blank（仅允许 data: URL 加载失败时的末级兜底）',
			);
			assert.ok(
				unavailable[0].includes('unavailablePageUrl({ route: slot.route })'),
				'_showHostUnavailable 必须加载占位页 URL',
			);
			assert.ok(
				!unavailable[0].includes('if (!slot.pageSurface)'),
				'聊天页（无 pageSurface）不再单独走 about:blank 分支',
			);
		});

		test('★ 反向突变：看门狗在断线时跳过体检（占位页不会触发白屏重载循环）', () => {
			assert.match(source, /!slot\.visible \|\| !this\._connection \|\| this\._hostRestarting/,
				'没有连接时必须跳过 _checkPageAlive，否则 data: 占位页会被误判为白屏');
		});

		test('setConnection 断线分支委托同一出口（不各复制一份 about:blank）', () => {
			assert.ok(
				!/else if \(!slot\.view\.webContents\.isDestroyed\(\)\) \{[\s\S]{0,240}about:blank/.test(source),
				'setConnection 的断线分支应调用 _showHostUnavailable',
			);
		});

		test('★ 接线守卫：重启停机切状态页，通道与状态页入口都必须接上', () => {
			assert.ok(source.length > 0, `读不到 ${REL}（cwd=${process.cwd()}）——守卫不能空跑`);
			assert.match(source, /if \(this\._hostRestarting\)/, '断线出口必须有重启状态页分支');
			assert.match(source, /hostRestartingPageUrl\(\{ error: this\._hostRestartError \}\)/, '重启失败原因必须进状态页');
			assert.match(source, /shouldReloadHostUnavailableView\(changed, reloadUnavailable\)/, '连接恢复不能漏掉停在状态页的视图');
			const channel = (() => {
				const abs = join(REPO, 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts');
				return existsSync(abs) ? readFileSync(abs, 'utf8') : '';
			})();
			assert.ok(channel.length > 0, '读不到 dshHarnessChannel.ts——守卫不能空跑');
			assert.match(channel, /case 'restart':[\s\S]{0,500}this\._views\.beginHostRestart\(\)/, 'caption 重启命令必须在 stop 前切状态页');
			assert.match(channel, /case DshHarnessChannelCommand\.BeginHostRestart:[\s\S]{0,160}this\._views\.beginHostRestart\(\)/, 'IDE 侧重启通道必须接上');
			assert.match(channel, /status\.state === 'error' && status\.error[\s\S]{0,200}showHostRestartError/, '重启失败原因必须回传给视图');
			assert.match(channel, /status\.state === 'starting' && this\._hostWasRunning[\s\S]{0,160}this\._views\.beginHostRestart\(\)/,
				'supervisor 进入 starting 且曾运行过就必须切重启状态页（覆盖 Host 意外退出后被自动重拉）');
			assert.match(channel, /this\._hostWasRunning = true/, '首次 running 要记录标志，重启态才有依据');
			assert.match(channel, /catch \(error\) \{[\s\S]{0,160}this\._views\.cancelHostRestart\(\)/, '重启请求异常时不能把状态页永久留在屏幕上');
			assert.match(source, /cancelHostRestart\(\): void/, 'viewHost 必须有撤销重启状态的出口');
			assert.match(source, /!this\._connection \|\| this\._hostRestarting/, '停机期间不许让白屏看门狗抢先重载状态页');
		});
	});
});
