/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.2.3-alpha.4';

// Keep DSH's existing ask/never tuples and replay semantics. Add a managed mode
// that decides only after explicit Host answerers had the opportunity to claim
// a request, but before generic interactive forwarding can open a card.
const changes = {
	'dsh-user-approval': {
		'lib/index.js': [
			['static Config = z.object({ policy: z.union(["ask", "never"]).default("ask") });',
				'static Config = z.object({ policy: z.union(["ask", "never"]).default("ask"), vssarosFullAccess: z.boolean().default(false) });'],
			['return effective(agent) === "never" ? NEVER_SENTENCE : ASK_SENTENCE;',
				'return this.vssarosAutomaticallyApproves(agent.session) ? "This session has VsSaros Full access. DSH session tool approvals are automatic; independent consent and hard denials still apply." : effective(agent) === "never" ? NEVER_SENTENCE : ASK_SENTENCE;'],
			['const outcome = await this.decide(req, session);',
				['let automatic = false;', 'const outcome = await this.decide(req, session, () => { automatic = true; });'].join('\n\t\t')],
			['\n\t\t\toutcome\n\t\t});\n\t\treturn outcome;',
				'\n\t\t\toutcome,\n\t\t\t...(automatic && outcome === "allowed-once" ? { source: "full-access-policy" } : {})\n\t\t});\n\t\treturn outcome;'],
			['async decide(req, session) {', [
				'vssarosAutomaticallyApproves(session) {',
				'\treturn this.config.vssarosFullAccess === true && this.ctx.get("permissionPresets")?.current(session) === "danger-full-access";',
				'}',
				'async decide(req, session, markAutomatic) {',
			].join('\n\t')],
			['if (this.effectivePolicy(session) === "never") return "rejected";', [
				'const fullAccess = this.vssarosAutomaticallyApproves(session);',
				'if (!fullAccess && this.effectivePolicy(session) === "never") return "rejected";',
				'const resolveDefault = () => {',
				'\tif (signal?.aborted) return Promise.resolve("cancelled");',
				'\tif (!fullAccess) return Promise.resolve("unavailable");',
				'\tmarkAutomatic();',
				'\treturn Promise.resolve("allowed-once");',
				'};',
			].join('\n\t\t')],
			['"approval/request", req, () => Promise.resolve("unavailable")',
				'"approval/request", { ...req, vssarosFullAccess: fullAccess }, resolveDefault'],
		],
		'lib/types/index.d.ts': [['readonly policy?: ApprovalPolicy;', 'readonly policy?: ApprovalPolicy;\n    readonly vssarosFullAccess?: boolean;']],
		'lib/types/types.d.ts': [['outcome: ApprovalOutcome;', 'outcome: ApprovalOutcome;\n            source?: "full-access-policy";']],
	},
	'dsh-api-remotes': {
		'lib/index.js': [['return forwardWaterfall(queue, event, request, {',
			['if (event === "approval/request" && request.vssarosFullAccess === true) return next();',
				'return forwardWaterfall(queue, event, request, {'].join('\n\t\t\t\t')]],
	},
	'dsh-base': {
		'cordis.patch.yml': [[
			"policy: !!js \"(process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'\"",
			"policy: !!js \"(process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'\"\n        vssarosFullAccess: !!js process.env.VSSAROS_DSH_FULL_ACCESS_APPROVAL === '1'",
		]],
	},
	'dsh-client-ui-permission-presets': {
		'lib/client.js': [
			['启用完全权限后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
				'在 VsSaros 中，完全权限会自动批准新会话的工具操作，包括可能扣费、上传资料或写入文件。仅在信任后续任务时启用。'],
			['启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
				'在 VsSaros 中，完全权限会自动批准本会话的工具操作，包括可能扣费、上传资料或写入文件。仅在信任当前任务时启用。'],
			['Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
				'In VsSaros, Full access automatically approves tool requests in new sessions, including actions that may incur charges, upload data, or write files. Use it only for trusted tasks.'],
			['Full access reduces confirmation steps and lets the agent perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust the current task.',
				'In VsSaros, Full access automatically approves tool requests in this session, including actions that may incur charges, upload data, or write files. Use it only for trusted tasks.'],
		],
	},
};

export function patchDshFullAccessApproval(runtimeDir) {
	const pending = [];
	for (const [name, files] of Object.entries(changes)) {
		const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', name);
		const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
		if (manifest.name !== `@deepseek-ai/${name}` || manifest.version !== REVIEWED_VERSION) {
			throw new Error(`DSH full-access approval patch requires @deepseek-ai/${name}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
		}
		for (const [file, edits] of Object.entries(files)) {
			const path = join(dir, file);
			const original = readFileSync(path, 'utf8');
			let result = original;
			for (const [before, after] of edits) {
				if (result.split(after).length === 2) { continue; }
				if (result.split(before).length !== 2 || result.includes(after)) {
					throw new Error(`DSH full-access approval patch anchor changed in ${name}/${file}: ${before}`);
				}
				result = result.replace(before, () => after);
			}
			if (original !== result) { pending.push([path, result]); }
		}
	}
	for (const [path, result] of pending) { writeFileSync(path, result, 'utf8'); }
	return pending.length;
}

