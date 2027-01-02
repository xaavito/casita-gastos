import { readFileSync } from 'node:fs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { guessEmoji, parseAmount } from '../public/lib.js';
import { createECDH, createDecipheriv, hkdfSync, randomBytes, verify, createPublicKey } from 'node:crypto';
import { msUntilNext } from '../push.js';
import { validCertUrl, createAlexaVerifier, spokenItems, checkChain } from '../alexa.js';

const USERS = [{ email: 'a@test.com', name: 'Ana' }, { email: 'b@test.com', name: 'Beto' }];
let base, server, db, app;
const pushed = [];

before(async () => {
  app = createApp({ dbPath: ':memory:', googleClientId: 'cid', users: USERS, devLogin: false, lanNoLogin: true, secureCookie: true, fx: false,
    billParser: ['node', '-e', `let b=[];process.stdin.on('data',c=>b.push(c)).on('end',()=>{const t=Buffer.concat(b).toString();
      if(t.includes('Visa')){console.log(JSON.stringify({kind:'card',bank:'ICBC Visa 0000',closing:'2027-03-19',due:'2027-04-02',lines:[
        {date:'2027-03-02',voucher:'111111',detail:'CABIFY AR AB12CD34EF56',cuota:null,cuotas:null,amount:9000,usd:null},
        {date:'2026-10-02',voucher:'222222',detail:'MERPAGO*GOMERIASUR',cuota:5,cuotas:12,amount:50000.5,usd:null},
        {date:'2027-03-10',voucher:'000001',detail:'SEGUROSACME     000111222    -0',cuota:null,cuotas:null,amount:120000,usd:null},
        {date:'2027-03-12',voucher:'333333',detail:'MERPAGO*CAFELUNA',cuota:null,cuotas:null,amount:5000,usd:null},
        {date:'2027-03-14',voucher:'444444',detail:'CABIFY2648O9UZO1ON',cuota:null,cuotas:null,amount:7000,usd:null}]}));return}
      if(t.includes('Locked')&&process.env.PDF_PASSWORD!=='1234'){console.log(JSON.stringify({error:'locked',password:true}));process.exit(3)}
      if(!t.includes('Edenor')){console.log(JSON.stringify({error:'No parece una factura'}));process.exit(2)}
      console.log(JSON.stringify({service:'luz',number:'X1',total:45000,emision:'2027-02-01',desde:'2027-01-01',hasta:'2027-01-31',consumo:300,fijo:5000,variable:30000,tarifa:'R2'}))})`],
    alexaSkillId: 'amzn1.ask.skill.test', alexaUsers: [['amzn1.ask.account.ANA', 'a@test.com']],
    alexaVerify: async headers => { if (headers['signature-256'] !== 'ok') throw new Error('bad signature'); },
    log: { log() {}, warn() {} }, pushHours: [], pushFetch: async (url, init) => { pushed.push({ url, init }); return new Response(null, { status: url.includes('gone') ? 410 : 201 }); } });
  ({ server, db } = app);
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const call = (path, { method = 'GET', body, headers = {}, cookie } = {}) => fetch(base + path, {
  method, body: body && JSON.stringify(body),
  headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
});
const login = async (email = 'a@test.com', headers = {}) => {
  const r = await call('/api/auth/local', { method: 'POST', body: { email }, headers });
  return { r, cookie: r.headers.get('set-cookie')?.split(';')[0] };
};

test('LAN request gets the user picker, Cloudflare and public clients do not', async () => {
  assert.equal((await (await call('/api/config')).json()).localLogin, true);
  assert.equal((await (await call('/api/config')).json()).version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
  assert.equal((await (await call('/api/config', { headers: { 'x-real-ip': '192.168.1.20' } })).json()).localLogin, true);
  assert.equal((await (await call('/api/config', { headers: { 'cf-connecting-ip': '1.2.3.4' } })).json()).localLogin, false);
  assert.equal((await (await call('/api/config', { headers: { 'x-real-ip': '8.8.8.8' } })).json()).localLogin, false);
});

test('local login only for allowed users and only from the LAN', async () => {
  assert.equal((await login('intruso@test.com')).r.status, 403);
  assert.equal((await login('a@test.com', { 'cf-connecting-ip': '1.2.3.4' })).r.status, 403);
  const { r, cookie } = await login();
  assert.equal(r.status, 200);
  assert.equal((await (await call('/api/me', { cookie })).json()).name, 'Ana');
});

test('a LAN session is not valid when the same cookie arrives through Cloudflare', async () => {
  const { cookie } = await login();
  assert.equal((await call('/api/me', { cookie, headers: { 'cf-connecting-ip': '1.2.3.4' } })).status, 401);
});

test('API requires a session', async () => {
  assert.equal((await call('/api/expenses')).status, 401);
});

test('expenses CRUD, validation and monthly summary', async () => {
  const { cookie } = await login();
  const cats = await (await call('/api/categories', { cookie })).json();
  const body = { date: '2026-12-10', amount: 1500.5, category_id: cats[0].id, paid_by: 'b@test.com', note: 'verdu' };

  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, amount: 0 } })).status, 400);
  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, paid_by: 'x@test.com' } })).status, 400);

  const created = await (await call('/api/expenses', { method: 'POST', cookie, body })).json();
  assert.equal(created.amount, 1500.5);
  assert.equal(created.created_by, 'a@test.com');

  const upd = await (await call(`/api/expenses/${created.id}`, { method: 'PUT', cookie, body: { ...body, amount: 2000 } })).json();
  assert.equal(upd.amount, 2000);

  const month = await (await call('/api/expenses?month=2026-12', { cookie })).json();
  assert.equal(month.length, 1);
  const s = await (await call('/api/summary', { cookie })).json();
  assert.deepEqual(s.expenses.map(({ month, paid_by, total }) => ({ month, paid_by, total })), [{ month: '2026-12', paid_by: 'b@test.com', total: 2000 }]);

  assert.equal((await call(`/api/expenses/${created.id}`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await (await call('/api/expenses?month=2026-12', { cookie })).json()).length, 0);
});

test('a used category is archived instead of deleted', async () => {
  const { cookie } = await login();
  const cat = await (await call('/api/categories', { method: 'POST', cookie, body: { name: 'Mascotas', emoji: '🐶', color: '#123456' } })).json();
  await call('/api/expenses', { method: 'POST', cookie, body: { date: '2026-12-01', amount: 10, category_id: cat.id, paid_by: 'a@test.com' } });
  assert.deepEqual(await (await call(`/api/categories/${cat.id}`, { method: 'DELETE', cookie })).json(), { ok: true, archived: true });
});

test('mutations require JSON content type', async () => {
  const { cookie } = await login();
  const r = await fetch(base + '/api/expenses', { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
});

test('guessEmoji picks by keyword and falls back to the tag', () => {
  assert.equal(guessEmoji('Panadería'), '🥖');
  assert.equal(guessEmoji('Jardín de infantes'), '🎒'); /* before the garden */
  assert.equal(guessEmoji('Jardín'), '🌱');
  assert.equal(guessEmoji('Colectivo'), '🚌');
  assert.equal(guessEmoji('Gastos varios'), '🏷️');
});

test('a new category without an emoji of its own gets one from its name', async () => {
  const { cookie } = await login();
  const add = async body => (await call('/api/categories', { method: 'POST', cookie, body })).json();
  assert.equal((await add({ name: 'Dietética', emoji: '🏷️' })).emoji, '🌾');
  assert.equal((await add({ name: 'Veterinaria' })).emoji, '🐶');
  assert.equal((await add({ name: 'Verdulería del barrio', emoji: '🍎' })).emoji, '🍎');
});

test('parseAmount reads Argentine and plain formats', () => {
  assert.equal(parseAmount('12.500,50'), 12500.5);
  assert.equal(parseAmount('12500,5'), 12500.5);
  assert.equal(parseAmount('12500.50'), 12500.5);
  assert.equal(parseAmount('12.500'), 12500);
  assert.equal(parseAmount('$ 3.000'), 3000);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('abc'), null);
});

test('a service expense keeps its bill details, mirrors a bill and is not counted twice', async () => {
  const { cookie } = await login();
  const luz = (await (await call('/api/categories', { cookie })).json()).find(c => c.service === 'luz');
  const details = { desde: '2026-11-01', hasta: '2026-11-30', consumo: 400, fijo: 3000, variable: 60000, municipal: 3200, provincial: 2000, tarifa: 'R2' };
  const body = { date: '2026-12-05', amount: 80000, category_id: luz.id, paid_by: 'b@test.com', details };

  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, details: { ...details, desde: '2026-12-31' } } })).status, 400);
  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, details: undefined } })).status, 400);

  const created = await (await call('/api/expenses', { method: 'POST', cookie, body })).json();
  assert.equal(created.details.municipal, 3200);
  const bill = (await (await call('/api/services', { cookie })).json()).luz.find(b => b.number === `manual-${created.id}`);
  assert.equal(bill.p_unit, 150);
  assert.equal(bill.impuestos, 17000);
  assert.equal(bill.cat, 'T1-R2');

  const s = await (await call('/api/summary', { cookie })).json();
  assert.ok(s.expenses.some(r => r.category_id === luz.id && r.total === 80000));
  assert.equal(s.bills.length, 0);

  await call(`/api/expenses/${created.id}`, { method: 'PUT', cookie, body: { ...body, amount: 81000, paid_by: 'a@test.com' } });
  assert.equal((await (await call('/api/services', { cookie })).json()).luz.find(b => b.number === `manual-${created.id}`).total, 81000);

  await call(`/api/expenses/${created.id}`, { method: 'DELETE', cookie });
  assert.equal((await (await call('/api/services', { cookie })).json()).luz.length, 0);

  const agua = (await (await call('/api/categories', { cookie })).json()).find(c => c.service === 'agua');
  const water = { desde: '2026-09-28', hasta: '2026-11-27', consumo: 70, fijo: 10962.8, variable: 69151.19 };
  const w = await (await call('/api/expenses', { method: 'POST', cookie, body: { ...body, amount: 83798.45, category_id: agua.id, details: water } })).json();
  const wb = (await (await call('/api/services', { cookie })).json()).agua.find(b => b.number === `manual-${w.id}`);
  /* 70 m³ in 60 days: 10 free, 30 billed per month */
  assert.deepEqual([wb.consumo, wb.p_unit], [35, 2305.04]);
});

test('each expense stores the blue dollar sell rate of its date, or the last one before a weekend', async () => {
  const { cookie } = await login();
  db.prepare("INSERT INTO fx_blue (date, buy, sell) VALUES ('2026-12-18', 1660, 1680), ('2026-12-23', 1685, 1705)").run();
  const cat = (await (await call('/api/categories', { cookie })).json()).find(c => !c.service);
  const post = date => call('/api/expenses', { method: 'POST', cookie, body: { date, amount: 100, category_id: cat.id, paid_by: 'a@test.com' } }).then(r => r.json());
  assert.equal((await post('2026-12-23')).blue, 1705);
  assert.equal((await post('2026-12-20')).blue, 1680);
  assert.equal((await post('2026-11-01')).blue, null);
});

test('payment method and installments are optional, and installments only apply to credit', async () => {
  const { cookie } = await login();
  const cat = (await (await call('/api/categories', { cookie })).json()).find(c => !c.service);
  const body = { date: '2026-10-10', amount: 120000, category_id: cat.id, paid_by: 'a@test.com' };
  const post = extra => call('/api/expenses', { method: 'POST', cookie, body: { ...body, ...extra } });

  assert.equal((await (await post({})).json()).method, null);
  assert.equal((await post({ method: 'cheque' })).status, 400);
  assert.equal((await post({ method: 'credito', installments: 0 })).status, 400);
  assert.equal((await (await post({ method: 'debito', installments: 6 })).json()).installments, null);
  const credit = await (await post({ method: 'credito', installments: 6 })).json();
  assert.equal(credit.installments, 6);
  const s = await (await call('/api/summary', { cookie })).json();
  assert.ok(s.installments.some(i => i.id === credit.id && i.amount === 120000));
});

test('a LAN session cookie is not Secure, so it works on plain http casa.lan', async () => {
  const { r } = await login();
  assert.ok(!/;\s*Secure/i.test(r.headers.get('set-cookie')));
});

test('lists: anyone adds, the check records who did it, and lists stay apart', async () => {
  const ana = (await login('a@test.com')).cookie, beto = (await login('b@test.com')).cookie;
  assert.equal((await call('/api/items', { method: 'POST', cookie: ana, body: { list: 'otra', text: 'x' } })).status, 400);
  assert.equal((await call('/api/items', { method: 'POST', cookie: ana, body: { list: 'tareas', text: '  ' } })).status, 400);
  const [tarea] = await (await call('/api/items', { method: 'POST', cookie: ana, body: { list: 'tareas', text: 'Cambiar foco' } })).json();
  assert.equal(tarea.created_by, 'a@test.com');
  const done = await (await call(`/api/items/${tarea.id}`, { method: 'PUT', cookie: beto, body: { done: true } })).json();
  assert.equal(done.done_by, 'b@test.com');
  assert.ok(done.done_at);
  const compras = await (await call('/api/items?list=compras', { cookie: ana })).json();
  assert.ok(!compras.some(i => i.id === tarea.id));
  const undone = await (await call(`/api/items/${tarea.id}`, { method: 'PUT', cookie: ana, body: { done: false } })).json();
  assert.equal(undone.done_by, null);
});

test('a pasted shopping list becomes one item per line, bullets dropped, in the order written', async () => {
  const { cookie } = await login();
  db.exec('DELETE FROM list_items');
  const text = 'Lechuga francesa 1 planta\n\n- Tomate perita 1 kilo\r\n• Pepino 1/2 kilo\n  2. paltas 2\nmaple de huevos  \n';
  const added = await (await call('/api/items', { method: 'POST', cookie, body: { list: 'compras', text } })).json();
  const want = ['Lechuga francesa 1 planta', 'Tomate perita 1 kilo', 'Pepino 1/2 kilo', 'paltas 2', 'maple de huevos'];
  assert.deepEqual(added.map(i => i.text), want);
  const shown = await (await call('/api/items?list=compras', { cookie })).json();
  assert.deepEqual(shown.map(i => i.text), want);
  const tooLong = 'ok\n' + 'x'.repeat(121);
  assert.equal((await call('/api/items', { method: 'POST', cookie, body: { list: 'compras', text: tooLong } })).status, 400);
  assert.equal(db.prepare('SELECT count(*) n FROM list_items').get().n, 5);
});

test('several bought items become one expense, and go back to pending if it is deleted', async () => {
  const { cookie } = await login();
  const cats = await (await call('/api/categories', { cookie })).json();
  const add = async text => (await (await call('/api/items', { method: 'POST', cookie, body: { list: 'compras', text } })).json())[0].id;
  const ids = [await add('leche'), await add('pan'), await add('yerba')];
  const open = await add('no comprado');
  for (const id of ids) await call(`/api/items/${id}`, { method: 'PUT', cookie, body: { done: true } });
  const body = { date: '2026-12-20', amount: 9000, category_id: cats[0].id, paid_by: 'a@test.com' };

  /* an unchecked item cannot be billed */
  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, items: [ids[0], open] } })).status, 409);
  const exp = await (await call('/api/expenses', { method: 'POST', cookie, body: { ...body, items: ids } })).json();
  assert.equal(exp.items, 'leche, pan, yerba');
  const linked = db.prepare('SELECT count(*) n FROM list_items WHERE expense_id = ? AND billed = 1').get(exp.id).n;
  assert.equal(linked, 3);
  assert.equal((await call(`/api/items/${ids[0]}`, { method: 'PUT', cookie, body: { done: false } })).status, 409);
  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, items: [ids[1]] } })).status, 409);

  await call(`/api/expenses/${exp.id}`, { method: 'DELETE', cookie });
  const back = db.prepare(`SELECT count(*) n FROM list_items WHERE id IN (${ids}) AND expense_id IS NULL AND billed = 0`).get().n;
  assert.equal(back, 3);

  assert.equal((await call('/api/items/billed', { method: 'POST', cookie, body: { ids: [ids[2]] } })).status, 200);
  assert.equal(db.prepare('SELECT billed FROM list_items WHERE id = ?').get(ids[2]).billed, 1);
});

test('a repeating expense adds itself every month, catching up and clamping to the month end', async () => {
  const { cookie } = await login();
  const cats = await (await call('/api/categories', { cookie })).json();
  const casa = cats.find(c => !c.service), luz = cats.find(c => c.service === 'luz');
  const body = { date: '2027-01-31', amount: 12000, category_id: casa.id, paid_by: 'a@test.com', note: 'internet', method: 'debito', repeat: true };
  assert.equal((await call('/api/expenses', { method: 'POST', cookie, body: { ...body, category_id: luz.id,
    details: { desde: '2027-01-01', hasta: '2027-01-31' } } })).status, 400);
  const first = await (await call('/api/expenses', { method: 'POST', cookie, body })).json();
  assert.ok(first.recurring_id);

  assert.equal(app.runRecurring('2027-02-27'), 0);
  assert.equal(app.runRecurring('2027-04-29'), 2); /* Feb on the 28th, Mar on the 31st; Apr waits for the 30th */
  const dates = () => db.prepare('SELECT date FROM expenses WHERE recurring_id = ? ORDER BY date').all(first.recurring_id).map(r => r.date);
  assert.deepEqual(dates(), ['2027-01-31', '2027-02-28', '2027-03-31']);
  assert.equal(app.runRecurring('2027-04-29'), 0);

  const [r] = (await (await call('/api/recurring', { cookie })).json()).filter(x => x.id === first.recurring_id);
  assert.equal(r.amount, 12000);
  await call(`/api/recurring/${r.id}`, { method: 'PUT', cookie, body: { ...r, amount: 13500, active: true } });
  app.runRecurring('2027-05-01');
  assert.equal(db.prepare('SELECT amount_cents FROM expenses WHERE recurring_id = ? AND date = ?').get(r.id, '2027-04-30').amount_cents, 1350000);

  await call(`/api/recurring/${r.id}`, { method: 'PUT', cookie, body: { ...r, amount: 13500, active: false } });
  assert.equal(app.runRecurring('2027-09-01'), 0);
  await call(`/api/recurring/${r.id}`, { method: 'DELETE', cookie });
  assert.equal(dates().length, 0, 'expenses stay but lose the link');
  assert.equal(db.prepare("SELECT count(*) n FROM expenses WHERE note = 'internet'").get().n, 4);
});

/* Plays the phone: decrypts the payload with its own keys */
function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), data = body.subarray(21 + idlen);
  const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(asPublic), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  return JSON.parse(plain.subarray(0, -1));
}

test('push: the lists reminder reaches every phone, encrypted and signed, and dead subscriptions are dropped', async () => {
  const ana = (await login('a@test.com')).cookie, beto = (await login('b@test.com')).cookie;
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = randomBytes(16);
  const { publicKey } = await (await call('/api/push/key', { cookie: ana })).json();
  const sub = endpoint => ({ endpoint, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } });
  assert.equal((await call('/api/push/subscribe', { method: 'POST', cookie: ana, body: { endpoint: 'http://x', keys: {} } })).status, 400);
  await call('/api/push/subscribe', { method: 'POST', cookie: ana, body: sub('https://push.example/ana') });
  assert.equal((await call('/api/push/client-error', { method: 'POST', cookie: ana, body: { step: 'subscribe', error: 'AbortError: push service error' } })).status, 200);
  await call('/api/push/subscribe', { method: 'POST', cookie: beto, body: sub('https://push.example/gone') });
  db.exec("DELETE FROM list_items");
  await call('/api/items', { method: 'POST', cookie: ana, body: { list: 'compras', text: 'leche' } });
  await call('/api/items', { method: 'POST', cookie: beto, body: { list: 'tareas', text: 'foco' } });

  pushed.length = 0;
  await app.remind();
  assert.equal(pushed.length, 2);
  const req = pushed.find(p => p.url.endsWith('/ana'));
  assert.equal(req.init.headers['content-encoding'], 'aes128gcm');
  const msg = decrypt(Buffer.from(req.init.body), ua, auth);
  assert.match(msg.body, /🛒 1 para comprar: leche/);
  assert.match(msg.body, /✅ 1 para hacer: foco/);

  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(req.init.headers.authorization);
  assert.equal(k, publicKey);
  const [h, p, sig] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://push.example');
  const key = Buffer.from(publicKey, 'base64url');
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: key.subarray(1, 33).toString('base64url'), y: key.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));

  assert.equal(db.prepare("SELECT count(*) n FROM push_subs WHERE endpoint LIKE '%gone'").get().n, 0);
  db.exec("UPDATE list_items SET done_at = datetime('now')");
  pushed.length = 0;
  await app.remind();
  assert.equal(pushed.length, 0, 'nothing pending, no notification');
});

test('reminder hours: next of 10, 13 and 18 local', () => {
  const at = (h, m) => { const d = new Date(2027, 0, 5, h, m); return d; };
  assert.equal(msUntilNext([10, 13, 18], at(9, 30)), 30 * 60000);
  assert.equal(msUntilNext([10, 13, 18], at(13, 0)), 5 * 3600000);
  assert.equal(msUntilNext([10, 13, 18], at(19, 0)), 15 * 3600000);
});

test('a PDF with a password asks for it, and the password reaches the parser only through the environment', async () => {
  const { cookie } = await login();
  const pdf = headers => fetch(base + '/api/bills/parse', { method: 'POST', headers: { cookie, 'content-type': 'application/pdf', ...headers }, body: '%PDF Locked Edenor' });
  const r = await pdf({});
  assert.equal(r.status, 422);
  assert.equal((await r.json()).password, true);
  assert.equal((await (await pdf({ 'x-pdf-password': '999' })).json()).password, true);
  const ok = await pdf({ 'x-pdf-password': encodeURIComponent('1234') });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).service, 'luz');
});

test('a bill PDF is read on the server and flagged when that period is already loaded', async () => {
  const { cookie } = await login();
  const pdf = body => fetch(base + '/api/bills/parse', { method: 'POST', headers: { cookie, 'content-type': 'application/pdf' }, body });
  assert.equal((await call('/api/bills/parse', { method: 'POST', cookie, body: {} })).status, 415);
  const bad = await pdf('%PDF otra cosa');
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /No parece/);
  const first = await (await pdf('%PDF Edenor')).json();
  assert.equal(first.service, 'luz');
  assert.equal(first.duplicate, false);
  const luz = (await (await call('/api/categories', { cookie })).json()).find(c => c.service === 'luz');
  await call('/api/expenses', { method: 'POST', cookie, body: { date: '2027-02-05', amount: first.total, category_id: luz.id, paid_by: 'a@test.com',
    details: { desde: first.desde, hasta: first.hasta } } });
  assert.equal((await (await pdf('%PDF Edenor')).json()).duplicate, true);
});

test('a card statement: everything on the debit date, merchants remembered, skipped ones stay skipped, nothing twice', async () => {
  const { cookie } = await login();
  const cats = await (await call('/api/categories', { cookie })).json();
  const id = name => cats.find(c => c.name === name).id;
  const parse = async () => (await (await fetch(base + '/api/bills/parse', { method: 'POST', headers: { cookie, 'content-type': 'application/pdf' }, body: '%PDF Visa' })).json());
  const st = await parse();
  assert.equal(st.payer, null, 'no payer remembered before the first load');
  assert.equal(st.kind, 'card');
  const [cabify, neum, seguro, cafe, glued] = st.lines;
  assert.equal(cabify.merchant, 'CABIFY AR', 'trip id dropped');
  assert.equal(glued.merchant, 'CABIFY', 'an id glued to the name keeps the name');
  assert.equal(glued.category_id, id('Transporte'));
  assert.equal(cabify.category_id, id('Transporte'));
  assert.equal(neum.date, '2027-04-02');
  assert.equal(cabify.date, '2027-04-02', 'everything on the debit date');
  assert.equal(cabify.bought, '2027-03-02');
  assert.equal(seguro.merchant, 'SEGUROSACME 000111222');

  const lines = st.lines.map(l => ({ ...l, include: l !== seguro, ...(l === cafe ? { category_id: id('Comida afuera / delivery'), note: 'Café' } : {}) }));
  assert.equal((await call('/api/import/card', { method: 'POST', cookie, body: { paid_by: 'x@test.com', lines } })).status, 400);
  const r = await (await call('/api/import/card', { method: 'POST', cookie, body: { paid_by: 'a@test.com', bank: st.bank, lines } })).json();
  assert.deepEqual(r, { created: 4, total: 71000.5 });
  assert.equal(db.prepare("SELECT note FROM expenses WHERE import_key = ?").get(neum.key).note, 'Gomeriasur · cuota 5/12');
  const month = await (await call('/api/expenses?month=2027-04', { cookie })).json();
  assert.equal(month.filter(e => e.card === 'ICBC Visa 0000').length, r.created, 'imported expenses carry their card');
  const sum = await (await call('/api/summary', { cookie })).json();
  assert.ok(sum.expenses.some(r => r.card === 'ICBC Visa 0000' && r.method === 'credito'));
  const plans = (await (await call('/api/summary', { cookie })).json()).cardPlans;
  assert.deepEqual(plans.map(p => [p.note, p.cuota, p.installments, p.per, p.date]), [['Gomeriasur', 5, 12, 50000.5, '2027-04-02']], 'only running installments, from the latest statement');

  const again = await parse();
  assert.equal(again.payer, 'a@test.com', 'the card remembers who paid it');
  assert.ok(again.lines.filter(l => l.merchant !== seguro.merchant).every(l => l.exists));
  assert.equal(again.lines.find(l => l.merchant === seguro.merchant).skip, true);
  const f = again.lines.find(l => l.merchant === 'MERPAGO*CAFELUNA');
  assert.equal(f.note, 'Café');
  assert.equal(f.category_id, id('Comida afuera / delivery'));
  assert.deepEqual(await (await call('/api/import/card', { method: 'POST', cookie, body: { paid_by: 'a@test.com', lines: again.lines.map(l => ({ ...l, include: !l.skip })) } })).json(), { created: 0, total: 0 });
});

const alexa = async (request, { user = 'amzn1.ask.account.ANA', skill = 'amzn1.ask.skill.test', sig = 'ok', isNew = true } = {}) => {
  const body = { version: '1.0', session: { new: isNew, application: { applicationId: skill }, user: { userId: user } },
    context: { System: { application: { applicationId: skill }, user: { userId: user } } },
    request: { timestamp: new Date().toISOString(), ...request } };
  return fetch(base + '/alexa', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'signature-256': sig } });
};
const intent = (name, slots = {}, extra = {}) => ({ type: 'IntentRequest', intent: { name, ...extra,
  slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])) } });
const speech = async r => (await r.json()).response.outputSpeech?.text;

test('alexa: only signed requests from our skill and a known Amazon user get through', async () => {
  assert.equal((await alexa({ type: 'LaunchRequest' }, { sig: 'nope' })).status, 400);
  assert.equal((await alexa({ type: 'LaunchRequest' }, { skill: 'amzn1.ask.skill.other' })).status, 403);
  assert.equal((await alexa({ type: 'LaunchRequest', timestamp: new Date(Date.now() - 300_000).toISOString() })).status, 400);
  assert.match(await speech(await alexa({ type: 'LaunchRequest' }, { user: 'amzn1.ask.account.STRANGER' })), /no te conozco/);
  assert.match(await speech(await alexa({ type: 'LaunchRequest' })), /Qué anoto/);
  assert.match(await speech(await alexa(intent('AMAZON.FallbackIntent'))), /Qué anoto/);
  assert.match(await speech(await alexa(intent('AMAZON.FallbackIntent'), { isNew: false })), /No entendí/);
});

test('alexa: adds to the lists, reads them back, and loads an expense after confirmation', async () => {
  db.exec('DELETE FROM list_items');
  assert.match(await speech(await alexa(intent('AddShoppingIntent', { item: 'leche pan y yerba' }))), /Anoté leche pan y yerba en compras/);
  await alexa(intent('AddShoppingIntent', { item: 'tomate, pepino y dulce de leche' }));
  assert.match(await speech(await alexa(intent('AddShoppingIntent', { item: 'la tarea cambiar el foco' }))), /Anoté la tarea cambiar el foco/);
  const rows = db.prepare("SELECT list, text, created_by FROM list_items ORDER BY id").all();
  assert.deepEqual(rows.map(r => r.text).sort(), ['cambiar el foco', 'dulce de leche', 'leche pan', 'pepino', 'tomate', 'yerba']);
  assert.ok(rows.every(r => r.created_by === 'a@test.com'));
  assert.match(await speech(await alexa(intent('ReadListIntent', { list: 'compras' }))), /Hay 5 cosas para comprar: tomate, pepino, dulce de leche, leche pan y yerba/);
  assert.match(await speech(await alexa(intent('ReadListIntent', { list: 'tareas' }))), /Hay una cosa para hacer: cambiar el foco/);
  const r = await (await alexa(intent('ReadListIntent', {}), { isNew: false })).json();
  assert.equal(r.response.shouldEndSession, false);

  const before = db.prepare('SELECT count(*) n FROM expenses').get().n;
  assert.match(await speech(await alexa(intent('AddExpenseIntent', { amount: '5000', category: 'súper' }, { confirmationStatus: 'DENIED' }))), /no cargo nada/);
  assert.match(await speech(await alexa(intent('AddExpenseIntent', { amount: '5000', category: 'super' }, { confirmationStatus: 'CONFIRMED' }))), /Cargué 5000 pesos en Súper/);
  assert.match(await speech(await alexa(intent('AddExpenseIntent', { amount: '900', category: 'luz' }, { confirmationStatus: 'CONFIRMED' }))), /desde la app/);
  assert.match(await speech(await alexa(intent('AddExpenseIntent', { amount: '900', category: 'peluquería' }, { confirmationStatus: 'CONFIRMED' }))), /No encontré/);
  const e = db.prepare('SELECT e.amount_cents, e.paid_by, e.created_by, c.name FROM expenses e JOIN categories c ON c.id = e.category_id ORDER BY e.id DESC LIMIT 1').get();
  assert.equal(db.prepare('SELECT count(*) n FROM expenses').get().n, before + 1);
  assert.deepEqual({ ...e }, { amount_cents: 500000, paid_by: 'a@test.com', created_by: 'a@test.com', name: 'Súper' });
});

test('alexa signature: only Amazon certificate URLs, and unsigned requests are refused', async () => {
  assert.ok(validCertUrl('https://s3.amazonaws.com/echo.api/echo-api-cert.pem'));
  assert.ok(validCertUrl('https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem'));
  assert.ok(validCertUrl('HTTPS://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem'));
  for (const bad of ['http://s3.amazonaws.com/echo.api/c.pem', 'https://notamazon.com/echo.api/c.pem', 'https://s3.amazonaws.com/EcHo.aPi/c.pem',
    'https://s3.amazonaws.com/invalid.path/c.pem', 'https://s3.amazonaws.com:563/echo.api/c.pem', 'https://s3.amazonaws.com/echo.api/../evil/c.pem'])
    assert.ok(!validCertUrl(bad), bad);
  const verify = createAlexaVerifier({ fetchImpl: async () => { throw new Error('must not fetch'); } });
  await assert.rejects(verify({}, '{}'), /signature headers/);
  await assert.rejects(verify({ 'signaturecertchainurl': 'https://evil.com/echo.api/c.pem', 'signature-256': 'x' }, '{}'), /signature headers/);
  assert.deepEqual(spokenItems('leche, pan y  yerba'), ['leche', 'pan', 'yerba']);
});

test('alexa certificate chain: Amazon\'s real one passes while valid, expired or cut short does not', () => {
  const pems = readFileSync(new URL('./fixtures/echo-api-cert-12.pem', import.meta.url), 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  assert.ok(checkChain(pems, new Date('2023-08-01')));
  assert.throws(() => checkChain(pems, new Date('2024-02-01')), /expired/);
  assert.throws(() => checkChain([pems[0]], new Date('2023-08-01')), /not trusted/);
  assert.throws(() => checkChain([pems[0], pems[2]], new Date('2023-08-01')), /not trusted/);
  assert.throws(() => checkChain(pems.slice(1), new Date('2023-08-01')), /echo-api/);
});

test('a new version is announced once to every phone, with what changed since the last announced one', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = randomBytes(16);
  db.exec('DELETE FROM push_subs');
  const { cookie } = await login('a@test.com');
  await call('/api/push/subscribe', { method: 'POST', cookie, body: { endpoint: 'https://push.example/ver',
    keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } });
  const notes = { '1.0.0': ['vieja'], '1.1.0': ['listas'], '1.2.0': [], '1.3.0': ['alexa'], '2.0.0': ['futura'] };
  db.exec("UPDATE settings SET value = '1.0.0' WHERE key = 'announced_version'");
  pushed.length = 0;
  await app.announceVersion('1.3.0', notes);
  assert.equal(pushed.length, 1);
  const msg = decrypt(Buffer.from(pushed[0].init.body), ua, auth);
  assert.equal(msg.title, 'Casa 1.3.0: hay novedades');
  assert.equal(msg.body, 'alexa\nlistas');
  assert.equal(msg.url, '/#/ajustes/dev');
  await app.announceVersion('1.3.0', notes);
  await app.announceVersion('1.1.0', notes);
  assert.equal(pushed.length, 1);
  await app.announceVersion('1.3.1', notes);
  assert.equal(pushed.length, 1);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'announced_version'").get().value, '1.3.1');
  const cfgRes = await (await call('/api/config')).json();
  assert.ok(cfgRes.whatsNew.length >= 1 && cfgRes.whatsNew[0].lines.length);
});

test('ideas for the app: a third list, longer lines, kept out of the reminder', async () => {
  const { cookie } = await login();
  db.exec('DELETE FROM list_items');
  const long = 'Que el resumen mensual muestre cuánto se gastó en dólares además de pesos, '.repeat(3).trim();
  const added = await (await call('/api/items', { method: 'POST', cookie, body: { list: 'ideas', text: `${long}\nModo oscuro` } })).json();
  assert.deepEqual(added.map(i => i.text), [long, 'Modo oscuro']);
  assert.equal((await call('/api/items', { method: 'POST', cookie, body: { list: 'compras', text: long } })).status, 400);
  assert.deepEqual((await (await call('/api/items?list=ideas', { cookie })).json()).map(i => i.text).sort(), [long, 'Modo oscuro'].sort());
  pushed.length = 0;
  assert.deepEqual(await app.remind(), []);
});
