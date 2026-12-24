/* Loads utility bills parsed by facturas-servicios/parse.py (raw.json) into the bills table.
   Usage: npm run import-bills -- [../facturas-servicios/raw.json] [--paid-by <email>] */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb } from '../db.js';

const args = process.argv.slice(2);
const flag = args.indexOf('--paid-by');
const paidBy = flag >= 0 ? args.splice(flag, 2)[1]?.toLowerCase() : null;
const src = args[0] ?? resolve(import.meta.dirname, '../../facturas-servicios/raw.json');
const raw = JSON.parse(readFileSync(src, 'utf8'));
const db = openDb(process.env.DB_PATH ?? join(import.meta.dirname, '..', 'data', 'casa.db'));

const M = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');
const label = iso => `${M[Number(iso.slice(5, 7)) - 1]} ${iso.slice(2, 4)}`;
const r2 = n => Math.round(n * 100) / 100;

const normalize = {
  luz: r => ({ number: r.nro, mes: label(r.emision), emision: r.emision, venc: r.vencimiento, total: r.total,
    fijo: r.cargo_fijo, variable: r.cargo_variable, impuestos: r2(r.impuestos + r.ajustes), consumo: r.kwh,
    periodo: `${r.desde} → ${r.hasta}`, cat: r.tarifa, subsidio: !r.sin_subsidio,
    p_unit: r.kwh_tramos[0], p_fijo: r.cf_tramos[0] }),
  gas: r => ({ number: r.nro, mes: label(r.emision), emision: r.emision, total: r.total, fijo: r.cargo_fijo,
    variable: r.cargo_variable, impuestos: r2(r.total - r.cargo_fijo - r.cargo_variable), consumo: r.m3_facturado,
    periodo: `${r.lect_ant} → ${r.lect_act} (cuota ${r.cuota}/2)`, p_unit: r.precio_m3, p_fijo: r.cf_mensual }),
  agua: r => ({ number: r.nro, mes: label(r.emision), emision: r.emision, venc: r.vencimiento, total: r.total,
    fijo: r.cargo_fijo, variable: r.cargo_variable, impuestos: r2(r.impuestos + r.descuento), consumo: r.m3 / 2,
    periodo: `lectura ${r.lectura}, ${r.m3} m³ en ${r.dias_lectura} días (tramo ${r.tramo}/2)`,
    p_unit: r2(r.precio_m3_base * r.kv * 2), p_fijo: r.cargo_fijo }),
};

const upsert = db.prepare(`INSERT INTO bills (service, number, issued, total_cents, data, paid_by) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(service, number) DO UPDATE SET issued = excluded.issued, total_cents = excluded.total_cents, data = excluded.data,
    paid_by = coalesce(excluded.paid_by, bills.paid_by)`);
const counts = {};
db.exec('BEGIN');
for (const service of ['luz', 'gas', 'agua']) {
  for (const r of raw[service] ?? []) {
    const bill = normalize[service](r);
    upsert.run(service, bill.number, bill.emision, Math.round(bill.total * 100), JSON.stringify(bill), paidBy);
  }
  counts[service] = db.prepare('SELECT count(*) n FROM bills WHERE service = ?').get(service).n;
}
db.exec('COMMIT');
console.log('bills in db:', counts);
