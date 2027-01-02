# Changelog

Versions are git tags (`v0.1.0`, ...). The running version shows at the bottom of Ajustes and in `GET /api/config`.
Earlier versions were tagged after the fact, on the commit that closed each stage.

## 0.13.1 (2027-01-02)

- fix: the phone app behaves like an app instead of a web page: tapping a field no longer zooms in, pinch and double-tap zoom are off, the page no longer bounces or pulls to refresh, and long-pressing buttons and lists no longer selects text

## 0.13.0 (2027-01-02)

- feat: a new category gets an emoji from its name (🥖 for Panadería, 🐶 for Mascotas...) instead of the generic tag, while typing and on the server when none is picked
- feat: Alexa takes a household's own categories from a local file, files fuel under Auto, and knows Dietética and Jardín

## 0.12.1 (2026-12-29)

- fix: a water bill typed by hand showed half its price per m³ in Servicios; it now counts the monthly half of the bimester and the free allowance, like the imported bills, and existing ones are recalculated

## 0.12.0 (2026-12-29)

- feat: the expense list filters by who paid (everyone or one of the two), next to the category and payment method filters

## 0.11.1 (2026-12-29)

- fix: Banco Ciudad Visa statements take the printed closing and due dates (the whole statement counts on the due date) and include the account fee and its taxes

## 0.11.0 (2026-12-29)

- feat: Ajustes is split into two tabs, Configuración for the app settings and Developer for the ideas list and what's new; version pushes open the Developer tab

## 0.10.0 (2026-12-29)

- feat: every expense says in small grey text whether it counts in this month, next month or another one, in the list and in its detail
- fix: on a wide screen the card statement lines keep the note, category, tick and amount on one line

## 0.9.2 (2026-12-29)

- fix: a deploy keeps the server's settings; it was rewriting them every time, which dropped the Alexa skill id and users

## 0.9.1 (2026-12-29)

- fix: an Alexa request from another skill id is logged with that id, so a second skill or stage can be told apart

## 0.9.0 (2026-12-28)

- feat: a list of ideas for the app in Ajustes, shared like the other lists and checked off once done

## 0.8.3 (2026-12-28)

- fix: a card statement line whose trip id is glued to the merchant ("CABIFY2648O9UZO1ON") loads as that merchant instead of failing the whole import

## 0.8.2 (2026-12-28)

- docs: a privacy page for the app and the Alexa skill, which Amazon asks for

## 0.8.1 (2026-12-28)

- fix: opening the Alexa skill with words it does not catch greets and waits, instead of answering that it did not understand

## 0.8.0 (2026-12-28)

- feat: a deployed version tells every phone what it brings, by push, and Ajustes lists the latest news

## 0.7.0 (2026-12-28)

- feat: Alexa skill "la casita": add to the shopping or to-do list, hear what is left, and load an expense by voice after confirming it

## 0.6.0 (2026-12-28)

- feat: a whole shopping list can be written or pasted at once, one item per line; bullets and numbers are dropped

## 0.5.3 (2026-12-26)

- fix: a new version reaches the phones on the next open, instead of up to 4 hours later from the browser cache

## 0.5.2 (2026-12-26)

- fix: turning reminders on clears a leftover subscription and retries once, and a phone that still can't register says what to check
- fix: errors a phone hits while turning reminders on are logged on the server, with the browser it uses

## 0.5.1 (2026-12-26)

- docs: every screenshot and the architecture image regenerated from a demo database, with one script that redoes them all
- docs: README up to date with card statements, filters and versions; the old before-and-after redesign page removed

## 0.5.0 (2026-12-26)

- feat: the deployed version shows at the bottom of Ajustes
- chore: this changelog, with the earlier stages tagged after the fact

## 0.4.1 (2026-12-26)

- fix: push reminders are logged on the server: the next scheduled time, every send with its status, and the reason when Apple or Google refuse one

## 0.4.0 (2026-12-25)

- feat: filter expenses and the summary by payment method or by card

## 0.3.0 (2026-12-25)

- feat: import card statements from the PDF, with each merchant's category, note and skip remembered for next time
- feat: card statement lines count on the debit date, in the month they are paid
- feat: upcoming installments include what the latest statement says is left
- feat: password-protected PDFs: empty-password ones open on their own, otherwise the app asks for the password
- feat: Banco Provincia Visa and Mastercard statements; cards told apart by their last digits, and the payer remembered per card
- fix: two debits from the same company stay apart (policy and account numbers kept in the merchant)
- fix: card purchases that match no category go to Misc, never Casa

## 0.2.0 (2026-12-25)

- feat: repeating expenses: mark an expense as monthly and it loads itself on the same day every month
- feat: push reminders at 10, 13 and 18 h with what is left on the shopping and to-do lists
- feat: load a utility bill from its PDF; the app flags a bill that is already loaded
- fix: bill PDFs are read with a pinned pypdf, since the server's version dropped the spaces between words

## 0.1.0 (2026-12-24)

- feat: household expenses and utility bills, shared by both phones as an installable app, with Google login
- feat: monthly and yearly summary by category and by payer, and a page for electricity, gas and water
- feat: shared shopping and to-do lists; bought items are billed together as one expense
- feat: redesign with a new palette, the Inter font and new charts
