// Web Push (RFC 8291 aes128gcm) + VAPID (RFC 8292) in plain WebCrypto.
// No npm dependencies: Cloudflare Pages Functions bundle this file as-is.

const enc = new TextEncoder();
const b64u = buf => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = str => {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const HKDF = async (ikm, salt, info, len) => {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8);
  return new Uint8Array(bits);
};

// subscription: { endpoint, keys: { p256dh, auth } }
export async function encryptPayload(subscription, payload) {
  const uaPublic = unb64u(subscription.keys.p256dh);
  const authSecret = unb64u(subscription.keys.auth);
  const asKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));

  const keyInfo = new Uint8Array([...enc.encode('WebPush: info\u0000'), ...uaPublic, ...asPublic]);
  const ikm = await HKDF(ecdh, authSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await HKDF(ikm, salt, enc.encode('Content-Encoding: aes128gcm\u0000'), 16);
  const nonce = await HKDF(ikm, salt, enc.encode('Content-Encoding: nonce\u0000'), 12);

  const body = typeof payload === 'string' ? enc.encode(payload) : new Uint8Array(payload);
  const plain = new Uint8Array(body.length + 1);
  plain.set(body, 0);
  plain[body.length] = 2; // last-record delimiter

  const ckey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, ckey, plain));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  const out = new Uint8Array(16 + 4 + 1 + asPublic.length + ct.length);
  out.set(salt, 0);
  out.set(rs, 16);
  out[20] = asPublic.length;
  out.set(asPublic, 21);
  out.set(ct, 21 + asPublic.length);
  return out;
}

// VAPID: returns the Authorization header value for one endpoint
export async function vapidHeader(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const signingInput = header + '.' + claims;
  const priv = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, enc.encode(signingInput)));
  return 'vapid t=' + signingInput + '.' + b64u(sig) + ', k=' + keys.publicKey;
}

export async function newVapidKeys(subject) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const publicKey = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { privateJwk, publicKey, subject };
}

// send one push; returns { ok, status } — 404/410 means the subscription is dead
export async function sendPush(subscription, payload, keys, subject, ttl = 86400) {
  const body = await encryptPayload(subscription, payload);
  const auth = await vapidHeader(subscription.endpoint, keys, subject);
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      authorization: auth,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttl),
      urgency: 'normal'
    },
    body
  });
  return { ok: res.ok, status: res.status };
}

// Rich payloads: image + action button where the platform supports them.
// Every field here is optional and unknown fields are ignored by browsers that
// do not understand them, so a plain title+body still arrives everywhere.
export const richPayload = (o) => {
  const p = { title: String(o.title || '').slice(0, 80), body: String(o.body || '').slice(0, 180), url: String(o.url || '/').slice(0, 300), tag: o.tag };
  if (o.image) p.image = String(o.image).slice(0, 500);
  if (o.btn && o.url) p.actions = [{ action: 'open', title: String(o.btn).slice(0, 30) }];
  return p;
};
