# Birkemeier Nursery

A simple website for the nursery's packing, yard inventory and customer orders.
Phones in the packing shed, a computer in the office, one shared set of records.

**Setting it up for the first time:** see [SETUP.md](SETUP.md).

## How it works

- **Sign in:** tap your name. The phone remembers it. "Switch" changes person.
- **Pack Trees** (Trent, Loren, Rich, Tyler): tap a variety, a box size and the number of boxes,
  then Save. The Save button shows the total (for example `4 × 500 = 2,000 trees`). The screen
  remembers each person's last variety, box size and box count. "Custom" is for odd amounts.
- **Inventory** (everyone): trees physically in the yard per variety, full standard boxes plus
  leftover trees, and how many are promised to orders (trees in bank boxes waiting for pickup, and trees not yet packed into custom
  boxes).
- **Customer Orders** (Nancy, Tyler; others can view): an order has a customer name, an optional
  pickup date, custom box lines (variety + number of trees) and bank box lines (variety + number of boxes). Status
  goes Not Packed → Packed → Delivered.
  - **Packed** takes the trees packed into the custom box out of yard inventory.
  - **Delivered** takes the bank box trees out of yard inventory.
  - Moving an order back, or changing its contents after packing, adjusts the inventory by
    exactly the difference and records it. Double taps and two people saving at once cannot
    deduct twice.
- **History** (everyone): every change to yard inventory, who made it and when, filterable by
  variety, with the running total. Packing mistakes are fixed with **Fix this entry**: the
  original stays, and the correction is recorded next to it. Settings → "Change log" lists box size
  changes, order edits, and employee/settings changes.
- **Settings** (Tyler only): varieties (name, color, standard box size, remove/restore),
  people and their permissions, website name, and the box size buttons on the packing screen.

### Why inventory is always explainable

Inventory is never stored as a number that gets overwritten. Every change is a row in the
`inventory_ledger` table (packing, custom boxes packed, bank boxes delivered, corrections,
adjustments), and the trees in the yard are the sum of those rows. Everyday fixes add a new row
instead of changing an old one. Only an administrator can delete rows (one packing entry or
adjustment, or "Clear history"); a short note of every deletion is kept in Settings → "Change log".
Packing entries and bank box lines store the box size they were recorded with, so changing a
variety's standard size never changes past records.

### Permissions

| | Pack trees | Change box sizes | Orders & inventory adjustments | Settings |
|---|---|---|---|---|
| Trent, Loren, Rich | ✓ | ✓ | view only | |
| Nancy | | | ✓ | |
| Tyler (administrator, password) | ✓ | ✓ | ✓ | ✓ + delete or clear history |

The Worker checks these permissions on every request, so hiding a button is never the only protection.

> **Security note.** Administrators sign in with a password (a Cloudflare secret, see SETUP.md).
> Everyone else signs in by tapping their name, with no password. The permissions above stop
> mistakes, but anyone who finds the website address could pick a packer's or Nancy's name
> and change records. If that ever becomes a concern, the sign-in check lives in one function
> (`worker/src/auth.js`) so a stronger method such as Cloudflare Access can be added there.

## Project layout

```
docs/                    the website (served by GitHub Pages)
  index.html
  css/styles.css
  js/config.js           API address
  js/api.js              all calls to the server
  js/session.js          who is signed in, shared lists
  js/ui.js               small display helpers
  js/views/*.js          one file per screen (pack, inventory, orders, order, history, admin, signin)
worker/                  the API (Cloudflare Worker)
  migrations/            database tables, one numbered SQL file per change
  src/index.js           list of API addresses
  src/auth.js            who is asking, and what they may do
  src/order-logic.js     the Packed/Delivered inventory rules (no database code)
  src/handlers/*.js      the work behind each API address
  test/                  automated tests, including the full McDonald scenario
```

## Making changes later (for Tyler)

- **Day-to-day changes** (varieties, colors, box sizes, people, permissions) are made in the
  website under **Settings**. No code needed.
- **Code changes:** edit files on GitHub (or ask Claude to). Changes merged into `main` go live
  automatically: GitHub Pages republishes `docs/` within a minute or two, and Cloudflare
  redeploys `worker/`.
- **Database changes:** never edit `0001_initial.sql` after it has been deployed. Add a new
  file such as `worker/migrations/0002_add_something.sql`; the next deploy applies it once.
- **Before merging code changes**, run `npm test` in `worker/` if you can.

### Future: scanning paper invoices

Not built yet, on purpose. The order data is ready for it: orders have a `source` column
(`manual` today), and the server's order creation accepts a plain list of
`{ kind, variety_id, trees | boxes }` lines. A scanner would read the photo or PDF, match names
to the variety list, show the result as an editable draft for a person to approve, and only then
create the order through the same code. Staff would still split trees between custom boxes and bank boxes.

## Updating the website files

After changing anything in `docs/`, run `node tools/stamp-version.mjs` before committing.
It stamps `?v=<version>` on every script and stylesheet address and updates `docs/version.json`; open pages and home-screen shortcuts check that file
(on opening, every 2 minutes, and when the app comes back to the screen) and reload
themselves when it changes. A test in `worker/` fails if it was forgotten.
