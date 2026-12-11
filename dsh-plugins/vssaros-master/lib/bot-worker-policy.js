import fs from "node:fs";
import path from "node:path";

// 项目任务不能继承 Bot 工具中的任意命令、网络写入、委派或宽权限覆盖。
const FILE_READ = new Set(["read", "read_image"]);
const FILE_WRITE = new Set(["write", "edit", "apply_patch"]);
/** Paths named by one apply_patch operation; all must pass the same root/claim check. */
function patchPathsOf(input) {
	if (typeof input !== "string") return;
	const out = [];
	for (const line of input.split(/\r?\n/)) {
		const head = /^\*\*\* (?:Add|Delete|Update) File: (.+)$/.exec(line);
		if (head) { out.push(head[1]); continue; }
		const move = /^\*\*\* Move to: (.+)$/.exec(line);
		if (move) out.push(move[1]);
	}
	return out.length ? out : undefined;
}
export function managedBotToolKind(name) {
	if (FILE_WRITE.has(name)) return "write";
	if (FILE_READ.has(name) || name === "master_report") return "read";
}
const under = (root, file) => {
	const rel = path.relative(root, file);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// 新产物可以还不存在；必须用实际存在的祖先解析 symlink/junction，不接受其它 I/O 错误。
function physical(file) {
	try { return fs.realpathSync.native(file); } catch (error) {
		const parent = path.dirname(file);
		if (error.code !== "ENOENT" || parent === file) throw error;
		try { fs.lstatSync(file); } catch (statError) {
			if (statError.code !== "ENOENT") throw statError;
			return path.join(physical(parent), path.basename(file));
		}
		throw error;
	}
}

export function managedBotToolRefusal({ name, args = {}, cwd, writable, claims = [], protectedPaths = [], allowPaths = [] }) {
	if (name === "master_report") return;
	const kind = managedBotToolKind(name);
	if (!kind) return "受管 Bot 仅可使用项目文件工具和 master_report；本工具不在任务允许范围";
	const write = kind === "write";
	if (args?.sandbox_permissions != null || args?.workdir != null) return "受管 Bot 不允许覆盖会话沙箱或工作目录";
	const raws = name === "apply_patch" ? patchPathsOf(args?.input) : [args?.file_path ?? args?.path];
	if (!raws) return "受管 Bot 的补丁必须明确写出目标文件";
	try {
		const root = fs.realpathSync.native(cwd);
		for (const raw of raws) {
			if (typeof raw !== "string" || !raw.trim() || !cwd || raw.startsWith("~") || raw.includes("\0")) return "受管 Bot 需要明确的项目文件路径";
			// The host also recognizes root aliases and platform-specific path forms.
			// Only check paths whose interpretation is identical in both layers.
			const drive = /^[a-z]:/i.test(raw);
			if (raw !== raw.trim() || raw.startsWith("@") || (drive && (process.platform !== "win32" || !path.isAbsolute(raw))) || raw.slice(drive ? 2 : 0).includes(":")) return "受管 Bot 不接受根别名、盘符相对地址或文件流";
			const file = physical(path.resolve(root, raw));
			if (!under(root, file)) return "路径不在受管 Bot 的项目根内";
			if (protectedPaths.some(p => under(physical(p), file)) && !allowPaths.some(p => under(physical(p), file))) return "路径属于受保护状态，不能交给 Bot";
			if (write && (!writable || !claims.some(p => { const claim = physical(p); return under(root, claim) && under(claim, file); }))) return "写入需要 Bot 的项目写授权，且路径必须在当前任务认领内";
		}
	} catch { return "无法确认受管 Bot 的真实文件路径"; }
}
