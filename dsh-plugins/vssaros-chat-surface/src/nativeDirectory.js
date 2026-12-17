// View-only directory policy: registrations and task-to-page entry points are unaffected.
// Only verified standalone launch cards belong here; unrecognized cards remain visible.
const DIRECTORY_CARDS = new Set([
	'dsh-better-sidebar:files::files',
	'dsh-better-sidebar:editor::editor',
	'dsh-better-sidebar:git::git',
	'dsh-better-sidebar:subagent::subagent',
	'dsh-better-sidebar:sidechat::sidechat',
	'@deepseek-ai/dsh-client-ui-sidebar-files::workspace',
	'@deepseek-ai/dsh-client-ui-sidebar-terminal::new',
	'@deepseek-ai/dsh-client-ui-sidebar-browser::new',
]);

/** A registry card's stable identity is provider and contribution ID, not its localized label. */
export function isDirectoryCardVisible(entry) {
	if (entry === null || typeof entry !== 'object') { return true; }
	const providerId = String(entry.providerId ?? '');
	const entryId = String(entry.entryId ?? '');
	return DIRECTORY_CARDS.has(providerId + '::' + entryId);
}

/** Install the view-only policy with the host; removing the effect unregisters it. */
export function installDirectoryPolicy(ctx) {
	const applyPolicy = ctx.slots.inject('settings.section', () => ctx.slots.register({
		name: 'settings.section',
		id: 'vssaros-sidecard-directory-policy',
		order: 240,
		inject: () => ({ isDirectoryEntryVisible: card => isDirectoryCardVisible(card) }),
	}, () => null));
	return ctx.effect(() => {
		const visible = card => isDirectoryCardVisible(card);
		const disposeRoute = typeof ctx.provide === 'function' ? ctx.provide('vssarosDirectoryPolicy', { isDirectoryEntryVisible: visible }) : undefined;
		return () => {
			if (typeof disposeRoute === 'function') { disposeRoute(); }
			applyPolicy();
		};
	});
}
