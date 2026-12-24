import { fingerprint } from '@/lib/fingerprint'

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
  return fingerprint([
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
}
