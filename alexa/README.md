# Alexa skill "la casita"

A custom skill in development mode, used only on the owner's Amazon account. It talks to the same `server.js`
through the public HTTPS hostname, at `POST /alexa`; there is no Lambda.

What it understands (es-US, es-MX and es-ES share one model):

| Say | Does |
| --- | --- |
| "Alexa, pedile a la casita que anote leche" / "Alexa, abrí la casita" → "anotá leche y pan" | adds to Compras; "y" and commas split items |
| "… que anote la tarea cambiar el foco" | adds to Tareas |
| "Alexa, preguntale a la casita qué falta comprar" / "qué tareas hay" / "qué hay pendiente" | reads the open items aloud, newest first |
| "… que cargue cinco mil de súper" | asks "¿Cargo 5000 pesos en Súper?" and on "sí" loads the expense, paid by the linked user, dated today, note "Por Alexa" |

The opening words ("pedile a", "preguntale a", "abrí") are Alexa's, not the skill's. If the Echo does not take the
voseo, the standard forms work: "pídele a la casita que…", "pregúntale a la casita…", "abre la casita".

Luz, gas and agua are refused: they need the bill's details, so they are loaded from the app. Inside an opened
session ("abrí la casita") it keeps asking "¿Algo más?" until "no", "chau" or silence.

Alexa transcribes a spoken list without commas: "leche pan y yerba" becomes "leche pan" and "yerba". Saying "leche
y pan y yerba" splits every item.

## Security

Every request is checked in `alexa.js` before anything runs:

- `SignatureCertChainUrl` must be `https://s3.amazonaws.com/echo.api/…`; the certificate is downloaded (cached until it
  expires), must be valid now, issued for `echo-api.amazon.com` and chained to a root Node trusts.
- `Signature-256` must be the RSA-SHA256 signature of the raw body with that certificate.
- The request timestamp must be within 150 s, and the application id must be `ALEXA_SKILL_ID`.
- The Amazon user id must be listed in `ALEXA_USERS` (`amazonUserId:mail`, the mail one of `ALLOWED_USERS`). An unknown
  one gets "Todavía no te conozco" and its id is logged (`journalctl -u casa | grep alexa`), so it can be added.

## Setting it up (once)

1. In the Alexa developer console (developer.amazon.com, same Amazon account as the Echo): **Create Skill**, name
   "La casita", primary locale **Spanish (US)** (or the one the Echo uses), type **Custom**, hosting **Provision your
   own**, template **Start from scratch**.
2. **Build → Interaction Model → JSON Editor**: paste `interactionModels/es-US.json` (or the locale you picked),
   **Save**, **Build skill**. `node alexa/build-model.mjs` regenerates those files after changing the phrases.
   The household's own categories go in `alexa/categories.local.json` (gitignored:
   `{"remove": ["Chicos"], "add": [["Name", ["synonym"]]]}`); with it, the script writes `interactionModels/<locale>.local.json`
   instead, also gitignored, and that is the one to paste.
3. **Build → Endpoint**: HTTPS, default region `https://<public hostname>/alexa`, certificate option "My development
   endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority" (the
   Cloudflare edge certificate). Save.
4. Copy the **Skill ID** (`amzn1.ask.skill.…`) into `/etc/casa/casa.env` as `ALEXA_SKILL_ID=` and restart `casa`.
5. **Test** tab: set "Skill testing is enabled in" to **Development**, type "abrí la casita". The answer is "Todavía no
   te conozco"; take the user id from the journal, add `ALEXA_USERS=<id>:<mail>` to `casa.env`, restart, try again.
6. The Echo devices on that Amazon account can use it right away, as long as their language matches the locale.
