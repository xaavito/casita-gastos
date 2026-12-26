/* A fresh DB with made-up data for the screenshots: two fake users, random expenses, a year of utility bills,
   both lists and repeating expenses. Usage: node scripts/demo-db.js <path> (the file is replaced) */
import { rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { openDb } from '../db.js';

const path = process.argv[2];
if (!path) throw new Error('usage: node scripts/demo-db.js <path>');
for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
const DEMO_USERS = 'ana@example.com:Ana,beto@example.com:Beto';
const [ana, beto] = ['ana@example.com', 'beto@example.com'];

execFileSync(process.execPath, [join(import.meta.dirname, 'seed-fake.js')],
  { env: { ...process.env, NODE_ENV: 'development', DB_PATH: path, ALLOWED_USERS: DEMO_USERS }, stdio: 'inherit' });
const db = openDb(path);
db.exec('BEGIN');

/* Utility bills, 2025-01 to last month: prices up ~3% a month, consumption with the seasons */
const M = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');
const bill = db.prepare('INSERT INTO bills (service, number, issued, total_cents, data, paid_by) VALUES (?, ?, ?, ?, ?, ?)');
const SERVICES = {
  luz: { unit: 95, fijo: 5200, rise: 1.032, use: m => 300 + 140 * Math.abs(Math.cos(m / 12 * 2 * Math.PI)), cat: 'T1-R2' },
  gas: { unit: 310, fijo: 3900, rise: 1.041, use: m => 25 + 70 * Math.max(0, Math.sin((m - 3) / 12 * 2 * Math.PI)) },
  agua: { unit: 520, fijo: 6100, rise: 1.024, use: () => 18 },
};
const now = new Date();
for (let d = new Date(2025, 0, 23), i = 0; d < now; d.setMonth(d.getMonth() + 1), i++) {
  const iso = d.toISOString().slice(0, 10), prev = new Date(d); prev.setMonth(d.getMonth() - 1);
  for (const [service, s] of Object.entries(SERVICES)) {
    const rise = s.rise ** i, consumo = Math.round(s.use(d.getMonth())), p_unit = +(s.unit * rise).toFixed(2), p_fijo = +(s.fijo * rise).toFixed(2);
    const variable = +(consumo * p_unit).toFixed(2), impuestos = +((variable + p_fijo) * 0.27).toFixed(2), total = +(variable + p_fijo + impuestos).toFixed(2);
    const data = { number: `DEMO-${service}-${i}`, mes: `${M[d.getMonth()]} ${iso.slice(2, 4)}`, emision: iso, total, fijo: p_fijo, variable,
      impuestos, consumo, periodo: `${prev.toISOString().slice(0, 10)} → ${iso}`, cat: s.cat, subsidio: false, p_unit, p_fijo };
    bill.run(service, data.number, iso, Math.round(total * 100), JSON.stringify(data), i % 2 ? ana : beto);
  }
}

/* seed-fake marks its notes "[prueba]"; the screenshots get believable ones */
const NOTES = { 'Súper': ['Coto', 'Chino de la esquina', 'Verdulería', 'Carnicería', 'Dietética'], 'Chicos': ['Útiles', 'Zapatillas', 'Cumple de Juli', 'Natación'],
  'Auto': ['Nafta', 'Service', 'Lavadero', 'Peaje'], 'Impuestos': ['ABL', 'Patente', 'Monotributo'], 'Casa': ['Ferretería', 'Lámpara', 'Pintura'],
  'Comida afuera / delivery': ['Pizza', 'Sushi', 'Empanadas', 'Café'], 'Salidas': ['Cine', 'Teatro', 'Cena afuera'], 'Salud': ['Farmacia', 'Dentista'],
  'Transporte': ['SUBE', 'Uber'], 'Servicios': ['Celular', 'Gimnasio'], 'Misc': ['Regalo', 'Kiosco', ''] };
const noted = db.prepare('UPDATE expenses SET note = ? WHERE id = ?');
for (const e of db.prepare(`SELECT e.id, c.name FROM expenses e JOIN categories c ON c.id = e.category_id WHERE e.note LIKE '[prueba]%'`).all()) {
  const pool = NOTES[e.name] ?? [''];
  noted.run(pool[e.id % pool.length], e.id);
}

const item = db.prepare(`INSERT INTO list_items (list, text, created_by, created_at, done_by, done_at) VALUES (?, ?, ?, datetime('now', ?), ?, datetime('now', ?))`);
for (const [text, by, ago] of [['Leche', ana, '-3 hours'], ['Pan lactal', beto, '-2 hours'], ['Detergente', ana, '-1 hours'], ['Manzanas', beto, '-20 minutes']])
  item.run('compras', text, by, ago, null, null);
for (const text of ['Yerba', 'Queso cremoso']) item.run('compras', text, ana, '-1 days', beto, '-1 hours');
for (const [text, by] of [['Llamar al plomero', ana], ['Pagar la patente', beto], ['Cambiar el filtro del aire', ana]])
  item.run('tareas', text, by, '-1 days', null, null);
item.run('tareas', 'Turno del pediatra', beto, '-3 days', ana, '-1 days');

const cat = name => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
const month = now.toISOString().slice(0, 7);
const rec = db.prepare(`INSERT INTO recurring (amount_cents, category_id, note, paid_by, method, day, last_month, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
rec.run(65000000, cat('Casa'), 'Alquiler', ana, 'transferencia', 5, month, ana);
rec.run(2899000, cat('Servicios'), 'Internet', beto, 'debito', 12, month, beto);
rec.run(1150000, cat('Servicios'), 'Streaming', beto, 'credito', 18, month, beto);
db.exec('COMMIT');
console.log('demo db ready:', path);
