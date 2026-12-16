import { isAbsolute } from 'node:path'
import { resolveReferenceFile } from './html-reference-path.ts'
import { SidebarError } from './wire.ts'

/** Plain hrefs stay file links: no routes, query strings or foreign schemes. */
export async function resolveHtmlLink(cwd: string, documentPath: string, href: string): Promise<{ path: string; line?: number }> {
  const raw = href.trim()
  const line = /^(.+)#L([1-9][0-9]*)$/.exec(raw)
  const pathname = line?.[1] ?? raw
  const lineNumber = line === null ? undefined : Number(line[2])
  if (line !== null && !Number.isSafeInteger(lineNumber)) throw new SidebarError('bad-request', 'invalid document link')
  if (!isAbsolute(cwd) || !isAbsolute(documentPath) || pathname === '' || raw.length > 8192
    || /[\u0000-\u001f?#\\]/u.test(pathname) || /^[a-z][a-z\d+.-]*:/i.test(pathname) || /^[a-z]:/i.test(pathname)) {
    throw new SidebarError('bad-request', 'invalid document link')
  }
  const parts = pathname.split('/').map(part => {
    let value: string
    try { value = decodeURIComponent(part).normalize('NFC') } catch { throw new SidebarError('bad-request', 'invalid document link') }
    if (value === '' || value.includes('/') || value.includes('\\') || /[\u0000-\u001f<>:"|?*]/u.test(value)) {
      throw new SidebarError('bad-request', 'invalid document link')
    }
    return value
  })
  return resolveReferenceFile(cwd, documentPath, parts, lineNumber)
}
