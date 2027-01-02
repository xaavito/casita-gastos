# casa

Household expenses and utility bills for two people, installed as a PWA on both phones.

The repo is public: names, emails, domains, IPs and real data never go in tracked files. Deployment specifics live
in `CLAUDE.local.md` (gitignored).

## Architecture

```
phone (PWA) / browser ──HTTPS──> Cloudflare tunnel ──> node server.js 127.0.0.1:8796 ──> SQLite /var/lib/casa/casa.db
home network ──HTTP──> nginx casa.lan :80 (LAN allow list) ──┘
(Google login on the public hostname; casa.lan only picks who you are, LAN_NO_LOGIN=1, decided 2026-12-24)
```

- **No dependencies.** Node >= 24 built-ins only: `node:http` for the server, `node:sqlite` for the DB,
  `node:test` for tests. Frontend is plain ES modules with no build step; Chart.js is vendored in `public/vendor/`.
- `server.js`: `createApp(cfg)` returns `{ server, db }`; routes are a `'METHOD /path'` → handler map, with
  `/:id` for numeric ids. Handlers return a value (sent as JSON) or write the response themselves.
- `db.js`: schema as an append-only `MIGRATIONS` array tracked with `PRAGMA user_version`. Add a new entry, never
  edit an old one. Money is stored as integer cents (`amount_cents`, `total_cents`) and exposed as pesos.
- `public/app.js`: SPA with hash routes (`#/cargar`, `#/gastos`, `#/resumen`, `#/servicios`, `#/ajustes`); each view
  is a function in `VIEWS` that renders into `<main>`. User text always goes through `esc()`.
- `public/servicios.html`: the utility-bill dashboard from `../facturas-servicios`, loading its data from
  `/api/services`. It runs inside an iframe in the Servicios tab and is also printable with `?print`.
- `public/sw.js`: network-first with cache fallback for the shell; `/api/*` is never cached. Bump `CACHE` when the
  file list changes.

## Auth

- Only the emails in `ALLOWED_USERS` (`mail:Name,mail:Name`) can get in.
- **Google login everywhere** (decided 2026-12-24): Google Identity Services button → `POST /api/auth/google` with
  the ID token, verified against Google's tokeninfo endpoint (`aud` = `GOOGLE_CLIENT_ID`). Creates a `google`
  session. Google only accepts HTTPS origins or `http://localhost`, so the app is used through its Cloudflare
  hostname (HTTPS, which the PWA needs too), and locally through `http://localhost:8796`, not `127.0.0.1`.
- **`LAN_NO_LOGIN=1`** (on in production for http://casa.lan): a request with no Cloudflare header (`cf-connecting-ip`/`cf-ray`) and
  a private client IP just picks who it is and gets a `local` session. Behind nginx, that IP is `X-Real-IP`,
  trusted only when the peer is loopback. Off by default. Local sessions get a cookie without `Secure`, since casa.lan is plain HTTP.
- A `local` session is rejected when it arrives through Cloudflare. Sessions are a random token in an `HttpOnly`,
  `SameSite=Lax` cookie (`Secure` with `COOKIE_SECURE=1`). Mutations require `content-type: application/json`,
  which stops cross-site form posts.

## Data

- `expenses`: date, amount, category, note, `paid_by` (who paid, used for the 50/50 balance), `created_by`, and
  `details` (JSON) when the category is a service.
- `categories`: name, emoji, color and `service` (luz/gas/agua or null). One that has expenses is archived instead of
  deleted. They are edited from Ajustes or straight from the expense form (`editCategory` / `manageCategories`). A new one gets
  its emoji from its name (`guessEmoji` in `public/lib.js`) until the user picks one; the server does the same when the
  emoji comes empty or as the 🏷️ tag.
- **Service categories (Luz, Gas, Agua)** ask for the bill's details in the form: period (required), due date,
  consumption, fixed and variable charge, IVA, municipal, ARBA/provincial and other taxes, and the R tariff for luz.
  Saving mirrors the expense into `bills` as `manual-<expenseId>` (`syncBill` in `server.js`) with the same row
  shape the importer writes, so the Servicios dashboard shows it. Editing or deleting the expense updates or drops
  that bill. Water consumption is typed per bimester and stored halved, like the imported rows.
- Payment: `expenses.method` (efectivo, debito, credito, transferencia, mercadopago; optional) and `installments`
  (only with credito). The expense counts whole in its purchase month; Resumen also lists the upcoming
  installments, assuming the first one is charged the month after the purchase.
- `fx_blue` (`fx.js`): blue dollar quote per day (history from argentinadatos.com, today from dolarapi.com, public
  and keyless). Refreshed on startup, every 6 h and when an expense has no quote yet. Each expense stores the sell
  price of its date in `expenses.blue` (the last quote within 5 days, for weekends); missing ones are backfilled
  after each refresh. `FX=0` turns the fetching off (tests do).
- `bills`: utility bills, the normalized row in `data` as JSON, and `paid_by`. Imported ones come from
  `npm run import-bills -- [raw.json] [--paid-by <email>]` (the output of `facturas-servicios/parse.py`).
- `GET /api/summary` returns expense totals by month, category and payer, plus imported bill totals by month,
  service and payer (manual bills are left out: they already count as expenses). Resumen filters on the client:
  month or year mode, a set of series keys (`c<categoryId>`, or `s<service>` for luz/gas/agua whether imported or
  typed) and a payer, kept in `localStorage` (`casa.filters`). Year over year only compares months that have data
  in both years, per category too.
- `list_items`: the shared Compras and Tareas lists, plus Ideas for the app (shown in the Developer tab of Ajustes, `#/ajustes/dev`; lines up to 400 letters, left
  out of the reminder and of Alexa) (`list`), with `created_by`, and `done_by`/`done_at` set by
  whoever checks an item. `POST /api/items` takes one item per line (bullets and numbering dropped, so a
  pasted list works) and answers the created items as an array. A checked Compras item stays "to bill" until it is tied to an expense (`POST
  /api/expenses` with `items: [ids]`, several items in one expense) or let go without one (`POST
  /api/items/billed`); both set `billed`. Deleting the expense sends its items back to "to bill", and an item in
  an expense cannot be unchecked. `GET /api/items` returns open items, the ones to bill and the last 14 days of
  done ones; the Listas screen polls it every 10 s so both phones stay in step.
- `recurring`: one template per repeating series (amount, category, note, payer, method, `day`, `last_month`,
  `active`). `POST /api/expenses` with `repeat: true` creates it from the expense (not for service categories);
  `runRecurring` (startup and hourly) adds every month whose day has come, as expenses with `recurring_id`.
  Editing the template changes the coming months only; deleting it keeps the expenses.
- Push (`push.js`): Web Push with VAPID and aes128gcm written on `node:crypto`. The VAPID key pair is created once
  in `settings`; phones subscribe from Ajustes into `push_subs` (dropped on 404/410). At `PUSH_HOURS` (default
  10,13,18, server local time; empty turns it off) `listsDigest` goes to every subscription if something is
  pending. Needs a secure context, so it works on the https hostname, not on casa.lan.
  The journal (`journalctl -u casa`) shows the next scheduled time, every send with its status and Apple's or
  Google's reason when they refuse one. A 201 that never shows on the phone is the phone's permission, not the server.
  The test button in Ajustes only appears when that browser holds a subscription: a reinstalled PWA loses it.
- Alexa (`alexa.js`, setup and phrases in `alexa/README.md`): `POST /alexa` is outside `/api` and has no session; it
  checks Amazon's signature (cert URL, chain, `Signature-256`), the timestamp and `ALEXA_SKILL_ID`, then maps the
  Amazon user id through `ALEXA_USERS` to one of `ALLOWED_USERS`. Intents add to the lists (`addItems`, the same as
  `POST /api/items`), read them, and load an expense after Alexa's own confirmation (`delegationStrategy: ALWAYS`,
  so the endpoint only sees finished dialogs). Tests stub the signature with `cfg.alexaVerify`; the chain check runs
  on a real, expired Amazon certificate in `test/fixtures`. The interaction model is generated by
  `alexa/build-model.mjs` (one model for es-US, es-MX and es-ES); edit it there, not in the JSON.
- Bill PDFs: `POST /api/bills/parse` (body `application/pdf`, up to 15 MB) pipes the file to
  `scripts/parse_bill.py` (pypdf pinned in `scripts/requirements.txt`, in the `/opt/casa-py` venv the deploy keeps; `BILL_PYTHON` points at it), which returns the form fields; the
  response flags a bill already loaded (same number, or same service and period).
- Card statements: the same endpoint returns `kind: 'card'` with the lines (`card()` in `parse_bill.py`). Each line
  gets a `merchantKey` (trip and order ids dropped, account numbers kept), a suggestion from `merchant_rules`
  (exact merchant, then its first word, then keyword guesses) and an import key; `POST /api/import/card` loads the
  ticked lines with `method = 'credito'` and `import_key` (unique, so nothing loads twice) and saves every
  merchant's category, note and skip. Every line is dated on the statement's debit date (the first header date after the closing), so it counts in the month it is paid.
  Formats: ICBC Visa, Banco Provincia Visa and Banco Ciudad Visa share the Prisma layout (Ciudad: closing from "CIERRE ACTUAL", fee and taxes in `CIUDAD_TAX`) (`card()`; `BANKS` names the bank by a mark in
  the text, and the card is `<bank> <last 4>` from "Tarjeta NNNN Total Consumos"). Banco Provincia Mastercard has its
  own (`mastercard()`: dates like `28-Nov-25`, interest and taxes only in the summary block, identified by the
  account's last 4). The card name prefixes every import key, which keeps each card's installments apart, and
  `settings.card_payer:<card>` remembers who pays it.
  Card purchases default to Misc, never Casa: the keyword guesses must not map to Casa, and anything unknown goes
  to Misc. The user moves a merchant to Casa by hand, and the merchant rule remembers it.
- `public/servicios.html` computes its KPIs and insight texts from `/api/services` on every load; rows typed by hand
  may lack fields, so comparisons only use the bills that have them.

## Test data and going live

- Locally the DB is filled with junk: `npm run seed-fake` (random expenses with note `[prueba]` since 2025-01;
  refuses with `NODE_ENV=production`).
- **Production** starts from an empty DB with only the imported bills, counted as paid by one of the two accounts:
  `npm run import-bills -- --paid-by <email>`. No test expenses go to the server.

## Run

- `cp .env.example .env`, then `npm run dev` (watch mode) → http://127.0.0.1:8796. Locally you are always on "LAN".
- `npm test`: API tests against an in-memory DB.

## Versions

- Every change bumps `version` in `package.json` and adds a line to `CHANGELOG.md` (what changes for the user, one
  line each): a fix bumps the patch, a feature the minor. Tag the commit `vX.Y.Z`. Ajustes shows the running version
  (from `GET /api/config`), so the phones tell which one is deployed.
- `whatsnew.json` holds what a version brings in the users' words (Spanish, one short line each, only what they
  notice). On startup `announceVersion` pushes the entries newer than `settings.announced_version` to every phone
  (tap → Ajustes, where the last three versions show) and records the version, so each deploy announces once. A
  version without an entry (docs, internal fixes) is recorded silently. Add the entry together with the CHANGELOG line.

## Deploy

- `deploy/deploy.sh [ssh-host]` rsyncs to `/opt/casa` and installs `deploy/casa.service` (systemd, user `casa`, data
  in `/var/lib/casa`, config in `/etc/casa/casa.env`). On the first deploy it writes the env from the local `.env`
  (`ALLOWED_USERS`, `GOOGLE_CLIENT_ID`) plus `COOKIE_SECURE=1` and `LAN_NO_LOGIN=1`, and creates the DB with only
  the imported bills, paid by `BILLS_PAID_BY` (default: the second account in `.env`). Later deploys keep both.
- Public access: a Cloudflare tunnel ingress `hostname` → `http://localhost:8796`, straight to node so the CF headers
  reach it. The Google OAuth web client must list that hostname and `http://localhost:8796` as JavaScript origins.
- Home network: `deploy/nginx-casa.conf` serves `casa.lan` (private ranges only, sets `X-Real-IP`); the name comes
  from a local DNS CNAME.
