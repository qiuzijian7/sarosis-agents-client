/** Strictly check every client TS/TSX source against the selected DSH runtime. */
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = process.env.DSH_SOURCE ?? join(homedir(), '.dsh/source/current')
const modules = process.env.DSH_NODE_MODULES ?? join(source, 'node_modules')
const typeModules = process.env.DSH_TYPECHECK_NODE_MODULES ?? join(root, 'node_modules')
const require = createRequire(join(typeModules, 'package.json'))
const ts = require('typescript')
const configFile = join(root, 'tsconfig.json')
const config = ts.readConfigFile(configFile, ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const paths = {
	'react': [join(typeModules, '@types/react/index.d.ts')],
	'react/*': [join(typeModules, '@types/react/*')],
	'react-dom': [join(typeModules, '@types/react-dom/index.d.ts')],
	'react-dom/*': [join(typeModules, '@types/react-dom/*')],
	'cordis': [join(modules, '@deepseek-ai/cordis/lib/types/index.d.ts')],
	'@deepseek-ai/*': [join(typeModules, '@deepseek-ai/*'), join(modules, '@deepseek-ai/*')],
}
// Published package exports must resolve to declarations, including the ./client subpath.
for (const directory of [modules, typeModules]) {
	const scope = join(directory, '@deepseek-ai')
	if (!existsSync(scope)) continue
	for (const name of readdirSync(scope)) {
		const packageDir = join(scope, name)
		const manifestPath = join(packageDir, 'package.json')
		if (!existsSync(manifestPath)) continue
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
		for (const [subpath, entry] of Object.entries(manifest.exports ?? {})) {
			if (!entry?.types) continue
			paths[manifest.name + (subpath === '.' ? '' : subpath.slice(1))] = [join(packageDir, entry.types)]
		}
	}
}
for (const [name, candidates] of Object.entries(paths)) {
	if (!name.includes('*') && !candidates.some(existsSync)) throw new Error(`Missing ${name}: ${candidates.join(', ')}`)
}
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, { paths }, configFile)
const program = ts.createProgram(parsed.fileNames, parsed.options)
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
const report = {
	runtimeModules: modules,
	typescript: ts.version,
	strict: parsed.options.strict,
	files: parsed.fileNames.map(file => file.slice(root.length + 1).replaceAll('\\', '/')),
	fileCount: parsed.fileNames.length,
	tsxCount: parsed.fileNames.filter(file => file.endsWith('.tsx')).length,
	errorCount: diagnostics.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error).length,
}
if (process.env.DSH_TYPECHECK_REPORT) {
	mkdirSync(dirname(process.env.DSH_TYPECHECK_REPORT), { recursive: true })
	writeFileSync(process.env.DSH_TYPECHECK_REPORT, JSON.stringify(report, null, 2) + '\n')
}
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
	getCanonicalFileName: file => file,
	getCurrentDirectory: () => root,
	getNewLine: () => '\n',
}))
console.log(JSON.stringify(report, null, 2))
process.exitCode = report.errorCount ? 1 : 0
