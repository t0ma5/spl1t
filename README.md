[<img alt="spl1t" height="60" src="./public/logo/128x128.png" />](https://split.boxtaiwan.com)

**Track shared expenses for trips, homes and groups.** Static pages, extra features, and it all runs on Cloudflare's free tier.

**spl1t** is open source and based on [Spliit](https://github.com/spliit-app/spliit). No account, no ads: create a group, share the link, and see who owes whom. The pages are static files on **Cloudflare Pages**, the API is a handful of **Pages Functions**, the database is **Cloudflare D1** (SQLite), receipt photos and backups are in private **R2** buckets, and a small **Worker** does the daily jobs.

**Live:** [https://split.boxtaiwan.com](https://split.boxtaiwan.com)

Everything is sized for Workers Free: **10 ms of CPU** and **50 database queries** per request, and 100,000 Function requests a day shared by the whole Cloudflare account. So no page needs a Function, a request reads a bounded page of rows however large the group is, and the heavy work (statistics, exports, import parsing, image resizing) happens in the browser.

## Features

Legend: 🟢 from original [Spliit](https://github.com/spliit-app/spliit) · 🔴 new in this fork

- [x] 🟢 Create a group and share it with friends
- [x] 🟢 Create expenses with description
- [x] 🟢 Display group balances
- [x] 🟢 Create reimbursement expenses
- [x] 🟢 Progressive Web App (**spl1t** home-screen name; service worker + offline page + update prompt)
- [x] 🟢 Select all/no participant for expenses
- [x] 🟢 Split expenses unevenly
- [x] 🟢 Mark a group as favorite
- [x] 🟢 Tell the application who you are when opening a group
- [x] 🟢 Assign a category to expenses
- [x] 🟢 Search for expenses in a group
- [x] 🟢 Export a group to JSON or CSV
- [x] 🔴 Import a group from a Spliit JSON export (creates a **new** group with remapped IDs)
- [x] 🔴 Import a group from a **Tricount** GDPR CSV or **Splitwise** CSV export (participants + expenses)
- [x] 🔴 Notes + activity history + **receipt photos** in JSON export/import (the file holds the links; an import copies the photos it may read)
- [x] 🔴 Copy an existing expense into a new draft
- [x] 🔴 Math expressions in the amount field
- [x] 🔴 Even-split cent remainder (no missing cents)
- [x] 🔴 Group default split mode
- [x] 🔴 Optional group PIN of 6 to 8 digits (server-enforced HTTP-only cookie; hash keyed with a server secret; rate limited)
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
- [x] 🔴 Global balance across groups on My groups (one database query for up to 100 groups)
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
- [x] 🔴 **Receipt photos** on expenses, resized in the browser, stored in a **private** R2 bucket and served only to people who can open the group (PIN respected)
- [x] 🔴 **Daily automatic backups** of the whole database to a private R2 bucket (30 days + 12 monthly copies), with scripts to download and restore one
- [x] 🔴 **Daily jobs in a small Worker**: due recurring expenses, purge of deleted and expired groups with their photos, orphan photos, and the backup, a small slice every two minutes of the night
- [x] 🔴 **Add expenses offline**: saved on the device and sent automatically when you are back online, without duplicates
- [x] 🔴 **Local database and buckets**: `npm run dev` runs on a local D1 database and local R2, and a backup restores into it for safe UI and migration checks
- [x] 🔴 **API as Cloudflare Pages Functions** on the API routes only, sized for Workers Free (10 ms CPU, 50 D1 queries per request)
- [x] 🔴 **Imports in small requests**: the file is read in the browser and sent in chunks; the group appears when the last one arrived, and a lost request is sent again without duplicates
- [x] 🔴 **JSON and CSV export built in the browser** from small pages of rows, same files as before, whatever the size of the group
- [x] 🔴 **Guarded daily limits**: imports and purges cannot use up the free database writes of the day, and a full database shows a clear message instead of an error
- [x] 🔴 **Static pages**: the UI is plain files on Cloudflare Pages (Vite), so opening the app costs no Function request; only the API does
- [ ] ❌ Create expense by scanning a receipt (removed — see below)

## Stack

- [React](https://react.dev/) and [Vite](https://vite.dev/) for the UI: a static single-page app with a small router of its own (`src/router`) and [use-intl](https://next-intl.dev/docs/environments/core-library) for the translations
- [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/) with [tRPC](https://trpc.io/) for the API
- [TailwindCSS](https://tailwindcss.com/) for the styling
- [shadcn/UI](https://ui.shadcn.com/) for the UI components
- [Cloudflare D1](https://developers.cloudflare.com/d1/) (SQLite) for persistence (SQL, atomic batches, optimistic concurrency)
- [Cloudflare R2](https://developers.cloudflare.com/r2/) for receipt photos (`spl1t-receipts`) and backups (`spl1t-backups`), both private
- A [Cloudflare Worker](https://developers.cloudflare.com/workers/) with one cron trigger for the daily jobs (`jobs/`, named **spl1t-jobs**, no public address)
- [Cloudflare Pages](https://developers.cloudflare.com/pages/) for hosting (project **spl1t**)

## Cloudflare Free Tier

The app is built to stay inside the free plan. The daily and monthly limits are **shared by every project in the Cloudflare account**; the daily ones start again at 00:00 UTC.

| Free limit | Amount | How the app stays under it |
| --- | --- | --- |
| Function requests | 100,000 a day | Pages are static files, which are free and unlimited; only the API routes in `static/_routes.json` count |
| CPU time | 10 ms per request | Statistics, exports, import parsing and image resizing run in the browser |
| D1 queries | 50 per request | Reads and writes go in batches; a batch counts as one query |
| D1 rows written | 100,000 a day | Daily guards, see below |
| D1 rows read | 5 million a day | Lists are read in pages, through indexes |
| D1 database size | 500 MB | No guard; photos are in R2, not in the database |
| R2 storage | 10 GB | Photo uploads stop at 8 GB |
| R2 writes | 1 million a month | At most 20,000 photo uploads in 30 days |

Rows written is the limit to watch. Deletes and index entries count too: saving one expense in a group of three costs about 28 rows, an imported expense about 12, and every further person adds some 6 rows to a save. `src/server/row-budget.test.ts` runs every write on a real D1 engine and fails when one costs more rows than it counts, or when a refused one costs any (`SHOW_ROWS=1 npx jest row-budget` prints the numbers). So a group has at most 10 people, and the guards count rows, estimated a little high, and not saves. Load tests belong on the local database: on 23 December 2026 one on the real database used up the day for every project of the account.

| Daily guard | Limit |
| --- | --- |
| All imports together | 15,000 rows a day |
| One import | 1,000 expenses (fewer when many people share them) and the newest 500 history entries |
| Nightly purge of deleted groups | about 5,000 rows; the rest waits for the next night |
| All saves and changes of groups together | 40,000 rows a day |
| Occurrences of repeating expenses, created by a read or by the nightly job | 10,000 rows a day, and 10 occurrences at a time; the rest stays due |
| Expenses saved, edited or deleted | 2,000 rows a day per address: some 55 new expenses or 45 edits in a group of three, fewer in a larger one |
| People in one group | 10 |
| Changes to groups themselves (name, people, PIN, deleting a tag, deleting or restoring a group) | 50 a day per address |
| Imports started | 3 an hour per address |
| Groups created | 5 an hour per address |
| Photo uploads | 20 an hour per address |
| Calls in one request | 2, as many as the browser sends |

**When the database is full for the day** groups still open, a new expense waits on the device and is sent when the group is opened after the reset, and any other save says when it works again. A PIN cannot be checked until then, so a group locked on this device stays locked.

At its daily limit of saves an address gets the same treatment: new expenses wait on the device. People on one wifi share an address, and so do many phones on mobile data.

A request that is refused writes nothing. An IPv6 network (/64) counts as one address. The API answers only on the real domain, not on `*.pages.dev`: every old deployment keeps such an address, with the live database behind it.

**Not guarded:** someone who uses many addresses can use up the 40,000 rows of all saves, and then nobody saves until the reset, but the other projects keep their rows. A flood of plain requests can still use up the 100,000 requests of the account; the firewall rule stops simple bots before they count, but not one that copies the headers of a browser. Past its free amounts R2 charges money instead of stopping, which is why photo uploads have caps well below them.

The limits are constants in `src/lib/daily-limits.ts` and `src/lib/documents.ts`. Cloudflare's own lists: [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1](https://developers.cloudflare.com/d1/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/).

## Data model notes

- Groups, participants, expenses, payers, shares, and activity live in **SQLite** tables on D1 (see `migrations/0001_init.sql`, `0002_keyset_indexes.sql`).
- Concurrent edits use an integer `version` column and retry on conflict (not last-write-wins KV). D1 has no interactive transaction, so every guarded write is **one `batch`** (one transaction): the `UPDATE … WHERE version = ?` that claims the version, then `INSERT INTO version_conflict (stale) SELECT NULL WHERE changes() = 0`, then the rows, then the balance refresh. When the claim matched no row, that insert breaks the NOT NULL column of the always-empty `version_conflict` table (migration `0009`), D1 rolls the whole batch back and the app reloads and retries. Only that table's error counts as a conflict; any other failed constraint is reported as an error. A guarded write is never split over several batches.
- Rows are written with multi-row inserts (at most 100 bound parameters per statement, D1's limit) and related reads share one batch, because Workers Free allows 50 D1 queries per request and a batch counts as one. A large group is inserted hidden, in several batches, and published last; an import does the same over several requests (see "API" below).
- Expense lists and activity history page with **keyset cursors** (`expense_date`/`created_at`/`id`, not `OFFSET`). Adding or editing one expense writes that expense with its payers and shares, an activity and the balances that changed, not the whole group. Stats are computed in the browser (see "Stats" below); the Recurring tab reads only the open occurrences and the occurrences of one series.
- **Balance ledger** (migration `0006`): each paid-for row stores its exact `owed` amount (the same largest-remainder split as `getBalances`), and `participant_balances` keeps per-participant `paid`/`owed` sums, summed again in the same batch as every expense write; only the sums that changed are written. The balances page and the cross-group balance on `/groups` read one row per participant instead of loading the whole expense history. Groups written before `0006` have `balances_ready = 0`: their first balance read sums in memory as before, then fills the ledger after the response (skipped if the group changed meanwhile). Backups leave the derived table out; `restore-db.mjs` computes it again while restoring, so no request has to.
- Optional group PIN is stored as a keyed hash (`hmac1$salt$mac`: HMAC-SHA-256 with the server's `PIN_SECRET` over the group id, a random salt and the PIN), never returned to clients, and enforced on tRPC and the receipt routes via an HTTP-only cookie signed with the same secret. A new PIN has 6 to 8 digits (older 4-digit ones still unlock), so rounds of hashing cannot protect a leaked database; a key that is not in the database can. Older PBKDF2 and SHA-256 hashes still unlock, and are replaced with the keyed format after a correct PIN.
- Groups track `lastActivityAt` on mutations and `lastSeenAt` on reads. After **24 months** without either, cleanup soft-deletes them; soft-deleted groups can be restored for **30 days**, then are hard-deleted.
- The daily jobs (due recurring expenses, cleanup of expired groups and abandoned imports, orphan receipt photos, backup) run in the jobs Worker: see "Daily jobs" below. Overdue recurring expenses are also created when someone opens the group.
- Generated recurring copies do not count as activity, so an abandoned group with a recurring expense still expires.
- Expense search uses a `search_text` column lowercased in JavaScript (SQLite `LOWER()` only folds ASCII). `scripts/restore-db.mjs` fills it for rows of an older backup that lack it.
- **Daily writes** are guarded: see "Cloudflare Free Tier" above.
- Rate limits: 5 wrong PINs per address and group, then an hour's wait; 10 wrong ones a day per group from all addresses together, then no new device gets in for a day (devices already unlocked stay unlocked, and setting a new PIN on one lifts the lock); group creation 5/hour, imports 3/hour and receipt uploads 20/hour per address, saved expenses 2,000 rows/day (some 50 saves) and group changes 50/day per address, receipt uploads also 200 per group and 20,000 in total in 30 days. When a photo cap is reached, uploads stop for 30 days. The address is the one Cloudflare saw (`cf-connecting-ip`), an IPv6 one cut to its /64 network; `x-forwarded-for` is ignored, because the client writes it.
- Participants can hold **payment methods** (`participants.payment_methods`, JSON, migration `0005`). The registry in `src/lib/payment-methods/` validates them (IBAN checksum, phone and username formats) and builds the QR codes and links. JSON export is `exportVersion: 6` (5 added expense tag names, 6 the repeat interval and end date); versions 3 to 5 still import.
- Migration `0008` adds `expenses.recurrence_interval` and `expenses.recurrence_end_date`. **Run it before deploying code that uses it**, like `0007`.
- Migration `0007` adds `expenses.recurring_series_id` (backfilled by following each copy's `next_expense_created_at` and title back to the first occurrence) and the `tags` / `expense_tags` tables. **Run it before deploying code that uses it**: expense writes name the new column.
- **Receipt photos** are stored at `receipts/{groupId}/{docId}` in the private R2 bucket `spl1t-receipts`; nothing in it is public. Expenses store the app route `/api/groups/{groupId}/documents/{docId}`, which checks group access before streaming. See "Receipt photos" below.
- R2's free plan gives the whole account 10 GB and a million writes a month, backups and other projects included. So a photo is at most 4 MB, a group can hold 100 MB of receipts, uploads stop when the bucket reaches 8 GB, and the monthly upload caps above apply. When a cap is reached the form says so and the expense saves without a photo; an import drops the photos that do not fit. The limits are constants in `src/lib/documents.ts`; the totals are kept in the database (`receipt_files`, `app_state`, migration `0010`), never by listing the bucket in a request.

## Backups

- **Daily, automatic.** The jobs Worker copies every table that is not derived into the private R2 bucket `spl1t-backups`, a slice per run. SQLite writes each group with its expenses as JSON text and the Worker stores the text without parsing it, so the cost does not grow with the database. The parts are `parts/<date>/000001.json`, …; the manifest `manifests/spl1t-backup-<date>.json` is written **last**, with the row count of every table. A backup without a manifest is not complete and is never offered for restore.
- **Kept:** the last 30 days plus the first backup of each of the last 12 months. Older ones, and parts of a backup that never finished, are deleted by the same job.
- **Writes during the copy.** A slice is one database transaction and holds whole groups, so every group is in the backup as it was at one moment. Groups in different slices are from moments a few minutes apart, which no row can notice: no row refers to another group. A group too large for one slice is copied in pages that check the group's version, and is started over when it changed. A group created after its place was passed is in the next night's backup.
- **Download:** `npm run db:backup:download -- latest --remote` (or a date, `2026-12-24`) fetches the parts, checks them against the manifest's row counts and writes one file, `backups/spl1t-backup-<date>.json` (gitignored). Without `--remote` it reads the local bucket of `npm run dev`.
- **Manual dump:** `npm run db:backup` writes the **local** D1 database to `backups/spl1t-backup-<date>.json`; `npm run db:backup -- --remote` dumps the real one (needs `npx wrangler login`).
- **Restore:** `npm run db:restore -- <file>` (`.json` or `.json.gz`) loads a downloaded backup, a manual dump or a backup in the older single-file format into an **empty** database that already has the migrations; it refuses to run if the target has groups. It also fills the balance ledger, so no request has to compute a whole group afterwards. It writes to the **local** database unless you add `--remote`.
- **Receipt photos are not in a backup.** They stay in `spl1t-receipts`; a restore brings back the rows that point at them, and the nightly jobs count them again. While the database knows of no photo at all, as when it was just emptied, the jobs delete nothing from the bucket. Still, do not restore between 00:00 and 06:00 UTC, when they run.
- **Second net:** [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) restores the database to any minute of the last 7 days on the Free plan (`npx wrangler d1 time-travel restore spl1t --timestamp=<time>`). Use it for a mistake noticed quickly; the dated copies cover everything older.
- `/api/health` reports the date and age of the last complete backup.

## Receipt photos

- **Upload.** The browser resizes and compresses the photo, then sends the bytes to `POST /api/groups/{id}/documents`. The Function checks group access (PIN included), the rate limit and the caps, reads the first 12 bytes to see that it is a JPEG, PNG or WebP image, and streams the rest to R2 without holding or decoding the file. The declared type and the file name are ignored.
- **View.** `GET /api/groups/{id}/documents/{docId}` checks group access again and streams the object back with `nosniff`, a locked-down Content-Security-Policy (`default-src 'none'; sandbox`), `Cross-Origin-Resource-Policy: same-origin`, private caching and a neutral file name. A document id is 21 random characters and is only ever looked up under its own group, so a link to another group's photo answers 404.
- **Delete.** Removing a photo, replacing it, deleting the expense or purging the group deletes the object. Photos that were uploaded but never saved with an expense are removed by the nightly jobs after 7 days.
- **Without the bucket** (no `RECEIPTS` binding) uploads and photos answer 404, expenses still save without photos, and the rows of photos stored elsewhere are kept untouched; `/api/health` says whether receipts are on.
- **Limits:** see "Data model notes". A JSON import copies the photos of groups the importing browser can open; others, and those of deleted groups, are left out.

## Daily jobs

The Worker in `jobs/` (**spl1t-jobs**) has a cron and nothing else: no address, no `fetch` handler. Every 2 minutes between 00:00 and 06:00 UTC it does one small slice of work and saves where it stopped (`app_state`, migration `0010`), so a run usually costs about 5 ms of CPU and under 30 calls to D1 and R2, whatever the size of the database. What a night does not finish, the next one continues.

| Job | What a night does |
| --- | --- |
| Recurring expenses | Creates the occurrences that are due, 10 per group and pass. They are also created when someone opens the group |
| Cleanup | Soft-deletes groups unused for 24 months, purges groups deleted more than 30 days ago and imports abandoned for an hour, with their photos, in slices; drops old rate-limit rows |
| Receipts | Removes photos no expense uses after 7 days, and counts what the bucket holds |
| Backup | See "Backups" |

- **Fair.** A run does two steps, the jobs with work left take turns, and each run starts with the next job, so a large backup cannot starve the cleanup. A job that fails is logged and tried again in the next run; the others go on.
- **Safe to interrupt or run twice.** A run takes a 2-minute lease with a compare-and-set on the state row; a second run started meanwhile does nothing. A run that is killed loses its lease by time, and its slice is done again from the saved cursor: every step can be repeated without harm.
- **Try it locally:** `npm run jobs:dev`, then `curl "http://127.0.0.1:8789/__scheduled"` once per run. It works on the same local database and buckets as `npm run dev`.

## Pay buttons (this fork)

In **Settings → Participants**, open **Payment details** under a person and add how they want to be paid. On **Balances**, each suggested reimbursement to that person gets a **Pay** button with the amount and a message (`spl1t · <group>`) filled in, then **Record as paid**.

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
- They are sent when the connection returns, when you come back to the tab, or when you open a group. The expense id is fixed on the device, so a retry never creates a duplicate.
- PIN-protected groups keep queued expenses until you unlock them (**Unlock to sync**). Editing or deleting offline, and attaching photos offline, are not supported.

## Local database

`npm run dev` applies pending migrations to a local D1 database in `.wrangler/state` (gitignored) and starts the API and the UI on it. The two R2 buckets are local folders in the same place. Nothing local ever reaches the real database or buckets: only commands with `--remote` do.

```bash
npm run db:migrate:local                 # apply migrations/ to the local database
npm run db:restore -- backups/<file>     # load a backup into it (must be empty)
npm run db:backup                        # dump it to backups/
npm run db:backup:download               # fetch the newest backup the jobs wrote to the local bucket
node scripts/seed-local.mjs              # write backups/seed.json: made-up groups, thousands of expenses
npm run db:migrate:remote                # apply migrations/ to the real database
```

To start again from nothing, delete `.wrangler/state` and run `npm run db:migrate:local`. A restored backup holds real people's data: keep it private and delete it when done.

A restored backup has expenses that point at receipt photos (`/api/groups/{id}/documents/{docId}`). They show once the files are in the bucket under the same keys: put them in `<folder>/<group id>/<document id>` and run `node scripts/import-receipts.mjs <folder>` (add `--remote` for the real bucket). Until then such a photo answers 404 and the expense works without it.

## UI

The UI is a static single-page app. `npm run build` writes everything Cloudflare Pages serves into `dist`: `index.html`, the hashed files in `assets/`, the files of `public/` and the two files of `static/` (`_routes.json`, `404.html`).

- **Addresses** are the same as before, query parameters included: `/`, `/groups`, `/groups/create` and every page under `/groups/{id}/`. The table is `src/app/routes.tsx`; the router (`src/router`) is a few hundred lines on the History API: links without prefetch, `push`/`replace`/back/forward, scroll position per history entry, `/groups/{id}` opening the expenses without a history entry.
- **Deep links without a Function.** `public/_redirects` answers `/groups` and `/groups/*` with `index.html` (status 200). Nothing else is rewritten, so any other unknown address gets the real 404 of `static/404.html`, and bots probing `/wp-login.php` cost nothing. A new top-level page needs a line there; `src/app/routes.test.ts` fails if the table and the file disagree. An unknown address under `/groups/` shows the app's "not found" screen with status 200.
- **Headers** are in `public/_headers`: the usual security headers and a strict Content-Security-Policy. Scripts come from files of the site only: no `unsafe-eval`, no inline script (the theme script is `public/boot.js`). Styles still allow inline, which the UI components need. `Referrer-Policy: same-origin`, so the address of a group, which is its key, is never sent to another site. `/assets/*` is cached for a year (`immutable`); the HTML, `sw.js` and the manifest are revalidated on every load. Pages under `/groups` carry `X-Robots-Tag: noindex, nofollow`, and `robots.txt` disallows them.
- **Languages.** The language is chosen in the browser: the `NEXT_LOCALE` cookie if set, else the best match of the browser's languages, else English (`src/lib/locale.ts`). Only that language's messages and currency names are downloaded, before the first render, so there is no flash of another language. Missing translations fall back to English at build time (`src/i18n/merge-messages.ts`).
- **Page titles** are set in the browser. A link shared in a chat therefore shows the general title, description and image of `index.html`, no longer the name of the group: a static page cannot know it.
- **Code is loaded per page.** Each route is its own file; the import parsers, the CSV writer, the QR code and the expense form load when used. First-load JavaScript, compressed (gzip): `/groups` 195 kB (Next.js: 376 kB), a group's expense list 232 kB (399 kB). `npm run build` prints the table.
- **Offline.** `public/sw.js` stores the app's files and serves them when the network fails; it never answers `/api/`. A page of a group asks it to store every file of the build (other languages left out), so a group seen once opens offline on any of its pages, and an expense saved offline is queued and sent when the connection is back. Hashed files are served from the cache first; the HTML is fetched from the network first, so a deploy shows at once.
- **After a deploy** a page that was already open may ask for a file that is gone. It then reloads once (not again within ten minutes, and not offline): `src/lib/chunk-reload.ts` for code loaded later, `public/boot.js` for the files `index.html` names.
- **Name.** The name shown to users is one constant, `APP_NAME` in `src/lib/app-name.ts`. `public/manifest.webmanifest`, `public/offline.html` and `static/404.html` cannot import it and repeat it; a test compares them. Storage keys, cache names and the PIN cookie have names of their own that must not change: a browser would lose what it holds.
- **Settings of the build** are optional and start with `VITE_` (they were `NEXT_PUBLIC_`): `VITE_BASE_URL` (address for the share image, `robots.txt` and `sitemap.xml`; default `https://split.boxtaiwan.com`), `VITE_DEFAULT_CURRENCY_CODE` (default `USD`). See `.env.example`. They are fixed when the app is built.

## API

The API is a set of Cloudflare Pages Functions, on the routes listed in `static/_routes.json` and nowhere else; there is no middleware and no catch-all route. The files in `functions/api/` only hand the request to `src/server/`.

| Route | What it does |
| --- | --- |
| `/api/trpc/*` | Everything the UI reads and writes |
| `/api/groups/{id}/documents` | Upload of a receipt photo (POST), streamed to R2 |
| `/api/groups/{id}/documents/{docId}` | A receipt photo (GET), streamed from R2; a group with a PIN needs the unlock cookie |
| `/api/exchange-rates` | Proxy to Frankfurter, cached for an hour, so the browser calls no third party |
| `/api/health`, `/api/health/liveness`, `/api/health/readiness` | Health checks (below) |

- **One request, one context.** The cookie, the client address, the cookies to set and `waitUntil` travel with the request (AsyncLocalStorage, `src/server/request-context.ts`), never in a global: one isolate serves several requests at once. That is why `wrangler.toml` has the `nodejs_als` flag, and only that one.
- **Settings** come from the Function's environment. `PIN_SECRET` (32 characters or more) is required: without it every API route answers 500 and says why, except the health checks. Locally it is in `.dev.vars`, which `npm run dev` creates from `.dev.vars.example`; in production set it with `npx wrangler pages secret put PIN_SECRET`. Changing it locks every group that has a PIN.
- **Answers** carry `cache-control: no-store` and `x-content-type-options: nosniff`, and never a stack trace. Request bodies over 256 kB are refused. The receipt routes are the exception: an upload may be 4 MB, and a photo is cached privately by the browser for an hour.
- **Imports** are parsed in the browser and sent as `start`, `chunk`s and `finish`. Each chunk is checked like a whole file was, the group stays invisible until `finish`, a chunk sent twice is written once, and an import that stops half way is purged by the cleanup after an idle hour. A chunk is small enough to cost about 2 ms of the 10 ms CPU a request gets (`src/lib/import-chunks.ts`).
- **Stats** are not computed by the API. `groups.stats.rows` answers a page of up to 1,000 expenses as one compact JSON text, which the database writes itself (`json_array`), with the same PIN check as every read. It costs 3 D1 queries for the first page and 2 for a later one, and about 2 ms of CPU however large the group is (`src/lib/stats-rows.ts`, measured with `BENCH=1 npx jest src/server/stats-rows.bench.test.ts`).
- **Exports** are not built by the API either. `groups.export.rows` answers pages of 500 expenses or 1,000 history entries as JSON text written by the database, with a keyset cursor and the same version mark as the stats; the browser puts the JSON or CSV file together (`src/lib/export-rows.ts`). A page costs 2 D1 queries and about 2 ms of CPU; the old single route cost 119 ms for 5,000 expenses.
- **My groups** reads the balances of up to 100 groups in one query (`groups.balances.forUser`), with the PIN rule of every read: a group with a PIN that this browser has not unlocked is left out.
- **Size**: `npm run build:api` bundles the Functions and prints what the bundle is made of (325 kB, 103 kB gzipped). `npm run build:jobs` does the same for the jobs Worker (218 kB, 68 kB gzipped).

Cloudflare counts every Function call against one daily limit shared by all projects of the account (100,000 on Free). Only the routes in `static/_routes.json` reach a Function; add new ones there. A made-up `/api/` path gets the static 404 and costs nothing. On the custom domain a firewall rule also blocks every `/api/` request that does not come from the app's own pages.

## Extra UX (this fork)

Where an idea came from an issue or pull request of the original Spliit, it is linked.

| Feature                                      | Notes                                                                                                                                                                                                                                                                                                                                               | Prior art                                                                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pay buttons**                              | SEPA EPC QR, MobilePay, Swish, Bizum, Venmo, PayPal.me, Revolut.me on suggested reimbursements; one file per method.                                                                                                                                                                                                                                | This fork; written to be ported upstream                                                                                                                 |
| **Receipt photos (private)**                 | Client-side resize, private R2 bucket, streamed through a PIN-checked route; cleaned up with the expense or group.                                                                                                                                                                                                                                  | Upstream document uploads (S3), reimplemented without public URLs                                                                                        |
| **Offline add**                              | IndexedDB queue + persisted group data; idempotent sync by client-minted expense id.                                                                                                                                                                                                                                                                | This fork                                                                                                                                                |
| **Daily backups**                            | Full copy to a private R2 bucket in small slices, manifest written last, 30 daily + 12 monthly; restore script fills the balance ledger.                                                                                                                                                                                                            | This fork                                                                                                                                                |
| **Daily jobs Worker**                        | One cron, a bounded slice per run with a saved cursor and a lease: recurring expenses, cleanup, orphan photos, backup.                                                                                                                                                                                                                              | This fork                                                                                                                                                |
| **Paged export**                             | JSON and CSV files are built in the browser from pages of 500 expenses; same content and names. JSON can be imported again; a CSV with reimbursements cannot.                                                                                                                                                                                                                                   | This fork                                                                                                                                                |
| **Copy expense**                             | From the expense list or edit header icon (opens create prefilled).                                                                                                                                                                                                                                                                                 | Upstream [#527](https://github.com/spliit-app/spliit/issues/527)                                                                                         |
| **Amount math**                              | Expressions in the amount field (`10+5.50`, `5*8`, …) on blur/save.                                                                                                                                                                                                                                                                                 | Upstream [#184](https://github.com/spliit-app/spliit/pull/184)                                                                                           |
| **Default split mode**                       | Stored on the group (device localStorage can still override).                                                                                                                                                                                                                                                                                       | Upstream [#366](https://github.com/spliit-app/spliit/pull/366)                                                                                           |
| **Even-split cents**                         | Integer remainder allocation so balances don’t drop a cent.                                                                                                                                                                                                                                                                                         | Upstream [#374](https://github.com/spliit-app/spliit/issues/374) / [#427](https://github.com/spliit-app/spliit/pull/427)                                 |
| **Share QR**                                 | QR in the share popover.                                                                                                                                                                                                                                                                                                                            | Upstream [#500](https://github.com/spliit-app/spliit/pull/500)                                                                                           |
| **Optional group PIN**                       | 6–8 digits for new PINs (older 4-digit ones still unlock); HTTP-only unlock cookie; keyed HMAC-SHA-256 hash; rate limited.                                                                                                                                                                                                                          | Upstream [#373](https://github.com/spliit-app/spliit/issues/373)                                                                                         |
| **Notes + history + document links in JSON** | Export/import round-trips expense notes, group information, activity history, and document **URLs** (`exportVersion: 6`); photos are copied on import.                                                                                                                                                                                              | Follow-up to upstream [#546](https://github.com/spliit-app/spliit/pull/546); expense notes also in [#165](https://github.com/spliit-app/spliit/pull/165) |
| **Soft-delete + inactivity expiry**          | Manual soft-delete with 30-day restore; auto soft-delete after 24 months without activity; the jobs Worker hard-deletes after grace.                                                                                                                                                                                                                | Upstream [#420](https://github.com/spliit-app/spliit/pull/420)                                                                                           |
| **Local-today expense date**                 | New/duplicate/reimburse defaults use the local calendar day at UTC midnight, so the date input is not tomorrow (west of UTC) or yesterday (east of UTC).                                                                                                                                                                                            | Upstream [#629](https://github.com/spliit-app/spliit/pull/629)                                                                                           |
| **Field-array form errors**                  | `FormMessage` reads `error.root.message` so split-mode refinements (percent/amount sums) never render the string `undefined`.                                                                                                                                                                                                                       | Upstream [#608](https://github.com/spliit-app/spliit/pull/608)                                                                                           |
| **Paste amount parsing**                     | Normalizes pasted US/EU currency amounts in number fields.                                                                                                                                                                                                                                                                                          | Upstream [#531](https://github.com/spliit-app/spliit/pull/531)                                                                                           |
| **Selector keyboard nav**                    | Category/currency pickers use cmdk CommandList.                                                                                                                                                                                                                                                                                                     | Upstream [#491](https://github.com/spliit-app/spliit/pull/491)                                                                                           |
| **Mobile tab icons**                         | Icon-only tabs on small screens; labels from sm.                                                                                                                                                                                                                                                                                                    | Upstream [#539](https://github.com/spliit-app/spliit/pull/539)                                                                                           |
| **Monthly spending + balance timeline**      | CSS stacked category charts, category breakdown, and balance timeline on Stats.                                                                                                                                                                                                                                                                     | Upstream [#532](https://github.com/spliit-app/spliit/pull/532) / [#555](https://github.com/spliit-app/spliit/pull/555)                                   |
| **Stats cards + drill-downs**                | Period selector, summary, spending over time / participant / category, recurring estimate, click-a-bar expense lists.                                                                                                                                                                                                                               | Upstream [#584](https://github.com/spliit-app/spliit/pull/584) / [#586](https://github.com/spliit-app/spliit/pull/586)                                   |
| **Global balance**                           | Net across visited groups on My groups, bucketed by currency.                                                                                                                                                                                                                                                                                       | Upstream [#583](https://github.com/spliit-app/spliit/pull/583)                                                                                           |
| **Settle in another currency**               | Reimbursements can show the transfer amount in a non-group currency; group amount stays authoritative.                                                                                                                                                                                                                                              | Upstream [#588](https://github.com/spliit-app/spliit/pull/588)                                                                                           |
| **Unified share math**                       | One apportionment for balances, stats, CSV, and the form (Hamilton remainder).                                                                                                                                                                                                                                                                      | Upstream [#562](https://github.com/spliit-app/spliit/pull/562)                                                                                           |
| **Locale week start**                        | Expense/activity “this week” follows the UI locale, not Sunday.                                                                                                                                                                                                                                                                                     | Upstream [#559](https://github.com/spliit-app/spliit/pull/559)                                                                                           |
| **PWA service worker**                       | Offline shell + update Reload toast; never caches API or mutations. Home-screen name **spl1t**.                                                                                                                                                                                                                                                     | Upstream [#587](https://github.com/spliit-app/spliit/pull/587)                                                                                           |
| **Splitwise import**                         | CSV reconstruction (EN/DE headers) via the same Import control.                                                                                                                                                                                                                                                                                     | Upstream [#483](https://github.com/spliit-app/spliit/pull/483)                                                                                           |
| **CSV saldo export**                         | Participant columns are per-expense saldo; reimbursements Cost=0.                                                                                                                                                                                                                                                                                   | Upstream [#473](https://github.com/spliit-app/spliit/pull/473)                                                                                           |
| **Translated page titles**                   | Set in the browser from the route and the group name (`src/app/app.tsx`).                                                                                                                                                                                                                                                                           | Upstream [#537](https://github.com/spliit-app/spliit/pull/537)                                                                                           |
| **Calendar month grouping**                  | Optional group setting for roommate-style monthly lists.                                                                                                                                                                                                                                                                                            | Upstream [#530](https://github.com/spliit-app/spliit/pull/530)                                                                                           |
| **Multiple payers**                          | Split who paid an expense across several participants; balances/export/import aware. Legacy paidById migrates on read.                                                                                                                                                                                                                              | Upstream [#396](https://github.com/spliit-app/spliit/pull/396)                                                                                           |
| **Reorder participants**                     | Drag-and-drop + Sort A–Z; order persisted in SQLite.                                                                                                                                                                                                                                                                                                | Upstream [#416](https://github.com/spliit-app/spliit/pull/416)                                                                                           |
| **Tricount import**                          | GDPR CSV export via the same Import control as Spliit JSON.                                                                                                                                                                                                                                                                                         | Upstream [#526](https://github.com/spliit-app/spliit/pull/526)                                                                                           |
| **Keep by-amount shares on reopen**          | Nested share inputs no longer register as their own fields, so reopening an uneven-by-amount expense does not even-split it.                                                                                                                                                                                                                        | Upstream [#638](https://github.com/spliit-app/spliit/pull/638)                                                                                           |
| **Remainder + named split difference**       | Emptying a by-amount share suggests the remainder as a placeholder; the error names the sum and how far off it is.                                                                                                                                                                                                                                  | Upstream [#639](https://github.com/spliit-app/spliit/pull/639)                                                                                           |
| **Group expenses by stored calendar day**    | Expense list headers use the DATE column’s calendar day, so the 1st of a month is not filed under last month west of UTC.                                                                                                                                                                                                                           | Upstream [#635](https://github.com/spliit-app/spliit/pull/635)                                                                                           |
| **Even-split preview matches save**          | Create form mints the expense id, so the leftover cent shown before save is the one stored. A failed create mints a new id so retry does not upsert over the first row.                                                                                                                                                                             | Upstream [#647](https://github.com/spliit-app/spliit/pull/647)                                                                                           |
| **By-amount shares at the custom rate**      | With "Use custom rate" on, each typed share converts at the form's rate (custom or fetched), the same one the total uses, so a correct split is not rejected.                                                                                                                                                                                       | Upstream [#696](https://github.com/spliit-app/spliit/pull/696)                                                                                           |
| **Repeat interval and end date**             | A recurring expense can repeat every N days, weeks, months or years (1–365) and have a last day. Finished series stay listed as finished in the Recurring tab and never count as due; a later end date resumes them, including the occurrences missed in between. Stats spread the cost over the interval. In the JSON export (`exportVersion: 6`). | Upstream [#731](https://github.com/spliit-app/spliit/pull/731)                                                                                           |
| **"Nobody" stays nobody**                    | Going back to "I don't want to select anyone" in the "Who are you?" dialog stores `None` like everywhere else; browsers that stored the old `none` are read correctly.                                                                                                                                                                              | Upstream [#733](https://github.com/spliit-app/spliit/pull/733) (dialog half; the settings form was already right)                                        |
| **Edited rate recomputes the amount**        | Changing only the conversion rate of a saved foreign-currency expense recomputes its group-currency amount; a fetched rate on opening still leaves it alone.                                                                                                                                                                                        | Upstream [#726](https://github.com/spliit-app/spliit/pull/726) (fixes [#482](https://github.com/spliit-app/spliit/issues/482))                           |
| **Refused participant removal explained**    | The server refuses removing a participant on any expense (`CONFLICT`). The settings page reloads the group and names who is still on an expense in a toast.                                                                                                                                                                                         | Upstream [#671](https://github.com/spliit-app/spliit/pull/671) (UX part; this app has no cascade deletes)                                                |
| **Stale group settings are refused** | The settings form sends a fingerprint of the group it was opened with (`src/lib/group-settings-key.ts`). If someone else changed the name, currency or people since, nothing is saved, and the form reloads with a message. New expenses do not count as a change. | This fork |
| **By-amount split keeps its proportions** | Editing an expense that was split by amount: another payer leaves the amounts alone, another total scales them (70/30 of 100 becomes 84/36 of 120). With other people ticked the parts are equal again. | This fork |
| **Thousands separators in amounts** | `1,250` and `1.250` are read as 1250, and `1,250.50` as 1250.50, also inside formulas. In currencies with three decimals (KWD, BHD) `1.250` stays one and a quarter. | This fork |
| **Two people editing one expense**           | The expense comes with a fingerprint that the form sends back (`src/lib/expense-key.ts`). If someone else changed the expense in the meantime, nothing is saved and the form reloads with a message. | This fork |
| **Refused queued expenses wait**             | An offline expense the server refuses is tried again after 5 minutes, then after twice as long each time, up to a day. An HTML error page in place of the API counts as "no connection", so new expenses are kept on the device. | This fork |
| **Zod 4 + resolvers 5**                      | zod 4.6.7+ (past GHSA-mrhx-c7xc-m3w5) and @hookform/resolvers 5; translated error keys kept; import caps paidBy at 100 and paidFor at 500 per expense.                                                                                                                                                                                              | Upstream [#589](https://github.com/spliit-app/spliit/pull/589) (zod and resolver parts only)                                                             |
| **Recurring tab**                            | Lists active recurring series (soonest next date first); a series page shows its history, Edit opens the latest occurrence, Stop ends the series and keeps every occurrence. Series id in `expenses.recurring_series_id` (migration `0007`, backfilled).                                                                                            | Upstream [#700](https://github.com/spliit-app/spliit/pull/700)                                                                                           |
| **Expense tags**                             | Group-owned tags (max 10 per expense, 50 characters, reused by case-insensitive name), filter beside search (tags OR "Untagged", AND the text), search matches tag names, spending-by-tag card with drill-down, copied to recurring occurrences, in JSON (`exportVersion: 5`) and CSV exports and backups.                                          | Upstream [#711](https://github.com/spliit-app/spliit/pull/711)                                                                                           |
| **Stats drill-down scrolls**                 | The expense list in a stats drill-down scrolls instead of being cut off at 80% of the screen, and names who paid.                                                                                                                                                                                                                                   | Upstream [#706](https://github.com/spliit-app/spliit/pull/706)                                                                                           |
| **Trimmed names**                            | Group names, participant names and expense titles are trimmed, so spaces alone are rejected and "Alice " counts as a duplicate of "Alice".                                                                                                                                                                                                          | Upstream [#704](https://github.com/spliit-app/spliit/pull/704)                                                                                           |
| **Export / input hardening**                 | CSV formula escape, Zod max caps, expense date bounds, security headers, error boundaries.                                                                                                                                                                                                                                                          | This fork                                                                                                                                                |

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
- Current exports have `exportVersion: 6` and include expense `id`s (needed to re-link history), and expense **document links** (`url` / dimensions — not file bytes).
- Binaries are not embedded. A link to a photo of this app is copied into the new group when the importing browser can open the group it came from (PIN included) and the receipt caps allow, at most 6 photos per request. Every other link (another site, a group the browser cannot open, a deleted group, no room left) is dropped: the expense is imported without that photo. Recurring-expense links are still not restored.
- An expense gets a new id on import, and the cent left over by an uneven split is handed out by that id: after an import one cent of such an expense can sit with another participant. Totals per expense never change.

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

| Feature                          | Upstream dependency               | Status here                                                               |
| -------------------------------- | --------------------------------- | ------------------------------------------------------------------------- |
| Expense document / image uploads | S3 (or compatible object storage) | **Back** as receipt photos in a private R2 bucket (see "Receipt photos"). |
| Create expense from receipt scan | OpenAI + storage                  | **Disabled**; no OpenAI client or API keys.                               |
| Category extract from text/image | OpenAI                            | **Disabled**; same as above.                                              |

What changed vs upstream:

- Prisma and Postgres were replaced with SQLite tables on **Cloudflare D1**.
- **Balances come from a stored ledger**, not a full scan. Upstream loads every expense of a group (and of every group in the cross-group balance) on each balances view and sums them in JavaScript, so the cost grows with group history. Here every expense write also rebuilds per-participant sums in SQL, so a balance read is one row per participant. Rounding is unchanged: the ledger stores the same largest-remainder split, and tests compare it against `getBalances`. Proposed upstream in [spliit-app/spliit#686](https://github.com/spliit-app/spliit/issues/686).
- S3/OpenAI packages and env vars were dropped. Keep `VITE_ENABLE_RECEIPT_EXTRACT` and `VITE_ENABLE_CATEGORY_EXTRACT` unset or `false` (the build refuses to run otherwise).
- Receipt photos need the `RECEIPTS` R2 binding of `wrangler.toml` (bucket `spl1t-receipts`) and no key or token: a binding is not a secret. `enableExpenseDocuments` in `src/lib/featureFlags.ts` shows or hides the photo field in the UI. Receipt/category AI would need an explicit product decision.

## Run locally

1. Clone the repository: `git clone https://github.com/t0ma5/spl1t.git`
2. Install:

```bash
npm install
```

3. Run `npm run dev` and open `http://localhost:3000`. It creates and migrates the local D1 database, then starts two servers: the API (`wrangler pages dev`, port 8788) and the UI (Vite, port 3000, with hot reload), which passes `/api/*` on to the API so the browser sees one origin. The API's settings are in `.dev.vars`, which `npm run dev` creates from `.dev.vars.example`. The UI needs no settings; to change one, copy `.env.example` to `.env.local`. The database needs no variable: it is the `DB` binding in `wrangler.toml`
4. `npm run build` builds the UI into `dist` and prints the first-load JavaScript per page. `npm run preview` builds and serves `dist` exactly as Cloudflare Pages does (redirects, headers, Functions, local D1) on `http://127.0.0.1:8788`: use it to check anything about hosting or the service worker, which `npm run dev` does not run
5. `npm run jobs:dev` runs the jobs Worker on the same local database and buckets (port 8789); each `curl "http://127.0.0.1:8789/__scheduled"` is one cron run
6. Before committing: `npm run check` (types, lint, tests, the API bundle and the jobs Worker bundle)

## Deploy

`npm run deploy` does, in this order: build the UI, run the checks, apply new migrations to the real database (`wrangler d1 migrations apply spl1t --remote`), upload `dist` to the Pages project **spl1t** (`wrangler pages deploy dist --project-name spl1t --branch main`; the output must say "Uploading _routes.json"), then deploy the jobs Worker (`wrangler deploy --config jobs/wrangler.toml`). Migrations only add, so the old code keeps working while the new one arrives; the Worker comes last because it needs the new tables.

Once, before the first deploy (the steps are in [PORT.md](PORT.md)): create the two R2 buckets `spl1t-receipts` and `spl1t-backups`, and set `PIN_SECRET` on the Pages project. The buckets stay private: no public access, no custom domain, no `r2.dev` address.

It replaces the live app. A preview deployment (the Pages command with another `--branch`) shows the pages only: its API answers 403, because it would use the live database. Test the API with `npm run preview`.

Never rename or edit a migration file that was applied: D1 records them by file name.

## Health check

- `GET /api/health/readiness` or `GET /api/health` — API ready: a read-only D1 probe and the configuration (`PIN_SECRET`); 503 says which one fails. It also says whether receipts are on and how old the last complete backup is (reported, not judged: a late backup does not make the API unhealthy)
- `GET /api/health/liveness` — the Function runs, nothing else is checked
- On the live address the firewall rule lets these through only from the site's own pages: open the site and run `await (await fetch('/api/health')).json()` in the browser console. An outside monitor gets 403

## Credits

Based on **[Spliit](https://github.com/spliit-app/spliit)** by [Sebastien Castiel](https://github.com/scastiel) and contributors: the idea, the interface and the core of the app are theirs.

## License

MIT, see [LICENSE](./LICENSE). The same license as Spliit, whose copyright notice it keeps.
