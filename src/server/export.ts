import { getGroupForExport } from '@/lib/api'
import { assertExportAccess } from '@/lib/group-access'
import { readGroupMeta } from '@/lib/group-meta'
import { jsonResponse, type ApiEvent } from '@/server/handler'

const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * The whole group as JSON, for the "Export JSON" download and as the data the
 * browser builds the CSV export from. A group with a PIN needs the unlock
 * cookie, as every other read does.
 */
export async function handleExportJson({
  request,
  params,
}: ApiEvent): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }
  const notFound = () => jsonResponse({ error: 'Invalid group ID' }, 404)
  const groupId = typeof params.groupId === 'string' ? params.groupId : ''
  if (!GROUP_ID.test(groupId)) return notFound()
  // Read once: the checks and the export below share this copy.
  if (!(await readGroupMeta(groupId))) return notFound()
  if (!(await assertExportAccess(groupId))) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }
  // Null for a deleted group and for an import that is not finished.
  const group = await getGroupForExport(groupId)
  if (!group) return notFound()

  const date = new Date().toISOString().split('T')[0]
  return new Response(JSON.stringify(group), {
    headers: {
      'content-type': 'application/json',
      // Plain ASCII, so no filename encoding is needed.
      'content-disposition': `attachment; filename="Spliit Export - ${date}.json"`,
    },
  })
}
