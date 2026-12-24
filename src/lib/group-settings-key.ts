type GroupSettings = {
  name: string
  information?: string | null
  currency: string
  currencyCode?: string | null
  defaultSplitMode?: string | null
  fixedExpenseDateGroups?: boolean | null
  participants: {
    id: string
    name: string
    paymentMethods?: readonly unknown[] | null
  }[]
}

/** What the API answers when the group changed since the form was loaded. */
export const GROUP_CHANGED = 'groupChanged'

/**
 * A fingerprint of everything the group settings form saves. The form sends
 * the one of the group it was opened with; when the stored group has another,
 * saving would undo someone else's change. The group's `version` cannot tell
 * that, because every expense raises it.
 */
export async function groupSettingsKey(group: GroupSettings): Promise<string> {
  const text = JSON.stringify([
    group.name,
    group.information || '',
    group.currency,
    group.currencyCode || '',
    group.defaultSplitMode || 'EVENLY',
    Boolean(group.fixedExpenseDateGroups),
    group.participants.map(({ id, name, paymentMethods }) => [
      id,
      name,
      paymentMethods ?? [],
    ]),
  ])
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
