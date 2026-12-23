# spl1t: the Cloudflare version of spli7

Copied from spli7 at `053ff40`, with its history. spli7 (Vercel + Turso) stays its own project and stays live. This one is for Cloudflare only: Pages, D1, R2. Step 1 is done: the database layer runs on D1. The rest of the code is still the Next.js app.

Limit to respect: Workers Free allows 10 ms CPU and 50 D1 queries per request, and 100,000 requests a day shared by every project on the account.

## Steps

1. **Database on D1. Done.** Every guarded write in `src/lib/db/d1.ts` is one `batch`: the version claim, then `INSERT INTO version_conflict (stale) SELECT NULL WHERE changes() = 0`, then the writes, then the balance refresh. Only the NOT NULL error of that table means a conflict: everything rolled back, so reload and retry. The first plan used `INSERT INTO groups (id) SELECT NULL` (tested on real D1 on 2026-12-23: 12 saves at once gave 12 rows), but its error, `groups.name`, is also what a real bug that saves a group without a name gives, so migration `0009` adds an always-empty table of its own. The new guard passed on the real database the same day: a stale save changed nothing, and 8 saves at once gave 8 rows with the balances right to the cent. What later steps need to know:
   - `getD1()` reads the binding from `setD1Binding()` in `src/lib/db/client.ts`. A Pages Function calls `setD1Binding(context.env.DB)` at the start of each request. `next dev` does it in `src/instrumentation.ts` with wrangler's local D1; delete that file, the `wrangler` entry in `next.config.mjs` and the `server-only` import with the Next app.
   - `SqlDatabase` has `prepare` and `batch` only. Do not add a transaction helper, and never split a guarded write over two batches.
   - A batch is one D1 query of the 50 per request. Reads of one page already share batches; a full `get()` of a group is two queries, a guarded write is one, a large create is one per 100 statements.
   - `wrangler.toml` points at the existing `spl1t` database, which has migrations 0001 to 0009. Never rename an applied migration file.
   - `npm run db:restore -- <file> --remote` loads a spli7 backup, but only into a database without groups, so the copy in it must be emptied first (`DELETE FROM groups; DELETE FROM pin_attempts`). Migrate, restore and backup with `--remote` were all run on 2026-12-23.
   - `backups.ts` and `download-backup.mjs` still use Vercel Blob (step 5).
2. **API on Pages Functions**, on `/api/*` only: `_routes.json` includes just that, no `_middleware`, a `404.html` is shipped. Replace the 100,000-round PIN hash with a keyed hash. Split imports into small requests.
3. **Stats and CSV in the browser.** Stats on 300 expenses took 11 ms median and 24 ms at worst on the server.
4. **Static pages with Vite.** The `spliit-cloudflare` remote has small replacements for `next/link`, `next/navigation`, `next/image` and `next-intl` in `src/shims`. Reuse those (MIT). Its database and API lack many spli7 features, so do not start from them.
5. **Extras.** Receipts in R2, daily jobs in a small Worker, backups.
6. **Test, then launch.** Four users at once on the full app. Normal requests stay under 10 ms, and balances equal the Turso version to the cent.

## Launch

- `spl1t.pages.dev` sends everyone to spli7 with a temporary redirect (302) until launch. Deploying the app replaces it. It was a permanent redirect (301) before 2026-12-23, so browsers that saw that one may need their cache cleared.
- The `spl1t` D1 database in `wrangler.toml` holds a copy of the spli7 data from 2026-12-23, for testing. At launch empty it and restore a fresh spli7 backup; do not create a second database, the Free plan allows 10.
