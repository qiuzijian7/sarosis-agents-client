/** The narrow href grammar shared by the preview and the host. The public
 * artifact keeps real relative hrefs; only the sandbox copy rewrites them. */
function hasControl(value: string, limit: number): boolean {
  return Array.from(value).some(character => character.charCodeAt(0) <= limit || character.charCodeAt(0) === 127)
}

export function parseHtmlReference(href: string): { parts: string[]; line?: number } | undefined {
  if (href.length > 8192 || href.includes(String.fromCharCode(92)) || href.includes('?') || hasControl(href, 32)) return undefined
  const hash = href.indexOf('#')
  const path = hash < 0 ? href : href.slice(0, hash)
  const fragment = hash < 0 ? undefined : href.slice(hash + 1)
  if (fragment !== undefined && !/^L[1-9][0-9]*$/.test(fragment)) return undefined
  const line = fragment === undefined ? undefined : Number(fragment.slice(1))
  if (line !== undefined && !Number.isSafeInteger(line)) return undefined
  try {
    const parts = path.split('/').map(raw => {
      const part = decodeURIComponent(raw)
      // An encoded separator or scheme must not change the path structure.
      if (part === '' || part.includes('/') || part.includes(String.fromCharCode(92)) || part.includes(':') || hasControl(part, 31)
        || ((part === '.' || part === '..') && part !== raw)) throw new Error('invalid segment')
      return part
    })
    if (parts.at(-1) === '.' || parts.at(-1) === '..') return undefined
    return line === undefined ? { parts } : { parts, line }
  } catch {
    return undefined
  }
}
