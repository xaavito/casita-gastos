import { guessEmoji, parseAmount } from './lib.js';

const $app = document.getElementById('app');
/* iOS ignores user-scalable=no for pinch */
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });
const MONTHS = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
const METHODS = { efectivo: ['💵', 'Efectivo'], debito: ['💳', 'Débito'], credito: ['💳', 'Crédito'], transferencia: ['🏦', 'Transferencia'], mercadopago: ['📱', 'Mercado Pago'] };
/* Payment filter: a method ('m:efectivo'), every credit card ('tarjetas') or one statement card ('card:ICBC Visa 1234') */
const cardName = c => c.replace(/ (\d{4})$/, ' ····$1');
const payMatch = (f, e) => !f || (f === 'tarjetas' ? e.method === 'credito' : f.startsWith('card:') ? e.card === f.slice(5) : (e.method ?? 'sin') === f.slice(2));
const payOptions = rows => {
  const methods = new Set(rows.map(e => e.method ?? 'sin')), cards = [...new Set(rows.map(e => e.card).filter(Boolean))].sort();
  return [...Object.entries(METHODS).filter(([k]) => methods.has(k)).flatMap(([k, [icon, name]]) => k === 'credito'
      ? [['tarjetas', `${icon} ${cards.length ? 'Todas las tarjetas' : name}`], ...cards.map(c => ['card:' + c, `${icon} ${cardName(c)}`])]
      : [['m:' + k, `${icon} ${name}`]]),
    ...(methods.has('sin') ? [['m:sin', 'Sin dato']] : [])];
};
const payLabel = f => f === 'tarjetas' ? '💳 Todas las tarjetas' : f.startsWith('card:') ? `💳 ${cardName(f.slice(5))}` : f === 'm:sin' ? 'Sin dato' : METHODS[f.slice(2)].join(' ');
const methodLabel = e => e.method ? `${METHODS[e.method][1]}${e.installments > 1 ? ` en ${e.installments} cuotas` : ''}` : '';
const SERVICE = { luz: { name: 'Luz', color: '#f28e2b' }, gas: { name: 'Gas', color: '#4e79a7' }, agua: { name: 'Agua', color: '#499894' } };

const state = { me: null, users: [], categories: [], month: new Date().toISOString().slice(0, 7), charts: [],
  filters: { mode: 'mes', keys: null, payer: null, ...JSON.parse(localStorage.getItem('casa.filters') ?? '{}') } };

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (n, d = 0) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d });
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const monthLabel = m => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
/* Which month an expense counts in, next to today's: card statements land on the debit date, often next month */
const monthTag = date => {
  if (!date) return '';
  const now = today(), d = (+date.slice(0, 4) - +now.slice(0, 4)) * 12 + (+date.slice(5, 7) - +now.slice(5, 7));
  return d === 0 ? 'Gasto del mes actual' : d === 1 ? 'Gasto del mes próximo' : d === -1 ? 'Gasto del mes pasado'
    : `Gasto de ${MONTHS[+date.slice(5, 7) - 1].toLowerCase()}${date.slice(0, 4) === now.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`}`;
};
const shortMonth = m => `${MONTHS[+m.slice(5) - 1].slice(0, 3)} ${m.slice(2, 4)}`;
const addMonths = (m, k) => { const d = new Date(+m.slice(0, 4), +m.slice(5) - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const sum = a => a.reduce((s, x) => s + x, 0);
const cat = id => state.categories.find(c => c.id === id) ?? { name: '?', emoji: '❔', color: '#94a3b8' };
const userName = email => state.users.find(u => u.email === email)?.name ?? email;
const shortDate = d => d ? `${+d.slice(8)}/${+d.slice(5, 7)}` : '?';
const dayLabel = d => new Date(d + 'T12:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });


async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('/api/auth')) { state.me = null; renderLogin(); throw new Error(data.error); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), 2200);
}

function destroyCharts() { state.charts.forEach(c => c.destroy()); state.charts = []; }
function chart(el, cfg) { const c = new Chart(el, cfg); state.charts.push(c); return c; }

/* ---------- login ---------- */
async function renderLogin() {
  destroyCharts();
  const cfg = await api('/api/config');
  $app.innerHTML = `<div class="login"><div class="card">
    <div class="logo"><img src="/icons/icon.svg" alt=""></div><h1>Casa</h1>
    <p class="mute">Gastos de la casa y servicios</p>
    <div class="stack">
      <div id="gbtn"></div>
      ${cfg.localLogin ? `<p class="small mute" style="margin:12px 0 0">Estás en la red de casa. ¿Quién sos?</p>
        ${cfg.users.map(u => `<button class="btn ghost" data-local="${esc(u.email)}">${esc(u.name)}</button>`).join('')}` : ''}
      ${!cfg.googleClientId && !cfg.localLogin ? '<p class="up small">Falta configurar GOOGLE_CLIENT_ID en el server.</p>' : ''}
    </div></div></div>`;
  $app.querySelectorAll('[data-local]').forEach(b => b.onclick = async () => {
    try { state.me = await api('/api/auth/local', { method: 'POST', body: { email: b.dataset.local } }); boot(); }
    catch (e) { toast(e.message, true); }
  });
  if (cfg.googleClientId && !cfg.localLogin) {
    await loadScript('https://accounts.google.com/gsi/client');
    google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: async ({ credential }) => {
        try { state.me = await api('/api/auth/google', { method: 'POST', body: { credential } }); boot(); }
        catch (e) { toast(e.message, true); }
      },
    });
    google.accounts.id.renderButton(document.getElementById('gbtn'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', locale: 'es' });
  }
}
const loadScript = src => new Promise((ok, ko) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = Object.assign(document.createElement('script'), { src, onload: ok, onerror: ko });
  document.head.append(s);
});

/* ---------- shell ---------- */
/* Line icons drawn on a 24px grid */
const ICON = {
  cargar: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  listas: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/>',
  gastos: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  resumen: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  servicios: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  ajustes: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const icon = k => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
const TABS = [['cargar', 'Cargar'], ['listas', 'Listas'], ['gastos', 'Gastos'], ['resumen', 'Resumen'], ['servicios', 'Servicios'], ['ajustes', 'Ajustes']];
const TITLES = { cargar: 'Cargar gasto', listas: 'Listas', gastos: 'Gastos', resumen: 'Resumen', servicios: 'Luz, gas y agua', ajustes: 'Ajustes' };
const WITH_MONTH = new Set(['gastos', 'resumen']);

function shell(tab) {
  const step = tab === 'resumen' && state.filters.mode === 'año' ? 12 : 1;
  $app.innerHTML = `
    <header class="top"><h1>${TITLES[tab]}</h1>
      ${WITH_MONTH.has(tab) ? `<div class="month-nav"><button data-m="-${step}" aria-label="Anterior">‹</button>
        <span>${step === 12 ? state.month.slice(0, 4) : shortMonth(state.month)}</span><button data-m="${step}" aria-label="Siguiente">›</button></div>` : ''}
    </header>
    <main class="view" id="view"></main>
    <nav class="tabs"><div class="brand"><img src="/icons/icon.svg" alt="">Casa</div>
      ${TABS.map(([k, l]) => `<a href="#/${k}" class="${k === tab ? 'on' : ''}">${icon(k)}${l}</a>`).join('')}</nav>`;
  $app.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { state.month = addMonths(state.month, +b.dataset.m); route(); });
  return document.getElementById('view');
}

async function route() {
  if (!state.me) return;
  destroyCharts();
  clearInterval(state.poll);
  const [tab = 'cargar', sub] = location.hash.replace('#/', '').split('/').filter(Boolean);
  const view = shell(TABS.some(t => t[0] === tab) ? tab : 'cargar');
  try { await (VIEWS[tab] ?? VIEWS.cargar)(view, sub); }
  catch (e) { if (state.me) view.innerHTML = `<div class="empty">No se pudo cargar: ${esc(e.message)}</div>`; }
}

/* ---------- expense form (used by "cargar" and the edit sheet) ---------- */
/* preset (new expenses only): { category_id, note, items } when it comes from the shopping list */
function expenseForm(el, exp, onSaved, preset = null) {
  const v = { date: exp?.date ?? today(), category_id: exp?.category_id ?? preset?.category_id ?? null, paid_by: exp?.paid_by ?? state.me.email,
    method: exp?.method ?? null, installments: exp?.installments ?? null };
  el.innerHTML = `
    ${exp || preset ? '' : `<label class="pdfdrop" id="f-pdf"><input type="file" accept="application/pdf" hidden>
      📄 <span><b>¿Factura de luz, gas o agua, o resumen de la tarjeta?</b> <span class="small mute">Arrastrá el PDF acá o tocá para elegirlo y se completa solo.</span></span></label>`}
    <div class="amount"><span>$</span><input id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0"
      value="${exp ? esc(String(exp.amount).replace('.', ',')) : ''}" aria-label="Monto"></div>
    ${exp?.blue ? `<div class="small mute" style="margin-top:4px">Dólar blue ese día: ${money(exp.blue)} · US$ ${(exp.amount / exp.blue).toLocaleString('es-AR', { maximumFractionDigits: 0 })}</div>` : ''}
    ${preset?.items ? `<div class="fromlist">🛒 Con ${preset.items.length} ${preset.items.length === 1 ? 'ítem' : 'ítems'} de la lista de compras</div>` : ''}
    ${exp?.items ? `<div class="fromlist">🛒 De la lista: ${esc(exp.items)}</div>` : ''}
    <div class="row"><label class="f grow">Categoría</label><button type="button" class="link small" id="f-mng">Editar categorías</button></div>
    <div class="chips" id="f-cats"></div>
    <div id="f-bill"></div>
    <label class="f">Quién pagó</label>
    <div class="seg" id="f-paid">${state.users.map(u => `<button type="button" data-email="${esc(u.email)}">${esc(u.name)}</button>`).join('')}</div>
    <label class="f">Cómo se pagó <span class="mute">(opcional)</span></label>
    <div class="chips" id="f-method">${Object.entries(METHODS).map(([k, [ic, l]]) => `<button type="button" class="chip" data-method="${k}">${ic} ${l}</button>`).join('')}</div>
    <div id="f-inst" class="row" style="margin-top:10px;display:none">
      <label class="small mute" for="f-cuotas">Cuotas</label>
      <select class="in" id="f-cuotas" style="width:auto">${[1, 2, 3, 4, 5, 6, 9, 10, 12, 18, 24, 36].map(n => `<option value="${n}" ${(v.installments ?? 1) === n ? 'selected' : ''}>${n === 1 ? '1 pago' : `${n} cuotas`}</option>`).join('')}</select>
      <span class="small mute" id="f-per"></span></div>
    ${exp?.recurring_id ? '<div class="fromlist">🔁 Se repite todos los meses. El monto o el día de los próximos se cambian en Ajustes.</div>' : ''}
    <div class="grid2" style="gap:0 12px">
      <div><label class="f" for="f-date" id="f-date-l">Fecha</label><input class="in" type="date" id="f-date" value="${v.date}">
        <div class="monthtag" id="f-month">${monthTag(v.date)}</div></div>
      <div><label class="f" for="f-note">Detalle (opcional)</label><input class="in" id="f-note" maxlength="300" placeholder="ej. verdulería" value="${esc(exp?.note ?? preset?.note ?? '')}"></div>
    </div>
    ${exp ? '' : `<label class="repeat" id="f-repeat-l"><input type="checkbox" id="f-repeat"> <span><b>Se repite todos los meses</b>
      <span class="small mute" id="f-repeat-h">Se carga solo el mismo día de cada mes (alquiler, internet, suscripciones). Se maneja en Ajustes.</span></span></label>`}
    <div style="margin-top:18px; display:grid; gap:8px">
      <button class="btn" id="f-save">${exp ? 'Guardar cambios' : 'Cargar gasto'}</button>
      ${exp ? `<button class="btn danger" id="f-del">🗑️ Eliminar gasto</button>
        <div id="f-confirm" class="confirm" hidden><p>¿Seguro? Se borra ${money(exp.amount, 2)} en ${esc(cat(exp.category_id).name)}${exp.details ? ' y su factura' : ''}.</p>
          <div class="grid2" style="gap:8px"><button class="btn ghost" id="f-no">Cancelar</button><button class="btn red" id="f-yes">Confirmar eliminar gasto</button></div></div>` : ''}
    </div>`;
  const paint = () => {
    el.querySelectorAll('#f-cats [data-id]').forEach(b => { const on = +b.dataset.id === v.category_id;
      b.classList.toggle('on', on); b.style.setProperty('--c', b.dataset.color); });
    el.querySelectorAll('#f-paid button').forEach(b => b.classList.toggle('on', b.dataset.email === v.paid_by));
    el.querySelectorAll('#f-method .chip').forEach(b => { const on = b.dataset.method === v.method;
      b.classList.toggle('on', on); });
    el.querySelector('#f-inst').style.display = v.method === 'credito' ? 'flex' : 'none';
    perCuota();
  };
  const perCuota = () => {
    const n = +el.querySelector('#f-cuotas').value, amount = parseAmount(el.querySelector('#f-amount').value);
    el.querySelector('#f-per').textContent = n > 1 && amount ? `${money(amount / n, 2)} por cuota` : '';
  };
  el.querySelectorAll('#f-method .chip').forEach(b => b.onclick = () => { v.method = v.method === b.dataset.method ? null : b.dataset.method; paint(); });
  el.querySelector('#f-cuotas').onchange = perCuota;
  el.querySelector('#f-amount').addEventListener('input', perCuota);
  const drawCats = () => {
    const active = state.categories.filter(c => !c.archived || c.id === v.category_id);
    const box = el.querySelector('#f-cats');
    box.innerHTML = active.map(c => `<button type="button" class="chip" data-id="${c.id}" data-color="${c.color}">${c.emoji} ${esc(c.name)}</button>`).join('')
      + '<button type="button" class="chip add" id="f-newcat">＋ Nueva</button>';
    box.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { readBill(); v.category_id = +b.dataset.id; paint(); drawBill(); });
    box.querySelector('#f-newcat').onclick = () => editCategory(null, saved => { v.category_id = saved.id; drawCats(); });
    paint();
  };
  const dateIn = el.querySelector('#f-date'), syncMonth = () => { el.querySelector('#f-month').textContent = monthTag(dateIn.value); };
  dateIn.addEventListener('input', syncMonth); dateIn.addEventListener('change', syncMonth);
  el.querySelector('#f-mng').onclick = () => manageCategories(drawCats);
  /* Service categories (luz, gas, agua) ask for the bill's details */
  const bill = { ...(exp?.details ?? {}) };
  const service = () => cat(v.category_id)?.service;
  const readBill = () => el.querySelectorAll('[data-b]').forEach(i => { bill[i.dataset.b] = i.value; });
  const drawBill = () => {
    const sv = service(), box = el.querySelector('#f-bill');
    el.querySelector('#f-date-l').textContent = sv ? 'Fecha del cargo' : 'Fecha';
    const rep = el.querySelector('#f-repeat-l');
    if (rep) { rep.hidden = Boolean(sv); if (sv) el.querySelector('#f-repeat').checked = false; }
    if (!sv) { box.innerHTML = ''; return; }
    const num = (k, label) => `<div><label class="f">${label}</label><input class="in" data-b="${k}" inputmode="decimal" placeholder="—"
      value="${bill[k] === null || bill[k] === undefined ? '' : esc(String(bill[k]).replace('.', ','))}"></div>`;
    box.innerHTML = `<div class="billbox">
      <div class="row"><b class="grow">Datos de la factura de ${esc(cat(v.category_id).name.toLowerCase())}</b></div>
      <div class="small mute">El monto de arriba es el total de la factura. Sólo el período es obligatorio; lo que no tengas, dejalo vacío.</div>
      <div class="fgrid">
        <div><label class="f">Período desde *</label><input class="in" type="date" data-b="desde" value="${esc(bill.desde ?? '')}"></div>
        <div><label class="f">Período hasta *</label><input class="in" type="date" data-b="hasta" value="${esc(bill.hasta ?? '')}"></div>
        <div><label class="f">Vencimiento</label><input class="in" type="date" data-b="venc" value="${esc(bill.venc ?? '')}"></div>
        ${num('consumo', sv === 'agua' ? 'Consumo del bimestre (m³)' : sv === 'gas' ? 'Consumo facturado (m³)' : 'Consumo (kWh)')}${num('fijo', 'Cargo fijo $')}${num('variable', 'Cargo por consumo $')}
        ${num('iva', 'IVA $')}${num('municipal', 'Impuesto municipal $')}${num('provincial', 'ARBA / provincial $')}${num('otros_imp', 'Otros impuestos $')}
        ${sv === 'luz' ? `<div><label class="f">Categoría tarifa</label><select class="in" data-b="tarifa">
          ${['', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'].map(t => `<option value="${t}" ${bill.tarifa === t || (!bill.tarifa && !t) ? 'selected' : ''}>${t || '—'}</option>`).join('')}</select></div>` : ''}
      </div></div>`;
  };
  el.querySelectorAll('#f-paid button').forEach(b => b.onclick = () => { v.paid_by = b.dataset.email; paint(); });
  drawCats(); drawBill();
  /* Bill PDF: the server reads it and the form is filled for review */
  const pdfBox = el.querySelector('#f-pdf');
  const readPdf = async (file, password = '') => {
    if (!file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return toast('Tiene que ser un PDF', true);
    pdfBox.classList.add('busy');
    try {
      const r = await fetch('/api/bills/parse', { method: 'POST', body: file,
        headers: { 'content-type': 'application/pdf', ...(password ? { 'x-pdf-password': encodeURIComponent(password) } : {}) } });
      const b = await r.json();
      if (b.password) return askPdfPassword(b.error, pw => readPdf(file, pw));
      if (!r.ok) throw new Error(b.error ?? 'No se pudo leer la factura');
      if (b.kind === 'card') return importCard(b, () => onSaved?.(null));
      const c = state.categories.find(x => x.service === b.service && !x.archived);
      if (!c) throw new Error(`No hay una categoría activa para ${b.service}`);
      v.category_id = c.id;
      el.querySelector('#f-amount').value = String(b.total).replace('.', ',');
      Object.assign(bill, { desde: b.desde, hasta: b.hasta, venc: b.venc, consumo: b.consumo, fijo: b.fijo, variable: b.variable, tarifa: b.tarifa ?? '' });
      paint(); drawBill();
      toast(b.duplicate ? `Ojo: esta factura de ${c.name.toLowerCase()} ya está cargada` : `Factura de ${c.name.toLowerCase()} leída: revisá y cargá`, b.duplicate);
    } catch (e) { toast(e.message, true); }
    finally { pdfBox.classList.remove('busy'); }
  };
  if (pdfBox) {
    pdfBox.querySelector('input').onchange = e => readPdf(e.target.files[0]);
    const form = el.closest('.card') ?? el;
    form.addEventListener('dragover', e => { e.preventDefault(); pdfBox.classList.add('over'); });
    form.addEventListener('dragleave', e => { if (!form.contains(e.relatedTarget)) pdfBox.classList.remove('over'); });
    form.addEventListener('drop', e => { e.preventDefault(); pdfBox.classList.remove('over'); readPdf(e.dataTransfer.files[0]); });
  }
  const save = el.querySelector('#f-save');
  save.onclick = async () => {
    const amount = parseAmount(el.querySelector('#f-amount').value);
    if (!amount) return toast('Poné un monto', true);
    if (!v.category_id) return toast('Elegí una categoría', true);
    save.disabled = true;
    try {
      const body = { ...v, amount, date: el.querySelector('#f-date').value, note: el.querySelector('#f-note').value.trim(),
        installments: v.method === 'credito' ? +el.querySelector('#f-cuotas').value : null, ...(preset?.items ? { items: preset.items } : {}), repeat: Boolean(el.querySelector('#f-repeat')?.checked) };
      if (service()) {
        readBill();
        if (!bill.desde || !bill.hasta) { save.disabled = false; return toast('Poné el período de la factura', true); }
        const n = k => bill[k] === '' || bill[k] === null || bill[k] === undefined ? null : k === 'consumo' ? Number(String(bill[k]).replace(/\./g, '').replace(',', '.')) : parseAmount(String(bill[k]));
        body.details = { desde: bill.desde, hasta: bill.hasta, venc: bill.venc || null, tarifa: bill.tarifa || null,
          ...Object.fromEntries(['consumo', 'fijo', 'variable', 'iva', 'municipal', 'provincial', 'otros_imp'].map(k => [k, n(k)])) };
      }
      const saved = await api(exp ? `/api/expenses/${exp.id}` : '/api/expenses', { method: exp ? 'PUT' : 'POST', body });
      toast(exp ? 'Guardado' : `Cargado: ${money(saved.amount, 2)} en ${cat(saved.category_id).name}${saved.recurring_id ? ' · se repite cada mes' : ''}`);
      onSaved?.(saved);
    } catch (e) { toast(e.message, true); }
    finally { save.disabled = false; }
  };
  const ask = on => {
    const box = el.querySelector('#f-confirm');
    box.hidden = !on; el.querySelector('#f-del').hidden = on;
    if (on) box.scrollIntoView({ block: 'end', behavior: 'smooth' });
  };
  el.querySelector('#f-del')?.addEventListener('click', () => ask(true));
  el.querySelector('#f-no')?.addEventListener('click', () => ask(false));
  el.querySelector('#f-yes')?.addEventListener('click', async e => {
    e.target.disabled = true;
    try { await api(`/api/expenses/${exp.id}`, { method: 'DELETE' }); toast('Gasto eliminado'); onSaved?.(null); }
    catch (err) { toast(err.message, true); e.target.disabled = false; }
  });
  if (!exp) el.querySelector('#f-amount').focus();
}

function openSheet(render) {
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = '<div class="sheet"></div>';
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
  document.body.append(bg);
  render(bg.querySelector('.sheet'), () => bg.remove());
}

function editExpense(exp, after) {
  openSheet((el, close) => {
    el.innerHTML = '<div class="row" style="margin-bottom:10px"><h2 class="grow">Editar gasto</h2><button class="link" id="x">Cerrar</button></div><div id="frm"></div>';
    el.querySelector('#x').onclick = close;
    expenseForm(el.querySelector('#frm'), exp, () => { close(); after(); });
  });
}

function itemHtml(e) {
  const c = cat(e.category_id);
  return `<button class="item" data-id="${e.id}">
    <span class="emo" style="background:${c.color}1f">${c.emoji}</span>
    <span class="grow"><div class="t">${esc(e.note || c.name)}</div>
      <div class="s">${e.items ? '🛒 ' : ''}${e.recurring_id ? '🔁 ' : ''}${esc(c.name)}${e.details ? ` · ${shortDate(e.details.desde)} → ${shortDate(e.details.hasta)}` : ''} · pagó ${esc(userName(e.paid_by))}${e.method ? ` · ${METHODS[e.method][0]} ${esc(e.card ? cardName(e.card) : methodLabel(e))}` : ''}</div>
      <div class="monthtag">${monthTag(e.date)}</div></span>
    <span class="num amt"><b>${money(e.amount, 2)}</b>${e.blue ? `<small>US$ ${(e.amount / e.blue).toLocaleString('es-AR', { maximumFractionDigits: 0 })} · blue ${money(e.blue)}</small>` : ''}</span></button>`;
}

function editItem(item, after) {
  openSheet((el, close) => {
    el.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 class="grow">Editar</h2><button class="link" id="x">Cerrar</button></div>
      ${item.list === 'ideas' ? `<textarea class="in" id="i-text" rows="4" maxlength="400">${esc(item.text)}</textarea>`
        : `<input class="in" id="i-text" maxlength="120" value="${esc(item.text)}">`}
      <div class="small mute" style="margin-top:8px">Anotó ${esc(userName(item.created_by))}${item.done_by ? ` · lo hizo ${esc(userName(item.done_by))}` : ''}</div>
      <div style="margin-top:18px;display:grid;gap:8px"><button class="btn" id="i-save">Guardar</button>
        ${item.expense_id ? '' : '<button class="btn danger" id="i-del">🗑️ Borrar de la lista</button>'}</div>`;
    el.querySelector('#x').onclick = close;
    el.querySelector('#i-save').onclick = async () => {
      try { await api(`/api/items/${item.id}`, { method: 'PUT', body: { text: el.querySelector('#i-text').value } }); close(); after(); }
      catch (e) { toast(e.message, true); }
    };
    el.querySelector('#i-del')?.addEventListener('click', async () => {
      try { await api(`/api/items/${item.id}`, { method: 'DELETE' }); close(); after(); }
      catch (e) { toast(e.message, true); }
    });
  });
}

/* ---------- card statement import ---------- */
/* Kept only for this upload: never stored */
function askPdfPassword(message, retry) {
  openSheet((el, close) => {
    el.innerHTML = `<div class="row"><h2 class="grow">${esc(message)}</h2><button class="link" id="x">Cerrar</button></div>
      <p class="small mute">Los resúmenes del banco suelen usar el DNI del titular. No se guarda.</p>
      <form id="pw-f"><input class="in" type="password" id="pdf-pw" autocomplete="off" inputmode="text" placeholder="Contraseña del PDF">
      <button class="btn" style="margin-top:14px;width:100%">Abrir</button></form>`;
    el.querySelector('#x').onclick = close;
    const input = el.querySelector('#pdf-pw');
    setTimeout(() => input.focus(), 50);
    el.querySelector('#pw-f').onsubmit = e => { e.preventDefault(); if (!input.value) return; const pw = input.value; close(); retry(pw); };
  });
}

function importCard(st, after) {
  openSheet((el, close) => {
    el.classList.add('wide');
    const v = { paid_by: st.payer ?? state.me.email };
    const cats = state.categories.filter(c => !c.archived && !c.service);
    const lines = st.lines.map(l => ({ ...l, include: !l.exists && !l.skip && l.amount != null }));
    const row = (l, i) => `<div class="cardline ${l.exists ? 'loaded' : ''}" data-i="${i}">
      <input type="checkbox" data-inc ${l.include ? 'checked' : ''} ${l.exists ? 'disabled' : ''}>
      <div class="grow"><input class="in small-in" data-note maxlength="200" value="${esc(l.note)}" ${l.exists ? 'disabled' : ''}>
        <div class="s">${esc(l.detail)} · ${shortDate(l.bought)}${l.cuota ? ` · cuota ${l.cuota}/${l.cuotas}` : ''}${l.usd ? ` · US$ ${l.usd}` : ''}${l.exists ? ' · ya cargado' : ''}${l.known ? '' : ' · nuevo'}</div></div>
      <select class="in small-in" data-cat ${l.exists ? 'disabled' : ''}>${cats.map(c => `<option value="${c.id}" ${c.id === l.category_id ? 'selected' : ''}>${c.emoji} ${esc(c.name)}</option>`).join('')}</select>
      ${l.amount == null ? `<input class="in small-in num" data-amt inputmode="decimal" placeholder="$ ?">` : `<b class="num">${money(l.amount, 2)}</b>`}</div>`;
    const totals = () => { const on = lines.filter(l => l.include && !l.exists); return [on.length, sum(on.map(l => +l.amount || 0))]; };
    el.innerHTML = `<div class="row" style="margin-bottom:6px"><h2 class="grow">Resumen ${esc(st.bank.replace(/ (\d{4})$/, ' ····$1'))} · se debita el ${shortDate(st.due)}</h2><button class="link" id="x">Cerrar</button></div>
      <div class="small mute">Todo se carga con la fecha de débito, en el mes en que se paga. Lo que destildes queda recordado para el mes que viene, igual que la categoría y el detalle de cada comercio.</div>
      <label class="f">Quién pagó</label>
      <div class="seg" id="c-paid">${state.users.map(u => `<button type="button" data-email="${esc(u.email)}">${esc(u.name)}</button>`).join('')}</div>
      <div class="cardlines">${lines.map(row).join('')}</div>
      <button class="btn" id="c-go" style="margin-top:14px"></button>`;
    const paint = () => {
      el.querySelectorAll('#c-paid button').forEach(b => b.classList.toggle('on', b.dataset.email === v.paid_by));
      const [n, t] = totals();
      const go = el.querySelector('#c-go');
      go.textContent = n ? `Cargar ${n} ${n === 1 ? 'gasto' : 'gastos'} · ${money(t, 2)}` : 'Guardar lo destildado';
    };
    el.querySelector('#x').onclick = close;
    el.querySelectorAll('#c-paid button').forEach(b => b.onclick = () => { v.paid_by = b.dataset.email; paint(); });
    el.querySelectorAll('.cardline').forEach(r => {
      const l = lines[+r.dataset.i];
      r.querySelector('[data-inc]').onchange = e => { l.include = e.target.checked; paint(); };
      r.querySelector('[data-note]').oninput = e => { l.note = e.target.value; };
      r.querySelector('[data-cat]').onchange = e => { l.category_id = +e.target.value; };
      r.querySelector('[data-amt]')?.addEventListener('input', e => { l.amount = parseAmount(e.target.value); paint(); });
    });
    paint();
    el.querySelector('#c-go').onclick = async e => {
      const pending = lines.filter(l => !l.exists);
      if (pending.some(l => l.include && !l.amount)) return toast('Falta el monto en pesos de alguna línea en dólares', true);
      e.target.disabled = true;
      try {
        const r = await api('/api/import/card', { method: 'POST', body: { paid_by: v.paid_by, bank: st.bank, lines: pending } });
        toast(r.created ? `Cargados ${r.created} gastos · ${money(r.total, 2)}` : 'Guardado'); close(); after?.();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    };
  });
}

/* ---------- ideas for the app (Ajustes) ---------- */
async function drawIdeas(box, form) {
  const load = async () => {
    const items = await api('/api/items?list=ideas');
    const open = items.filter(i => !i.done_at), done = items.filter(i => i.done_at);
    const row = i => `<div class="item li ${i.done_at ? 'done' : ''}" data-id="${i.id}">
      <button class="check" data-check aria-label="${i.done_at ? 'Desmarcar' : 'Marcar como hecha'}">${i.done_at ? '✓' : ''}</button>
      <span class="grow" data-edit><div class="t">${esc(i.text)}</div><div class="s">${esc(userName(i.done_by ?? i.created_by))} · ${i.done_at ? 'hecha' : 'anotada'} ${shortDate((i.done_at ?? i.created_at).slice(0, 10))}</div></span></div>`;
    box.innerHTML = (open.length ? open.map(row).join('') : '<div class="small mute">Todavía no hay ideas anotadas.</div>')
      + (done.length ? `<details class="donebox"><summary>Hechas en las últimas dos semanas (${done.length})</summary>${done.map(row).join('')}</details>` : '');
    box.querySelectorAll('.li').forEach(r => {
      const item = items.find(i => i.id === +r.dataset.id);
      r.querySelector('[data-check]').onclick = async () => {
        try { await api(`/api/items/${item.id}`, { method: 'PUT', body: { done: !item.done_at } }); await load(); } catch (e) { toast(e.message, true); }
      };
      r.querySelector('[data-edit]').onclick = () => editItem(item, load);
    });
  };
  const inp = form.querySelector('textarea');
  inp.oninput = () => { inp.style.height = 'auto'; inp.style.height = `${inp.scrollHeight + 2}px`; };
  form.onsubmit = async e => {
    e.preventDefault();
    if (!inp.value.trim()) return;
    try { await api('/api/items', { method: 'POST', body: { list: 'ideas', text: inp.value } }); inp.value = ''; inp.oninput(); await load(); }
    catch (err) { toast(err.message, true); }
  };
  await load();
}

/* ---------- repeating expenses (Ajustes) ---------- */
async function drawRecurring(box) {
  const list = await api('/api/recurring');
  box.innerHTML = list.length ? list.map(r => { const c = cat(r.category_id); return `<button class="item" data-rec="${r.id}" style="${r.active ? '' : 'opacity:.55'}">
      <span class="emo" style="background:${c.color}1f">${c.emoji}</span>
      <span class="grow"><div class="t">${esc(r.note || c.name)}</div><div class="s">Día ${r.day} de cada mes · pagó ${esc(userName(r.paid_by))}${r.active ? '' : ' · en pausa'}</div></span>
      <span class="num amt"><b>${money(r.amount, 2)}</b></span></button>`; }).join('')
    : '<div class="small mute">Ninguno. Al cargar un gasto, tildá "Se repite todos los meses".</div>';
  box.querySelectorAll('[data-rec]').forEach(b => b.onclick = () => editRecurring(list.find(r => r.id === +b.dataset.rec), () => drawRecurring(box)));
}

function editRecurring(r, after) {
  openSheet((el, close) => {
    const c = cat(r.category_id);
    el.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 class="grow">${c.emoji} ${esc(r.note || c.name)}</h2><button class="link" id="x">Cerrar</button></div>
      <div class="small mute">Los cambios valen desde el próximo mes; los gastos ya cargados no cambian.</div>
      <div class="grid2" style="gap:0 12px">
        <div><label class="f">Monto</label><input class="in" id="r-amount" inputmode="decimal" value="${esc(String(r.amount).replace('.', ','))}"></div>
        <div><label class="f">Día del mes</label><input class="in" id="r-day" type="number" min="1" max="31" value="${r.day}"></div></div>
      <label class="f">Detalle</label><input class="in" id="r-note" maxlength="300" value="${esc(r.note)}">
      <label class="repeat"><input type="checkbox" id="r-active" ${r.active ? 'checked' : ''}> <span><b>Activo</b> <span class="small mute">destildalo para pausarlo</span></span></label>
      <div style="margin-top:18px;display:grid;gap:8px"><button class="btn" id="r-save">Guardar</button>
        <button class="btn danger" id="r-del">Dejar de repetir</button>
        <div id="r-confirm" class="confirm" hidden><p>Deja de cargarse desde el mes que viene. Los gastos ya cargados quedan.</p>
          <div class="grid2" style="gap:8px"><button class="btn ghost" id="r-no">Cancelar</button><button class="btn red" id="r-yes">Dejar de repetir</button></div></div></div>`;
    el.querySelector('#x').onclick = close;
    el.querySelector('#r-save').onclick = async () => {
      try {
        await api(`/api/recurring/${r.id}`, { method: 'PUT', body: { ...r, amount: parseAmount(el.querySelector('#r-amount').value), day: +el.querySelector('#r-day').value,
          note: el.querySelector('#r-note').value.trim(), active: el.querySelector('#r-active').checked } });
        toast('Guardado'); close(); after();
      } catch (e) { toast(e.message, true); }
    };
    const ask = on => { el.querySelector('#r-confirm').hidden = !on; el.querySelector('#r-del').hidden = on; };
    el.querySelector('#r-del').onclick = () => ask(true);
    el.querySelector('#r-no').onclick = () => ask(false);
    el.querySelector('#r-yes').onclick = async () => {
      try { await api(`/api/recurring/${r.id}`, { method: 'DELETE' }); toast('Ya no se repite'); close(); after(); }
      catch (e) { toast(e.message, true); }
    };
  });
}

/* ---------- push notifications (Ajustes) ---------- */
const pushKey = k => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
/* Errors that never reach the server otherwise, so they show in its log */
const reportPush = (step, e) => api('/api/push/client-error', { method: 'POST', body: { step, error: `${e?.name ?? ''}: ${e?.message ?? e}`,
  permission: window.Notification?.permission, standalone: matchMedia('(display-mode: standalone)').matches } }).catch(() => {});
async function drawPush(box) {
  const hours = (await api('/api/push/key')).hours;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext;
  const reg = supported ? await navigator.serviceWorker.getRegistration() : null;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  const ios = /iphone|ipad/i.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches;
  const why = !window.isSecureContext ? 'Los avisos necesitan la dirección con https; en casa.lan no se pueden activar.'
    : ios && !standalone ? 'En iPhone primero hay que agregar la app a la pantalla de inicio (Compartir → Agregar a inicio) y abrirla desde ahí.'
    : !supported ? 'Este navegador no soporta avisos.' : Notification.permission === 'denied' ? 'Los avisos están bloqueados para esta app en la configuración del celular.' : '';
  box.innerHTML = `<h2>Avisos de las listas</h2>
    <div class="small mute">${hours.length ? `A las ${hours.map(h => `${h} h`).join(', ').replace(/, ([^,]*)$/, ' y $1')}, si quedan cosas para comprar o para hacer, les llega un aviso a los dos.`
      : 'Los avisos programados están apagados en el server.'}</div>
    ${why ? `<div class="fromlist" style="margin-top:12px">${why}</div>` : `<div class="grid2" style="gap:8px;margin:14px 0 0">
      ${sub ? '<button class="btn ghost" id="p-off">Desactivar en este celu</button><button class="btn" id="p-test">Mandarme uno de prueba</button>'
        : '<button class="btn" id="p-on">Activar avisos en este celu</button>'}</div>`}`;
  box.querySelector('#p-on')?.addEventListener('click', async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') return toast('Sin permiso no se pueden mandar avisos', true);
      const r = await navigator.serviceWorker.ready;
      const key = pushKey((await api('/api/push/key')).publicKey);
      /* A leftover subscription, or a first try while the push service wakes up, makes Chrome answer "push service error" */
      const subscribe = async () => { await (await r.pushManager.getSubscription())?.unsubscribe(); return r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); };
      const s = await subscribe().catch(async e => { reportPush('subscribe, retrying', e); await new Promise(ok => setTimeout(ok, 1500)); return subscribe(); });
      await api('/api/push/subscribe', { method: 'POST', body: s.toJSON() });
      toast('Avisos activados'); drawPush(box);
    } catch (e) {
      reportPush('subscribe', e);
      toast(e.name === 'AbortError' ? 'El celu no pudo registrarse para avisos. Revisá que Chrome tenga notificaciones permitidas y batería sin restricciones' : e.message, true);
    }
  });
  box.querySelector('#p-off')?.addEventListener('click', async () => {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe(); toast('Avisos desactivados'); drawPush(box);
  });
  box.querySelector('#p-test')?.addEventListener('click', async () => {
    try { const { sent } = await api('/api/push/test', { method: 'POST' }); toast(sent ? 'Enviado, tiene que llegar en unos segundos' : 'No hay celulares activados'); }
    catch (e) { toast(e.message, true); }
  });
}

/* ---------- categories (from Ajustes or right from the expense form) ---------- */
const categoryItems = () => state.categories.map(c => `<button class="item" data-cat="${c.id}" style="${c.archived ? 'opacity:.5' : ''}">
  <span class="emo" style="background:${c.color}1f">${c.emoji}</span><span class="grow t">${esc(c.name)}${c.archived ? ' <span class="small mute">(archivada)</span>' : ''}</span>
  <span class="small mute">editar</span></button>`).join('');

function editCategory(c, onDone) {
  openSheet((el, close) => {
    el.innerHTML = `<div class="row"><h2 class="grow">${c ? 'Editar' : 'Nueva'} categoría</h2><button class="link" id="x">Cerrar</button></div>
      <label class="f">Nombre</label><input class="in" id="c-name" maxlength="40" value="${esc(c?.name ?? '')}" placeholder="ej. Mascotas">
      <div class="grid2" style="gap:0 12px"><div><label class="f">Emoji</label><input class="in" id="c-emoji" maxlength="8" value="${esc(c?.emoji ?? '🏷️')}"></div>
      <div><label class="f">Color</label><input class="in" type="color" id="c-color" value="${c?.color ?? '#4e79a7'}" style="height:50px;padding:4px"></div></div>
      <div style="margin-top:18px;display:grid;gap:8px"><button class="btn" id="c-save">Guardar</button>
      ${c ? `<button class="btn ghost" id="c-arch">${c.archived ? 'Volver a usar' : 'Archivar (no aparece al cargar)'}</button>` : ''}</div>`;
    el.querySelector('#x').onclick = close;
    if (!c) {
      const nameIn = el.querySelector('#c-name'), emojiIn = el.querySelector('#c-emoji');
      nameIn.focus();
      /* The emoji follows the name until the user picks one */
      let picked = false;
      emojiIn.addEventListener('input', () => { picked = true; });
      nameIn.addEventListener('input', () => { if (!picked) emojiIn.value = guessEmoji(nameIn.value); });
    }
    const save = async archived => {
      try {
        const body = { name: el.querySelector('#c-name').value, emoji: el.querySelector('#c-emoji').value, color: el.querySelector('#c-color').value, archived };
        const saved = await api(c ? `/api/categories/${c.id}` : '/api/categories', { method: c ? 'PUT' : 'POST', body });
        state.categories = await api('/api/categories'); close(); toast('Guardado'); onDone?.(saved);
      } catch (e) { toast(e.message, true); }
    };
    el.querySelector('#c-save').onclick = () => save(c?.archived ?? false);
    el.querySelector('#c-arch')?.addEventListener('click', () => save(!c.archived));
  });
}

function manageCategories(onChange) {
  openSheet((el, close) => {
    const draw = () => {
      el.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 class="grow">Categorías</h2>
        <button class="link" id="new">+ Nueva</button><button class="link" id="x">Listo</button></div>${categoryItems()}`;
      el.querySelector('#x').onclick = close;
      const done = () => { draw(); onChange(); };
      el.querySelector('#new').onclick = () => editCategory(null, done);
      el.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => editCategory(state.categories.find(c => c.id === +b.dataset.cat), done));
    };
    draw();
  });
}

/* ---------- analysis (resumen): filters and series ---------- */
/* A series key is 'c<categoryId>' for expenses or 's<service>' for bills */
let S = null; /* last /api/summary, for cards that need more than the points */
const SVC_EMOJI = { luz: '💡', gas: '🔥', agua: '💧' };
const series = k => k[0] === 'c' ? cat(+k.slice(1)) : { ...SERVICE[k.slice(1)], emoji: SVC_EMOJI[k.slice(1)] };
const isService = k => k[0] === 's';

function points(s) {
  const f = state.filters, keep = k => !f.keys || f.keys.includes(k);
  const out = [];
  for (const r of s.expenses) {
    const sv = cat(r.category_id).service, key = sv ? 's' + sv : 'c' + r.category_id;
    if (keep(key) && (!f.payer || r.paid_by === f.payer) && payMatch(f.pay, r)) out.push({ month: r.month, key, total: r.total, paid_by: r.paid_by, method: r.method ?? 'sin' });
  }
  /* bills typed from the dashboard have no payment method */
  if (!f.pay) for (const b of s.bills) {
    const key = 's' + b.service;
    if (keep(key) && (!f.payer || b.paid_by === f.payer)) out.push({ month: b.month, key, total: b.total, paid_by: b.paid_by });
  }
  return out;
}
const inMonths = (pts, months) => { const set = new Set(months); return pts.filter(p => set.has(p.month)); };
const totalOf = pts => sum(pts.map(p => p.total));
const byKey = pts => {
  const m = new Map();
  for (const p of pts) m.set(p.key, (m.get(p.key) ?? 0) + p.total);
  return new Map([...m].sort((a, b) => b[1] - a[1]));
};
const pct = (a, b) => b ? (a / b - 1) * 100 : null;
const deltaHtml = (a, b, label) => {
  const d = pct(a, b);
  return d === null ? `<span class="mute">sin datos ${label}</span>`
    : `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${d.toFixed(0)}%</span> <span class="mute">${label} (${money(b)})</span>`;
};
const splitHtml = pts => {
  const g = totalOf(pts.filter(p => !isService(p.key))), sv = totalOf(pts.filter(p => isService(p.key)));
  return g && sv ? `<div class="small mute">gastos ${money(g)} · servicios ${money(sv)}</div>` : '';
};
const allKeys = s => [
  ...state.categories.filter(c => !c.service && (!c.archived || s.expenses.some(r => r.category_id === c.id))).map(c => 'c' + c.id),
  ...Object.keys(SERVICE).map(k => 's' + k),
];
const saveFilters = () => localStorage.setItem('casa.filters', JSON.stringify(state.filters));

function filtersBar(el, s, onChange) {
  const f = state.filters;
  const keys = allKeys(s), same = q => f.keys?.length === keys.filter(k => k[0] === q).length && f.keys.every(k => k[0] === q);
  const catLabel = !f.keys ? 'Todo' : same('c') ? 'Sólo gastos' : same('s') ? 'Sólo servicios' : f.keys.length === 1 ? `${series(f.keys[0]).emoji} ${series(f.keys[0]).name}` : `${f.keys.length} categorías`;
  el.innerHTML = `
    <div class="seg" id="r-mode"><button data-mode="mes">Mes a mes</button><button data-mode="año">Año a año</button></div>
    <div class="row" style="margin-top:10px;flex-wrap:wrap;gap:8px">
      <button class="chip ${f.keys ? 'set' : ''}" id="r-cats">🏷️ ${esc(catLabel)} ▾</button>
      <span class="seg small-seg" id="r-payer"><button data-p="">Los dos</button>${state.users.map(u => `<button data-p="${esc(u.email)}">${esc(u.name)}</button>`).join('')}</span>
      <select class="chip ${f.pay ? 'set' : ''}" id="r-pay" aria-label="Medio de pago"><option value="">💳 Cualquier medio</option>${payOptions(s.expenses).map(([k, l]) => `<option value="${esc(k)}" ${f.pay === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      ${f.keys || f.payer || f.pay ? '<button class="link small" id="r-clear">Limpiar</button>' : ''}
    </div>
`;
  el.querySelectorAll('[data-mode]').forEach(b => { b.classList.toggle('on', b.dataset.mode === f.mode);
    b.onclick = () => { f.mode = b.dataset.mode; saveFilters(); onChange(); }; });
  el.querySelectorAll('[data-p]').forEach(b => { b.classList.toggle('on', b.dataset.p === (f.payer ?? ''));
    b.onclick = () => { f.payer = b.dataset.p || null; saveFilters(); onChange(); }; });
  el.querySelector('#r-clear')?.addEventListener('click', () => { f.keys = null; f.payer = null; f.pay = null; saveFilters(); onChange(); });
  el.querySelector('#r-pay').onchange = e => { f.pay = e.target.value || null; saveFilters(); onChange(); };
  el.querySelector('#r-cats').onclick = () => pickSeries(s, onChange);
}

function pickSeries(s, onChange) {
  const keys = allKeys(s);
  let sel = new Set(state.filters.keys ?? keys);
  openSheet((el, close) => {
    const chips = list => list.map(k => { const x = series(k), on = sel.has(k);
      return `<button class="chip ${on ? 'on' : ''}" style="--c:${x.color}" data-k="${k}">${x.emoji} ${esc(x.name)}</button>`; }).join('');
    const draw = () => {
      el.innerHTML = `<div class="row"><h2 class="grow">Qué mostrar</h2><button class="link" id="x">Cerrar</button></div>
        <div class="row" style="flex-wrap:wrap;gap:6px;margin:10px 0">
          <button class="link small" data-q="all">Todo</button><button class="link small" data-q="c">Sólo gastos</button>
          <button class="link small" data-q="s">Sólo servicios</button><button class="link small" data-q="none">Ninguna</button></div>
        <label class="f">Gastos</label><div class="chips">${chips(keys.filter(k => !isService(k)))}</div>
        <label class="f">Servicios</label><div class="chips">${chips(keys.filter(isService))}</div>
        <button class="btn" id="apply" style="margin-top:18px">Aplicar</button>`;
      el.querySelector('#x').onclick = close;
      el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { sel.has(b.dataset.k) ? sel.delete(b.dataset.k) : sel.add(b.dataset.k); draw(); });
      el.querySelectorAll('[data-q]').forEach(b => b.onclick = () => {
        const q = b.dataset.q;
        sel = new Set(q === 'all' ? keys : q === 'none' ? [] : keys.filter(k => k[0] === q)); draw();
      });
      el.querySelector('#apply').onclick = () => {
        if (!sel.size) return toast('Elegí al menos una', true);
        state.filters.keys = keys.every(k => sel.has(k)) ? null : [...sel];
        saveFilters(); close(); onChange();
      };
    };
    draw();
  });
}

const PAYER_COLORS = ['#4f46e5', '#f59e0b'];
function payerCard(pts, months, labels) {
  const exp = pts.filter(p => p.paid_by && months.includes(p.month));
  const cur = state.filters.mode === 'año' ? exp : exp.filter(p => p.month === state.month);
  const all = totalOf(cur);
  if (state.users.length !== 2) return '';
  const payers = state.users.map((u, i) => ({ ...u, color: PAYER_COLORS[i], total: totalOf(cur.filter(p => p.paid_by === u.email)) }));
  const [a, b] = payers, balance = a.total - all / 2;
  const top = u => [...byKey(cur.filter(p => p.paid_by === u.email))].slice(0, 4)
    .map(([k, t]) => `<div class="row small" style="margin-top:4px"><span class="grow">${series(k).emoji} ${esc(series(k).name)}</span><span class="num">${money(t)}</span></div>`).join('');
  return `<div class="card"><h2>Quién va poniendo</h2>
    ${all ? `${payers.map(p => `<div class="row small" style="margin-top:8px"><span class="grow"><b>${esc(p.name)}</b></span><span class="num">${money(p.total)} · ${((p.total / all) * 100).toFixed(0)}%</span></div>
      <div class="bar"><i style="width:${(p.total / all) * 100}%;background:${p.color}"></i></div>`).join('')}
    ${state.filters.payer || state.filters.pay ? '' : `<p class="small" style="margin:12px 0 0">${Math.abs(balance) < 1 ? 'Están parejos.' :
      `Si van a mitades, <b>${esc((balance > 0 ? b : a).name)}</b> le debe <b>${money(Math.abs(balance))}</b> a ${esc((balance > 0 ? a : b).name)}.`}</p>`}
    <div class="grid2" style="margin-top:12px">${payers.map(p => `<div><div class="small mute">En qué puso ${esc(p.name)}</div>${top(p) || '<div class="small mute">—</div>'}</div>`).join('')}</div>`
    : '<div class="empty">Nada cargado en el período</div>'}
    <canvas id="c-payers" style="margin-top:14px"></canvas>
</div>`;
}
function payerChart(el, pts, months, labels) {
  const c = el.querySelector('#c-payers');
  if (!c) return;
  chart(c, { type: 'bar',
    data: { labels, datasets: state.users.map((u, i) => ({ label: u.name, backgroundColor: PAYER_COLORS[i],
      data: months.map(m => totalOf(pts.filter(p => p.month === m && p.paid_by === u.email))) })) },
    options: { scales: { y: { ticks: { callback: v => money(v) } } },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 8, boxHeight: 8 } }, tooltip: { callbacks: { label: moneyTip } } } } });
}

function methodCard(cur) {
  const exp = cur.filter(p => p.method);
  const all = totalOf(exp);
  if (!all) return '';
  const rows = Object.entries({ ...Object.fromEntries(Object.entries(METHODS).map(([k, [ic, l]]) => [k, `${ic} ${l}`])), sin: '❔ Sin dato' })
    .map(([k, label]) => [label, totalOf(exp.filter(p => p.method === k))]).filter(([, t]) => t).sort((a, b) => b[1] - a[1]);
  return `<div class="card"><h2>Cómo se pagó</h2>${rows.map(([label, t]) => `<div class="row small" style="margin-top:10px">
    <span class="grow">${label}</span><span class="mute" style="font-size:12px">${((t / all) * 100).toFixed(0)}%</span><span class="num"><b>${money(t)}</b></span></div>
    <div class="bar"><i style="width:${(t / all) * 100}%;background:#4f46e5"></i></div>`).join('')}
    <p class="small mute" style="margin:10px 0 0">Lo cargado en la app; las compras en cuotas cuentan entero en el mes de la compra.</p></div>`;
}

/* First installment is charged the month after the purchase */
function installmentsCard(s) {
  const now = today().slice(0, 7), next = Array.from({ length: 6 }, (_, i) => addMonths(now, i));
  const f = state.filters, keep = i => (!f.payer || i.paid_by === f.payer) && (!f.keys || f.keys.includes('c' + i.category_id))
    && payMatch(f.pay, { method: 'credito', card: i.card ?? null });
  const plans = s.installments.filter(keep).map(i => {
    const first = addMonths(i.date.slice(0, 7), 1), last = addMonths(first, i.installments - 1);
    const paid = Math.max(0, Math.min(i.installments, monthsBetween(first, now)));
    return { ...i, per: i.amount / i.installments, first, last, paid };
  }).concat((s.cardPlans ?? []).filter(keep).map(i => {
    /* the statement's own cuota is already debited in its month; what is left starts the month after */
    const upto = i.date.slice(0, 7);
    return { ...i, first: addMonths(upto, 1), last: addMonths(upto, i.installments - i.cuota), paid: i.cuota };
  })).filter(p => p.last >= now).sort((a, b) => a.last.localeCompare(b.last));
  if (!plans.length) return '';
  const due = next.map(m => sum(plans.filter(p => p.first <= m && m <= p.last).map(p => p.per)));
  const pending = sum(plans.map(p => p.per * (p.installments - p.paid)));
  return `<div class="card"><h2>Cuotas que vienen</h2>
    <div class="row small"><span class="grow mute">Falta pagar en total</span><span class="num"><b>${money(pending)}</b></span></div>
    <div class="cuotas">${next.map((m, i) => `<div><div class="small mute">${shortMonth(m)}</div><div class="num"><b>${money(due[i])}</b></div></div>`).join('')}</div>
    ${plans.slice(0, 6).map(planRow).join('')}
    ${plans.length > 6 ? `<details><summary class="small mute" style="margin-top:10px;cursor:pointer">Ver todas (${plans.length})</summary>${plans.slice(6).map(planRow).join('')}</details>` : ''}</div>`;
}
const planRow = p => `<div class="row small" style="margin-top:8px"><span class="grow">${cat(p.category_id).emoji} ${esc(p.note && p.note !== '[prueba]' ? p.note : cat(p.category_id).name)}
  <span class="mute">· cuota ${Math.min(p.paid + 1, p.installments)} de ${p.installments}, hasta ${shortMonth(p.last)}${p.cuota ? ' · tarjeta' : ''}</span></span><span class="num">${money(p.per)}</span></div>`;
const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5) - +a.slice(5));

function detailCard(title, cur, prev, prevLabel, curSame = cur) {
  const all = sum([...cur.values()]);
  return `<div class="card"><h2>${title}</h2>${[...cur].map(([k, t]) => {
    const x = series(k), p = prev.get(k), c = curSame.get(k) ?? 0;
    return `<div class="row small" style="margin-top:10px"><span class="grow">${x.emoji} ${esc(x.name)}</span>
      ${p ? `<span class="${c >= p ? 'up' : 'down'}" style="font-size:12px" title="vs ${prevLabel}">${c >= p ? '▲' : '▼'} ${Math.abs(pct(c, p)).toFixed(0)}%</span>` : ''}
      <span class="num"><b>${money(t)}</b></span></div>
      <div class="bar"><i style="width:${(t / all) * 100}%;background:${x.color}"></i></div>`;
  }).join('') || '<div class="empty">—</div>'}${cur.size ? `<p class="small mute" style="margin:10px 0 0">▲▼ contra ${prevLabel}</p>` : ''}</div>`;
}

const moneyTip = c => `${c.dataset.label ?? c.label}: ${money(c.raw)}`;
function donut(el, cur) {
  chart(el, { type: 'doughnut',
    data: { labels: [...cur.keys()].map(k => series(k).name), datasets: [{ data: [...cur.values()], backgroundColor: [...cur.keys()].map(k => series(k).color) }] },
    options: { plugins: { legend: { position: 'bottom', labels: { boxWidth: 8, boxHeight: 8 } }, tooltip: { callbacks: { label: c => `${c.label}: ${money(c.raw)}` } } } } });
}
function stacked(el, labels, months, pts) {
  const keys = [...byKey(inMonths(pts, months)).keys()];
  chart(el, { type: 'bar',
    data: { labels, datasets: keys.map(k => ({ label: series(k).name, backgroundColor: series(k).color, borderRadius: 2,
      data: months.map(m => totalOf(pts.filter(p => p.month === m && p.key === k))) })) },
    options: { scales: { x: { stacked: true }, y: { stacked: true, ticks: { callback: v => money(v) } } },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 8, boxHeight: 8 } },
        tooltip: { callbacks: { label: moneyTip, footer: it => 'Total: ' + money(sum(it.map(i => i.raw))) } } } } });
}

function monthView(el, pts) {
  const m = state.month, prev = addMonths(m, -1), lastYear = addMonths(m, -12);
  const cur = inMonths(pts, [m]), t = totalOf(cur);
  const months = Array.from({ length: 12 }, (_, i) => addMonths(m, i - 11));
  el.innerHTML = `
    <div class="card"><div class="mute small">Total · ${monthLabel(m)}</div>
      <div class="big">${money(t)}</div>${splitHtml(cur)}
      <div class="small" style="margin-top:6px">${deltaHtml(t, totalOf(inMonths(pts, [prev])), `vs ${shortMonth(prev)}`)}</div>
      <div class="small">${deltaHtml(t, totalOf(inMonths(pts, [lastYear])), `vs ${shortMonth(lastYear)}`)}</div></div>
    ${payerCard(pts, months, months.map(shortMonth))}
    <div class="grid2">${methodCard(cur)}${installmentsCard(S)}</div>
    <div class="grid2">
      <div class="card"><h2>Por categoría</h2>${t ? '<canvas id="c-donut"></canvas>' : '<div class="empty">Nada en este mes</div>'}</div>
      ${detailCard('Detalle', byKey(cur), byKey(inMonths(pts, [prev])), shortMonth(prev))}
    </div>
    <div class="card"><h2>Últimos 12 meses</h2><canvas id="c-months"></canvas>
      <p class="small mute" style="margin:8px 0 0">Las facturas de servicios cuentan en el mes en que se emitieron.</p></div>`;
  if (t) donut(el.querySelector('#c-donut'), byKey(cur));
  stacked(el.querySelector('#c-months'), months.map(shortMonth), months, pts);
  payerChart(el, pts, months, months.map(shortMonth));
}

function yearView(el, pts) {
  const y = +state.month.slice(0, 4), now = today().slice(0, 7);
  const monthsOf = yy => Array.from({ length: 12 }, (_, i) => `${yy}-${String(i + 1).padStart(2, '0')}`);
  const ms = monthsOf(y), prevMs = monthsOf(y - 1);
  const upTo = String(y) === now.slice(0, 4) ? +now.slice(5) : 12;
  const cur = inMonths(pts, ms), t = totalOf(cur);
  /* Year over year only counts months with data in both years, so a half-loaded year does not inflate the change */
  const has = m => pts.some(p => p.month === m);
  const both = ms.map((m, i) => i).filter(i => i < upTo && has(ms[i]) && has(prevMs[i]));
  const curYtd = inMonths(pts, both.map(i => ms[i])), prevYtd = inMonths(pts, both.map(i => prevMs[i]));
  const label = both.length === 12 ? String(y - 1) : both.length ? `${y - 1}, ${both.length === 1 ? 'mismo mes' : `mismos ${both.length} meses`}` : String(y - 1);
  const prevMonthsWithData = prevMs.filter(has).length;
  /* Per category too: each one only over the months it has in both years */
  const cmpCur = new Map(), cmpPrev = new Map();
  for (const k of byKey(cur).keys()) {
    const hasK = m => pts.some(p => p.key === k && p.month === m);
    const idx = both.filter(i => hasK(ms[i]) && hasK(prevMs[i]));
    if (!idx.length) continue;
    cmpCur.set(k, totalOf(inMonths(pts, idx.map(i => ms[i])).filter(p => p.key === k)));
    cmpPrev.set(k, totalOf(inMonths(pts, idx.map(i => prevMs[i])).filter(p => p.key === k)));
  }
  const years = [...new Set(pts.map(p => p.month.slice(0, 4)))].sort();
  el.innerHTML = `
    <div class="grid2">
      <div class="card"><div class="mute small">Total ${y}${upTo < 12 ? ` (hasta ${MONTHS[upTo - 1]})` : ''}</div>
        <div class="big">${money(t)}</div>${splitHtml(cur)}
        <div class="small" style="margin-top:6px">${both.length ? deltaHtml(totalOf(curYtd), totalOf(prevYtd), `vs ${label}`) : `<span class="mute">sin datos de ${y - 1} para comparar</span>`}</div></div>
      <div class="card"><div class="mute small">Promedio por mes</div>
        <div class="big">${money(t / Math.max(1, ms.filter(has).length))}</div>
        <div class="small mute">${prevMonthsWithData ? `${y - 1}: ${money(totalOf(inMonths(pts, prevMs)) / prevMonthsWithData)} por mes (${prevMonthsWithData} ${prevMonthsWithData === 1 ? 'mes' : 'meses'} con datos)` : `${ms.filter(has).length} meses con datos en ${y}`}</div></div>
    </div>
    <div class="card"><h2>Mes a mes: ${y} contra ${y - 1}</h2><canvas id="c-yoy"></canvas></div>
    ${payerCard(pts, ms, MONTHS.map(x => x.slice(0, 3)))}
    <div class="grid2">${methodCard(cur)}${installmentsCard(S)}</div>
    <div class="grid2">
      ${detailCard(`Por categoría en ${y}`, byKey(cur), cmpPrev, `${y - 1}, mismos meses`, cmpCur)}
      <div class="card"><h2>Año a año</h2>${years.length ? '<canvas id="c-years"></canvas>' : '<div class="empty">—</div>'}</div>
    </div>
    <div class="card"><h2>${y} por categoría</h2><canvas id="c-stack"></canvas></div>`;
  const perMonth = list => list.map(m => totalOf(pts.filter(p => p.month === m)) || null);
  chart(el.querySelector('#c-yoy'), { type: 'bar',
    data: { labels: MONTHS.map(x => x.slice(0, 3)), datasets: [
      { label: String(y - 1), data: perMonth(prevMs), backgroundColor: '#cbd5e1' },
      { label: String(y), data: perMonth(ms), backgroundColor: '#4f46e5' }] },
    options: { scales: { y: { ticks: { callback: v => money(v) } } },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 8, boxHeight: 8 } }, tooltip: { callbacks: { label: moneyTip } } } } });
  if (years.length) chart(el.querySelector('#c-years'), { type: 'bar',
    data: { labels: years, datasets: [{ label: 'Total', data: years.map(yy => totalOf(pts.filter(p => p.month.startsWith(yy)))),
      backgroundColor: years.map(yy => +yy === y ? '#4f46e5' : '#cbd5e1') }] },
    options: { scales: { y: { ticks: { callback: v => money(v) } } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: moneyTip } } } } });
  stacked(el.querySelector('#c-stack'), MONTHS.map(x => x.slice(0, 3)), ms, pts);
  payerChart(el, pts, ms, MONTHS.map(x => x.slice(0, 3)));
}

/* ---------- views ---------- */
const VIEWS = {
  async cargar(view) {
    view.innerHTML = `<div class="split"><div class="card" id="form"></div>
      <div><h2 style="font-size:15px;margin:4px 4px 8px" class="mute">Últimos cargados <span class="small">· tocá uno para editarlo o eliminarlo</span></h2><div id="recent"></div></div></div>`;
    const recent = async () => {
      const list = (await api('/api/expenses')).slice(0, 8);
      view.querySelector('#recent').innerHTML = list.length ? list.map(itemHtml).join('') : '<div class="empty">Todavía no hay gastos</div>';
      view.querySelectorAll('#recent .item').forEach(b => b.onclick = () => editExpense(list.find(x => x.id === +b.dataset.id), recent));
    };
    const fresh = () => expenseForm(view.querySelector('#form'), null, () => { fresh(); recent(); });
    fresh(); await recent();
  },

  async listas(view) {
    let list = localStorage.getItem('casa.list') === 'tareas' ? 'tareas' : 'compras';
    let items = [];
    const skip = new Set(); /* bought items left out of the next expense */
    const when = ts => {
      const d = new Date(ts.replace(' ', 'T') + 'Z'), days = Math.round((new Date(today()) - new Date(d.toISOString().slice(0, 10))) / 864e5);
      const hm = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      return days === 0 ? `hoy ${hm}` : days === 1 ? `ayer ${hm}` : d.toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' });
    };
    const sub = i => i.done_at ? `✓ ${esc(userName(i.done_by))} · ${when(i.done_at)}${i.expense_id ? ' · 🧾 en un gasto' : ''}`
      : `anotó ${esc(userName(i.created_by))} · ${when(i.created_at)}`;
    const row = i => `<div class="item li ${i.done_at ? 'done' : ''}" data-id="${i.id}">
      <button class="check" data-check aria-label="${i.done_at ? 'Desmarcar' : 'Marcar como hecho'}">${i.done_at ? '✓' : ''}</button>
      <span class="grow" data-edit><div class="t">${esc(i.text)}</div><div class="s">${sub(i)}</div></span></div>`;
    const load = async () => { items = await api(`/api/items?list=${list}`); draw(); };
    const draw = () => {
      const pending = items.filter(i => !i.done_at);
      const tobill = list === 'compras' ? items.filter(i => i.done_at && !i.billed) : [];
      const done = items.filter(i => i.done_at && (list === 'tareas' || i.billed));
      const chosen = tobill.filter(i => !skip.has(i.id));
      const typed = view.querySelector('#l-text')?.value ?? '';
      view.innerHTML = `<div class="lists">
        <div class="seg" id="l-which"><button data-l="compras" class="${list === 'compras' ? 'on' : ''}">🛒 Compras</button>
          <button data-l="tareas" class="${list === 'tareas' ? 'on' : ''}">✅ Tareas</button></div>
        <form class="additem" id="l-add"><textarea class="in" id="l-text" rows="1" maxlength="6000" autocomplete="off"
          placeholder="${list === 'compras' ? 'Qué comprar' : 'Qué hacer'}, uno por renglón">${esc(typed)}</textarea>
          <button class="btn" id="l-go">Anotar</button></form>
        ${pending.length ? pending.map(row).join('') : `<div class="empty">${list === 'compras' ? 'No falta comprar nada' : 'No hay nada pendiente'} 🎉</div>`}
        ${tobill.length ? `<div class="card tobill"><h2>Comprado, falta cargar el gasto</h2>
          <div class="small mute">Tildá lo que se pagó junto y se carga como un solo gasto.</div>
          ${tobill.map(i => `<label class="billrow"><input type="checkbox" data-sel="${i.id}" ${skip.has(i.id) ? '' : 'checked'}>
            <span class="grow">${esc(i.text)}</span><span class="small mute">${sub(i)}</span></label>`).join('')}
          <div class="grid2" style="gap:8px;margin:14px 0 0"><button class="btn" id="l-bill" ${chosen.length ? '' : 'disabled'}>Cargar gasto con ${chosen.length} ${chosen.length === 1 ? 'ítem' : 'ítems'}</button>
            <button class="btn ghost" id="l-skip" ${chosen.length ? '' : 'disabled'}>Ya está pago, no cargar</button></div></div>` : ''}
        ${done.length ? `<details class="donebox"><summary>${list === 'compras' ? 'Comprado' : 'Hecho'} en las últimas dos semanas (${done.length})</summary>${done.map(row).join('')}</details>` : ''}</div>`;
      view.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { list = b.dataset.l; localStorage.setItem('casa.list', list); view.querySelector('#l-text').value = ''; load(); });
      const form = view.querySelector('#l-add'), inp = view.querySelector('#l-text'), go = view.querySelector('#l-go');
      const fit = () => {
        inp.style.height = 'auto'; inp.style.height = `${inp.scrollHeight + 2}px`;
        const n = inp.value.split('\n').filter(l => l.trim()).length;
        go.textContent = n > 1 ? `Anotar ${n}` : 'Anotar';
      };
      inp.oninput = fit; fit();
      /* on a phone Enter starts a new line and the button sends; with a keyboard Enter sends, Shift+Enter breaks the line */
      inp.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); form.requestSubmit(); } };
      form.onsubmit = async e => {
        e.preventDefault();
        const text = inp.value.trim();
        if (!text) return;
        try {
          const added = await api('/api/items', { method: 'POST', body: { list, text } });
          inp.value = ''; await load(); view.querySelector('#l-text').focus();
          if (added.length > 1) toast(`Anotados ${added.length}`);
        } catch (err) { toast(err.message, true); }
      };
      view.querySelectorAll('.li').forEach(r => {
        const item = items.find(i => i.id === +r.dataset.id);
        r.querySelector('[data-check]').onclick = async () => {
          try { await api(`/api/items/${item.id}`, { method: 'PUT', body: { done: !item.done_at } }); await load(); }
          catch (err) { toast(err.message, true); }
        };
        r.querySelector('[data-edit]').onclick = () => editItem(item, load);
      });
      view.querySelectorAll('[data-sel]').forEach(c => c.onchange = () => { c.checked ? skip.delete(+c.dataset.sel) : skip.add(+c.dataset.sel); draw(); });
      view.querySelector('#l-bill')?.addEventListener('click', () => {
        const names = chosen.map(i => i.text).join(', ');
        const preset = { items: chosen.map(i => i.id), note: names.length > 300 ? names.slice(0, 299) + '…' : names,
          category_id: state.categories.find(c => c.name === 'Súper' && !c.archived)?.id ?? null };
        openSheet((el, close) => {
          el.innerHTML = '<div class="row" style="margin-bottom:10px"><h2 class="grow">Cargar la compra</h2><button class="link" id="x">Cerrar</button></div><div id="frm"></div>';
          el.querySelector('#x').onclick = close;
          expenseForm(el.querySelector('#frm'), null, () => { close(); skip.clear(); load(); }, preset);
        });
      });
      view.querySelector('#l-skip')?.addEventListener('click', async () => {
        try { await api('/api/items/billed', { method: 'POST', body: { ids: chosen.map(i => i.id) } }); toast('Listo, no se carga gasto'); await load(); }
        catch (err) { toast(err.message, true); }
      });
    };
    await load();
    /* the other person may be adding things at the same time */
    state.poll = setInterval(() => {
      if (document.hidden || document.querySelector('.sheet-bg') || view.querySelector('#l-text')?.value) return;
      load().catch(() => {});
    }, 10000);
  },

  async gastos(view) {
    const list = await api(`/api/expenses?month=${state.month}`);
    let filter = null, pay = null, who = null;
    const draw = () => {
      const shown = list.filter(e => (!filter || e.category_id === filter) && payMatch(pay, e) && (!who || e.paid_by === who));
      const pays = payOptions(list);
      const used = [...new Set(list.map(e => e.category_id))].map(cat).sort((a, b) => a.name.localeCompare(b.name));
      const byDay = Map.groupBy(shown, e => e.date);
      view.innerHTML = `
        <div class="card"><div class="mute small">${filter ? esc(cat(filter).name) + ' · ' : ''}${pay ? esc(payLabel(pay)) + ' · ' : ''}${who ? 'pagó ' + esc(userName(who)) + ' · ' : ''}${monthLabel(state.month)}</div>
          <div class="big">${money(sum(shown.map(e => e.amount)), 2)}</div>
          <div class="mute small">${shown.length} gastos${shown.length ? ' · tocá uno para editarlo o eliminarlo' : ''}</div></div>
        ${used.length > 1 ? `<div class="chips" style="margin:4px 0 6px">
          <button class="chip ${!filter ? 'on' : ''}" data-f="">Todas</button>
          ${used.map(c => `<button class="chip ${filter === c.id ? 'on' : ''}" style="--c:${c.color}" data-f="${c.id}">${c.emoji} ${esc(c.name)}</button>`).join('')}</div>` : ''}
        <div class="small mute" style="margin:8px 2px 6px">Quién pagó</div><div class="chips" style="margin:0 0 6px">
          <button class="chip ${!who ? 'on' : ''}" data-who="">Todos</button>
          ${state.users.map(u => `<button class="chip ${who === u.email ? 'on' : ''}" data-who="${esc(u.email)}">${esc(u.name)}</button>`).join('')}</div>
        ${pays.length > 1 ? `<div class="small mute" style="margin:8px 2px 6px">Medio de pago</div><div class="chips" style="margin:0 0 6px">
          <button class="chip ${!pay ? 'on' : ''}" data-pay="">Cualquier medio</button>
          ${pays.map(([k, l]) => `<button class="chip ${pay === k ? 'on' : ''}" data-pay="${esc(k)}">${esc(l)}</button>`).join('')}</div>` : ''}
        ${shown.length ? [...byDay].map(([d, es]) => `<div class="day"><span>${dayLabel(d)}</span><span class="num">${money(sum(es.map(e => e.amount)), 2)}</span></div>${es.map(itemHtml).join('')}`).join('')
          : `<div class="empty">No hay gastos en ${monthLabel(state.month)}.<br><br><a href="#/cargar">Cargar uno</a></div>`}`;
      view.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f ? +b.dataset.f : null; draw(); });
      view.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => { pay = b.dataset.pay || null; draw(); });
      view.querySelectorAll('[data-who]').forEach(b => b.onclick = () => { who = b.dataset.who || null; draw(); });
      view.querySelectorAll('.item').forEach(b => b.onclick = () => editExpense(list.find(x => x.id === +b.dataset.id), route));
    };
    draw();
  },

  async resumen(view) {
    const s = await api('/api/summary');
    const draw = () => {
      destroyCharts();
      const pts = points(s);
      view.innerHTML = `<div class="card filters" id="filters"></div><div id="body"></div>`;
      filtersBar(view.querySelector('#filters'), s, () => route());
      S = s;
      (state.filters.mode === 'año' ? yearView : monthView)(view.querySelector('#body'), pts);
    };
    draw();
  },

  async servicios(view) {
    view.innerHTML = '<iframe class="services" src="/servicios.html" title="Servicios"></iframe>';
  },

  async ajustes(view, sub) {
    const dev = sub === 'dev';
    const draw = () => {
      const appTab = `
        <div class="card row">${state.me.picture ? `<img src="${esc(state.me.picture)}" width="40" height="40" style="border-radius:50%" alt="" referrerpolicy="no-referrer">` : '<span style="font-size:30px">🙂</span>'}
          <div class="grow"><b>${esc(state.me.name)}</b><div class="small mute">${esc(state.me.email)}</div></div>
          <button class="link" id="logout">Salir</button></div>
        <div class="card" id="push"></div>
        <div class="card"><h2>Gastos que se repiten</h2><div id="recurring"><div class="small mute">Cargando…</div></div></div>
        <div class="card"><div class="row" style="margin-bottom:6px"><h2 class="grow" style="margin:0">Categorías</h2>
          <button class="link" id="newcat">+ Nueva</button></div>
          ${categoryItems()}</div>`;
      const devTab = `
        <div class="card"><h2>💡 Ideas para la app</h2>
          <div class="small mute" style="margin:-4px 0 10px">Lo que se les ocurra mejorar o agregar. Una por renglón; se tilda cuando ya está hecha.</div>
          <form class="additem" id="idea-add"><textarea class="in" id="idea-text" rows="1" maxlength="4000" placeholder="Una idea por renglón"></textarea>
            <button class="btn">Anotar</button></form>
          <div id="ideas"><div class="small mute">Cargando…</div></div></div>
        ${state.whatsNew?.length ? `<div class="card"><h2>Novedades</h2>${state.whatsNew.map(w => `<div class="small" style="margin-top:8px">
          <b>v${esc(w.version)}</b>${w.version === state.version ? ' <span class="mute">(la que tenés)</span>' : ''}
          <ul style="margin:4px 0 0;padding-left:18px">${w.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul></div>`).join('')}</div>` : ''}`;
      view.innerHTML = `
        <div class="seg settabs"><a href="#/ajustes" class="${dev ? '' : 'on'}">⚙️ Configuración</a><a href="#/ajustes/dev" class="${dev ? 'on' : ''}">🛠️ Developer</a></div>
        ${dev ? devTab : appTab}
        <p class="small mute" style="text-align:center">Casa · ${state.users.map(u => esc(u.name)).join(' y ')}</p>
        ${state.version ? `<p class="mute" style="text-align:center;font-size:11px;opacity:.6;margin-top:-8px">v${esc(state.version)}</p>` : ''}`;
      if (dev) { drawIdeas(view.querySelector('#ideas'), view.querySelector('#idea-add')); return; }
      view.querySelector('#logout').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }); state.me = null; location.hash = ''; renderLogin(); };
      view.querySelector('#newcat').onclick = () => editCategory(null, draw);
      view.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => editCategory(state.categories.find(c => c.id === +b.dataset.cat), draw));
      drawRecurring(view.querySelector('#recurring'));
      drawPush(view.querySelector('#push'));
    };
    draw();
  },
};

/* ---------- boot ---------- */
/* Chart look: Inter, slate text, hairline grid, rounded bars, round legend markers */
Object.assign(Chart.defaults, { color: '#64748b', borderColor: '#f1f5f9' });
Chart.defaults.font.family = '"Inter", system-ui, sans-serif';
Chart.defaults.font.size = 12;
Chart.defaults.elements.bar.borderRadius = 4;
Chart.defaults.plugins.legend.labels.usePointStyle = true;
Chart.defaults.plugins.legend.labels.pointStyle = 'circle';
Chart.defaults.plugins.tooltip.backgroundColor = '#0f172a';
Chart.defaults.plugins.tooltip.padding = 10;
Chart.defaults.plugins.tooltip.cornerRadius = 8;

async function boot() {
  try { state.me ??= await api('/api/me'); }
  catch { return; }
  [state.users, state.categories, { version: state.version, whatsNew: state.whatsNew }] = await Promise.all([api('/api/users'), api('/api/categories'), api('/api/config')]);
  route();
}
window.addEventListener('hashchange', route);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
boot();
