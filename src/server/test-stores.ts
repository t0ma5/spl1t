// Test helper: the two buckets in memory, behaving like the R2 bindings as
// far as the app uses them.
import type { DocumentStore } from '@/lib/documents'
import type { BackupStore } from '@/lib/jobs/backup'

export type MemoryObject = {
  bytes: Uint8Array
  contentType: string
  uploadedAt: string
}

async function readAll(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** The RECEIPTS bucket. `calls` counts every call to it. */
export function memoryDocumentStore() {
  const objects = new Map<string, MemoryObject>()
  const counters = { calls: 0, failPut: false }
  const etag = (object: MemoryObject) =>
    `"${object.bytes.byteLength}-${object.uploadedAt}"`
  const store: DocumentStore = {
    async put(pathname, body, { size, contentType }) {
      counters.calls++
      const bytes = await readAll(body)
      // R2 refuses a body that is not as long as it was said to be.
      if (counters.failPut || bytes.byteLength !== size) {
        throw new Error('put failed')
      }
      objects.set(pathname, {
        bytes,
        contentType,
        uploadedAt: new Date().toISOString(),
      })
    },
    async get(pathname, options) {
      counters.calls++
      const object = objects.get(pathname)
      if (!object) return null
      const matched = options?.ifNoneMatch === etag(object)
      return {
        body: matched
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(object.bytes)
                controller.close()
              },
            }),
        size: object.bytes.byteLength,
        contentType: object.contentType,
        etag: etag(object),
      }
    },
    async delete(pathnames) {
      counters.calls++
      for (const pathname of pathnames) objects.delete(pathname)
    },
    async list({ cursor, limit }) {
      counters.calls++
      const keys = Array.from(objects.keys())
        .filter((key) => key.startsWith('receipts/'))
        .sort()
      const from = cursor ? keys.indexOf(cursor) + 1 : 0
      const page = keys.slice(from, from + (limit ?? 1000))
      return {
        objects: page.map((key) => ({
          pathname: key,
          size: objects.get(key)!.bytes.byteLength,
          uploadedAt: objects.get(key)!.uploadedAt,
        })),
        cursor:
          from + page.length < keys.length ? page[page.length - 1] : undefined,
      }
    },
  }
  return { objects, store, counters }
}

/** The BACKUPS bucket. */
export function memoryBackupStore() {
  const objects = new Map<string, string>()
  const counters = { calls: 0, puts: [] as string[] }
  const store: BackupStore = {
    async put(key, text) {
      counters.calls++
      counters.puts.push(key)
      objects.set(key, text)
    },
    async delete(keys) {
      counters.calls++
      for (const key of keys) objects.delete(key)
    },
    async list({ prefix, delimiter, cursor, limit }) {
      counters.calls++
      const all = Array.from(objects.keys())
        .filter((key) => key.startsWith(prefix))
        .sort()
      if (delimiter) {
        const prefixes = new Set<string>()
        const keys: string[] = []
        for (const key of all) {
          const end = key.indexOf(delimiter, prefix.length)
          if (end < 0) keys.push(key)
          else prefixes.add(key.slice(0, end + 1))
        }
        return { keys, prefixes: Array.from(prefixes) }
      }
      const from = cursor ? all.indexOf(cursor) + 1 : 0
      const keys = all.slice(from, from + (limit ?? 1000))
      return {
        keys,
        prefixes: [],
        cursor:
          from + keys.length < all.length ? keys[keys.length - 1] : undefined,
      }
    },
  }
  return { objects, store, counters }
}
