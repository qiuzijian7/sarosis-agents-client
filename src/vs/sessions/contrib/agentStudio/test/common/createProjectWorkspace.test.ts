/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createProjectWorkspaceJson, projectFileNameOf, validateCreateProjectWorkspaceInput } from '../../common/createProjectWorkspace.js';

suite('createProjectWorkspace（项目工作区文件）', () => {

	test('项目名被清理成安全的 .code-workspace 文件名', () => {
		assert.strictEqual(projectFileNameOf('我的项目'), '我的项目.code-workspace');
		assert.strictEqual(projectFileNameOf('a/b:c'), 'a_b_c.code-workspace');
		assert.strictEqual(projectFileNameOf(' ... '), 'project.code-workspace');
	});

	test('生成标准 folders[]，绝对路径并去重、分隔符统一', () => {
		const json = createProjectWorkspaceJson(['C:\\repo\\client', 'C:/repo/client/', 'D:\\repo\\server']);
		assert.deepStrictEqual(JSON.parse(json).folders, [
			{ path: 'C:/repo/client' },
			{ path: 'D:/repo/server' },
		]);
		assert.deepStrictEqual(JSON.parse(json).settings, {});
	});

	test('校验项目名与源文件夹，拒绝相对路径和空列表', () => {
		const valid = validateCreateProjectWorkspaceInput('新项目', ['C:\\repo\\client', '/repo/server']);
		assert.deepStrictEqual(valid?.folders, ['C:\\repo\\client', '/repo/server']);
		assert.strictEqual(validateCreateProjectWorkspaceInput('', ['/repo']), undefined);
		assert.strictEqual(validateCreateProjectWorkspaceInput('新项目', []), undefined);
		assert.strictEqual(validateCreateProjectWorkspaceInput('新项目', ['relative/path']), undefined);
		assert.strictEqual(validateCreateProjectWorkspaceInput('新项目', ['/repo\0bad']), undefined);
	});
});
