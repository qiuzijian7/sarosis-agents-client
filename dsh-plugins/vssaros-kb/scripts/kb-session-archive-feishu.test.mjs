import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./feishu-sync.mjs', import.meta.url));
const SOURCE = fileURLToPath(new URL('../../../resources/.agents/kb/feishu-sync.mjs', import.meta.url));
const CATEGORY = '知识库列表/分类';
const RAW = '数据源/raw/.session-archive';
const KEY = 'a'.repeat(64);
const ARCHIVE = `${CATEGORY}/private-title--${KEY}.md`;
const MARKER = ['---', `sessionArchiveKey: ${KEY}`, 'sessionArchiveVisibility: local-only', '---', ''];

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'kb-feishu-archive-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const vault = join(root, 'vault');
	const cli = join(root, 'fake-lark.cmd');
	const log = join(root, 'calls.jsonl');
	const report = join(root, 'report.txt');
	const index = '.kb/feishu-sync.json';
	const put = (dir, rel, body) => {
		const file = join(dir, ...rel.split('/'));
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, body, 'utf8');
	};
	const write = (rel, body) => put(vault, rel, body);
	put(root, 'fake-lark.cmd', '@echo off\nnode node_modules/fake-lark/cli.js %*\n');
	const fake = [
		`const fs = require('node:fs');`,
		`const args = process.argv.slice(2);`,
		`const option = key => args[args.indexOf(key) + 1];`,
		`const f = args.includes('--content') ? option('--content') : args.includes('--data') ? option('--data') : '';`,
		`const body = f.startsWith('@') && fs.existsSync(f.slice(1)) ? fs.readFileSync(f.slice(1), 'utf8') : '';`,
		`fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, body }) + String.fromCharCode(10));`,
		`if (args.includes('strict-mode')) { console.log('strict-mode: off'); process.exit(0); }`,
		`if (process.env.KB_TEST_SWAP_ALIAS && args.includes('with-ids')) {`,
		` fs.unlinkSync(process.env.KB_TEST_SWAP_ALIAS);`,
		` fs.symlinkSync(process.env.KB_TEST_SWAP_TARGET, process.env.KB_TEST_SWAP_ALIAS, 'junction');`,
		` delete process.env.KB_TEST_SWAP_ALIAS;`,
		`}`,
		`const data = {};`,
		`if (args.includes('mindnotes') && body) { data.ids = JSON.parse(body).nodes.map((_, i) => String(i)); }`,
		`if (args.includes('+node-create')) { data.node = { obj_token: 'created-doc', node_token: 'created-node' }; }`,
		`if (args.includes('+create') || args.includes('+update')) { data.document = { document_id: 'created-doc', url: 'https://example.invalid' }; }`,
		`const q = String.fromCharCode(34);`,
		`if (args.includes('+fetch')) { data.document = { content: '<p id='+q+'file'+q+'>KBSYNCFILE1</p><p id='+q+'image1'+q+'>KBSYNCIMG1</p><p id='+q+'image2'+q+'>KBSYNCIMG2</p>' }; }`,
		`console.log(JSON.stringify({ ok: true, data }));`,
	].join('\n');
	put(root, 'node_modules/fake-lark/cli.js', fake);
	write('.kb/space-map.json', JSON.stringify({ mappings: { [CATEGORY]: 'wiki-space' } }));
	return {
		vault, write,
		setIndex(files, mindmaps = {}) {
			write(index, JSON.stringify({ version: 2, files, spaces: { [CATEGORY]: { spaceId: 'wiki-space' } }, mindmaps }));
		},
		readIndex: () => JSON.parse(readFileSync(join(vault, index), 'utf8')),
		run(extra, { src = CATEGORY, script = SCRIPT, env = {} } = {}) {
			writeFileSync(log, '');
			const result = spawnSync(process.execPath, [script, '--vault', vault, '--src', src, '--cli', cli, '--interval', '1', '--plan-file', report, ...extra], { encoding: 'utf8', cwd: vault, env: { ...process.env, ...env } });
			assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
			const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
			return { calls, report: readFileSync(report, 'utf8') };
		},
	};
}

const callsFor = (result, ...terms) => result.calls.filter(call => terms.every(term => call.args.includes(term)));

test('the bundled and IDE scripts are byte-identical', () => {
	assert.deepEqual(readFileSync(SCRIPT), readFileSync(SOURCE));
});

test('automatic plan and apply omit renamed archives while ordinary notes still sync', t => {
	const fx = fixture(t);
	fx.write(`${CATEGORY}/renamed-secret.md`, [...MARKER, '# private body'].join('\r\n'));
	fx.write(`${CATEGORY}/ordinary.md`, '# ordinary body');
	const preview = fx.run(['--automatic', '--dry-run']);
	assert.match(preview.report, /ordinary[.]md/);
	assert.doesNotMatch(preview.report, /renamed-secret/);
	assert.deepEqual(preview.calls.map(c => c.args), [['config', 'strict-mode']]);
	const applied = fx.run(['--automatic', '--apply', '--no-mindmap']);
	assert.equal(callsFor(applied, 'docs', 'overwrite').length, 1);
	assert.doesNotMatch(JSON.stringify(applied.calls), /renamed-secret|private body/);
});

test('a direct private raw source is never in the automatic plan', t => {
	const fx = fixture(t);
	fx.write(`${RAW}/${KEY}/original.md`, '# raw secret');
	const result = fx.run(['--automatic', '--dry-run'], { src: `${RAW}/${KEY}` });
	assert.doesNotMatch(result.report, /original[.]md/);
});

test('automatic sync blocks private image and HTML uploads but keeps regular images', t => {
	const fx = fixture(t);
	const rawFile = `${RAW}/${KEY}/original.html`;
	const rawImage = `${RAW}/${KEY}/original.png`;
	fx.write(rawFile, 'private html');
	fx.write(rawImage, 'private image');
	fx.write(`${CATEGORY}/public.png`, 'ordinary image');
	const ref = name => relative(join(fx.vault, CATEGORY), join(fx.vault, name)).split(sep).join('/');
	fx.write(`${CATEGORY}/ordinary.md`, ['# ordinary', '', `![[${ref(rawFile)}]]`, '', `![](${ref(rawImage)})`, '', '![](public.png)'].join('\n'));
	const result = fx.run(['--automatic', '--apply', '--no-mindmap']);
	const uploads = callsFor(result, 'docs', 'block_replace');
	assert.equal(uploads.length, 1);
	assert.match(uploads[0].body, /public[.]png/);
	assert.doesNotMatch(JSON.stringify(result.calls), /original[.]html|original[.]png|[.]session-archive/);
});

test('automatic sync blocks aliases and encoded links to reserved originals', t => {
	const fx = fixture(t);
	fx.write(`${RAW}/${KEY}/original.html`, 'private html');
	fx.write(`${CATEGORY}/ordinary.md`, '# ordinary');
	const file = join(fx.vault, RAW, KEY, 'original.html');
	const dir = join(fx.vault, CATEGORY);
	const ref = relative(dir, file).split(sep).map(encodeURIComponent).join('/');
	let embed = '';
	try {
		symlinkSync(dirname(file), join(dir, 'alias'), 'junction');
		embed = '![[alias/original.html]]';
	} catch (e) {
		if (!['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) { throw e; }
		t.diagnostic(`junction unavailable: ${e.code}`);
	}
	fx.write(`${CATEGORY}/ordinary.md`, ['# ordinary', '', `[Local original](${ref})`, '', embed].join('\n'));
	const result = fx.run(['--automatic', '--apply', '--no-mindmap']);
	assert.equal(callsFor(result, 'docs', 'block_replace').length, 0);
	assert.doesNotMatch(JSON.stringify(result.calls), /original[.]html|[.]session-archive/);
});

test('automatic sync removes whitespace-padded private embeds from both Markdown and uploads', t => {
	const fx = fixture(t);
	fx.write(`${RAW}/${KEY}/original.html`, 'private html');
	fx.write(`${RAW}/${KEY}/original.png`, 'private image');
	fx.write(`${CATEGORY}/public.png`, 'ordinary image');
	const target = join(fx.vault, RAW, KEY);
	const dir = join(fx.vault, CATEGORY);
	let privateRef = relative(dir, target).split(sep).join('/');
	try {
		symlinkSync(target, join(dir, 'spaced-alias'), 'junction');
		privateRef = 'spaced-alias';
	} catch (e) {
		if (!['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) { throw e; }
		t.diagnostic(`junction unavailable: ${e.code}`);
	}
	fx.write(`${CATEGORY}/ordinary.md`, [
		'# ordinary', '', `![[ ${privateRef}/original.html]]`, '', `![[ ${privateRef}/original.png ]]`,
		'', `[[ ${privateRef}/original.html |Local label]]`, '', '![](public.png)',
	].join('\n'));
	const result = fx.run(['--automatic', '--apply', '--no-mindmap']);
	const markdown = callsFor(result, 'docs', 'overwrite').map(c => c.body).join('');
	assert.match(markdown, /Local label/);
	assert.doesNotMatch(markdown, /original[.]html|original[.]png|spaced-alias|KBSYNCFILE|KBSYNCIMG2/);
	const uploads = callsFor(result, 'docs', 'block_replace');
	assert.equal(uploads.length, 1);
	assert.match(uploads[0].body, /public[.]png/);
	assert.doesNotMatch(JSON.stringify(uploads), /original[.]html|original[.]png|spaced-alias/);
});

test('automatic sync rechecks media paths after the CLI fetches document structure', t => {
	const fx = fixture(t);
	fx.write(`${RAW}/${KEY}/original.html`, 'private html');
	fx.write(`${CATEGORY}/public/original.html`, 'ordinary html');
	const alias = join(fx.vault, CATEGORY, 'swapped-alias');
	try {
		symlinkSync(join(fx.vault, CATEGORY, 'public'), alias, 'junction');
	} catch (e) {
		if (!['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) { throw e; }
		t.skip(`junction unavailable: ${e.code}`);
		return;
	}
	fx.write(`${CATEGORY}/ordinary.md`, '# ordinary\n\n![[swapped-alias/original.html]]\n');
	const result = fx.run(['--automatic', '--apply', '--no-mindmap'], {
		env: { KB_TEST_SWAP_ALIAS: alias, KB_TEST_SWAP_TARGET: join(fx.vault, RAW, KEY) },
	});
	assert.equal(callsFor(result, 'docs', 'with-ids').length, 1);
	assert.equal(callsFor(result, 'docs', 'block_replace').length, 0);
});

test('automatic prune never deletes existing or previously published archive nodes', t => {
	const fx = fixture(t);
	const managedGone = `${CATEGORY}/old-title--${'b'.repeat(64)}.md`;
	const recordedGone = `${CATEGORY}/renamed-then-deleted.md`;
	const ordinaryGone = `${CATEGORY}/ordinary-gone.md`;
	const outside = `知识库列表/其他分类/elsewhere.md`;
	fx.write(ARCHIVE, [...MARKER, '# private'].join('\n'));
	fx.write(`${CATEGORY}/ordinary.md`, '# ordinary body');
	fx.setIndex({
		[ARCHIVE]: { token: 'private-doc', node: 'private-node', space: 'wiki-space' },
		[managedGone]: { token: 'managed-doc', node: 'managed-node', space: 'wiki-space' },
		[recordedGone]: { token: 'recorded-doc', node: 'recorded-node', space: 'wiki-space', sessionArchive: true },
		[ordinaryGone]: { token: 'ordinary-old-doc', node: 'ordinary-old-node', space: 'wiki-space' },
		[outside]: { token: 'elsewhere-doc', node: 'elsewhere-node', space: 'wiki-space' },
	});
	const result = fx.run(['--automatic', '--apply', '--prune', '--no-mindmap']);
	assert.deepEqual(callsFor(result, 'wiki', '+node-delete').map(c => c.args[c.args.indexOf('--node-token') + 1]), ['ordinary-old-node']);
	for (const rel of [ARCHIVE, managedGone, recordedGone, outside]) { assert.ok(fx.readIndex().files[rel]); }
});

test('automatic sync leaves an existing archive-bearing mindmap untouched', t => {
	const fx = fixture(t);
	fx.write(ARCHIVE, [...MARKER, '# private'].join('\n'));
	fx.write(`${CATEGORY}/ordinary.md`, '# ordinary body');
	fx.setIndex({ [ARCHIVE]: { token: 'private-doc', node: 'private-node', space: 'wiki-space' } }, {
		'wiki-space': { nodeToken: 'prior-mindmap', hash: 'prior-with-archive' },
	});
	const result = fx.run(['--automatic', '--apply']);
	assert.equal(callsFor(result, 'wiki', '+node-delete').length, 0);
	assert.equal(callsFor(result, 'wiki', '+node-create', 'mindnote').length, 0);
	assert.equal(fx.readIndex().mindmaps['wiki-space'].nodeToken, 'prior-mindmap');
	assert.doesNotMatch(JSON.stringify(result.calls), /private-title/);
});

test('automatic prune does not delete an alias of an archive wiki node or treat an absent source as deletion', t => {
	const fx = fixture(t);
	const aliasGone = `${CATEGORY}/old-private-alias.md`;
	const absentSrc = '知识库列表/absent-source';
	const absentNote = `${absentSrc}/ordinary.md`;
	fx.write(ARCHIVE, [...MARKER, '# private'].join('\n'));
	fx.setIndex({
		[ARCHIVE]: { token: 'archive-doc', node: 'archive-node', sessionArchive: true },
		[aliasGone]: { token: 'invalid-duplicate-doc', node: 'archive-node' },
		[absentNote]: { token: 'absent-doc', node: 'absent-node' },
	});
	const result = fx.run(['--automatic', '--apply', '--prune', '--no-mindmap', '--src', absentSrc]);
	assert.equal(callsFor(result, 'wiki', '+node-delete').length, 0);
	assert.ok(fx.readIndex().files[aliasGone]);
	assert.ok(fx.readIndex().files[absentNote]);
});

test('manual preview and apply still publish a marked note', t => {
	const fx = fixture(t);
	fx.write(ARCHIVE, [...MARKER, '# explicitly published'].join('\n'));
	assert.match(fx.run(['--dry-run'], { script: SOURCE }).report, /private-title/);
	const result = fx.run(['--apply', '--no-mindmap'], { script: SOURCE });
	assert.equal(callsFor(result, 'docs', 'overwrite').length, 1);
	assert.match(callsFor(result, 'docs', 'overwrite')[0].body, /explicitly published/);
	assert.equal(fx.readIndex().files[ARCHIVE].sessionArchive, true);
});
