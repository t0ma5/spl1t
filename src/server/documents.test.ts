/**
 * @jest-environment node
 */
// The two receipt routes as a Pages Function runs them, on the real SQL and
// a bucket in memory: who may upload and view, what is refused, and what the
// answer carries.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `dc${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)
// The binding is the store itself here.
jest.mock('./r2-documents', () => ({
  documentStoreOf: (bucket: unknown) => bucket ?? null,
}))

import {
  MAX_DOCUMENT_BYTES,
  MAX_GROUP_RECEIPT_BYTES,
  MAX_GROUP_RECEIPT_WRITES,
} from '@/lib/documents'
import { runGroupImport, type ImportApi } from '@/lib/import-client'
import { groupImportSchema } from '@/lib/schemas'
import {
  callRoute,
  createTestGroup,
  db,
  expenseForm,
  exportJson,
  migrate,
  mutate,
  query,
  setPin,
  type CallOptions,
} from '@/server/api-test-helper'
import { handleDocumentUpload, handleDocumentView } from '@/server/documents'
import { memoryDocumentStore } from '@/server/test-stores'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(500).fill(7)])
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2,
])
const WEBP = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 rest of the file')

let memory: ReturnType<typeof memoryDocumentStore>
const env = () => ({ RECEIPTS: memory.store as never })

beforeEach(() => {
  migrate()
  memory = memoryDocumentStore()
})

type UploadOptions = CallOptions & {
  size?: string | null
  query?: string
  method?: string
}

function upload(
  groupId: string,
  bytes: Uint8Array,
  {
    size,
    query = '?width=800&height=600',
    method = 'POST',
    ...options
  }: UploadOptions = {},
) {
  const headers = new Headers(options.headers)
  if (options.cookie) headers.set('cookie', options.cookie)
  // A browser sends the length of a Blob body by itself.
  if (size !== null)
    headers.set('content-length', size ?? String(bytes.byteLength))
  // What the browser says the file is must not matter.
  headers.set('content-type', 'text/html')
  const request = new Request(
    `http://spl1t.test/api/groups/${groupId}/documents${query}`,
    {
      method,
      headers,
      body: method === 'POST' ? bytes : undefined,
      duplex: 'half',
    } as RequestInit,
  )
  return callRoute(
    handleDocumentUpload,
    request,
    { groupId },
    { env: env(), ...options },
  )
}

function view(groupId: string, docId: string, options: CallOptions = {}) {
  const headers = new Headers(options.headers)
  if (options.cookie) headers.set('cookie', options.cookie)
  return callRoute(
    handleDocumentView,
    new Request(`http://spl1t.test/api/groups/${groupId}/documents/${docId}`, {
      headers,
    }),
    { groupId, docId },
    { env: env(), ...options },
  )
}

const uploaded = (answer: { body: string }) =>
  JSON.parse(answer.body) as {
    id: string
    url: string
    width: number
    height: number
  }

const fileRows = () =>
  db.sqlite.prepare('SELECT doc_id, bytes FROM receipt_files').all() as {
    doc_id: string
    bytes: number
  }[]

describe('uploading a receipt photo', () => {
  it('stores the file as it came and answers the document to attach', async () => {
    const group = await createTestGroup()
    const before = db.queries
    const calls = memory.counters.calls
    const answer = await upload(group.groupId, JPEG)
    expect(answer.status).toBe(200)
    const document = uploaded(answer)
    expect(document).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{21}$/),
      url: `/api/groups/${group.groupId}/documents/${document.id}`,
      width: 800,
      height: 600,
    })
    const object = memory.objects.get(
      `receipts/${group.groupId}/${document.id}`,
    )
    expect(object?.bytes).toEqual(JPEG)
    // The type found in the bytes, not the one the request claimed.
    expect(object?.contentType).toBe('image/jpeg')
    expect(fileRows()).toEqual([
      { doc_id: document.id, bytes: JPEG.byteLength },
    ])
    // Far from the 50 a request may make.
    expect(db.queries - before).toBeLessThanOrEqual(6)
    expect(memory.counters.calls - calls).toBe(1)
  })

  it('takes JPEG, PNG and WebP, and nothing else', async () => {
    const group = await createTestGroup()
    for (const [bytes, type] of [
      [JPEG, 'image/jpeg'],
      [PNG, 'image/png'],
      [WEBP, 'image/webp'],
    ] as const) {
      const answer = await upload(group.groupId, bytes)
      expect(answer.status).toBe(200)
      expect(
        memory.objects.get(`receipts/${group.groupId}/${uploaded(answer).id}`)
          ?.contentType,
      ).toBe(type)
    }
    const stored = memory.objects.size
    for (const text of [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
      '<!doctype html><script>alert(1)</script>',
      '%PDF-1.7 a document',
      'GIF89a an animation',
      'MZ a program for Windows',
      'x',
    ]) {
      const answer = await upload(
        group.groupId,
        new TextEncoder().encode(text),
        {
          headers: { 'content-type': 'image/jpeg' },
        },
      )
      expect([text, answer.status]).toEqual([text, 415])
    }
    expect(memory.objects.size).toBe(stored)
    expect(fileRows()).toHaveLength(stored)
  })

  it('refuses a file that is too large before reading it', async () => {
    const group = await createTestGroup()
    const calls = memory.counters.calls
    const answer = await upload(group.groupId, JPEG, {
      size: String(MAX_DOCUMENT_BYTES + 1),
    })
    expect(answer.status).toBe(413)
    expect(
      (await upload(group.groupId, JPEG, { size: String(MAX_DOCUMENT_BYTES) }))
        .status,
    ).not.toBe(413)
    expect((await upload(group.groupId, JPEG, { size: null })).status).toBe(411)
    expect((await upload(group.groupId, JPEG, { size: '12abc' })).status).toBe(
      411,
    )
    expect(
      (await upload(group.groupId, new Uint8Array(), { size: '0' })).status,
    ).toBe(400)
    expect(memory.objects.size).toBe(0)
    // Only the upload whose length was a lie reached the store, and failed.
    expect(memory.counters.calls - calls).toBe(1)
    expect(fileRows()).toEqual([])
  })

  it('stores nothing when the body is longer or shorter than it said', async () => {
    const group = await createTestGroup()
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    for (const size of [JPEG.byteLength - 100, JPEG.byteLength + 100]) {
      const answer = await upload(group.groupId, JPEG, { size: String(size) })
      expect(answer.status).toBe(500)
    }
    error.mockRestore()
    expect(memory.objects.size).toBe(0)
    // The room that was booked is free again.
    expect(fileRows()).toEqual([])
    expect(
      db.sqlite
        .prepare("SELECT value FROM app_state WHERE key = 'receipt_bytes'")
        .get(),
    ).toEqual({ value: '0' })
  })

  it('needs the size of the picture', async () => {
    const group = await createTestGroup()
    for (const query of [
      '',
      '?width=800',
      '?width=0&height=600',
      '?width=a&height=b',
      '?width=800&height=99999',
    ])
      expect((await upload(group.groupId, JPEG, { query })).status).toBe(400)
  })

  it('needs the group, and its PIN when it has one', async () => {
    const group = await createTestGroup()
    const other = await createTestGroup('Other')
    expect((await upload('nobody', JPEG)).status).toBe(404)
    expect((await upload('a b', JPEG)).status).toBe(404)

    const cookie = await setPin(group)
    const otherCookie = await setPin(other)
    expect((await upload(group.groupId, JPEG)).status).toBe(401)
    expect(
      (await upload(group.groupId, JPEG, { cookie: otherCookie })).status,
    ).toBe(401)
    expect(memory.objects.size).toBe(0)
    expect((await upload(group.groupId, JPEG, { cookie })).status).toBe(200)

    await mutate(
      'groups.softDelete',
      { groupId: other.groupId },
      { cookie: otherCookie },
    )
    expect(
      (await upload(other.groupId, JPEG, { cookie: otherCookie })).status,
    ).toBe(404)
  })

  it('is for this site’s own pages only', async () => {
    const group = await createTestGroup()
    for (const site of ['cross-site', 'same-site', 'none'])
      expect(
        (
          await upload(group.groupId, JPEG, {
            headers: { 'sec-fetch-site': site },
          })
        ).status,
      ).toBe(403)
    expect(
      (
        await upload(group.groupId, JPEG, {
          headers: { 'sec-fetch-site': 'same-origin' },
        })
      ).status,
    ).toBe(200)
    expect((await upload(group.groupId, JPEG, { method: 'GET' })).status).toBe(
      405,
    )
  })

  it('stops one address after 20 uploads in an hour', async () => {
    const group = await createTestGroup()
    const headers = { 'cf-connecting-ip': '203.0.113.9' }
    for (let i = 0; i < 20; i++)
      expect((await upload(group.groupId, JPEG, { headers })).status).toBe(200)
    expect((await upload(group.groupId, JPEG, { headers })).status).toBe(429)
    // Another address is not held up by it.
    expect(
      (
        await upload(group.groupId, JPEG, {
          headers: { 'cf-connecting-ip': '203.0.113.10' },
        })
      ).status,
    ).toBe(200)
    expect(memory.objects.size).toBe(21)
  })

  it('answers 507 when the group has no room or no uploads left', async () => {
    const group = await createTestGroup()
    db.sqlite
      .prepare(
        `INSERT INTO receipt_files (group_id, doc_id, bytes, created_at)
         VALUES (?, 'big', ?, '2026-01-01T00:00:00.000Z')`,
      )
      .run(group.groupId, MAX_GROUP_RECEIPT_BYTES - 100)
    expect((await upload(group.groupId, JPEG)).status).toBe(507)
    expect(memory.objects.size).toBe(0)

    const other = await createTestGroup('Other')
    db.sqlite
      .prepare(
        `INSERT INTO pin_attempts (group_id, client_key, window_start, fail_count)
         VALUES ('rate-limit-receipt-writes', ?, ?, ?)`,
      )
      .run(`group:${other.groupId}`, Date.now(), MAX_GROUP_RECEIPT_WRITES)
    expect((await upload(other.groupId, JPEG)).status).toBe(507)
    expect(memory.objects.size).toBe(0)
  })

  it('is off without the bucket', async () => {
    const group = await createTestGroup()
    const answer = await upload(group.groupId, JPEG, {
      env: { RECEIPTS: undefined },
    })
    expect(answer.status).toBe(404)
    expect(
      (
        await view(group.groupId, 'A'.repeat(21), {
          env: { RECEIPTS: undefined },
        })
      ).status,
    ).toBe(404)
  })
})

describe('viewing a receipt photo', () => {
  it('streams the file with headers that let it do nothing but show', async () => {
    const group = await createTestGroup()
    const document = uploaded(await upload(group.groupId, PNG))
    const before = db.queries
    const calls = memory.counters.calls
    const answer = await view(group.groupId, document.id)
    expect(answer.status).toBe(200)
    expect(new Uint8Array(await answer.response.arrayBuffer())).toEqual(PNG)
    expect(Object.fromEntries(answer.response.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(PNG.byteLength),
      'content-disposition': `inline; filename="receipt-${document.id}.png"`,
      'cache-control': 'private, max-age=3600',
      'content-security-policy':
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    })
    expect(answer.response.headers.get('set-cookie')).toBeNull()
    expect(db.queries - before).toBeLessThanOrEqual(2)
    expect(memory.counters.calls - calls).toBe(1)

    // The browser's copy is still good: no body is sent again.
    const again = await view(group.groupId, document.id, {
      headers: { 'if-none-match': answer.response.headers.get('etag')! },
    })
    expect(again.status).toBe(304)
    expect(again.body).toBe('')
    expect(again.response.headers.get('cache-control')).toBe(
      'private, max-age=3600',
    )
  })

  it('needs the PIN of the group the photo is in', async () => {
    const group = await createTestGroup()
    const document = uploaded(await upload(group.groupId, JPEG))
    const cookie = await setPin(group)
    const other = await createTestGroup('Other')
    const otherCookie = await setPin(other)

    const locked = await view(group.groupId, document.id)
    expect(locked.status).toBe(401)
    expect(locked.response.headers.get('content-type')).toBe('application/json')
    expect(locked.response.headers.get('cache-control')).toBe('no-store')
    expect(
      (await view(group.groupId, document.id, { cookie: otherCookie })).status,
    ).toBe(401)
    // An earlier copy in the cache does not help either.
    expect(
      (
        await view(group.groupId, document.id, {
          headers: { 'if-none-match': '*' },
        })
      ).status,
    ).toBe(401)
    expect((await view(group.groupId, document.id, { cookie })).status).toBe(
      200,
    )
  })

  it('cannot reach the photo of another group', async () => {
    const group = await createTestGroup()
    const other = await createTestGroup('Other')
    const document = uploaded(await upload(group.groupId, JPEG))
    await setPin(group)
    // The id is right, the group is one the caller may open: still not there.
    expect((await view(other.groupId, document.id)).status).toBe(404)
    for (const docId of [
      'short',
      '../'.repeat(7),
      `..%2F${group.groupId}%2Fabcdefghi`,
      'A'.repeat(22),
    ])
      expect((await view(other.groupId, docId)).status).toBe(404)
    expect((await view('nobody', document.id)).status).toBe(404)
    expect(
      (await view(`${other.groupId}/../${group.groupId}`, document.id)).status,
    ).toBe(404)
  })

  it('is gone with its group', async () => {
    const group = await createTestGroup()
    const document = uploaded(await upload(group.groupId, JPEG))
    await mutate('groups.softDelete', { groupId: group.groupId })
    expect((await view(group.groupId, document.id)).status).toBe(404)
  })
})

describe('a receipt photo on an expense', () => {
  it('is attached, replaced and deleted with the expense', async () => {
    const group = await createTestGroup()
    const first = uploaded(await upload(group.groupId, JPEG))
    const created = await mutate<{ expenseId: string }>(
      'groups.expenses.create',
      {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, { documents: [first] }),
      },
      { env: env() },
    )
    expect(created.status).toBe(200)
    const read = async () =>
      (
        await query(
          'groups.expenses.get',
          { groupId: group.groupId, expenseId: created.data.expenseId },
          { env: env() },
        )
      ).data.expense.documents as { id: string; url: string }[]
    expect(await read()).toEqual([expect.objectContaining(first)])

    // Replace: the new photo is stored, the old one is deleted.
    const second = uploaded(await upload(group.groupId, PNG))
    const updated = await mutate(
      'groups.expenses.update',
      {
        groupId: group.groupId,
        expenseId: created.data.expenseId,
        expenseFormValues: expenseForm(group, { documents: [second] }),
      },
      { env: env() },
    )
    expect(updated.status).toBe(200)
    expect((await read()).map((document) => document.id)).toEqual([second.id])
    expect((await view(group.groupId, first.id)).status).toBe(404)
    expect((await view(group.groupId, second.id)).status).toBe(200)
    expect(Array.from(memory.objects.keys())).toEqual([
      `receipts/${group.groupId}/${second.id}`,
    ])

    await mutate(
      'groups.expenses.delete',
      { groupId: group.groupId, expenseId: created.data.expenseId },
      { env: env() },
    )
    expect(memory.objects.size).toBe(0)
    expect(fileRows()).toEqual([])
  })

  it('cannot be a photo of another group', async () => {
    const group = await createTestGroup()
    const other = await createTestGroup('Other')
    const foreign = uploaded(await upload(other.groupId, JPEG))
    const created = await mutate(
      'groups.expenses.create',
      {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, { documents: [foreign] }),
      },
      { env: env() },
    )
    expect(created.status).not.toBe(200)
  })
})

describe('importing a group that has receipt photos', () => {
  const importApi = (options: CallOptions): ImportApi => {
    const call = async <T>(name: string, input: unknown) => {
      const result = await mutate<T>(name, input, options)
      if (result.error) throw new Error(result.error.message)
      return result.data
    }
    return {
      start: (input) => call('groups.import.start', input),
      chunk: (input) => call('groups.import.chunk', input),
      finish: (input) => call('groups.import.finish', input),
    }
  }

  async function groupWithPhoto() {
    const group = await createTestGroup()
    const photo = uploaded(await upload(group.groupId, JPEG))
    await mutate(
      'groups.expenses.create',
      {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, { documents: [photo] }),
      },
      { env: env() },
    )
    return { group, photo }
  }

  it('copies them, within the limits of a request', async () => {
    const { group, photo } = await groupWithPhoto()
    const file = groupImportSchema.parse(
      JSON.parse((await exportJson(group.groupId)).body),
    )
    const before = db.queries
    const calls = memory.counters.calls
    const { groupId } = await runGroupImport(file, importApi({ env: env() }))
    // start, one chunk, finish.
    expect(db.queries - before).toBeLessThan(40)
    expect(memory.counters.calls - calls).toBe(2)
    const copy = (await exportJson(groupId)).group() as unknown as {
      expenses: { documents: { url: string }[] }[]
    }
    const [document] = copy.expenses[0].documents
    expect(document.url).toMatch(
      new RegExp(`^/api/groups/${groupId}/documents/[A-Za-z0-9_-]{21}$`),
    )
    expect(document.url).not.toBe(photo.url)
    expect(memory.objects.size).toBe(2)
    const docId = document.url.split('/').pop()!
    expect((await view(groupId, docId)).status).toBe(200)
  })

  it('does not copy out of a group the importer cannot open', async () => {
    const { group } = await groupWithPhoto()
    const file = groupImportSchema.parse(
      JSON.parse((await exportJson(group.groupId)).body),
    )
    // Whoever has the file, or made one up, has not shown the PIN.
    await setPin(group)
    const { groupId } = await runGroupImport(file, importApi({ env: env() }))
    const copy = (await exportJson(groupId)).group() as unknown as {
      expenses: { documents: unknown[] }[]
    }
    expect(copy.expenses).toHaveLength(1)
    expect(copy.expenses[0].documents).toEqual([])
    expect(memory.objects.size).toBe(1)
  })

  it('does not copy out of a deleted group', async () => {
    const { group } = await groupWithPhoto()
    const file = groupImportSchema.parse(
      JSON.parse((await exportJson(group.groupId)).body),
    )
    const deleted = await mutate(
      'groups.softDelete',
      { groupId: group.groupId },
      { env: env() },
    )
    expect(deleted.error).toBeUndefined()
    const { groupId } = await runGroupImport(file, importApi({ env: env() }))
    const copy = (await exportJson(groupId)).group() as unknown as {
      expenses: { documents: unknown[] }[]
    }
    expect(copy.expenses).toHaveLength(1)
    expect(copy.expenses[0].documents).toEqual([])
    expect(memory.objects.size).toBe(1)
  })
})
