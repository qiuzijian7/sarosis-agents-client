import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { JOB_ID, jobBinding, jobBindingIsCurrent } from "./exec-job-binding.js";
import { managedBotToolKind } from "./bot-worker-policy.js";
// ../vssaros-master-devlog/src/db.ts
/** 记忆层自己的 SQLite（memory.db）：WAL、0600、只追加触发器、可嵌套事务。 */
const MIGRATIONS$1 = [`CREATE TABLE devlog(
     slug TEXT PRIMARY KEY, at TEXT NOT NULL, at_ms INTEGER NOT NULL, file TEXT NOT NULL, hook TEXT NOT NULL, tags TEXT NOT NULL,
     files_touched TEXT NOT NULL, depth TEXT NOT NULL, session TEXT, task TEXT, turn_key TEXT, related TEXT NOT NULL DEFAULT '[]', memories TEXT NOT NULL DEFAULT '[]');
   CREATE TABLE devlog_tags(slug TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(slug, tag));
   CREATE INDEX devlog_tags_tag ON devlog_tags(tag);
   CREATE TABLE devlog_files(slug TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(slug, path));
   CREATE TABLE devlog_amends(seq INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, at TEXT NOT NULL, line TEXT NOT NULL);
   CREATE TRIGGER devlog_amends_no_update BEFORE UPDATE ON devlog_amends BEGIN SELECT RAISE(ABORT, 'devlog_amends is append-only'); END;
   CREATE TRIGGER devlog_amends_no_delete BEFORE DELETE ON devlog_amends BEGIN SELECT RAISE(ABORT, 'devlog_amends is append-only'); END;
   CREATE TRIGGER devlog_no_delete BEFORE DELETE ON devlog BEGIN SELECT RAISE(ABORT, 'devlog is append-only'); END;
   CREATE TABLE decisions(
     seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, decision TEXT NOT NULL, reasoning TEXT NOT NULL, context_slug TEXT NOT NULL, supersedes INTEGER, line TEXT NOT NULL);
   CREATE TRIGGER decisions_no_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions is append-only'); END;
   CREATE TRIGGER decisions_no_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions is append-only'); END;
   CREATE TABLE memories(
     name TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('user','feedback','project','reference')), description TEXT NOT NULL,
     file TEXT NOT NULL, links TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, versions INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE files(path TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT NOT NULL, written_at TEXT NOT NULL);
   CREATE TABLE log(seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, session TEXT, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
   CREATE TRIGGER log_no_update BEFORE UPDATE ON log BEGIN SELECT RAISE(ABORT, 'log is append-only'); END;
   CREATE TRIGGER log_no_delete BEFORE DELETE ON log BEGIN SELECT RAISE(ABORT, 'log is append-only'); END;`];
var MemoryDb = class {
	file;
	db;
	depth = 0;
	constructor(file) {
		this.file = file;
		fs.mkdirSync(path.dirname(file), {
			recursive: true,
			mode: 448
		});
		const fresh = !fs.existsSync(file);
		this.db = new DatabaseSync(file);
		if (fresh) fs.chmodSync(file, 384);
		this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
		for (let v = this.version; v < MIGRATIONS$1.length; v++) this.tx(() => {
			this.db.exec(MIGRATIONS$1[v]);
			this.db.exec(`PRAGMA user_version = ${v + 1}`);
		});
	}
	get version() {
		return Number(this.db.prepare("PRAGMA user_version").get().user_version);
	}
	tx(fn) {
		const outer = this.depth === 0;
		const sp = `msp${this.depth}`;
		this.db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
		this.depth++;
		try {
			const out = fn();
			this.depth--;
			this.db.exec(outer ? "COMMIT" : `RELEASE ${sp}`);
			return out;
		} catch (e) {
			this.depth--;
			this.db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
			throw e;
		}
	}
	all(sql, ...args) {
		return this.db.prepare(sql).all(...args);
	}
	get(sql, ...args) {
		return this.db.prepare(sql).get(...args);
	}
	run(sql, ...args) {
		return this.db.prepare(sql).run(...args);
	}
	close() {
		this.db.close();
	}
};
// ../vssaros-master-devlog/src/docs.ts
/**
* 受管文件：插件写出的 markdown 都经这里写（原子替换），并记下 sha256。
* verify() 找出被别人改过 / 删掉的文件（带外改动检测：守卫只能拦常见写法，这里兜底）。
*/
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
var ManagedDocs = class {
	root;
	db;
	now;
	constructor(root, db, now) {
		this.root = root;
		this.db = db;
		this.now = now;
		fs.mkdirSync(root, {
			recursive: true,
			mode: 448
		});
	}
	abs(rel) {
		const p = path.resolve(this.root, rel);
		if (p !== this.root && !p.startsWith(this.root + path.sep)) throw new Error(`路径越界：${rel}`);
		return p;
	}
	/** 给读内容的地方用：CRLF 统一成 LF（G16：Windows 上用户拿会存 CRLF 的编辑器改过手册 / 任务书，按 `\n## ` 找节会找不到）。 */
	read(rel) {
		return this.readRaw(rel)?.replace(/\r\n/g, "\n");
	}
	/** 原样读（带外改动检测按原始字节算校验值）。 */
	readRaw(rel) {
		const p = this.abs(rel);
		return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : void 0;
	}
	/**
	* 写文件。若上次写出后被插件之外的方式改过（校验值不符）：把那个外部版本另存一份、记一条 docs/drift 日志，再写——
	* 不阻塞工作，也不让带外改动悄悄消失（巡检会报出来）。
	*/
	write(rel, content, kind) {
		const p = this.abs(rel);
		const row = this.db.get("SELECT sha256 FROM files WHERE path = ?", rel);
		const cur = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : void 0;
		if (row && (cur === void 0 || sha256(cur) !== row.sha256)) {
			let saved = null;
			if (cur !== void 0) {
				saved = path.join(path.dirname(this.root), "drift-copies", `${rel.replace(/[\\/]/g, "__")}.${Date.now()}`);
				fs.mkdirSync(path.dirname(saved), {
					recursive: true,
					mode: 448
				});
				fs.writeFileSync(saved, cur, { mode: 384 });
			}
			this.db.run("INSERT INTO log(at, session, type, data) VALUES(?,?,?,?)", this.now(), null, "docs/drift", JSON.stringify({
				path: rel,
				problem: cur === void 0 ? "missing" : "modified",
				expected: row.sha256,
				actual: cur === void 0 ? null : sha256(cur),
				saved
			}));
		}
		fs.mkdirSync(path.dirname(p), { recursive: true });
		const tmp = `${p}.tmp-${process.pid}`;
		fs.writeFileSync(tmp, content, { mode: 384 });
		fs.renameSync(tmp, p);
		this.db.run(`INSERT INTO files(path, sha256, size, kind, written_at) VALUES(?,?,?,?,?)
      ON CONFLICT(path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, kind = excluded.kind, written_at = excluded.written_at`, rel, sha256(content), Buffer.byteLength(content), kind, this.now());
	}
	/** 写的时候被吸收掉的带外改动（docs/drift 日志），seq 之后的。 */
	absorbedDrift(sinceSeq) {
		return this.db.all(`SELECT seq, data FROM log WHERE type = 'docs/drift' AND seq > ? ORDER BY seq`, sinceSeq).map((r) => ({
			seq: r.seq,
			...JSON.parse(r.data)
		}));
	}
	lastLogSeq() {
		return this.db.get("SELECT max(seq) AS s FROM log")?.s ?? 0;
	}
	verify() {
		const out = [];
		for (const f of this.db.all("SELECT path, sha256, kind FROM files ORDER BY path")) {
			const cur = this.readRaw(f.path);
			if (cur === void 0) out.push({
				path: f.path,
				kind: f.kind,
				problem: "missing",
				expected: f.sha256
			});
			else {
				const h = sha256(cur);
				if (h !== f.sha256) out.push({
					path: f.path,
					kind: f.kind,
					problem: "modified",
					expected: f.sha256,
					actual: h
				});
			}
		}
		return out;
	}
};
// ../vssaros-master-devlog/src/weights.ts
/**
* G5-E ⑥ 标签权重（照 Claude 侧 manager/links.py 的做法）：
*   - 停用表：说「怎么做 / 谁做 / 什么形式」而不是「做什么」的泛用标签（流程、验收手法、交付形式、会话名、纯数字）；
*   - 任务号标签（t102、l1103-6）不算主题（它们用来把条目归到任务）；
*   - 最近 30 天条目 ≥ 20 条时，超过 15% 条目都带的标签也去掉；
*   - 剩下的按 IDF = ln((N + 1) / df) 加权（+1 平滑：只有一两条时也能区分「独有」和「人人都有」）。
* 按话题推送和跨任务关联共用这一套。
*/
const STOP_TAGS = /* @__PURE__ */ new Set([
	"devlog",
	"重任务",
	"轻任务",
	"派活",
	"回报",
	"验收",
	"验收通过",
	"打回",
	"试用",
	"master-dispatch",
	"总管",
	"执行会话",
	"手册",
	"任务书",
	"修复",
	"bug",
	"fix",
	"测试",
	"testing",
	"test",
	"单测",
	"自测",
	"端到端",
	"e2e",
	"反向验证",
	"截图",
	"screenshot",
	"无头chrome",
	"headless-chrome",
	"cdp",
	"沙盒",
	"sandbox",
	"tdd",
	"单文件",
	"html",
	"markdown",
	"md",
	"文档",
	"docs",
	"交付",
	"响应式",
	"手机",
	"mobile",
	"新建文件",
	"部署",
	"deploy",
	"python",
	"python3",
	"py",
	"node",
	"nodejs",
	"javascript",
	"js",
	"typescript",
	"ts",
	"bash",
	"shell",
	"zsh",
	"sh",
	"css",
	"json",
	"yaml",
	"toml",
	"sql",
	"sqlite",
	"git",
	"npm",
	"pnpm",
	"vitest",
	"pytest",
	"ffmpeg",
	"curl",
	"jq",
	"awk",
	"sed",
	"grep",
	"find",
	"wc",
	"cli",
	"api",
	"script",
	"脚本",
	"命令行"
]);
const DF_WINDOW_MS = 2592e6;
const TASKISH = /^(?:t\d{3,}|l\d{4}-\d+|q\d{4}-\d+)(?:-|$)/i;
/** 一个标签能不能当主题：不在停用表、不是纯数字 / 任务号、不是会话名（exec-xxx / master）、长度够（中文 ≥2、其他 ≥3）。 */
function topicTag(tag, sessions = /* @__PURE__ */ new Set()) {
	const t = tag.toLowerCase();
	if (STOP_TAGS.has(t) || /^\d+$/.test(t) || TASKISH.test(t) || sessions.has(t) || /^exec-/.test(t)) return false;
	return /[一-鿿]/.test(t) ? t.length >= 2 : t.length >= 3;
}
function tagWeights(docs, now, sessions = /* @__PURE__ */ new Set()) {
	const recent = docs.filter((d) => now - d.at_ms <= DF_WINDOW_MS);
	const pool = recent.length >= 20 ? recent : docs;
	const n = pool.length;
	const df = /* @__PURE__ */ new Map();
	for (const d of pool) for (const t of new Set(d.tags.map((x) => x.toLowerCase()))) if (topicTag(t, sessions)) df.set(t, (df.get(t) ?? 0) + 1);
	const idf = /* @__PURE__ */ new Map();
	for (const [t, c] of df) {
		if (n >= 20 && c / n > .15) continue;
		idf.set(t, Math.log((n + 1) / c));
	}
	return {
		n,
		idf,
		isTopic: (t) => idf.has(t.toLowerCase())
	};
}
const PARTIAL_WEIGHT = .5;
const TASK_TAG = /^(t\d{3,}|l\d{4}-\d+)(?:-(?:g|step)\d+[a-z]?(?:-[a-z0-9._+-]+)?)?$/i;
/** 一条 devlog 归到哪些任务：task 字段 + 任务号标签（l1103-5、t102-g2 → L1103-5、T102）。 */
function entryTasks(e) {
	const out = /* @__PURE__ */ new Set();
	if (e.task) out.add(e.task.toUpperCase());
	for (const t of e.tags) {
		const m = TASK_TAG.exec(t.trim());
		if (m) out.add(m[1].toUpperCase());
	}
	return [...out];
}
/** 前缀近似：短的至少两段（含「-」），长的 = 短的 + 「-…」。单个词的前缀不算（links.py 2026-11-04 实测多半是同一个大项目下不相干的事）。 */
function prefixNear(x, y) {
	const [s, l] = x.length <= y.length ? [x, y] : [y, x];
	return s !== l && s.includes("-") && l.startsWith(s + "-");
}
/**
* 任务对的关联候选：两边条目的具体标签集合，共享的按 IDF 加总，前缀近似算半分。
* eligible：哪些任务参与（调用方按任务状态定：没结的，或最近 7 天还有条目的已结任务）；linked：已经确认过的对（"A|B"，字母序）。
*/
function linkCandidates(entries, w, opts) {
	const tags = /* @__PURE__ */ new Map();
	const slugs = /* @__PURE__ */ new Map();
	for (const e of entries) for (const t of entryTasks(e)) {
		if (!opts.eligible(t)) continue;
		const set = tags.get(t) ?? /* @__PURE__ */ new Set();
		for (const x of e.tags) {
			const l = x.toLowerCase();
			if (w.isTopic(l)) set.add(l);
		}
		tags.set(t, set);
		slugs.set(t, [...slugs.get(t) ?? [], e.slug]);
	}
	const ids = [...tags.keys()].sort();
	const out = [];
	for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
		const a = ids[i], b = ids[j];
		if (opts.linked?.has(`${a}|${b}`)) continue;
		const A = tags.get(a), B = tags.get(b);
		const shared = [...A].filter((x) => B.has(x)).sort();
		const partial = [];
		for (const x of A) if (!B.has(x)) {
			for (const y of B) if (!A.has(y) && prefixNear(x, y)) partial.push([x, y]);
		}
		const score = shared.reduce((s, x) => s + (w.idf.get(x) ?? 0), 0) + partial.reduce((s, [x, y]) => s + PARTIAL_WEIGHT * Math.min(w.idf.get(x) ?? 0, w.idf.get(y) ?? 0), 0);
		if (score > 0 && score >= (opts.minScore ?? 0)) out.push({
			a,
			b,
			score: Math.round(score * 100) / 100,
			shared,
			partial,
			slugs: {
				[a]: slugs.get(a),
				[b]: slugs.get(b)
			}
		});
	}
	return out.sort((x, y) => y.score - x.score || x.a.localeCompare(y.a));
}
/**
* G5-F 补：文字里有没有「提到」这个词（任务号 / 标签 / 文件名 / slug），按词边界，不是子串。
* 词的首尾是字母数字时，紧挨着的那个字符不能也是字母数字（wordChars 可以再加，比如 slug 加「-」）：
* 「l1103-10」不算提到「l1103-1」，「statsd」不算提到「stats」。中文没有词边界，中文首尾照旧按子串。
* 两边都要先转小写。
*/
function mentionsWord(text, word, wordChars = /[a-z0-9]/) {
	if (!word) return false;
	const edge = /[a-z0-9]/;
	for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
		const before = text[i - 1] ?? "", after = text[i + word.length] ?? "";
		const okBefore = !edge.test(word[0]) || !before || !wordChars.test(before);
		const okAfter = !edge.test(word[word.length - 1]) || !after || !wordChars.test(after);
		if (okBefore && okAfter) return true;
	}
	return false;
}
// ../vssaros-master-devlog/src/time.ts
const BJT_OFFSET_MS$1 = 288e5;
function parts$1(ms) {
	const d = new Date(ms + BJT_OFFSET_MS$1);
	const p = (n, w = 2) => String(n).padStart(w, "0");
	return {
		y: d.getUTCFullYear(),
		mo: p(d.getUTCMonth() + 1),
		d: p(d.getUTCDate()),
		h: p(d.getUTCHours()),
		mi: p(d.getUTCMinutes()),
		s: p(d.getUTCSeconds())
	};
}
/** `YYYY-MM-DD HHMM`（状态行、devlog 用的格式）。 */
function bjtStamp$1(ms) {
	const x = parts$1(ms);
	return `${x.y}-${x.mo}-${x.d} ${x.h}${x.mi}`;
}
/** ISO 8601，带 +08:00。 */
function bjtIso$1(ms) {
	const x = parts$1(ms);
	return `${x.y}-${x.mo}-${x.d}T${x.h}:${x.mi}:${x.s}+08:00`;
}
// ../vssaros-master-devlog/src/memory.ts
/**
* 记忆层：devlog（条目 + 索引）、决策日志、记忆文件（四类 + 索引 + [[链接]]）、记忆桥、回忆、自动推送用的「相关前情」查询。
* 索引不进上下文，靠检索；渲染出的 INDEX.md / decisions.md / memory/MEMORY.md 只给人看。
*/
var MemoryInputError = class extends Error {};
const DEPTHS = [
	"琐碎",
	"实质",
	"基础性"
];
const SECTIONS = [
	"改了什么",
	"为什么",
	"决策",
	"坑与教训",
	"遗留歧义"
];
/** 每种深度必须有的段落（深度匹配改动分量，不一刀切）。 */
const REQUIRED_SECTIONS = {
	琐碎: ["改了什么"],
	实质: [
		"改了什么",
		"为什么",
		"坑与教训"
	],
	基础性: [
		"改了什么",
		"为什么",
		"决策",
		"坑与教训",
		"遗留歧义"
	]
};
const MEMORY_TYPES = [
	"user",
	"feedback",
	"project",
	"reference"
];
/** 含糊 tag 对回忆毫无价值。 */
const VAGUE_TAGS = /* @__PURE__ */ new Set([
	"修bug",
	"bug",
	"fix",
	"修复",
	"更新",
	"更新文件",
	"update",
	"修改",
	"优化",
	"杂项",
	"misc",
	"其他",
	"wip"
]);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){1,7}$/;
const MEM_NAME = /^[a-z0-9]+(?:-[a-z0-9]+){0,9}$/;
const J = (s) => JSON.parse(s);
const norm = (p) => p.replace(/\/+$/, "");
/** 路径重合：完全相同，或一方以「/另一方」结尾（相对路径 vs 绝对路径）。 */
function samePath(a, b) {
	a = norm(a);
	b = norm(b);
	if (!a || !b) return false;
	return a === b || a.endsWith("/" + b) || b.endsWith("/" + a);
}
var MemoryLayer = class {
	clock;
	db;
	docs;
	constructor(opts, clock = opts.clock) {
		this.clock = clock;
		this.db = new MemoryDb(opts.dbFile);
		this.docs = new ManagedDocs(opts.docsRoot, this.db, () => bjtIso$1(this.clock()));
	}
	close() {
		this.db.close();
	}
	log(type, data, session) {
		this.db.run("INSERT INTO log(at, session, type, data) VALUES(?,?,?,?)", bjtIso$1(this.clock()), session ?? null, type, JSON.stringify(data ?? {}));
	}
	getDevlog(slug) {
		return this.db.get("SELECT * FROM devlog WHERE slug = ?", slug);
	}
	listDevlog() {
		return this.db.all("SELECT * FROM devlog ORDER BY at_ms DESC, slug");
	}
	indexLine(r) {
		return `- [${bjtStamp$1(r.at_ms)}] [${r.slug}](${path.basename(r.file)}) — ${r.hook} · ${J(r.tags).join(", ")}`;
	}
	/**
	* 与这些文件 / tag 重合的旧条目（不含 exclude）。
	* G5-F ①：tag 只算「具体标签」（同 weights.ts：停用表、纯数字、任务号、会话名、太常见的都不算），
	* 只共享「单文件」「python」这类泛标签不要求引用；文件重合照旧算。
	*/
	priorFor(files, tags, exclude) {
		const out = /* @__PURE__ */ new Map();
		const w = this.tagWeights();
		const topic = tags.map((t) => t.toLowerCase()).filter((t) => w.isTopic(t));
		for (const r of this.listDevlog()) {
			if (r.slug === exclude) continue;
			const rf = J(r.files_touched);
			const rt = J(r.tags).map((t) => t.toLowerCase());
			if (files.some((f) => rf.some((g) => samePath(f, g))) || topic.some((t) => rt.includes(t))) out.set(r.slug, r);
		}
		return [...out.values()];
	}
	devlogAdd(input) {
		const slug = (input.slug ?? "").trim();
		if (!SLUG.test(slug)) throw new MemoryInputError("slug 要 2–8 个小写英文/数字词，用连字符连起来，例如 g3-memory-layer");
		if (this.getDevlog(slug)) throw new MemoryInputError(`slug ${slug} 已存在；同一件事的补充用 devlog_amend`);
		const hook = (input.hook ?? "").trim();
		if (hook.length < 8 || hook.length > 400) throw new MemoryInputError("hook 写一句具体的话（8–400 字）：点名产物、决策或坑，而不只是动词");
		const tags = [...new Set((input.tags ?? []).map((t) => String(t).trim()).filter(Boolean))];
		if (tags.length < 3) throw new MemoryInputError("tags 至少 3 个，要具体：脚本名、层、工具、领域");
		const vague = tags.filter((t) => VAGUE_TAGS.has(t.toLowerCase()));
		if (vague.length) throw new MemoryInputError(`这些 tag 太含糊，对回忆没用：${vague.join("、")}`);
		if (tags.some((t) => t.length > 40 || /[·,，]/.test(t))) throw new MemoryInputError("单个 tag 不超过 40 字，且不能含「·」或逗号");
		const depth = input.depth;
		if (!DEPTHS.includes(depth)) throw new MemoryInputError(`depth 只能是：${DEPTHS.join("、")}`);
		const sections = input.sections ?? {};
		const missing = REQUIRED_SECTIONS[depth].filter((k) => !String(sections[k] ?? "").trim());
		if (missing.length) throw new MemoryInputError(`depth=${depth} 必须写这些段落：${missing.join("、")}`);
		const files = [...new Set((input.files_touched ?? []).map((f) => norm(String(f).trim())).filter(Boolean))];
		const noFiles = String(input.no_files_reason ?? "").trim();
		if (!files.length && !noFiles) throw new MemoryInputError("files_touched 至少一个路径（改了或新建了哪些文件）；这一轮确实没改文件（比如受阻）就留空 files_touched，并在 no_files_reason 写为什么");
		const related = [...new Set((input.related ?? []).map(String))];
		for (const r of related) if (!this.getDevlog(r)) throw new MemoryInputError(`related 里的 ${r} 不存在`);
		const priors = this.priorFor(files, tags);
		if (priors.length && !priors.some((p) => related.includes(p.slug)) && !(input.no_related_reason ?? "").trim()) throw new MemoryInputError(`这次改动碰到了以前碰过的地方，先看前情并在 related 里引用（或在 no_related_reason 说明为什么无关）：\n${priors.slice(0, 8).map((p) => this.indexLine(p)).join("\n")}`);
		if (input.turnKey) {
			const same = this.db.get("SELECT slug FROM devlog WHERE turn_key = ?", input.turnKey);
			if (same) throw new MemoryInputError(`这一轮已经写过 ${same.slug}（一次请求一条）；追加内容用 devlog_amend`);
		}
		if (input.lesson && (!input.lesson.rule?.trim() || !input.lesson.why?.trim() || !input.lesson.how?.trim())) throw new MemoryInputError("lesson 要三项都写：rule（以后怎么做）、why、how");
		const now = this.clock();
		const stamp = bjtStamp$1(now);
		const file = `devlog/${stamp.replace(" ", "-")}-${slug}.md`;
		const memName = input.lesson ? `feedback-${slug}`.slice(0, 80) : void 0;
		const relatedLinks = related.map((r) => `[[${r}]]`);
		const body = [
			"---",
			`date: ${stamp}`,
			`slug: ${slug}`,
			`depth: ${depth}`,
			`tags: [${tags.join(", ")}]`,
			...files.length ? ["files_touched:", ...files.map((f) => `  - ${f}`)] : ["files_touched: []", `no_files_reason: ${noFiles.replace(/\s+/g, " ")}`],
			`related_devlogs: [${relatedLinks.join(", ")}]`,
			`related_memories: [${memName ? `[[${memName}]]` : ""}]`,
			...input.task ? [`task: ${input.task}`] : [],
			...input.session ? [`session: ${input.session}`] : [],
			"---",
			"",
			`# ${hook}`,
			"",
			...SECTIONS.filter((k) => String(sections[k] ?? "").trim()).flatMap((k) => [
				`## ${k}`,
				"",
				String(sections[k]).trim(),
				""
			]),
			...input.no_related_reason && priors.length ? [
				"## 与前情的关系",
				"",
				input.no_related_reason.trim(),
				""
			] : []
		].join("\n");
		this.db.tx(() => {
			this.db.run(`INSERT INTO devlog(slug, at, at_ms, file, hook, tags, files_touched, depth, session, task, turn_key, related, memories) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, slug, bjtIso$1(now), now, file, hook, JSON.stringify(tags), JSON.stringify(files), depth, input.session ?? null, input.task ?? null, input.turnKey ?? null, JSON.stringify(related), JSON.stringify(memName ? [memName] : []));
			for (const t of tags) this.db.run("INSERT INTO devlog_tags(slug, tag) VALUES(?,?)", slug, t.toLowerCase());
			for (const f of files) this.db.run("INSERT INTO devlog_files(slug, path) VALUES(?,?)", slug, f);
			this.docs.write(file, body, "devlog");
			if (input.lesson && memName) this.memoryWrite({
				name: memName,
				type: "feedback",
				description: input.lesson.rule.trim().split("\n")[0].slice(0, 160),
				body: `${input.lesson.rule.trim()}\n\n**Why:** ${input.lesson.why.trim()}\n\n**How to apply:** ${input.lesson.how.trim()}\n\n出处：[[${slug}]]`,
				session: input.session
			}, false);
			this.log("devlog/add", {
				slug,
				file,
				memory: memName
			}, input.session);
			this.renderIndex();
			this.renderMemoryIndex();
		});
		return {
			slug,
			file,
			line: this.indexLine(this.getDevlog(slug)),
			...memName ? { memory: memName } : {}
		};
	}
	devlogAmend(slug, line, session) {
		const r = this.getDevlog(slug);
		if (!r) throw new MemoryInputError(`没有 devlog ${slug}`);
		const text = (line ?? "").trim();
		if (!text || text.length > 600) throw new MemoryInputError("补记写一句（1–600 字）");
		const at = bjtStamp$1(this.clock());
		this.db.tx(() => {
			const cur = this.docs.read(r.file) ?? "";
			const sep = cur.includes("\n## 补记\n") ? "" : "\n## 补记\n\n";
			this.docs.write(r.file, `${cur.replace(/\n*$/, "\n")}${sep}- ${at}：${text}\n`, "devlog");
			this.db.run("INSERT INTO devlog_amends(slug, at, line) VALUES(?,?,?)", slug, at, text);
			this.log("devlog/amend", {
				slug,
				line: text
			}, session);
			this.renderIndex();
		});
		return {
			slug,
			line: text
		};
	}
	renderIndex() {
		const amends = this.db.all("SELECT slug, at, line FROM devlog_amends ORDER BY seq");
		const lines = [
			"# Dev Log Index",
			"",
			"由 vssaros-master 插件生成，只读。最新在前；回忆请用 devlog_recall（只匹配 tag 段）。",
			""
		];
		for (const r of this.listDevlog()) {
			lines.push(this.indexLine(r));
			for (const a of amends.filter((x) => x.slug === r.slug)) lines.push(`  - 补记（${a.at}）：${a.line}`);
		}
		this.docs.write("devlog/INDEX.md", lines.join("\n") + "\n", "index");
	}
	decisionAdd(input) {
		const decision = (input.decision ?? "").trim();
		const reasoning = (input.reasoning ?? "").trim();
		const ctx = (input.context_slug ?? "").trim();
		if (!decision || !reasoning) throw new MemoryInputError("decision 和 reasoning 都要写（一句话）");
		if (/[|\n]/.test(decision + reasoning)) throw new MemoryInputError("decision / reasoning 不能含「|」或换行（一行一条）");
		if (!this.getDevlog(ctx)) throw new MemoryInputError(`context_slug ${ctx} 不存在：长推理先写进 devlog，决策行指回它`);
		if (input.supersedes !== void 0 && !this.db.get("SELECT seq FROM decisions WHERE seq = ?", input.supersedes)) throw new MemoryInputError(`没有第 ${input.supersedes} 条决策`);
		const at = bjtIso$1(this.clock());
		const line = `[${at.slice(0, 10)}] DECISION: ${decision} | REASONING: ${reasoning} | CONTEXT: see devlog/${path.basename(this.getDevlog(ctx).file)}${input.supersedes ? ` | SUPERSEDES: #${input.supersedes}` : ""}`;
		const seq = this.db.tx(() => {
			const r = this.db.run("INSERT INTO decisions(at, decision, reasoning, context_slug, supersedes, line) VALUES(?,?,?,?,?,?)", at, decision, reasoning, ctx, input.supersedes ?? null, line);
			this.log("decision/add", {
				seq: Number(r.lastInsertRowid),
				line
			}, input.session);
			this.renderDecisions();
			return Number(r.lastInsertRowid);
		});
		return this.db.get("SELECT * FROM decisions WHERE seq = ?", seq);
	}
	renderDecisions() {
		const rows = this.db.all("SELECT * FROM decisions ORDER BY seq");
		const superseded = new Set(rows.map((r) => r.supersedes).filter((x) => x !== null));
		this.docs.write("decisions.md", [
			"# Decisions log",
			"",
			"由 vssaros-master 插件生成，只追加；被推翻的决策不改，新行用 SUPERSEDES 指向它。",
			"",
			...rows.map((r) => `${r.seq}. ${r.line}${superseded.has(r.seq) ? "（已被推翻）" : ""}`)
		].join("\n") + "\n", "decisions");
	}
	getMemory(name) {
		return this.db.get("SELECT * FROM memories WHERE name = ?", name);
	}
	listMemories() {
		return this.db.all("SELECT * FROM memories ORDER BY updated_at DESC, name");
	}
	memoryWrite(input, ownTx = true) {
		const name = (input.name ?? "").trim();
		if (!MEM_NAME.test(name)) throw new MemoryInputError("name 用小写英文/数字和连字符，例如 feedback-no-guess-time");
		if (!MEMORY_TYPES.includes(input.type)) throw new MemoryInputError(`type 只能是：${MEMORY_TYPES.join(" / ")}`);
		const description = (input.description ?? "").trim();
		if (!description || description.length > 200 || description.includes("\n")) throw new MemoryInputError("description 一行（1–200 字），用来决定回忆时相不相关");
		const body = (input.body ?? "").trim();
		if (!body) throw new MemoryInputError("body 不能为空");
		if ((input.type === "feedback" || input.type === "project") && !/\*\*Why:\*\*/.test(body)) throw new MemoryInputError("feedback / project 记忆要写 **Why:** 和 **How to apply:**");
		const links = [...new Set([...body.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1].trim()))];
		const file = `memory/${name}.md`;
		const at = bjtIso$1(this.clock());
		const run = () => {
			const old = this.getMemory(name);
			this.docs.write(file, [
				"---",
				`name: ${name}`,
				`description: ${description}`,
				"metadata:",
				`  type: ${input.type}`,
				"---",
				"",
				body,
				""
			].join("\n"), "memory");
			if (old) this.db.run("UPDATE memories SET type = ?, description = ?, links = ?, updated_at = ?, versions = versions + 1 WHERE name = ?", input.type, description, JSON.stringify(links), at, name);
			else this.db.run("INSERT INTO memories(name, type, description, file, links, created_at, updated_at) VALUES(?,?,?,?,?,?,?)", name, input.type, description, file, JSON.stringify(links), at, at);
			this.log(old ? "memory/update" : "memory/add", {
				name,
				type: input.type
			}, input.session);
			this.renderMemoryIndex();
			return {
				name,
				file,
				created: !old
			};
		};
		return ownTx ? this.db.tx(run) : run();
	}
	renderMemoryIndex() {
		this.docs.write("memory/MEMORY.md", [
			"# Memory Index",
			"",
			...this.listMemories().map((m) => `- [${m.name}](${path.basename(m.file)}) — ${m.type} · ${m.description}`)
		].join("\n") + "\n", "index");
	}
	memoryIndexText(max = 40) {
		return this.listMemories().slice(0, max).map((m) => `- ${m.name}（${m.type}）— ${m.description}`).join("\n");
	}
	/** 只匹配 tag 段（整行 grep 误报随索引增长暴涨）；files 按路径重合匹配。 */
	recall(q) {
		const term = (q.term ?? "").trim().toLowerCase();
		const files = (q.files ?? []).map(String);
		if (!term && !files.length) throw new MemoryInputError("term 和 files 至少给一个");
		const rows = this.listDevlog().filter((r) => term && J(r.tags).some((t) => t.toLowerCase().includes(term)) || files.length && files.some((f) => J(r.files_touched).some((g) => samePath(f, g))));
		const slugs = new Set(rows.map((r) => r.slug));
		const decisions = this.db.all("SELECT * FROM decisions ORDER BY seq").filter((d) => slugs.has(d.context_slug) || term && (d.decision + d.reasoning).toLowerCase().includes(term));
		const memories = this.listMemories().filter((m) => J(m.links).some((l) => slugs.has(l)) || term && (m.name + m.description).toLowerCase().includes(term));
		this.log("recall", {
			term,
			files,
			hits: rows.length
		}, q.session);
		return {
			devlog: rows.map((r) => `${this.indexLine(r)}  （${r.file}）`),
			decisions: decisions.map((d) => `#${d.seq} ${d.line}`),
			memories: memories.map((m) => `${m.name}（${m.type}）— ${m.description}  （${m.file}）`)
		};
	}
	memorySearch(term) {
		const t = (term ?? "").trim().toLowerCase();
		if (!t) throw new MemoryInputError("term 不能为空");
		return this.listMemories().filter((m) => (m.name + m.description + (this.docs.read(m.file) ?? "")).toLowerCase().includes(t)).map((m) => `${m.name}（${m.type}）— ${m.description}  （${m.file}）`);
	}
	prior(r, reason) {
		const decisions = this.db.all("SELECT * FROM decisions WHERE context_slug = ? ORDER BY seq", r.slug).map((d) => d.line);
		const memories = this.listMemories().filter((m) => J(m.links).includes(r.slug) || J(r.memories).includes(m.name)).map((m) => `${m.name} — ${m.description}`);
		return {
			slug: r.slug,
			line: this.indexLine(r),
			reason,
			decisions,
			memories
		};
	}
	/** 自动推送 ①：要改的文件以前碰过吗。 */
	relatedForFiles(paths, max = 5) {
		const out = [];
		for (const r of this.listDevlog()) {
			const hit = paths.find((p) => J(r.files_touched).some((g) => samePath(p, g)));
			if (hit) out.push(this.prior(r, `改的是 ${hit}`));
			if (out.length >= max) break;
		}
		return out;
	}
	/** 自动推送 ②：对话里出现的 tag / 任务 ID / 文件名。 */
	/** 标签权重（IDF + 停用表），按话题推送和跨任务关联共用。sessions：会话名，当标签时不算主题。 */
	tagWeights(sessions = /* @__PURE__ */ new Set()) {
		return tagWeights(this.listDevlog().map((r) => ({
			tags: J(r.tags),
			at_ms: r.at_ms
		})), this.clock(), sessions);
	}
	/** 跨任务关联候选（巡检用）。 */
	linkCandidates(opts) {
		return linkCandidates(this.listDevlog().map((r) => ({
			slug: r.slug,
			task: r.task,
			tags: J(r.tags),
			at_ms: r.at_ms
		})), this.tagWeights(opts.sessions), opts);
	}
	/** 某个任务最近一条 devlog 的时间（没有返回 0）。 */
	lastEntryMs(task) {
		let m = 0;
		for (const r of this.listDevlog()) if (entryTasks({
			slug: r.slug,
			task: r.task,
			tags: J(r.tags),
			at_ms: r.at_ms
		}).includes(task.toUpperCase())) m = Math.max(m, r.at_ms);
		return m;
	}
	/**
	* 按话题推送（G5-E ⑥ 降噪）：文字里出现了某条 devlog 的「具体标签」，按 IDF 加总打分，过门槛才推；
	* 泛用标签（停用表、太常见的、纯数字、任务号、会话名）不计分。文件名、任务号命中照旧直接算（各 3 分）。
	*/
	relatedForText(text, max = 5, sessions = /* @__PURE__ */ new Set()) {
		const t = (text ?? "").toLowerCase();
		if (!t.trim()) return [];
		const w = this.tagWeights(sessions);
		const scored = [];
		for (const r of this.listDevlog()) {
			const hits = [...new Set(J(r.tags).map((x) => x.toLowerCase()))].filter((x) => w.isTopic(x) && mentionsWord(t, x));
			let score = hits.reduce((a, x) => a + (w.idf.get(x) ?? 0), 0);
			const file = J(r.files_touched).map((f) => path.basename(f)).find((b) => b.length >= 5 && mentionsWord(t, b.toLowerCase()));
			const task = r.task && mentionsWord(t, r.task.toLowerCase()) ? r.task : void 0;
			if (file) score += 3;
			if (task) score += 3;
			if (score <= 0) continue;
			const why = [
				hits.length ? `提到了 tag${hits.map((x) => `「${x}」`).join("")}` : "",
				file ? `提到了文件 ${file}` : "",
				task ? `提到了任务 ${task}` : ""
			].filter(Boolean).join("、");
			scored.push({
				r,
				score,
				why: `${why}（权重 ${score.toFixed(1)}）`
			});
		}
		return scored.sort((a, b) => b.score - a.score).slice(0, max).map((x) => this.prior(x.r, x.why));
	}
	formatPriors(priors) {
		return priors.map((p) => [
			`- ${p.line}（${p.reason}）`,
			...p.decisions.map((d) => `  - 决策：${d}`),
			...p.memories.map((m) => `  - 记忆：${m}`)
		].join("\n")).join("\n");
	}
	/** 系统提示常驻小摘要：最近 N 条 + 高频 tag + 记忆索引（上限约 6KB）。 */
	residentSummary(opts = {}) {
		const rows = this.listDevlog();
		if (!rows.length && !this.listMemories().length) return "";
		const freq = /* @__PURE__ */ new Map();
		for (const r of this.db.all("SELECT tag, count(*) AS c FROM devlog_tags GROUP BY tag ORDER BY c DESC, tag LIMIT ?", opts.tags ?? 15)) freq.set(r.tag, r.c);
		const text = [
			"## 记忆层摘要（vssaros-master 自动注入；完整内容用 devlog_recall / memory_search 查）",
			rows.length ? `最近的 devlog：\n${rows.slice(0, opts.recent ?? 15).map((r) => `- [${bjtStamp$1(r.at_ms)}] ${r.slug} — ${r.hook.slice(0, 80)}`).join("\n")}` : "",
			freq.size ? `高频 tag：${[...freq].map(([t, c]) => `${t}(${c})`).join("、")}` : "",
			this.listMemories().length ? `记忆索引：\n${this.memoryIndexText()}` : ""
		].filter(Boolean).join("\n\n");
		const max = opts.maxChars ?? 6e3;
		return text.length > max ? text.slice(0, max - 20) + "\n…（截断）" : text;
	}
	check() {
		const problems = [];
		const fsFiles = /* @__PURE__ */ new Set();
		const dir = this.docs.abs("devlog");
		try {
			for (const f of fs.readdirSync(dir)) if (/^\d{4}-\d\d-\d\d-\d{4}-.+\.md$/.test(f)) fsFiles.add(`devlog/${f}`);
		} catch {}
		const rows = this.listDevlog();
		for (const r of rows) if (!fsFiles.has(r.file)) problems.push(`索引有、文件没有：${r.file}`);
		const known = new Set(rows.map((r) => r.file));
		for (const f of fsFiles) if (!known.has(f)) problems.push(`文件有、索引没有：${f}`);
		for (const m of this.listMemories()) if (this.docs.read(m.file) === void 0) problems.push(`记忆索引有、文件没有：${m.file}`);
		return {
			problems,
			drift: this.docs.verify()
		};
	}
};
// ../vssaros-master-devlog/src/tools.ts
/** 记忆层的模型工具（总管和执行会话都有）。时间一律由插件按北京时间填。 */
const S$1 = (description, extra = {}) => ({
	type: "string",
	description,
	...extra
});
const A = (description) => ({
	type: "array",
	items: { type: "string" },
	description
});
const schema$1 = (properties, required) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false
});
function obj$1(v) {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new MemoryInputError("参数必须是对象");
	return v;
}
const strs = (v) => Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : [];
function memoryTools(layer, ctx) {
	return [
		{
			name: "devlog_add",
			description: "写一条 devlog（一次请求一条；时间、文件名由插件定）。深度匹配改动分量：琐碎只写「改了什么」；实质写改了什么/为什么/坑与教训；基础性五段全写。改动碰到以前碰过的文件或 tag 时，必须在 related 里引用相关旧条目（先 devlog_recall 看前情），或在 no_related_reason 说明为什么无关。「以后绝不能再这么干」级的教训填 lesson，会同时写一条 feedback 记忆（记忆桥）。",
			parameters: schema$1({
				slug: S$1("2–8 个小写英文词的 kebab 摘要，如 g3-memory-layer"),
				hook: S$1("一句具体的话：点名产物、决策或坑"),
				tags: A("至少 3 个具体 tag：脚本名、层、工具、领域"),
				files_touched: A("改过或新建的每个路径（这一轮没改文件就留空，并写 no_files_reason）"),
				no_files_reason: S$1("没改文件时写为什么（比如：受阻，等用户批准）"),
				depth: S$1("琐碎 / 实质 / 基础性", { enum: [...DEPTHS] }),
				sections: {
					type: "object",
					description: `段落：${SECTIONS.join("、")}`,
					properties: Object.fromEntries(SECTIONS.map((k) => [k, { type: "string" }])),
					additionalProperties: false
				},
				related: A("相关的旧 devlog slug"),
				no_related_reason: S$1("碰到了旧地方但确实无关时，说明为什么"),
				lesson: {
					type: "object",
					description: "硬教训（可选）：写进 feedback 记忆",
					properties: {
						rule: { type: "string" },
						why: { type: "string" },
						how: { type: "string" }
					},
					required: [
						"rule",
						"why",
						"how"
					],
					additionalProperties: false
				},
				task: S$1("相关任务 ID（可选，默认取你当前在途的任务）")
			}, [
				"slug",
				"hook",
				"tags",
				"depth",
				"sections"
			]),
			run: async (a, caller) => {
				const x = obj$1(a);
				return layer.devlogAdd({
					slug: String(x.slug ?? ""),
					hook: String(x.hook ?? ""),
					tags: strs(x.tags),
					files_touched: strs(x.files_touched),
					no_files_reason: x.no_files_reason,
					depth: x.depth,
					sections: x.sections && typeof x.sections === "object" ? x.sections : {},
					related: strs(x.related),
					no_related_reason: x.no_related_reason,
					lesson: x.lesson,
					task: x.task ?? ctx.currentTask?.(caller),
					session: caller,
					turnKey: ctx.turnKey(caller)
				});
			}
		},
		{
			name: "devlog_amend",
			description: "给已有 devlog 条目追加一行补记（同一次请求的后续改动、事后发现）。",
			parameters: schema$1({
				slug: S$1("条目 slug"),
				line: S$1("补记内容，一句")
			}, ["slug", "line"]),
			run: async (a, caller) => {
				const x = obj$1(a);
				return layer.devlogAmend(String(x.slug ?? ""), String(x.line ?? ""), caller);
			}
		},
		{
			name: "devlog_recall",
			description: "回忆：按 tag（只匹配 tag 段）或文件路径查过去的 devlog、决策、相关记忆。动以前碰过的地方之前先查，并把过去的决策 / 坑摆出来。",
			parameters: schema$1({
				term: S$1("tag 关键词"),
				files: A("要动的文件路径")
			}, []),
			run: async (a, caller) => {
				const x = obj$1(a);
				return layer.recall({
					term: x.term,
					files: strs(x.files),
					session: caller
				});
			}
		},
		{
			name: "decision_add",
			description: "记一条长期决策（只追加；推翻旧决策时用 supersedes 指向它的编号，不改旧行）。长推理先写进 devlog，这里指回 context_slug。",
			parameters: schema$1({
				decision: S$1("决定了什么，一句"),
				reasoning: S$1("为什么，一句"),
				context_slug: S$1("长推理所在的 devlog slug"),
				supersedes: {
					type: "integer",
					description: "推翻的决策编号（可选）"
				}
			}, [
				"decision",
				"reasoning",
				"context_slug"
			]),
			run: async (a, caller) => {
				const x = obj$1(a);
				return layer.decisionAdd({
					decision: x.decision,
					reasoning: x.reasoning,
					context_slug: x.context_slug,
					supersedes: typeof x.supersedes === "number" ? x.supersedes : void 0,
					session: caller
				});
			}
		},
		{
			name: "memory_write",
			description: "写或更新一条记忆（user 用户是谁 / feedback 做事方式的纠正与确认 / project 进行中的事 / reference 外部资源）。一条记忆一件事；body 里用 [[名字]] 链接别的记忆或 devlog；feedback/project 要写 **Why:** 和 **How to apply:**。能随时查到的信息不要记。",
			parameters: schema$1({
				name: S$1("kebab 名字"),
				type: S$1("记忆类型", { enum: [...MEMORY_TYPES] }),
				description: S$1("一行摘要（回忆时据此判断相关性）"),
				body: S$1("正文")
			}, [
				"name",
				"type",
				"description",
				"body"
			]),
			run: async (a, caller) => {
				const x = obj$1(a);
				return layer.memoryWrite({
					name: x.name,
					type: x.type,
					description: x.description,
					body: x.body,
					session: caller
				});
			}
		},
		{
			name: "memory_search",
			description: "按关键词搜记忆（名字、摘要、正文）。",
			parameters: schema$1({ term: S$1("关键词") }, ["term"]),
			run: async (a) => ({ hits: layer.memorySearch(String(obj$1(a).term ?? "")) })
		}
	];
}
// src/store.ts
/**
* 总管状态库（node:sqlite，WAL，文件权限 0600）。
* 只有插件进程写；events / messages 两张表由触发器保证只能追加。
*/
/** 每个迁移只追加，不改旧的。 */
const MIGRATIONS = [
	`CREATE TABLE sessions(
     id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('master','exec')), title TEXT NOT NULL, cwd TEXT NOT NULL,
     handbook TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed')), created_at TEXT NOT NULL, closed_at TEXT);
   CREATE TABLE tasks(
     id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('light','heavy')), title TEXT NOT NULL, owner TEXT NOT NULL,
     state TEXT NOT NULL, gate TEXT, meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE events(
     seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, task TEXT, session TEXT, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
   CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
   CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
   CREATE TABLE messages(
     seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, at_ms INTEGER NOT NULL, key TEXT NOT NULL UNIQUE,
     from_id TEXT NOT NULL, to_id TEXT NOT NULL, task TEXT, mode TEXT NOT NULL, text TEXT NOT NULL);
   CREATE INDEX messages_pair ON messages(from_id, to_id, at_ms);
   CREATE TRIGGER messages_no_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'messages is append-only'); END;
   CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'messages is append-only'); END;
   CREATE TABLE deliveries(
     key TEXT PRIMARY KEY, to_id TEXT NOT NULL, from_id TEXT NOT NULL, mode TEXT NOT NULL, text TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
     state TEXT NOT NULL CHECK(state IN ('pending','delivered','error')), attempts INTEGER NOT NULL DEFAULT 0, next_at_ms INTEGER NOT NULL,
     last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE INDEX deliveries_due ON deliveries(state, next_at_ms);
   CREATE TABLE asks(
     id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]',
     state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','answered')), answer TEXT, created_at TEXT NOT NULL, answered_at TEXT);`,
	`CREATE TABLE turns(session TEXT PRIMARY KEY, started_ms INTEGER, last_report_ms INTEGER);
   CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
   CREATE TABLE heavy_jobs(
     id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, label TEXT NOT NULL, command TEXT NOT NULL, cwd TEXT NOT NULL, min_free_gb REAL NOT NULL,
     state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed')), exit_code INTEGER, log TEXT NOT NULL,
     created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT);`,
	`CREATE TABLE turn_attrib(session TEXT NOT NULL, turn INTEGER NOT NULL, task TEXT NOT NULL, layer INTEGER NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY(session, turn, task));
   CREATE INDEX turn_attrib_task ON turn_attrib(task);
   CREATE TABLE turn_text(session TEXT NOT NULL, turn INTEGER NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL, excerpt TEXT NOT NULL, PRIMARY KEY(session, turn));`,
	`CREATE TABLE gates(task TEXT NOT NULL, gate TEXT NOT NULL, title TEXT NOT NULL, produces TEXT NOT NULL DEFAULT '', ord INTEGER NOT NULL, defined_at TEXT NOT NULL, PRIMARY KEY(task, gate));
   ALTER TABLE asks ADD COLUMN code TEXT;
   UPDATE asks SET code = 'Q' || substr(created_at, 6, 2) || substr(created_at, 9, 2) || '-' ||
     (SELECT count(*) FROM asks a2 WHERE substr(a2.created_at, 1, 10) = substr(asks.created_at, 1, 10) AND a2.id <= asks.id);
   CREATE UNIQUE INDEX asks_code ON asks(code);`,
	`CREATE TABLE heavy_jobs_v5(
     id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, label TEXT NOT NULL, command TEXT NOT NULL, cwd TEXT NOT NULL, min_free_gb REAL NOT NULL,
     state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed','cancelled')), exit_code INTEGER, log TEXT NOT NULL,
     created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT);
   INSERT INTO heavy_jobs_v5(id, session, label, command, cwd, min_free_gb, state, exit_code, log, created_at, started_at, ended_at)
     SELECT id, session, label, command, cwd, min_free_gb, state, exit_code, log, created_at, started_at, ended_at FROM heavy_jobs;
   DROP TABLE heavy_jobs;
   ALTER TABLE heavy_jobs_v5 RENAME TO heavy_jobs;`,
	`CREATE TABLE reminders(
     id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT, at TEXT NOT NULL, at_ms INTEGER NOT NULL, text TEXT NOT NULL, created_by TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','cancelled')), created_at TEXT NOT NULL, done_at TEXT);
   CREATE INDEX reminders_due ON reminders(state, at_ms);`
];
/** 当前库结构版本（自检命令用它判断库和插件是否匹配）。 */
const SCHEMA_VERSION = MIGRATIONS.length;
var Store = class {
	file;
	db;
	/** opts.maxVersion 只给测试用：建一个停在旧版本的库（验证升级）。 */
	constructor(file, opts = {}) {
		this.file = file;
		fs.mkdirSync(path.dirname(file), {
			recursive: true,
			mode: 448
		});
		const fresh = !fs.existsSync(file);
		this.db = new DatabaseSync(file);
		if (fresh) fs.chmodSync(file, 384);
		this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
		const target = Math.min(opts.maxVersion ?? MIGRATIONS.length, MIGRATIONS.length);
		if (!fresh && this.version > 0 && this.version < target) {
			const bak = `${file}.pre-v${target}.bak`;
			if (!fs.existsSync(bak)) {
				this.db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
				fs.chmodSync(bak, 384);
			}
		}
		this.migrate(target);
	}
	get version() {
		return Number(this.db.prepare("PRAGMA user_version").get().user_version);
	}
	migrate(target = MIGRATIONS.length) {
		for (let v = this.version; v < target; v++) this.tx(() => {
			this.db.exec(MIGRATIONS[v]);
			this.db.exec(`PRAGMA user_version = ${v + 1}`);
		});
	}
	depth = 0;
	/** 同步事务：fn 抛错就回滚。可嵌套（内层用 SAVEPOINT）。fn 里不能 await。 */
	tx(fn) {
		const outer = this.depth === 0;
		const sp = `sp${this.depth}`;
		this.db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
		this.depth++;
		try {
			const out = fn();
			this.depth--;
			this.db.exec(outer ? "COMMIT" : `RELEASE ${sp}`);
			return out;
		} catch (error) {
			this.depth--;
			this.db.exec(outer ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
			throw error;
		}
	}
	close() {
		this.db.close();
	}
	getSession(id) {
		return this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
	}
	listSessions() {
		return this.db.prepare("SELECT * FROM sessions ORDER BY created_at, id").all();
	}
	upsertSession(row) {
		this.db.prepare(`INSERT INTO sessions(id, role, title, cwd, handbook, status, created_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, cwd = excluded.cwd, handbook = excluded.handbook, status = 'active', closed_at = NULL`).run(row.id, row.role, row.title, row.cwd, row.handbook, row.status ?? "active", row.created_at);
	}
	closeSession(id, at) {
		return Number(this.db.prepare(`UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'active'`).run(at, id).changes) > 0;
	}
	getTask(id) {
		return this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
	}
	listTasks() {
		return this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC, id").all();
	}
	insertTask(row) {
		this.db.prepare("INSERT INTO tasks(id, kind, title, owner, state, gate, meta, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(row.id, row.kind, row.title, row.owner, row.state, row.gate, row.meta, row.created_at, row.updated_at);
	}
	updateTask(id, patch, at) {
		const cur = this.getTask(id);
		if (!cur) throw new Error(`task not found: ${id}`);
		this.db.prepare("UPDATE tasks SET state = ?, gate = ?, owner = ?, updated_at = ? WHERE id = ?").run(patch.state ?? cur.state, patch.gate === void 0 ? cur.gate : patch.gate, patch.owner ?? cur.owner, at, id);
	}
	addEvent(e) {
		const r = this.db.prepare("INSERT INTO events(at, task, session, type, data) VALUES(?,?,?,?,?)").run(e.at, e.task ?? null, e.session ?? null, e.type, JSON.stringify(e.data ?? {}));
		return Number(r.lastInsertRowid);
	}
	events(filter = {}) {
		const where = [];
		const args = [];
		if (filter.task) {
			where.push("task = ?");
			args.push(filter.task);
		}
		if (filter.session) {
			where.push("session = ?");
			args.push(filter.session);
		}
		if (filter.type) {
			where.push("type = ?");
			args.push(filter.type);
		}
		if (filter.sinceSeq !== void 0) {
			where.push("seq > ?");
			args.push(filter.sinceSeq);
		}
		const sql = `SELECT * FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq ${filter.limit ? "DESC LIMIT " + Number(filter.limit) : ""}`;
		const rows = this.db.prepare(sql).all(...args);
		return filter.limit ? rows.reverse() : rows;
	}
	getMessage(key) {
		return this.db.prepare("SELECT * FROM messages WHERE key = ?").get(key);
	}
	insertMessage(m) {
		this.db.prepare("INSERT INTO messages(at, at_ms, key, from_id, to_id, task, mode, text) VALUES(?,?,?,?,?,?,?,?)").run(m.at, m.at_ms, m.key, m.from_id, m.to_id, m.task, m.mode, m.text);
	}
	countMessages(from, to, sinceMs) {
		return Number(this.db.prepare("SELECT count(*) AS c FROM messages WHERE from_id = ? AND to_id = ? AND at_ms > ?").get(from, to, sinceMs).c);
	}
	recentMessages(limit = 50) {
		return this.db.prepare("SELECT * FROM messages ORDER BY seq DESC LIMIT ?").all(limit).reverse();
	}
	insertDelivery(d) {
		this.db.prepare(`INSERT INTO deliveries(key, to_id, from_id, mode, text, summary, state, attempts, next_at_ms, last_error, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(d.key, d.to_id, d.from_id, d.mode, d.text, d.summary, d.state, d.attempts, d.next_at_ms, d.last_error, d.created_at, d.updated_at);
	}
	getDelivery(key) {
		return this.db.prepare("SELECT * FROM deliveries WHERE key = ?").get(key);
	}
	dueDeliveries(nowMs) {
		return this.db.prepare(`SELECT * FROM deliveries WHERE state = 'pending' AND next_at_ms <= ? ORDER BY rowid`).all(nowMs);
	}
	deliveriesByState(state) {
		return this.db.prepare("SELECT * FROM deliveries WHERE state = ? ORDER BY rowid").all(state);
	}
	markDelivery(key, patch, at) {
		this.db.prepare("UPDATE deliveries SET state = ?, attempts = ?, next_at_ms = ?, last_error = ?, updated_at = ? WHERE key = ?").run(patch.state, patch.attempts, patch.next_at_ms, patch.last_error, at, key);
	}
	getTurn(session) {
		return this.db.prepare("SELECT * FROM turns WHERE session = ?").get(session);
	}
	listTurns() {
		return this.db.prepare("SELECT * FROM turns").all();
	}
	setTurnStart(session, ms) {
		this.db.prepare("INSERT INTO turns(session, started_ms) VALUES(?,?) ON CONFLICT(session) DO UPDATE SET started_ms = excluded.started_ms").run(session, ms);
	}
	setLastReport(session, ms) {
		this.db.prepare("INSERT INTO turns(session, last_report_ms) VALUES(?,?) ON CONFLICT(session) DO UPDATE SET last_report_ms = excluded.last_report_ms").run(session, ms);
	}
	getMeta(k) {
		return this.db.prepare("SELECT v FROM meta WHERE k = ?").get(k)?.v;
	}
	setMeta(k, v) {
		this.db.prepare("INSERT INTO meta(k, v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
	}
	/** G11-3 Focus：meta 里 `focus:<任务>` = 置顶时间（ISO）；取消就删掉这一行。 */
	setFocus(task, at) {
		if (at) this.setMeta(`focus:${task}`, at);
		else this.db.prepare("DELETE FROM meta WHERE k = ?").run(`focus:${task}`);
	}
	/** G14 ⑨：按前缀存的任务标记（hide: / archive: / restore:），值是北京时间 ISO。 */
	setMark(prefix, task, at) {
		if (at) this.setMeta(`${prefix}${task}`, at);
		else this.db.prepare("DELETE FROM meta WHERE k = ?").run(`${prefix}${task}`);
	}
	markMap(prefix) {
		const rows = this.db.prepare("SELECT k, v FROM meta WHERE k LIKE ?").all(`${prefix}%`);
		return new Map(rows.map((r) => [r.k.slice(prefix.length), r.v]));
	}
	focusMap() {
		const rows = this.db.prepare("SELECT k, v FROM meta WHERE k LIKE 'focus:%'").all();
		return new Map(rows.map((r) => [r.k.slice(6), r.v]));
	}
	addHeavyJob(j) {
		return Number(this.db.prepare(`INSERT INTO heavy_jobs(session, label, command, cwd, min_free_gb, state, log, created_at) VALUES(?,?,?,?,?,'queued',?,?)`).run(j.session, j.label, j.command, j.cwd, j.min_free_gb, j.log, j.created_at).lastInsertRowid);
	}
	heavyJob(id) {
		return this.db.prepare("SELECT * FROM heavy_jobs WHERE id = ?").get(id);
	}
	heavyJobs(state) {
		return state ? this.db.prepare("SELECT * FROM heavy_jobs WHERE state = ? ORDER BY id").all(state) : this.db.prepare("SELECT * FROM heavy_jobs ORDER BY id").all();
	}
	updateHeavyJob(id, patch) {
		const cur = this.db.prepare("SELECT * FROM heavy_jobs WHERE id = ?").get(id);
		this.db.prepare("UPDATE heavy_jobs SET state = ?, exit_code = ?, started_at = ?, ended_at = ? WHERE id = ?").run(patch.state, patch.exit_code ?? cur.exit_code, patch.started_at ?? cur.started_at, patch.ended_at ?? cur.ended_at, id);
	}
	addReminder(r) {
		return Number(this.db.prepare("INSERT INTO reminders(task, at, at_ms, text, created_by, created_at) VALUES(?,?,?,?,?,?)").run(r.task, r.at, r.at_ms, r.text, r.created_by, r.created_at).lastInsertRowid);
	}
	reminders(state) {
		return state ? this.db.prepare("SELECT * FROM reminders WHERE state = ? ORDER BY at_ms, id").all(state) : this.db.prepare("SELECT * FROM reminders ORDER BY id").all();
	}
	getReminder(id) {
		return this.db.prepare("SELECT * FROM reminders WHERE id = ?").get(id);
	}
	setReminderState(id, state, at) {
		this.db.prepare("UPDATE reminders SET state = ?, done_at = ? WHERE id = ?").run(state, at, id);
	}
	addAsk(a) {
		return this.tx(() => {
			const day = a.at.slice(0, 10);
			const n = Number(this.db.prepare("SELECT count(*) AS c FROM asks WHERE substr(created_at, 1, 10) = ?").get(day).c) + 1;
			const code = `Q${a.at.slice(5, 7)}${a.at.slice(8, 10)}-${n}`;
			return Number(this.db.prepare("INSERT INTO asks(task, question, options, created_at, code) VALUES(?,?,?,?,?)").run(a.task, a.question, JSON.stringify(a.options), a.at, code).lastInsertRowid);
		});
	}
	askByCode(code) {
		return this.db.prepare("SELECT * FROM asks WHERE code = ?").get(code);
	}
	setGates(task, gates, at) {
		this.tx(() => {
			this.db.prepare("DELETE FROM gates WHERE task = ?").run(task);
			gates.forEach((g, i) => this.db.prepare("INSERT INTO gates(task, gate, title, produces, ord, defined_at) VALUES(?,?,?,?,?,?)").run(task, g.gate, g.title, g.produces, i, at));
		});
	}
	gatesFor(task) {
		return this.db.prepare("SELECT * FROM gates WHERE task = ? ORDER BY ord").all(task);
	}
	gateDef(task, gate) {
		return this.db.prepare("SELECT * FROM gates WHERE task = ? AND gate = ?").get(task, gate);
	}
	findAskByCode(code) {
		return this.db.prepare("SELECT * FROM asks WHERE code = ?").get(code);
	}
	getAsk(id) {
		return this.db.prepare("SELECT * FROM asks WHERE id = ?").get(id);
	}
	answerAsk(id, answer, at) {
		return Number(this.db.prepare(`UPDATE asks SET state = 'answered', answer = ?, answered_at = ? WHERE id = ? AND state = 'open'`).run(answer, at, id).changes) > 0;
	}
	asksFor(task) {
		return this.db.prepare("SELECT * FROM asks WHERE task = ? ORDER BY id").all(task);
	}
	messagesFor(task) {
		return task === null ? this.db.prepare(`SELECT * FROM messages WHERE task IS NULL AND (from_id = 'user' OR to_id = 'user') ORDER BY seq`).all() : this.db.prepare("SELECT * FROM messages WHERE task = ? ORDER BY seq").all(task);
	}
	/** 记一条归属；同一轮同一任务只往更强（层级更小）的改。 */
	addAttrib(r) {
		this.db.prepare(`INSERT INTO turn_attrib(session, turn, task, layer, reason, at, at_ms) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(session, turn, task) DO UPDATE SET layer = excluded.layer, reason = excluded.reason, at = excluded.at, at_ms = excluded.at_ms WHERE excluded.layer < turn_attrib.layer`).run(r.session, r.turn, r.task, r.layer, r.reason, r.at, r.at_ms);
	}
	attribsFor(session) {
		return this.db.prepare("SELECT * FROM turn_attrib WHERE session = ? ORDER BY turn, layer").all(session);
	}
	/** 某任务涉及的所有轮次（含这些轮次里别的任务的行，好判断谁是主任务）。 */
	attribsTouching(task) {
		return this.db.prepare(`SELECT a.* FROM turn_attrib a JOIN (SELECT DISTINCT session, turn FROM turn_attrib WHERE task = ?) t ON a.session = t.session AND a.turn = t.turn ORDER BY a.at_ms, a.layer`).all(task);
	}
	setTurnText(r) {
		this.db.prepare("INSERT OR IGNORE INTO turn_text(session, turn, at, at_ms, excerpt) VALUES(?,?,?,?,?)").run(r.session, r.turn, r.at, r.at_ms, r.excerpt);
	}
	turnText(session, turn) {
		return this.db.prepare("SELECT * FROM turn_text WHERE session = ? AND turn = ?").get(session, turn);
	}
	toUserMessages(limit) {
		return this.db.prepare(`SELECT * FROM messages WHERE to_id = 'user' ORDER BY seq DESC LIMIT ?`).all(limit).reverse();
	}
	openAsks() {
		return this.db.prepare(`SELECT * FROM asks WHERE state = 'open' ORDER BY id`).all();
	}
};
// src/time.ts
const systemClock = () => Date.now();
const BJT_OFFSET_MS = 288e5;
function parts(ms) {
	const d = new Date(ms + BJT_OFFSET_MS);
	const p = (n, w = 2) => String(n).padStart(w, "0");
	return {
		y: d.getUTCFullYear(),
		mo: p(d.getUTCMonth() + 1),
		d: p(d.getUTCDate()),
		h: p(d.getUTCHours()),
		mi: p(d.getUTCMinutes()),
		s: p(d.getUTCSeconds())
	};
}
/** `YYYY-MM-DD HHMM`（状态行、devlog 用的格式）。 */
function bjtStamp(ms) {
	const x = parts(ms);
	return `${x.y}-${x.mo}-${x.d} ${x.h}${x.mi}`;
}
/** ISO 8601，带 +08:00。 */
function bjtIso(ms) {
	const x = parts(ms);
	return `${x.y}-${x.mo}-${x.d}T${x.h}:${x.mi}:${x.s}+08:00`;
}
// src/delivery.ts
const SOURCE_KIND = "vssaros-master";
const DEFAULT_DELIVERY_OPTIONS = {
	ratePerMinute: 6,
	maxBytes: 16384,
	maxAttempts: 3,
	backoffMs: 2e3
};
var DeliveryError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
	}
};
const messageIdOf = (key) => `${SOURCE_KIND}:${key}`;
/** 模型看不到 message.source，所以「谁发的」必须写进正文第一行。 */
function headerOf(input, ms) {
	const parts = [
		`vssaros-master 消息`,
		`来自 ${input.from}`,
		`发给 ${input.to}`
	];
	if (input.task) parts.push(input.task);
	if (input.label) parts.push(input.label);
	parts.push(bjtStamp(ms));
	return `[${parts.join(" · ")}]（消息键 ${input.key}）`;
}
var Delivery = class {
	store;
	port;
	clock;
	pumping;
	again = false;
	opts;
	constructor(store, port, clock, opts = {}) {
		this.store = store;
		this.port = port;
		this.clock = clock;
		this.opts = {
			...DEFAULT_DELIVERY_OPTIONS,
			...opts
		};
	}
	enqueue(input) {
		if (!input.text.trim()) throw new DeliveryError("empty", "消息正文为空");
		const now = this.clock();
		const full = `${headerOf(input, now)}\n${input.text}`;
		const bytes = Buffer.byteLength(full, "utf8");
		if (bytes > this.opts.maxBytes) throw new DeliveryError("too_large", `消息 ${bytes} 字节，超过上限 ${this.opts.maxBytes}；长内容写进文件，消息里只放路径`);
		return this.store.tx(() => {
			if (this.store.getMessage(input.key)) return {
				status: "duplicate",
				key: input.key
			};
			const recent = this.store.countMessages(input.from, input.to, now - 6e4);
			if (recent >= this.opts.ratePerMinute) throw new DeliveryError("rate_limited", `${input.from} → ${input.to} 一分钟内已发 ${recent} 条，达到上限 ${this.opts.ratePerMinute}；稍后再发或合并成一条`);
			const at = bjtIso(now);
			this.store.insertMessage({
				at,
				at_ms: now,
				key: input.key,
				from_id: input.from,
				to_id: input.to,
				task: input.task ?? null,
				mode: input.mode,
				text: full
			});
			this.store.insertDelivery({
				key: input.key,
				to_id: input.to,
				from_id: input.from,
				mode: input.mode,
				text: full,
				summary: input.summary ?? firstLine(input.text),
				state: "pending",
				attempts: 0,
				next_at_ms: now,
				last_error: null,
				created_at: at,
				updated_at: at
			});
			this.store.addEvent({
				at,
				task: input.task ?? null,
				session: input.to,
				type: "message/queued",
				data: {
					key: input.key,
					from: input.from,
					to: input.to,
					mode: input.mode
				}
			});
			return {
				status: "queued",
				key: input.key
			};
		});
	}
	/** 投递所有到期的待投消息；重入时合并成再跑一遍。 */
	pump() {
		if (this.pumping) {
			this.again = true;
			return this.pumping;
		}
		this.pumping = (async () => {
			try {
				do {
					this.again = false;
					await this.pumpOnce();
				} while (this.again);
			} finally {
				this.pumping = void 0;
			}
		})();
		return this.pumping;
	}
	async pumpOnce() {
		for (const d of this.store.dueDeliveries(this.clock())) await this.attempt(d);
	}
	async attempt(d) {
		const attempts = d.attempts + 1;
		try {
			const result = await this.port.deliver({
				to: d.to_id,
				messageId: messageIdOf(d.key),
				text: d.text,
				mode: d.mode,
				summary: d.summary
			});
			const now = this.clock();
			const at = bjtIso(now);
			this.store.tx(() => {
				this.store.markDelivery(d.key, {
					state: "delivered",
					attempts,
					next_at_ms: now,
					last_error: null
				}, at);
				this.store.addEvent({
					at,
					session: d.to_id,
					type: "message/delivered",
					data: {
						key: d.key,
						attempts,
						already: result === "already"
					}
				});
			});
		} catch (error) {
			const now = this.clock();
			const at = bjtIso(now);
			const message = error instanceof Error ? error.message : String(error);
			const failed = attempts >= this.opts.maxAttempts;
			this.store.tx(() => {
				this.store.markDelivery(d.key, {
					state: failed ? "error" : "pending",
					attempts,
					next_at_ms: now + this.opts.backoffMs * 2 ** (attempts - 1),
					last_error: message
				}, at);
				this.store.addEvent({
					at,
					session: d.to_id,
					type: failed ? "message/error" : "message/retry",
					data: {
						key: d.key,
						attempts,
						error: message
					}
				});
			});
		}
	}
};
function firstLine(text) {
	return (text.split("\n").find((l) => l.trim()) ?? "").slice(0, 80);
}
// src/platform.ts
/**
* G16：给模型看的文字里跟平台有关的词。DSH 在 Windows 上给的命令行工具是 pwsh，Mac / Linux 上是 bash（dsh-base 的 cordis.patch.yml 按平台开关）。
* 非 Windows 上和以前逐字一样。
*/
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
/** 命令行工具名。 */
const SHELL_TOOL = WIN ? "pwsh" : "bash";
/** 「看内存用插件的工具，不要自己读」那半句（vm_stat 只有 macOS 有；Linux / Windows 写通用的）。 */
const MEM_SELF_READ = MAC ? "不要自己读 vm_stat 的 free 页（口径不一样，会读成只剩一百多 MB）" : "不要自己读系统的内存数（口径不一样）";
// src/claims.ts
/**
* G6-4 软认领：派活时写明这件任务要改的文件 / 目录（项目制下用）。
* - 同一项目里两个成员的有效认领不能重叠（一个是另一个的上级目录也算），重叠要总管写理由；
* - 成员 write / edit、bash 里能看出的写目标，落在别的成员的有效认领里 ⇒ 拦下，告诉它是谁认领的；
* - 有效 = 任务没完成、负责的成员没关闭。任务完成或成员关闭，认领就自动失效。
* bash 跑脚本写文件（python / node 脚本里写）看不出来，只能靠守则；这是「软」认领。
*/
function under(file, dir) {
	const rel = path.relative(dir, file);
	return rel === "" || !rel.startsWith("..") && !path.isAbsolute(rel);
}
/** 两个认领路径重叠：相同，或一个在另一个下面。 */
const overlaps = (a, b) => under(a, b) || under(b, a);
/** 派活参数里的 claims → 绝对路径（相对路径按项目根解析；必须在项目根里面、不能是项目根本身、不能是 .vssaros-master/ 状态目录）。 */
function normClaims(raw, root) {
	if (raw === void 0 || raw === null) return [];
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,，、\n]/) : null;
	if (!list) throw new Error("claims 要写成路径列表，比如 [\"src/panel/\", \"docs/a.md\"]");
	const out = [];
	for (const x of list) {
		if (typeof x !== "string") throw new Error("claims 里每一项都要是路径字符串");
		const t = x.trim();
		if (!t) continue;
		const abs = path.resolve(root, t).replace(/\/+$/, "");
		if (!under(abs, root)) throw new Error(`认领只能是项目根 ${root} 里面的文件或目录：${t}`);
		if (abs === root || process.platform === "win32" && path.relative(root, abs) === "") throw new Error("不能认领整个项目根（写具体的目录或文件）");
		if (under(abs, path.join(root, ".vssaros-master")) && !under(abs, path.join(root, ".vssaros-master", "out"))) throw new Error(".vssaros-master/ 是总管状态目录，不能认领（产物目录 .vssaros-master/out/ 可以）");
		if (!out.includes(abs)) out.push(abs);
	}
	if (out.length > 20) throw new Error("一次最多认领 20 个路径（认领上级目录就行）");
	return out;
}
/** 新认领和别人有效认领的重叠：[新路径, 别人的认领] 列表。 */
function conflictsWith(paths, owner, task, active) {
	const out = [];
	for (const c of active) {
		if (c.owner === owner || c.task === task) continue;
		for (const p of paths) for (const q of c.paths) if (overlaps(p, q)) out.push({
			path: p,
			claim: c,
			other: q
		});
	}
	return out;
}
/** 要写的文件落在别的成员的有效认领里 ⇒ 那条认领（和命中的路径）。 */
function claimHit(target, caller, active) {
	for (const c of active) {
		if (c.owner === caller) continue;
		const p = c.paths.find((q) => under(target, q));
		if (p) return {
			claim: c,
			path: p
		};
	}
}
const rel = (root, p) => {
	const r = path.relative(root, p);
	return r && !r.startsWith("..") ? r : p;
};
function denyText(target, hit, root) {
	return `[vssaros-master 认领] ${rel(root, target)} 在 ${hit.claim.task} 的认领范围里（负责的是 ${hit.claim.owner}，认领了 ${rel(root, hit.path)}）。不要改，也不要换个写法（${SHELL_TOOL} / 脚本）绕过去：用 master_report(state=受阻) 告诉总管你要改哪个文件、为什么，由总管协调。`;
}
/** 宿主文件工具的冲突报错（乐观锁）：FS_STALE_VERSION（别人改过）/ FS_NOT_OBSERVED（没读过就改）。 */
function fsConflict(text) {
	if (/FS_STALE_VERSION|changed since it was read|file no longer exists/.test(text)) return "stale";
	if (/FS_NOT_OBSERVED|without reading it first|requires reading/.test(text)) return "unread";
}
const CONFLICT_HINT = {
	stale: `[vssaros-master 提示] 这个文件在你读过以后被改过了（可能是同一项目里的另一个成员）。你的修改没有写进去。先用 read 重读，把你要做的改动放到新内容上再改；不要用 ${SHELL_TOOL} 直接覆盖，那样会把别人的改动冲掉。改的是别人认领的文件就先找总管。`,
	unread: "[vssaros-master 提示] 宿主要求先读再改：先用 read 读这个文件，再在读到的内容上改。文件已经存在，说明可能是别人刚建的，读完确认不会覆盖别人的内容再写。"
};
// src/pause.ts
const KEY = "paused";
function pausedInfo(store) {
	const v = store.getMeta(KEY);
	if (!v) return void 0;
	try {
		const o = JSON.parse(v);
		return o && typeof o.at === "string" ? o : void 0;
	} catch {
		return;
	}
}
function setPaused(store, info) {
	store.setMeta(KEY, info ? JSON.stringify(info) : "");
}
// src/core.ts
/**
* 总管业务核心：花名册、按角色的工具、派活 / 回报 / 验收、空闲没回报的兜底。
* 不直接碰 DSH：DSH 的会话操作经 SessionPort，投递经 Delivery。便于在单测里用假实现。
*/
/**
* G7 ①：闸门字段归一成编号。成员常把标题一起写进 gate（「G1 — 写清单」），状态没错，但数据里同一个闸门成了两种写法。
* 认 G 后面的编号（G1、G6-1、G6a、G4b），后面的标题去掉；不是 G 开头的原样（去首尾空白）。
*/
function normGate(g) {
	const t = g?.trim();
	if (!t) return void 0;
	const m = t.match(/^[Gg](\d+)(-\d+)?([a-zA-Z])?(?=$|[^0-9A-Za-z])/);
	return m ? `G${m[1]}${m[2] ?? ""}${(m[3] ?? "").toLowerCase()}` : t;
}
const SYSTEM_ID = "vssaros-master";
const REPORT_STATES = [
	"进展",
	"等待",
	"受阻",
	"失败",
	"就绪",
	"完成"
];
const ACTIVE_TASK_STATES = /* @__PURE__ */ new Set([
	"进行中",
	"打回",
	"等待"
]);
/** 终态：总管验收 final（或以后的取消）之后，执行会话的任何回报都不能再改任务状态（状态机单向）。 */
const TERMINAL_TASK_STATES = /* @__PURE__ */ new Set(["完成", "取消"]);
/** G14 ④：压缩后提醒里「现状」一段的上限（字），超了截断、给全文路径。 */
const COMPACT_BRIEF_MAX = 3e3;
/** G14 ⑥：成员回报正文投给总管的上限（字）；全文照存事件和任务书（照 Claude Code T010 回报 ≤1,200 字，DSH 放宽到 1,500）。 */
/** G14 ⑩：叫法规则（照 Claude Code 看板 T020 task_view.validate）。返回去掉首尾空白的叫法，'' = 恢复原标题；不合规抛 ToolInputError。 */
function validateAlias(raw, others) {
	const a = raw.trim();
	if (!a) return "";
	if (/[\n\r\u0000-\u001f]/.test(a)) throw new ToolInputError("叫法不能有换行");
	const len = [...a].length;
	if (len < 4 || len > 20) throw new ToolInputError(`叫法要 4–20 个字（现在 ${len} 个）`);
	if (/[`*_#\[\]()|<>~\\@]/.test(a)) throw new ToolInputError("叫法里不能有 ` * _ # [ ] ( ) | < > ~ \\ @ 这些符号（括号用全角「（）」）");
	if (/T\d{3,}|L\d{4}-\d+|Q\d{4}-\d+/i.test(a.normalize("NFKC"))) throw new ToolInputError("叫法里不能含任务 / 等你定编号");
	const n = (x) => x.normalize("NFKC").toLowerCase();
	for (const o of others) {
		if (n(o) === n(a)) throw new ToolInputError(`和别的任务的叫法「${o}」重名了`);
		if (n(o).includes(n(a)) || n(a).includes(n(o))) throw new ToolInputError(`和别的任务的叫法「${o}」互为子串，容易认错`);
	}
	return a;
}
/** G14 ⑧：总管被叫醒后只调这些 = 白叫醒（看了一眼就结束） */
const WAKE_READONLY_TOOLS = /* @__PURE__ */ new Set([
	"master_patrol",
	"master_sessions",
	"master_reminders",
	"heavy_status",
	"devlog_recall",
	"memory_search"
]);
const REPORT_BODY_MAX = 1500;
const clipBody = (body) => body.length > 1500 ? `${body.slice(0, REPORT_BODY_MAX)}…\n（正文 ${body.length} 字，这里截断到前 ${REPORT_BODY_MAX} 字；全文在看板这件任务的时间线和任务书「执行回报」里）` : body;
var ToolInputError = class extends Error {};
const HANDBOOK_SECTIONS = [
	"标准做法",
	"坑",
	"工具与素材",
	"用户偏好与否决过的做法",
	"还没想清楚的",
	"做过的任务"
];
const SPEC_SECTIONS = [
	"目标",
	"要读的",
	"交付物",
	"验收标准",
	"红线"
];
/** v0.4.0：把 task_spec_write 的四个可选计划字段折成 SpecMeta.plan（权威在 meta，不从 Markdown 读回）。 */
function parsePlan(a) {
	const depRaw = a.depends_on;
	const deps = Array.isArray(depRaw) ? depRaw.map((x) => String(x).trim()).filter((x) => /^T\d{3,}$/.test(x)) : String(depRaw ?? "").split(/[,，\s]+/).map((x) => x.trim()).filter((x) => /^T\d{3,}$/.test(x));
	const layer = str(a, "layer", { max: 40 });
	const budget = str(a, "budget", { max: 40 });
	const oracle = str(a, "oracle", { max: 200 });
	if (!deps.length && !layer && !budget && !oracle) return void 0;
	return {
		depends_on: [...new Set(deps)],
		layer: layer ?? "",
		...budget ? { budget } : {},
		...oracle ? { oracle } : {}
	};
}
/** 结构化验收条目：编号唯一、必填 text；缺 id 时按 A1..An 补齐。 */
function parseAcceptance(raw) {
	if (!Array.isArray(raw)) return [];
	const seen = new Set();
	const out = [];
	for (const item of raw.slice(0, 50)) {
		if (!item || typeof item !== "object") continue;
		const text = String(item.text ?? "").trim().slice(0, 500);
		if (!text) continue;
		let id = String(item.id ?? "").trim().slice(0, 16) || `A${out.length + 1}`;
		while (seen.has(id)) id = `${id}x`;
		seen.add(id);
		const how = String(item.how ?? "").trim().slice(0, 500);
		out.push({ id, text, ...how ? { how } : {} });
	}
	return out;
}
/** 正文 / 回报里以 # 开头的行加转义：渲染出来的任务书里只有插件写的那几个标题是真标题。 */
function escapeHeadings(text) {
	return text.replace(/^(\s*)(#{1,6}\s)/gm, "$1\\$2");
}
const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 12);
function obj(v) {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new ToolInputError("参数必须是对象");
	return v;
}
function str(a, key, opt = {}) {
	const v = a[key];
	if (v === void 0 || v === null || v === "") {
		if (opt.required) throw new ToolInputError(`缺少参数 ${key}`);
		return;
	}
	if (typeof v !== "string") throw new ToolInputError(`参数 ${key} 必须是字符串`);
	const t = v.trim();
	if (opt.required && !t) throw new ToolInputError(`参数 ${key} 不能为空`);
	if (opt.max && t.length > opt.max) throw new ToolInputError(`参数 ${key} 太长（${t.length} > ${opt.max}）`);
	if (opt.pattern && !opt.pattern.test(t)) throw new ToolInputError(`参数 ${key} 格式不对：${opt.hint ?? opt.pattern}`);
	return t;
}
const S = (description, extra = {}) => ({
	type: "string",
	description,
	...extra
});
const schema = (properties, required) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false
});
const botRequirementFields = ["skills", "capabilities", "tools"];
function parseBotRequirements(value) {
	if (value === undefined) return;
	const raw = obj(value);
	if (Object.keys(raw).some(key => !botRequirementFields.includes(key))) throw new ToolInputError("botRequirements 仅支持 skills、capabilities、tools");
	const ids = (key) => {
		if (raw[key] === undefined) return [];
		if (!Array.isArray(raw[key]) || raw[key].length > 32 || raw[key].some(id => typeof id !== "string" || !id.trim() || id.trim().length > 128)) throw new ToolInputError(`botRequirements.${key} 必须是最多 32 个非空 ID 的数组`);
		return [...new Set(raw[key].map(id => id.trim()))].sort();
	};
	const requirements = { skills: ids("skills"), capabilities: ids("capabilities"), tools: ids("tools") };
	if (!requirements.skills.length && !requirements.capabilities.length) throw new ToolInputError("自动选 Bot 至少需要一个 skills 或 capabilities ID");
	if (!requirements.tools.length) throw new ToolInputError("自动选 Bot 必须声明所有所需工具（可只填 master_report）");
	const unsupported = requirements.tools.filter(name => !managedBotToolKind(name));
	if (unsupported.length) throw new ToolInputError(`受管 Bot 不支持工具：${unsupported.join("、")}；未派活，请按需另派普通成员`);
	return { ...requirements, write: requirements.tools.some(name => managedBotToolKind(name) === "write") };
}
function matchesBotRequirements(bot, requirements) {
	return ["skills", "capabilities"].every(key =>
		requirements[key].every(id => Array.isArray(bot[key]) && bot[key].includes(id)));
}
const TASK_ID = /^(T\d{3,}|L\d{4}-\d+)$/;
/** 闸门编号：G1、G6a、G6-1。 */
const GATE_ID = /^G\d+(?:[a-z]|-\d+)?$/;
/** task_spec_write 的 gates 参数：至少一个；编号不重复；标题 1–20 字（按字符数，不按字节）；产物可空。 */
function parseGates(v) {
	if (!Array.isArray(v) || !v.length) throw new ToolInputError("gates 至少写一个闸门：[{ id: \"G1\", title: \"≤20 字短标题\", produces: \"产物路径或说明\" }]");
	const seen = /* @__PURE__ */ new Set();
	return v.map((x, i) => {
		const o = x && typeof x === "object" ? x : {};
		const gate = String(o.id ?? "").trim(), title = String(o.title ?? "").replace(/\s+/g, " ").trim(), produces = String(o.produces ?? "").trim();
		if (!GATE_ID.test(gate)) throw new ToolInputError(`gates[${i}].id 要像 G1、G6a、G6-1：${JSON.stringify(gate)}`);
		if (seen.has(gate)) throw new ToolInputError(`闸门 ${gate} 重复了`);
		seen.add(gate);
		const n = Array.from(title).length;
		if (!n) throw new ToolInputError(`闸门 ${gate} 要有标题`);
		if (n > 20) throw new ToolInputError(`闸门 ${gate} 的标题 ${n} 个字，超过 20 字，写短一点（只写这一闸门做什么，像「数据层」「开张与团队」）：${title}`);
		if (produces.length > 300) throw new ToolInputError(`闸门 ${gate} 的产物写得太长（>300 字），只写路径或一句话`);
		return {
			gate,
			title,
			produces
		};
	});
}
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
var Core = class {
	store;
	delivery;
	port;
	clock;
	opts;
	/** 这个项目的总管会话 ID。 */
	get masterId() {
		return this.opts.masterId ?? "master";
	}
	/** 成员会话 ID 前缀。 */
	get memberPrefix() {
		return this.opts.memberPrefix ?? "exec-";
	}
	timers = /* @__PURE__ */ new Set();
	dispatchTail = Promise.resolve();
	timer;
	constructor(store, delivery, port, clock, opts) {
		this.store = store;
		this.delivery = delivery;
		this.port = port;
		this.clock = clock;
		this.opts = opts;
		this.timer = opts.timer ?? ((fn, ms) => {
			const t = setTimeout(fn, ms);
			t.unref?.();
			return () => clearTimeout(t);
		});
	}
	dispose() {
		for (const cancel of this.timers) cancel();
		this.timers.clear();
	}
	get mem() {
		return this.opts.mem;
	}
	roleOf(sessionId) {
		const row = this.store.getSession(sessionId);
		return row && row.status === "active" ? row.role : void 0;
	}
	/** 插件启动时确保总管会话在花名册里、在 DSH 里存在。 */
	async ensureMaster(cwd) {
		fs.mkdirSync(cwd, { recursive: true });
		const now = this.clock();
		if (!this.store.getSession(this.masterId)) {
			this.store.upsertSession({
				id: this.masterId,
				role: "master",
				title: "总管",
				cwd,
				handbook: null,
				created_at: bjtIso(now)
			});
			this.store.addEvent({
				at: bjtIso(now),
				session: this.masterId,
				type: "session/registered",
				data: {
					role: "master",
					cwd
				}
			});
		}
		await this.port.ensureSession({
			id: this.masterId,
			cwd: this.store.getSession(this.masterId).cwd,
			title: "总管",
			role: "master",
			preset: this.opts.masterPreset
		});
		this.ensureHandbook(this.masterId);
	}
	/** 角色 → 工具。不在花名册（或已关闭）的会话：空。 */
	toolsFor(sessionId) {
		const role = this.roleOf(sessionId);
		if (role === "master") return [...this.masterTools(), ...this.memTools()];
		if (role === "exec" && this.botOf(sessionId)) return this.execTools().filter(t => t.name === "master_report");
		if (role === "exec") return [...this.execTools(), ...this.memTools()];
		return [];
	}
	/** 投递放到当前同步事务提交之后再跑，避免事务回滚了消息却已投出去。 */
	memTools() {
		const mem = this.opts.mem;
		if (!mem) return [];
		const wrap = (t) => ({
			name: t.name,
			description: t.description,
			parameters: t.parameters,
			run: async (a, caller) => {
				try {
					return await t.run(a, caller);
				} catch (e) {
					if (e instanceof MemoryInputError) throw new ToolInputError(e.message);
					throw e;
				}
			}
		});
		const common = memoryTools(mem, {
			turnKey: (c) => this.turnKey(c),
			currentTask: (c) => this.activeTasks(c)[0]?.id
		}).map(wrap);
		const handbook = {
			name: "handbook_add",
			description: "往你自己的专题经验手册里加一条经验：一句话结论 + 出处（devlog slug / 文件路径 / 记忆名）。写「下次怎么做」，不写流水账。任务收尾、踩到新坑、感觉上下文快满时写。",
			parameters: schema({
				section: S("哪一节", { enum: [...HANDBOOK_SECTIONS] }),
				line: S("一句话结论（≤200 字，一行）"),
				source: S("出处")
			}, [
				"section",
				"line",
				"source"
			]),
			run: (a, caller) => this.handbookAdd(obj(a), caller)
		};
		return [...common, handbook];
	}
	kick() {
		setImmediate(() => {
			this.delivery.pump();
		});
	}
	enqueue(input) {
		try {
			const r = this.delivery.enqueue({
				...input,
				text: this.annotateTasks(input.text)
			});
			this.kick();
			return r;
		} catch (e) {
			if (e instanceof DeliveryError) throw new ToolInputError(e.message);
			throw e;
		}
	}
	activeExec(id) {
		const target = id.startsWith(this.memberPrefix) ? id : this.memberPrefix + id;
		const row = this.store.getSession(target);
		if (!row || row.role !== "exec") throw new ToolInputError(`${target} 不在花名册里（先用 master_spawn 建）`);
		if (row.status !== "active") throw new ToolInputError(`${target} 已关闭`);
		return target;
	}
	masterTools() {
		return [
			{
				name: "master_spawn",
				description: `新建（或确认已存在）一个执行会话，加入花名册。会话 ID 为 ${this.memberPrefix}<name>，永久不变；之后派活即唤醒。${this.opts.projectRoot ? `工作目录固定是项目根 ${this.opts.projectRoot}。` : ""}`,
				parameters: this.opts.projectRoot ? schema({
					name: S("小写字母开头，只含小写字母、数字、连字符，如 docs、ui"),
					title: S("显示名"),
					purpose: S("负责什么（一句话，看板「会话」里显示；可选）"),
					handbook: S("专题手册路径（可选）")
				}, ["name", "title"]) : schema({
					name: S("小写字母开头，只含小写字母、数字、连字符，如 3d、temp"),
					cwd: S("执行会话的工作目录（绝对路径，必须存在）"),
					title: S("显示名"),
					purpose: S("负责什么（一句话，看板「会话」里显示；可选）"),
					handbook: S("专题手册路径（可选）")
				}, [
					"name",
					"cwd",
					"title"
				]),
				run: (a, caller) => this.spawn(obj(a), caller)
			},
			{
				name: "master_bots",
				description: "列出项目已授权 Bot 及声明的技能、能力；按稳定 ID 显式派活，或用能力要求自动选 Bot。",
				parameters: schema({}, []),
				run: async () => ({ bots: this.opts.projectRoot && this.port.listMasterBots ? await this.port.listMasterBots({ cwd: this.opts.projectRoot }) : [] })
			},
			{
				name: "master_dispatch",
				description: "给执行会话派任务。普通新任务用 to；按 botId 指定 Bot；新任务还可用 botRequirements 按声明自动选 Bot。已有任务续派原负责人；重任务仍须先写任务书。",
				parameters: schema({
					task: S("任务 ID：T005 或 L1103-1"),
					kind: S("light 或 heavy", { enum: ["light", "heavy"] }),
					title: S("一句话标题"),
					to: S("执行会话 ID 或名字；已有任务或指定 botId 时可省略"),
					botId: S("可选：master_bots 返回的 Bot ID；不接管普通 Bot 聊天"),
					...this.opts.projectRoot ? { botRequirements: schema({
						skills: { type: "array", items: { type: "string" }, description: "需全部匹配的已声明技能 ID" },
						capabilities: { type: "array", items: { type: "string" }, description: "需全部匹配的已声明能力 ID；至少声明技能或能力之一" },
						tools: { type: "array", items: { type: "string" }, description: "全部所需工具；受管 Bot 限 read、read_image、write、edit、apply_patch、master_report；写入还需声明 claims" }
					}, ["tools"]) } : {},
					queue_if_busy: { type: "boolean", description: "仅显式指定忙碌的 Bot 成员并确实要排队时设为 true" },
					gate: S("重任务当前闸门，如 G1"),
					text: S("派活说明（要自足，执行会话看不到你和用户的对话）"),
					expected: S("重任务：预计耗时"),
					output: S("重任务：产物目录"),
					resume: S("重任务：续跑方式（断了从哪接着做）"),
					...this.opts.projectRoot ? {
						claims: {
							type: "array",
							items: { type: "string" },
							description: `认领：这件任务要改的目录或文件（相对项目根 ${this.opts.projectRoot} 或绝对路径）。别的成员写这些路径会被拦；和别的成员的有效认领重叠会被拒。再派同一任务的下一个闸门时不写就沿用上次的`
						},
						claims_reason: S("确实要和别人的认领重叠时写理由（会记进两边的时间线）")
					} : {}
				}, [
					"task",
					"kind",
					"title",
					"text"
				]),
				run: (a, caller) => this.dispatch(obj(a), caller)
			},
			{
				name: "master_send",
				description: "给执行会话发一条普通消息（不是派活）。同样内容重复发会被去重。",
				parameters: schema({
					to: S("执行会话 ID 或名字"),
					text: S("消息正文"),
					task: S("相关任务 ID（可选）")
				}, ["to", "text"]),
				run: (a, caller) => this.send(obj(a), caller)
			},
			{
				name: "master_sessions",
				description: "列出花名册：每个执行会话的状态（running/idle/cold）、在途任务。",
				parameters: schema({}, []),
				run: async () => ({ sessions: this.sessions() })
			},
			{
				name: "master_close",
				description: "把执行会话从花名册关闭（之后不能再给它派活）。",
				parameters: schema({ name: S("执行会话 ID 或名字") }, ["name"]),
				run: (a, caller) => this.close(obj(a), caller)
			},
			{
				name: "master_reassign",
				description: "把已有任务（含轻任务/受阻任务）显式改派给另一个执行会话，并同步转移该任务的认领归属；校验新负责人与其他有效认领不冲突。",
				parameters: schema({ task: S("任务 ID"), to: S("新负责执行会话 ID 或名字"), reason: S("改派原因（可选）") }, ["task", "to"]),
				run: (a, caller) => this.reassign(obj(a), caller)
			},
			{
				name: "master_handover",
				description: "把项目总管显式交接给同项目根下另一个总管预设会话；任务、认领、闸门保持不变。",
				parameters: schema({ to: S("新总管会话 ID"), reason: S("交接原因（可选）") }, ["to"]),
				run: (a, caller) => this.handover(obj(a), caller)
			},
			{
				name: "master_review",
				description: "验收：通过或打回一个闸门 / 任务，结果会发给负责的执行会话。final=true 表示整个任务完成。轻任务也要用它记一笔（回报「完成」时已结案，验收通过保持完成、打回会重新打开）。",
				parameters: schema({
					task: S("任务 ID"),
					verdict: S("通过 或 打回", { enum: ["通过", "打回"] }),
					gate: S("闸门，如 G1"),
					notes: S("验收意见（打回时逐条写具体问题）"),
					checks: {
						type: "array",
						description: "（推荐）按验收条目逐条核对。每条的 id 对应任务书 acceptance 的编号；判「通过」时插件会拒绝存在未核对条目的验收，避免漏项。",
						items: {
							type: "object",
							properties: {
								id: S("条目编号，如 A1"),
								ok: { type: "boolean", description: "这一条是否通过" },
								evidence: S("证据：命令 + 读数、看的文件、截图路径（可选但强烈建议）")
							},
							required: ["id", "ok"],
							additionalProperties: false
						}
					},
					final: {
						type: "boolean",
						description: "通过且整个任务完成"
					}
				}, [
					"task",
					"verdict",
					"notes"
				]),
				run: (a, caller) => this.review(obj(a), caller)
			},
			{
				name: "task_spec_write",
				description: "写（或重写）重任务的任务书 docs/tasks/<任务>.md。派重任务前必须先有任务书：开始、预计耗时、产物目录、续跑方式、目标、要读的、交付物、验收标准、红线都要写。",
				parameters: schema({
					task: S("T 编号"),
					title: S("标题"),
					start: S("开始时间（BJT，可选，默认现在）"),
					expected: S("预计耗时"),
					output: S("产物目录（绝对路径）"),
					resume: S("续跑方式"),
					...Object.fromEntries(SPEC_SECTIONS.map((k) => [k, S(k)])),
					gates: {
						type: "array",
						description: "闸门（至少一个，按顺序）：编号 G1 / G6a / G6-1，标题 ≤20 字，产物写路径或一句话。重任务派活只能用这里定义过的闸门。",
						items: {
							type: "object",
							properties: {
								id: S("闸门编号"),
								title: S("≤20 字短标题"),
								produces: S("产物（路径或一句话）")
							},
							required: ["id", "title"],
							additionalProperties: false
						}
					},
					depends_on: {
						type: "array",
						description: "（v0.4.0 可选）本任务依赖的前置任务 T 编号，供整体蓝图连边 / 关键路径",
						items: { type: "string" }
					},
					layer: S("（v0.4.0 可选）分层名，如 platform / leaf；缺省由蓝图按拓扑深度派生"),
					budget: S("（v0.4.0 可选）预算，如 2d / 3 小时；甘特画「预计」条"),
					oracle: S("（v0.4.0 可选）验收命令 / 证据，如 typecheck + vitest；蓝图节点上标注"),
					acceptance: {
						type: "array",
						description: "（推荐）结构化验收条目：一条一件可核对的事，每条给出怎么算通过。写了之后 master_review 必须逐条核对才能判通过。",
						items: {
							type: "object",
							properties: {
								id: S("条目编号，如 A1、A2"),
								text: S("这一条要满足什么"),
								how: S("怎么验（命令 / 看哪个文件 / 什么读数算过）")
							},
							required: ["id", "text"],
							additionalProperties: false
						}
					}
				}, [
					"task",
					"title",
					"expected",
					"output",
					"resume",
					...SPEC_SECTIONS,
					"gates"
				]),
				run: (a, caller) => this.specWrite(obj(a), caller)
			},
			{
				name: "master_patrol",
				description: "立刻跑一遍巡检（不调模型的检查：停滞、投递失败、待你定、带外改动、记忆层一致性），返回全部发现。定时巡检保底消息到达时用它。",
				parameters: schema({}, []),
				run: async () => this.opts.patrol ? this.opts.patrol() : { findings: [] }
			},
			...this.opts.tag ? [{
				name: "master_tag",
				description: "兜底标注：把原生对话的某一轮归到某个任务（插件自动归不了的时候用；@任务、工具调用带任务号、@执行会话 都会自动归）。看板时间线和每轮末尾的小标签会显示。",
				parameters: schema({
					turn: {
						type: "integer",
						minimum: 1,
						description: "第几轮（对话每轮末尾小标签、看板时间线上都标着）"
					},
					task: S("任务 ID"),
					session: S("会话 ID（可选，默认总管自己的会话）")
				}, ["turn", "task"]),
				run: async (a, caller) => this.opts.tag(caller, obj(a))
			}] : [],
			...this.opts.pause ? [{
				name: "master_pause",
				description: "暂停这个项目：删掉定时巡检保底、成员一轮结束不再提醒你、巡检不再给你发消息（工具和派活照常）。只在用户明确说要暂停时用；恢复只能由用户在看板上点「恢复」。",
				parameters: schema({ reason: S("为什么暂停（用户的原话或一句话）") }, ["reason"]),
				run: async (a, caller) => this.opts.pause(caller, str(obj(a), "reason", {
					required: true,
					max: 500
				}))
			}] : [],
			...this.opts.doctor ? [{
				name: "master_doctor",
				description: "自检：库与文件不一致、带外改动、投递卡住 / 出错、归属指向不存在的任务、负责会话不在花名册、已结案任务还挂着等你定、任务书缺失、太久没备份。只列问题，不自动修。",
				parameters: schema({}, []),
				run: async () => this.opts.doctor()
			}] : [],
			{
				name: "master_link",
				description: "确认两个任务相关（巡检报的「跨任务关联候选」你看过、认为确实是同一个主题时用）：两边时间线各留一条「关联 @另一个」。不确定就别连。",
				parameters: schema({
					task: S("任务 ID"),
					with: S("另一个任务 ID"),
					why: S("为什么相关，一句话（会显示在两边时间线上）")
				}, [
					"task",
					"with",
					"why"
				]),
				run: async (a, caller) => this.link(obj(a), caller)
			},
			{
				name: "master_ask_user",
				description: "记下一件要用户拍板的事（一次一个具体问题），出现在看板「等你定」里。",
				parameters: schema({
					task: S("相关任务 ID"),
					question: S("具体问题"),
					options: {
						type: "array",
						items: { type: "string" },
						description: "可选项（可选）"
					}
				}, ["task", "question"]),
				run: (a) => this.askUser(obj(a))
			},
			{
				name: "master_ask_close",
				description: "用户在对话里（不是在看板上点）已经回答了某件等你定时，用它把那件结案，写上用户怎么答的。不结案的话它会一直挂在看板「等你定」里。",
				parameters: schema({
					code: S("等你定编号，如 Q1118-2"),
					answer: S("用户的回答（照原话概括）")
				}, ["code", "answer"]),
				run: (a) => this.askClose(obj(a))
			},
			{
				name: "master_remind",
				description: "挂一个到点提醒：到了时间插件给你发一条消息（会叫醒你）。用于「过两天再核一次」「11-28 看看市场刷新没有」这类承诺，别只记在上下文里。at 写北京时间「2026-11-28 10:00」或相对时间「30m」「3h」「2d」。",
				parameters: schema({
					at: S("什么时候：北京时间 YYYY-MM-DD HH:MM，或 30m / 3h / 2d"),
					text: S("到点时提醒你做什么（写清楚，到时你可能已经压缩过）"),
					task: S("相关任务 ID（可选）")
				}, ["at", "text"]),
				run: (a, caller) => this.remind(obj(a), caller)
			},
			{
				name: "master_reminders",
				description: "列出挂着的到点提醒（还有最近到点 / 取消的）。",
				parameters: schema({}, []),
				run: async () => this.reminderList()
			},
			{
				name: "master_remind_cancel",
				description: "取消一个还没到点的提醒。",
				parameters: schema({ id: {
					type: "number",
					description: "master_remind 返回的 id"
				} }, ["id"]),
				run: (a) => this.remindCancel(obj(a))
			},
			...this.heavyAdminTools()
		];
	}
	/** G14 ③ ④：总管和成员都有（总管要能看队列、取消卡住的活）。 */
	heavyAdminTools() {
		if (!this.opts.heavy?.cancel) return [];
		return [{
			name: "heavy_cancel",
			description: "取消一件还在排队的重活（成员只能取消自己提交的；总管能取消本项目成员的）。跑着的停不了。门槛设高了排着不动时，取消后用低一点的门槛重提。",
			parameters: schema({ id: {
				type: "number",
				description: "heavy_run 返回的 id"
			} }, ["id"]),
			run: (a, caller) => this.heavyCancel(obj(a), caller)
		}, {
			name: "heavy_status",
			description: `看重活队列（本项目成员的活：排队 / 在跑 / 最近结束的，门槛、排了多久）和插件读到的当前可用内存。看内存用它，${MEM_SELF_READ}。`,
			parameters: schema({}, []),
			run: (_a, caller) => this.heavyStatus(caller)
		}];
	}
	execTools() {
		return [{
			name: "master_report",
			description: "向总管回报（结构化状态行）。状态只能是：进展、等待、受阻、失败、就绪、完成。时间由插件按北京时间自动填，不要自己写时间。闸门到了用「就绪」并停下等验收。body 要点放前面：超过 1,500 字时总管只收到前 1,500 字（全文照存在看板和任务书）。",
			parameters: schema({
				task: S("任务 ID"),
				state: S("状态", { enum: [...REPORT_STATES] }),
				action: S("当前动作，一句话"),
				ask: S("要总管/用户定的一个具体问题（可选）"),
				gate: S("就绪时：哪个闸门"),
				job_id: S("若以已绑定的后台作业为依据，填其作业编号；过期结果只留档（可选）"),
				body: S("做了什么、产物绝对路径、怎么验的、遇到的问题（可选）")
			}, [
				"task",
				"state",
				"action"
			]),
			run: (a, caller) => this.report(obj(a), caller)
		}, ...this.opts.heavy ? [{
			name: "heavy_run",
			description: `重活（渲染、转写、分离音轨、本地大模型推理）排队跑：先查系统可用内存，同一时间只跑一件；跑完会自动发消息告诉你结果和日志路径。不要用 ${SHELL_TOOL} 直接跑这些。`,
			parameters: schema({
				label: S("简短标签"),
				command: S("要跑的命令（在你的工作目录里执行）"),
				min_free_gb: {
					type: "number",
					description: "至少要多少 GB 可用内存才开跑（默认 4）"
				}
			}, ["label", "command"]),
			run: (a, caller) => this.heavyRun(obj(a), caller)
		}, ...this.heavyAdminTools()] : []];
	}
	/** G6-4：某个任务的认领（不管有效没有）。 */
	claimOf(task) {
		const v = this.store.getMeta(`claims:${task}`);
		if (!v) return void 0;
		try {
			return JSON.parse(v);
		} catch {
			return;
		}
	}
	/** G6-4：有效认领 = 任务没完成 / 取消、负责的成员还在花名册里没关闭。 */
	activeClaims() {
		const out = [];
		for (const t of this.store.listTasks()) {
			if (TERMINAL_TASK_STATES.has(t.state)) continue;
			const c = this.claimOf(t.id);
			if (!c || !c.paths.length) continue;
			if (this.store.getSession(t.owner)?.status !== "active") continue;
			out.push({
				...c,
				owner: t.owner
			});
		}
		return out;
	}
	/** G6-4：成员要写 target，落在别人的有效认领里 ⇒ 命中的认领。总管不受限。 */
	claimHitFor(caller, target) {
		if (!this.opts.projectRoot || this.roleOf(caller) !== "exec") return void 0;
		return claimHit(target, caller, this.activeClaims());
	}
	/** 已确认关联的任务对（"A|B"，字母序），巡检不再报。 */
	linkedPairs() {
		const out = /* @__PURE__ */ new Set();
		for (const e of this.store.events({ type: "task/linked" })) {
			const d = JSON.parse(e.data || "{}");
			if (e.task && d.with) out.add([e.task, d.with].sort().join("|"));
		}
		return out;
	}
	link(a, caller) {
		const task = String(a.task ?? "").trim().toUpperCase(), other = String(a.with ?? "").trim().toUpperCase(), why = String(a.why ?? "").replace(/\s+/g, " ").trim();
		if (!this.store.getTask(task)) throw new ToolInputError(`没有任务 ${task}`);
		if (!this.store.getTask(other)) throw new ToolInputError(`没有任务 ${other}`);
		if (task === other) throw new ToolInputError("不能和自己关联");
		if (!why) throw new ToolInputError("why 要写一句为什么相关");
		if (this.linkedPairs().has([task, other].sort().join("|"))) return {
			task,
			with: other,
			linked: false,
			already: true
		};
		const at = bjtIso(this.clock());
		this.store.addEvent({
			at,
			task,
			type: "task/linked",
			data: {
				with: other,
				why,
				by: caller
			}
		});
		this.store.addEvent({
			at,
			task: other,
			type: "task/linked",
			data: {
				with: task,
				why,
				by: caller
			}
		});
		return {
			task,
			with: other,
			linked: true
		};
	}
	async spawn(a, caller) {
		const name = str(a, "name", {
			required: true,
			pattern: NAME,
			hint: "小写字母开头，只含小写字母、数字、连字符"
		});
		const root = this.opts.projectRoot;
		const given = str(a, "cwd");
		const wt = root && given && path.resolve(given) !== root ? path.resolve(given) : void 0;
		if (wt && !sameRepoWorktree(wt, root)) throw new ToolInputError(`项目制下成员的工作目录固定是项目根 ${root}，不能另设（项目里的子目录、产物目录写在派活说明里，用绝对路径）。只有大重构时临时开的 git worktree（同一个仓库，先由总管 git worktree add 建好）可以作为工作目录`);
		const cwd = wt ?? root ?? str(a, "cwd", { required: true });
		const title = str(a, "title", {
			required: true,
			max: 60
		});
		const handbook = str(a, "handbook") ?? null;
		const purpose = str(a, "purpose", { max: 80 });
		if (!path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new ToolInputError(`cwd 必须是存在的绝对路径目录：${cwd}`);
		const id = this.memberPrefix + name;
		if (this.botOf(id)) throw new ToolInputError("不能将受管 Bot 会话重新登记为普通成员");
		const now = this.clock();
		const existed = this.store.getSession(id);
		this.store.upsertSession({
			id,
			role: "exec",
			title,
			cwd,
			handbook,
			created_at: existed?.created_at ?? bjtIso(now)
		});
		if (purpose) this.store.setMeta(`purpose:${id}`, purpose);
		if (wt) this.store.setMeta(`worktree:${id}`, wt);
		this.store.addEvent({
			at: bjtIso(now),
			session: id,
			type: existed ? "session/reopened" : "session/spawned",
			data: {
				by: caller,
				cwd,
				title
			}
		});
		await this.port.ensureSession({
			id,
			cwd,
			title,
			role: "exec",
			preset: root ? this.opts.memberPreset ?? "danger-full-access" : void 0
		});
		this.ensureHandbook(id);
		return {
			id,
			status: this.port.status(id),
			existed: Boolean(existed),
			...wt ? { worktree: wt } : {},
			...this.opts.mem ? { handbook: this.opts.mem.docs.abs(this.handbookFile(id, handbook)) } : {}
		};
	}
	botOf(id) {
		return this.store.getMeta(`member-bot:${id}`) || undefined;
	}
	botWriteClaims(id, taskId) {
		const task = taskId && this.store.getTask(taskId);
		return task?.owner === id && ["进行中", "打回"].includes(task.state) ? this.claimOf(taskId)?.paths ?? [] : [];
	}
	botMemberBusy(id) {
		return this.store.listTasks().some(t => t.owner === id && !TERMINAL_TASK_STATES.has(t.state)) ||
			this.port.status(id) === "running" || this.port.hasPendingTurn?.(id) ||
			this.store.deliveriesByState("pending").some(d => d.to_id === id && d.mode !== "inject");
	}
	async chooseBot(requirements, cwd) {
		const bots = await this.port.listMasterBots({ cwd });
		const candidates = new Map(bots.filter(bot => bot?.botId && matchesBotRequirements(bot, requirements)).map(bot => [bot.botId, { botId: bot.botId, idle: false, load: 0 }]));
		for (const row of this.store.listSessions()) {
			if (row.role !== "exec" || row.status !== "active" || row.cwd !== cwd) continue;
			const candidate = candidates.get(this.botOf(row.id));
			if (!candidate) continue;
			if (this.botMemberBusy(row.id)) candidate.load++;
			else candidate.idle = true;
		}
		const best = [...candidates.values()].sort((a, b) => Number(b.idle) - Number(a.idle) || a.load - b.load || (a.botId < b.botId ? -1 : a.botId > b.botId ? 1 : 0))[0];
		if (!best) throw new ToolInputError("没有符合项目授权与所需技能、能力、工具的 Bot；未派活");
		return best.botId;
	}
	async createBotMember({ id, botId, cwd, caller, at, agentPreset, requirements }) {
		const created = await this.port.createMasterBotSession({ sessionId: id, botId, cwd });
		if (created?.sessionId !== id || created.botId !== botId || created.agentPreset !== agentPreset) throw new ToolInputError("Bot 会话身份或预设不匹配，未派活");
		const title = `总管执行会话 · ${id.slice(-8)}`;
		this.store.tx(() => {
			this.store.upsertSession({ id, role: "exec", title, cwd, handbook: null, created_at: at });
			this.store.setMeta(`member-bot:${id}`, botId);
		});
		try {
			await this.opts.prepareBotMember?.({ id, botId, cwd, title, requirements });
			this.ensureHandbook(id);
			this.store.addEvent({ at, session: id, type: "session/spawned", data: { by: caller, cwd, title, botId, agentPreset } });
		} catch (error) {
			this.store.closeSession(id, at);
			throw error;
		}
	}
	dispatch(a, caller) {
		// 选人、建会话、落任务串行；不等待成员轮次或投递。
		const work = this.dispatchTail.then(() => this.assignTask(a, caller));
		this.dispatchTail = work.catch(() => {});
		return work;
	}
	async assignTask(a, caller) {
		const task = str(a, "task", {
			required: true,
			pattern: TASK_ID,
			hint: "重任务 T005，轻任务 L1103-1"
		});
		const kind = str(a, "kind", {
			required: true,
			pattern: /^(light|heavy)$/,
			hint: "light 或 heavy"
		});
		if (kind === "heavy" !== task.startsWith("T")) throw new ToolInputError("重任务用 T 编号，轻任务用 L 编号");
		const title = str(a, "title", {
			required: true,
			max: 120
		});
		const requested = str(a, "to");
		const requestedBot = str(a, "botId", { max: 128 });
		if (a.botId !== undefined && !requestedBot) throw new ToolInputError("botId 不能为空");
		const requirements = parseBotRequirements(a.botRequirements);
		if (requirements && (requested || requestedBot)) throw new ToolInputError("自动选 Bot 不能同时指定 to 或 botId");
		if (a.queue_if_busy !== undefined && typeof a.queue_if_busy !== "boolean") throw new ToolInputError("queue_if_busy 必须是布尔值");
		const text = str(a, "text", { required: true });
		const gate = normGate(str(a, "gate", { max: 40 })) ?? null;
		const meta = {};
		if (kind === "heavy") {
			if (!gate) throw new ToolInputError("重任务必须给 gate（当前闸门，如 G1）");
			const spec = this.spec(task);
			if (this.opts.mem) {
				if (!spec) throw new ToolInputError(`${task} 还没有任务书：先用 task_spec_write 写（开始、预计耗时、产物目录、续跑方式、目标、验收标准、红线、闸门都要有）`);
				const defined = this.store.gatesFor(task);
				if (!defined.length) throw new ToolInputError(`${task} 的任务书还没有定义闸门：用 task_spec_write 的 gates 写上（编号 + ≤20 字标题 + 产物），再派活`);
				if (!defined.some((g) => g.gate === gate)) throw new ToolInputError(`${task} 的任务书里没有闸门 ${gate}；定义过的是：${defined.map((g) => `${g.gate}（${g.title}）`).join("、")}。要加闸门就先改任务书`);
				Object.assign(meta, {
					预计耗时: spec.expected,
					产物目录: spec.output,
					续跑方式: spec.resume,
					任务书: this.opts.mem.docs.abs(spec.file)
				});
			} else for (const [k, label] of [
				["expected", "预计耗时"],
				["output", "产物目录"],
				["resume", "续跑方式"]
			]) {
				const v = str(a, k);
				if (!v) throw new ToolInputError(`重任务必须给 ${k}（${label}）`);
				meta[label] = v;
			}
		}
		const at = bjtIso(this.clock());
		const cur = this.store.getTask(task);
		let to = requested ? this.activeExec(requested) : cur ? this.activeExec(cur.owner) : undefined;
		if (cur && cur.owner !== to) throw new ToolInputError(`${task} 由 ${cur.owner} 负责，不能改派给 ${to}（G2 不支持改派）`);
		if (cur && TERMINAL_TASK_STATES.has(cur.state)) throw new ToolInputError(`${task} 已${cur.state}`);
		const root = this.opts.projectRoot;
		const recordedBot = to ? this.botOf(to) : undefined;
		if (to && requestedBot && recordedBot !== requestedBot) throw new ToolInputError(`${to} 不是指定 Bot ${requestedBot} 的受管会话`);
		const key = `dispatch:${task}:${gate ?? "-"}:${hash(text)}`;
		if (requirements && (!root || !this.port.listMasterBots)) throw new ToolInputError("当前项目没有可用的 Bot 目录，未派活");
		if (requirements && cur && !recordedBot) throw new ToolInputError("已有普通成员任务不能自动改派给 Bot");
		const previousSelection = this.store.getMeta(`bot-selection:${key}`);
		if (requirements && cur && this.store.getMessage(key)) return { task, to, botId: recordedBot, key, status: "duplicate", ...previousSelection ? { botSelection: JSON.parse(previousSelection) } : {} };
		let claims;
		if (root && a.claims !== void 0) {
			try {
				claims = normClaims(a.claims, root);
			} catch (e) {
				throw new ToolInputError(String(e.message));
			}
		}
		const prevClaim = root ? this.claimOf(task) : void 0;
		if (requirements?.write && !(claims ?? prevClaim?.paths)?.length) throw new ToolInputError("自动选 Bot 的写入任务必须声明认领路径");
		const botId = requestedBot ?? recordedBot ?? (requirements ? await this.chooseBot(requirements, root) : undefined);
		if (!to && !botId) throw new ToolInputError("缺少参数 to（或指定已配置的 botId）");
		if (a.queue_if_busy === true && !requested) throw new ToolInputError("queue_if_busy=true 时必须明确指定 to");
		if (botId && (!root || !this.port.authorizeMasterBot || !this.port.createMasterBotSession)) throw new ToolInputError("当前项目没有可用的 Bot 会话服务，未派活");
		const authorized = botId ? await this.port.authorizeMasterBot({ botId, cwd: root, ...(to ? { sessionId: to } : {}), ...(requirements ? { includeDeclarations: true } : {}) }) : undefined;
		if (botId && (authorized?.botId !== botId || !authorized.agentPreset)) throw new ToolInputError("无法确认 Bot 身份或预设，未派活");
		if (requirements && !matchesBotRequirements(authorized, requirements)) throw new ToolInputError("Bot 的授权或声明已变化；未派活");
		let spawnBot = false;
		if (requested && !cur && !botId && a.queue_if_busy !== true && this.botMemberBusy(to)) {
			const root = this.opts.projectRoot;
			const idle = this.store.listSessions().find(row => row.role === "exec" && row.status === "active" && row.cwd === root && row.id !== to && !this.botOf(row.id) && !this.botMemberBusy(row.id));
			to = idle?.id ?? `${this.memberPrefix}${NAME.test(title) ? title.toLowerCase() : 'exec'}-${randomUUID().slice(0, 8)}`;
			if (!idle) await this.spawn({ name: to.slice(this.memberPrefix.length), title: `${title} · ${to.slice(-8)}`, cwd: root }, caller);
		}
		if (!to) {
			for (const row of this.store.listSessions()) {
				if (row.role !== "exec" || row.status !== "active" || row.cwd !== root || this.botOf(row.id) !== botId || this.botMemberBusy(row.id)) continue;
				try {
					const live = await this.port.authorizeMasterBot({ botId, cwd: root, sessionId: row.id });
					if (live?.botId === botId && live.agentPreset === authorized.agentPreset && !this.botMemberBusy(row.id) && this.roleOf(row.id) === "exec") {
						to = row.id;
						break;
					}
				} catch { /* 已撤权、变更预设或会话不存在时不复用 */ }
			}
			if (!to) {
				to = `${this.memberPrefix}bot-${randomUUID()}`;
				spawnBot = true;
			}
		} else if (botId && this.roleOf(to) !== "exec") {
			throw new ToolInputError(`${to} 已关闭，未派活`);
		} else if (botId && !cur && a.queue_if_busy !== true && this.botMemberBusy(to)) {
			throw new ToolInputError(`${to} 正忙；省略 to 按 botId 分流，或显式传 queue_if_busy=true 排队`);
		}
		let overlap = [];
		const claimsReason = str(a, "claims_reason", { max: 200 });
		if (claims) {
			overlap = conflictsWith(claims, to, task, this.activeClaims());
			if (overlap.length && !claimsReason) throw new ToolInputError(`认领重叠：${overlap.map((o) => `${rel(root, o.path)} 和 ${o.claim.task}（${o.claim.owner}）认领的 ${rel(root, o.other)}`).join("；")}。换一个不重叠的范围，或者等那件任务完成；确实要一起改就在 claims_reason 写理由（两个人改同一批文件，冲突要靠宿主的乐观锁和你来协调）`);
		}
		if (prevClaim && !claims) meta["认领"] = prevClaim.paths.map((p) => rel(root, p)).join("、");
		if (claims?.length) meta["认领"] = claims.map((p) => rel(root, p)).join("、") + "（只改这些；要改别的先回报。别的成员认领的文件插件会拦）";
		const metaLines = Object.entries(meta).map(([k, v]) => `- ${k}：${v}`).join("\n");
		const body = `派活：${task}（${kind === "heavy" ? "重任务" : "轻任务"}${gate ? ` · 闸门 ${gate}` : ""}）${title}\n${metaLines ? metaLines + "\n" : ""}\n${text}\n\n` + (kind === "heavy" ? `到闸门用 master_report(state=就绪) 回报并停下等验收。` : `做完用 master_report(state=完成) 回报一次。`);
		if (botId && this.store.getMessage(key)) return { task, to, botId, key, status: "duplicate", ...previousSelection ? { botSelection: JSON.parse(previousSelection) } : {} };
		const botSelection = requirements ? {
			skills: requirements.skills, capabilities: requirements.capabilities, tools: requirements.tools,
			reason: cur ? "续派原会话，能力声明仍匹配" : spawnBot ? "全部声明匹配，新建执行会话" : "全部声明匹配，复用空闲会话"
		} : undefined;
		if (spawnBot) await this.createBotMember({ id: to, botId, cwd: root, caller, at, agentPreset: authorized.agentPreset, requirements });
		else if (requirements) await this.opts.prepareBotMember?.({ id: to, botId, cwd: root, requirements });
		const result = this.store.tx(() => {
			if (!cur) this.store.insertTask({
				id: task,
				kind,
				title,
				owner: to,
				state: "进行中",
				gate,
				meta: JSON.stringify(meta),
				created_at: at,
				updated_at: at
			});
			const r = this.enqueue({
				key,
				from: caller,
				to,
				task,
				mode: "followup",
				text: body,
				label: "派活"
			});
			if (r.status === "queued") {
				if (botSelection) this.store.setMeta(`bot-selection:${key}`, JSON.stringify(botSelection));
				if (cur) this.store.updateTask(task, {
					state: "进行中",
					gate
				}, at);
				this.store.addEvent({
					at,
					task,
					session: to,
					type: "task/dispatched",
					data: {
						by: caller,
						kind,
						gate,
						key,
						...botId ? { botId } : {},
						...botSelection ? { botSelection } : {},
						...claims ? { claims: claims.map((p) => rel(root, p)) } : {}
					}
				});
			}
			if (claims) {
				this.store.setMeta(`claims:${task}`, JSON.stringify({
					task,
					owner: to,
					paths: claims,
					at,
					...overlap.length ? { reason: claimsReason } : {}
				}));
				for (const o of overlap) for (const t of /* @__PURE__ */ new Set([task, o.claim.task])) this.store.addEvent({
					at,
					task: t,
					session: to,
					type: "claims/overlap",
					data: {
						by: caller,
						task,
						with: o.claim.task,
						path: rel(root, o.path),
						other: rel(root, o.other),
						reason: claimsReason
					}
				});
			}
			return r;
		});
		this.renderBoard();
		return {
			task,
			to,
			...botId ? { botId } : {},
			...botSelection ? { botSelection } : {},
			...result
		};
	}
	async send(a, caller) {
		const to = this.activeExec(str(a, "to", { required: true }));
		const text = str(a, "text", { required: true });
		const task = str(a, "task", { pattern: TASK_ID }) ?? null;
		return this.enqueue({
			key: `send:${caller}:${to}:${hash(text)}`,
			from: caller,
			to,
			task,
			mode: "followup",
			text
		});
	}
	sessions() {
		const tasks = this.store.listTasks();
		return this.store.listSessions().map((s) => ({
			id: s.id,
			role: s.role,
			title: s.title,
			cwd: s.cwd,
			status: s.status,
			live: this.port.status(s.id),
			...this.botOf(s.id) ? { botId: this.botOf(s.id) } : {},
			tasks: tasks.filter((t) => t.owner === s.id && t.state !== "完成").map((t) => ({
				id: t.id,
				state: t.state,
				gate: t.gate
			}))
		}));
	}
	async close(a, caller) {
		const name = str(a, "name", { required: true });
		const id = name.startsWith(this.memberPrefix) ? name : this.memberPrefix + name;
		const row = this.store.getSession(id);
		if (!row || row.role !== "exec") throw new ToolInputError(`${id} 不在花名册里`);
		const at = bjtIso(this.clock());
		const closed = this.store.closeSession(id, at);
		if (closed) this.store.addEvent({
			at,
			session: id,
			type: "session/closed",
			data: { by: caller }
		});
		return {
			id,
			closed
		};
	}

	/** 显式改派：轻/重任务都支持；同步把 claims.owner 改到新负责人，保持任务书与闸门不变。 */
	async reassign(a, caller) {
		if (caller !== this.masterId) throw new ToolInputError("只有当前总管能改派任务");
		const task = str(a, "task", { required: true, pattern: TASK_ID });
		const to = this.activeExec(str(a, "to", { required: true }));
		const reason = str(a, "reason", { max: 200 }) ?? "";
		const cur = this.store.getTask(task);
		if (!cur) throw new ToolInputError(`没有任务 ${task}`);
		if (TERMINAL_TASK_STATES.has(cur.state)) throw new ToolInputError(`${task} 已${cur.state}，不能改派`);
		if (cur.owner === to) return { task, to, status: "unchanged" };
		const claim = this.claimOf(task);
		if (claim?.paths?.length) {
			const overlap = conflictsWith(claim.paths, to, task, this.activeClaims());
			if (overlap.length) throw new ToolInputError(`改派后认领重叠：${overlap.map(o => `${rel(this.opts.projectRoot, o.path)} 和 ${o.claim.task}（${o.claim.owner}）认领的 ${rel(this.opts.projectRoot, o.other)}`).join("；")}。先协调好认领范围再改派`);
		}
		const at = bjtIso(this.clock());
		const from = cur.owner;
		this.store.tx(() => {
			this.store.updateTask(task, { owner: to, state: "进行中" }, at);
			if (claim?.paths?.length) this.store.setMeta(`claims:${task}`, JSON.stringify({ ...claim, owner: to, at }));
			this.store.addEvent({ at, task, session: to, type: "task/reassigned", data: { from, to, by: caller, reason } });
		});
		const note = reason ? `（原因：${reason}）` : "";
		try { this.systemNotify({ key: `reassign:${task}:${at}`, to, task, mode: "followup", label: "改派", text: `总管把 ${task}${note} 从 ${from} 改派给你；请接手继续，按原来的任务说明与认领范围工作。` }); } catch {}
		try { this.systemNotify({ key: `reassign-from:${task}:${at}`, to: from, task, mode: "inject", label: "改派", text: `总管把 ${task}${note} 改派给 ${to}；停下手上与它有关的工作，不用再回报这个任务。` }); } catch {}
		return { task, from, to, state: "进行中", reason };
	}

	/** 显式交接：注册表切换由宿主层完成；这里只更新花名册与事件，保持任务/认领/闸门不变。 */
	async handover(a, caller) {
		if (caller !== this.masterId) throw new ToolInputError("只有当前总管能交接项目");
		const to = str(a, "to", { required: true });
		const reason = str(a, "reason", { max: 200 }) ?? "";
		if (to === this.masterId) throw new ToolInputError("新总管不能是当前总管");
		const root = this.opts.projectRoot;
		if (!root) throw new ToolInputError("旧单元不支持总管交接");
		const handoverMaster = this.opts.handoverMaster;
		if (typeof handoverMaster !== "function") throw new ToolInputError("当前宿主不支持总管交接");
		const result = await handoverMaster({ to, reason, cwd: root, from: this.masterId });
		if (!result?.ok) throw new ToolInputError(result?.error ?? "总管交接失败");
		const at = bjtIso(this.clock());
		this.store.upsertSession({ id: to, role: "master", title: "总管", cwd: root, handbook: null, created_at: at });
		this.store.setMeta(`handover:${this.masterId}`, JSON.stringify({ from: this.masterId, to, at, reason }));
		this.store.addEvent({ at, session: to, type: "project/handover", data: { from: this.masterId, to, reason, cwd: root } });
		return { handedOver: true, from: this.masterId, to, reason };
	}
	async review(a, caller) {
		const task = str(a, "task", {
			required: true,
			pattern: TASK_ID
		});
		const verdict = str(a, "verdict", {
			required: true,
			pattern: /^(通过|打回)$/,
			hint: "通过 或 打回"
		});
		const notes = str(a, "notes", { required: true });
		const cur = this.requireTask(task);
		const gate = normGate(str(a, "gate", { max: 40 })) ?? cur.gate;
		// 结构化验收：任务书写了 acceptance 时，判「通过」必须逐条核对，避免漏项。
		const required = this.spec(task)?.acceptance ?? [];
		const checks = Array.isArray(a.checks) ? a.checks.filter((c) => c && typeof c === "object") : [];
		const checked = new Map();
		for (const c of checks) {
			const id = String(c.id ?? "").trim();
			if (id) checked.set(id, { ok: c.ok === true, evidence: String(c.evidence ?? "").trim().slice(0, 1000) });
		}
		if (verdict === "通过" && required.length) {
			const missing = required.map((it) => it.id).filter((id) => !checked.has(id));
			if (missing.length) throw new ToolInputError(`验收条目还没逐条核对：${missing.join("、")}。用 master_review 的 checks 逐条给 id + ok（可以带 evidence），再判通过。`);
			const failed = required.filter((it) => checked.get(it.id)?.ok !== true);
			if (failed.length) throw new ToolInputError(`这些验收条目没通过：${failed.map((it) => it.id).join("、")}。要么改完再验，要么这一闸门判「打回」并逐条写具体问题。`);
		}
		const acceptedLine = required.length
			? `验收条目：${required.map((it) => `${it.id} ${checked.get(it.id)?.ok ? "通过" : verdict === "打回" ? "未通过" : "未核对"}`).join("；")}`
			: "";
		const light = cur.kind === "light";
		const final = a.final === true || light;
		const state = verdict === "打回" ? "打回" : final ? "完成" : "进行中";
		const now = this.clock();
		const at = bjtIso(now);
		const text = `验收：${task}${gate ? ` 闸门 ${gate}` : ""} ${verdict}${final && verdict === "通过" ? "（任务完成）" : ""}\n\n${notes}${acceptedLine ? `\n\n${acceptedLine}` : ""}\n\n` + (verdict === "打回" ? "按上面逐条改，改完再用 master_report(state=就绪) 回报。" : final ? "任务到此结束，记得把这次的经验写进专题手册。" : "可以继续下一个闸门。");
		return this.store.tx(() => {
			const r = this.enqueue({
				key: `review:${task}:${gate ?? "-"}:${verdict}:${hash(notes)}`,
				from: caller,
				to: cur.owner,
				task,
				mode: "followup",
				text,
				label: "验收"
			});
			if (r.status === "queued") {
				this.store.updateTask(task, { state }, at);
				this.store.addEvent({
					at,
					task,
					session: cur.owner,
					type: "task/reviewed",
					data: {
						by: caller,
						verdict,
						gate,
						final,
						notes,
						...checked.size ? { checks: [...checked].map(([id, v]) => ({ id, ok: v.ok, ...v.evidence ? { evidence: v.evidence } : {} })) } : {}
					}
				});
				this.appendSpec(task, "review", `- ${bjtStamp(now)} ${gate ?? ""} ${verdict}${final && verdict === "通过" ? "（任务完成）" : ""}：${notes.split("\n").join(" ")}${acceptedLine ? `（${acceptedLine}）` : ""}`);
			}
			const note = this.openAsksNote(task);
			return {
				task,
				verdict,
				state,
				...r,
				...note ? { note } : {}
			};
		});
	}
	async askUser(a) {
		const task = str(a, "task", {
			required: true,
			pattern: TASK_ID
		});
		const question = str(a, "question", {
			required: true,
			max: 500
		});
		const options = Array.isArray(a.options) ? a.options.filter((o) => typeof o === "string").slice(0, 6) : [];
		const at = bjtIso(this.clock());
		const note = this.openAsksNote(task);
		const id = this.store.addAsk({
			task,
			question,
			options,
			at
		});
		const code = this.store.getAsk(id).code;
		this.store.addEvent({
			at,
			task,
			type: "ask/open",
			data: {
				id,
				code,
				question,
				options
			}
		});
		return {
			id,
			code,
			task,
			question,
			options,
			...note ? { note } : {}
		};
	}
	/** G14 审稿 SHOULD 7 ③：这件任务还挂着等你定时，给总管的一句提示（用户在对话里答过的要用 master_ask_close 结案）。 */
	openAsksNote(task) {
		const open = this.store.openAsks().filter((q) => q.task === task);
		if (!open.length) return void 0;
		return `${task} 还挂着等你定 ${open.map((q) => q.code ?? `#${q.id}`).join("、")}：用户要是已经在对话里答了，用 master_ask_close 结案，不然它会一直挂在看板上`;
	}
	aliasOf(task) {
		return this.store.getMeta(`alias:${task}`) || null;
	}
	/** 正文里每个有叫法的任务编号，第一次出现（后面还没写叫法的）换成「编号（你叫它：叫法）」。 */
	annotateTasks(text) {
		const aliases = this.store.markMap("alias:");
		if (!aliases.size) return text;
		let out = text;
		for (const [id, alias] of aliases) {
			if (!alias) continue;
			const re = new RegExp(`(?<![A-Za-z0-9_./\\\\-])${id.replace(/[-]/g, "\\-")}(?![A-Za-z0-9_./\\\\-])(?!（你叫它)`);
			out = out.replace(re, () => `${id}（你叫它：${alias}）`);
		}
		return out;
	}
	/** G14 审稿 SHOULD 7 ⑩：守则里的叫法对照表（只列没结的、有叫法的任务；一件都没有 ⇒ 空串，不占守则）。 */
	aliasTable() {
		const rows = this.store.listTasks().filter((t) => !TERMINAL_TASK_STATES.has(t.state)).map((t) => ({
			t,
			a: this.aliasOf(t.id)
		})).filter((x) => x.a);
		if (!rows.length) return "";
		return [
			"## 叫法对照（用户给任务起的名字）",
			"用户说这些名字就是指对应的任务；跟用户说任务时写成「叫法（编号）」，命令和工具参数里只写编号。",
			...rows.map((x) => `- 「${x.a}」= ${x.t.id}（${x.t.title}）`)
		].join("\n");
	}
	/** G14 审稿 SHOULD 7 ⑩：用户的话里出现叫法（含改名前的旧叫法）⇒ 第一次出现的后面加「（= 编号）」。
	*  只对上一件任务才标；正文里已经写了这个编号不标；旧叫法落在别的任务现在的叫法里面不算（照 Claude Code 看板 T020 find_hits）。只标注，不改路由。 */
	annotateUserAliases(text) {
		const cur = [...this.store.markMap("alias:")].filter(([, v]) => v).map(([task, alias]) => ({
			task,
			alias,
			current: true
		}));
		if (!cur.length) return text;
		const old = this.store.events({ type: "task/alias" }).flatMap((e) => {
			try {
				const d = JSON.parse(e.data);
				return d.old ? [{
					task: String(e.task),
					alias: String(d.old),
					current: false
				}] : [];
			} catch {
				return [];
			}
		}).filter((o) => !cur.some((c) => c.alias === o.alias));
		const norm = (x) => x.normalize("NFKC").toLowerCase();
		let low = "";
		const from = [];
		for (let i = 0; i < text.length; i++) {
			const n = norm(text[i]);
			low += n;
			for (let k = 0; k < n.length; k++) from.push(i);
		}
		from.push(text.length);
		const hits = [...cur, ...old].map((x) => {
			const a = norm(x.alias);
			const j = low.indexOf(a);
			return {
				...x,
				at: j < 0 ? -1 : from[j],
				endAt: j < 0 ? -1 : from[j + a.length]
			};
		}).filter((x) => x.at >= 0);
		const curSpans = hits.filter((h) => h.current).map((h) => [h.at, h.endAt]);
		const kept = hits.filter((h) => h.current || !curSpans.some(([s0, e0]) => h.at >= s0 && h.endAt <= e0));
		const tasks = new Set(kept.map((h) => h.task));
		if (tasks.size !== 1) return text;
		const task = [...tasks][0];
		if (new RegExp(`(?<![A-Za-z0-9-])${task.replace(/-/g, "\\-")}(?![0-9-])`).test(text)) return text;
		const end = kept.filter((h) => h.task === task).sort((x, y) => x.at - y.at)[0].endAt;
		return `${text.slice(0, end)}（= ${task}）${text.slice(end)}`;
	}
	/** 看板上改叫法（只有用户能改）。改了 ⇒ 总管和负责成员各收一条 inject；历史只追加（task/alias 事件）。 */
	setAlias(task, raw) {
		const t = this.requireTask(task);
		const old = this.aliasOf(task);
		const alias = validateAlias(raw, [...this.store.markMap("alias:")].filter(([id, v]) => id !== task && v).map(([, v]) => v));
		if ((old ?? "") === alias) return {
			alias,
			old
		};
		const at = bjtIso(this.clock());
		this.store.setMark("alias:", task, alias || null);
		this.store.addEvent({
			at,
			task,
			type: "task/alias",
			data: {
				old,
				new: alias || null
			}
		});
		const text = alias ? `用户在看板上把 ${task}「${t.title}」叫作「${alias}」。以后用户说「${alias}」就是指 ${task}；跟用户说这件任务时写成「${alias}（${task}）」。命令和工具参数里照旧只写编号。` : `用户在看板上取消了 ${task} 的叫法${old ? `「${old}」` : ""}，以后照原标题「${t.title}」说。`;
		const to = /* @__PURE__ */ new Set([this.masterId, ...t.owner && this.roleOf(t.owner) === "exec" ? [t.owner] : []]);
		for (const id of to) try {
			this.systemNotify({
				key: `alias:${task}:${at}:${id}`,
				to: id,
				task,
				mode: "inject",
				label: "任务叫法",
				text
			});
		} catch {}
		return {
			alias,
			old
		};
	}
	/** 巡检 / 保底真把总管叫醒了：记一笔（同一时刻只记最近一次）。 */
	noteWake(source, keys) {
		this.store.setMeta("wake:pending", JSON.stringify({
			at: this.clock(),
			source,
			keys
		}));
	}
	/** 总管这一轮调了哪些工具（入口在 tools/pre-execute 里调）。 */
	noteToolCall(sessionId, name) {
		if (!name || this.roleOf(sessionId) !== "master") return;
		let cur = [];
		try {
			cur = JSON.parse(this.store.getMeta(`turntools:${sessionId}`) || "[]");
		} catch {}
		if (cur.length < 50) this.store.setMeta(`turntools:${sessionId}`, JSON.stringify([...cur, name]));
	}
	/** 总管一轮结束：这一轮是叫醒之后开始的 ⇒ 只调了只读工具 = noop，否则 = acted。 */
	closeWake(sessionId) {
		let w;
		try {
			w = JSON.parse(this.store.getMeta("wake:pending") || "null") ?? void 0;
		} catch {
			w = void 0;
		}
		const t = this.store.getTurn(sessionId);
		if (!w || !t?.started_ms || t.started_ms < w.at) return;
		let tools = [];
		try {
			tools = JSON.parse(this.store.getMeta(`turntools:${sessionId}`) || "[]");
		} catch {}
		const outcome = tools.some((x) => !WAKE_READONLY_TOOLS.has(x)) ? "acted" : "noop";
		this.store.addEvent({
			at: bjtIso(this.clock()),
			session: sessionId,
			type: "wake/outcome",
			data: {
				source: w.source,
				keys: w.keys,
				outcome,
				tools: [...new Set(tools)]
			}
		});
		this.store.setMeta("wake:pending", "null");
	}
	/** 最近 days 天：按发现种类（key 冒号前那段）数叫醒次数和白叫醒次数，多的在前。 */
	wakeStats(days = 7) {
		const since = this.clock() - days * 864e5;
		const m = /* @__PURE__ */ new Map();
		for (const e of this.store.events({ type: "wake/outcome" })) {
			if (Date.parse(e.at) < since) continue;
			let d = {};
			try {
				d = JSON.parse(e.data);
			} catch {
				continue;
			}
			for (const kind of new Set((d.keys ?? []).map((k) => k.split(":")[0]))) {
				const r = m.get(kind) ?? {
					kind,
					wakes: 0,
					noop: 0
				};
				r.wakes++;
				if (d.outcome === "noop") r.noop++;
				m.set(kind, r);
			}
		}
		return [...m.values()].sort((x, y) => y.wakes - x.wakes);
	}
	/** at：北京时间「YYYY-MM-DD HH:MM」或相对时间「30m / 3h / 2d」（也认 分钟 / 小时 / 天）。 */
	parseAt(raw, now) {
		const t = raw.trim();
		const rel = t.match(/^(\d+)\s*(m|min|分钟|h|小时|d|天)$/i);
		if (rel) return now + Number(rel[1]) * {
			m: 6e4,
			min: 6e4,
			分钟: 6e4,
			h: 36e5,
			小时: 36e5,
			d: 864e5,
			天: 864e5
		}[rel[2].toLowerCase()];
		const abs = t.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);
		if (abs) {
			const ms = Date.UTC(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]), Number(abs[4]) - 8, Number(abs[5]));
			if (bjtStamp(ms) !== `${abs[1]}-${abs[2]}-${abs[3]} ${abs[4]}${abs[5]}`) throw new ToolInputError(`${raw} 这个时间不存在（月 / 日 / 时 / 分超出范围）`);
			return ms;
		}
		throw new ToolInputError(`at 看不懂：「${raw}」。写北京时间 2026-11-28 10:00，或 30m / 3h / 2d`);
	}
	async remind(a, caller) {
		const raw = str(a, "at", {
			required: true,
			max: 40
		});
		const text = str(a, "text", {
			required: true,
			max: 500
		});
		const task = str(a, "task", { pattern: TASK_ID }) ?? null;
		const now = this.clock();
		const atMs = this.parseAt(raw, now);
		if (atMs <= now) throw new ToolInputError(`${bjtStamp(atMs)} 已经过去了，提醒要挂在以后`);
		const id = this.store.addReminder({
			task,
			at: bjtIso(atMs),
			at_ms: atMs,
			text,
			created_by: caller,
			created_at: bjtIso(now)
		});
		this.store.addEvent({
			at: bjtIso(now),
			task,
			session: caller,
			type: "reminder/set",
			data: {
				id,
				at: bjtIso(atMs),
				text
			}
		});
		return {
			id,
			at: bjtStamp(atMs),
			state: "pending",
			...task ? { task } : {}
		};
	}
	async reminderList() {
		const all = this.store.reminders();
		return { reminders: [...all.filter((r) => r.state !== "pending").slice(-10), ...all.filter((r) => r.state === "pending")].sort((x, y) => x.id - y.id).map((r) => ({
			id: r.id,
			at: bjtStamp(r.at_ms),
			state: r.state,
			text: r.text,
			...r.task ? { task: r.task } : {}
		})) };
	}
	async remindCancel(a) {
		const id = Number(a.id);
		const r = Number.isInteger(id) ? this.store.getReminder(id) : void 0;
		if (!r) throw new ToolInputError(`没有提醒 #${a.id}`);
		if (r.state !== "pending") throw new ToolInputError(`提醒 #${id} 已经是 ${r.state === "done" ? "到点发过了" : "取消了"}`);
		this.store.setReminderState(id, "cancelled", bjtIso(this.clock()));
		return {
			id,
			state: "cancelled"
		};
	}
	/** 心跳里调：到点的提醒投给总管（followup，会叫醒）；实例没开 / 暂停中错过的，补投并写明晚了多久。投不出去（限频）留到下次。 */
	fireReminders() {
		const now = this.clock();
		let n = 0;
		for (const r of this.store.reminders("pending")) {
			if (r.at_ms > now) break;
			const late = now - r.at_ms > 3e5 ? `（原定 ${bjtStamp(r.at_ms)}，晚了 ${Math.round((now - r.at_ms) / 6e4)} 分钟：实例没开或项目暂停中）` : "";
			try {
				this.systemNotify({
					key: `reminder:${r.id}`,
					to: this.masterId,
					mode: "followup",
					label: "到点提醒",
					...r.task ? { task: r.task } : {},
					text: `到点提醒 #${r.id}${r.task ? `（${r.task}）` : ""}：${r.text}\n（这是你 ${bjtStamp(Date.parse(r.created_at))} 用 master_remind 挂的${late ? `；${late.slice(1, -1)}` : ""}）`
				});
			} catch {
				continue;
			}
			this.store.setReminderState(r.id, "done", bjtIso(now));
			n++;
		}
		return n;
	}
	/** G14 ③d（T005 待评估第 5 项）：在对话里答过的等你定由总管结案。 */
	async askClose(a) {
		const code = str(a, "code", {
			required: true,
			max: 20
		});
		const answer = str(a, "answer", {
			required: true,
			max: 500
		});
		const ask = this.store.openAsks().find((q) => q.code === code) ?? this.store.findAskByCode(code);
		if (!ask) throw new ToolInputError(`没有等你定 ${code}`);
		if (ask.state !== "open") throw new ToolInputError(`${code} 已经结案了（${ask.answer ?? ""}）`);
		const at = bjtIso(this.clock());
		this.store.answerAsk(ask.id, answer, at);
		this.store.addEvent({
			at,
			task: ask.task,
			type: "ask/answered",
			data: {
				id: ask.id,
				answer,
				to: this.masterId,
				via: "conversation"
			}
		});
		return {
			code,
			id: ask.id,
			task: ask.task,
			state: "answered"
		};
	}
	async report(a, caller) {
		const task = str(a, "task", {
			required: true,
			pattern: TASK_ID
		});
		const state = str(a, "state", { required: true });
		if (!REPORT_STATES.includes(state)) throw new ToolInputError(`state 只能是：${REPORT_STATES.join("、")}`);
		const action = str(a, "action", {
			required: true,
			max: 200
		});
		const ask = str(a, "ask", { max: 300 });
		const body = str(a, "body") ?? "";
		if (this.roleOf(caller) !== "exec") throw new ToolInputError(`${caller} 不是花名册里在用的执行会话（可能已被总管关闭），不能回报`);
		const cur = this.requireTask(task);
		const gate = normGate(str(a, "gate", { max: 40 })) ?? cur.gate;
		const jobId = str(a, "job_id", { pattern: JOB_ID });
		const binding = jobId ? jobBinding(this.store, jobId) : undefined;
		if (jobId && (!binding || binding.member !== caller || binding.task !== task)) throw new ToolInputError("作业没有绑定到你的这项任务，不能作为回报依据");
		if (!binding && cur.owner !== caller) throw new ToolInputError(`${task} 不是派给你（${caller}）的，负责人是 ${cur.owner}`);
		const staleJob = !!binding && !jobBindingIsCurrent(this.store, binding, gate);
		const now = this.clock();
		const at = bjtIso(now);
		const line = `[${task}] 状态=${state} ｜时间：${bjtStamp(now)} ｜当前动作：${action}${ask ? ` ｜要你定：${ask}` : ""}`;
		const closed = TERMINAL_TASK_STATES.has(cur.state);
		const late = closed || staleJob;
		const taskState = late ? cur.state : {
			进展: "进行中",
			等待: "等待",
			受阻: "受阻",
			失败: "失败",
			就绪: "待验收",
			完成: cur.kind === "light" ? "完成" : "待验收"
		}[state];
		const quiet = late || state === "进展" || state === "等待";
		const lateNote = closed ? `【已结案任务的迟到回报：${task} 已是「${cur.state}」，这条回报不改任务状态】\n` : staleJob ? `【作业 ${jobId} 的归属已过期，这条回报只留档】\n` : "";
		const result = this.store.tx(() => {
			const r = this.enqueue({
				key: `report:${task}:${state}:${hash(action + "\n" + (ask ?? "") + "\n" + body + (jobId ? `\n${jobId}:${late}` : ""))}`,
				from: caller,
				to: this.masterId,
				task,
				mode: quiet ? "inject" : "followup",
				text: `${lateNote}${body ? `${line}\n${clipBody(body)}` : line}${!late && cur.kind === "light" && state === "完成" ? `\n\n【轻任务 ${task} 已按「完成」结案。你核对完产物后用 master_review 记一笔（通过 / 打回），看板时间线上才看得到验收】` : ""}`,
				summary: late ? `迟到回报 ${line}` : line,
				label: late ? "迟到回报" : "回报"
			});
			if (r.status === "queued") {
				if (!late) this.store.updateTask(task, {
					state: taskState,
					gate
				}, at);
				this.store.addEvent({
					at,
					task,
					session: caller,
					type: late ? "task/late-report" : "task/report",
					data: {
						state,
						gate,
						line,
						body,
						...jobId ? { jobId, jobGate: binding.gate } : {},
						...late ? { taskState: cur.state, staleJob } : {}
					}
				});
			}
			return r;
		});
		if (!staleJob) this.store.setLastReport(caller, now);
		if (result.status === "queued") this.appendSpec(task, "report", `${late ? "- （迟到回报，不改状态）" + line.slice(0) : `- ${line}`}${body ? `\n${body.split("\n").map((l) => "  " + l).join("\n")}` : ""}`);
		this.renderBoard();
		return {
			line,
			taskState,
			...late ? {
				late: true,
				note: lateNote.trim()
			} : {},
			...result
		};
	}
	requireTask(task) {
		const t = this.store.getTask(task);
		if (!t) throw new ToolInputError(`没有任务 ${task}`);
		return t;
	}
	/** 一轮的标识：会话 + 这一轮开始的时间（devlog「一次请求一条」用）。 */
	turnKey(sessionId) {
		const t = this.store.getTurn(sessionId);
		return t?.started_ms ? `${sessionId}:${t.started_ms}` : void 0;
	}
	activeTasks(sessionId) {
		return this.store.listTasks().filter((t) => t.owner === sessionId && ACTIVE_TASK_STATES.has(t.state));
	}
	/** G11-1 消息直送开着吗（配置 directToMember，默认开）。 */
	get directEnabled() {
		return this.opts.directToMember !== false;
	}
	/** G11-1：这一轮是用户开的吗（onStatus running / onUserMessage 两边谁后到谁记）。 */
	isUserTurn(sessionId, started) {
		return this.store.getMeta(`userturn:${sessionId}`) === String(started);
	}
	/** DSH 的 agent/status 事件进来。执行会话一轮结束却没回报 → 宽限期后提醒总管。 */
	onStatus(sessionId, status) {
		const role = this.roleOf(sessionId);
		if (!role) return;
		const now = this.clock();
		if (status === "running") {
			this.store.setTurnStart(sessionId, now);
			const u = Number(this.store.getMeta(`usermsg:${sessionId}`) || NaN);
			if (role === "exec" && now - u >= 0 && now - u <= 1e4) this.store.setMeta(`userturn:${sessionId}`, String(now));
			if (role === "exec") this.store.setMeta(`usermsg:${sessionId}`, "");
			if (role === "master") this.store.setMeta(`turntools:${sessionId}`, "[]");
			return;
		}
		if (role === "master") {
			this.closeWake(sessionId);
			return;
		}
		if (role !== "exec") return;
		const t = this.store.getTurn(sessionId);
		if (!t?.started_ms) return;
		this.store.setMeta(`turnend:${sessionId}`, String(now));
		if (this.isUserTurn(sessionId, t.started_ms)) this.noteDirectReply(sessionId);
		if ((t.last_report_ms ?? -1) >= t.started_ms) return;
		if (!this.activeTasks(sessionId).length) return;
		this.scheduleIdleCheck(sessionId, t.started_ms, this.opts.idleGraceMs);
	}
	scheduleIdleCheck(sessionId, started, ms) {
		const cancel = this.timer(() => {
			this.timers.delete(cancel);
			this.idleCheck(sessionId, started);
		}, ms);
		this.timers.add(cancel);
	}
	/** 插件启动（含 DSH 重启）时：库里有「开了一轮、还没回报」的执行会话 → 重新排一次兜底检查。 */
	recover() {
		let n = 0;
		for (const t of this.store.listTurns()) {
			if (this.roleOf(t.session) !== "exec" || !t.started_ms) continue;
			if ((t.last_report_ms ?? -1) >= t.started_ms) continue;
			if (!this.activeTasks(t.session).length) continue;
			this.scheduleIdleCheck(t.session, t.started_ms, this.opts.idleGraceMs);
			n++;
		}
		return n;
	}
	async idleCheck(sessionId, started) {
		if (this.port.status(sessionId) === "running") return;
		if (pausedInfo(this.store)) {
			this.store.addEvent({
				at: bjtIso(this.clock()),
				session: sessionId,
				type: "reminder/paused",
				data: { started }
			});
			return;
		}
		const t = this.store.getTurn(sessionId);
		if (!t || t.started_ms !== started) return;
		if ((t.last_report_ms ?? -1) >= started) return;
		const active = this.activeTasks(sessionId);
		if (!active.length) return;
		if (this.directEnabled && this.isUserTurn(sessionId, started)) {
			this.store.addEvent({
				at: bjtIso(this.clock()),
				session: sessionId,
				task: active[0].id,
				type: "reminder/user-turn",
				data: { started }
			});
			return;
		}
		const last = (await this.port.lastAssistantText(sessionId) ?? "（没有文字输出）").slice(0, 600);
		const text = `${sessionId} 一轮结束了，但没有用 master_report 回报（在途任务：${active.map((t) => `${t.id}[${t.state}]`).join("、")}）。它最后说：\n${last}`;
		try {
			this.enqueue({
				key: `idle:${sessionId}:${started}`,
				from: SYSTEM_ID,
				to: this.masterId,
				task: active[0].id,
				mode: "followup",
				text,
				label: "空闲提醒"
			});
		} catch {}
	}
	/** 用户直接在执行会话里说话，而它有在途任务 → 告诉总管一声（T003 教训：用户叫停而总管不知道）。 */
	onUserMessage(sessionId, messageId, text) {
		if (this.store.getSession(sessionId)?.role === "exec" && this.directEnabled) {
			const now = this.clock();
			this.store.addEvent({
				at: bjtIso(now),
				session: sessionId,
				task: this.activeTasks(sessionId)[0]?.id ?? null,
				type: "user/direct",
				data: {
					msg: messageId,
					ms: now,
					text: text.slice(0, 300)
				}
			});
			this.store.setMeta(`usermsg:${sessionId}`, String(now));
			const t = this.store.getTurn(sessionId);
			const end = Number(this.store.getMeta(`turnend:${sessionId}`) ?? 0);
			if (t?.started_ms && now - t.started_ms >= 0 && now - t.started_ms <= 1e4 && end < t.started_ms) {
				this.store.setMeta(`userturn:${sessionId}`, String(t.started_ms));
				this.store.setMeta(`usermsg:${sessionId}`, "");
			}
		}
		if (this.roleOf(sessionId) !== "exec") return;
		const active = this.activeTasks(sessionId);
		if (!active.length) return;
		try {
			this.enqueue({
				key: `userdirect:${messageId}`,
				from: SYSTEM_ID,
				to: this.masterId,
				task: active[0].id,
				mode: "inject",
				label: "用户直接指示",
				text: `用户直接在 ${sessionId} 里说了话（在途任务：${active.map((t) => t.id).join("、")}）。如果它改变了在途任务（叫停、改范围、改方向），按新情况调整：\n${text.slice(0, 1500)}`
			});
		} catch {}
	}
	/**
	* G11-1：接下来这一轮算用户开的（看板「回答等你定」直投成员时用：答案是用户给的，成员接着干、不回报也不叫醒总管）。
	* 和用户直接说话走同一个时间窗：USER_TURN_WINDOW_MS 内开始跑的那一轮。
	*/
	markUserOpened(sessionId) {
		if (this.directEnabled) this.store.setMeta(`usermsg:${sessionId}`, String(this.clock()));
	}
	/** G11-1：用户开的那一轮结束，成员的回答里写了「改了结论」⇒ 记一笔，巡检报给总管。 */
	async noteDirectReply(sessionId) {
		try {
			const text = await this.port.lastAssistantText(sessionId) ?? "";
			if (!/改了结论/.test(text)) return;
			const last = this.store.events({
				session: sessionId,
				type: "user/direct",
				limit: 1
			})[0];
			const msg = last ? JSON.parse(last.data).msg : null;
			this.store.addEvent({
				at: bjtIso(this.clock()),
				session: sessionId,
				task: last?.task ?? null,
				type: "user/direct-changed",
				data: {
					msg,
					excerpt: text.slice(0, 300)
				}
			});
		} catch {}
	}
	/** 会话刚被压缩：提醒它先读手册、任务书、回忆相关前情。 */
	onCompaction(sessionId, marker) {
		const role = this.roleOf(sessionId);
		if (!role) return;
		const row = this.store.getSession(sessionId);
		const hbRel = this.handbookFile(sessionId, row.handbook);
		const hb = this.opts.mem ? this.opts.mem.docs.abs(hbRel) : row.handbook ?? "（无）";
		const tasks = role === "master" ? this.store.listTasks().filter((t) => !TERMINAL_TASK_STATES.has(t.state)) : this.activeTasks(sessionId);
		const specs = tasks.map((t) => {
			const sp = this.spec(t.id);
			return sp && this.opts.mem ? `${t.id}：${this.opts.mem.docs.abs(sp.file)}` : "";
		}).filter(Boolean);
		const brief = this.compactBrief(sessionId, role, tasks, hbRel);
		const cut = brief.length > 3e3 ? `${brief.slice(0, COMPACT_BRIEF_MAX)}…\n（上面超过 ${COMPACT_BRIEF_MAX} 字已截断，全文见下面的手册和任务书）` : brief;
		try {
			this.enqueue({
				key: `compact:${sessionId}:${marker}`,
				from: SYSTEM_ID,
				to: sessionId,
				mode: "inject",
				label: "压缩后提醒",
				text: [
					`你刚被压缩过（摘要是有损的）。下面是插件按库里的状态给你的现状，先看这些再接着干：`,
					"",
					cut || "（没有在途任务，手册「标准做法」也还是空的）",
					"",
					`要细节时：① 专题手册全文 ${hb}；② ${specs.length ? `任务书：${specs.join("、")}` : "确认有没有在途任务（master_sessions / 任务书）"}；③ 对要动的地方 devlog_recall 一下。`
				].join("\n")
			});
		} catch {}
	}
	/** G14 ④：压缩后提醒里的现状：在途任务（目标、闸门、负责、最后一次回报）、还没答的等你定、手册「标准做法」原文。 */
	compactBrief(sessionId, role, tasks, hbRel) {
		const out = [];
		if (tasks.length) {
			out.push("【在途任务】");
			for (const t of tasks) {
				const goal = this.spec(t.id)?.body?.["目标"]?.replace(/\s+/g, " ").slice(0, 150);
				out.push(`- ${t.id}「${t.title}」［${t.state}${t.gate ? ` · 闸门 ${t.gate}` : ""} · 负责 ${t.owner}］${goal ? `目标：${goal}` : ""}`);
				const last = this.store.events({
					task: t.id,
					type: "task/report"
				}).at(-1);
				if (last) try {
					out.push(`  最后回报：${String(JSON.parse(last.data).line ?? "")}`);
				} catch {}
			}
		}
		const ids = new Set(tasks.map((t) => t.id));
		const asks = this.store.openAsks().filter((a) => role === "master" || ids.has(a.task));
		if (asks.length) out.push("【还没答的等你定】", ...asks.map((a) => `- ${a.code ?? `#${a.id}`}（${a.task}）${a.question}`), ...role === "master" ? ["（用户已经在对话里答过的，用 master_ask_close 结案）"] : []);
		const std = (this.opts.mem?.docs.read(hbRel))?.match(/\n## 标准做法\n([\s\S]*?)(?=\n## |$)/)?.[1]?.trim();
		if (std) out.push("【你的手册 · 标准做法】", std);
		return out.join("\n");
	}
	spec(task) {
		const v = this.store.getMeta(`spec:${task}`);
		return v ? JSON.parse(v) : void 0;
	}
	async specWrite(a, caller) {
		const mem = this.opts.mem;
		if (!mem) throw new ToolInputError("没有记忆层，不能写任务书");
		const task = str(a, "task", {
			required: true,
			pattern: /^T\d{3,}$/,
			hint: "重任务 T 编号"
		});
		const title = str(a, "title", {
			required: true,
			max: 120
		});
		const expected = str(a, "expected", {
			required: true,
			max: 120
		});
		const output = str(a, "output", { required: true });
		if (!path.isAbsolute(output)) throw new ToolInputError("output（产物目录）要写绝对路径");
		const resume = str(a, "resume", { required: true });
		const body = {};
		for (const k of SPEC_SECTIONS) body[k] = str(a, k, { required: true });
		const gates = parseGates(a.gates);
		const now = this.clock();
		const start = str(a, "start") ?? bjtStamp(now);
		const file = `tasks/${task}.md`;
		const prev = this.spec(task);
		const old = mem.docs.read(file);
		if (prev && !prev.body && old) for (const where of ["report", "review"]) {
			const t = old.match(new RegExp(`\n## ${where === "report" ? "执行回报" : "验收记录"}\n([\\s\\S]*?)(?=\n## (执行回报|验收记录)\n|$)`))?.[1]?.trim();
			if (t) this.store.addEvent({
				at: bjtIso(now),
				task,
				session: caller,
				type: "spec/line",
				data: {
					where,
					text: t,
					migrated: true
				}
			});
		}
		const plan = parsePlan(a);
		const acceptance = parseAcceptance(a.acceptance);
		const meta = {
			file,
			title,
			expected,
			output,
			resume,
			start,
			writtenAt: bjtStamp(now),
			caller,
			body,
			...plan ? { plan } : {},
			...acceptance.length ? { acceptance } : {}
		};
		this.store.setMeta(`spec:${task}`, JSON.stringify(meta));
		this.store.setGates(task, gates, bjtIso(now));
		this.store.addEvent({
			at: bjtIso(now),
			task,
			session: caller,
			type: old ? "spec/rewritten" : "spec/written",
			data: { file }
		});
		this.renderSpec(task);
		this.renderBoard();
		return {
			task,
			file: mem.docs.abs(file)
		};
	}
	/** 任务书整份从库里渲染：正文在 meta、回报 / 验收是只追加的 spec/line 事件。不从 Markdown 里读回任何状态。 */
	renderSpec(task) {
		const mem = this.opts.mem;
		const sp = this.spec(task);
		if (!mem || !sp?.body) return;
		const gates = this.store.gatesFor(task);
		const lines = (where) => this.store.events({
			task,
			type: "spec/line"
		}).map((e) => JSON.parse(e.data)).filter((d) => d.where === where).map((d) => escapeHeadings(String(d.text)));
		const content = [
			`# ${task} ${sp.title}`,
			"",
			`- 开始：${sp.start}`,
			`- 预计耗时：${sp.expected}`,
			`- 产物目录：${sp.output}`,
			`- 续跑方式：${sp.resume}`,
			`- 写于：${sp.writtenAt}（${sp.caller}）`,
			"",
			...SPEC_SECTIONS.flatMap((k) => [
				`## ${k}`,
				"",
				escapeHeadings(sp.body[k] ?? ""),
				""
			]),
			...sp.acceptance?.length ? [
				"## 验收条目",
				"",
				...sp.acceptance.flatMap((it) => [`- [${it.id}] ${escapeHeadings(it.text)}`, ...it.how ? [`  - 怎么验：${escapeHeadings(it.how)}`] : []]),
				""
			] : [],
			...sp.plan ? [
				"## 计划",
				"",
				`- depends_on: ${sp.plan.depends_on.length ? sp.plan.depends_on.join(", ") : "（无）"}`,
				`- layer: ${sp.plan.layer || "（由蓝图按拓扑深度派生）"}`,
				...sp.plan.budget ? [`- budget: ${sp.plan.budget}`] : [],
				...sp.plan.oracle ? [`- oracle: ${sp.plan.oracle}`] : [],
				""
			] : [],
			...gates.length ? [
				"## 闸门",
				"",
				...gates.flatMap((g) => [
					`### ${g.gate} — ${g.title}`,
					`- 产物：${g.produces ? escapeHeadings(g.produces) : "（验收时补）"}`,
					""
				])
			] : [],
			"## 执行回报",
			"",
			lines("report").join("\n"),
			"",
			"## 验收记录",
			"",
			lines("review").join("\n"),
			""
		].join("\n").replace(/\n{3,}/g, "\n\n");
		mem.docs.write(sp.file, content, "task");
	}
	appendSpec(task, where, text) {
		const mem = this.opts.mem;
		const sp = this.spec(task);
		if (!mem || !sp) return;
		if (sp.body) {
			this.store.addEvent({
				at: bjtIso(this.clock()),
				task,
				type: "spec/line",
				data: {
					where,
					text
				}
			});
			this.renderSpec(task);
			return;
		}
		const cur = mem.docs.read(sp.file) ?? "";
		const m = where === "report" ? cur.match(/\n## 执行回报\n([\s\S]*?)\n## 验收记录/) : void 0;
		const next = m ? cur.replace(m[0], `\n## 执行回报\n\n${[m[1].trim(), text].filter(Boolean).join("\n")}\n\n## 验收记录`) : `${cur.replace(/\n*$/, "\n")}${cur.match(/## 验收记录\n*$/) ? "\n" : ""}${text}\n`;
		mem.docs.write(sp.file, next, "task");
	}
	handbookFile(sessionId, configured) {
		return configured && !path.isAbsolute(configured) ? configured : `handbooks/${sessionId}.md`;
	}
	/** 手册骨架：建会话时就有（G3 真模型试用：守则让先读手册，文件却要等第一次 handbook_add 才出现）。已有就不动。 */
	ensureHandbook(sessionId) {
		const mem = this.opts.mem;
		const row = this.store.getSession(sessionId);
		if (!mem || !row) return;
		const file = this.handbookFile(sessionId, row.handbook);
		if (mem.docs.read(file) !== void 0) return;
		mem.docs.write(file, this.handbookSkeleton(sessionId, row.title), "handbook");
	}
	handbookSkeleton(sessionId, title) {
		return [
			`# ${sessionId} 专题经验手册`,
			"",
			`> 负责：${title}`,
			"> 每条 = 一句话结论 + 出处，不写流水账。",
			`> 最近更新：${bjtStamp(this.clock())}（建会话时生成）`,
			"",
			...HANDBOOK_SECTIONS.flatMap((k) => [`## ${k}`, ""]),
			""
		].join("\n");
	}
	async handbookAdd(a, caller) {
		const mem = this.opts.mem;
		if (!mem) throw new ToolInputError("没有记忆层，不能写手册");
		const section = str(a, "section", { required: true });
		if (!HANDBOOK_SECTIONS.includes(section)) throw new ToolInputError(`section 只能是：${HANDBOOK_SECTIONS.join("、")}`);
		const line = str(a, "line", {
			required: true,
			max: 200
		});
		if (line.includes("\n")) throw new ToolInputError("一条经验一行");
		const source = str(a, "source", {
			required: true,
			max: 200
		});
		const row = this.store.getSession(caller);
		const file = this.handbookFile(caller, row.handbook);
		const now = bjtStamp(this.clock());
		let cur = mem.docs.read(file) ?? this.handbookSkeleton(caller, row.title);
		cur = cur.replace(/> 最近更新：.*/, `> 最近更新：${now}`);
		const header = `## ${section}\n`;
		const entry = `- ${line} —— 出处 ${source}`;
		const i = cur.indexOf(header);
		if (i < 0) cur = `${cur.replace(/\n*$/, "\n")}\n${header}\n${entry}\n`;
		else {
			const after = cur.indexOf("\n## ", i + header.length);
			const end = after < 0 ? cur.length : after + 1;
			const body = cur.slice(i + header.length, end).trim();
			cur = `${cur.slice(0, i)}${header}\n${[body, entry].filter(Boolean).join("\n")}\n\n${cur.slice(end).replace(/^\n+/, "")}`;
		}
		mem.docs.write(file, cur, "handbook");
		this.store.addEvent({
			at: bjtIso(this.clock()),
			session: caller,
			type: "handbook/add",
			data: {
				file,
				section,
				line
			}
		});
		return {
			file: mem.docs.abs(file),
			section,
			line
		};
	}
	/** 任务板（只读视图）：真实来源是库。 */
	renderBoard() {
		const mem = this.opts.mem;
		if (!mem) return;
		const tasks = this.store.listTasks();
		const sessions = this.store.listSessions();
		const lines = [
			"# 任务板",
			"",
			`由 vssaros-master 插件生成，只读（真实来源是状态库）。更新：${bjtStamp(this.clock())}`,
			"",
			"## 重任务",
			"",
			"| 任务 | 负责 | 状态 | 闸门 | 标题 | 任务书 |",
			"|---|---|---|---|---|---|",
			...tasks.filter((t) => t.kind === "heavy").map((t) => `| ${t.id} | ${t.owner} | ${t.state} | ${t.gate ?? ""} | ${t.title} | ${this.spec(t.id) ? `tasks/${t.id}.md` : ""} |`),
			"",
			"## 轻任务",
			"",
			"| 任务 | 负责 | 状态 | 标题 |",
			"|---|---|---|---|",
			...tasks.filter((t) => t.kind === "light").map((t) => `| ${t.id} | ${t.owner} | ${t.state} | ${t.title} |`),
			"",
			"## 会话",
			"",
			"| 会话 | 角色 | 状态 | 工作目录 |",
			"|---|---|---|---|",
			...sessions.map((x) => `| ${x.id} | ${x.role} | ${x.status} | ${x.cwd} |`),
			"",
			"## 等你定",
			"",
			...this.store.openAsks().map((q) => `- #${q.id}（${q.task}）${q.question}`),
			""
		];
		mem.docs.write("board.md", lines.join("\n"), "board");
	}
	/** 插件内部发的系统消息（巡检、重活结束等）。 */
	systemNotify(input) {
		this.enqueue({
			key: input.key,
			from: SYSTEM_ID,
			to: input.to,
			task: input.task ?? null,
			mode: input.mode ?? "followup",
			text: input.text,
			label: input.label
		});
	}
	/** 用户在看板上把任务标完成 / 取消（终态）。通知总管（不唤醒）和负责的执行会话。 */
	userCloseTask(task, to, note) {
		const cur = this.requireTask(task);
		if (TERMINAL_TASK_STATES.has(cur.state)) throw new ToolInputError(`${task} 已经是「${cur.state}」`);
		const now = this.clock();
		const at = bjtIso(now);
		this.store.tx(() => {
			this.store.updateTask(task, { state: to }, at);
			this.store.addEvent({
				at,
				task,
				session: cur.owner,
				type: to === "完成" ? "task/user-done" : "task/user-cancel",
				data: {
					by: "user",
					note: note ?? null
				}
			});
		});
		const why = note ? `（用户说明：${note}）` : "";
		try {
			this.systemNotify({
				key: `user-${to}:${task}:${now}`,
				to: this.masterId,
				task,
				mode: "inject",
				label: "看板操作",
				text: `用户在看板把 ${task} 标为「${to}」${why}。`
			});
		} catch {}
		try {
			this.systemNotify({
				key: `user-${to}-owner:${task}:${now}`,
				to: cur.owner,
				task,
				mode: to === "取消" ? "followup" : "inject",
				label: "看板操作",
				text: to === "取消" ? `用户在看板取消了 ${task}${why}：停下手上与它有关的工作，不用再回报这个任务。` : `用户在看板把 ${task} 标为完成${why}。`
			});
		} catch {}
		this.renderBoard();
		return {
			task,
			state: to
		};
	}
	async heavyRun(a, caller) {
		if (this.botOf(caller)) throw new ToolInputError("受管 Bot 不允许使用重活命令");
		if (!this.opts.heavy) throw new ToolInputError("heavy_run 没有启用");
		const label = str(a, "label", {
			required: true,
			max: 60
		});
		const command = str(a, "command", {
			required: true,
			max: 4e3
		});
		const minFreeGb = typeof a.min_free_gb === "number" && a.min_free_gb > 0 ? a.min_free_gb : 4;
		const row = this.store.getSession(caller);
		return this.opts.heavy.submit({
			session: caller,
			label,
			command,
			cwd: row.cwd,
			minFreeGb
		});
	}
	/** G14 ③：成员只能取消自己提交的；总管能取消本项目花名册里的会话提交的（全局队列里别的项目的活不归它管）。 */
	async heavyCancel(a, caller) {
		const h = this.opts.heavy;
		if (!h?.cancel || !h.job) throw new ToolInputError("heavy_cancel 没有启用");
		const id = Number(a.id);
		if (!Number.isInteger(id) || id <= 0) throw new ToolInputError("id 要写 heavy_run 返回的数字编号");
		const j = h.job(id);
		if (!j) throw new ToolInputError(`没有重活 #${id}`);
		const role = this.roleOf(caller);
		if (role !== "master" && j.session !== caller) throw new ToolInputError(`重活 #${id} 是 ${j.session} 提交的，你只能取消自己提交的`);
		if (role === "master" && !this.store.getSession(j.session)) throw new ToolInputError(`重活 #${id} 是 ${j.session} 提交的，不是本项目的成员，不归你管`);
		try {
			return h.cancel(id, caller);
		} catch (e) {
			throw new ToolInputError(String(e.message ?? e));
		}
	}
	/** G14 ① ④：本项目成员的重活 + 插件读到的可用内存和口径。 */
	async heavyStatus(_caller) {
		const h = this.opts.heavy;
		if (!h?.jobs || !h.memory) throw new ToolInputError("heavy_status 没有启用");
		const now = this.clock();
		const mine = h.jobs().filter((j) => this.store.getSession(j.session));
		const live = mine.filter((j) => j.state === "queued" || j.state === "running");
		const recent = mine.filter((j) => j.state !== "queued" && j.state !== "running").slice(-10);
		const mins = (iso) => iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 6e4)) : null;
		return {
			...h.memory(),
			jobs: [...recent, ...live].sort((x, y) => x.id - y.id).map((j) => ({
				id: j.id,
				label: j.label,
				session: j.session,
				min_free_gb: j.min_free_gb,
				state: j.state,
				...j.state === "queued" ? { queued_min: mins(j.created_at) } : {},
				...j.state === "running" ? { running_min: mins(j.started_at) } : {}
			}))
		};
	}
	/** 面板 / 调试用的只读快照。 */
	snapshot() {
		return {
			now: bjtIso(this.clock()),
			sessions: this.sessions(),
			tasks: this.store.listTasks(),
			asks: this.store.openAsks(),
			deliveries: {
				pending: this.store.deliveriesByState("pending").length,
				error: this.store.deliveriesByState("error").map((d) => ({
					key: d.key,
					to: d.to_id,
					error: d.last_error
				}))
			},
			messages: this.store.recentMessages(30).map((m) => ({
				at: m.at,
				key: m.key,
				from: m.from_id,
				to: m.to_id,
				task: m.task,
				mode: m.mode,
				text: m.text.slice(0, 400)
			})),
			events: this.store.events({ limit: 40 })
		};
	}
};
/** G6-4：wt 是不是 root 这个仓库的 git worktree（git 公共目录相同，且 wt 本身是一个工作树的根）。 */
function sameRepoWorktree(wt, root) {
	try {
		const common = (d) => path.resolve(d, execFileSync("git", [
			"-C",
			d,
			"rev-parse",
			"--git-common-dir"
		], { encoding: "utf8" }).trim());
		const top = execFileSync("git", [
			"-C",
			wt,
			"rev-parse",
			"--show-toplevel"
		], { encoding: "utf8" }).trim();
		const real = process.platform === "win32" ? (p) => fs.realpathSync.native(p).toLowerCase() : (p) => fs.realpathSync(p);
		return real(top) === real(wt) && real(common(wt)) === real(common(root));
	} catch {
		return false;
	}
}
// src/doctor.ts
/**
* 自检（G5 B④）：只列问题，不自动修。总管工具 master_doctor 和命令行 lib/doctor.js 共用。
* 查：库与文件不一致、带外改动、投递卡住 / 出错、归属指向不存在的任务或会话、任务负责会话不在花名册或已关闭、
*     已结案任务还挂着等你定、任务书文件缺失、太久没有备份。
*/
function doctor(store, mem, o) {
	const out = [];
	const add = (kind, id, text) => out.push({
		key: `${kind}:${id}`,
		kind,
		text
	});
	const stuckMs = o.stuckMs ?? 6e5;
	if (mem) {
		const c = mem.check();
		for (const p of c.problems) add("mem", p, `记忆层：${p}`);
		for (const d of c.drift) add("drift", d.path, `带外改动：${d.path}（${d.problem === "missing" ? "被删了" : "被改了"}）`);
	}
	for (const d of store.deliveriesByState("error")) add("delivery-error", d.key, `投递失败（不再重试）：${d.key} → ${d.to_id}：${d.last_error ?? ""}`);
	for (const d of store.deliveriesByState("pending")) {
		const age = o.now - (Date.parse(d.created_at) || o.now);
		if (age > stuckMs) add("delivery-stuck", d.key, `投递卡住 ${Math.round(age / 6e4)} 分钟：${d.key} → ${d.to_id}（已试 ${d.attempts} 次${d.last_error ? `，最后错误 ${d.last_error}` : ""}）`);
	}
	const sessions = new Map(store.listSessions().map((s) => [s.id, s]));
	const tasks = new Map(store.listTasks().map((t) => [t.id, t]));
	for (const t of tasks.values()) {
		if (TERMINAL_TASK_STATES.has(t.state)) continue;
		const s = sessions.get(t.owner);
		if (!s) add("owner-missing", t.id, `任务 ${t.id}（${t.state}）的负责会话 ${t.owner} 不在花名册里`);
		else if (s.status === "closed") add("owner-closed", t.id, `任务 ${t.id}（${t.state}）的负责会话 ${t.owner} 已关闭`);
	}
	const rows = store.db.prepare("SELECT session, turn, task FROM turn_attrib").all();
	for (const r of rows) {
		if (!tasks.has(r.task)) add("attrib-task", `${r.session}:${r.turn}:${r.task}`, `归属指向不存在的任务：${r.session} 第 ${r.turn} 轮 → ${r.task}`);
		if (!sessions.has(r.session)) add("attrib-session", `${r.session}:${r.turn}`, `归属记录的会话不在花名册里：${r.session} 第 ${r.turn} 轮`);
	}
	for (const a of store.openAsks()) {
		const t = tasks.get(a.task);
		if (!t) add("ask-task", String(a.id), `等你定 ${a.code ?? `#${a.id}`} 指向不存在的任务 ${a.task}`);
		else if (TERMINAL_TASK_STATES.has(t.state)) add("ask-closed", String(a.id), `任务 ${a.task} 已「${t.state}」，等你定 ${a.code ?? `#${a.id}`} 还开着`);
	}
	if (mem) for (const t of tasks.values()) {
		const v = store.getMeta(`spec:${t.id}`);
		if (!v) continue;
		const file = JSON.parse(v).file;
		if (!fs.existsSync(mem.docs.abs(file))) add("spec-missing", t.id, `任务书文件不见了：${file}`);
	}
	if (o.backupDir) {
		const last = (fs.existsSync(o.backupDir) ? fs.readdirSync(o.backupDir).filter((d) => /^\d{8}$/.test(d)).sort() : []).at(-1);
		const lastMs = last ? Date.parse(`${last.slice(0, 4)}-${last.slice(4, 6)}-${last.slice(6, 8)}T00:00:00+08:00`) : NaN;
		const maxAge = o.backupMaxAgeMs ?? 2592e5;
		if (!last) add("backup", "none", `没有找到每日备份（${o.backupDir}）`);
		else if (o.now - lastMs > maxAge) add("backup", "old", `最近一次备份是 ${last}，已超过 ${Math.round(maxAge / 864e5)} 天`);
		else for (const f of ["master.db", "memory.db"]) if (!fs.existsSync(path.join(o.backupDir, last, f))) add("backup", `${last}:${f}`, `备份 ${last} 缺 ${f}`);
	}
	return out;
}
export { mentionsWord as S, bjtStamp as _, pausedInfo as a, Store as b, denyText as c, MEM_SELF_READ as d, SHELL_TOOL as f, bjtIso as g, messageIdOf as h, ToolInputError as i, fsConflict as l, SOURCE_KIND as m, Core as n, setPaused as o, Delivery as p, TERMINAL_TASK_STATES as r, CONFLICT_HINT as s, doctor as t, rel as u, systemClock as v, MemoryLayer as x, SCHEMA_VERSION as y };
