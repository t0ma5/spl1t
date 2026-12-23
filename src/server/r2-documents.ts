import type { DocumentStore } from '@/lib/documents'
import type { R2Bucket, R2ObjectBody } from '@cloudflare/workers-types'

/**
 * Receipt photos in an R2 bucket (the RECEIPTS binding). The bucket is
 * private: nothing reads it but this binding. Bodies go in and out as
 * streams the runtime pumps itself, which costs the Function next to no CPU.
 */
export function r2DocumentStore(bucket: R2Bucket): DocumentStore {
  return {
    // R2 needs to know the length of a stream: an upload comes through a
    // FixedLengthStream (documents.ts), a copy is the body of another object.
    async put(pathname, body, { contentType }) {
      await bucket.put(pathname, body as never, {
        httpMetadata: { contentType },
      })
    },

    async get(pathname, options) {
      const object = await bucket.get(
        pathname,
        options?.ifNoneMatch
          ? {
              onlyIf: new Headers({
                'if-none-match': options.ifNoneMatch,
              }) as never,
            }
          : undefined,
      )
      if (!object) return null
      return {
        // Without a body the caller's copy matched `ifNoneMatch`.
        body:
          ((object as R2ObjectBody).body as unknown as
            ReadableStream<Uint8Array> | undefined) ?? null,
        size: object.size,
        contentType:
          object.httpMetadata?.contentType ?? 'application/octet-stream',
        etag: object.httpEtag,
      }
    },

    async delete(pathnames) {
      // One call takes 1,000 keys.
      for (let i = 0; i < pathnames.length; i += 1000) {
        await bucket.delete(pathnames.slice(i, i + 1000))
      }
    },

    async list({ cursor, limit }) {
      const page = await bucket.list({ prefix: 'receipts/', cursor, limit })
      return {
        objects: page.objects.map((object) => ({
          pathname: object.key,
          size: object.size,
          uploadedAt: object.uploaded.toISOString(),
        })),
        cursor: page.truncated ? page.cursor : undefined,
      }
    },
  }
}

const stores = new WeakMap<R2Bucket, DocumentStore>()

/** The store of a binding; the same object for every request of the isolate. */
export function documentStoreOf(bucket: R2Bucket | undefined) {
  if (!bucket) return null
  let store = stores.get(bucket)
  if (!store) {
    store = r2DocumentStore(bucket)
    stores.set(bucket, store)
  }
  return store
}
