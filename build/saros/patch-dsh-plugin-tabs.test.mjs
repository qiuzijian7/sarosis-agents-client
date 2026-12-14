/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** 构建期守卫：`patch-dsh-plugin-tabs.mjs` 的锚点与幂等性（钉住上游 bundle 形态）。 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const patch = readFileSync(join(process.cwd(), 'build/saros/patch-dsh-plugin-tabs.mjs'), 'utf8');
const prepack = readFileSync(join(process.cwd(), 'build/prepack-dsh-runtime.mjs'), 'utf8');
const bundledVersion = JSON.parse(readFileSync(join(process.cwd(), 'dsh-plugins/dsh-compat.json'), 'utf8')).bundled;
const bundle = readFileSync(join(process.cwd(), `dsh-runtime/${bundledVersion}/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js`), 'utf8');

assert.ok(patch.includes(`REVIEWED_VERSION = '${bundledVersion}'`), '补丁的逐版本校验必须与随包版本一致');
assert.match(patch, /tabs\.length>0\?/, '必须保留上游旧条件的锚点（上游换了形态会在这里红）');
assert.match(patch, /ClientSyncNotice/, '必须钉住三元尾部的闭合锚点');
assert.equal((prepack.match(/patchDshPluginTabs\(target\)/g) ?? []).length, 2, 'prepack 两条安装路径都要调用');
assert.equal(bundle.includes('tabs.length>0?(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs'), false, '运行版 bundle 必须是已打补丁形态');
assert.equal(bundle.includes('"data-plugin-header-part":`tabs`'), true, '页签栏元素必须仍在');
console.log('patch-dsh-plugin-tabs: guard OK');