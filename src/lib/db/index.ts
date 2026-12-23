import { d1Repository } from '@/lib/db/d1'
import type { GroupRepository } from '@/lib/db/repository'

let override: GroupRepository | null = null

/** Tests swap in the memory repository (src/lib/db/memory.ts). */
export function setRepositoryForTests(repo: GroupRepository | null) {
  override = repo
}

export function getRepository(): GroupRepository {
  return override ?? d1Repository
}
