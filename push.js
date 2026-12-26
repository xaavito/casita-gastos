/* Web Push without dependencies: VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291) */
import { createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, createCipheriv } from 'node:crypto';

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(s, 'base64url');

/* The VAPID key pair is made once and kept in the settings table */
function vapidKeys(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'vapid'").get();
  if (row) return JSON.parse(row.value);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(jwk));
  return jwk;
}

export function encrypt(payload, p256dh, auth) {
  const uaPublic = fromB64u(p256dh), authSecret = fromB64u(auth);
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export function createPush(db, { contact = 'https://github.com/xaavito/casita-gastos', fetchImpl = fetch, log = console } = {}) {
  const jwk = vapidKeys(db);
  const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])); /* uncompressed P-256 point */

  function vapidHeader(endpoint) {
    const enc = o => b64u(JSON.stringify(o));
    const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })}`;
    const sig = sign('sha256', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`;
  }

  async function send(sub, message) {
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      headers: { authorization: vapidHeader(sub.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '14400', urgency: 'normal' },
      body: encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
    });
    const who = `${sub.email} via ${new URL(sub.endpoint).host}`;
    /* gone: the phone unsubscribed or the app was uninstalled */
    if (res.status === 404 || res.status === 410) {
      db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(sub.endpoint);
      log.warn(`push ${res.status} ${who}: subscription gone, removed`);
    } else if (!res.ok) {
      /* Apple and Google say why in the body, e.g. {"reason":"BadJwtToken"} */
      const reason = (await res.text().catch(() => '')).slice(0, 300);
      log.warn(`push ${res.status} ${who}: ${reason || res.statusText}`);
    } else log.log(`push ${res.status} ${who}`);
    return res.status;
  }

  const sendTo = async (subs, message) => {
    log.log(`push "${message.title}" to ${subs.length} device(s)`);
    return Promise.all(subs.map(s => send(s, message).catch(e => {
      log.warn(`push failed ${s.email} via ${new URL(s.endpoint).host}: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}`);
    })));
  };
  return {
    publicKey,
    subscribe(email, s) {
      if (!s || typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return false;
      db.prepare(`INSERT INTO push_subs (endpoint, email, p256dh, auth) VALUES (?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth`).run(s.endpoint, email, s.keys.p256dh, s.keys.auth);
      log.log(`push subscribed ${email} via ${new URL(s.endpoint).host}`);
      return true;
    },
    unsubscribe: endpoint => {
      const { changes } = db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(String(endpoint ?? ''));
      if (changes) log.log(`push unsubscribed a device via ${new URL(endpoint).host}`);
    },
    toUser: (email, message) => sendTo(db.prepare('SELECT * FROM push_subs WHERE email = ?').all(email), message),
    toAll: message => sendTo(db.prepare('SELECT * FROM push_subs').all(), message),
  };
}

/* What is left on both lists, as one notification; null when there is nothing pending */
export function listsDigest(db) {
  const open = list => db.prepare('SELECT text FROM list_items WHERE list = ? AND done_at IS NULL ORDER BY created_at').all(list).map(r => r.text);
  const compras = open('compras'), tareas = open('tareas');
  if (!compras.length && !tareas.length) return null;
  const line = (emoji, items, what) => items.length ? `${emoji} ${items.length} ${what}: ${items.slice(0, 4).join(', ')}${items.length > 4 ? '…' : ''}` : null;
  return { title: 'Casa · pendientes', body: [line('🛒', compras, 'para comprar'), line('✅', tareas, 'para hacer')].filter(Boolean).join('\n'), url: '/#/listas', tag: 'listas' };
}

/* ms until the next of the given local hours */
export function msUntilNext(hours, now = new Date()) {
  const next = hours.map(h => { const d = new Date(now); d.setHours(h, 0, 0, 0); if (d <= now) d.setDate(d.getDate() + 1); return d; })
    .sort((a, b) => a - b)[0];
  return next - now;
}
