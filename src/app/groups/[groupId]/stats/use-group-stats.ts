'use client'
import { loadGroupStats } from '@/lib/stats-rows'
import { trpc } from '@/trpc/client'
import { useQuery } from '@tanstack/react-query'
import { getQueryKey } from '@trpc/react-query'

/**
 * The rows every stats card and drill-down computes from, read once per
 * group: all of them share this one query, so opening a second view downloads
 * nothing. It sits under the `groups.stats` key, which every change of an
 * expense invalidates, and it is not one of the queries kept in localStorage
 * (src/trpc/query-client.ts). Data arrives only when all pages are in.
 */
export function useGroupStats(groupId: string) {
  const utils = trpc.useUtils()
  return useQuery({
    queryKey: getQueryKey(trpc.groups.stats.rows, { groupId }, 'query'),
    // No abort signal, like the other tRPC queries: a component that leaves
    // must not cancel the read the others wait for.
    queryFn: () =>
      loadGroupStats((cursor) =>
        utils.client.groups.stats.rows.query({ groupId, cursor }),
      ),
  })
}
