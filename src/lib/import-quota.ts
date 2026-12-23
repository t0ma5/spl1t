import { IMPORT_ROWS_PER_DAY } from '@/lib/daily-limits'
import { getD1 } from '@/lib/db/client'

// What all imports of the day wrote, as one value in `app_state`:
// {"day":"2026-12-24","rows":1234}. A new UTC day starts at zero.

const today = (now: Date) => now.toISOString().slice(0, 10)

const USED = `CASE WHEN json_extract(value, '$.day') = ?1
                   THEN json_extract(value, '$.rows') ELSE 0 END`

/** True when `rows` more still fit into today's share. Counts nothing. */
export async function importRowsFit(
  rows: number,
  now = new Date(),
): Promise<boolean> {
  const db = await getD1()
  const row = await db
    .prepare(`SELECT ${USED} AS used FROM app_state WHERE key = 'import_rows'`)
    .bind(today(now))
    .first<{ used: number }>()
  return Number(row?.used ?? 0) + rows <= IMPORT_ROWS_PER_DAY
}

/**
 * Count `rows` against today's share before they are written. False, and
 * nothing counted, when they do not fit. One statement, so imports that run
 * at the same time cannot pass the limit together.
 */
export async function reserveImportRows(
  rows: number,
  now = new Date(),
): Promise<boolean> {
  if (rows > IMPORT_ROWS_PER_DAY) return false
  const db = await getD1()
  const { meta } = await db
    .prepare(
      `INSERT INTO app_state (key, value)
       VALUES ('import_rows', json_object('day', ?1, 'rows', ?2))
       ON CONFLICT(key) DO UPDATE
         SET value = json_object('day', ?1, 'rows', ${USED} + ?2)
         WHERE ${USED} + ?2 <= ?3`,
    )
    .bind(today(now), rows, IMPORT_ROWS_PER_DAY)
    .run()
  return meta.changes > 0
}
