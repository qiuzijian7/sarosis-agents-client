import { parseHtmlReference } from '../html-reference.ts'

const MESSAGE_TYPE = 'dsh-sidebar-html-reference'
const INDEX_ATTRIBUTE = 'data-dsh-sidebar-reference-index'
export interface HtmlPreviewReferences {
  token: string
  scriptNonce: string
  targets: string[]
}

/** A click is just an index into the parent's current document table. */
export function referenceIndexFromMessage(event: any, frame: Window | null, active: boolean, token: string, count: number): number | undefined {
  if (!active || !event.isTrusted || frame === null || event.source !== frame || event.origin !== 'null') return undefined
  const data = event.data
  if (data === null || typeof data !== 'object' || Object.keys(data).length !== 3
    || data.type !== MESSAGE_TYPE || data.token !== token || typeof data.index !== 'number'
    || !Number.isSafeInteger(data.index) || data.index < 0 || data.index >= count) return undefined
  return data.index
}

/** The generated navigation route never crosses a network origin. Its frame
 * only has a display of the existing document and pointer gestures. The path
 * is resolved by the actual workspace resolver, never by this renderer. */
export function prepareHtmlNavigation(current: string, title: string): string {
  const esc = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><meta http-equiv="refresh" content="0;url=${esc(current)}">`
}

/** The frame is non-interactive when there is no usable document route. */
export function prepareHtmlPreviewReferences(doc: Document, references: HtmlPreviewReferences, sourceUrl: string): HTMLScriptElement | undefined {
  let source: URL
  try { source = new URL(sourceUrl) } catch { return undefined }
  if (source.protocol !== 'http:' && source.protocol !== 'https:' && source.protocol !== 'dsh-app:') return undefined
  const links = [...doc.querySelectorAll<HTMLAnchorElement>('a[href]')]
  const targets = links.map(link => {
    const raw = link.getAttribute('href') ?? ''
    if (link.hasAttribute('data-dsh-reference')) {
      const path = link.getAttribute('data-dsh-local-reference')
      if (path !== null && parseHtmlReference(path)) return path
      if (parseHtmlReference(raw.split('#')[0] ?? '')) return raw
    }
    if (raw.startsWith('#')) return ''
    // Only local file paths go through the parent's workspace resolver.
    // External URLs keep their authored href and behaviour.
    let resolved: URL
    try { resolved = new URL(raw, source) } catch { return '' }
    if (resolved.protocol !== source.protocol || resolved.host !== source.host || resolved.username !== source.username || resolved.password !== source.password) return ''
    return raw
  }).filter(Boolean)
  references.targets.splice(0, references.targets.length, ...targets)
  if (targets.length === 0) return undefined
  for (const link of links) {
    link.removeAttribute('data-dsh-reference'); link.removeAttribute('data-dsh-local-reference')
    link.removeAttribute('download'); link.removeAttribute('ping'); link.removeAttribute('target')
    const target = link.getAttribute('href') ?? ''
    if (target !== '#' && !target.startsWith('#') && targets.includes(target)) {
      link.setAttribute(INDEX_ATTRIBUTE, String(targets.indexOf(target)))
      link.setAttribute('href', '#')
    }
  }
  for (const script of doc.querySelectorAll('script, iframe, frame')) script.remove()
  for (const meta of doc.querySelectorAll('meta[http-equiv]')) { if ((meta.getAttribute('http-equiv') ?? '').toLowerCase() === 'refresh') meta.remove() }
  const script = doc.createElement('script')
  script.nonce = references.scriptNonce
  script.textContent = `document.addEventListener('click',event=>{
    const a=event.target?.closest?.('a[href]'); if(!a) return
    const indexed=a.hasAttribute(${JSON.stringify(INDEX_ATTRIBUTE)}); if(indexed) event.preventDefault()
    if(!event.isTrusted||!navigator.userActivation?.isActive||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey) return
    if(!indexed){ const hash=a.getAttribute('href'); if(!hash?.startsWith('#')) return; event.preventDefault(); const target=document.getElementById(decodeURIComponent(hash.slice(1))); if(target) target.scrollIntoView(); return }
    parent.postMessage({type:${JSON.stringify(MESSAGE_TYPE)},token:${JSON.stringify(references.token)},index:Number(a.getAttribute(${JSON.stringify(INDEX_ATTRIBUTE)}))},'*')
  },true)`
  return script
}
