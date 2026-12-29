# casita-gastos

Household expenses, utility bills and shared lists for a couple, as an installable web app (PWA) for
both phones. Each expense is logged with its category, who paid it and how, and the app shows where the
money goes, who is putting in how much, and whether the basic cost of electricity, gas and water keeps
going up. Most of it can be loaded without typing: bill and card statement PDFs are read on the server,
monthly expenses add themselves, and the shopping list turns into an expense.

Built for Argentina: amounts in pesos, the blue dollar rate stored on every expense, bills from Edenor
(electricity), Naturgy (gas) and AySA (water), and card statements from ICBC Visa and Banco Provincia Visa and
Mastercard.

The screenshots use made-up data from a demo database; `scripts/screenshots.sh` regenerates all of them. The version
running shows at the bottom of Settings, and [CHANGELOG.md](CHANGELOG.md) lists what each one added.

| Log an expense | Utility bill details | Expenses of the month | Delete with confirmation |
| --- | --- | --- | --- |
| ![Log](docs/screenshots/mobile-cargar.png) | ![Bill](docs/screenshots/mobile-factura.png) | ![List](docs/screenshots/mobile-gastos.png) | ![Delete](docs/screenshots/mobile-eliminar.png) |

| Month summary | Year over year | Utility bills | Shopping list |
| --- | --- | --- | --- |
| ![Month](docs/screenshots/mobile-resumen-mes.png) | ![Year](docs/screenshots/mobile-resumen-anio.png) | ![Bills](docs/screenshots/mobile-servicios.png) | ![Shopping](docs/screenshots/mobile-listas.png) |

| To-do list | Settings: reminders and repeating expenses | Settings, Developer tab: ideas and what's new |
| --- | --- | --- |
| ![To-do](docs/screenshots/mobile-tareas.png) | ![Settings](docs/screenshots/mobile-ajustes.png) | ![Developer](docs/screenshots/mobile-ajustes-dev.png) |

![Desktop, year over year](docs/screenshots/desktop-resumen-anio.png)

## How it started

It began as a one-off question: **how much did electricity, gas and water really go up?** A year of
bills was sitting in a Drive folder as PDFs, so a small Python script pulled the numbers out of them
(period, consumption, fixed charge, price per kWh or m³, taxes) and a dashboard put them on charts.
The answer was clear: the unit prices rose around 35 to 45% in a year and the fixed charges even more,
while consumption barely moved, with the electricity subsidy cut in the middle. That dashboard also went
out as a PDF to share at home.

Then it kept growing:

1. **From bills to every expense.** If the bills were worth tracking, so were groceries, the kids, the
   car and everything else. The dashboard became one tab of a real client-server app for the two of us
   to log expenses, as a PWA installed on both phones.
2. **Login with Google (SSO)**, limited to our two accounts, because it went online through a
   Cloudflare tunnel to the home server. At home it can skip the login on `casa.lan`.
3. **Bills without PDFs.** Instead of parsing every new PDF, picking Luz, Gas or Agua asks for the few
   numbers that matter (period, consumption, charges, municipal tax and ARBA) and the bill lands in the
   dashboard.
4. **Better questions for the data**: month by month and year over year, filters by category and by
   person, who is putting in how much, payment methods and the installments still to come, and the
   blue dollar rate of every payment, because in Argentina pesos alone don't tell the whole story.
5. **Beyond expenses**: shared shopping and to-do lists, where the bought items become one expense, and
   push reminders at set hours with what is still pending, written on plain Web Push with no service in
   between.
6. **Less typing.** The PDF parsing from the start came back into the app: a bill PDF fills the form,
   and a credit card statement becomes a list to review, with every merchant remembering its category
   so the next month comes pre-filled. Rent, internet and subscriptions repeat themselves every month.

## Features

- **Log expenses fast**: amount (`12.500,50` style), category, who paid, date and a note. Categories are
  created and edited right from the form.
- **Payment method**, optional: cash, debit, credit with installments, transfer or Mercado Pago.
  The summary lists the installments still to come.
- **Blue dollar rate** of the expense date, stored with every expense and shown small next to the amount.
- **Utility bills typed by hand**: picking Luz, Gas or Agua asks for the bill's period, consumption,
  fixed and variable charge and taxes (IVA, municipal, ARBA). They feed the bills dashboard.
- **Shopping and to-do lists**, shared: either person adds (one item or a whole pasted list, one per line), checking an item records who did it. Bought
  items wait to be billed; several of them (ten things from the supermarket) become one expense with
  the note already filled in, or are marked as already paid.
- **Repeating expenses**: tick "repeats every month" and it is added on the same day each month (clamped to
  short months, catching up if the server was off). Amount, day and pause are managed in Settings.
- **Bill PDFs**: drop an Edenor, Naturgy or AySA PDF on the form (or pick it on the phone) and the amount,
  period, consumption and charges are filled in, with a warning if that bill is already loaded.
- **Card statements**: drop the PDF (ICBC Visa, Banco Provincia Visa and Mastercard) and review every line before
  loading it. Cards are told apart by their last digits and remember who pays them.
  Everything counts on the day the statement is debited, merchants remember their category and note,
  lines left out stay unticked next month, and a statement loaded twice adds nothing.
- **Alexa**: "Alexa, pedile a la casita que anote leche", "qué falta comprar" or "que cargue cinco mil de súper", through
  a private skill that calls the same server with requests signed by Amazon ([alexa/README.md](alexa/README.md)).
- **What's new, by push**: a deployed version tells both phones what it brings (`whatsnew.json`), and Ajustes lists it.
- **Push reminders** at 10, 13 and 18 h with what is left on both lists, through standard Web Push
  (VAPID, encrypted payloads, no third-party service). On iPhone the app has to be installed first.
- **Filters by payment method or by card** on the expenses list and the summary.
- **Summary**, month by month or year over year, filterable by category and by person:
  totals against the previous month and year, who put in how much and the 50/50 balance,
  breakdown by category and by payment method, 12-month and per-year charts.
- **Utility bills dashboard**: price per kWh or m³ and fixed charge over time, as a base-100 index,
  with insights computed from the bills.
- **Login**: Google sign-in on the public hostname, limited to two accounts. On the home network it can
  skip the login and just ask who you are.

## Stack

[![Architecture](docs/architecture.png)](docs/architecture.html)

[The architecture page](docs/architecture.html) also walks through three flows: loading a card statement,
a push reminder and signing in.

Node 24+ with **no dependencies**: `node:http` for the server, `node:sqlite` for the database and
`node:test` for the tests. The client is plain ES modules with Chart.js, served as a PWA.
[CLAUDE.md](CLAUDE.md) describes the architecture, the data model and the deploy in detail.

## Run locally

```bash
cp .env.example .env     # set ALLOWED_USERS; LAN_NO_LOGIN=1 skips Google locally
npm run dev              # http://localhost:8796
npm run seed-fake        # optional: random test expenses
npm test
scripts/screenshots.sh   # regenerate the screenshots and the architecture image
```

Bills parsed from the PDFs (see `scripts/import-bills.js`) are loaded with
`npm run import-bills -- <raw.json> [--paid-by <email>]`.

## Deploy

`deploy/deploy.sh [ssh-host]` installs it on a Linux server as a systemd service behind a
Cloudflare tunnel, plus an nginx site for the home network. See [CLAUDE.md](CLAUDE.md).
