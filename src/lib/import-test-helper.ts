// Test helper: a whole import without HTTP, the browser side
// (import-client.ts) against the server functions (group-import.ts).
import {
  appendGroupImportChunk,
  finishGroupImport,
  startGroupImport,
} from '@/lib/group-import'
import { importChunkSchema, importStartSchema } from '@/lib/import-chunks'
import { runGroupImport } from '@/lib/import-client'
import type { GroupImportValues } from '@/lib/schemas'

export function importGroupForTest(values: GroupImportValues) {
  return runGroupImport(values, {
    start: (input) => startGroupImport(importStartSchema.parse(input)),
    chunk: (input) => appendGroupImportChunk(importChunkSchema.parse(input)),
    finish: ({ groupId, chunks }) => finishGroupImport(groupId, chunks),
  })
}
