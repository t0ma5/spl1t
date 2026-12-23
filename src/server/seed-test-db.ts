// Test helper: groups written straight to the tables, as the app would have
// left them (shares with their amounts, the ledger filled). Thousands of
// expenses through the API take minutes. Used by the jobs tests and benches
// and by scripts/seed-local.mjs.
import { expenseOwedAmounts } from '@/lib/balance-ledger'
import type { DatabaseSync } from '@/lib/db/sqlite-test-db'

export type SeedGroup = {
  id: string
  people?: number
  expenses?: number
  activities?: number
  /** Every n-th expense has a receipt photo row. */
  documentEvery?: number
  /** Open recurring expenses, due since `recurringSince`. */
  recurring?: number
  recurringSince?: string
  deletedAt?: string | null
  lastActivityAt?: string
  pinHash?: string | null
}

const pad = (n: number, width = 6) => String(n).padStart(width, '0')

/** A 21-character document id, as the upload makes them. */
export const seedDocId = (groupId: string, n: number) =>
  `${groupId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}D${pad(n, 12)}`
    .padEnd(21, 'x')
    .slice(0, 21)

const SPLITS = ['EVENLY', 'BY_SHARES', 'BY_PERCENTAGE', 'BY_AMOUNT'] as const

export function seedGroup(sqlite: DatabaseSync, group: SeedGroup) {
  const {
    id: g,
    people = 3,
    expenses = 0,
    activities = expenses,
    documentEvery = 0,
    recurring = 0,
    recurringSince = '2026-01-01T00:00:00.000Z',
    deletedAt = null,
    lastActivityAt = '2026-06-01T10:00:00.000Z',
    pinHash = null,
  } = group
  const run = (sql: string, ...args: (string | number | null)[]) =>
    sqlite.prepare(sql).run(...args)
  run(
    `INSERT INTO groups (id, name, information, currency, currency_code, pin_hash,
       version, created_at, last_activity_at, last_seen_at, deleted_at, balances_ready)
     VALUES (?, ?, ?, '€', 'EUR', ?, ?, '2023-06-01T00:00:00.000Z', ?, ?, ?, 1)`,
    g,
    `Group ${g} “quoted” 'single'`,
    expenses % 2 ? 'Line one\nLine two' : null,
    pinHash,
    expenses + 1,
    lastActivityAt,
    lastActivityAt,
    deletedAt,
  )
  const person = (p: number) => `${g}-p${pad(p, 3)}`
  for (let p = 0; p < people; p++) {
    run(
      `INSERT INTO participants (id, group_id, name, sort_order, payment_methods)
       VALUES (?, ?, ?, ?, ?)`,
      person(p),
      g,
      `Person ${p}`,
      p,
      p === 0 ? JSON.stringify([{ type: 'iban', value: 'XX00 1234' }]) : null,
    )
  }
  for (let t = 0; t < 3; t++) {
    run(
      `INSERT INTO tags (id, group_id, name, normalized_name) VALUES (?, ?, ?, ?)`,
      `${g}-t${t}`,
      g,
      `Tag ${t}`,
      `tag ${t}`,
    )
  }
  const expense = sqlite.prepare(
    `INSERT INTO expenses (id, group_id, expense_date, title, category_id, amount,
       original_amount, original_currency, conversion_rate, is_reimbursement,
       split_mode, created_at, notes, recurrence_rule, search_text,
       recurring_series_id, recurrence_interval, recurrence_end_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const paidBy = sqlite.prepare(
    'INSERT INTO expense_paid_by (expense_id, participant_id, amount) VALUES (?, ?, ?)',
  )
  const share = sqlite.prepare(
    'INSERT INTO expense_paid_for (expense_id, participant_id, shares, owed) VALUES (?, ?, ?, ?)',
  )
  const tag = sqlite.prepare(
    'INSERT INTO expense_tags (expense_id, tag_id) VALUES (?, ?)',
  )
  const document = sqlite.prepare(
    'INSERT INTO expense_documents (id, expense_id, url, width, height) VALUES (?, ?, ?, 800, 600)',
  )
  const link = sqlite.prepare(
    `INSERT INTO recurring_expense_links (id, group_id, current_frame_expense_id,
       next_expense_created_at, next_expense_date, anchor_day) VALUES (?, ?, ?, NULL, ?, ?)`,
  )
  const activity = sqlite.prepare(
    `INSERT INTO activities (id, group_id, time, activity_type, participant_id, expense_id, data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )

  for (let i = 0; i < expenses + recurring; i++) {
    const isRecurring = i >= expenses
    const id = `${g}-e${pad(i)}`
    // Several expenses share a day, and some a creation time too.
    const date = isRecurring
      ? recurringSince
      : new Date(Date.UTC(2024, 0, 1 + (i % 700))).toISOString()
    const created = new Date(
      Date.UTC(2024, 0, 1 + (i % 700), 0, 0, i % 3),
    ).toISOString()
    const amount = 1000 + i * 7
    const splitMode = SPLITS[i % 4]
    const foreign = i % 5 === 0
    const title = `Expense ${i} “é” 'q' "d"`
    const notes = i % 3 === 0 ? `Note\nwith a line break \\ and a tab\t.` : null
    expense.run(
      id,
      g,
      date,
      title,
      i % 40,
      amount,
      foreign ? amount * 3 : null,
      foreign ? 'USD' : null,
      // Values a double holds with more than 15 digits.
      foreign ? 1 / 3 + i * 0.1 : null,
      i % 11 === 0 ? 1 : 0,
      splitMode,
      created,
      notes,
      isRecurring ? 'MONTHLY' : null,
      `${title}\n${notes ?? ''}`.toLowerCase(),
      isRecurring ? `${g}-series${i}` : null,
      1,
      null,
    )
    paidBy.run(id, person(i % people), amount)
    // Not in the order of the ids: the split depends on the order.
    const paidFor = Array.from({ length: people }, (_, k) => ({
      participantId: person((i + people - 1 - k) % people),
      shares:
        splitMode === 'BY_AMOUNT'
          ? k === 0
            ? amount - (people - 1) * 100
            : 100
          : splitMode === 'EVENLY'
            ? 1
            : (k % 3) + 1,
    }))
    const owed = expenseOwedAmounts({ id, amount, splitMode, paidFor } as never)
    paidFor.forEach((row, k) =>
      share.run(id, row.participantId, row.shares, owed[k].owed),
    )
    if (i % 2 === 0) tag.run(id, `${g}-t${i % 3}`)
    if (i % 6 === 0) tag.run(id, `${g}-t${(i + 1) % 3}`)
    if (documentEvery && i % documentEvery === 0) {
      const docId = seedDocId(g, i)
      document.run(docId, id, `/api/groups/${g}/documents/${docId}`)
    }
    if (isRecurring) {
      link.run(`${g}-l${pad(i)}`, g, id, recurringSince, 1)
    }
  }
  for (let i = 0; i < activities; i++) {
    activity.run(
      `${g}-a${pad(i)}`,
      g,
      new Date(Date.UTC(2024, 0, 1 + (i % 700), 1, 0, i % 2)).toISOString(),
      i % 9 === 0 ? 'UPDATE_GROUP' : 'CREATE_EXPENSE',
      i % 4 === 0 ? null : person(i % people),
      i % 9 === 0 ? null : `${g}-e${pad(i % Math.max(1, expenses))}`,
      i % 9 === 0 ? null : `Expense ${i}`,
    )
  }
}

/** The sums of every participant, for all groups (as scripts/restore-db.mjs). */
export function fillSeedLedger(sqlite: DatabaseSync) {
  sqlite.exec(
    `DELETE FROM participant_balances;
     INSERT INTO participant_balances (group_id, participant_id, paid, owed)
     SELECT group_id, participant_id, SUM(paid), SUM(owed) FROM (
       SELECT e.group_id, pb.participant_id, pb.amount AS paid, 0 AS owed
       FROM expense_paid_by pb INNER JOIN expenses e ON e.id = pb.expense_id
       UNION ALL
       SELECT e.group_id, pf.participant_id, 0 AS paid, IFNULL(pf.owed, 0) AS owed
       FROM expense_paid_for pf INNER JOIN expenses e ON e.id = pf.expense_id
     ) GROUP BY group_id, participant_id;`,
  )
}

export function seedGroups(sqlite: DatabaseSync, groups: SeedGroup[]) {
  sqlite.exec('BEGIN')
  for (const group of groups) seedGroup(sqlite, group)
  fillSeedLedger(sqlite)
  sqlite.exec('COMMIT')
}
