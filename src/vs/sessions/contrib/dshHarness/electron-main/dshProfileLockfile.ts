/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function unquote(text: string): string {
	return text.trim().replace(/^(['"])(.*)\1$/, '$2');
}

export interface ILockBlock {
	start: number;
	end: number;
	lines: string[];
}

function block(lines: string[], start: number): ILockBlock {
	const indent = lines[start].match(/^ */)![0].length;
	let end = start + 1;
	while (end < lines.length && (lines[end].trim() === '' || lines[end].startsWith(' '.repeat(indent + 1)))) {
		end++;
	}
	while (end > start + 1 && lines[end - 1].trim() === '') {
		end--;
	}
	return { start, end, lines: lines.slice(start, end) };
}

export function child(lines: string[], parent: ILockBlock, indent: number, key: string): ILockBlock | undefined {
	const field = new RegExp('^ {' + indent + '}(\\S.*):(?:\\s+\\{\\})?\\s*$');
	const matches: number[] = [];
	for (let i = parent.start + 1; i < parent.end; i++) {
		const match = field.exec(lines[i]);
		if (match && unquote(match[1]) === key) {
			matches.push(i);
		}
	}
	return matches.length === 1 ? block(lines, matches[0]) : undefined;
}

export function lockSections(lines: string[]) {
	const top = { start: -1, end: lines.length, lines };
	const importers = child(lines, top, 0, 'importers');
	const root = importers && child(lines, importers, 2, '.');
	return {
		dependencies: root && child(lines, root, 4, 'dependencies'),
		packages: child(lines, top, 0, 'packages'),
		snapshots: child(lines, top, 0, 'snapshots'),
	};
}
