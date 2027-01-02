import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { extname, join, normalize, resolve } from 'node:path';
import { openDb } from './db.js';
import { blueFor, createFx } from './fx.js';
import { createPush, listsDigest, msUntilNext } from './push.js';
import { createAlexaHandler, createAlexaVerifier } from './alexa.js';
import { guessEmoji } from './public/lib.js';

const ROOT = resolve(import.meta.dirname);
const PUBLIC = join(ROOT, 'public');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
/* What each version brings, in the users' words: the push on deploy and Ajustes read it */
const WHATS_NEW = JSON.parse(readFileSync(join(ROOT, 'whatsnew.json'), 'utf8'));
const semver = v => String(v).split('.').map(Number);
const newer = (a, b) => { const [x, y] = [semver(a), semver(b)]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const config = {
  port: Number(process.env.PORT ?? 8791),
  host: process.env.HOST ?? '127.0.0.1',
  dbPath: process.env.DB_PATH ?? join(ROOT, 'data', 'casa.db'),
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  /* "mail:Nombre,mail:Nombre" — the only accounts allowed in */
  users: (process.env.ALLOWED_USERS ?? '').split(',').filter(Boolean).map(s => {
    const [email, name] = s.split(':').map(x => x.trim());
    return { email: email.toLowerCase(), name: name || email };
  }),
  devLogin: process.env.DEV_LOGIN === '1' && process.env.NODE_ENV !== 'production',
  /* Off by default: Google login everywhere. On, the home network only picks who you are (local testing) */
  lanNoLogin: process.env.LAN_NO_LOGIN === '1',
  secureCookie: process.env.COOKIE_SECURE === '1',
  /* Fetch the blue dollar rate from public APIs; off in tests */
  fx: process.env.FX !== '0',
  /* local hours for the lists reminder; PUSH_HOURS= (empty) turns it off */
  billParser: [process.env.BILL_PYTHON || 'python3', join(ROOT, 'scripts', 'parse_bill.py')],
  pushHours: (process.env.PUSH_HOURS ?? '10,13,18').split(',').filter(Boolean).map(Number),
  /* Alexa skill: its id from the developer console, and "amazonUserId:mail,..." for who may use it */
  alexaSkillId: process.env.ALEXA_SKILL_ID ?? '',
  alexaUsers: (process.env.ALEXA_USERS ?? '').split(',').filter(Boolean).map(s => s.trim().split(':')),
};
const SESSION_DAYS = 90;

export function createApp(cfg = config) {
  const db = openDb(cfg.dbPath);
  const fx = cfg.fx ? createFx(db) : null;
  if (fx) { fx.refreshSoon(); setInterval(() => fx.refreshSoon(), 6 * 3600_000).unref(); }
  const allowed = new Map(cfg.users.map(u => [u.email, u]));
  const log = cfg.log ?? console;
  const push = createPush(db, { fetchImpl: cfg.pushFetch, log });
  const remind = () => {
    const m = listsDigest(db);
    if (!m) { log.log('lists reminder: nothing pending, not sent'); return Promise.resolve([]); }
    return push.toAll(m);
  };
  let reminder = null;
  const scheduleReminder = () => {
    if (!cfg.pushHours?.length) { log.log('lists reminder off (PUSH_HOURS empty)'); return; }
    const wait = msUntilNext(cfg.pushHours);
    log.log(`lists reminder: next at ${new Date(Date.now() + wait).toLocaleString('sv-SE')} (hours ${cfg.pushHours.join(',')})`);
    reminder = setTimeout(() => {
      remind().catch(e => log.warn(`lists reminder failed: ${e.message}`)).finally(scheduleReminder);
    }, wait);
    reminder.unref();
  };
  scheduleReminder();

  /* Once per deployed version: what is new since the last announced one (only this one's on the first run) */
  const announceVersion = async (version = cfg.version ?? VERSION, whatsNew = cfg.whatsNew ?? WHATS_NEW) => {
    const last = db.prepare("SELECT value FROM settings WHERE key = 'announced_version'").get()?.value;
    if (last === version || (last && newer(last, version))) return [];
    db.prepare("INSERT INTO settings (key, value) VALUES ('announced_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(version);
    const lines = Object.keys(whatsNew).filter(v => last ? newer(v, last) && !newer(v, version) : v === version)
      .sort((a, b) => newer(a, b) ? -1 : 1).flatMap(v => whatsNew[v]);
    if (!lines.length) { log.log(`version ${version}: nothing new for users, no announcement`); return []; }
    log.log(`version ${version}: announcing to every phone`);
    return push.toAll({ title: `Casa ${version}: hay novedades`, body: lines.slice(0, 4).join('\n'), url: '/#/ajustes/dev', tag: 'version' });
  };
  if (cfg.announce !== false) announceVersion().catch(e => log.warn(`version announcement failed: ${e.message}`));
  const upsertUser = db.prepare(`INSERT INTO users (email, name, picture, last_login) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(email) DO UPDATE SET name = excluded.name, picture = coalesce(excluded.picture, picture), last_login = excluded.last_login`);
  for (const u of cfg.users) db.prepare('INSERT OR IGNORE INTO users (email, name) VALUES (?, ?)').run(u.email, u.name);

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });

  async function readJson(req) {
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw fail(415, 'JSON expected');
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw fail(413, 'Body too large'); }
    try { return JSON.parse(raw || '{}'); } catch { throw fail(400, 'Invalid JSON'); }
  }

  async function readPdf(req) {
    if (!/^application\/pdf/.test(req.headers['content-type'] ?? '')) throw fail(415, 'Mandá un PDF');
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 15e6) throw fail(413, 'El PDF pesa demasiado (máximo 15 MB)'); chunks.push(c); }
    return Buffer.concat(chunks);
  }

  /* scripts/parse_bill.py: PDF on stdin, form fields as JSON on stdout */
  function parseBillPdf(pdf, password = '') {
    return new Promise((ok, ko) => {
      const [cmd, ...args] = cfg.billParser ?? config.billParser;
      /* the password goes through the environment, never argv, so it does not show in ps */
      const p = spawn(cmd, args, { timeout: 30000, env: { ...process.env, PDF_PASSWORD: password } });
      let out = '';
      p.stdout.on('data', c => { out += c; });
      p.on('error', () => ko(fail(500, 'No se pudo leer la factura en el server')));
      p.on('close', code => {
        let r; try { r = JSON.parse(out); } catch { return ko(fail(500, 'No se pudo leer la factura en el server')); }
        return code === 0 ? ok(r) : ko(Object.assign(fail(422, r.error ?? 'No se pudo leer la factura'), { password: Boolean(r.password) }));
      });
      p.stdin.on('error', () => {});
      p.stdin.end(pdf);
    });
  }

  /* Cloudflare always adds cf-connecting-ip, so its absence plus a private peer means the request came from the LAN */
  function isLan(req) {
    if (req.headers['cf-connecting-ip'] || req.headers['cf-ray']) return false;
    const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    /* nginx on the same host passes the real client in X-Real-IP; only trust it from loopback */
    const ip = isLoopback(peer) && req.headers['x-real-ip'] ? String(req.headers['x-real-ip']).replace(/^::ffff:/, '') : peer;
    return isLoopback(ip) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/i.test(ip);
  }
  const isLoopback = ip => ip === '::1' || ip.startsWith('127.');
  const localLogin = req => cfg.devLogin || (cfg.lanNoLogin && isLan(req));

  function sessionUser(req) {
    const token = /(?:^|;\s*)sid=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!token) return null;
    const row = db.prepare(`SELECT u.email, u.name, u.picture, s.kind FROM sessions s JOIN users u USING (email)
      WHERE s.token = ? AND s.expires_at > datetime('now')`).get(token);
    if (!row || !allowed.has(row.email)) return null;
    if (row.kind === 'local' && !localLogin(req)) return null;
    return { ...row, token };
  }

  function startSession(res, user, kind) {
    upsertUser.run(user.email, user.name, user.picture ?? null);
    const token = randomBytes(32).toString('base64url');
    db.prepare(`INSERT INTO sessions (token, email, kind, expires_at) VALUES (?, ?, ?, datetime('now', '+${SESSION_DAYS} days'))`).run(token, user.email, kind);
    const cookie = `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${cfg.secureCookie && kind === 'google' ? '; Secure' : ''}`;
    /* local sessions live on http://casa.lan, where a Secure cookie would never be stored */
    json(res, 200, { email: user.email, name: user.name, picture: user.picture ?? null }, { 'set-cookie': cookie });
  }

  async function verifyGoogle(credential) {
    if (!cfg.googleClientId) throw fail(500, 'GOOGLE_CLIENT_ID not configured');
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!r.ok) throw fail(401, 'Invalid Google token');
    const t = await r.json();
    const issOk = t.iss === 'accounts.google.com' || t.iss === 'https://accounts.google.com';
    if (t.aud !== cfg.googleClientId || !issOk || t.email_verified !== 'true' || Number(t.exp) * 1000 < Date.now())
      throw fail(401, 'Invalid Google token');
    return { email: t.email.toLowerCase(), name: t.given_name || t.name, picture: t.picture };
  }

  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isMonth = s => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);

  function expenseInput(b) {
    const amount = Math.round(Number(b.amount) * 100);
    if (!Number.isFinite(amount) || amount <= 0) throw fail(400, 'Monto inválido');
    if (!isDate(b.date)) throw fail(400, 'Fecha inválida');
    if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(b.category_id)) throw fail(400, 'Categoría inválida');
    const paidBy = String(b.paid_by ?? '').toLowerCase();
    if (!allowed.has(paidBy)) throw fail(400, 'Quién pagó: usuario inválido');
    const { service } = db.prepare('SELECT service FROM categories WHERE id = ?').get(b.category_id);
    const method = b.method || null;
    if (method && !METHODS.has(method)) throw fail(400, 'Medio de pago inválido');
    const installments = method === 'credito' && b.installments != null && b.installments !== '' ? Number(b.installments) : null;
    if (installments !== null && !(Number.isInteger(installments) && installments >= 1 && installments <= 48)) throw fail(400, 'Cuotas inválidas');
    const blue = blueFor(db, b.date);
    if (blue === null) fx?.refreshSoon();
    return [b.date, amount, b.category_id, String(b.note ?? '').slice(0, 300), paidBy,
      service ? JSON.stringify(billDetails(b.details, service)) : null, blue, method, installments];
  }

  const METHODS = new Set(['efectivo', 'debito', 'credito', 'transferencia', 'mercadopago']);
  const BILL_NUMBERS = ['consumo', 'fijo', 'variable', 'iva', 'municipal', 'provincial', 'otros_imp'];
  function billDetails(d, service) {
    if (!d || typeof d !== 'object') throw fail(400, 'Faltan los datos de la factura');
    if (!isDate(d.desde) || !isDate(d.hasta) || d.desde > d.hasta) throw fail(400, 'Período inválido');
    if (d.venc && !isDate(d.venc)) throw fail(400, 'Vencimiento inválido');
    const out = { desde: d.desde, hasta: d.hasta, venc: d.venc || null };
    for (const k of BILL_NUMBERS) {
      if (d[k] === null || d[k] === undefined || d[k] === '') { out[k] = null; continue; }
      const n = Number(d[k]);
      if (!Number.isFinite(n) || n < 0) throw fail(400, `Valor inválido: ${k}`);
      out[k] = n;
    }
    if (service === 'luz') {
      if (d.tarifa && !/^R\d$/.test(d.tarifa)) throw fail(400, 'Tarifa inválida');
      out.tarifa = d.tarifa || null;
    }
    return out;
  }

  const MON = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');
  const r2 = n => Math.round(n * 100) / 100;
  /* Water: each month's bill charges half the bimester, minus a free allowance of 1 m³ every 6 days (fits every AySA bill) */
  function unitPrice(service, d) {
    if (d.variable === null || !d.consumo) return null;
    if (service !== 'agua') return r2(d.variable / d.consumo);
    const billed = (d.consumo - Math.round((Date.parse(d.hasta) - Date.parse(d.desde)) / 86400000 / 6)) / 2;
    return billed > 0 ? r2(d.variable / billed) : null;
  }
  /* Same row shape that scripts/import-bills.js writes, so the services dashboard reads both alike */
  function syncBill(expenseId) {
    const number = `manual-${expenseId}`;
    db.prepare('DELETE FROM bills WHERE number = ?').run(number);
    const e = db.prepare(`SELECT e.date, e.amount_cents, e.details, c.service FROM expenses e JOIN categories c ON c.id = e.category_id
      WHERE e.id = ?`).get(expenseId);
    if (!e?.service || !e.details) return;
    const d = JSON.parse(e.details), total = e.amount_cents / 100;
    const taxes = [d.iva, d.municipal, d.provincial, d.otros_imp].filter(x => x !== null);
    const impuestos = d.fijo !== null && d.variable !== null ? r2(total - d.fijo - d.variable) : taxes.length ? r2(taxes.reduce((a, b) => a + b, 0)) : null;
    const row = { number, manual: true, mes: `${MON[+e.date.slice(5, 7) - 1]} ${e.date.slice(2, 4)}`, emision: e.date, venc: d.venc,
      total, fijo: d.fijo, variable: d.variable, impuestos, iva: d.iva, municipal: d.municipal, provincial: d.provincial, otros_imp: d.otros_imp,
      consumo: e.service === 'agua' && d.consumo !== null ? d.consumo / 2 : d.consumo, periodo: `${d.desde} → ${d.hasta}`, p_unit: unitPrice(e.service, d), p_fijo: d.fijo };
    if (e.service === 'luz') Object.assign(row, { cat: d.tarifa ? `T1-${d.tarifa}` : null, subsidio: false });
    db.prepare('INSERT INTO bills (service, number, issued, total_cents, data) VALUES (?, ?, ?, ?, ?)')
      .run(e.service, number, e.date, e.amount_cents, JSON.stringify(row));
  }
  const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
  const dayIn = (m, day) => `${m}-${String(Math.min(day, new Date(+m.slice(0, 4), +m.slice(5), 0).getDate())).padStart(2, '0')}`;
  /* Adds the expenses of every active series whose day has come, catching up on missed months */
  function runRecurring(today = localToday()) {
    let made = 0;
    for (const r of db.prepare('SELECT * FROM recurring WHERE active = 1').all()) {
      for (let m = nextMonth(r.last_month); dayIn(m, r.day) <= today; m = nextMonth(m)) {
        const date = dayIn(m, r.day);
        inTx(() => {
          db.prepare(`INSERT INTO expenses (date, amount_cents, category_id, note, paid_by, blue, method, created_by, recurring_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(date, r.amount_cents, r.category_id, r.note, r.paid_by, blueFor(db, date), r.method, r.created_by, r.id);
          db.prepare('UPDATE recurring SET last_month = ? WHERE id = ?').run(m, r.id);
        });
        made++;
      }
    }
    return made;
  }
  const RECURRING_SELECT = `SELECT r.id, r.amount_cents / 100.0 AS amount, r.category_id, r.note, r.paid_by, r.method, r.day, r.last_month, r.active,
    r.created_by FROM recurring r`;
  function recurringInput(b) {
    const amount = Math.round(Number(b.amount) * 100);
    if (!Number.isFinite(amount) || amount <= 0) throw fail(400, 'Monto inválido');
    const day = Number(b.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) throw fail(400, 'Día inválido');
    const c = db.prepare('SELECT service FROM categories WHERE id = ?').get(b.category_id);
    if (!c) throw fail(400, 'Categoría inválida');
    if (c.service) throw fail(400, 'Luz, gas y agua no se repiten: cada factura trae sus datos');
    const paidBy = String(b.paid_by ?? '').toLowerCase();
    if (!allowed.has(paidBy)) throw fail(400, 'Quién pagó: usuario inválido');
    if (b.method && !METHODS.has(b.method)) throw fail(400, 'Medio de pago inválido');
    return [amount, b.category_id, String(b.note ?? '').slice(0, 300), paidBy, b.method || null, day, b.active === false ? 0 : 1];
  }

  /* ---------- card statements ---------- */
  /* Stable name of a merchant: trip or order ids (letters and digits mixed) go, account numbers stay */
  /* An id glued to the name ("CABIFY2648O9UZO1ON") would leave nothing: then the letters before the digits are the name */
  const merchantKey = detail => {
    const words = String(detail).toUpperCase().replace(/C\.\d\d\/\d\d/g, ' ').split(/\s+/).filter(w => w && w !== '-0');
    const key = words.filter(w => !(/[A-Z]/.test(w) && /\d/.test(w) && w.length >= 8)).join(' ');
    return key || (/^[A-Z][A-Z*.&/-]{2,}/.exec(words[0] ?? '')?.[0] ?? words[0] ?? '');
  };
  const pretty = key => key.replace(/^(MERPAGO|DLO|PEDIDOSYA|MP)\*/, '').replace(/\b\d{5,}\b/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
    .replace(/(^|[\s*/.])\p{L}/gu, c => c.toUpperCase());
  const GUESS = [[/CABIFY|UBER|DIDI|SUBE|TAXI/, 'Transporte'], [/AUTOPISTA|AUBASA|CORRESUR|PEAJE|YPF|SHELL|AXION|LUBRIC|NEUM|SEGURO/, 'Auto'],
    [/PEDIDOSYA|RAPPI|MCDONALD|CAFE/, 'Comida afuera / delivery'], [/PARAMOUN|NETFLIX|SPOTIFY|APPLE|DISNEY|HBO|MAX|GOOGLE|YOUTUBE|PERSONAL|MOVISTAR|CLARO|FIBERTEL/, 'Servicios'],
    [/FARMACIA|FARMACITY|OSDE|SWISS|GALENO/, 'Salud'], [/COTO|CARREFOUR|JUMBO|DISCO|DIA |CHANGOMAS|VEA/, 'Súper'], [/PERCEPCIONES|IMPUESTOS/, 'Impuestos']];
  const catByName = name => db.prepare('SELECT id FROM categories WHERE name = ? AND archived = 0 AND service IS NULL').get(name)?.id ?? null;
  function suggest(merchant) {
    const rule = db.prepare('SELECT * FROM merchant_rules WHERE merchant = ?').get(merchant)
      ?? db.prepare('SELECT * FROM merchant_rules WHERE merchant = ?').get(merchant.split(/[\s*]/)[0]);
    if (rule) return { category_id: rule.category_id ?? catByName('Misc'), note: rule.note || pretty(merchant), skip: Boolean(rule.skip), known: true };
    const g = GUESS.find(([re]) => re.test(merchant));
    return { category_id: catByName(g?.[1] ?? 'Misc') ?? catByName('Misc'), note: pretty(merchant), skip: false, known: false };
  }
  /* Installments still running on the latest statement of each card: what that statement says is left */
  function cardPlans() {
    return db.prepare(`SELECT id, date, amount_cents / 100.0 per, category_id, note, paid_by,
      CASE WHEN import_key IS NOT NULL THEN substr(import_key, 1, instr(import_key, '|') - 1) END card FROM expenses e
      WHERE import_key IS NOT NULL AND date = (SELECT max(date) FROM expenses x
        WHERE x.import_key LIKE substr(e.import_key, 1, instr(e.import_key, '|')) || '%')`).all()
      .map(e => { const m = /^(.*) · cuota (\d+)\/(\d+)$/.exec(e.note ?? ''); return m && +m[2] < +m[3] && { ...e, note: m[1], cuota: +m[2], installments: +m[3] }; })
      .filter(Boolean);
  }
  function cardLines(st) {
    const lines = st.lines.map(l => {
      const merchant = merchantKey(l.detail);
      const amount = l.amount ?? (l.usd && blueFor(db, l.date) ? Math.round(l.usd * blueFor(db, l.date) * 100) / 100 : null);
      const key = [st.bank, l.date, l.voucher, merchant, l.amount ?? `usd${l.usd}`, l.cuota ?? ''].join('|');
      const exists = Boolean(db.prepare('SELECT 1 FROM expenses WHERE import_key = ?').get(key));
      /* the whole statement counts on the day it is debited, so it lands in the month it is paid */
      return { key, merchant, detail: l.detail, date: st.due ?? st.closing, bought: l.date, cuota: l.cuota, cuotas: l.cuotas,
        amount, usd: l.usd, exists, ...suggest(merchant) };
    });
    const payer = db.prepare('SELECT value FROM settings WHERE key = ?').get(`card_payer:${st.bank}`)?.value;
    return { kind: 'card', bank: st.bank, closing: st.closing, due: st.due ?? st.closing, payer: allowed.has(payer) ? payer : null, lines };
  }

  const inTx = fn => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const expenseOut = row => row && { ...row, details: row.details ? JSON.parse(row.details) : null };

  function categoryInput(b) {
    const name = String(b.name ?? '').trim();
    if (!name || name.length > 40) throw fail(400, 'Nombre inválido');
    const color = /^#[0-9a-f]{6}$/i.test(b.color ?? '') ? b.color : '#7f8c8d';
    const emoji = String(b.emoji ?? '').trim().slice(0, 8);
    return [name, emoji && emoji !== '🏷️' ? emoji : guessEmoji(name), color];
  }

  const EXPENSE_SELECT = `SELECT e.id, e.date, e.amount_cents / 100.0 AS amount, e.category_id, e.note, e.paid_by,
    e.created_by, e.created_at, e.updated_at, e.details, e.blue, e.method, e.installments, e.recurring_id,
    CASE WHEN e.import_key IS NOT NULL THEN substr(e.import_key, 1, instr(e.import_key, '|') - 1) END AS card,
    (SELECT group_concat(l.text, ', ') FROM list_items l WHERE l.expense_id = e.id) AS items FROM expenses e`;

  const LISTS = new Set(['compras', 'tareas', 'ideas']);
  const ITEM_SELECT = 'SELECT id, list, text, created_by, created_at, done_by, done_at, expense_id, billed FROM list_items';
  /* ideas for the app may take a sentence or two */
  const itemText = (t, list) => {
    const text = String(t ?? '').trim(), max = list === 'ideas' ? 400 : 120;
    if (!text || text.length > max) throw fail(400, `Escribí qué hay que anotar (hasta ${max} letras)`);
    return text;
  };
  /* one item per line; list bullets and numbering are dropped */
  const itemLines = (t, list) => {
    const lines = String(t ?? '').split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•·–]|\d+[.)])\s+/, '').trim()).filter(Boolean);
    if (!lines.length) throw fail(400, 'Escribí qué hay que anotar (hasta 120 letras)');
    if (lines.length > 100) throw fail(400, 'Hasta 100 renglones por vez');
    return lines.map(l => itemText(l, list));
  };
  const addItems = (list, lines, email) => {
    const insert = db.prepare('INSERT INTO list_items (list, text, created_by) VALUES (?, ?, ?)');
    const ids = inTx(() => lines.map(l => itemText(l, list)).toReversed().map(text => Number(insert.run(list, text, email).lastInsertRowid)));
    return ids.toReversed().map(id => db.prepare(`${ITEM_SELECT} WHERE id = ?`).get(id));
  };
  const itemIds = ids => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(Number.isInteger)) throw fail(400, 'Ítems inválidos');
    return ids;
  };
  /* Bought items (done, not yet billed) get tied to the expense that paid for them */
  function billItems(ids, expenseId) {
    const ph = ids.map(() => '?').join(',');
    const r = db.prepare(`UPDATE list_items SET expense_id = ?, billed = 1
      WHERE id IN (${ph}) AND list = 'compras' AND done_at IS NOT NULL AND billed = 0`).run(expenseId, ...ids);
    if (r.changes !== ids.length) throw fail(409, 'Algún ítem ya no está pendiente de cargar; actualizá la lista');
  }

  const routes = {
    'GET /api/config': req => ({
      version: VERSION,
      whatsNew: Object.keys(WHATS_NEW).sort((a, b) => newer(a, b) ? -1 : 1).slice(0, 3).map(v => ({ version: v, lines: WHATS_NEW[v] })),
      googleClientId: cfg.googleClientId,
      localLogin: localLogin(req),
      users: localLogin(req) ? cfg.users : undefined,
    }),

    'POST /api/auth/google': async (req, res) => {
      const { credential } = await readJson(req);
      const user = await verifyGoogle(String(credential ?? ''));
      if (!allowed.has(user.email)) throw fail(403, `${user.email} no tiene acceso`);
      startSession(res, { ...user, name: allowed.get(user.email).name }, 'google');
    },

    'POST /api/auth/local': async (req, res) => {
      if (!localLogin(req)) throw fail(403, 'Fuera de la red de casa hay que entrar con Google');
      const { email } = await readJson(req);
      const user = allowed.get(String(email ?? '').toLowerCase());
      if (!user) throw fail(403, 'Usuario no permitido');
      startSession(res, user, 'local');
    },

    'POST /api/auth/logout': (req, res, user) => {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(user.token);
      json(res, 200, { ok: true }, { 'set-cookie': 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    },

    'GET /api/me': (req, res, user) => ({ email: user.email, name: user.name, picture: user.picture }),

    'GET /api/users': () => db.prepare('SELECT email, name, picture FROM users').all().filter(u => allowed.has(u.email)),

    'GET /api/categories': () => db.prepare('SELECT * FROM categories ORDER BY archived, sort, name').all(),

    'POST /api/categories': async req => {
      const [name, emoji, color] = categoryInput(await readJson(req));
      const sort = db.prepare('SELECT coalesce(max(sort), 0) + 1 s FROM categories').get().s;
      try {
        const { lastInsertRowid: id } = db.prepare('INSERT INTO categories (name, emoji, color, sort) VALUES (?, ?, ?, ?)').run(name, emoji, color, sort);
        return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
      } catch (e) { throw /UNIQUE/.test(e.message) ? fail(409, 'Ya existe esa categoría') : e; }
    },

    'PUT /api/categories/:id': async (req, res, user, id) => {
      const b = await readJson(req);
      const [name, emoji, color] = categoryInput(b);
      const r = db.prepare('UPDATE categories SET name = ?, emoji = ?, color = ?, archived = ? WHERE id = ?').run(name, emoji, color, b.archived ? 1 : 0, id);
      if (!r.changes) throw fail(404, 'No existe');
      return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    },

    /* Used categories are archived instead of deleted, so old expenses keep their label */
    'DELETE /api/categories/:id': (req, res, user, id) => {
      const used = db.prepare('SELECT 1 FROM expenses WHERE category_id = ? LIMIT 1').get(id);
      if (used) db.prepare('UPDATE categories SET archived = 1 WHERE id = ?').run(id);
      else db.prepare('DELETE FROM categories WHERE id = ?').run(id);
      return { ok: true, archived: Boolean(used) };
    },

    'GET /api/expenses': (req, res, user, _id, q) => {
      if (q.get('month')) {
        if (!isMonth(q.get('month'))) throw fail(400, 'Mes inválido');
        return db.prepare(`${EXPENSE_SELECT} WHERE substr(e.date, 1, 7) = ? ORDER BY e.date DESC, e.id DESC`).all(q.get('month')).map(expenseOut);
      }
      return db.prepare(`${EXPENSE_SELECT} ORDER BY e.date DESC, e.id DESC LIMIT 200`).all().map(expenseOut);
    },

    'POST /api/expenses': async (req, res, user) => {
      const b = await readJson(req);
      const vals = expenseInput(b);
      const items = b.items == null ? null : itemIds(b.items);
      const id = inTx(() => {
        const { lastInsertRowid } = db.prepare(`INSERT INTO expenses (date, amount_cents, category_id, note, paid_by, details, blue, method, installments, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...vals, user.email);
        syncBill(lastInsertRowid);
        if (items) billItems(items, lastInsertRowid);
        if (b.repeat === true) {
          const [date, amount, categoryId, note, paidBy, details, , method] = vals;
          if (details) throw fail(400, 'Luz, gas y agua no se repiten: cada factura trae sus datos');
          const { lastInsertRowid: rid } = db.prepare(`INSERT INTO recurring (amount_cents, category_id, note, paid_by, method, day, last_month, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(amount, categoryId, note, paidBy, method, +date.slice(8), date.slice(0, 7), user.email);
          db.prepare('UPDATE expenses SET recurring_id = ? WHERE id = ?').run(rid, lastInsertRowid);
        }
        return lastInsertRowid;
      });
      return expenseOut(db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).get(id));
    },

    'PUT /api/expenses/:id': async (req, res, user, id) => {
      const vals = expenseInput(await readJson(req));
      inTx(() => {
        const r = db.prepare(`UPDATE expenses SET date = ?, amount_cents = ?, category_id = ?, note = ?, paid_by = ?, details = ?, blue = ?,
          method = ?, installments = ?, updated_at = datetime('now') WHERE id = ?`).run(...vals, id);
        if (!r.changes) throw fail(404, 'No existe');
        syncBill(id);
      });
      return expenseOut(db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).get(id));
    },

    'DELETE /api/expenses/:id': (req, res, user, id) => {
      inTx(() => {
        db.prepare('UPDATE list_items SET expense_id = NULL, billed = 0 WHERE expense_id = ?').run(id);
        if (!db.prepare('DELETE FROM expenses WHERE id = ?').run(id).changes) throw fail(404, 'No existe');
        db.prepare('DELETE FROM bills WHERE number = ?').run(`manual-${id}`);
      });
      return { ok: true };
    },

    /* Reads a bill PDF and says whether it was already loaded (same number, or same service and period).
       A card statement comes back as its lines, each with a suggestion and whether it is already loaded. */
    'POST /api/bills/parse': async req => {
      let password = '';
      try { password = decodeURIComponent(req.headers['x-pdf-password'] ?? ''); } catch { throw fail(400, 'Contraseña inválida'); }
      const bill = await parseBillPdf(await readPdf(req), password.slice(0, 100));
      if (bill.kind === 'card') return cardLines(bill);
      const loaded = db.prepare(`SELECT 1 FROM bills WHERE service = ? AND number = ? UNION ALL
        SELECT 1 FROM expenses e JOIN categories c ON c.id = e.category_id
        WHERE c.service = ? AND json_extract(e.details, '$.desde') = ? AND json_extract(e.details, '$.hasta') = ? LIMIT 1`)
        .get(bill.service, String(bill.number ?? ''), bill.service, bill.desde ?? '', bill.hasta ?? '');
      return { ...bill, duplicate: Boolean(loaded) };
    },

    /* Loads the chosen statement lines as expenses and remembers every merchant's category, note and skip */
    'POST /api/import/card': async (req, res, user) => {
      const b = await readJson(req);
      const paidBy = String(b.paid_by ?? '').toLowerCase();
      if (!allowed.has(paidBy)) throw fail(400, 'Quién pagó: usuario inválido');
      if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 500) throw fail(400, 'No hay líneas');
      const bank = String(b.bank ?? '').slice(0, 60);
      return inTx(() => {
        /* whoever pays a card once is the default for its next statements */
        if (bank) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`card_payer:${bank}`, paidBy);
        let created = 0, total = 0;
        for (const l of b.lines) {
          const merchant = String(l.merchant ?? '').slice(0, 80), note = String(l.note ?? '').trim().slice(0, 200);
          if (!merchant || typeof l.key !== 'string') throw fail(400, 'Línea inválida');
          const c = db.prepare('SELECT id, service FROM categories WHERE id = ?').get(l.category_id);
          if (!c || c.service) throw fail(400, `Categoría inválida en ${note || merchant}`);
          db.prepare(`INSERT INTO merchant_rules (merchant, category_id, note, skip) VALUES (?, ?, ?, ?)
            ON CONFLICT(merchant) DO UPDATE SET category_id = excluded.category_id, note = excluded.note, skip = excluded.skip, updated_at = datetime('now')`)
            .run(merchant, c.id, note, l.include ? 0 : 1);
          if (!l.include) continue;
          const amount = Math.round(Number(l.amount) * 100);
          if (!Number.isFinite(amount) || amount <= 0) throw fail(400, `Monto inválido en ${note || merchant}`);
          if (!isDate(l.date)) throw fail(400, 'Fecha inválida');
          const full = l.cuota ? `${note} · cuota ${l.cuota}/${l.cuotas}` : note;
          const r = db.prepare(`INSERT OR IGNORE INTO expenses (date, amount_cents, category_id, note, paid_by, blue, method, created_by, import_key)
            VALUES (?, ?, ?, ?, ?, ?, 'credito', ?, ?)`).run(l.date, amount, c.id, full.slice(0, 300), paidBy, blueFor(db, l.date), user.email, l.key);
          if (r.changes) { created++; total += amount; }
        }
        return { created, total: total / 100 };
      });
    },

    'GET /api/recurring': () => db.prepare(`${RECURRING_SELECT} ORDER BY r.active DESC, r.day`).all(),

    /* Changes apply from the next month on; expenses already made keep their values */
    'PUT /api/recurring/:id': async (req, res, user, id) => {
      const vals = recurringInput(await readJson(req));
      if (!db.prepare('UPDATE recurring SET amount_cents = ?, category_id = ?, note = ?, paid_by = ?, method = ?, day = ?, active = ? WHERE id = ?').run(...vals, id).changes) throw fail(404, 'No existe');
      return db.prepare(`${RECURRING_SELECT} WHERE r.id = ?`).get(id);
    },

    'DELETE /api/recurring/:id': (req, res, user, id) => {
      if (!db.prepare('DELETE FROM recurring WHERE id = ?').run(id).changes) throw fail(404, 'No existe');
      return { ok: true };
    },

    'GET /api/push/key': (req, res, user) => ({ publicKey: push.publicKey,
      devices: db.prepare('SELECT count(*) n FROM push_subs WHERE email = ?').get(user.email).n, hours: cfg.pushHours ?? [] }),

    'POST /api/push/subscribe': async (req, res, user) => {
      if (!push.subscribe(user.email, await readJson(req))) throw fail(400, 'Suscripción inválida');
      return { ok: true };
    },

    'POST /api/push/client-error': async (req, res, user) => {
      const b = await readJson(req), cut = v => String(v ?? '').slice(0, 200);
      log.warn(`push client error ${user.email} at ${cut(b.step)}: ${cut(b.error)} (permission ${cut(b.permission)}, standalone ${b.standalone === true}, ${cut(req.headers['user-agent'])})`);
      return { ok: true };
    },
    'POST /api/push/unsubscribe': async req => { push.unsubscribe((await readJson(req)).endpoint); return { ok: true }; },

    'POST /api/push/test': async (req, res, user) => {
      const statuses = await push.toUser(user.email, listsDigest(db) ?? { title: 'Casa', body: 'Los avisos andan. No hay nada pendiente en las listas.', url: '/#/listas', tag: 'listas' });
      return { sent: statuses.length };
    },

    /* Open items, plus bought ones still to bill, plus what was done in the last two weeks */
    'GET /api/items': (req, res, user, _id, q) => {
      const list = q.get('list');
      if (!LISTS.has(list)) throw fail(400, 'Lista inválida');
      return db.prepare(`${ITEM_SELECT} WHERE list = ? AND (done_at IS NULL OR (list = 'compras' AND billed = 0)
        OR done_at >= datetime('now', '-14 days')) ORDER BY done_at IS NOT NULL, coalesce(done_at, created_at) DESC, id DESC`).all(list);
    },

    /* answers the created items in the order written; inserted last line first so the list shows them that way */
    'POST /api/items': async (req, res, user) => {
      const b = await readJson(req);
      if (!LISTS.has(b.list)) throw fail(400, 'Lista inválida');
      return addItems(b.list, itemLines(b.text, b.list), user.email);
    },

    /* done: true records who checked it; unchecking is refused once it is part of an expense */
    'PUT /api/items/:id': async (req, res, user, id) => {
      const b = await readJson(req);
      const item = db.prepare(`${ITEM_SELECT} WHERE id = ?`).get(id);
      if (!item) throw fail(404, 'No existe');
      if (b.text !== undefined) db.prepare('UPDATE list_items SET text = ? WHERE id = ?').run(itemText(b.text, item.list), id);
      if (b.done === true && !item.done_at) db.prepare("UPDATE list_items SET done_by = ?, done_at = datetime('now') WHERE id = ?").run(user.email, id);
      if (b.done === false && item.done_at) {
        if (item.expense_id) throw fail(409, 'Ya está en un gasto: borrá o editá ese gasto primero');
        db.prepare('UPDATE list_items SET done_by = NULL, done_at = NULL, billed = 0 WHERE id = ?').run(id);
      }
      return db.prepare(`${ITEM_SELECT} WHERE id = ?`).get(id);
    },

    'DELETE /api/items/:id': (req, res, user, id) => {
      if (!db.prepare('DELETE FROM list_items WHERE id = ?').run(id).changes) throw fail(404, 'No existe');
      return { ok: true };
    },

    /* Bought items that need no expense of their own (already paid elsewhere) */
    'POST /api/items/billed': async req => {
      const ids = itemIds((await readJson(req)).ids);
      inTx(() => billItems(ids, null));
      return { ok: true };
    },

    'GET /api/summary': () => ({
      expenses: db.prepare(`SELECT substr(date, 1, 7) month, category_id, paid_by, method,
        CASE WHEN import_key IS NOT NULL THEN substr(import_key, 1, instr(import_key, '|') - 1) END card, sum(amount_cents) / 100.0 total, count(*) n
        FROM expenses GROUP BY 1, 2, 3, 4, 5 ORDER BY 1`).all(),
      installments: db.prepare(`SELECT id, date, amount_cents / 100.0 amount, installments, category_id, note, paid_by
        FROM expenses WHERE installments > 1 ORDER BY date`).all(),
      cardPlans: cardPlans(),
      bills: db.prepare(`SELECT substr(issued, 1, 7) month, service, paid_by, sum(total_cents) / 100.0 total
        FROM bills WHERE number NOT LIKE 'manual-%' GROUP BY 1, 2, 3 ORDER BY 1`).all(),
    }),

    'GET /api/services': () => {
      const out = { luz: [], gas: [], agua: [] };
      for (const b of db.prepare('SELECT service, data FROM bills ORDER BY issued, number').all()) out[b.service].push(JSON.parse(b.data));
      return out;
    },
  };

  const alexa = createAlexaHandler({
    skillId: cfg.alexaSkillId, log,
    users: new Map((cfg.alexaUsers ?? []).filter(([, email]) => allowed.has(email?.toLowerCase())).map(([id, email]) => [id, email.toLowerCase()])),
    verify: cfg.alexaVerify ?? createAlexaVerifier(),
    addItems,
    openItems: list => db.prepare('SELECT text FROM list_items WHERE list = ? AND done_at IS NULL ORDER BY created_at DESC, id DESC').all(list).map(r => r.text),
    categories: () => db.prepare('SELECT id, name, service, archived FROM categories ORDER BY sort, id').all(),
    addExpense: ({ amount, categoryId, email }) => {
      const vals = expenseInput({ amount, category_id: categoryId, paid_by: email, date: new Date().toLocaleDateString('sv-SE'), note: 'Por Alexa' });
      db.prepare(`INSERT INTO expenses (date, amount_cents, category_id, note, paid_by, details, blue, method, installments, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...vals, email);
    },
  });

  async function alexaRequest(req, res) {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 1e5) throw fail(413, 'Body too large'); }
    try {
      json(res, 200, await alexa(req.headers, raw));
    } catch (e) {
      log.warn(`alexa: refused, ${e.message}`);
      json(res, e.status ?? 400, { error: 'Bad request' });
    }
  }

  const PUBLIC_ROUTES = new Set(['GET /api/config', 'POST /api/auth/google', 'POST /api/auth/local']);

  function match(method, path) {
    const direct = routes[`${method} ${path}`];
    if (direct) return [direct, `${method} ${path}`, null];
    const m = /^(\/api\/[a-z]+)\/(\d+)$/.exec(path);
    const key = m && `${method} ${m[1]}/:id`;
    return key && routes[key] ? [routes[key], key, Number(m[2])] : [null];
  }

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

  async function serveStatic(res, path) {
    const file = normalize(join(PUBLIC, path === '/' ? 'index.html' : decodeURIComponent(path)));
    if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'Forbidden' });
    try {
      if (!(await stat(file)).isFile()) throw new Error();
      const body = await readFile(file);
      const cache = path.startsWith('/vendor/') || path.startsWith('/icons/') ? 'public, max-age=604800' : 'no-cache';
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': cache });
      res.end(body);
    } catch {
      json(res, 404, { error: 'Not found' });
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/alexa' && req.method === 'POST') return await alexaRequest(req, res);
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
        return await serveStatic(res, url.pathname);
      }
      const [handler, key, id] = match(req.method, url.pathname);
      if (!handler) return json(res, 404, { error: 'Not found' });
      const user = PUBLIC_ROUTES.has(key) ? null : sessionUser(req);
      if (!PUBLIC_ROUTES.has(key) && !user) return json(res, 401, { error: 'Necesitás iniciar sesión' });
      const out = await handler(req, res, user, id, url.searchParams);
      if (!res.headersSent) json(res, 200, out);
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) json(res, e.status ?? 500, { error: e.status ? e.message : 'Error interno', ...(e.password ? { password: true } : {}) });
    }
  });
  runRecurring();
  for (const { id } of db.prepare("SELECT id FROM expenses WHERE details IS NOT NULL").all()) syncBill(id);
  setInterval(() => { try { runRecurring(); } catch (e) { console.error(e); } }, 3600_000).unref();
  return { server, db, runRecurring, remind, announceVersion, stop: () => clearTimeout(reminder) };
}

if (import.meta.main) {
  const { server } = createApp();
  server.listen(config.port, config.host, () => {
    console.log(`casa ${VERSION} listening on http://${config.host}:${config.port}`);
    if (config.devLogin) console.log('DEV_LOGIN on: login without Google is enabled');
    if (!config.users.length) console.warn('ALLOWED_USERS is empty: nobody can log in');
  });
}
