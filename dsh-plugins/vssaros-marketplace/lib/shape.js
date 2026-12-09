// @vssaros/dsh-marketplace — **服务端 pkg → 前端形状**的唯一映射（★ 2026-10-23 抽出）
//
// 为什么抽：`list` / `detail` / `reviewList` 三处各自手写了一遍同样的字段映射
//   （`latest_version ?? ''` / `author_name ?? ''` / `distribution_type ?? 'bundle'` …）
//   ⇒ **改一个字段要改三处，漏一处就是"列表有、详情没有"这类静默不一致** ✗
//   而且映射逻辑困在 `apply()` 闭包里，**单测摸不到**（要起整个 Host）。
//
// 现在：公共字段只有 `baseOf()` 一份；差异部分（已安装版本 / 审核字段 / 版本列表）
//   用显式选项加上去 ✓ 「list 与 detail 的公共字段必须一致」也变成可断言的了。

/**
 * 把"可能不是字符串"的文案字段归一成字符串。
 *
 * ★ 2026-10-23 真机踩到：从 dsh 公开市场同步来的商品，`description` 是
 *   **多语言对象** `{ zh: '…', en: '…' }`（19/19 都是），
 *   而 `String(obj)` 的结果是字面量 **`[object Object]`** ⇒ 页面上直接显示这串鬼东西 ✗
 *
 * 口径：中文字段优先（`zh`/`zh-CN`/`cn`），再 `en`/`default`，最后取第一个非空字符串。
 * 数组按 ` / ` 拼接（少数目录会给 `[{lang,text}]` 形态）。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function textOf(value) {
	if (value === null || value === undefined) { return ''; }
	if (typeof value === 'string') { return value; }
	if (typeof value === 'number' || typeof value === 'boolean') { return String(value); }
	if (Array.isArray(value)) { return value.map(textOf).filter(Boolean).join(' / '); }
	if (typeof value === 'object') {
		const obj = value;
		for (const key of ['zh', 'zh-CN', 'zhCn', 'cn', 'en', 'default']) {
			if (typeof obj[key] === 'string' && obj[key].trim()) { return obj[key]; }
		}
		for (const key of Object.keys(obj)) {
			if (typeof obj[key] === 'string' && obj[key].trim()) { return obj[key]; }
		}
		return '';
	}
	return String(value);
}

/** 各字段的空值口径（服务端可能不返回某个键）。 */
function baseOf(pkg) {
	const p = pkg ?? {};
	return {
		id: p.id,
		kind: p.kind,
		slug: p.slug,
		name: textOf(p.name),
		// `latest_version` 是列表视图的字段；详情可能只给 `version`
		version: p.latest_version ?? p.version ?? '',
		description: textOf(p.description),
		// 详情接口的作者在 `author` 对象里，列表里是 `author_name`
		author: textOf(p.author_name ?? p.author?.display_name ?? p.author?.username ?? ''),
		category: textOf(p.category),
		icon: p.icon ?? '',
		// ★ 2026-10-24：缩略图（16:9）与 icon（小图标）分开；老服务端没有该字段 ⇒ 空串
		cover: p.cover ?? '',
		downloads: Number.isFinite(Number(p.downloads)) && p.downloads !== null && p.downloads !== undefined ? Number(p.downloads) : null,
		installable: typeof p.installable === 'boolean' ? p.installable : null,
		featured: p.featured === true,
		visibility: p.visibility ?? 'public',
		created_at: p.created_at ?? null,
		updated_at: p.updated_at ?? null,
		tags: Array.isArray(p.tags) ? p.tags.map(textOf).filter(Boolean) : [],
		status: p.status ?? 'active',
		distributionType: p.distribution_type ?? 'bundle',
		distribution: p.distribution ?? p.distribution_meta ?? null,
		permissions: p.permissions ?? null,
		// ★ 2026-11-09：Bot 组合包的组件摘要。列表侧由服务端冗余 `bot`（或 `manifest.bot`），
		//   详情侧还能从 versions[].manifest.bot 读到；两者同源，避免「列表没有、详情有」。
		bot: p.bot ?? p.manifest?.bot ?? botFromTags(p.tags) ?? null,
	};
}

/**
 * ★ 2026-11-09：Bot 组合包的组件摘要从商品 `tags` 兜底还原。
 * 服务端不会冗余 `bot` 字段（kinds.ts 不在这个仓库），但发布端会在建包时写
 * `bot:<skills>/<tools>/<mcp>` 这条 tag ⇒ 列表卡片无需改服务端即可显示。
 * 详情页仍以 versions[].manifest.bot 为准（信息更全）。
 */
export function botFromTags(tags) {
	if (!Array.isArray(tags)) { return null; }
	const hit = tags.find(t => /^bot:\d+\/\d+\/\d+$/.test(String(t)));
	if (!hit) { return null; }
	const parts = String(hit).slice(4).split('/').map(Number);
	return { skills: parts[0], tools: parts[1], mcpServers: parts[2], fromTags: true };
}

/**
 * 列表卡片（`list` 与 `reviewList` 共用）。
 *
 * @param {object} pkg 服务端返回的包
 * @param {{ installedVersion?: string, review?: boolean }} [opts]
 *   · `installedVersion`：给了就带上（页面标"已安装/可升级"）
 *   · `review`：审核队列专用字段（`featured` / `pendingSince`）
 */
export function toPackageSummary(pkg, opts = {}) {
	const out = baseOf(pkg);
	if (typeof opts.installedVersion === 'string') {
		out.installedVersion = opts.installedVersion;
	}
	if (opts.review) {
		out.featured = pkg?.featured === true;
		out.pendingSince = pkg?.pending_review_since ?? null;
		// 审核队列里的包几乎都是待审的 ⇒ 默认值不同（列表默认 active）
		if (!pkg?.status) { out.status = 'pending_review'; }
	}
	return out;
}

/**
 * 详情（= 列表卡片的**全部公共字段** + 可见性 + 版本列表）。
 *
 * ⚠ 刻意复用它 `baseOf`：详情与列表的公共字段**永远一致** ✓
 *   （以前各写一遍，加字段时漏了详情 ⇒ 编辑表单拿不到现值，可见性每次被重置 ✗）
 *
 * @param {object} pkg 服务端返回的包
 * @param {{ installedVersion?: string }} [opts]
 *   · `installedVersion`：给了就带上（详情抽屉的按钮也标"已安装"，与卡片一致 ✓）
 */
export function toPackageDetail(pkg, opts = {}) {
	const p = pkg ?? {};
	const out = {
		...baseOf(p),
		// 编辑表单要回显 ⇒ 必须带
		visibility: p.visibility ?? 'public',
		featured: p.featured === true,
		detail_md: textOf(p.detail_md),
		detail_source: textOf(p.detail_source),
		detail_fetched_at: p.detail_fetched_at ?? null,
		source: textOf(p.source),
		versions: (Array.isArray(p.versions) ? p.versions : []).map(v => ({
			id: v.id,
			version: v.version,
			changelog: v.changelog ?? '',
			sha256: v.sha256 ?? '',
			size: v.asset_size ?? 0,
			isLatest: v.is_latest === true,
			created_at: v.created_at ?? null,
			distribution: v.manifest?.distribution ?? v.distribution ?? null,
			manifest: v.manifest ?? null,
		})),
	};
	if (typeof opts.installedVersion === 'string') {
		out.installedVersion = opts.installedVersion;
	}
	return out;
}

/**
 * 已安装项（本地台账 + 升级检查结果；**没有服务端 pkg**）。
 *
 * @param {{ kind: string, storeId: string, version: string, installedAt?: number }} entry
 * @param {string} [latest] 服务端给的最新版本（空 = 不可升级）
 */
export function toInstalledItem(entry, latest = '') {
	return {
		id: entry.storeId,
		kind: entry.kind,
		slug: entry.storeId,
		// ★ 2026-11-10：本地知识库用 `知识库列表/<文件夹>` 的真实名字，不再拿容器 id
		//   （`ext-f0e1fcee`）当显示名。插件优先展示实际包名，最后回退商城标识。
		name: entry.displayName || entry.packageName || entry.storeId,
		...(entry.packageName ? { packageName: entry.packageName } : {}),
		...(entry.format ? { format: entry.format } : {}),
		version: entry.version,
		// ★ 2026-10-29：已安装页签的卡片也必须带 `installedVersion`
		//   —— 否则卡片按"没装"渲染，会出现「已安装列表里的商品显示『安装』按钮」✗
		installedVersion: entry.version,
		description: entry.description || '',
		latestVersion: latest,
		upgradable: Boolean(latest),
		installedAt: entry.installedAt,
		// ★ 2026-11-10：本地新建资源（不在台账）带标记，前端据此给发布入口
		isLocal: entry.isLocal === true,
		...(entry.localId ? { localId: entry.localId } : {}),
		...(entry.sourceDir ? { sourceDir: entry.sourceDir } : {}),
		// `知识库列表/<库名>`：详情/发布时用得上，前端也可据此显示归属
		...(entry.rel ? { rel: entry.rel } : {}),
		// ★ 2026-12-09：启停状态由 Host 按真实来源补到清单项上，形状层保留透传位。
		...(entry.disabled !== undefined ? { disabled: entry.disabled === true } : {}),
		...(entry.enabled !== undefined ? { enabled: entry.enabled === true } : {}),
		...(entry.selfLocked !== undefined ? { selfLocked: entry.selfLocked === true } : {}),
		// ★ 2026-12-09：listBundles 补进来的自带/第三方插件行带这两个标记，
		//   前端据此决定「能不能卸载 / 是不是随包内置」。
		...(entry.builtin !== undefined ? { builtin: entry.builtin === true } : {}),
		...(entry.removable !== undefined ? { removable: entry.removable === true } : {}),
	};
}
