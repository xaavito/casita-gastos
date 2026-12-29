// Alexa custom skill endpoint: Amazon's request signature check and the intents, on node:crypto only.
import { createVerify, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';

const MAX_SKEW_MS = 150_000;

/* Amazon's rules for SignatureCertChainUrl */
export function validCertUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && u.hostname.toLowerCase() === 's3.amazonaws.com' && (u.port === '' || u.port === '443')
    && u.pathname.startsWith('/echo.api/');
}

const roots = rootCertificates.map(pem => { try { return new X509Certificate(pem); } catch { return null; } }).filter(Boolean);
const splitPem = text => text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];

/* Leaf valid now, issued for echo-api.amazon.com, and chained up to a root Node trusts */
export function checkChain(pems, now = new Date()) {
  const certs = pems.map(p => new X509Certificate(p));
  if (!certs.length) throw new Error('empty certificate chain');
  const [leaf] = certs;
  if (now < new Date(leaf.validFrom) || now > new Date(leaf.validTo)) throw new Error('certificate expired');
  if (!/(^|,\s*)DNS:echo-api\.amazon\.com(,|$)/.test(leaf.subjectAltName ?? '')) throw new Error('certificate not for echo-api.amazon.com');
  /* Amazon's chain carries cross-signs past its own root, up to roots Node no longer ships: stop at the first trusted one */
  const trusted = c => roots.some(r => r.fingerprint256 === c.fingerprint256 || (c.checkIssued(r) && c.verify(r.publicKey)));
  for (let i = 0; i < certs.length; i++) {
    if (now > new Date(certs[i].validTo)) throw new Error('certificate expired');
    if (trusted(certs[i])) return leaf;
    if (i === certs.length - 1 || !certs[i].checkIssued(certs[i + 1]) || !certs[i].verify(certs[i + 1].publicKey)) break;
  }
  throw new Error('certificate chain not trusted');
}

export function createAlexaVerifier({ fetchImpl = fetch } = {}) {
  const cache = new Map();
  const leafFor = async url => {
    const hit = cache.get(url);
    if (hit && new Date(hit.validTo) > new Date()) return hit;
    const r = await fetchImpl(url);
    if (!r.ok) throw new Error(`certificate download ${r.status}`);
    const leaf = checkChain(splitPem(await r.text()));
    cache.set(url, leaf);
    return leaf;
  };
  return async (headers, raw) => {
    const url = headers['signaturecertchainurl'], sig = headers['signature-256'];
    if (!url || !sig || !validCertUrl(url)) throw new Error('missing or invalid signature headers');
    const leaf = await leafFor(url);
    if (!createVerify('RSA-SHA256').update(raw).verify(leaf.publicKey, sig, 'base64')) throw new Error('bad signature');
  };
}

const plain = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const listJoin = xs => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`;
/* "leche, pan y yerba" → three items; Alexa transcribes a spoken list without commas, so " y " splits too */
export const spokenItems = s => String(s ?? '').split(/\s*,\s*|\s+y\s+/i).map(x => x.trim()).filter(Boolean);

const say = (text, { end = true, reprompt } = {}) => ({
  version: '1.0',
  response: {
    outputSpeech: { type: 'PlainText', text },
    ...(reprompt ? { reprompt: { outputSpeech: { type: 'PlainText', text: reprompt } } } : {}),
    shouldEndSession: end,
  },
});

/* addItems(list, lines, email), addExpense({ amount, categoryId, email }), openItems(list), categories() */
export function createAlexaHandler({ skillId, users, verify, log, addItems, addExpense, openItems, categories }) {
  const slot = (intent, name) => {
    const s = intent.slots?.[name];
    const resolved = s?.resolutions?.resolutionsPerAuthority?.find(a => a.status?.code === 'ER_SUCCESS_MATCH')?.values?.[0]?.value?.name;
    return resolved ?? s?.value ?? null;
  };
  const findCategory = spoken => {
    const want = plain(spoken);
    if (!want) return null;
    const live = categories().filter(c => !c.archived);
    return live.find(c => plain(c.name) === want) ?? live.find(c => plain(c.name).startsWith(want) || want.startsWith(plain(c.name)))
      ?? live.find(c => plain(c.name).includes(want)) ?? null;
  };
  const after = (text, session) => session?.new === false
    ? say(`${text} ¿Algo más?`, { end: false, reprompt: '¿Querés anotar algo más?' }) : say(text);

  const intents = {
    AddShoppingIntent(intent, user, session) {
      const said = String(slot(intent, 'item') ?? '');
      /* "anotá la tarea X" can land here, since both start alike */
      const task = /^(?:la\s+)?tarea\s+(.+)/i.exec(said.trim());
      if (task) return intents.AddTaskIntent({ slots: { task: { value: task[1] } } }, user, session);
      const items = spokenItems(said);
      if (!items.length) return say('¿Qué anoto en compras?', { end: false, reprompt: 'Decime qué hay que comprar.' });
      addItems('compras', items, user);
      return after(`Anoté ${listJoin(items)} en compras.`, session);
    },
    AddTaskIntent(intent, user, session) {
      const task = String(slot(intent, 'task') ?? '').trim();
      if (!task) return say('¿Qué tarea anoto?', { end: false, reprompt: 'Decime qué hay que hacer.' });
      addItems('tareas', [task], user);
      return after(`Anoté la tarea ${task}.`, session);
    },
    ReadListIntent(intent, user, session) {
      const which = plain(slot(intent, 'list'));
      const lists = which.startsWith('tarea') ? ['tareas'] : which.startsWith('compra') ? ['compras'] : ['compras', 'tareas'];
      const parts = lists.map(l => {
        const items = openItems(l);
        const name = l === 'compras' ? 'para comprar' : 'para hacer';
        if (!items.length) return l === 'compras' ? 'No falta comprar nada.' : 'No hay tareas pendientes.';
        const shown = items.slice(0, 15);
        return `${items.length === 1 ? 'Hay una cosa' : `Hay ${items.length} cosas`} ${name}: ${listJoin(shown)}${items.length > shown.length ? ', entre otras' : ''}.`;
      });
      return after(parts.join(' '), session);
    },
    AddExpenseIntent(intent, user, session) {
      if (intent.confirmationStatus === 'DENIED') return after('Listo, no cargo nada.', session);
      const amount = Number(slot(intent, 'amount'));
      const spoken = slot(intent, 'category');
      if (!Number.isFinite(amount) || amount <= 0) return say('No entendí el monto. Probá de nuevo, por ejemplo: cargá cinco mil de súper.');
      const cat = findCategory(spoken);
      if (!cat) return say(`No encontré la categoría ${spoken ?? ''}. Probá con súper, verdulería, transporte o misc.`);
      if (cat.service) return say(`${cat.name} lleva los datos de la factura: cargala desde la app.`);
      addExpense({ amount, categoryId: cat.id, email: user });
      return after(`Cargué ${amount} pesos en ${cat.name}.`, session);
    },
    'AMAZON.HelpIntent': () => say('Podés decir: anotá leche y pan, anotá la tarea cambiar el foco, qué falta comprar, o cargá cinco mil de súper. ¿Qué hago?',
      { end: false, reprompt: '¿Qué querés anotar?' }),
    'AMAZON.StopIntent': () => say('Chau.'),
    'AMAZON.CancelIntent': () => say('Chau.'),
    'AMAZON.NoIntent': () => say('Listo.'),
    'AMAZON.NavigateHomeIntent': () => say('Chau.'),
    'AMAZON.YesIntent': () => say('Dale, ¿qué anoto?', { end: false, reprompt: 'Podés decir: anotá leche, o qué falta comprar.' }),
    'AMAZON.FallbackIntent': () => say('No entendí. Podés decir: anotá leche, o qué falta comprar.', { end: false, reprompt: '¿Qué querés anotar?' }),
  };

  return async (headers, raw) => {
    await verify(headers, raw);
    const body = JSON.parse(raw);
    const { request, session, context } = body;
    if (Math.abs(Date.now() - Date.parse(request?.timestamp)) > MAX_SKEW_MS) throw Object.assign(new Error('stale request'), { status: 400 });
    const appId = context?.System?.application?.applicationId ?? session?.application?.applicationId;
    if (!skillId || appId !== skillId) throw Object.assign(new Error(`unknown skill ${appId}`), { status: 403 });
    if (request.type === 'SessionEndedRequest') return { version: '1.0', response: {} };
    const amazonUser = context?.System?.user?.userId ?? session?.user?.userId;
    const user = users.get(amazonUser);
    if (!user) {
      log.warn(`alexa: unknown user ${amazonUser}; add it to ALEXA_USERS to let it in`);
      return say('Todavía no te conozco. Agregá este usuario de Alexa en la configuración de la casita.');
    }
    if (request.type === 'LaunchRequest') return say('Hola. ¿Qué anoto?', { end: false, reprompt: 'Podés decir: anotá leche, o qué falta comprar.' });
    if (request.type !== 'IntentRequest') return say('No sé hacer eso todavía.');
    const name = request.intent?.name;
    log.log(`alexa: ${name} from ${user}`);
    /* "abre el skill la casita" can arrive as a fallback instead of a launch: greet and wait */
    if ((name === 'AMAZON.FallbackIntent' || !intents[name]) && session?.new !== false)
      return say('Hola. ¿Qué anoto?', { end: false, reprompt: 'Podés decir: anotá leche, o qué falta comprar.' });
    const handler = intents[name] ?? intents['AMAZON.FallbackIntent'];
    return handler(request.intent, user, session);
  };
}
