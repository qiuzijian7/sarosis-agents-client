/** Host-supplied read-only view for the right-sidebar start directory. */
import { createElement } from 'react'
import css from './guide.module.css'
import type { SidebarPrefs } from '../../prefs-shared.ts'
export const __vssarosDirectoryGuide = '1'

interface Entry {
  key: string; kind: string; providerId: string; entryId: string
  title: () => string; description?: () => string; icon?: (props: { size: number }) => ReturnType<typeof createElement>
}
interface DirectoryProps {
  entries: readonly Entry[]
  isDirectoryEntryVisible: (entry: Entry) => boolean
  sessionId?: string
  useStore: (select: (state: { prefs: SidebarPrefs }) => SidebarPrefs) => SidebarPrefs
  useTabInfo?: (sessionId?: string) => { tab: { contentId: string; actions?: { openTab?: (kind: string, options: Record<string, unknown>) => void; close?: () => void } } } | undefined
}

/** Only invoked when the host installs a policy; native guide remains the default. */
export function DirectoryGuide(props: DirectoryProps): ReturnType<typeof createElement> | null {
  const info = props.useTabInfo?.(props.sessionId)
  const readPrefs = props.useStore
  const prefs = readPrefs(state => state.prefs)
  const tab = info?.tab
  if (tab === undefined || tab.contentId !== 'sidebar://guide') { return null }
  const shown = props.entries.filter(entry => props.isDirectoryEntryVisible(entry)).slice().sort((left, right) => {
    const lm = prefs.guideOrder.indexOf(left.key)
    const rm = prefs.guideOrder.indexOf(right.key)
    return (lm < 0 ? Number.MAX_SAFE_INTEGER : lm) - (rm < 0 ? Number.MAX_SAFE_INTEGER : rm)
  })
  const card = (entry: Entry) => createElement('div', { key: entry.key, className: css.card, 'data-sidebar-right-guide-entry': entry.kind },
    createElement('button', {
      type: 'button', className: css.cardMain, 'aria-label': entry.title(),
      onClick: () => {
        tab.actions?.openTab?.(entry.kind, { replaceTab: true })
        tab.actions?.close?.()
      },
    },
    createElement('span', { className: css.cardIcon, 'aria-hidden': 'true' }, entry.icon === undefined ? null : createElement(entry.icon, { size: 16 })),
    createElement('span', { className: css.cardText },
      createElement('span', { className: css.cardTitle }, entry.title()),
      entry.description === undefined ? null : createElement('span', { className: css.cardDesc }, entry.description()),
    ),
  ))
  return createElement('div', { className: css.root + ' ' + css.rootTop, 'data-dsh-guide-grid': 'true', 'data-vssaros-directory-filter': '1', 'aria-label': '功能入口' },
    createElement('div', { className: css.guide }, shown.map(card)),
  )
}
