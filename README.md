> **spl1t** is the Cloudflare version of spli7, port in progress. The database runs on **Cloudflare D1**, the API runs as **Cloudflare Pages Functions**, and the UI is a **static single-page app built with Vite**: no page needs a Function (steps 1 to 4 of [PORT.md](PORT.md)). Next.js is gone. Receipt photos, the daily jobs and the automatic backup are switched off here until step 5; what the text below says about them, and about hosting on Vercel, still describes spli7.

[<img alt="spli7" height="60" src="./public/logo/128x128.png" />](https://spli7.vercel.app)

**spli7** is an open source expense-tracking app based on [Spliit](https://github.com/spliit-app/spliit). This fork deploys on **Vercel** (project **spli7**) with **Cloudflare D1** (SQLite) as the database — not Prisma/Postgres.

**Live:** [https://spli7.vercel.app](https://spli7.vercel.app)

Do **not** host this app on **Cloudflare Workers Free**, CPU capped at **10 ms** per request. OpenNext SSR for this app measured ~23–90 ms (cold ~700 ms), so two people opening a group at once exceeded resource limits. CF Workers Paid (~$5/month) raises the CPU cap. This fork uses **Vercel Hobby** 300 s duration, 4 CPU-hours/month.

## Features

Legend: 🟢 from original [Spliit](https://github.com/spliit-app/spliit) · 🔴 new in this fork

- [x] 🟢 Create a group and share it with friends
- [x] 🟢 Create expenses with description
- [x] 🟢 Display group balances
- [x] 🟢 Create reimbursement expenses
- [x] 🟢 Progressive Web App (**spli7** home-screen name; service worker + offline page + update prompt)
- [x] 🟢 Select all/no participant for expenses
- [x] 🟢 Split expenses unevenly
- [x] 🟢 Mark a group as favorite
- [x] 🟢 Tell the application who you are when opening a group
- [x] 🟢 Assign a category to expenses
- [x] 🟢 Search for expenses in a group
- [x] 🟢 Export a group to JSON or CSV
- [x] 🔴 Import a group from a Spliit JSON export (creates a **new** group with remapped IDs)
- [x] 🔴 Import a group from a **Tricount** GDPR CSV or **Splitwise** CSV export (participants + expenses)
- [x] 🔴 Notes + activity history + **document links** in JSON export/import (`exportVersion: 3`)
- [x] 🔴 Copy an existing expense into a new draft
- [x] 🔴 Math expressions in the amount field
- [x] 🔴 Even-split cent remainder (no missing cents)
- [x] 🔴 Group default split mode
- [x] 🔴 Optional group PIN (server-enforced HTTP-only cookie; hash keyed with a server secret; rate limited)
- [x] 🔴 Share group via QR code
- [x] 🔴 Soft-delete / restore groups (30-day grace) + **24-month inactivity expiry**
- [x] 🔴 Security headers, CSV formula escape, Zod input caps, expense date bounds
- [x] 🔴 Error boundaries + Drawer accessibility titles
- [x] 🔴 Field-array validation messages (no literal “undefined”)
- [x] 🔴 Expense date defaults to local today (not UTC)
- [x] 🔴 Paste-friendly amount parsing (US/EU grouped currency)
- [x] 🔴 Keyboard navigation restored in category/currency selectors
- [x] 🔴 Mobile group tab icons
- [x] 🔴 **Stats:** period selector, summary, spending over time / by participant / by category, recurring estimate, drill-downs, monthly stacked chart, and **balance timeline**
- [x] 🔴 Global balance across groups on My groups
- [x] 🔴 Settle reimbursements in a currency other than the group’s
- [x] 🔴 Unified share math (balances, stats, CSV, and the expense form agree)
- [x] 🔴 Locale-aware week grouping on expenses and activity
- [x] 🔴 Translated page titles
- [x] 🔴 CSV export as per-expense saldo (reimbursements as Cost=0)
- [x] 🔴 Optional calendar-month expense grouping
- [x] 🔴 Drag-reorder / Sort A–Z participants
- [x] 🔴 Multiple payers per expense (legacy single paidById migrated on read)
- [x] 🔴 Extra currencies: **ARS**, **TRY**, **COP**, **JOD**, **MKD**, **MOP**, **MYR**, **VND**
- [x] 🔴 Large groups: keyset-paginated expense/activity lists, stats computed in the browser from compact pages, balances from a ledger, and create/update/delete that do not load the whole group
- [x] 🔴 **Pay button on reimbursements**: SEPA bank-transfer QR (EPC), MobilePay, Swish, Bizum, Venmo, PayPal.me and Revolut.me, from payment details each participant adds in group settings
- [x] 🔴 **Receipt photos** on expenses, stored in a **private** Vercel Blob store and served only to people who can open the group (PIN respected)
- [x] 🔴 **Daily automatic backups** of the whole database to private Blob storage (30 days + 12 monthly copies)
- [x] 🔴 **Add expenses offline**: saved on the device and sent automatically when you are back online, without duplicates
- [x] 🔴 **Local database**: `npm run dev` runs on a local D1 database, and a backup restores into it for safe UI and migration checks
- [x] 🔴 **API as Cloudflare Pages Functions** on the API routes only, sized for Workers Free (10 ms CPU, 50 D1 queries per request)
- [x] 🔴 **Imports in small requests**: the file is read in the browser and sent in chunks; the group appears when the last one arrived, and a lost request is sent again without duplicates
- [x] 🔴 **CSV export built in the browser** from the JSON export, same file as before
- [x] 🔴 **Static pages**: the UI is plain files on Cloudflare Pages (Vite), so opening the app costs no Function request; only the API does
- [ ] ❌ Create expense by scanning a receipt (removed — see below)

## Stack

- [React](https://react.dev/) and [Vite](https://vite.dev/) for the UI: a static single-page app with a small router of its own (`src/router`) and [use-intl](https://next-intl.dev/docs/environments/core-library) for the translations
- [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/) with [tRPC](https://trpc.io/) for the API
- [TailwindCSS](https://tailwindcss.com/) for the styling
- [shadcn/UI](https://ui.shadcn.com/) for the UI components
- [Cloudflare D1](https://developers.cloudflare.com/d1/) (SQLite) for persistence (SQL, atomic batches, optimistic concurrency)
- [Cloudflare Pages](https://developers.cloudflare.com/pages/) for hosting (project **spl1t**); spli7 itself stays on Vercel

## Data model notes

- Groups, participants, expenses, payers, shares, and activity live in **SQLite** tables on D1 (see `migrations/0001_init.sql`, `0002_keyset_indexes.sql`).
- Concurrent edits use an integer `version` column and retry on conflict (not last-write-wins KV). D1 has no interactive transaction, so every guarded write is **one `batch`** (one transaction): the `UPDATE … WHERE version = ?` that claims the version, then `INSERT INTO version_conflict (stale) SELECT NULL WHERE changes() = 0`, then the rows, then the balance refresh. When the claim matched no row, that insert breaks the NOT NULL column of the always-empty `version_conflict` table (migration `0009`), D1 rolls the whole batch back and the app reloads and retries. Only that table's error counts as a conflict; any other failed constraint is reported as an error. A guarded write is never split over several batches.
- Rows are written with multi-row inserts (at most 100 bound parameters per statement, D1's limit) and related reads share one batch, because Workers Free allows 50 D1 queries per request and a batch counts as one. A large group is inserted hidden, in several batches, and published last; an import does the same over several requests (see "API" below).
- Expense lists and activity history page with **keyset cursors** (`expense_date`/`created_at`/`id`, not `OFFSET`). Adding or editing one expense writes only that row (plus an activity), not the whole group. Stats are computed in the browser (see "Stats" below); the Recurring tab reads only the open occurrences and the occurrences of one series.
- **Balance ledger** (migration `0006`): each paid-for row stores its exact `owed` amount (the same largest-remainder split as `getBalances`), and `participant_balances` keeps per-participant `paid`/`owed` sums, rebuilt in the same batch as every expense write. The balances page and the cross-group balance on `/groups` read one row per participant instead of loading the whole expense history. Groups written before `0006` have `balances_ready = 0`: their first balance read sums in memory as before, then fills the ledger after the response (skipped if the group changed meanwhile). Backups leave the derived table out; `restore-db.mjs` resets `balances_ready` so restored groups refill.
- Optional group PIN is stored as a keyed hash (`hmac1$salt$mac`: HMAC-SHA-256 with the server's `PIN_SECRET` over the group id, a random salt and the PIN), never returned to clients, and enforced on tRPC + the export route via an HTTP-only cookie signed with the same secret. A PIN has at most 8 digits, so rounds of hashing cannot protect a leaked database; a key that is not in the database can. PBKDF2 hashes from a spli7 backup and older SHA-256 hashes still unlock, and are replaced with the keyed format after a correct PIN.
- Groups track `lastActivityAt` on mutations and `lastSeenAt` on reads. After **24 months** without either, cleanup soft-deletes them; soft-deleted groups can be restored for **30 days**, then are hard-deleted.
- Daily jobs (cleanup of expired groups and abandoned imports, recurring expenses, backup) have **no trigger here yet**: the `/api/cron/*` routes of spli7 are gone, and a small Worker will call the same functions in step 5 of [PORT.md](PORT.md). Overdue recurring expenses are still created when someone opens the group.
- Generated recurring copies do not count as activity, so an abandoned group with a recurring expense still expires.
- Expense search uses a `search_text` column lowercased in JavaScript (SQLite `LOWER()` only folds ASCII). `scripts/restore-db.mjs` fills it for rows of an older backup that lack it.
- Rate limits: PIN guesses per address and per group, group creation 30/hour and imports 10/hour per address, receipt uploads 60/hour per address, 200 per group and 700 in total in 30 days. The address is the one Cloudflare saw (`cf-connecting-ip`); `x-forwarded-for` is ignored, because the client writes it.
- Participants can hold **payment methods** (`participants.payment_methods`, JSON, migration `0005`). The registry in `src/lib/payment-methods/` validates them (IBAN checksum, phone and username formats) and builds the QR codes and links. JSON export is `exportVersion: 6` (5 added expense tag names, 6 the repeat interval and end date); versions 3 to 5 still import.
- Migration `0008` adds `expenses.recurrence_interval` and `expenses.recurrence_end_date`. **Run it before deploying code that uses it**, like `0007`.
- Migration `0007` adds `expenses.recurring_series_id` (backfilled by following each copy's `next_expense_created_at` and title back to the first occurrence) and the `tags` / `expense_tags` tables. **Run it before deploying code that uses it**: expense writes name the new column.
- **Receipt photos are off in spl1t until step 5** (R2): no upload, no photo route, an import does not copy photos, and the photo rows of a restored spli7 backup are kept untouched. In spli7: receipt photos are stored at `receipts/{groupId}/{docId}` in a private Vercel Blob store. Expenses store the app route `/api/groups/{groupId}/documents/{docId}`, which checks group access before streaming. Removing a photo, deleting its expense or purging the group deletes the blob; a JSON import copies receipts into the new group.
- Receipts share the Blob store with the backups, and going over Vercel Hobby's limits (1 GB, 2,000 uploads/copies/lists a month) blocks the whole store for 30 days. So a group can hold 100 MB of receipts, uploads stop when the store reaches 850 MB, and the monthly upload caps above apply. When a cap is reached the form says so and the expense saves without a photo; an import drops the photos that do not fit. The limits are constants in `src/lib/documents.ts`.

## Backups

- **Daily, automatic (spli7 only; not in spl1t until step 5):** Vercel Cron calls `/api/cron/backup` at 05:00 UTC. It gzips every table into the private Blob store as `backups/spli7-backup-<date>.json.gz` and keeps the last 30 days plus the first backup of each of the last 12 months.
- **List or fetch:** `node --env-file=.env.local scripts/download-backup.mjs` lists them; add `latest` or a date (`2026-10-24`) to download into `backups/` (gitignored).
- **Manual dump:** `npm run db:backup` writes the **local** D1 database to `backups/spl1t-backup-<date>.json`; `npm run db:backup -- --remote` dumps the real one (needs `npx wrangler login`). The format is spli7's (`spli7-backup-1`), so a spli7 backup restores here.
- **Restore:** `npm run db:restore -- <file>` (`.json` or `.json.gz`) loads a dump into an **empty** database that already has the migrations; it refuses to run if the target has groups. It writes to the **local** database unless you add `--remote`.
- D1 Time Travel on the Free plan only goes back 7 days, so the dated copies are the real safety net.

## Pay buttons (this fork)

In **Settings → Participants**, open **Payment details** under a person and add how they want to be paid. On **Balances**, each suggested reimbursement to that person gets a **Pay** button with the amount and a message (`spli7 · <group>`) filled in, then **Record as paid**.

| Method | Countries | What the payer gets | Currency |
| --- | --- | --- | --- |
| Bank transfer (SEPA) | euro area | EPC QR code most banking apps scan (IBAN, name, amount, message) | EUR |
| MobilePay | Finland, Denmark | Phone, amount and message to copy | EUR, DKK |
| Swish | Sweden | Prefilled Swish QR code | SEK |
| Bizum | Spain | Phone, amount and message to copy | EUR |
| Venmo | US | Link that opens Venmo with amount and note | USD |
| PayPal.me | worldwide | Link with the amount and currency | any |
| Revolut.me | worldwide | Profile link plus amount to copy | any |

- Methods that cannot pay in the group's currency are hidden.
- Payment details are visible to everyone who can open the group (and has its PIN, if set).
- Bizum and MobilePay have no public "pay this amount" link for person-to-person payments, so they show copyable details. The Venmo link and Swish QR formats come from third-party descriptions; the dialog asks the payer to check the details in the app.
- **Add a country's app:** write one file in `src/lib/payment-methods/methods/` (a zod schema, form fields and an `instructions()` function that returns a QR payload, a link and/or values to copy), list it in `src/lib/payment-methods/index.ts`, and add its labels to `messages/*.json` under `PaymentMethods`.

## Offline (this fork)

- Works in any browser tab that has opened the group online once; it is smoothest as an installed app (PWA).
- Offline, **Create expense** still opens and **Save** queues the expense on the device (IndexedDB). Queued expenses show at the top of the list as **Waiting to sync**.
- They are sent when the connection returns, when you come back to the tab, or when the app opens. The expense id is fixed on the device, so a retry never creates a duplicate.
- PIN-protected groups keep queued expenses until you unlock them (**Unlock to sync**). Editing or deleting offline, and attaching photos offline, are not supported.

## Local database

`npm run dev` applies pending migrations to a local D1 database in `.wrangler/state` (gitignored) and starts the API and the UI on it. Nothing local ever reaches the real database: only commands with `--remote` do.

```bash
npm run db:migrate:local                 # apply migrations/ to the local database
npm run db:restore -- backups/<file>     # load a backup into it (must be empty)
npm run db:backup                        # dump it to backups/
npm run db:migrate:remote                # apply migrations/ to the real database
```

To start again from nothing, delete `.wrangler/state` and run `npm run db:migrate:local`. A restored backup holds real people's data: keep it private and delete it when done.

A restored copy's expenses point at spli7's live receipt photos. The API here has no document store, so it cannot delete them: it keeps the rows and logs a warning when an expense or a group with photos is deleted.

## UI

The UI is a static single-page app. `npm run build` writes everything Cloudflare Pages serves into `dist`: `index.html`, the hashed files in `assets/`, the files of `public/` and the two files of `static/` (`_routes.json`, `404.html`).

- **Addresses** are the same as before, query parameters included: `/`, `/groups`, `/groups/create` and every page under `/groups/{id}/`. The table is `src/app/routes.tsx`; the router (`src/router`) is a few hundred lines on the History API: links without prefetch, `push`/`replace`/back/forward, scroll position per history entry, `/groups/{id}` opening the expenses without a history entry.
- **Deep links without a Function.** `public/_redirects` answers `/groups` and `/groups/*` with `index.html` (status 200). Nothing else is rewritten, so any other unknown address gets the real 404 of `static/404.html`, and bots probing `/wp-login.php` cost nothing. A new top-level page needs a line there; `src/app/routes.test.ts` fails if the table and the file disagree. An unknown address under `/groups/` shows the app's "not found" screen with status 200.
- **Headers** are in `public/_headers`: the security headers the Next.js app sent, with a stricter Content-Security-Policy. Scripts come from files of the site only: no `unsafe-eval`, no inline script (the theme script is `public/boot.js`). Styles still allow inline, which the UI components need. `Referrer-Policy: same-origin`, so the address of a group, which is its key, is never sent to another site. `/assets/*` is cached for a year (`immutable`); the HTML, `sw.js` and the manifest are revalidated on every load. Pages under `/groups` carry `X-Robots-Tag: noindex, nofollow`, and `robots.txt` disallows them.
- **Languages.** The language is chosen in the browser: the `NEXT_LOCALE` cookie if set, else the best match of the browser's languages, else English (`src/lib/locale.ts`). Only that language's messages and currency names are downloaded, before the first render, so there is no flash of another language. Missing translations fall back to English at build time (`src/i18n/merge-messages.ts`).
- **Page titles** are set in the browser. A link shared in a chat therefore shows the general title, description and image of `index.html`, no longer the name of the group: a static page cannot know it.
- **Code is loaded per page.** Each route is its own file; the import parsers, the CSV writer, the QR code and the expense form load when used. First-load JavaScript, compressed (gzip): `/groups` 195 kB (Next.js: 376 kB), a group's expense list 232 kB (399 kB). `npm run build` prints the table.
- **Offline.** `public/sw.js` stores the app's files and serves them when the network fails; it never answers `/api/`. A page of a group asks it to store every file of the build (other languages left out), so a group seen once opens offline on any of its pages, and an expense saved offline is queued and sent when the connection is back. Hashed files are served from the cache first; the HTML is fetched from the network first, so a deploy shows at once.
- **After a deploy** a page that was already open may ask for a file that is gone. It then reloads once (not again within ten minutes, and not offline): `src/lib/chunk-reload.ts` for code loaded later, `public/boot.js` for the files `index.html` names.
- **Name.** The name shown to users is one constant, `APP_NAME` in `src/lib/app-name.ts`. `public/manifest.webmanifest`, `public/offline.html` and `static/404.html` cannot import it and repeat it; a test compares them. Storage keys, cache names and the `spli7_pin_` cookie keep their old names so nothing a browser already holds is lost.
- **Settings of the build** are optional and start with `VITE_` (they were `NEXT_PUBLIC_`): `VITE_BASE_URL` (address for the share image, `robots.txt` and `sitemap.xml`; default `https://split.boxtaiwan.com`), `VITE_DEFAULT_CURRENCY_CODE` (default `USD`). See `.env.example`. They are fixed when the app is built.

## API

The API is a set of Cloudflare Pages Functions, on the routes listed in `static/_routes.json` and nowhere else; there is no middleware and no catch-all route. The files in `functions/api/` only hand the request to `src/server/`.

| Route | What it does |
| --- | --- |
| `/api/trpc/*` | Everything the UI reads and writes |
| `/api/groups/{id}/export/json` | The JSON export; a group with a PIN needs the unlock cookie |
| `/api/exchange-rates` | Proxy to Frankfurter, cached for an hour, so the browser calls no third party |
| `/api/health`, `/api/health/liveness`, `/api/health/readiness` | Health checks (below) |

- **One request, one context.** The cookie, the client address, the cookies to set and `waitUntil` travel with the request (AsyncLocalStorage, `src/server/request-context.ts`), never in a global: one isolate serves several requests at once. That is why `wrangler.toml` has the `nodejs_als` flag, and only that one.
- **Settings** come from the Function's environment. `PIN_SECRET` (32 characters or more) is required: without it every route answers 500 and says why. Locally it is in `.dev.vars`, which `npm run dev` creates from `.dev.vars.example`; in production set it with `npx wrangler pages secret put PIN_SECRET`. Changing it locks every group that has a PIN.
- **Answers** carry `cache-control: no-store` and `x-content-type-options: nosniff`, and never a stack trace. Request bodies over 256 kB are refused.
- **Imports** are parsed in the browser and sent as `start`, `chunk`s and `finish`. Each chunk is checked like a whole file was, the group stays invisible until `finish`, a chunk sent twice is written once, and an import that stops half way is purged by the cleanup after an idle hour. A chunk is small enough to cost about 2 ms of the 10 ms CPU a request gets (`src/lib/import-chunks.ts`).
- **Stats** are not computed by the API. `groups.stats.rows` answers a page of up to 1,000 expenses as one compact JSON text, which the database writes itself (`json_array`), with the same PIN check as every read. It costs 3 D1 queries for the first page and 2 for a later one, and about 2 ms of CPU however large the group is (`src/lib/stats-rows.ts`, measured with `BENCH=1 npx jest src/server/stats-rows.bench.test.ts`).
- **Size**: `npm run build:api` bundles the Functions and prints what the bundle is made of (314 kB, 99 kB gzipped).

Cloudflare counts every Function call against one daily limit shared by all projects of the account (100,000 on Free). Only the routes in `static/_routes.json` reach a Function; add new ones there. A made-up `/api/` path gets the static 404 and costs nothing. On the custom domain a firewall rule also blocks `/api/trpc` requests that do not come from the app's own pages.

## Extra UX (this fork)

Ideas below track community demand from [Spliit Cloud’s roadmap](https://github.com/antonio-ivanovski/spliit-cloud/blob/main/ROADMAP.md), upstream Spliit issues/PRs, and hardening patterns from [anon-spliit](https://github.com/sora-grayscale/anon-spliit) (reimplemented for this SQLite fork — not a code port of their E2EE/auth stack).

| Feature                                      | Notes                                                                                                                                                    | Prior art                                                                                                                                                             |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pay buttons**                              | SEPA EPC QR, MobilePay, Swish, Bizum, Venmo, PayPal.me, Revolut.me on suggested reimbursements; one file per method.                                     | This fork; written to be ported upstream                                                                                                                              |
| **Receipt photos (private)**                 | Client-side resize, private Vercel Blob, served through a PIN-checked route; cleaned up with the expense or group.                                       | Upstream document uploads (S3), reimplemented without public URLs                                                                                                     |
| **Offline add**                              | IndexedDB queue + persisted group data; idempotent sync by client-minted expense id.                                                                     | Spliit Cloud roadmap (offline support)                                                                                                                                |
| **Daily backups**                            | Gzipped full dump to private Blob, 30 daily + 12 monthly.                                                                                                | This fork                                                                                                                                                             |
| **Copy expense**                             | From the expense list or edit header icon (opens create prefilled).                                                                                      | Upstream [#527](https://github.com/spliit-app/spliit/issues/527); shipped in Spliit Cloud                                                                             |
| **Amount math**                              | Expressions in the amount field (`10+5.50`, `5*8`, …) on blur/save.                                                                                      | Upstream [#184](https://github.com/spliit-app/spliit/pull/184); shipped in Spliit Cloud                                                                               |
| **Default split mode**                       | Stored on the group (device localStorage can still override).                                                                                            | Upstream [#366](https://github.com/spliit-app/spliit/pull/366); shipped in Spliit Cloud                                                                               |
| **Even-split cents**                         | Integer remainder allocation so balances don’t drop a cent.                                                                                              | Upstream [#374](https://github.com/spliit-app/spliit/issues/374) / [#427](https://github.com/spliit-app/spliit/pull/427); tracked by Spliit Cloud                     |
| **Share QR**                                 | QR in the share popover.                                                                                                                                 | Upstream [#500](https://github.com/spliit-app/spliit/pull/500); on Spliit Cloud roadmap                                                                               |
| **Optional group PIN**                       | 6–8 digits for new PINs; HTTP-only unlock cookie; PBKDF2 hash; rate limited.                                                                             | Upstream [#373](https://github.com/spliit-app/spliit/issues/373); on Spliit Cloud roadmap                                                                             |
| **Notes + history + document links in JSON** | Export/import round-trips expense notes, group information, activity history, and document **URLs** (`exportVersion: 3`).                                | Follow-up to upstream [#546](https://github.com/spliit-app/spliit/pull/546); expense notes also in [#165](https://github.com/spliit-app/spliit/pull/165)              |
| **Soft-delete + inactivity expiry**          | Manual soft-delete with 30-day restore; auto soft-delete after 24 months without activity; cron hard-deletes after grace.                                | Inspired by [anon-spliit](https://github.com/sora-grayscale/anon-spliit) deletion/auto-delete work and upstream [#420](https://github.com/spliit-app/spliit/pull/420) |
| **Local-today expense date**                 | New/duplicate/reimburse defaults use the local calendar day at UTC midnight, so the date input is not tomorrow (west of UTC) or yesterday (east of UTC). | Upstream [#629](https://github.com/spliit-app/spliit/pull/629)                                                                                                        |
| **Field-array form errors**                  | `FormMessage` reads `error.root.message` so split-mode refinements (percent/amount sums) never render the string `undefined`.                            | Upstream [#608](https://github.com/spliit-app/spliit/pull/608)                                                                                                        |
| **Paste amount parsing**                     | Normalizes pasted US/EU currency amounts in number fields.                                                                                               | Upstream [#531](https://github.com/spliit-app/spliit/pull/531)                                                                                                        |
| **Selector keyboard nav**                    | Category/currency pickers use cmdk CommandList.                                                                                                          | Upstream [#491](https://github.com/spliit-app/spliit/pull/491)                                                                                                        |
| **Mobile tab icons**                         | Icon-only tabs on small screens; labels from sm.                                                                                                         | Upstream [#539](https://github.com/spliit-app/spliit/pull/539)                                                                                                        |
| **Monthly spending + balance timeline**      | CSS stacked category charts, category breakdown, and balance timeline on Stats.                                                                          | Upstream [#532](https://github.com/spliit-app/spliit/pull/532) / [#555](https://github.com/spliit-app/spliit/pull/555)                                                |
| **Stats cards + drill-downs**                | Period selector, summary, spending over time / participant / category, recurring estimate, click-a-bar expense lists.                                    | Upstream [#584](https://github.com/spliit-app/spliit/pull/584) / [#586](https://github.com/spliit-app/spliit/pull/586)                                                |
| **Global balance**                           | Net across visited groups on My groups, bucketed by currency.                                                                                            | Upstream [#583](https://github.com/spliit-app/spliit/pull/583)                                                                                                        |
| **Settle in another currency**               | Reimbursements can show the transfer amount in a non-group currency; group amount stays authoritative.                                                   | Upstream [#588](https://github.com/spliit-app/spliit/pull/588)                                                                                                        |
| **Unified share math**                       | One apportionment for balances, stats, CSV, and the form (Hamilton remainder).                                                                           | Upstream [#562](https://github.com/spliit-app/spliit/pull/562)                                                                                                        |
| **Locale week start**                        | Expense/activity “this week” follows the UI locale, not Sunday.                                                                                          | Upstream [#559](https://github.com/spliit-app/spliit/pull/559)                                                                                                        |
| **PWA service worker**                       | Offline shell + update Reload toast; never caches API or mutations. Home-screen name **spl1t**.                                                          | Upstream [#587](https://github.com/spliit-app/spliit/pull/587)                                                                                                        |
| **Splitwise import**                         | CSV reconstruction (EN/DE headers) via the same Import control.                                                                                          | Upstream [#483](https://github.com/spliit-app/spliit/pull/483)                                                                                                        |
| **CSV saldo export**                         | Participant columns are per-expense saldo; reimbursements Cost=0.                                                                                        | Upstream [#473](https://github.com/spliit-app/spliit/pull/473)                                                                                                        |
| **Translated page titles**                   | Set in the browser from the route and the group name (`src/app/app.tsx`).                                                                                                           | Upstream [#537](https://github.com/spliit-app/spliit/pull/537)                                                                                                        |
| **Calendar month grouping**                  | Optional group setting for roommate-style monthly lists.                                                                                                 | Upstream [#530](https://github.com/spliit-app/spliit/pull/530)                                                                                                        |
| **Multiple payers**                          | Split who paid an expense across several participants; balances/export/import aware. Legacy paidById migrates on read.                                   | Upstream [#396](https://github.com/spliit-app/spliit/pull/396)                                                                                                        |
| **Reorder participants**                     | Drag-and-drop + Sort A–Z; order persisted in SQLite.                                                                                                     | Upstream [#416](https://github.com/spliit-app/spliit/pull/416)                                                                                                        |
| **Tricount import**                          | GDPR CSV export via the same Import control as Spliit JSON.                                                                                              | Upstream [#526](https://github.com/spliit-app/spliit/pull/526)                                                                                                        |
| **Keep by-amount shares on reopen**          | Nested share inputs no longer register as their own fields, so reopening an uneven-by-amount expense does not even-split it.                             | Upstream [#638](https://github.com/spliit-app/spliit/pull/638)                                                                                                        |
| **Remainder + named split difference**       | Emptying a by-amount share suggests the remainder as a placeholder; the error names the sum and how far off it is.                                       | Upstream [#639](https://github.com/spliit-app/spliit/pull/639)                                                                                                        |
| **Group expenses by stored calendar day**    | Expense list headers use the DATE column’s calendar day, so the 1st of a month is not filed under last month west of UTC.                                | Upstream [#635](https://github.com/spliit-app/spliit/pull/635)                                                                                                        |
| **Even-split preview matches save**          | Create form mints the expense id, so the leftover cent shown before save is the one stored. A failed create mints a new id so retry does not upsert over the first row. | Upstream [#647](https://github.com/spliit-app/spliit/pull/647)                                                                                                        |
| **By-amount shares at the custom rate**      | With "Use custom rate" on, each typed share converts at the form's rate (custom or fetched), the same one the total uses, so a correct split is not rejected. | Upstream [#696](https://github.com/spliit-app/spliit/pull/696)                                                                                                        |
| **Repeat interval and end date**             | A recurring expense can repeat every N days, weeks, months or years (1–365) and have a last day. Finished series stay listed as finished in the Recurring tab and never count as due; a later end date resumes them, including the occurrences missed in between. Stats spread the cost over the interval. In the JSON export (`exportVersion: 6`). | Upstream [#731](https://github.com/spliit-app/spliit/pull/731)                                                                        |
| **"Nobody" stays nobody**                    | Going back to "I don't want to select anyone" in the "Who are you?" dialog stores `None` like everywhere else; browsers that stored the old `none` are read correctly. | Upstream [#733](https://github.com/spliit-app/spliit/pull/733) (dialog half; the settings form was already right)                                                     |
| **Edited rate recomputes the amount**        | Changing only the conversion rate of a saved foreign-currency expense recomputes its group-currency amount; a fetched rate on opening still leaves it alone. | Upstream [#726](https://github.com/spliit-app/spliit/pull/726) (fixes [#482](https://github.com/spliit-app/spliit/issues/482))                                      |
| **Refused participant removal explained**    | The server refuses removing a participant on any expense (`CONFLICT`). The settings page reloads the group and names who is still on an expense in a toast. | Upstream [#671](https://github.com/spliit-app/spliit/pull/671) (UX part; spli7 has no cascade deletes)                                                                |
| **Zod 4 + resolvers 5**                      | zod 4.6.7+ (past GHSA-mrhx-c7xc-m3w5) and @hookform/resolvers 5; translated error keys kept; import caps paidBy at 100 and paidFor at 500 per expense. | Upstream [#589](https://github.com/spliit-app/spliit/pull/589) (zod and resolver parts only)                                                                         |
| **Recurring tab**                            | Lists active recurring series (soonest next date first); a series page shows its history, Edit opens the latest occurrence, Stop ends the series and keeps every occurrence. Series id in `expenses.recurring_series_id` (migration `0007`, backfilled). | Upstream [#700](https://github.com/spliit-app/spliit/pull/700)                                                                        |
| **Expense tags**                             | Group-owned tags (max 10 per expense, 50 characters, reused by case-insensitive name), filter beside search (tags OR "Untagged", AND the text), search matches tag names, spending-by-tag card with drill-down, copied to recurring occurrences, in JSON (`exportVersion: 5`) and CSV exports and backups. | Upstream [#711](https://github.com/spliit-app/spliit/pull/711)                                                                        |
| **Stats drill-down scrolls**                 | The expense list in a stats drill-down scrolls instead of being cut off at 80% of the screen, and names who paid.                                       | Upstream [#706](https://github.com/spliit-app/spliit/pull/706)                                                                        |
| **Trimmed names**                            | Group names, participant names and expense titles are trimmed, so spaces alone are rejected and "Alice " counts as a duplicate of "Alice".             | Upstream [#704](https://github.com/spliit-app/spliit/pull/704)                                                                        |
| **Export / input hardening**                 | CSV formula escape, Zod max caps, expense date bounds, security headers, error boundaries.                                                               | Patterns reviewed from [anon-spliit](https://github.com/sora-grayscale/anon-spliit) (adapted for this fork)                                                          |

## Stats (this fork)

On each group’s **Stats** tab:

- **Period** — all time, this month, last 30 days, this year, or a custom from/to range.
- **Summary / spending over time / by participant / by category / recurring** — same cards as upstream [#584](https://github.com/spliit-app/spliit/pull/584); bars drill into the expenses behind them ([#586](https://github.com/spliit-app/spliit/pull/586)).
- **Monthly spending** — stacked category chart for calendar months, with a category breakdown and legend controls.
- **Balance timeline** — cumulative balances over time for participants (engineering fixes on this fork for share math / timeline consistency).

Every figure is computed in the browser (`src/lib/stats-views.ts`) with the functions the API used before, from rows read once per group: only the columns the stats need, 1,000 expenses a page. All cards and drill-downs share that one read, so opening another one downloads nothing; creating, editing, deleting or syncing an expense reads it again. The rows are kept in memory only, never in localStorage. Each page carries a mark that changes with every write to the group: if a page arrives with another mark, the read starts over, so the totals never mix two states of the group, and nothing is shown before the last page is in. `src/server/stats-rows.test.ts` runs 1,300 varied expenses through the old server computation and the new path and expects the same figures to the cent.

Spending stats exclude reimbursements. Inspired by upstream [#532](https://github.com/spliit-app/spliit/pull/532) / [#555](https://github.com/spliit-app/spliit/pull/555) / [#584](https://github.com/spliit-app/spliit/pull/584); reimplemented against the group API.

## Group import JSON / Tricount / Splitwise (this fork)

On the **Groups** page, use **Import JSON** to upload:

1. A **Spliit JSON** export (this fork or upstream Spliit), or
2. A **Tricount** personal-data / GDPR **CSV** export, or
3. A **Splitwise** **CSV** export (English or German headers).

The format is detected automatically.

Shared behavior:

- Always creates a **new** group (does not overwrite an existing one).
- Regenerates group, participant, and expense IDs so imports never collide with live data.
- Does **not** import a group PIN (PIN must be set again after import).

### Spliit JSON

- Restores participants, expenses (including **multiple payers** when present), split modes, amounts, dates, **notes**, group **information**, and **activity history** (when present in the file).
- Categories: match by `id` when present; otherwise by `name` / `grouping` against the seeded list (many exports omit `id`).
- Newer exports include `exportVersion: 3`, expense `id`s (needed to re-link history), and expense **document links** (`url` / dimensions — not file bytes).
- Document URLs round-trip for migration between Spliit forks; binaries are not embedded, and links may 404 if the original storage expires. Recurring-expense links are still not restored.

### Tricount CSV

- Imports participants and expenses (amounts by share / impacted amounts).
- Uses the CSV default currency (Frankfurter `.dev` for missing cross-rates).
- Notes and activity history are Spliit-only; Tricount imports leave them empty.
- Prior art: upstream [#526](https://github.com/spliit-app/spliit/pull/526).

### Splitwise CSV

- Reconstructs expenses from Splitwise’s balance-delta CSV so resulting **balances match** the export (original split mode may be approximated).
- English and German headers/categories; other Splitwise UI languages: switch Splitwise to English before export.
- Prior art: upstream [#483](https://github.com/spliit-app/spliit/pull/483).

## Removed / disabled upstream features (S3 & OpenAI)

Upstream Spliit optional features that depended on **AWS S3** and **OpenAI** are **not available** in this fork:

| Feature                          | Upstream dependency               | Status here                                                                                      |
| -------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------ |
| Expense document / image uploads | S3 (or compatible object storage) | **Back** as receipt photos on a private Vercel Blob store (see Features). |
| Create expense from receipt scan | OpenAI + storage                  | **Disabled**; no OpenAI client or API keys.                                                      |
| Category extract from text/image | OpenAI                            | **Disabled**; same as above.                                                                     |

What changed vs upstream:

- Prisma and Postgres were replaced with SQLite tables, on **Cloudflare D1** here (spli7 runs the same schema on Turso).
- **Balances come from a stored ledger**, not a full scan. Upstream loads every expense of a group (and of every group in the cross-group balance) on each balances view and sums them in JavaScript, so the cost grows with group history. Here every expense write also rebuilds per-participant sums in SQL, so a balance read is one row per participant. Rounding is unchanged: the ledger stores the same largest-remainder split, and tests compare it against `getBalances`. Proposed upstream in [spliit-app/spliit#686](https://github.com/spliit-app/spliit/issues/686).
- S3/OpenAI packages and env vars were dropped. Keep `VITE_ENABLE_RECEIPT_EXTRACT` and `VITE_ENABLE_CATEGORY_EXTRACT` unset or `false` (the build refuses to run otherwise).
- Receipt photos are off in spl1t (`enableExpenseDocuments` in `src/lib/featureFlags.ts`, step 5). In spli7 they need `NEXT_PUBLIC_ENABLE_EXPENSE_DOCUMENTS=true` **and** a connected private Vercel Blob store (e.g. `npx vercel blob create-store spli7-private --access private`). Connecting the store gives either `BLOB_STORE_ID` (the current default: the app then uses Vercel's short-lived OIDC token, nothing long-lived to leak) or an older `BLOB_READ_WRITE_TOKEN`; both work. Receipt/category AI would need an explicit product decision.

## Run locally

1. Clone the repository: `git clone https://github.com/t0ma5/spl1t.git`
2. Install:

```bash
npm install
```

3. Run `npm run dev` and open `http://localhost:3000`. It creates and migrates the local D1 database, then starts two servers: the API (`wrangler pages dev`, port 8788) and the UI (Vite, port 3000, with hot reload), which passes `/api/*` on to the API so the browser sees one origin. The API's settings are in `.dev.vars`, which `npm run dev` creates from `.dev.vars.example`. The UI needs no settings; to change one, copy `.env.example` to `.env.local`. The database needs no variable: it is the `DB` binding in `wrangler.toml`
4. `npm run build` builds the UI into `dist` and prints the first-load JavaScript per page. `npm run preview` builds and serves `dist` exactly as Cloudflare Pages does (redirects, headers, Functions, local D1) on `http://127.0.0.1:8788`: use it to check anything about hosting or the service worker, which `npm run dev` does not run
5. Before committing: `npm run check` (types, lint, tests, and the API bundle)

## Deploy

`npm run deploy` builds the UI, runs the checks and uploads `dist` to the Pages project **spl1t** (`wrangler pages deploy dist --project-name spl1t --branch main`); the output must say "Uploading _routes.json". **Do not run it before the launch decision** (PORT.md, step 6): the production project still redirects to spli7, has no `PIN_SECRET` of its own, and the daily jobs and receipts are missing until step 5. To try a build on Cloudflare, deploy a preview: the same command with another `--branch`. Never deploy this repo to the Vercel project **spli7**; that is the live app.

New migrations: `npm run db:migrate:local` first, then `npm run db:migrate:remote` **before** deploying code that needs them. Never rename or edit a migration file that was applied: D1 records them by file name.

## Health check

- `GET /api/health/readiness` or `GET /api/health` — API ready: a read-only D1 probe and the configuration (`PIN_SECRET`); 503 says which one fails
- `GET /api/health/liveness` — the Function runs, nothing else is checked

## Credits & provenance

- **Original Spliit** — idea, UI, and core expense-splitting product by [Sebastien Castiel](https://github.com/scastiel) and contributors: [spliit-app/spliit](https://github.com/spliit-app/spliit) · [spliit.app](https://spliit.app).
- **[Spliit Cloud](https://spliit.cloud)** ([antonio-ivanovski/spliit-cloud](https://github.com/antonio-ivanovski/spliit-cloud)) — community fork that continues Spliit with new features. Several UX improvements in _this_ fork were prioritized from their [roadmap](https://github.com/antonio-ivanovski/spliit-cloud/blob/main/ROADMAP.md) and upstream issue links (reimplemented for SQLite, not a code port of their Postgres/API stack).
- **[anon-spliit](https://github.com/sora-grayscale/anon-spliit)** ([sora-grayscale](https://github.com/sora-grayscale)) — privacy-focused fork (E2EE, private instance, deletion/auto-delete). This fork adapted selected **lifecycle and hardening** ideas from that work; it does **not** port their end-to-end encryption or account/2FA stack.

## License

MIT, see [LICENSE](./LICENSE). Same license family as upstream Spliit and Spliit Cloud; retain their copyright notices where applicable.
