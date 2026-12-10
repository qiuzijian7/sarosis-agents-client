import { realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { parseHtmlReference } from './html-reference.ts'
import { SidebarError } from './wire.ts'

/** Resolve a clicked reference only within the server-selected session root.
 * General sidebar reads are intentionally NOT workspace-fenced. Resolve the
 * junction/symlink here and hand the opener the actual verified file path. */
export async function resolveHtmlReference(cwd: string, documentPath: string, href: string): Promise<{ path: string; line?: number }> {
  const parsed = parseHtmlReference(href)
  if (parsed === undefined || !isAbsolute(cwd) || !isAbsolute(documentPath) || !/^[.]html?$/i.test(extname(documentPath))) {
    throw new SidebarError('bad-request', 'invalid HTML file reference')
  }
  if (process.platform === 'win32' && parsed.parts.some(part => part !== '.' && part !== '..'
    && (/[. ]$|[<>"|*?]/.test(part) || /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:[.]|$)/i.test(part)))) {
    throw new SidebarError('bad-request', 'invalid Windows file reference')
  }
  const root = resolve(cwd)
  const document = resolve(documentPath)
  const target = resolve(dirname(document), ...parsed.parts)
  for (const path of [document, target]) {
    const rel = relative(root, path)
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new SidebarError('forbidden', 'HTML file reference is outside the workspace', 403)
    }
  }
  try {
    const canonicalRoot = await realpath(root)
    const prefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`
    const canonical = await Promise.all([realpath(document), realpath(target)] as const)
    // Keep the canonical casing too: Windows directories can be case-sensitive.
    if (canonical.some(path => path === canonicalRoot || !path.startsWith(prefix))) {
      throw new SidebarError('forbidden', 'HTML file reference is outside the workspace', 403)
    }
    const [, path] = canonical
    const stats = await Promise.all(canonical.map(path => stat(path)))
    if (stats.some(info => !info.isFile())) throw new SidebarError('bad-request', 'HTML reference does not name a file')
    return parsed.line === undefined ? { path } : { path, line: parsed.line }
  } catch (error) {
    if (error instanceof SidebarError) throw error
    throw new SidebarError('not-found', 'HTML reference file is unavailable', 404)
  }
}
