/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Sarosis. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Marketplace 服务接口 —— 对接 VsSaros 商城服务端，实现 agent/skill/mcp/知识库
 * 的浏览、下载、上传与升级检查。
 *
 * 商城服务端地址由配置项 `saros.marketplace.url` 指定（默认线上地址）。
 * 登录态（JWT token）持久化到 IStorageService。
 *
 * 资源包格式：package.tar.gz 内含 manifest.json + 资源文件，详见商城设计文档。
 */

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';

/**
 * 资源类型。
 *
 * ★ 2026-10-22：新增 `workbench`（工作台 = dsh 插件包）。
 * 口径与服务端 `saros-marketplace/src/packages/kinds.ts` 的 `PACKAGE_KINDS` **逐字对应** ✓
 * （两边错开 ⇒ 会装不上的那种"静默"错位 ⇒ 有守卫核对 ✓）。
 */
export type PackageKind = 'agent' | 'skill' | 'mcp' | 'knowledge' | 'workflow' | 'workbench';

/*
 * ⚠ 服务端**还会**返回 kind = `plugin`（6704 个 dsh 插件，与 workbench 同类：本体在 npm / GitHub）。
 *
 * 为什么不加进 `PackageKind`：那会让 7 处 `Record<PackageKind, string>`（标签 / 图标表）全部报
 *   "Property 'plugin' is missing"，而那些表本来就没有"插件"这一档 ✗。
 * 为什么不在这里导出一个常量：2026-10-24 实测 `SERVER_ONLY_EXTERNAL_KINDS is not defined`
 *   （IDE 运行中改文件、模块加载到半成品状态就会炸）⇒ 判定逻辑就地写在用它的那个文件里，
 *   **不跨模块传值**，少一个能被缓存住的机会。
 */

/** 分发方式：bundle = 包本体随版本上传；其余 = 外部发布源（workbench 走这条）。 */
export type DistributionType = 'bundle' | 'npm' | 'github-release' | 'github-source';

/** 外部发布源描述（与 dsh 市场协议 v2 同口径）。 */
export interface IPackageDistribution {
	readonly type: Exclude<DistributionType, 'bundle'>;
	readonly name?: string;
	readonly url?: string;
	readonly sha256?: string;
	readonly bytes?: number;
	readonly commit?: string;
	readonly peerRange?: string;
}

/**
 * 权限（★ 2026-10-22）。
 *
 * ★ **由服务端裁决后下发，客户端不判定** ⇒ 客户端（含 dsh 侧商城工作台）只渲染按钮可用性 ✓。
 */
export interface IPackagePermissions {
	readonly isAuthor: boolean;
	readonly isAdmin: boolean;
	readonly canEdit: boolean;
	readonly canPublish: boolean;
	readonly canDelete: boolean;
	readonly canReview: boolean;
}

/** 商城用户 */
export interface IMarketplaceUser {
	readonly id: string;
	readonly username: string;
	readonly displayName?: string;
	readonly role: 'user' | 'admin';
	readonly avatarUrl?: string;
}

/** 资源包列表项 */
export interface IMarketplacePackage {
	readonly id: string;
	readonly kind: PackageKind;
	readonly slug: string;
	readonly name: string;
	readonly description?: string;
	readonly category?: string;
	readonly icon?: string;
	readonly visibility: 'public' | 'private';
	readonly tags: readonly string[];
	readonly latestVersion?: string;
	readonly downloads?: number;
	/** 使用指南（Markdown 格式，用于详情页"描述"Tab展示） */
	readonly useGuide?: string;
	/** 作者名称 */
	readonly authorName?: string;
	/** 更新时间戳（毫秒） */
	readonly updatedAt?: number;
	/** 版本列表（列表接口可能不返回，详情接口返回） */
	readonly versions?: readonly IMarketplaceVersion[];
	/** ★ 2026-10-22：分发方式（bundle = 包本体随版本上传） */
	readonly distributionType?: DistributionType;
	/** ★ 2026-10-22：外部发布源描述（workbench） */
	readonly distribution?: IPackageDistribution;
	/** ★ 2026-10-22：权限（服务端裁决后下发；客户端不自行判定） */
	readonly permissions?: IPackagePermissions;
	/** ★ 2026-10-22：商品状态（active / pending_review / removed） */
	readonly status?: string;
}

/** 资源版本 */
export interface IMarketplaceVersion {
	readonly id: string;
	readonly version: string;
	readonly changelog?: string;
	readonly sha256: string;
	readonly size: number;
	readonly isLatest: boolean;
	readonly createdAt: number;
	/** 版本的 manifest（含 MCP 配置等），从服务端获取 */
	readonly manifest?: any;
}

/** 资源包详情（含版本列表） */
export interface IMarketplacePackageDetail extends IMarketplacePackage {
	readonly author?: { id: string; username: string; displayName?: string };
	readonly versions: readonly IMarketplaceVersion[];
}

/** 升级信息 */
export interface IUpgradeInfo {
	readonly kind: PackageKind;
	readonly storeId: string;
	readonly current: string;
	readonly latest: string;
	readonly changelog?: string;
	readonly downloadUrl: string;
	readonly sha256: string;
	readonly size: number;
	/**
	 * ★ 2026-10-22：外部发布源描述（workbench）。
	 * 缺省 = 走 `downloadUrl` 下载 tar.gz；存在 = 该版本本体在外部 ⇒ 按它装 ✓。
	 */
	readonly distribution?: IPackageDistribution;
}

/** 升级检查项 */
export interface IUpgradeCheckItem {
	readonly kind: PackageKind;
	readonly storeId: string;
	readonly version: string;
}

/** 已安装包记录（installed-packages.json 条目） */
export interface IInstalledPackageInfo {
	readonly kind: PackageKind;
	readonly storeId: string;
	readonly version: string;
	/**
	 * 来源：installed=从商城下载安装；published=本机上传到商城。
	 * 旧数据无此字段时按 installed 兼容处理。
	 */
	readonly source?: 'installed' | 'published';
	readonly installedAt?: string;
}

/** 下载安装结果 */
export interface IInstallResult {
	readonly kind: PackageKind;
	readonly storeId: string;
	readonly version: string;
	/** 安装到的本地目录 URI */
	readonly targetDir: string;
	/** 是否携带预建索引（.ftindex.json / .kbkernel.json），调用方可跳过 rebuild */
	readonly hasPrebuiltIndex?: boolean;
}

/** 发布选项 */
export interface IPublishOptions {
	/** 版本号（覆盖 manifest 中的 version） */
	readonly version?: string;
	/** 显示名称（覆盖 manifest 中的 name） */
	readonly name?: string;
	/** 描述（覆盖 manifest 中的 description） */
	readonly description?: string;
	/** 分类（覆盖 manifest 中的 category） */
	readonly category?: string;
	/** 作者（覆盖 manifest 中的 author） */
	readonly author?: string;
	/** 可见性：公开或私有 */
	readonly visibility?: 'public' | 'private';
	/** 标签列表 */
	readonly tags?: readonly string[];
	/** 使用指南（Markdown 格式） */
	readonly useGuide?: string;
	/** 变更日志（随上传版本提交，作为 x-changelog 请求头） */
	readonly changelog?: string;
	/** 关联的 skill 包 slug 列表 */
	readonly skillRefs?: readonly string[];
	/** 关联的 MCP 包 slug 列表 */
	readonly mcpRefs?: readonly string[];
}

/** 列表查询参数 */
export interface IListPackagesOptions {
	readonly kind?: PackageKind;
	readonly q?: string;
	readonly category?: string;
	readonly page?: number;
	readonly pageSize?: number;
	readonly sort?: 'recent' | 'popular' | 'name';
	/** ★ 2026-10-22：我的发布 / 待审核（**服务端筛**，客户端不猜） */
	readonly scope?: 'all' | 'mine' | 'review';
}

/**
 * colaskill 抓取批次（`saros-marketplace/scripts/import-colaskill.mjs`）把 GitHub/封面/star 数/作者
 * 塞进了 description 的尾部标记行（packages 表没有扩展字段，zod 会剥未知字段 ⇒ 只能搭 description 的车）。
 * 这里按行解析回来；非抓取批次的包返回原 description。
 */
export function parseColaSkillMeta(pkg: IMarketplacePackage): { desc: string; github?: string; cover?: string; author?: string; stars?: string; sourceUrl?: string } {
	const lines = (pkg.description ?? '').split('\n');
	const meta: { github?: string; cover?: string; author?: string; stars?: string; sourceUrl?: string } = {};
	const descLines: string[] = [];
	for (const line of lines) {
		let m;
		if ((m = /^GitHub: (\S+?)(?:（(.+?) stars）)?$/.exec(line))) { meta.github = m[1]; meta.stars = m[2]; }
		else if ((m = /^封面: (\S+)$/.exec(line))) { meta.cover = m[1]; }
		else if ((m = /^作者: (.+)$/.exec(line))) { meta.author = m[1]; }
		else if ((m = /^来源: Cola Skill（(\S+?)）$/.exec(line))) { meta.sourceUrl = m[1]; }
		else if (line === '---' || line.startsWith('开源许可:')) { /* 跳过分隔与许可行 */ }
		else { descLines.push(line); }
	}
	return { desc: descLines.join('\n').trim(), ...meta };
}

/** 这个包是不是 colaskill 抓取批次（tags 里打了 'cola-skill' 标记）。 */
export function isColaSkillPackage(pkg: IMarketplacePackage): boolean {
	return (pkg.tags ?? []).includes('cola-skill');
}

export const IMarketplaceService = createDecorator<IMarketplaceService>('marketplaceService');

export interface IMarketplaceService {
	readonly _serviceBrand: undefined;

	/** 登录态变化事件 */
	readonly onDidChangeLogin: Event<void>;

	/**
	 * 安装/发布/卸载记录（installed-packages.json）变化事件。
	 * 订阅方（各资源 view）据此重读 getInstalled() 刷新「已上传/已安装/可升级」状态，
	 * 解决「从 editorpane 发布后列表视图不刷新」的问题。
	 */
	readonly onDidChangeInstalled: Event<void>;

	/** 商城服务端地址 */
	readonly endpoint: string;

	// ── 认证 ──────────────────────────────────────────────
	isLoggedIn(): boolean;
	getCurrentUser(): IMarketplaceUser | undefined;
	/**
	 * 公开登录守卫：未登录时尝试用 TOF 票据自动同步登录，仍失败则抛出
	 * "未登录商城，请先在 VsSaros 中完成 TOF 登录"。供上传等操作的 UI 前置校验。
	 */
	ensureLoggedIn(): Promise<void>;
	login(username: string, password: string): Promise<void>;
	/** 用 TOF 票据登录商城（复用 VsSaros 登录态） */
	loginWithTof(): Promise<void>;
	logout(): void;

	// ── 浏览 ──────────────────────────────────────────────
	listPackages(opts?: IListPackagesOptions): Promise<{ items: readonly IMarketplacePackage[]; total: number }>;
	getPackage(slug: string): Promise<IMarketplacePackageDetail>;

	// ── 下载安装 ──────────────────────────────────────────
	/**
	 * 下载指定版本并安装到本地资源目录。
	 * - agent  → ~/.vssaros/agents/custom/{id}/
	 * - skill  → ~/.vssaros/skills/{id}/
	 * - mcp    → ~/.vssaros/mcp/{id}/
	 * - knowledge → ~/.vssaros/knowledge-base/{id}/
	 */
	download(storeId: string, version: string, kind: PackageKind): Promise<IInstallResult>;

	// ── 卸载 ──────────────────────────────────────────────
	/**
	 * 卸载已安装的资源包：删除本地安装目录 + 从 installed-packages.json 移除记录。
	 */
	uninstall(storeId: string, kind: PackageKind): Promise<void>;

	// ── 已安装查询 ────────────────────────────────────────
	/**
	 * 读取本地 installed-packages.json，返回已安装的资源列表（含 source 来源标记）。
	 */
	getInstalled(): Promise<readonly IInstalledPackageInfo[]>;

	/**
	 * 记录一条「已安装」（写 installed-packages.json；同 kind+storeId 覆盖）。
	 *
	 * ★ 2026-10-22：为什么需要它 —— **workbench 走的是 dsh 插件通道**（不是数据根目录）⇒
	 *   `download()` 那条链（它内部记账）覆盖不到它 ⇒ 装完不记台账 ⇒
	 *   「已安装」页签看不到、升级检查也查不到 ✗。
	 *   ⇒ 装工作台成功后由调用方显式记一笔 ✓（台账是"我装了什么"的唯一真源）。
	 */
	recordInstalled(entry: {
		readonly kind: PackageKind;
		readonly storeId: string;
		readonly version: string;
		/** 来源（默认 'installed'） */
		readonly source?: 'installed' | 'published';
	}): Promise<void>;

	/**
	 * 移除一条「已安装」记录（只动台账，不删任何目录）。
	 *
	 * ⚠ workbench 卸载时用它：插件本体由主进程卸掉 ⇒ 这里只清账 ✓。
	 */
	forgetInstalled(kind: PackageKind, storeId: string): Promise<void>;

	// ── 残留记录清理 ──────────────────────────────────────
	/**
	 * 批量移除「已安装」记录（仅更新 installed-packages.json，不删除任何目录）。
	 * 用于清理本地目录已被外部删除但记录未清理的残留项。
	 */
	removeInstalledRecords(records: ReadonlyArray<{ kind: PackageKind; storeId: string }>): Promise<void>;

	// ── 上传发布 ──────────────────────────────────────────
	/**
	 * 将本地资源打包发布到商城。localId 为本地资源标识（对应 manifest.id = slug）。
	 */
	publish(localId: string, kind: PackageKind, opts?: IPublishOptions): Promise<{ version: string }>;

	/**
	 * 发布前冲突检查：slug 与 name 均需在商城唯一，否则抛错。
	 * - slug 冲突：已有同 slug 但不同 kind 的包
	 * - name 冲突：已有同名（忽略大小写）但不同 slug 的包
	 * 供 publish 内部及 agent 依赖（skill 先检）复用。
	 */
	checkPublishConflicts(slug: string, name: string, kind: PackageKind): Promise<void>;

	/**
	 * 下架指定版本（仅作者）。服务端会在删除 is_latest 版本后自动重算最新版本。
	 */
	deleteVersion(storeId: string, version: string): Promise<void>;

	// ── 升级检查 ──────────────────────────────────────────
	/** 批量检查已安装资源是否有更新 */
	checkUpgrades(items: readonly IUpgradeCheckItem[]): Promise<readonly IUpgradeInfo[]>;
}

/** 商城配置键 */
export const MARKETPLACE_URL_SETTING = 'saros.marketplace.url';
/**
 * 商城服务端默认地址 —— IDE 侧唯一真源（service 与配置缺省值共用）。
 * 域名不带端口：智能网关回源到商城主机 80；换地址请用 `saros.marketplace.url` 覆盖。
 * 与 dsh 侧 `vssaros-marketplace/lib/marketClient.js` 的 `DEFAULT_MARKET_ENDPOINT` 同值。
 */
export const DEFAULT_MARKET_ENDPOINT = 'https://vssaros-shop.devcloud.woa.com';
export const MARKETPLACE_AUTO_CHECK_SETTING = 'saros.marketplace.autoCheckUpdates';
export const MARKETPLACE_UPDATE_INTERVAL_SETTING = 'saros.marketplace.updateInterval';
