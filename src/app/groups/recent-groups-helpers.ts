// Checked by hand, not with zod: these lists are read on the first screen,
// which would otherwise download zod before it can show anything.
export type RecentGroup = { id: string; name: string }
export type RecentGroups = RecentGroup[]

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The stored list if every entry is a group, without unknown properties. */
function parseRecentGroups(value: unknown): RecentGroups | null {
  if (!Array.isArray(value)) return null
  const groups: RecentGroups = []
  for (const entry of value) {
    if (!isObject(entry)) return null
    const { id, name } = entry
    if (typeof id !== 'string' || id.length < 1) return null
    if (typeof name !== 'string') return null
    groups.push({ id, name })
  }
  return groups
}

function parseStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  return value.every((entry) => typeof entry === 'string')
    ? (value as string[])
    : null
}

const STORAGE_KEY = 'recentGroups'
const STARRED_GROUPS_STORAGE_KEY = 'starredGroups'
const ARCHIVED_GROUPS_STORAGE_KEY = 'archivedGroups'

/**
 * Reads a JSON value from localStorage. Corrupt JSON (edited by hand, cut
 * short by a full disk) or unavailable storage reads as an empty list rather
 * than throwing on every page that lists groups.
 */
function readStoredJson(key: string): unknown {
  try {
    const json = localStorage.getItem(key)
    return json ? JSON.parse(json) : []
  } catch {
    return []
  }
}

export function getRecentGroups() {
  const groupsInStorageRaw = readStoredJson(STORAGE_KEY)
  return parseRecentGroups(groupsInStorageRaw) ?? []
}

export function saveRecentGroup(group: RecentGroup) {
  const recentGroups = getRecentGroups()
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify([group, ...recentGroups.filter((rg) => rg.id !== group.id)]),
  )
}

export function deleteRecentGroup(group: RecentGroup) {
  const recentGroups = getRecentGroups()
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(recentGroups.filter((rg) => rg.id !== group.id)),
  )
}

export function getStarredGroups() {
  const starredGroupsRaw = readStoredJson(STARRED_GROUPS_STORAGE_KEY)
  return parseStringList(starredGroupsRaw) ?? []
}

export function starGroup(groupId: string) {
  const starredGroups = getStarredGroups()
  localStorage.setItem(
    STARRED_GROUPS_STORAGE_KEY,
    JSON.stringify([...starredGroups, groupId]),
  )
}

export function unstarGroup(groupId: string) {
  const starredGroups = getStarredGroups()
  localStorage.setItem(
    STARRED_GROUPS_STORAGE_KEY,
    JSON.stringify(starredGroups.filter((g) => g !== groupId)),
  )
}

export function getArchivedGroups() {
  const archivedGroupsRaw = readStoredJson(ARCHIVED_GROUPS_STORAGE_KEY)
  return parseStringList(archivedGroupsRaw) ?? []
}

export function archiveGroup(groupId: string) {
  const archivedGroups = getArchivedGroups()
  localStorage.setItem(
    ARCHIVED_GROUPS_STORAGE_KEY,
    JSON.stringify([...archivedGroups, groupId]),
  )
}

export function unarchiveGroup(groupId: string) {
  const archivedGroups = getArchivedGroups()
  localStorage.setItem(
    ARCHIVED_GROUPS_STORAGE_KEY,
    JSON.stringify(archivedGroups.filter((g) => g !== groupId)),
  )
}
