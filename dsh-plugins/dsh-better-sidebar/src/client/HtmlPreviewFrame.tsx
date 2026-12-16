/** Sandboxed HTML / Markdown previews keep their opaque origin. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { hostHttpBase, isDesktopShell } from './desktop-env.ts'
import { HTML_IFRAME_SANDBOX } from './html-preview.ts'
import { inlineHtmlDocument } from './html-preview-inline.ts'
import { referenceIndexFromMessage, type HtmlPreviewReferences } from './html-preview-references.ts'
import { htmlUrl } from './api.ts'
import { prepareHtmlNavigation } from './html-preview-navigation.ts'

export interface HtmlPreviewFrameProps {
  src: string
  title: string
  className?: string
  sandboxed: boolean
  baseUrl?: string
  onResolve?: (href: string) => Promise<unknown>
  scope?: { sessionId: string; cwd: string }
}
async function fetchInlineResource(url: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; mediaType: string } | undefined> {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-cache', signal })
  if (!response.ok) return undefined
  const mediaType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() || 'application/octet-stream'
  return { bytes: new Uint8Array(await response.arrayBuffer()), mediaType }
}
function key(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}
/** The blank navigation route only returns the verified file's own view. */
export function HtmlPreviewFrame(props: HtmlPreviewFrameProps): ReactNode {
  const { src, title, className, sandboxed, scope, onResolve } = props
  const baseUrl = props.baseUrl ?? hostHttpBase()
  const inline = sandboxed && isDesktopShell(baseUrl)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [blobUrl, setBlobUrl] = useState<string | undefined>()
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [attempt, setAttempt] = useState(0)
  const verify = useRef(onResolve)
  verify.current = onResolve
  const scopePayload = scope === undefined ? undefined : { sessionId: scope.sessionId, cwd: scope.cwd }
  const documentKey = `${src}|${scope?.sessionId ?? ''}|${scope?.cwd ?? ''}`
  useEffect(() => { setAttempt(0) }, [documentKey])
  useEffect(() => {
    setBlobUrl(undefined); setFailed(false); setError(undefined)
    if (!inline || scopePayload === undefined || !src.includes('/sidebar/html/')) return
    const controller = new AbortController()
    let cancelled = false
    let objectUrl: string | undefined
    let navigated = false
    // The plain changes viewer retains its exact legacy resource-only inlining.
    const references: HtmlPreviewReferences = { token: key(), scriptNonce: key(), targets: [] }
    const onMessage = (event: MessageEvent): void => {
      const frame = frameRef.current
      if (cancelled || objectUrl === undefined || frame === null || frame.src !== objectUrl || !frame.isConnected) return
      const index = referenceIndexFromMessage(event, frame.contentWindow, navigator.userActivation?.isActive === true, references.token, references.targets.length)
      const href = index === undefined ? undefined : references.targets[index]
      if (href === undefined || !href || navigated) return
      navigated = true
      void (async () => {
        try {
          const resolved = await verify.current?.(href)
          if (cancelled || typeof resolved !== 'object' || resolved === null || !('path' in resolved) || typeof resolved.path !== 'string' || resolved.path === '') {
            if (!cancelled) {
              navigated = false
              setError('This link could not be opened.')
            }
            return
          }
          // Parent-resolved files always go through the existing canonical route.
          // Replace the frame URL; the token only refers to its original document.
          setBlobUrl(htmlUrl(scopePayload, resolved.path).replace(/#.*$/, ''))
        } catch { navigated = false; if (!cancelled) setError('This link could not be opened.') }
      })()
    }
    void (async () => {
      try {
        const response = await fetch(src, { credentials: 'same-origin', cache: 'no-cache', signal: controller.signal })
        if (!response.ok) throw new Error('preview failed')
        const documentUrl = new URL(src, baseUrl)
        if (verify.current === undefined) {
          const inlined = await inlineHtmlDocument(await response.text(), documentUrl.href, url => fetchInlineResource(url, controller.signal))
          if (cancelled || controller.signal.aborted) return
          objectUrl = URL.createObjectURL(new Blob([inlined], { type: 'text/html;charset=utf-8' }))
          setBlobUrl(objectUrl)
          return
        }
        const directory = new URL('./', documentUrl)
        const context = new URL('__dsh_links__/__dsh_links__.html', directory)
        const framed = await inlineHtmlDocument(await response.text(), context.href, async url => {
          // The bridge document keeps the authored relative asset paths. Fetch
          // only files under the trusted page's own base, then strip the bridge
          // directory so sibling styles and images remain unchanged when inlined.
          const origin = new URL('', baseUrl)
          let asset: URL
          try { asset = new URL(url) } catch { return undefined }
          if (asset.protocol !== origin.protocol || asset.host !== origin.host || asset.username !== origin.username || asset.password !== origin.password) return undefined
          const bridgePrefix = new URL('__dsh_links__/', directory).pathname
          if (!asset.pathname.startsWith(bridgePrefix) || asset.search !== '' || asset.hash !== '') return undefined
          const relative = asset.pathname.slice(bridgePrefix.length)
          return fetchInlineResource(new URL(relative, directory).href, controller.signal)
        }, references)
        if (cancelled || controller.signal.aborted) return
        objectUrl = URL.createObjectURL(new Blob([framed], { type: 'text/html;charset=utf-8' }))
        window.addEventListener('message', onMessage)
        setBlobUrl(objectUrl)
      } catch { if (!controller.signal.aborted) setFailed(true) }
    })()
    return () => {
      cancelled = true
      window.removeEventListener('message', onMessage)
      controller.abort()
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [inline, src, baseUrl, scope?.sessionId, scope?.cwd, attempt])
  if (inline && blobUrl !== undefined && scopePayload !== undefined && blobUrl.startsWith("/sidebar/html/")) {
    return <HtmlPreviewFrame key={src} src={htmlUrl(scopePayload, blobUrl)} title={title} className={className} sandboxed={sandboxed} baseUrl={baseUrl} scope={scope} onResolve={onResolve} />
  }
  const failedRoute = failed ? src : undefined
  return (<>
    {error !== undefined && <div role="alert">{error} <button type="button" onClick={() => setAttempt(a => a + 1)}>Retry</button></div>}
    <iframe key={src} ref={frameRef} className={className} src={failedRoute ?? (inline ? blobUrl : src)} sandbox={sandboxed ? HTML_IFRAME_SANDBOX : undefined} referrerPolicy="no-referrer" allow="" title={title} />
  </>)
}
