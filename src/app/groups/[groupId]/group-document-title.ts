import { APP_NAME } from '@/lib/app-name'
import { useEffect } from 'react'

const SITE_SUFFIX = ` · ${APP_NAME}`

/** "Expenses · spl1t" with the group name: "Expenses · Trip · spl1t". */
export function titleWithGroupName(title: string, groupName: string): string {
  const groupSuffix = ` · ${groupName}${SITE_SUFFIX}`
  if (title.endsWith(groupSuffix) || !title.endsWith(SITE_SUFFIX)) return title
  return `${title.slice(0, -SITE_SUFFIX.length)}${groupSuffix}`
}

/** The title without the group name again, for when the group is renamed. */
export function titleWithoutGroupName(title: string, groupName: string) {
  const groupSuffix = ` · ${groupName}${SITE_SUFFIX}`
  if (!title.endsWith(groupSuffix)) return title
  return `${title.slice(0, -groupSuffix.length)}${SITE_SUFFIX}`
}

/**
 * Put the group name into the page title. Each page writes its own title
 * (PageTitle in src/app/app.tsx), so the name is added here, and added again
 * whenever a navigation writes the next page's title.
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
    return () => {
      observer.disconnect()
      document.title = titleWithoutGroupName(document.title, groupName)
    }
  }, [groupName])
}
