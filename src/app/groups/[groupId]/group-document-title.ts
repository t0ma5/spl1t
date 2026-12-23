'use client'

import { useEffect } from 'react'

const SITE_SUFFIX = ' · spli7'

/** "Expenses · spli7" with the group name: "Expenses · Trip · spli7". */
export function titleWithGroupName(title: string, groupName: string): string {
  const groupSuffix = ` · ${groupName}${SITE_SUFFIX}`
  if (title.endsWith(groupSuffix) || !title.endsWith(SITE_SUFFIX)) return title
  return `${title.slice(0, -SITE_SUFFIX.length)}${groupSuffix}`
}

/**
 * Put the group name into the page title. The server no longer knows the
 * name when it renders a page, so the browser adds it, and adds it again
 * whenever a navigation writes the next page's own title.
 */
export function useGroupDocumentTitle(groupName: string | undefined) {
  useEffect(() => {
    if (!groupName) return
    const apply = () => {
      const next = titleWithGroupName(document.title, groupName)
      if (next !== document.title) document.title = next
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return () => observer.disconnect()
  }, [groupName])
}
