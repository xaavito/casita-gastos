/* Accepts "12.500,50", "12500,5", "12500.50" and "12.500" */
export function parseAmount(s) {
  s = String(s).trim().replace(/[$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/* Keyword → emoji for a new category; the first match wins, so specific words go before generic ones */
const EMOJI_WORDS = [
  [/colegio|escuela|jardin de|kinder|utiles/, '🎒'],
  [/panad|factura|medialuna/, '🥖'], [/dietet|cereal|semilla|granola/, '🌾'], [/jard|planta|vivero|pasto/, '🌱'],
  [/verdu|fruta/, '🥬'], [/carni|carne|pollo/, '🥩'], [/pesc|pescad/, '🐟'], [/fiambr|queso/, '🧀'], [/super|almac|chino/, '🛒'],
  [/cafe/, '☕'], [/bebid|vino|cerve|birra|alcohol/, '🍷'], [/comida|deliver|restau|resto|pizza/, '🍕'], [/helad/, '🍦'],
  [/nafta|combust|auto|coche|peaje|estacion/, '🚙'], [/transp|colectivo|tren|uber|taxi|sube/, '🚌'], [/viaj|vacacion|hotel|vuelo/, '✈️'],
  [/mascot|perro|gato|veterin/, '🐶'], [/salud|farma|medic|remed|obra social|prepaga|dentist/, '💊'],
  [/gimnas|gym|deport|club|futbol/, '🏋️'], [/jugue/, '🧸'], [/bebe|pañal/, '🍼'],
  [/ropa|zapat|indument/, '👕'], [/peluq|barber|belleza|cosmet|perfum/, '💇'], [/regalo|cumple/, '🎁'], [/libro|libre/, '📚'],
  [/limpi/, '🧽'], [/ferret|arreglo|herram|plomer|electric/, '🔧'], [/mueble|deco/, '🛋️'], [/casa|hogar|alquiler|expensa/, '🏠'],
  [/internet|celu|telefon|streaming|netflix|spotify/, '📶'], [/luz|energ/, '💡'], [/\bgas\b/, '🔥'], [/agua/, '💧'],
  [/impuest|abl|patente|arba|afip|monotrib/, '🧾'], [/seguro/, '🛡️'], [/banco|tarjeta|comision|interes/, '💳'],
  [/ahorro|inversion|dolar/, '💰'], [/salida|cine|teatro|recital|\bbar\b/, '🎟️'], [/tecno|compu|electron/, '💻'], [/donac/, '🤝'],
];

export function guessEmoji(name) {
  const s = String(name ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  return EMOJI_WORDS.find(([re]) => re.test(s))?.[1] ?? '🏷️';
}
