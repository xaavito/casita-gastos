// Screenshots of every screen, mobile and desktop. Usage: node scripts/screenshots.mjs <baseUrl> <outDir>
// The server must run with DEV_LOGIN=1 and two users, the first named Ana (see README: screenshots use fake data)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const PORT = 9333;
const profile = mkdtempSync(join(tmpdir(), 'shots-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
  '--hide-scrollbars', '--lang=es-AR', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch {}
  await sleep(200);
}
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((ok, ko) => {
  const i = ++id; pending.set(i, m => m.error ? ko(new Error(method + ': ' + m.error.message)) : ok(m.result));
  ws.send(JSON.stringify({ id: i, method, params }));
});
const js = async expr => {
  const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const view = async (width, height, scale) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: width < 700 });
const go = async hash => { await js(`location.hash = '${hash}'`); await sleep(900); };
const shot = async (name, full = false) => {
  await sleep(500);
  let clip;
  if (full) { const h = await js('return document.documentElement.scrollHeight'); const { cssLayoutViewport: v } = await cdp('Page.getLayoutMetrics'); clip = { x: 0, y: 0, width: v.clientWidth, height: h, scale: 1 }; }
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, ...(clip ? { clip } : {}) });
  writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64'));
  console.log('saved', name);
};
const errors = [];
await cdp('Runtime.enable');
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description); });
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Argentina/Buenos_Aires' });

const click = sel => js(`const el = [...document.querySelectorAll(${JSON.stringify(sel[0])})].find(e => ${sel[1] ? `e.textContent.includes(${JSON.stringify(sel[1])})` : 'true'}); if (!el) throw new Error('no ' + ${JSON.stringify(sel.join(' '))}); el.click();`);
const fill = (sel, v) => js(`const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));`);

try {
  // mobile
  await view(390, 844, 2);
  await cdp('Page.navigate', { url: base + '/' }); await sleep(1200);
  await shot('mobile-login');
  await click(['[data-local]', 'Ana']); await sleep(1200);
  await fill('#f-amount', '48.250'); await click(['#f-cats .chip', 'Súper']); await click(['[data-method="credito"]']);
  await fill('#f-cuotas', '3'); await shot('mobile-cargar');
  await click(['#f-cats .chip', 'Luz']); await fill('[data-b="desde"]', '2026-11-21'); await fill('[data-b="hasta"]', '2026-12-22');
  await fill('[data-b="consumo"]', '412'); await fill('[data-b="fijo"]', '4.150,20'); await fill('[data-b="municipal"]', '4.300');
  await js(`document.querySelector('#f-bill').scrollIntoView({ block: 'start' }); window.scrollBy(0, -70);`); await shot('mobile-factura');
  await js('window.scrollTo(0, 0)'); await go('#/gastos'); await shot('mobile-gastos');
  await click(['.item']); await sleep(600); await click(['#f-del']); await sleep(700); await shot('mobile-eliminar');
  await js(`document.querySelector('.sheet-bg')?.remove()`);
  await go('#/resumen'); await sleep(600); await shot('mobile-resumen-mes');
  await click(['[data-mode="año"]']); await sleep(1200); await shot('mobile-resumen-anio');
  await click(['[data-mode="mes"]']); await sleep(600);
  await go('#/servicios'); await sleep(1500); await shot('mobile-servicios');
  await go('#/listas'); await sleep(600); await click(['[data-l="compras"]']); await sleep(800); await shot('mobile-listas');
  await click(['[data-l="tareas"]']); await sleep(800); await js(`document.querySelector('details.donebox')?.setAttribute('open', '')`); await shot('mobile-tareas');
  await click(['[data-l="compras"]']); await sleep(500);
  await go('#/ajustes'); await sleep(800); await shot('mobile-ajustes');
  await go('#/ajustes/dev'); await sleep(800); await shot('mobile-ajustes-dev');
  // desktop
  await view(1440, 1000, 1);
  await go('#/cargar'); await shot('desktop-cargar');
  await go('#/resumen'); await sleep(600); await click(['[data-mode="año"]']); await sleep(1400); await shot('desktop-resumen-anio', true);
  await click(['[data-mode="mes"]']); await sleep(1200); await shot('desktop-resumen-mes');
  await go('#/servicios'); await sleep(1800); await shot('desktop-servicios');
} finally {
  if (errors.length) console.log('page errors:', errors);
  chrome.kill();
}
