/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { app, BrowserWindow } from 'electron';
import { existsSync, unlinkSync, writeFileSync } from 'fs';
import { mkdir, open, readFile, stat, unlink } from 'fs/promises';
import { release, tmpdir } from 'os';
import { promisify } from 'util';
import { localize } from '../../../nls.js';
import { Delayer, ProcessTimeRunOnceScheduler, timeout } from '../../../base/common/async.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { memoize } from '../../../base/common/decorators.js';
import { hash } from '../../../base/common/hash.js';
import * as path from '../../../base/common/path.js';
import { basename } from '../../../base/common/path.js';
import { INodeProcess } from '../../../base/common/platform.js';
import { transform } from '../../../base/common/stream.js';
import { URI } from '../../../base/common/uri.js';
import { checksum } from '../../../base/node/crypto.js';
import * as pfs from '../../../base/node/pfs.js';
import { killTree } from '../../../base/node/processes.js';
import { getWindowsRelease } from '../../../base/node/windowsVersion.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { IFileService } from '../../files/common/files.js';
import { ILifecycleMainService, IRelaunchHandler, IRelaunchOptions } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IMeteredConnectionService } from '../../meteredConnection/common/meteredConnection.js';
import { INativeHostMainService } from '../../native/electron-main/nativeHostMainService.js';
import { IProductService } from '../../product/common/productService.js';
import { asJson, IRequestService } from '../../request/common/request.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AvailableForDownload, DisablementReason, IUpdate, isNewerProductVersion, Ready, State, StateType, UpdateType } from '../common/update.js';
// ★ 2026-11-23：Setup 包断点续传（判据在 common，任何不确定都回退全量下载）
import { acceptResumeResponse, decideResume, shouldKeepPartialFile, validateResumeMeta } from '../common/updateResume.js';
import { AbstractUpdateService, createUpdateURL, getUpdateRequestHeaders, IUpdateURLOptions, UpdateErrorClassification } from './abstractUpdateService.js';
import { runAfterUpdateInstallAbortHooks, runBeforeUpdateInstallHooks } from './updateInstallHooks.js';

const execFileAsync = promisify(execFile);
const STAGED_SETUP_CAPABILITY = 'VsSaros-Staged-Update-v1';

interface IStagedUpdate {
	readonly basePath: string;
	readonly readyPath: string;
	readonly commitPath: string;
	installerExited: boolean;
}

function isPackageCacheFile(name: string): boolean {
	// A sibling installer may still own an independent stage transaction in this cache.
	return /^CodeSetup-.+\.exe(?:\.tmp(?:\.meta)?)?$/i.test(name);
}

/** Read the executable metadata without running the downloaded installer. */
async function supportsStagedSetup(packagePath: string): Promise<boolean> {
	const systemRoot = process.env.SystemRoot;
	if (!systemRoot || !path.win32.isAbsolute(systemRoot)) {
		return false;
	}
	const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
	const { stdout } = await execFileAsync(powershell, [
		'-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
		'[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:VSSAROS_SETUP_PROBE).FileDescription'
	], {
		env: { ...process.env, VSSAROS_SETUP_PROBE: packagePath }, windowsHide: true, timeout: 10_000, maxBuffer: 16_384
	});
	return stdout.trim().endsWith(' (' + STAGED_SETUP_CAPABILITY + ')');
}

interface IAvailableUpdate {
	packagePath: string;
	stage?: IStagedUpdate;
	updateFilePath?: string;
	/** File path used to signal the Inno Setup installer to cancel */
	cancelFilePath?: string;
	/** The Inno Setup process that is applying the update in the background */
	updateProcess?: ChildProcess;
}

let _updateType: UpdateType | undefined = undefined;
function getUpdateType(): UpdateType {
	if (typeof _updateType === 'undefined') {
		_updateType = existsSync(path.join(path.dirname(process.execPath), 'unins000.exe'))
			? UpdateType.Setup
			: UpdateType.Archive;
	}

	return _updateType;
}

export class Win32UpdateService extends AbstractUpdateService implements IRelaunchHandler {

	private availableUpdate: IAvailableUpdate | undefined;
	private updateCancellationTokenSource: CancellationTokenSource | undefined;
	private preparingInstall = false;
	private preparedRawUpdate: IAvailableUpdate | undefined;

	private get usesStagedSetup(): boolean {
		return this.productService.quality === 'saros' && this.productService.target === 'user' && !this.productService.win32VersionedUpdate;
	}

	@memoize
	get cachePath(): Promise<string> {
		const result = path.join(tmpdir(), `vscode-${this.productService.quality}-${this.productService.target}-${process.arch}`);
		return mkdir(result, { recursive: true }).then(() => result);
	}

	constructor(
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@IConfigurationService configurationService: IConfigurationService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IRequestService requestService: IRequestService,
		@ILogService logService: ILogService,
		@IFileService private readonly fileService: IFileService,
		@INativeHostMainService private readonly nativeHostMainService: INativeHostMainService,
		@IProductService productService: IProductService,
		@IApplicationStorageMainService applicationStorageMainService: IApplicationStorageMainService,
		@IMeteredConnectionService meteredConnectionService: IMeteredConnectionService,
	) {
		super(lifecycleMainService, configurationService, environmentMainService, requestService, logService, productService, telemetryService, applicationStorageMainService, meteredConnectionService, !(!productService.win32VersionedUpdate && productService.quality === 'saros' && productService.target === 'user'));

		lifecycleMainService.setRelaunchHandler(this);
	}

	handleRelaunch(options?: IRelaunchOptions): boolean {
		if (options?.addArgs || options?.removeArgs) {
			return false; // we cannot apply an update and restart with different args
		}

		if (this.state.type !== StateType.Ready || !this.availableUpdate || this.availableUpdate.stage
			|| !this.availableUpdate.updateFilePath && this.preparedRawUpdate !== this.availableUpdate) {
			return false;
		}

		this.logService.trace('update#handleRelaunch(): running raw#quitAndInstall()');
		this.doQuitAndInstall();

		return true;
	}

	protected override async initialize(): Promise<void> {
		if (this.productService.win32VersionedUpdate || this.usesStagedSetup) {
			const cachePath = await this.cachePath;
			await this.configureSessionEndSignal(cachePath);
		}

		// Send telemetry
		type WindowsUpdateInitEvent = {
			osRelease: string;
			osNodeRelease: string;
		};
		type WindowsUpdateInitClassification = {
			osRelease: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Windows OS release version from registry.' };
			osNodeRelease: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The Windows OS release version from os.release().' };
			owner: 'dmitriv';
			comment: 'Tracks Windows OS release information during update initialization.';
		};
		const osRelease = await getWindowsRelease();
		const osNodeRelease = release();
		this.telemetryService.publicLog2<WindowsUpdateInitEvent, WindowsUpdateInitClassification>('windowsUpdateInit', { osRelease, osNodeRelease });

		if (this.productService.target === 'user' && await this.nativeHostMainService.isAdmin(undefined)) {
			this.setState(State.Disabled(DisablementReason.RunningAsAdmin));
			this.logService.info('update#ctor - updates are disabled due to running as Admin in user setup');
			return;
		}

		await super.initialize();
	}

	private async configureSessionEndSignal(cachePath: string): Promise<void> {
		const marker = path.join(cachePath, 'session-ending.flag');
		await this.unlink(marker);
		try {
			app.setPath('appUpdate', cachePath);
		} catch (error) {
			// Some Electron builds do not expose the native appUpdate path. Use the
			// confirmed Windows session-end event, not a normal app quit or a query
			// which Windows may ultimately cancel.
			this.logService.trace('update#initialize: using the window session-end signal', error);
			const signalSessionEnd = () => {
				try {
					writeFileSync(marker, 'session-ending');
				} catch (error) {
					this.logService.warn('update#initialize: could not write session-end signal', error);
				}
			};
			const watch = (window: BrowserWindow) => { window.once('session-end', signalSessionEnd); };
			for (const window of BrowserWindow.getAllWindows()) {
				watch(window);
			}
			app.on('browser-window-created', (_event, window) => watch(window));
		}
	}

	protected override async postInitialize(): Promise<void> {
		if (!this.productService.win32VersionedUpdate) {
			return;
		}
		// Check for pending update from previous session
		// This can happen if the app is quit right after the update has been
		// downloaded and before the update has been applied.
		const exePath = app.getPath('exe');
		const exeDir = path.dirname(exePath);
		const updatingVersionPath = path.join(exeDir, 'updating_version');
		if (await pfs.Promises.exists(updatingVersionPath)) {
			try {
				const updatingVersion = (await readFile(updatingVersionPath, 'utf8')).trim();
				this.logService.info(`update#doCheckForUpdates - application was updating to version ${updatingVersion}`);
				const updatePackagePath = await this.getUpdatePackagePath(updatingVersion);
				if (await pfs.Promises.exists(updatePackagePath)) {
					await this._applySpecificUpdate(updatePackagePath, updatingVersion);
					this.logService.info(`update#doCheckForUpdates - successfully applied update to version ${updatingVersion}`);
				}
			} catch (e) {
				this.logService.error(`update#doCheckForUpdates - could not read ${updatingVersionPath}`, e);
			} finally {
				// updatingVersionPath will be deleted by inno setup.
			}
		} else {
			const fastUpdatesEnabled = this.configurationService.getValue('update.enableWindowsBackgroundUpdates');
			// GC for background updates in system setup happens via inno_setup since it requires
			// elevated permissions.
			if (fastUpdatesEnabled && this.productService.target === 'user' && this.productService.commit) {
				const versionedResourcesFolder = this.productService.commit.substring(0, 10);
				const innoUpdater = path.join(exeDir, versionedResourcesFolder, 'tools', 'inno_updater.exe');
				const exeName = basename(exePath);
				const siblingExeName = this.productService.win32SiblingExeBasename ? `${this.productService.win32SiblingExeBasename}.exe` : '';
				// Unblock inno_updater --gc when our context-menu COM surrogate keeps a
				// handle on the orphan commit folder. See https://github.com/microsoft/vscode/issues/294546.
				await this.killContextMenuComSurrogate();
				await new Promise<void>(resolve => {
					const child = spawn(innoUpdater, ['--gc', exePath, versionedResourcesFolder, exeName, siblingExeName], {
						stdio: ['ignore', 'ignore', 'ignore'],
						windowsHide: true,
						timeout: 2 * 60 * 1000
					});
					child.once('exit', () => resolve());
				});
			}
		}
	}

	private async killContextMenuComSurrogate(): Promise<void> {
		const clsid = this.productService.win32ContextMenu?.[process.arch]?.clsid;
		if (!clsid) {
			return;
		}

		const command =
			`Get-CimInstance Win32_Process -Filter "Name = 'dllhost.exe'" | ` +
			`Where-Object { $_.CommandLine -like '*/Processid:${clsid}*' } | ` +
			`ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }`;

		await new Promise<void>(resolve => {
			try {
				spawn('powershell.exe', [
					'-NoLogo', '-NoProfile', '-NonInteractive',
					'-WindowStyle', 'Hidden',
					'-ExecutionPolicy', 'Bypass',
					'-Command', command
				], {
					stdio: ['ignore', 'ignore', 'ignore'],
					windowsHide: true,
					timeout: 5 * 1000
				}).once('exit', code => {
					this.logService.info(`update#killContextMenuComSurrogate: powershell exited with code ${code}`);
					resolve();
				}).once('error', err => {
					this.logService.warn(`update#killContextMenuComSurrogate: failed to spawn powershell: ${err}`);
					resolve();
				});
			} catch (err) {
				this.logService.warn(`update#killContextMenuComSurrogate: spawn threw: ${err}`);
				resolve();
			}
		});
	}

	protected buildUpdateFeedUrl(quality: string, commit: string, options?: IUpdateURLOptions): string | undefined {
		let platform = `win32-${process.arch}`;

		if (getUpdateType() === UpdateType.Archive) {
			platform += '-archive';
		} else if (this.productService.target === 'user') {
			platform += '-user';
		}

		return createUpdateURL(this.productService.updateUrl!, platform, quality, commit, options);
	}

	protected doCheckForUpdates(explicit: boolean, pendingCommit?: string): void {
		if (!this.quality) {
			return;
		}

		const internalOrg = this.getInternalOrg();
		const background = !explicit && !internalOrg;
		const url = this.buildUpdateFeedUrl(this.quality, pendingCommit ?? this.productService.commit!, { background, internalOrg });

		// Only set CheckingForUpdates if we're not already in Overwriting state
		if (this.state.type !== StateType.Overwriting) {
			this.setState(State.CheckingForUpdates(explicit));
		}

		const headers = getUpdateRequestHeaders(this.productService.version);
		this.requestService.request({ url, headers, callSite: 'updateService.win32.checkForUpdates' }, CancellationToken.None)
			.then<IUpdate | null>(asJson)
			.then(update => {
				const updateType = getUpdateType();

				if (!update || !update.url || !update.version || !isNewerProductVersion(this.productService.version, update.productVersion)) {
					// If we were checking for an overwrite update and found nothing newer,
					// restore the Ready state with the pending update
					if (this.state.type === StateType.Overwriting) {
						this._overwrite = false;
						this.setState(State.Ready(this.state.update, this.state.explicit, false));
					} else {
						this.setState(State.Idle(updateType, undefined, explicit || undefined));
					}
					return Promise.resolve(null);
				}

				if (updateType === UpdateType.Archive) {
					this.setState(State.AvailableForDownload(update));
					return Promise.resolve(null);
				}

				// When connection is metered and this is not an explicit check,
				// show update is available but don't start downloading
				if (!explicit && this.meteredConnectionService.isConnectionMetered) {
					this.logService.info('update#doCheckForUpdates - update available but skipping download because connection is metered');
					this.setState(State.AvailableForDownload(update));
					return Promise.resolve(null);
				}

				// vssaros: 检测到 Setup 更新后不自动下载，进入 AvailableForDownload 状态，
			// 由前端 UpdateContribution 弹窗提示用户选择"更新/暂不"，用户确认后再下载。
			this.setState(State.AvailableForDownload(update));
			return Promise.resolve(null);
			})
			.then(undefined, err => {
				this.telemetryService.publicLog2<{ messageHash: string }, UpdateErrorClassification>('update:error', { messageHash: String(hash(String(err))) });
				this.logService.error(err);

				// only show message when explicitly checking for updates
				const message: string | undefined = explicit ? (err.message || err) : undefined;

				// If we were checking for an overwrite update and it failed,
				// restore the Ready state with the pending update
				if (this.state.type === StateType.Overwriting) {
					this._overwrite = false;
					this.setState(State.Ready(this.state.update, this.state.explicit, false));
				} else {
					this.setState(State.Idle(getUpdateType(), message));
				}
			});
	}

	protected override async doDownloadUpdate(state: AvailableForDownload): Promise<void> {
		const updateType = getUpdateType();
		if (updateType === UpdateType.Archive) {
			// Archive 类型：打开浏览器下载（保留原行为）
			if (state.update.url) {
				this.nativeHostMainService.openExternal(undefined, state.update.url);
			}
			this.setState(State.Idle(updateType));
			return;
		}

		// Setup 类型：后台下载并应用（用户在前端确认"更新"后触发）
		await this.startBackgroundDownload(state.update, true);
	}

	/**
	 * vssaros: 后台下载并应用 Setup 更新（从 doCheckForUpdates 抽出，供 doDownloadUpdate 调用）。
	 * 原本在检测到更新后立即执行，现改为用户确认后才执行。
	 */
	private async startBackgroundDownload(update: IUpdate, explicit: boolean): Promise<void> {
		const startTime = Date.now();
		this.setState(State.Downloading(update, explicit, this._overwrite, 0, undefined, startTime));

		try {
			// IUpdate.url 是可选字段：缺失时不能把空 URL 交给 requestService，统一走下方 catch 回到 Idle。
			const url = update.url;
			if (!url) {
				throw new Error('update#download: update manifest 未提供下载直链');
			}
			await this.cleanup(update.version);
			const updatePackagePath = await this.getUpdatePackagePath(update.version);

			if (!(await pfs.Promises.exists(updatePackagePath))) {
				const downloadPath = `${updatePackagePath}.tmp`;
				const metaPath = `${downloadPath}.meta`;
				// ★ 2026-11-23：断点续传。没有可信半成品时，下面的请求/写入路径与改造前完全一致。
				let resume = decideResume({ partialSize: 0 }, update);
				try {
					const meta = validateResumeMeta(JSON.parse(await readFile(metaPath, 'utf8')));
					resume = decideResume({ partialSize: (await stat(downloadPath)).size, meta }, update);
				} catch { /* 没有半成品 / 边车损坏 ⇒ 全量下载 */ }

				const requestOptions: { url: string; callSite: string; headers?: Record<string, string> } = {
					url, callSite: 'updateService.win32.downloadUpdate',
				};
				if (resume.mode === 'resume' && resume.rangeHeader) {
					requestOptions.headers = { Range: resume.rangeHeader };
					this.logService.trace(`update#download: resume from ${resume.size} bytes (${resume.reason})`);
				}
				const context = await this.requestService.request(requestOptions, CancellationToken.None);

				// 只有 206 + Content-Range 起点对齐才允许追加；服务端不支持 Range / 起点漂移 ⇒ 删掉半成品走全量。
				const contentRangeHeader = context.res.headers['content-range'];
				const contentRange = typeof contentRangeHeader === 'string' ? contentRangeHeader : undefined;
				const append = resume.mode === 'resume'
					&& acceptResumeResponse(context.res.statusCode ?? 0, contentRange, resume.size);
				if (!append && await pfs.Promises.exists(downloadPath)) {
					await this.unlink(downloadPath);
				}
				// 边车记录「这份半成品属于哪个包」：换版本 / 换地址 / 换哈希时 decideResume 会拒绝续传。
				await this.fileService.writeFile(URI.file(metaPath), VSBuffer.fromString(JSON.stringify({
					url, version: update.version,
					...(update.sha256hash ? { sha256hash: update.sha256hash } : {}),
				})));

				const contentLengthHeader = context.res.headers['content-length'];
				const contentLength = typeof contentLengthHeader === 'string' ? contentLengthHeader : undefined;
				const remaining = contentLength ? parseInt(contentLength, 10) : undefined;
				const totalBytes = remaining !== undefined && Number.isFinite(remaining)
					? remaining + (append ? resume.size : 0) : undefined;

				let downloadedBytes = append ? resume.size : 0;
				const progressDelayer = new Delayer<void>(500);
				try {
					const onChunk = (data: VSBuffer): VSBuffer => {
						downloadedBytes += data.byteLength;
						progressDelayer.trigger(() => {
							this.setState(State.Downloading(update, explicit, this._overwrite, downloadedBytes, totalBytes, startTime));
						});
						return data;
					};
					if (append) {
						// 追加写；sha256 会在下面兜底，拼接错位一定装不进去。
						const handle = await open(downloadPath, 'a');
						try {
							await new Promise<void>((resolve, reject) => {
								let chain: Promise<unknown> = Promise.resolve();
								context.stream.on('data', data => {
									onChunk(data);
									chain = chain.then(() => handle.write(data.buffer)).catch(reject);
								});
								context.stream.on('end', () => { void chain.then(() => resolve(), reject); });
								context.stream.on('error', reject);
							});
						} finally {
							await handle.close();
						}
					} else {
						const progressStream = transform<VSBuffer, VSBuffer>(
							context.stream,
							{ data: onChunk },
							chunks => VSBuffer.concat(chunks)
						);
						await this.fileService.writeFile(URI.file(downloadPath), progressStream);
					}
				} finally {
					progressDelayer.dispose();
				}

				if (update.sha256hash && !this.usesStagedSetup) {
					this.setState({ ...State.Downloading(update, explicit, this._overwrite), verifying: true });
					try {
						await checksum(downloadPath, update.sha256hash);
					} catch (e) {
						// 拼接错位 / 包被换过 ⇒ 必须删掉坏前缀，否则下次会反复从坏数据续传 ✗
						await this.unlink(downloadPath);
						await unlink(metaPath).catch(() => undefined);
						throw e;
					}
				}
				await pfs.Promises.rename(downloadPath, updatePackagePath, false /* no retry */);
				await unlink(metaPath).catch(() => undefined);
			}

			this.availableUpdate = { packagePath: updatePackagePath };
			this.saveUpdateMetadata(update);
			this.setState(State.Downloaded(update, explicit, this._overwrite));

			// 用户点击「更新」后必须进入后台静默安装；不再让 enableWindowsBackgroundUpdates
			// 这个开关把已确认的安装退回成「重启时才运行可见安装器」。
			// 该设置仍用于其它后台更新维护逻辑，但不参与用户已确认的安装路径。
			if (this.productService.target === 'user') {
				await this.doApplyUpdate();
			} else {
				this.setState(State.Ready(update, explicit, this._overwrite));
			}
		} catch (err) {
			this.telemetryService.publicLog2<{ messageHash: string }, UpdateErrorClassification>('update:error', { messageHash: String(hash(String(err))) });
			this.logService.error(err);
			if (this.state.type === StateType.Downloaded && this.availableUpdate) {
				throw err;
			}
			this.setState(State.Idle(getUpdateType(), explicit ? ((err as Error).message || String(err)) : undefined));
		}
	}

	private async getUpdatePackagePath(version: string): Promise<string> {
		const cachePath = await this.cachePath;
		return path.join(cachePath, `CodeSetup-${this.productService.quality}-${version}.exe`);
	}

	private async cleanup(exceptVersion: string | null = null): Promise<void> {
		// ★ 2026-11-23：当前版本的 .exe.tmp / .tmp.meta 必须留下，否则断点续传永远拿不到半成品。
		//   其它版本的残留照旧清理 ⇒ 缓存不会无限增长。
		const filter = exceptVersion
			? (one: string) => isPackageCacheFile(one) && !shouldKeepPartialFile(one, this.productService.quality ?? '', exceptVersion)
			: isPackageCacheFile;

		const cachePath = await this.cachePath;
		const versions = await pfs.Promises.readdir(cachePath);

		const promises = versions.filter(filter).map(one => this.unlink(path.join(cachePath, one)));
		await Promise.all(promises);
	}

	protected override async doApplyUpdate(): Promise<void> {
		if (this.state.type !== StateType.Downloaded) {
			return Promise.resolve(undefined);
		}

		if (!this.availableUpdate) {
			return Promise.resolve(undefined);
		}

		if (this.preparingInstall) { return; }
		this.preparingInstall = true;
		const staged = this.usesStagedSetup;
		const availableUpdate = this.availableUpdate;
		const update = this.state.update;
		const explicit = this.state.explicit;
		this.setState(staged ? { ...State.Downloading(update, explicit, this._overwrite), verifying: true } : State.Updating(update, explicit));
		try {
			if (!staged) {
				await runBeforeUpdateInstallHooks(this.logService);
			} else {
				const expectedHash = update.sha256hash?.toLowerCase();
				if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) {
					throw new Error(localize('stagedUpdateMissingChecksum', "缺少安装包校验信息，请手动下载安装包。"));
				}
				try {
					await checksum(availableUpdate.packagePath, expectedHash);
				} catch (error) {
					await this.unlink(availableUpdate.packagePath);
					throw error;
				}
				if (!await supportsStagedSetup(availableUpdate.packagePath)) {
					throw new Error(localize('stagedUpdateUnsupportedInstaller', "该安装包不支持后台安装，请手动下载安装包。"));
				}
				const basePath = path.join(await this.cachePath, 'stage-' + randomUUID());
				availableUpdate.stage = { basePath, readyPath: basePath + '.ready', commitPath: basePath + '.commit', installerExited: false };
				this.setState(State.Updating(update, explicit));
			}
		} catch (error) {
			if (staged) {
				this.availableUpdate = undefined;
				this.setState(State.Idle(getUpdateType(), error instanceof Error ? error.message : String(error)));
				return;
			}
			await runAfterUpdateInstallAbortHooks(this.logService);
			if (this.availableUpdate === availableUpdate && (this.state as State).type === StateType.Updating) {
				this.setState(State.Downloaded(update, explicit, this._overwrite));
			}
			throw error;
		} finally {
			this.preparingInstall = false;
		}
		if (this.availableUpdate !== availableUpdate || (this.state as State).type !== StateType.Updating) { return; }

		const stage = availableUpdate.stage;
		let child: ChildProcess;
		let progressFilePath: string;
		try {
			const cachePath = await this.cachePath;
			const sessionEndFlagPath = path.join(cachePath, 'session-ending.flag');
			const cancelFilePath = stage ? stage.basePath + '.cancel' : path.join(cachePath, 'cancel.flag');
			await this.unlink(cancelFilePath);

			progressFilePath = stage ? stage.basePath + '.progress' : path.join(cachePath, 'update-progress');
			await this.unlink(progressFilePath);

			this.availableUpdate.updateFilePath = stage ? stage.basePath + '.update' : path.join(cachePath, `CodeSetup-${this.productService.quality}-${update.version}.flag`);
			this.availableUpdate.cancelFilePath = cancelFilePath;

			await pfs.Promises.writeFile(this.availableUpdate.updateFilePath, 'flag');

			child = spawn(this.availableUpdate.packagePath,
				[
					'/verysilent',
					...(stage ? ['/suppressmsgboxes', '/norestart', `/stageupdate="${stage.basePath}"`] : []),
					'/log',
					`/update="${this.availableUpdate.updateFilePath}"`,
					`/updatepid=${process.pid}`,
					`/progress="${progressFilePath}"`,
					`/sessionend="${sessionEndFlagPath}"`,
					`/cancel="${cancelFilePath}"`,
					'/nocloseapplications',
					'/mergetasks=runcode,!desktopicon,!quicklaunchicon'
				],
				{
					detached: true,
					stdio: ['ignore', 'ignore', 'ignore'],
					windowsVerbatimArguments: true,
					env: { ...process.env, __COMPAT_LAYER: 'RunAsInvoker' }
				}
			);
		} catch (error) {
			await this.failInstall(availableUpdate, error instanceof Error ? error.message : String(error));
			return;
		}
		// Track the process so we can cancel it if needed
		this.availableUpdate.updateProcess = child;

		child.once('error', error => {
			if (this.availableUpdate !== availableUpdate) { return; }
			this.logService.error('update#installer failed to start', error);
			void this.failInstall(availableUpdate, error.message);
		});
		child.once('exit', (code, signal) => {
			if (stage) {
				stage.installerExited = true;
			}
			if (this.availableUpdate !== availableUpdate || this.state.type === StateType.Restarting) { return; }
			const failed = !!stage || code !== 0 || signal !== null || (this.state as State).type === StateType.Updating;
			void this.failInstall(availableUpdate, failed ? `installer exited before completion (code ${code}, signal ${signal ?? 'none'})` : undefined);
		});

		// The InnoSetup installer creates the -ready mutex using the host app's
		// mutex name ({#AppMutex}). When running as the embedded app, use
		// win32SetupMutexName (the host's mutex) to find the correct signal.
		// ⚠ vssaros: `main.ts` 无条件把 `isEmbeddedApp` 设为 true，但 product.json **没有**
		//   `win32SetupMutexName`（它只在 embedded overlay 的 product.sub.json 里生成）。
		//   不回退 ⇒ readyMutexName = "undefined-ready" ⇒ 安装器写完 100% 后永远等不到信号，
		//   UI 卡在「安装进度 100%」直到 1 小时超时（真机 2026-11-28）。
		const setupMutexName = (process as INodeProcess).isEmbeddedApp
			? this.productService.win32SetupMutexName ?? this.productService.win32MutexName
			: this.productService.win32MutexName;
		const readyMutexName = `${setupMutexName}-ready`;
		const mutex = stage ? undefined : await import('@vscode/windows-mutex');

		this.updateCancellationTokenSource?.dispose(true);
		const cts = this.updateCancellationTokenSource = new CancellationTokenSource();
		const token = cts.token;

		let sawProgress = false;
		const poll = async () => {
			while (this.state.type === StateType.Updating && !token.isCancellationRequested) {
				const ready = stage ? await readFile(stage.readyPath, 'utf8').catch(() => '') === 'ready' : mutex?.isActive(readyMutexName);
				if (ready && !token.isCancellationRequested && this.availableUpdate === availableUpdate && !stage?.installerExited && this.state.type === StateType.Updating) {
					this.setState(State.Ready(update, explicit, this._overwrite, !!stage));
					return;
				}

				try {
					const progressContent = await readFile(progressFilePath, 'utf8');
					if (!token.isCancellationRequested && this.availableUpdate === availableUpdate) {
						const [currentStr, maxStr] = progressContent.split(',');
						const currentProgress = parseInt(currentStr, 10);
						const maxProgress = parseInt(maxStr, 10);
						if (!isNaN(currentProgress) && !isNaN(maxProgress) && this.state.type === StateType.Updating) {
							sawProgress = true;
							if (this.state.currentProgress !== currentProgress || this.state.maxProgress !== maxProgress) {
								this.setState(State.Updating(update, explicit, currentProgress, maxProgress));
							}
						}
					}
				} catch (error) {
					// Inno 在 ssPostInstall 创建 -ready mutex 后立刻删掉进度文件：
					// 万一 mutex 名字再次漂移，这个「进度文件消失」是不依赖名字的第二信号，
					// 避免安装器写完 100% 后 UI 一直卡到一小时超时。
					if (!stage && sawProgress && (error as NodeJS.ErrnoException).code === 'ENOENT' && this.state.type === StateType.Updating) {
						this.logService.warn('update#doApplyUpdate: progress file removed before -ready mutex was observed; treating installer as ready');
						this.setState(State.Ready(update, explicit, this._overwrite));
						return;
					}
					// Progress file may not exist yet or be locked, ignore
				}

				await timeout(500);
			}
		};

		const cancelTimeout = new ProcessTimeRunOnceScheduler(() => {
			this.logService.warn('update#doApplyUpdate: polling timed out waiting for update to be ready');
			void this.failInstall(availableUpdate, localize('stagedUpdateTimeout', "安装未能在预期时间内完成，请重试。"), true);
		}, 60 * 60 * 1000);

		// Poll for progress and ready mutex for 1 hour.
		cancelTimeout.schedule();
		void poll().catch(error => this.failInstall(availableUpdate, String(error), true)).finally(() => {
			cancelTimeout.dispose();
			if (this.updateCancellationTokenSource === cts) {
				this.updateCancellationTokenSource = undefined;
			}
			cts.dispose();
		});
	}

	private async failInstall(attempt: IAvailableUpdate, message: string | undefined, cancel = false): Promise<void> {
		if (this.availableUpdate !== attempt) {
			return;
		}
		if (cancel) {
			await this.cancelPendingUpdate();
		} else {
			this.availableUpdate = undefined;
			if (!attempt.stage) {
				await runAfterUpdateInstallAbortHooks(this.logService);
			}
		}
		this.setState(State.Idle(getUpdateType(), message ? `install: ${message}` : undefined));
	}

	protected override async cancelPendingUpdate(): Promise<void> {
		if (!this.availableUpdate) {
			return;
		}

		// Cancel the polling loop
		this.updateCancellationTokenSource?.dispose(true);
		this.updateCancellationTokenSource = undefined;

		this.logService.trace('update#cancelPendingUpdate: cancelling pending update');
		const { updateProcess, updateFilePath, cancelFilePath, stage } = this.availableUpdate;

		if (updateProcess && updateProcess.exitCode === null) {
			// Remove all listeners to prevent the exit handler from changing state
			updateProcess.removeAllListeners();
			const exitPromise = new Promise<boolean>(resolve => updateProcess.once('exit', () => resolve(true)));

			// Write the cancel file to signal Inno Setup to exit gracefully
			if (cancelFilePath) {
				try {
					await pfs.Promises.writeFile(cancelFilePath, 'cancel');
				} catch (err) {
					this.logService.warn('update#cancelPendingUpdate: failed to write cancel file', err);
				}
			}

			// Wait for the process to exit gracefully, then force-kill if needed
			const pid = updateProcess.pid;
			const exited = await Promise.race([exitPromise, timeout(30 * 1000).then(() => false)]);
			if (pid && !exited) {
				this.logService.trace('update#cancelPendingUpdate: process did not exit gracefully, killing process tree');
				await killTree(pid, true);
			}
		}

		// Clean up the flag file
		await this.unlink(updateFilePath);

		// Clean up the cancel file
		await this.unlink(cancelFilePath);

		if (stage) {
			await this.unlink(stage.readyPath);
		} else {
			await runAfterUpdateInstallAbortHooks(this.logService);
		}
		this.availableUpdate = undefined;
	}

	override async quitAndInstall(): Promise<void> {
		if (this.preparingInstall) { return; }
		this.preparingInstall = true;
		try {
			if (this.state.type === StateType.Ready && this.availableUpdate?.stage) {
				await this.restartStagedUpdate(this.state, this.availableUpdate.stage);
				return;
			}
			if (this.state.type === StateType.Ready && this.availableUpdate && !this.availableUpdate.updateFilePath) {
				const update = this.availableUpdate;
				await runBeforeUpdateInstallHooks(this.logService);
				if (this.availableUpdate !== update || this.state.type !== StateType.Ready) { return; }
				this.preparedRawUpdate = update;
			}
			await super.quitAndInstall();
		} finally { this.preparingInstall = false; }
	}

	private async armStagedUpdate(stage: IStagedUpdate): Promise<void> {
		// Don't reuse the previous acknowledgement after a window veto. The installer
		// removes it only once it has released the launch barrier.
		const oldAckDeadline = Date.now() + 5_000;
		while (!stage.installerExited && await pfs.Promises.exists(stage.basePath + '.armed')) {
			if (Date.now() >= oldAckDeadline) {
				throw new Error(localize('stagedUpdateRestartStillArmed', "上一次重启准备尚未清理，请稍后重试。"));
			}
			await timeout(100);
		}
		if (stage.installerExited || this.lifecycleMainService.quitRequested) {
			throw new Error(localize('stagedUpdateRestartUnavailable', "无法准备更新重启，请重试。"));
		}
		await pfs.Promises.writeFile(stage.basePath + '.restart', 'restart');
		const deadline = Date.now() + 5_000;
		while (!stage.installerExited && !this.lifecycleMainService.quitRequested && Date.now() < deadline) {
			if (await readFile(stage.basePath + '.armed', 'utf8').catch(() => '') === 'armed') {
				return;
			}
			await timeout(100);
		}
		throw new Error(localize('stagedUpdateRestartNotArmed', "安装器未能准备重启，请重试。"));
	}

	private async restartStagedUpdate(ready: Ready, stage: IStagedUpdate): Promise<void> {
		if (this.lifecycleMainService.quitRequested) {
			return;
		}
		let exiting = false;
		try {
			await runBeforeUpdateInstallHooks(this.logService);
			if (this.state !== ready || this.availableUpdate?.stage !== stage || this.lifecycleMainService.quitRequested) {
				return;
			}
			await this.armStagedUpdate(stage);
			if (this.state !== ready || this.availableUpdate?.stage !== stage || this.lifecycleMainService.quitRequested) {
				return;
			}
			this.setState(State.Restarting(ready.update));
			if (await this.lifecycleMainService.quit(true)) {
				if (stage.installerExited && this.availableUpdate) {
					await this.failInstall(this.availableUpdate, localize('stagedInstallerExited', "安装器已退出，请重新准备更新。"));
				} else {
					this.setState(ready);
				}
				return;
			}
			exiting = true;
			try {
				if (stage.installerExited || this.availableUpdate?.stage !== stage) {
					throw new Error('Staged installer exited before restart could be committed');
				}
				writeFileSync(stage.commitPath, 'commit', { flag: 'wx' });
			} catch (error) {
				this.logService.error('update#restartStagedUpdate: failed to authorize replacement', error);
				app.relaunch({ args: [...process.argv.slice(1), '--update-relaunch'] });
			}
		} finally {
			if (!exiting) {
				await this.unlink(stage.basePath + '.restart');
				if (this.state.type === StateType.Restarting) {
					this.setState(ready);
				}
				await runAfterUpdateInstallAbortHooks(this.logService);
			}
		}
	}

	protected override doQuitAndInstall(): void {
		if ((this.state.type !== StateType.Ready && this.state.type !== StateType.Restarting) || !this.availableUpdate) {
			return;
		}

		this.logService.trace('update#quitAndInstall(): running raw#quitAndInstall()');

		if (this.availableUpdate.updateFilePath) {
			try {
				unlinkSync(this.availableUpdate.updateFilePath);
			} catch {
				// ignore
			}
		} else {
			if (this.preparedRawUpdate !== this.availableUpdate) {
				this.logService.warn('update#quitAndInstall: installation was not prepared, refusing to spawn');
				return;
			}
			this.preparedRawUpdate = undefined;
			spawn(this.availableUpdate.packagePath, [
				'/verysilent',
				'/suppressmsgboxes',
				'/norestart',
				'/sp-',
				'/log',
				'/mergetasks=runcode,!desktopicon,!quicklaunchicon'
			], {
				detached: true,
				stdio: ['ignore', 'ignore', 'ignore'],
				env: { ...process.env, __COMPAT_LAYER: 'RunAsInvoker' }
			});
		}
	}

	private async saveUpdateMetadata(update: IUpdate): Promise<void> {
		try {
			const cachePath = await this.cachePath;
			const metadataPath = path.join(cachePath, 'update-metadata.json');
			await pfs.Promises.writeFile(metadataPath, JSON.stringify(update));
		} catch (e) {
			this.logService.error('update#saveUpdateMetadata: failed to save', e);
		}
	}

	private async loadUpdateMetadata(): Promise<IUpdate | undefined> {
		try {
			const cachePath = await this.cachePath;
			const metadataPath = path.join(cachePath, 'update-metadata.json');
			if (await pfs.Promises.exists(metadataPath)) {
				const content = await readFile(metadataPath, 'utf8');
				return JSON.parse(content);
			}
		} catch (e) {
			this.logService.error('update#loadUpdateMetadata: failed to load', e);
		}
		return undefined;
	}

	protected override getUpdateType(): UpdateType {
		return getUpdateType();
	}

	override async _applySpecificUpdate(packagePath: string, commit?: string): Promise<void> {
		if (this.state.type !== StateType.Idle) {
			return;
		}

		const update: IUpdate = await this.loadUpdateMetadata() ?? { version: commit ?? 'unknown', productVersion: 'unknown' };

		this.setState(State.Downloading(update, true, false));
		this.availableUpdate = { packagePath };
		this.setState(State.Downloaded(update, true, false));

		// 与 startBackgroundDownload 一致：已拿到具体更新包就静默安装，完成后由客户端提示重启。
		if (this.productService.target === 'user') {
			await this.doApplyUpdate();
		} else {
			this.setState(State.Ready(update, true, false));
		}
	}

	private async unlink(path: string | undefined): Promise<void> {
		if (path) {
			try {
				await unlink(path);
			} catch (err) {
				const error = err as NodeJS.ErrnoException;
				if (error && error.code === 'ENOENT') {
					return;
				} else {
					this.logService.warn(`update#unlink: failed to unlink ${basename(path)}`, err);
				}
			}
		}
	}
}
