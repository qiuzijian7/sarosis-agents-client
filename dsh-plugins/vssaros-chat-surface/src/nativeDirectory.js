// View-only directory policy: registrations and task-to-page entry points are unaffected.
// Only verified standalone launch cards belong here; unrecognized cards remain visible.
// 工作台入口由 desktopWorkbenches 经 Better Sidebar 注册为 native tab：其 provider
// 固定为 "dsh-better-sidebar:<id>"，entryId 等于 workbench tab 的 id。
// 只放行显式贡献开始页的已验证内置入口；未知 provider 不按前缀放行。
const WORKBENCH_PROVIDER_PREFIX = 'dsh-better-sidebar:';
const WORKBENCH_TAB_IDS = new Set([
	'vssaros-wb-kb',
	'vssaros-wb-memory-tab',
	'vssaros-wb-marketplace',
	'vssaros-wb-dashboard',
	'vssaros-wb-sessions',
	'vssaros-wb-session-tiles',
	'vssaros-wb-codebase',
	'vssaros-wb-media',
]);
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
	if (DIRECTORY_CARDS.has(providerId + '::' + entryId)) { return true; }
	// A verified provider can explicitly contribute a standalone start card.
	// Bare registrations, mismatched identities, and unconfirmed workbenches stay hidden.
	return WORKBENCH_TAB_IDS.has(entryId) && providerId === entry.providerId
		&& providerId === WORKBENCH_PROVIDER_PREFIX + entry.kind
		&& entryId === entry.kind && entry.kind !== 'vssaros-wb-guide'
		&& entry.isContributedDirectoryCard === true;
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
