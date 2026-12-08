// The built-in chat surface must not add creative rows to the official model menu.
// Creative generation and model defaults are separate Host contracts.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const plugin = new URL('./vssaros-chat-surface/', import.meta.url);
const read = relative => readFileSync(new URL(relative, plugin), 'utf8');
const manifest = JSON.parse(read('package.json'));
const entry = read('lib/client.js');
const oldChunk = 'client.creative.js';

assert.ok(!entry.includes(oldChunk), '聊天模型菜单不可重新接线旧创作 chunk');
assert.ok(!manifest.files.includes(`lib/${oldChunk}`), '包清单不可重新登记旧创作 chunk');
assert.ok(!existsSync(new URL(`lib/${oldChunk}`, plugin)), '旧创作 chunk 不可被 files 通配符重新打包');
for (const file of readdirSync(new URL('lib/', plugin)).filter(name => /^client\.(?:.+\.)?js$/.test(name))) {
	const source = read(`lib/${file}`).replace(/^.*const CLIENT_BUILD_STAMP = .*$/m, "");
	assert.ok(!/data-vssaros-creative|__vssarosCreative/.test(source), `${file} 不可恢复旧模型菜单的创作分组或监听器`);
}
assert.match(entry, /const CLIENT_BUILD_STAMP\s*=\s*"[^"]{8,}"/, '客户端须保留构建标记');

console.log('[check-dsh-creative-picker] ✓ 聊天界面未接线或打包旧创作菜单，也没有残留的注入标记');
