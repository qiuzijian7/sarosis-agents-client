// check-deep-ptc-fx-follow.mjs ★ Deep PTC 冒泡特效必须跟随聊天输入框
//
// 真机问题（2026-12-16）：消息流 / 右栏开合让 [data-composer-card] 上下移动后，
// .dpt-fx canvas 仍按首次 kick() 时的 box.composer 发射光点 ⇒ 光点留在旧位置。
// 修复口径：frame() 每帧 place()；place() 更新 canvas transform 并让在飞粒子按
// composer 的位移重投影。这里钉住形态，避免以后再把 place() 移出帧循环。
//
// 跑法：node dsh-plugins/check-deep-ptc-fx-follow.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'dsh-plugins', 'dsh-deep-ptc-mode', 'lib', 'client.js');
const src = readFileSync(CLIENT, 'utf8');

let pass = 0;
const fails = [];
function check(name, ok, detail) {
	if (ok) { pass++; console.log('  ok   ' + name); }
	else { fails.push(name); console.log('  FAIL ' + name + (detail ? '  — ' + detail : '')); }
}

console.log('★ Deep PTC 冒泡特效跟随聊天框守卫\n');

const fx = src.slice(src.indexOf('  function watchFx()'), src.indexOf('  // A read-only outline'));
check('watchFx 实现仍存在', fx.length > 2000);
const frame = fx.slice(fx.indexOf('    function frame(now)'), fx.indexOf('    const center ='));
const place = fx.slice(fx.indexOf('    function place()'), fx.indexOf('    const kick ='));

check('frame() 每帧重定位画布（place() 在帧循环内）', /function frame\(now\)[\s\S]{0,120}place\(\)/.test(frame),
	'缺少 frame 内 place() ⇒ 聊天框移动后 box.composer 过期');
check('place() 仍从 [data-composer-card] 读取几何', /querySelector\(COMPOSER\)\?\.getBoundingClientRect/.test(place));
check('place() 更新 fixed 画布的 transform', /canvas\.style\.transform\s*=\s*`translate\(\$\{left\}px,\$\{top\}px\)`/.test(place));
check('place() 把新 composer 几何存进 box', /box\s*=\s*\{ left, top, width, height, composer \}/.test(place));
check('在飞粒子按 composer 位移重投影，且不重复叠加画布位移',
	/cdx\s*=\s*composer\.left\s*-\s*previous\.composer\.left/.test(place) &&
	!/dx\s*=\s*left\s*-\s*previous\.left/.test(place),
	'必须只按 composer 位移换算一次');
check('ember 仍从最新 box.composer 产生', /const rect = box\.composer/.test(frame));
check('减动效与无粒子停帧行为未被破坏',
	/prefers-reduced-motion: reduce/.test(fx) && /if \(parts\.length \|\| busy\(\)\) raf = document\.hidden \? 0 : requestAnimationFrame\(frame\)/.test(frame));

console.log('\n' + (fails.length ? `✗ ${fails.length} 项失败 / 共 ${pass + fails.length} 项` : `✓ 全部 ${pass} 项通过`));
if (fails.length) process.exit(1);
