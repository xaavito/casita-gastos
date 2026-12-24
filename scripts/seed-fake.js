/* Fills the local DB with random test expenses (2025-01 to today). Refuses to run with NODE_ENV=production.
   Usage: npm run seed-fake [-- <count per month>] */
import { join } from 'node:path';
import { openDb } from '../db.js';

if (process.env.NODE_ENV === 'production') throw new Error('seed-fake is for local testing only');
const db = openDb(process.env.DB_PATH ?? join(import.meta.dirname, '..', 'data', 'casa.db'));
const perMonth = Number(process.argv[2] ?? 25);
const accounts = (process.env.ALLOWED_USERS ?? '').split(',').filter(Boolean).map(s => s.split(':').map(x => x.trim()));
const users = accounts.map(([email]) => email.toLowerCase());
for (const [email, name] of accounts) db.prepare('INSERT OR IGNORE INTO users (email, name) VALUES (?, ?)').run(email.toLowerCase(), name || email);
const cats = db.prepare('SELECT id, name FROM categories WHERE service IS NULL AND archived = 0').all();
const RANGE = { 'Súper': [8000, 90000], 'Chicos': [5000, 60000], 'Auto': [20000, 150000], 'Impuestos': [15000, 120000], 'Casa': [5000, 200000] };
const pick = a => a[Math.floor(Math.random() * a.length)];

const ins = db.prepare(`INSERT INTO expenses (date, amount_cents, category_id, note, paid_by, created_by, method, installments)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const METHODS = ['efectivo', 'debito', 'credito', 'credito', 'transferencia', 'mercadopago', null];
const end = new Date();
let n = 0;
db.exec('BEGIN');
for (let d = new Date(2025, 0, 1); d <= end; d.setMonth(d.getMonth() + 1)) {
  const inflation = 1 + (d.getFullYear() - 2025) * 0.35 + d.getMonth() * 0.025;
  for (let i = 0; i < perMonth; i++) {
    const c = pick(cats), [lo, hi] = RANGE[c.name] ?? [3000, 40000];
    const day = new Date(d.getFullYear(), d.getMonth(), 1 + Math.floor(Math.random() * 28));
    if (day > end) continue;
    const who = pick(users);
    const method = pick(METHODS), installments = method === 'credito' ? pick([1, 1, 1, 3, 6, 12]) : null;
    ins.run(day.toISOString().slice(0, 10), Math.round((lo + Math.random() * (hi - lo)) * inflation) * 100, c.id, '[prueba]', who, who, method, installments);
    n++;
  }
}
db.exec('COMMIT');
console.log(`inserted ${n} fake expenses`);
