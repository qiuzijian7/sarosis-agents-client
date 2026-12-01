/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Input accepted by the page bridge when creating a multi-root project. */
export interface ICreateProjectWorkspaceInput {
	readonly name: string;
	readonly folders: readonly string[];
}

/** A validated, de-duplicated project payload ready for the host-side file writer. */
export interface IValidatedCreateProjectWorkspace extends ICreateProjectWorkspaceInput {
	readonly folders: readonly string[];
}

const MAX_PROJECT_NAME = 120;
const MAX_PROJECT_FOLDERS = 32;
const MAX_PROJECT_PATH = 4096;

function isAbsolutePath(value: string): boolean {
	return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
}

function normalizePathForCompare(value: string): string {
	return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Sanitize a project name into a safe, non-empty file stem. */
export function projectFileNameOf(name: string): string {
	const stem = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().replace(/^\.+/, '') || 'project';
	return `${stem.slice(0, MAX_PROJECT_NAME)}.code-workspace`;
}

/** Keep unique absolute folder paths in selection order. */
export function uniqueProjectFolders(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const folders: string[] = [];
	for (const value of values) {
		const path = value.replace(/\/+$/, '').replace(/\\+$/, '');
		const key = normalizePathForCompare(path);
		if (!key || seen.has(key)) {
			continue;
		}
		seen.add(key);
		folders.push(path);
	}
	return folders;
}

/** Serialize a standard, shareable `.code-workspace` file with forward-slash absolute paths. */
export function createProjectWorkspaceJson(folders: readonly string[]): string {
	return `${JSON.stringify({
		folders: uniqueProjectFolders(folders).map(path => ({ path: path.replace(/\\/g, '/') })),
		settings: {},
	}, null, '\t')}\n`;
}

/** Validate the untrusted page-bridge payload before any filesystem access. */
export function validateCreateProjectWorkspaceInput(name: unknown, folders: unknown): IValidatedCreateProjectWorkspace | undefined {
	if (typeof name !== 'string') {
		return undefined;
	}
	const trimmedName = name.trim();
	if (!trimmedName || trimmedName.length > MAX_PROJECT_NAME || /[\u0000-\u001f]/.test(trimmedName)) {
		return undefined;
	}
	if (!Array.isArray(folders) || folders.length === 0 || folders.length > MAX_PROJECT_FOLDERS) {
		return undefined;
	}
	const clean: string[] = [];
	for (const folder of folders) {
		if (typeof folder !== 'string' || folder.length > MAX_PROJECT_PATH || folder.includes('\0') || !isAbsolutePath(folder)) {
			return undefined;
		}
		clean.push(folder);
	}
	const unique = uniqueProjectFolders(clean);
	if (unique.length === 0) {
		return undefined;
	}
	return { name: trimmedName, folders: unique };
}
