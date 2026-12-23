// No imports here: vite.config.ts loads this file too.

export type MessageTree = { [key: string]: string | MessageTree }

/**
 * A translation with the English text for every key it lacks. Only objects
 * are merged; a translated text always wins.
 */
export function mergeMessages(
  fallback: MessageTree,
  translated: MessageTree,
): MessageTree {
  const merged: MessageTree = { ...fallback }
  for (const [key, value] of Object.entries(translated)) {
    const base = merged[key]
    merged[key] =
      typeof value === 'object' && typeof base === 'object'
        ? mergeMessages(base, value)
        : value
  }
  return merged
}
