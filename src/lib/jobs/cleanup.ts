import { PURGE_ROWS_PER_DAY } from '@/lib/daily-limits'
import { getRepository } from '@/lib/db'
import { deleteGroupDocuments } from '@/lib/documents'
import {
  daysAgo,
  IMPORT_IDLE_HOURS,
  INACTIVITY_MONTHS,
  monthsAgo,
  SOFT_DELETE_GRACE_DAYS,
} from '@/lib/group-lifecycle'
import type { CleanupState } from '@/lib/jobs/state'

/** Inactive groups soft-deleted by one step. */
const INACTIVE_PER_STEP = 100
/** Receipt photos of a purged group deleted by one step. */
const RECEIPTS_PER_STEP = 200
/**
 * Rows one purge step deletes. Each expense takes its payers, shares, tags
 * and link with it, and every index entry counts as a row written: some
 * 1,000 of the PURGE_ROWS_PER_DAY for a group of three. A group of 1,000
 * expenses is gone after a few nights; nobody can open it meanwhile.
 */
const PURGE_SLICE = { expenses: 50, activities: 150 }

/** D1 queries and store calls one step makes at most. */
export const CLEANUP_STEP_OPS = 6

/**
 * One slice of the daily cleanup:
 *  - soft-delete groups nobody opened or changed for 24 months;
 *  - drop rate-limit rows that ended a month ago;
 *  - purge groups deleted over 30 days ago, and imports that were abandoned:
 *    first the receipt photos, then the rows, a slice at a time.
 * Every part can be repeated and stopped anywhere.
 */
export async function cleanupStep(state: CleanupState, now: Date) {
  const repository = getRepository()
  if (!state.inactiveDone) {
    const changed = await repository.softDeleteInactiveGroups(
      now.toISOString(),
      monthsAgo(INACTIVITY_MONTHS, now).toISOString(),
      INACTIVE_PER_STEP,
    )
    state.softDeleted += changed
    state.inactiveDone = changed < INACTIVE_PER_STEP
    return
  }
  if (!state.attemptsDone) {
    state.prunedAttempts += await repository.prunePinAttempts(
      daysAgo(SOFT_DELETE_GRACE_DAYS, now).getTime(),
    )
    state.attemptsDone = true
    return
  }

  const expiredBefore = daysAgo(SOFT_DELETE_GRACE_DAYS, now).toISOString()
  // An import whose chunks are still arriving looks long deleted.
  const importIdle = new Date(
    now.getTime() - IMPORT_IDLE_HOURS * 60 * 60 * 1000,
  ).toISOString()
  if (!state.purging) {
    const [next] = await repository.listExpiredGroups(
      expiredBefore,
      importIdle,
      state.after,
      1,
    )
    if (!next) {
      state.done = true
      return
    }
    state.purging = next.id
  }
  const id = state.purging
  const finish = () => {
    state.after = id
    state.purging = null
  }
  // From here on nobody can restore the group: its photos go first.
  if (!(await repository.markGroupPurging(id, expiredBefore, importIdle))) {
    return finish()
  }
  const receipts = await deleteGroupDocuments(id, RECEIPTS_PER_STEP)
  if (receipts.more) return
  if (state.purgeRows >= PURGE_ROWS_PER_DAY) {
    // Tomorrow goes on with this group.
    state.done = true
    return
  }
  const result = await repository.purgeGroupSlice(id, PURGE_SLICE)
  state.purgeRows += result.rows
  if (result.state === 'more') return
  if (result.state === 'gone') state.purged += 1
  finish()
}

export function resetCleanup(state: CleanupState, day: string): CleanupState {
  return {
    day,
    done: false,
    inactiveDone: false,
    attemptsDone: false,
    after: '',
    purging: state.purging,
    purgeRows: 0,
    softDeleted: 0,
    purged: 0,
    prunedAttempts: 0,
  }
}

/**
 * The whole cleanup at once, for tests and scripts: the jobs Worker calls
 * `cleanupStep` a slice per run.
 */
export async function cleanupExpiredGroups(now = new Date()) {
  let state = resetCleanup(
    { purging: null } as CleanupState,
    now.toISOString().slice(0, 10),
  )
  for (let step = 0; !state.done && step < 100_000; step++) {
    await cleanupStep(state, now)
    // No daily limit here.
    state.purgeRows = 0
  }
  return {
    softDeleted: state.softDeleted,
    hardDeleted: state.purged,
    prunedPinAttempts: state.prunedAttempts,
    inactivityMonths: INACTIVITY_MONTHS,
  }
}
