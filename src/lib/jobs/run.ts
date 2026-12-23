// One run of the daily jobs, as the cron of the jobs Worker starts it every
// few minutes of the night. A run takes the state, gives the jobs that have
// work left a small step in turn while the run's budget lasts, and writes the
// state back. The next run starts with the next job. The limits it lives within, on
// Cloudflare's free plan: 10 ms of CPU and 50 calls to D1 and R2 together.
import {
  BACKUP_STEP_OPS,
  backupStep,
  resetBackup,
  type BackupStore,
} from '@/lib/jobs/backup'
import { CLEANUP_STEP_OPS, cleanupStep, resetCleanup } from '@/lib/jobs/cleanup'
import {
  RECEIPTS_STEP_OPS,
  receiptsStep,
  resetReceipts,
} from '@/lib/jobs/receipts'
import {
  RECURRING_STEP_OPS,
  recurringStep,
  resetRecurring,
} from '@/lib/jobs/recurring'
import {
  acquireJobsState,
  LostLeaseError,
  saveJobsState,
  type JobsState,
} from '@/lib/jobs/state'

/**
 * Calls to D1 and R2 a run may make, of the 50 a Worker gets: each step
 * says how many it makes at most, and a step only starts when that many are
 * left. Taking and saving the state are two more.
 */
export const RUN_OPS = 40
/**
 * Steps of one run. Few, because every cron run starts cold: with 4 steps
 * and backup slices twice as large, runs took 4 to 26 ms of CPU on
 * Cloudflare (10 are allowed), where the bench in Node says 2.
 */
export const RUN_STEPS = 2

type JobName = 'recurring' | 'cleanup' | 'receipts' | 'backup'

export type JobsRunResult =
  { ran: false } | { ran: true; steps: Record<JobName, number>; idle: boolean }

export async function runJobs(options: {
  now?: Date
  backups: BackupStore | null
}): Promise<JobsRunResult> {
  const now = options.now ?? new Date()
  const held = await acquireJobsState(now.getTime())
  // Another run is at work; the next cron tick tries again.
  if (!held) return { ran: false }
  const { state, rev } = held
  const day = now.toISOString().slice(0, 10)

  // A job starts over on a new day, once the day before is finished.
  if (state.recurring.done && state.recurring.day !== day) {
    state.recurring = resetRecurring(day)
  }
  if (state.cleanup.done && state.cleanup.day !== day) {
    state.cleanup = resetCleanup(state.cleanup, day)
  }
  if (state.receipts.done && state.receipts.day !== day) {
    state.receipts = resetReceipts(day)
  }
  if (state.backup.done && state.backup.day !== day) {
    state.backup = resetBackup(day, now)
  }

  let also: { key: string; value: string } | undefined
  const jobs: {
    name: JobName
    ops: number
    done: () => boolean
    step: () => Promise<void>
  }[] = [
    {
      name: 'recurring',
      ops: RECURRING_STEP_OPS,
      done: () => state.recurring.done,
      step: () => recurringStep(state.recurring, now),
    },
    {
      name: 'cleanup',
      ops: CLEANUP_STEP_OPS,
      done: () => state.cleanup.done,
      step: () => cleanupStep(state.cleanup, now),
    },
    {
      name: 'receipts',
      ops: RECEIPTS_STEP_OPS,
      done: () => state.receipts.done,
      step: () => receiptsStep(state.receipts, now),
    },
    {
      name: 'backup',
      ops: BACKUP_STEP_OPS,
      done: () => state.backup.done,
      step: async () => {
        also = (await backupStep(state.backup, now, options.backups)) ?? also
      },
    },
  ]

  const steps: Record<JobName, number> = {
    recurring: 0,
    cleanup: 0,
    receipts: 0,
    backup: 0,
  }
  const failed = new Set<JobName>()
  let ops = RUN_OPS
  let left = RUN_STEPS
  // In turn, so that no job waits for another to finish. A run has room for
  // some of them only, so each run starts one job further: taking and saving
  // the state raise `rev` by two.
  const first = Math.floor(rev / 2) % jobs.length
  const turns = [...jobs.slice(first), ...jobs.slice(0, first)]
  for (let progressed = true; progressed && left > 0;) {
    progressed = false
    for (const job of turns) {
      if (left <= 0 || job.done() || failed.has(job.name) || job.ops > ops) {
        continue
      }
      ops -= job.ops
      left -= 1
      steps[job.name] += 1
      progressed = true
      try {
        await job.step()
        delete state.errors[job.name]
      } catch (error) {
        // The others go on; this one tries the same step in the next run.
        failed.add(job.name)
        state.errors[job.name] = {
          at: now.toISOString(),
          message: String(error instanceof Error ? error.message : error).slice(
            0,
            300,
          ),
        }
        console.error(`jobs: ${job.name} failed`, error)
      }
    }
  }

  state.lease = 0
  try {
    await saveJobsState(state, rev, also)
  } catch (error) {
    // This run took longer than its lease and another one went on from the
    // old state: every step can be repeated, so nothing is lost.
    if (!(error instanceof LostLeaseError)) throw error
    console.error('jobs: state not saved,', error.message)
  }
  return { ran: true, steps, idle: jobs.every((job) => job.done()) }
}

export type { JobsState }
