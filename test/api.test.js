import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { parseAmount } from '../public/lib.js';

const USERS = [{ email: 'a@test.com', name: 'Ana' }, { email: 'b@test.com', name: 'Beto' }];
let base, server, db;

before(async () => {
  const app = createApp({ dbPath: ':memory:', googleClientId: 'cid', users: USERS, devLogin: false, lanNoLogin: true, secureCookie: true, fx: false });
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
  const tarea = await (await call('/api/items', { method: 'POST', cookie: ana, body: { list: 'tareas', text: 'Cambiar foco' } })).json();
  assert.equal(tarea.created_by, 'a@test.com');
  const done = await (await call(`/api/items/${tarea.id}`, { method: 'PUT', cookie: beto, body: { done: true } })).json();
  assert.equal(done.done_by, 'b@test.com');
  assert.ok(done.done_at);
  const compras = await (await call('/api/items?list=compras', { cookie: ana })).json();
  assert.ok(!compras.some(i => i.id === tarea.id));
  const undone = await (await call(`/api/items/${tarea.id}`, { method: 'PUT', cookie: ana, body: { done: false } })).json();
  assert.equal(undone.done_by, null);
});

test('several bought items become one expense, and go back to pending if it is deleted', async () => {
  const { cookie } = await login();
  const cats = await (await call('/api/categories', { cookie })).json();
  const add = async text => (await (await call('/api/items', { method: 'POST', cookie, body: { list: 'compras', text } })).json()).id;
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
