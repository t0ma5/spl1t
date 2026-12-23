import { materializeDueRecurring } from '@/lib/api'
import { getRepository } from '@/lib/db'
import type { RecurringState } from '@/lib/jobs/state'

/**
 * Occurrences one step creates for a group. A group that is behind (a daily
 * expense nobody looked at for months) gets this many per pass and the rest
 * in the next pass: building 10 expenses and their rows costs a third of a
 * millisecond (src/server/jobs.bench.test.ts), hundreds would cost many.
 */
export const RECURRING_MAX_NEW = 10
/** Passes through the due groups in one day. */
const RECURRING_MAX_PASSES = 40

/** D1 queries one step makes at most: the list, then check, read and write. */
export const RECURRING_STEP_OPS = 8

/**
 * Create the due occurrences of the next group that has any. The same thing
 * happens when a group is opened; this is for the groups nobody opens. The
 * write is guarded by the group version, so a run that repeats a step, or a
 * reader that got there first, creates nothing twice.
 */
export async function recurringStep(state: RecurringState, now: Date) {
  const [groupId] = await getRepository().listGroupIdsWithDueRecurring(
    now.toISOString(),
    { after: state.after, limit: 1 },
  )
  if (!groupId) {
    if (state.capped && state.passes < RECURRING_MAX_PASSES) {
      state.after = ''
      state.capped = false
      state.passes += 1
    } else {
      state.done = true
    }
    return
  }
  try {
    const created = await materializeDueRecurring(groupId, RECURRING_MAX_NEW)
    state.created += created
    if (created >= RECURRING_MAX_NEW) state.capped = true
  } catch (error) {
    // One broken group must not stop the others.
    state.failed += 1
    console.error('recurring: group failed', groupId, error)
  }
  state.after = groupId
}

export function resetRecurring(day: string): RecurringState {
  return {
    day,
    done: false,
    after: '',
    capped: false,
    passes: 0,
    created: 0,
    failed: 0,
  }
}

/** Every due group at once, for tests and scripts. */
export async function materializeAllDueRecurringExpenses(now = new Date()) {
  const state = resetRecurring(now.toISOString().slice(0, 10))
  let scanned = 0
  let updated = 0
  for (let step = 0; !state.done && step < 100_000; step++) {
    const before = state.created
    const at = state.after
    await recurringStep(state, now)
    if (state.after !== at && state.after !== '') scanned += 1
    if (state.created > before) updated += 1
  }
  return { scanned, updated, failed: state.failed }
}
