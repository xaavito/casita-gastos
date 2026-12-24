/* Blue dollar rate per day, kept in fx_blue and copied onto each expense (expenses.blue = sell price that day).
   History from argentinadatos.com, today's quote from dolarapi.com; both public and keyless. */
const HISTORY_URL = 'https://api.argentinadatos.com/v1/cotizaciones/dolares/blue';
const TODAY_URL = 'https://dolarapi.com/v1/dolares/blue';
/* Weekends and holidays have no quote: use the last one within this many days */
const MAX_GAP_DAYS = 5;

export function blueFor(db, date) {
  return db.prepare(`SELECT sell FROM fx_blue WHERE date <= ? AND date >= date(?, '-${MAX_GAP_DAYS} days')
    ORDER BY date DESC LIMIT 1`).get(date, date)?.sell ?? null;
}

export function fillMissingBlue(db) {
  return db.prepare(`UPDATE expenses SET blue = (SELECT sell FROM fx_blue WHERE fx_blue.date <= expenses.date
    AND fx_blue.date >= date(expenses.date, '-${MAX_GAP_DAYS} days') ORDER BY fx_blue.date DESC LIMIT 1)
    WHERE blue IS NULL`).run().changes;
}

export function createFx(db, { fetchImpl = fetch, log = console } = {}) {
  let last = 0, running = null;
  const upsert = db.prepare(`INSERT INTO fx_blue (date, buy, sell) VALUES (?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET buy = excluded.buy, sell = excluded.sell`);

  async function refresh() {
    last = Date.now();
    try {
      const [history, today] = await Promise.all([
        fetchImpl(HISTORY_URL, { signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.json() : []),
        fetchImpl(TODAY_URL, { signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.json() : null),
      ]);
      const since = db.prepare('SELECT max(date) d FROM fx_blue').get().d ?? '';
      db.exec('BEGIN');
      for (const r of history) if (r.fecha >= since && r.venta > 0) upsert.run(r.fecha, r.compra, r.venta);
      if (today?.venta > 0) upsert.run(today.fechaActualizacion.slice(0, 10), today.compra, today.venta);
      db.exec('COMMIT');
      const filled = fillMissingBlue(db);
      if (filled) log.info?.(`fx: blue rate filled on ${filled} expenses`);
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      log.warn?.(`fx: refresh failed: ${e.message}`);
    }
  }

  return {
    /* Refreshes at most every 10 minutes; callers never wait for it */
    refreshSoon() {
      if (running || Date.now() - last < 10 * 60_000) return running;
      running = refresh().finally(() => { running = null; });
      return running;
    },
  };
}
