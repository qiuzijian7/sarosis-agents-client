// check-better-sidebar-model-effort.mjs ★ 侧栏聊天切换模型时的推理档位 回归守卫
//
// 现场：切换聊天框里的模型时推理默认关闭。官方目录在 pi-ai 未写路由级默认档位时
// 报 `defaultEffort: off`，旧逻辑直接取它 ⇒ 切模型即关思考。修复后取模型声明的最高
// 非 off 档位（efforts 是升序列）。本守卫执行 bundle 里的真实 helper，并核对源码与产物
// 都走同一条路径；用户手动选档（`id.startsWith("effort:")`）不在本修复范围。
//
// 跑法：node dsh-plugins/check-better-sidebar-model-effort.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'dsh-plugins', 'dsh-better-sidebar');
const BUNDLES = ['lib/client.js', 'lib/client-registry.js'];
const CASE = {
	reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'off' },
};

let failed = 0;
for (const file of BUNDLES) {
	const text = readFileSync(join(PLUGIN, file), 'utf8');
	const start = text.indexOf('function highestReasoningEffort(');
	const end = text.indexOf('\t\t/** The sessions the host currently hides', start);
	if (start < 0 || end < 0) { failed += 1; console.log(`✗ ${file}: 找不到 highestReasoningEffort`); continue; }
	const helper = new Function(`${text.slice(start, end)}\nreturn highestReasoningEffort;`)();
	const got = helper(CASE.reasoning);
	if (got !== 'high') { failed += 1; console.log(`✗ ${file}: 最高档应为 high，实际 ${JSON.stringify(got)}`); }
	if (helper(undefined) !== undefined || helper({ efforts: [{ id: 'off' }] }) !== undefined) {
		failed += 1; console.log(`✗ ${file}: 无可用档位时应回落 defaultEffort`);
	}
	if (!text.includes('reasoningEffort = highestReasoningEffort(reasoning) ?? reasoning?.defaultEffort;')) {
		failed += 1; console.log(`✗ ${file}: 模型切换没有走最高档 helper`);
	}
	if (!text.includes('reasoningEffort = id.slice(7);')) {
		failed += 1; console.log(`✗ ${file}: 手动选推理档位的路径被改动`);
	}
	console.log(`check-better-sidebar-model-effort: ${file} 已核对`);
}
const source = readFileSync(join(PLUGIN, 'src/client/SideChatView.tsx'), 'utf8');
if (!source.includes('reasoningEffort = highestReasoningEffort(reasoning) ?? reasoning?.defaultEffort')) {
	failed += 1; console.log('✗ src/client/SideChatView.tsx: 模型切换没有走最高档 helper');
}
if (failed > 0) { console.log(`失败 ${failed} 项`); process.exit(1); }
console.log('check-better-sidebar-model-effort: ok（源码 + 2 个 bundle）');
