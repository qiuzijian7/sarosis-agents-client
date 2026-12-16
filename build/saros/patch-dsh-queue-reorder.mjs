/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * DSH 0.3.0-rc.1 排队消息排序补丁（构建期打到随包运行时 + profile 种子）。
 *
 * 官方 QueueDock 只支持 edit / remove / steer，队列顺序即投递顺序，用户无法调整。
 * 这里给 `session/updateQueue` 增加 `move` 动作：把 itemId 对应的待发消息从
 * `next-turn` 队列摘下，插到 beforeId 之前；beforeId 省略时移到队尾。
 * 宿主复用官方 `agent.inbox.splice`（与 edit/remove 同一持久化语义），
 * 不新增事件类型、不改投递链路。UI 在每行操作栏加「上移/下移」两枚按钮。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.3.0-rc.1';
const API_PACKAGE = '@deepseek-ai/dsh-api-session-controller';
const UI_PACKAGE = '@deepseek-ai/dsh-client-ui-conversation';

const MOVE_KIND = 'move';
const QUEUE_REORDER_DATA = 'data-queue-reorder';

// ── 宿主命令：dsh-api-session-controller/lib/index.js ───────────────────────
const COMMAND_BEFORE = '			case "steer":\n\t\t\t\tagent.inbox.remove(request.itemId);\n\t\t\t\tagent.steer(message);\n\t\t\t\tbreak;';
const COMMAND_AFTER = COMMAND_BEFORE + '\n' + [
'			case "move": {',
'				if (target !== "next-turn") throw new RemoteError("session/queue-item-not-found", "queued item is no longer pending", { itemId: request.itemId });',
'				const pending = [...agent.inbox.nextTurn];',
'				const from = pending.findIndex(entry => entry.id === request.itemId);',
'				if (from < 0) throw new RemoteError("session/queue-item-not-found", "queued item is no longer pending", { itemId: request.itemId });',
'				const [moved] = pending.splice(from, 1);',
'				let to = pending.length;',
'				if (request.action.beforeId !== void 0) {',
'					to = pending.findIndex(entry => entry.id === request.action.beforeId);',
'					if (to < 0) throw new RemoteError("session/queue-item-not-found", "queued item is no longer pending", { itemId: request.action.beforeId });',
'				}',
'				if (to !== from) agent.inbox.splice("next-turn", 0, pending.length + 1, [...pending.slice(0, to), moved, ...pending.slice(to)]);',
'				break;',
'			}',
''].join('\n').replace(/\n$/, '');

// ── wire 校验：typert.host.js / typert.remote-client.js ─────────────────────
const SCHEMA_UNION_TAIL = "}), z.KIND({\n  'kind': z.literal(\"steer\").readonly(),\n})]).readonly(),";
const SCHEMA_UNION_PATCHED = "}), z.KIND({\n  'kind': z.literal(\"steer\").readonly(),\n}), z.KIND({\n  'kind': z.literal(\"move\").readonly(),\n  'beforeId': z.string().readonly().optional(),\n})]).readonly(),";

const CATALOG_BEFORE = "export type QueueAction = {\\n    readonly kind: \\'edit\\';\\n    readonly content: readonly TextBlock[];\\n} | {\\n    readonly kind: \\'remove\\';\\n} | {\\n    readonly kind: \\'steer\\';\\n};";
const CATALOG_AFTER = "export type QueueAction = {\\n    readonly kind: \\'edit\\';\\n    readonly content: readonly TextBlock[];\\n} | {\\n    readonly kind: \\'remove\\';\\n} | {\\n    readonly kind: \\'steer\\';\\n} | {\\n    readonly kind: \\'move\\';\\n    readonly beforeId?: MessageId;\\n};";

const DECLARATION_BEFORE = "export type QueueAction = { readonly kind: 'edit'; readonly content: readonly TextBlock[]; } | { readonly kind: 'remove'; } | { readonly kind: 'steer'; };";
const DECLARATION_AFTER = "export type QueueAction = { readonly kind: 'edit'; readonly content: readonly TextBlock[]; } | { readonly kind: 'remove'; } | { readonly kind: 'steer'; } | { readonly kind: 'move'; readonly beforeId?: MessageId; };";

// ── UI：dsh-client-ui-conversation/lib/client.js ────────────────────────────
const UI_MAP_BEFORE = 'listVisible&&queue.map(row=>{const attachments=queueAttachments(row.content);';
const UI_MAP_AFTER = 'listVisible&&queue.map((row,rowIndex)=>{const attachments=queueAttachments(row.content);';

const UI_ACTIONS_BEFORE = '})})]},row.id)}),listVisible&&pendingQueue.map(submission=>{';
const UI_ACTIONS_AFTER = [
'})}),queue.length>1&&!editing&&(0,react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment,{children:[',
'(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Tooltip,{portal:true,label:t(`queue.moveUp`),side:`bottom`,delayMs:500,children:(0,react_jsx_runtime.jsx)(`button`,{type:`button`,className:QueueDock_module_css_default.action,"aria-label":t(`queue.moveUp`),"data-queue-reorder":`up`,disabled:busy!==null||rowIndex===0,onClick:()=>{applyAction(row.id,{kind:`move`,beforeId:queue[rowIndex-1].id},t(`queue.moveFailed`))},children:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconChevronUpOutlineRegular,{size:14})})}),',
'(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Tooltip,{portal:true,label:t(`queue.moveDown`),side:`bottom`,delayMs:500,children:(0,react_jsx_runtime.jsx)(`button`,{type:`button`,className:QueueDock_module_css_default.action,"aria-label":t(`queue.moveDown`),"data-queue-reorder":`down`,disabled:busy!==null||rowIndex>=queue.length-1,onClick:()=>{applyAction(row.id,{kind:`move`,beforeId:rowIndex+2<queue.length?queue[rowIndex+2].id:void 0},t(`queue.moveFailed`))},children:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconChevronDownOutlineRegular,{size:14})})})]})]},row.id)}),listVisible&&pendingQueue.map(submission=>{'
].join('');

// The literal above splits a source line; keep one exact replacement string.
const UI_ACTIONS_AFTER_EXACT = UI_ACTIONS_AFTER;

const LOCALES = [
	{ name: 'zh', moveUp: '上移排队消息', moveDown: '下移排队消息', moveFailed: '排序失败：这条消息可能已经开始发送。' },
	{ name: 'en', moveUp: 'Move queued message up', moveDown: 'Move queued message down', moveFailed: 'Reorder failed: this message may have already started sending.' },
	{ name: 'ja', moveUp: 'キュー済みメッセージを上に移動', moveDown: 'キュー済みメッセージを下に移動', moveFailed: '並べ替えに失敗しました。このメッセージはすでに送信が開始されている可能性があります。' },
	{ name: 'es', moveUp: 'Subir mensaje en cola', moveDown: 'Bajar mensaje en cola', moveFailed: 'No se pudo reordenar: este mensaje puede haber empezado a enviarse.' },
	{ name: 'fr', moveUp: 'Monter le message en attente', moveDown: 'Descendre le message en attente', moveFailed: 'Échec du réordonnancement : ce message a peut-être déjà commencé à être envoyé.' },
	{ name: 'de', moveUp: 'Nachricht in der Warteschlange nach oben verschieben', moveDown: 'Nachricht in der Warteschlange nach unten verschieben', moveFailed: 'Neuordnung fehlgeschlagen: Diese Nachricht wird möglicherweise bereits gesendet.' },
	{ name: 'ru', moveUp: 'Переместить сообщение в очереди выше', moveDown: 'Переместить сообщение в очереди ниже', moveFailed: 'Не удалось изменить порядок: это сообщение, возможно, уже отправляется.' },
	{ name: 'pt', moveUp: 'Mover mensagem na fila para cima', moveDown: 'Mover mensagem na fila para baixo', moveFailed: 'Falha ao reordenar: esta mensagem pode já ter começado a ser enviada.' },
];

/** Replace one exact upstream anchor; fail loudly when the reviewed source changed. */
function replaceExactly(source, before, after, label) {
	const count = source.split(before).length - 1;
	if (count === 1 && source.includes(after)) { return source; }
	if (count !== 1 || source.includes(after)) {
		throw new Error(`DSH queue reorder patch anchor changed: ${label} (${count} matches)`);
	}
	return source.replace(before, () => after);
}

export function patchDshQueueReorderApiIndexSource(source) {
	return replaceExactly(source, COMMAND_BEFORE, COMMAND_AFTER, 'api command');
}

export function patchDshQueueReorderTypertSource(source) {
	let patched = source.includes(DECLARATION_BEFORE)
		? replaceExactly(source, DECLARATION_BEFORE, DECLARATION_AFTER, 'QueueAction declaration')
		: source;
	for (const kind of ['object', 'strictObject']) {
		patched = replaceExactly(patched,
			SCHEMA_UNION_TAIL.replace(/KIND/g, kind),
			SCHEMA_UNION_PATCHED.replace(/KIND/g, kind),
			`${kind} union`);
	}
	return patched;
}

export function patchDshQueueReorderCatalogSource(source) {
	return replaceExactly(source, CATALOG_BEFORE, CATALOG_AFTER, 'api catalog');
}

export function patchDshQueueReorderUiSource(source) {
	let patched = replaceExactly(source, UI_MAP_BEFORE, UI_MAP_AFTER, 'queue row index');
	patched = replaceExactly(patched, UI_ACTIONS_BEFORE, UI_ACTIONS_AFTER_EXACT, 'queue row actions');
	let cursor = 0;
	for (const locale of LOCALES) {
		const before = '"queue.steer.unavailable":';
		const at = patched.indexOf(before, cursor);
		if (at < 0) { throw new Error(`DSH queue reorder patch anchor changed: locale ${locale.name}`); }
		const inserted = `"queue.moveUp":\`${locale.moveUp}\`,"queue.moveDown":\`${locale.moveDown}\`,"queue.moveFailed":\`${locale.moveFailed}\`,`;
		patched = patched.slice(0, at) + inserted + patched.slice(at);
		cursor = at + inserted.length + before.length;
	}
	return patched;
}

/** Idempotency markers, one per patched file. */
function alreadyPatched(source, marker) { return source.includes(marker); }

function patchFile(runtimeDir, packageName, relative, transform, marker) {
	const path = join(runtimeDir, 'node_modules', ...packageName.split('/'), relative);
	if (!existsSync(path)) { return 0; }
	const source = readFileSync(path, 'utf8');
	if (alreadyPatched(source, marker)) { return 0; }
	const patched = transform(source);
	if (patched === source) { return 0; }
	writeFileSync(path, patched, 'utf8');
	return 1;
}

function assertPackage(runtimeDir, name) {
	const path = join(runtimeDir, 'node_modules', ...name.split('/'), 'package.json');
	const manifest = JSON.parse(readFileSync(path, 'utf8'));
	if (manifest.name !== name || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH queue reorder patch requires ${name}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
}

/** Patch one runtime tree (bundled runtime or a profile seed root). */
export function patchDshQueueReorder(runtimeDir) {
	assertPackage(runtimeDir, API_PACKAGE);
	assertPackage(runtimeDir, UI_PACKAGE);
	let changed = 0;
	changed += patchFile(runtimeDir, API_PACKAGE, 'lib/index.js', patchDshQueueReorderApiIndexSource, 'case "move": {');
	for (const relative of ['lib/typert.host.js', 'lib/typert.remote-client.js']) {
		changed += patchFile(runtimeDir, API_PACKAGE, relative, patchDshQueueReorderTypertSource, '\'kind\': z.literal("move").readonly()');
	}
	changed += patchFile(runtimeDir, UI_PACKAGE, 'lib/client.js', patchDshQueueReorderUiSource, QUEUE_REORDER_DATA);
	// Type declarations and Cordis API catalogs are documentation/introspection only;
	// keeping them in sync avoids type-level drift in editor tooling.
	for (const [name, relative] of [
		[API_PACKAGE, 'lib/types/types.d.ts'],
		[API_PACKAGE, 'src/types.ts'],
		['@deepseek-ai/dsh-cordis-host-runner', 'src/api-catalog.ts'],
		['@deepseek-ai/dsh-cordis-client-runner', 'src/client/api-catalog.ts'],
	]) {
		const path = join(runtimeDir, 'node_modules', ...name.split('/'), relative);
		if (!existsSync(path)) { continue; }
		const transform = relative.includes('api-catalog')
			? patchDshQueueReorderCatalogSource
			: relative === 'lib/types/types.d.ts'
				? (source) => replaceExactly(source,
					"} | {\n    readonly kind: 'steer';\n};",
					"} | {\n    readonly kind: 'steer';\n} | {\n    readonly kind: 'move';\n    /** Insert before this id; omit to append. */\n    readonly beforeId?: MessageId;\n};",
					'queue action declaration')
				: (source) => replaceExactly(source,
					"  | { readonly kind: 'steer' }",
					"  | { readonly kind: 'steer' }\n  | {\n    readonly kind: 'move'\n    /** Insert before this id; omit to append. */\n    readonly beforeId?: MessageId\n  }",
					'queue action source declaration');
		const source = readFileSync(path, 'utf8');
		if (source.includes('readonly beforeId?: MessageId')) { continue; }
		const patched = transform(source);
		if (patched !== source) { writeFileSync(path, patched, 'utf8'); changed++; }
	}
	return changed;
}