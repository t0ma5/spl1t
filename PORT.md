# spl1t: the Cloudflare version of spli7

Copied from spli7 at `053ff40`, with its history. spli7 (Vercel + Turso) stays its own project and stays live. This one is for Cloudflare only: Pages, D1, R2. No port work is done yet, so the code here is still the Next.js app.

Limit to respect: Workers Free allows 10 ms CPU and 50 D1 queries per request, and 100,000 requests a day shared by every project on the account.

## Steps

1. **Database on D1.** Replace the interactive transactions in `src/lib/db/d1.ts` with one `batch`: the version claim, then `INSERT INTO groups (id) SELECT NULL WHERE changes() = 0`, then the writes. A NOT NULL error means a conflict: everything rolled back, so reload and retry. Tested on real D1 on 2026-12-23: 12 saves at once gave 12 rows.
2. **API on Pages Functions**, on `/api/*` only: `_routes.json` includes just that, no `_middleware`, a `404.html` is shipped. Replace the 100,000-round PIN hash with a keyed hash. Split imports into small requests.
3. **Stats and CSV in the browser.** Stats on 300 expenses took 11 ms median and 24 ms at worst on the server.
4. **Static pages with Vite.** The `spliit-cloudflare` remote has small replacements for `next/link`, `next/navigation`, `next/image` and `next-intl` in `src/shims`. Reuse those (MIT). Its database and API lack many spli7 features, so do not start from them.
5. **Extras.** Receipts in R2, daily jobs in a small Worker, backups.
6. **Test, then launch.** Four users at once on the full app. Normal requests stay under 10 ms, and balances equal the Turso version to the cent.

## Launch

- `spl1t.pages.dev` sends everyone to spli7 with a temporary redirect (302) until launch. Deploying the app replaces it. It was a permanent redirect (301) before 2026-12-23, so browsers that saw that one may need their cache cleared.
- The old `spl1t` D1 database holds an earlier copy of real data. Use a new database, and do not delete the old one without asking the owner.
