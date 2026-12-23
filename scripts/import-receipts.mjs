// Copy receipt photos from a folder into the bucket spl1t-receipts, for a
// move from spli7: there the photos are in Vercel Blob under
// receipts/<group id>/<document id>, and this app reads the same keys, so
// the links stored with the expenses keep working.
// Usage:
//   node scripts/import-receipts.mjs <folder>            into the local bucket
//   node scripts/import-receipts.mjs <folder> --remote   into the real one
// <folder> holds one folder per group with one file per photo, named by the
// document id (an extension is ignored). The type is read from the file's
// first bytes, as the upload does; anything that is not a JPEG, PNG or WebP
// image is left out. The nightly jobs then find the photos that are on an
// expense and count them (PORT.md).
import { openSync, readdirSync, readSync, closeSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { loadTs, r2Put, RECEIPT_BUCKET, targetFlag } from './d1.mjs'

const argv = process.argv.slice(2)
const folder = argv.find((arg) => !arg.startsWith('--'))
if (!folder) {
  console.error('Usage: node scripts/import-receipts.mjs <folder> [--remote]')
  process.exit(1)
}
const target = targetFlag(argv)
const { sniffImageType, parseDocumentPathname, MAX_DOCUMENT_BYTES, SNIFF_BYTES } =
  await loadTs('src/lib/documents.ts')

let copied = 0
let skipped = 0
for (const group of readdirSync(folder)) {
  const groupDir = join(folder, group)
  if (!statSync(groupDir).isDirectory()) continue
  for (const name of readdirSync(groupDir)) {
    const file = join(groupDir, name)
    const key = `receipts/${group}/${name.split('.')[0]}`
    const head = Buffer.alloc(SNIFF_BYTES)
    const handle = openSync(file, 'r')
    readSync(handle, head, 0, SNIFF_BYTES, 0)
    closeSync(handle)
    const type = sniffImageType(head)
    if (
      !parseDocumentPathname(key) ||
      !type ||
      statSync(file).size > MAX_DOCUMENT_BYTES
    ) {
      console.warn(`skipped ${file}`)
      skipped++
      continue
    }
    r2Put(target, RECEIPT_BUCKET, key, file, type)
    copied++
    if (copied % 50 === 0) console.log(`${copied} photos`)
  }
}
console.log(
  `copied ${copied} photos into the ${target.slice(2)} bucket ${RECEIPT_BUCKET}, skipped ${skipped}`,
)
