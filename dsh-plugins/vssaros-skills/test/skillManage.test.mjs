import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DRAFTS_DIR, skillManage } from '../lib/core/skillManage.js';
import { SKILL_FILE, skillFromFile } from '../lib/core/skills.js';
import { scanSkills } from '../lib/store.js';

function skillsFixture(t) {
	const directory = mkdtempSync(join(tmpdir(), 'vssaros-skill-manage-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return join(directory, 'skills');
}

function writeFixture(file, text) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, 'utf8');
}

function skillText(nameLine, newline = '\n', closing = '---') {
	return ['---', nameLine, 'description: A test skill', closing, '', '# Skill', 'Instructions', ''].join(newline);
}

for (const [label, newline] of [['LF', '\n'], ['CRLF', '\r\n']]) {
	test(`scan discovers an imported ${label} skill without rewriting its contents`, async (t) => {
		const root = skillsFixture(t);
		const name = 'docs-2';
		const file = join(root, name, SKILL_FILE);
		const content = skillText(`name: ${name}`, newline);
		writeFixture(file, content);

		const result = await scanSkills(root);
		assert.deepEqual(result.errors, []);
		assert.deepEqual(result.skills.map(({ name, description, content }) => ({ name, description, content })), [
			{ name, description: 'A test skill', content: ['# Skill', 'Instructions'].join(newline) },
		]);
		assert.deepEqual(readFileSync(file), Buffer.from(content));
	});
}

test('create writes a canonical draft that promote makes discoverable', (t) => {
	const root = skillsFixture(t);
	const name = 'docs-2';
	const content = skillText('name: "docs-2"', '\r\n');
	const draftPath = join(root, DRAFTS_DIR, name, SKILL_FILE);
	const activePath = join(root, name, SKILL_FILE);

	const created = skillManage({ action: 'create', name, content, category: 'docs' }, root);
	assert.equal(created.draft, true);
	assert.equal(created.path, draftPath);
	assert.equal(existsSync(activePath), false);
	const draft = readFileSync(draftPath, 'utf8');
	assert.match(draft, /category: docs/);

	const promoted = skillManage({ action: 'promote', name }, root);
	assert.equal(promoted.id, name);
	assert.equal(promoted.path, activePath);
	assert.equal(readFileSync(activePath, 'utf8'), draft);
	assert.equal(existsSync(dirname(draftPath)), false);
	assert.equal(skillFromFile(draft, { id: name, file: activePath }).skill.name, name);
});

test('create accepts the existing 64-character boundary', (t) => {
	const root = skillsFixture(t);
	const name = 'a'.repeat(64);
	const content = skillText(`name: ${name}`);
	const result = skillManage({ action: 'create', name, content }, root);
	assert.equal(result.id, name);
	assert.equal(readFileSync(result.path, 'utf8'), content);
});

for (const name of ['legacy_name', 'double--dash', 'trailing-', 'Mixed-Case', 'skill.md', 'a'.repeat(65)]) {
	test(`create rejects ${name} as a new directory name without writing`, (t) => {
		const root = skillsFixture(t);
		assert.throws(() => skillManage({ action: 'create', name, content: skillText(`name: ${name}`) }, root), /name 不合法/);
		assert.equal(existsSync(root), false);
	});
}

const invalidDeclarations = [
	['different canonical name', 'name: wrong-name', /frontmatter.*name.*不一致/],
	['noncanonical name', 'name: legacy_name', /frontmatter.*name.*不合法/],
	['nested name', 'metadata:\n  name: docs-2', /frontmatter.*name/],
	['empty name', 'name: ""', /frontmatter.*name/],
	['whitespace inside the quoted name', 'name: " docs-2 "', /frontmatter.*name.*不合法/],
	['name in body only', '', /frontmatter.*name/],
];

for (const [reason, declaration, error] of invalidDeclarations) {
	const name = 'docs-2';
	const content = skillText(declaration).replace('# Skill', `name: ${name}\n# Skill`);
	test(`create rejects ${reason} without opening a draft`, (t) => {
		const root = skillsFixture(t);
		assert.throws(() => skillManage({ action: 'create', name, content }, root), error);
		assert.equal(existsSync(root), false);
	});

	test(`promote rejects ${reason} and leaves the draft intact`, (t) => {
		const root = skillsFixture(t);
		const draftPath = join(root, DRAFTS_DIR, name, SKILL_FILE);
		const supportPath = join(dirname(draftPath), 'support.txt');
		writeFixture(draftPath, content);
		writeFixture(supportPath, 'Keep me');

		assert.throws(() => skillManage({ action: 'promote', name }, root), error);
		assert.deepEqual(readdirSync(root), [DRAFTS_DIR]);
		assert.equal(readFileSync(draftPath, 'utf8'), content);
		assert.equal(readFileSync(supportPath, 'utf8'), 'Keep me');
	});
}

test('promote rejects a noncanonical legacy draft directory', (t) => {
	const root = skillsFixture(t);
	const name = 'legacy_name';
	const draftPath = join(root, DRAFTS_DIR, name, SKILL_FILE);
	const content = skillText('name: legacy-name');
	writeFixture(draftPath, content);

	assert.throws(() => skillManage({ action: 'promote', name }, root), /name 不合法/);
	assert.deepEqual(readdirSync(root), [DRAFTS_DIR]);
	assert.equal(readFileSync(draftPath, 'utf8'), content);
});

test('a name before a malformed frontmatter delimiter cannot be written or promoted', (t) => {
	const root = skillsFixture(t);
	const name = 'docs-2';
	const content = skillText(`name: ${name}`, '\n', '---not-a-delimiter');
	assert.throws(() => skillManage({ action: 'create', name, content }, root), /frontmatter/);
	assert.equal(existsSync(root), false);
	const draftPath = join(root, DRAFTS_DIR, name, SKILL_FILE);
	writeFixture(draftPath, content);
	assert.throws(() => skillManage({ action: 'promote', name }, root), /frontmatter/);
	assert.deepEqual(readdirSync(root), [DRAFTS_DIR]);
	assert.equal(readFileSync(draftPath, 'utf8'), content);
});

test('create and promote do not overwrite an existing active skill', (t) => {
	const root = skillsFixture(t);
	const name = 'docs-2';
	const activePath = join(root, name, SKILL_FILE);
	const draftPath = join(root, DRAFTS_DIR, name, SKILL_FILE);
	const initial = skillText('name: docs-2');
	const updated = initial.replace('Instructions', 'Updated instructions');
	writeFixture(activePath, initial);
	assert.throws(() => skillManage({ action: 'create', name, content: updated }, root), /已存在/);
	assert.equal(existsSync(dirname(draftPath)), false);

	writeFixture(draftPath, updated);
	assert.throws(() => skillManage({ action: 'promote', name }, root), /已在生效目录/);
	assert.equal(readFileSync(activePath, 'utf8'), initial);
	assert.equal(readFileSync(draftPath, 'utf8'), updated);
});

for (const name of ['legacy_name', 'double--dash', 'trailing-']) {
	test(`edit, patch and delete continue to work on legacy directory ${name}`, (t) => {
		const root = skillsFixture(t);
		const activePath = join(root, name, SKILL_FILE);
		writeFixture(activePath, skillText(`name: ${name}`));
		const edited = skillText('name: different-legacy-name');

		assert.equal(skillManage({ action: 'edit', name, content: edited }, root).path, activePath);
		assert.equal(readFileSync(activePath, 'utf8'), edited);
		assert.equal(skillManage({ action: 'patch', name, oldString: 'Instructions', newString: 'Updated' }, root).replaced, 1);
		assert.equal(readFileSync(activePath, 'utf8'), edited.replace('Instructions', 'Updated'));
		assert.equal(skillManage({ action: 'delete', name }, root).path, dirname(activePath));
		assert.equal(existsSync(dirname(activePath)), false);
	});
}
