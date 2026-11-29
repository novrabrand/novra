// Payment provider switch. 'demo' = simulated online payments (no real money). Later: 'cashfree'.
const PAYMENT_MODE = 'cashfree'; // 'cashfree' = Cashfree SANDBOX (test) until live keys are added; keys live in KV sec:cf (admin-only write, never returned)
const CF_BASE = 'https://sandbox.cashfree.com/pg';
const cfCfg = async (env, kv) => { if (env.CASHFREE_APP_ID && env.CASHFREE_SECRET) return { id: env.CASHFREE_APP_ID, secret: env.CASHFREE_SECRET }; try { const v = JSON.parse((await kv.get('sec:cf')) || 'null'); return v && v.id && v.secret ? v : null; } catch (e) { return null; } };
const cfH = c => ({ 'x-client-id': c.id, 'x-client-secret': c.secret, 'x-api-version': '2023-08-01', 'content-type': 'application/json' });
const PAYNAME = { cod: 'Cash on Delivery', online: 'Online (UPI / Card / Net Banking)', upi: 'UPI', card: 'Debit/Credit Card', netbanking: 'Net Banking' };
const PUB = ['site', 'hero', 'categories', 'products', 'marketing'];
const PRIV = ['orders', 'coupons', 'settings'];
const NAMES = PUB.concat(PRIV);
const DEF = { orders: { items: [] }, coupons: { items: [] }, settings: { store_name: 'Nøvra', email: '', phone: '', whatsapp: '', address: '', currency: 'Rs' } };
const enc = new TextEncoder();
// ---- D1 (SQL) for inventory: atomic stock changes. CHECK(qty>=0) makes an oversell fail the whole batch. ----
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS inv(k TEXT PRIMARY KEY, product TEXT, colour TEXT, size TEXT, qty INTEGER NOT NULL CHECK(qty>=0), damaged INTEGER NOT NULL DEFAULT 0 CHECK(damaged>=0), updated TEXT)',
  'CREATE TABLE IF NOT EXISTS inv_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, k TEXT, product TEXT, colour TEXT, size TEXT, delta INTEGER, bal INTEGER, kind TEXT, ref TEXT, note TEXT, who TEXT)',
  'CREATE TABLE IF NOT EXISTS returns(id TEXT PRIMARY KEY, ts TEXT, order_id TEXT, cid TEXT, customer TEXT, phone TEXT, kind TEXT, items TEXT, reason TEXT, details TEXT, status TEXT, refund TEXT, note TEXT, restocked INTEGER DEFAULT 0, updated TEXT)',
  'CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY, ts TEXT, cid TEXT, customer TEXT, phone TEXT, email TEXT, subject TEXT, message TEXT, status TEXT, reply TEXT, updated TEXT)',
  'CREATE TABLE IF NOT EXISTS cnotif(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cid TEXT, text TEXT, seen INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS notif(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, type TEXT, text TEXT, ref TEXT, seen INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, cid TEXT, created INTEGER, status TEXT, ver INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL)'
];
let dbReady = false;
const getDb = async env => { if (!env.DB) return null; if (!dbReady) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); dbReady = true; } return env.DB; };
const nowS = () => new Date(Date.now() + 19800000).toISOString().slice(0, 16).replace('T', ' ');
const ik = (p, c, s) => p + '\u0001' + c + '\u0001' + s;
const logSt = (db, k, delta, kind, ref, note, who) => db.prepare("INSERT INTO inv_log(ts,k,product,colour,size,delta,bal,kind,ref,note,who) SELECT ?1,k,product,colour,size,?3,qty,?4,?5,?6,?7 FROM inv WHERE k=?2").bind(nowS(), k, delta, kind, ref || '', note || '', who || '');
const notify = async (db, type, text, ref) => { try { await db.prepare('INSERT INTO notif(ts,type,text,ref) VALUES(?1,?2,?3,?4)').bind(nowS(), type, text, ref || '').run(); } catch (e) {} };
const cnotify = async (db, cid, text) => { if (!cid) return; try { await db.prepare('INSERT INTO cnotif(ts,cid,text) VALUES(?1,?2,?3)').bind(nowS(), cid, text).run(); } catch (e) {} };
const stockAlerts = async (db, kv, keys) => {
  let th = 5; try { const s = JSON.parse((await kv.get('c:settings')) || '{}'); if (Number(s.low_stock) > 0) th = Number(s.low_stock); } catch (e) {}
  for (const k of keys) { const r = await db.prepare('SELECT product,colour,size,qty FROM inv WHERE k=?1').bind(k).first(); if (!r) continue; const nm = r.product + ' (' + r.colour + ', ' + r.size + ')';
    if (r.qty === 0) await notify(db, 'out', nm + ' is out of stock', k); else if (r.qty <= th) await notify(db, 'low', nm + ': only ' + r.qty + ' left', k); }
};
const esc2 = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const invoiceHtml = (o, st) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice ${esc2(o.id)}</title><style>body{font:15px/1.5 Helvetica,Arial,sans-serif;color:#111;max-width:760px;margin:30px auto;padding:0 20px}h1{font-weight:300;letter-spacing:.2em;margin:0}table{width:100%;border-collapse:collapse;margin:18px 0}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}.m{color:#666;font-size:13px}button{padding:10px 18px;background:#111;color:#fff;border:0;border-radius:8px;margin-bottom:16px;cursor:pointer}@media print{button{display:none}}</style><button onclick="print()">Print / Save as PDF</button><h1>N\u00d8VRA</h1><p class="m">${esc2(st.store_name || 'N\u00f8vra')}${st.address ? '<br>' + esc2(st.address) : ''}${st.phone ? '<br>' + esc2(st.phone) : ''}${st.gstin ? '<br>GSTIN ' + esc2(st.gstin) : ''}</p><h2>Invoice ${esc2(o.id)}</h2><p>Date: ${esc2(o.date)}<br>Status: ${esc2(o.status)}<br>Payment: ${esc2(o.payment)}${o.tracking ? '<br>Tracking: ' + esc2(o.courier || '') + ' ' + esc2(o.tracking) : ''}</p><p><b>Bill to / Ship to</b><br>${esc2(o.customer)}<br>${esc2(o.address).replace(/\n/g, '<br>')}</p><table><tr><th>Item</th><th>Size / colour</th><th class="r">Qty</th><th class="r">Price</th></tr>${(o.lines && o.lines.length ? o.lines : String(o.items || '').split('\n').map(x => ({ product: x, qty: '', price: '' }))).map(l => `<tr><td>${esc2(l.product)}</td><td>${esc2(l.size || '')} ${esc2(l.color || '')}</td><td class="r">${esc2(l.qty)}</td><td class="r">${l.price !== '' ? 'Rs ' + l.price * l.qty : ''}</td></tr>`).join('')}${Number(o.shipping) ? `<tr><td colspan="3" class="r">Shipping</td><td class="r">Rs ${Number(o.shipping)}</td></tr>` : ''}<tr><td colspan="3" class="r"><b>Total</b></td><td class="r"><b>Rs ${Number(o.total || 0) + Number(o.shipping || 0)}</b></td></tr></table>${/^DEMO/.test(o.payment || '') ? '<p class="m"><b>DEMO order.</b> No real payment was made. This is not a tax invoice.</p>' : '<p class="m">Thank you for shopping with us.</p>'}`;
const seedFrom = async (db, products) => { const st = [];
  for (const x of products || []) for (const [key, val] of Object.entries(x.stock || {})) { if (val === '' || val === null || val === undefined || isNaN(Number(val))) continue; const [c, s] = key.split('|'); const k = ik(x.name, c, s || '');
    st.push(db.prepare('INSERT OR IGNORE INTO inv(k,product,colour,size,qty,updated) VALUES(?1,?2,?3,?4,?5,?6)').bind(k, x.name, c, s || '', Math.max(0, parseInt(val) || 0), nowS()));
    st.push(db.prepare("INSERT INTO inv_log(ts,k,product,colour,size,delta,bal,kind,ref,note,who) SELECT ?1,k,product,colour,size,qty,qty,'opening','','Opening stock','admin' FROM inv WHERE k=?2 AND NOT EXISTS (SELECT 1 FROM inv_log WHERE k=?2)").bind(nowS(), k)); }
  if (st.length) await db.batch(st); };
let seeded = false;
const ensureSeed = async (db, kv) => { if (seeded) return; const raw = await kv.get('c:products'); if (raw) { const pr = JSON.parse(raw); if ((pr.products || []).some(x => x.stock && Object.keys(x.stock).length)) { await seedFrom(db, pr.products); for (const x of pr.products) delete x.stock; await kv.put('c:products', JSON.stringify(pr)); } } seeded = true; };
const restock = async (db, lines, ref, kind, note) => { const st = []; for (const l of lines) { const k = ik(l.product, l.color, l.size); st.push(db.prepare('UPDATE inv SET qty=qty+?2, updated=?3 WHERE k=?1').bind(k, l.qty, nowS())); st.push(logSt(db, k, l.qty, kind, ref, note, 'admin')); } if (st.length) await db.batch(st); };

// ---- Orders live in D1. Every status change is a compare-and-swap on `ver`, so two clicks (or customer cancel vs admin update) can never both win. ----
const STATUSES = ['Pending Confirmation', 'Confirmed', 'Declined', 'Packing', 'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled'];
const LEGACY = { New: 'Pending Confirmation', Paid: 'Confirmed' };
const NEXT = { Confirmed: 'Packing', Packing: 'Shipped', Shipped: 'Out for Delivery', 'Out for Delivery': 'Delivered' };
const DECLINE_REASONS = ['Out of Stock', 'Invalid Address', 'Payment Issue', 'Customer Request', 'Other'];
const CANCEL_MS = 3600000;
const oMs = o => o.created_ms || ((parseInt(String(o.id).slice(2, 10), 36) || 0) + 0);
const ppSave = async (kv, id, pp) => { await kv.put('pp:' + id, JSON.stringify(pp), { expirationTtl: 86400 }); const ix = JSON.parse((await kv.get('pp:idx')) || '[]').filter(x => x.id !== id); ix.push({ id, t: pp.t }); await kv.put('pp:idx', JSON.stringify(ix.slice(-200))); };
const ppDrop = async (kv, id) => { await kv.delete('pp:' + id); const ix = JSON.parse((await kv.get('pp:idx')) || '[]').filter(x => x.id !== id); await kv.put('pp:idx', JSON.stringify(ix)); };
// Online payment: the order only exists in the orders table once Cashfree says PAID (checked server to server). Stock is held meanwhile and released if unpaid.
const finalizePaid = async (env, kv, id) => {
  const raw = await kv.get('pp:' + id); if (!raw) return { gone: true };
  const pp = JSON.parse(raw); const c = await cfCfg(env, kv); if (!c) return { paid: false, status: 'NOT_CONFIGURED' };
  let o; try { o = await (await fetch(CF_BASE + '/orders/' + encodeURIComponent(id), { headers: cfH(c) })).json(); } catch (e) { return { paid: false, status: 'UNKNOWN' }; }
  if (o.order_status !== 'PAID') return { paid: false, status: o.order_status || 'UNKNOWN' };
  const db = await getDb(env); await ordMigrate(db, kv);
  const rec = pp.rec; rec.pay_ref = id; rec.paid_at = nowSec(); rec.history.push({ ts: nowSec(), at: Date.now(), status: 'Pending Confirmation', by: 'payment verified' });
  const r = await db.prepare('INSERT OR IGNORE INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, rec.cid, rec.created_ms, rec.status, JSON.stringify(rec)).run();
  await ppDrop(kv, id);
  if (r && r.meta && r.meta.changes) await notify(db, 'order', 'New order ' + id + ' from ' + rec.customer + ' (Rs ' + rec.total + ', ONLINE TEST payment)', id);
  return { paid: true, rec };
};
const sweepPP = async (env, kv) => {
  try { const ix = JSON.parse((await kv.get('pp:idx')) || '[]'); const old = ix.filter(x => Date.now() - x.t > 35 * 60000); if (!old.length) return; const db = await getDb(env);
    for (const x of old.slice(0, 5)) { const f = await finalizePaid(env, kv, x.id); if (f.paid || f.gone) { if (f.gone) await ppDrop(kv, x.id); continue; } if (f.status === 'UNKNOWN' || f.status === 'NOT_CONFIGURED') continue; const raw = await kv.get('pp:' + x.id); if (!raw) continue; const pp = JSON.parse(raw); await restock(db, pp.olines, x.id, 'cancel', 'Online payment not completed'); await ppDrop(kv, x.id); } } catch (e) {}
};
const nowSec = () => new Date(Date.now() + 19800000).toISOString().slice(0, 19).replace('T', ' ');
const ordMigrate = async (db, kv) => {
  if (await kv.get('orders_migrated')) return;
  const od = JSON.parse((await kv.get('c:orders')) || '{"items":[]}'); const st = [];
  for (const o of od.items || []) { if (!o.id) continue; const legacy = o.status; o.status = LEGACY[legacy] || (STATUSES.includes(legacy) ? legacy : 'Pending Confirmation'); if (legacy !== o.status) o.legacy_status = legacy; o.created_ms = o.created_ms || oMs(o); o.history = Array.isArray(o.history) ? o.history : [];
    if (!o.history.length) o.history.push({ ts: o.date || nowS(), status: o.status });
    st.push(db.prepare('INSERT OR IGNORE INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(o.id, o.cid || '', o.created_ms, o.status, JSON.stringify(o))); }
  for (let i = 0; i < st.length; i += 40) await db.batch(st.slice(i, i + 40));
  await kv.put('orders_migrated', nowSec());
};
const ordRow = r => { const o = JSON.parse(r.json); o._v = r.ver; o.status = r.status; return o; };
const ordList = async (env, kv) => { const db = await getDb(env); if (!db) return { items: JSON.parse((await kv.get('c:orders')) || '{"items":[]}').items || [] }; await ordMigrate(db, kv); const rows = (await db.prepare('SELECT json,ver,status FROM orders ORDER BY created DESC').all()).results || []; return { items: rows.map(ordRow) }; };
const ordGet = async (db, id) => { const r = await db.prepare('SELECT json,ver,status FROM orders WHERE id=?1').bind(id).first(); return r ? ordRow(r) : null; };
const ordCas = async (db, o, ver) => { const v = o._v; delete o._v; const res = await db.prepare('UPDATE orders SET status=?3, ver=ver+1, json=?4 WHERE id=?1 AND ver=?2').bind(o.id, ver, o.status, JSON.stringify(o)).run(); o._v = v; return !!(res.meta && res.meta.changes); };
// mutate(o) returns an error string to stop, or null after changing o. Retries when someone else changed the order first.
const ordTx = async (env, kv, id, mutate) => {
  const db = await getDb(env); if (!db) return { error: 'Database not connected', code: 500 }; await ordMigrate(db, kv);
  for (let i = 0; i < 4; i++) { const o = await ordGet(db, id); if (!o) return { error: 'Order not found', code: 404 }; const ver = o._v; const before = o.status; const err = mutate(o); if (err) return { error: err, code: 409 };
    if (await ordCas(db, o, ver)) { o._v = ver + 1; return { ok: true, order: o, before }; } }
  return { error: 'Order was just updated by someone else. Please refresh and try again.', code: 409 };
};
const ordFinish = async (db, o, before, ref, who, note) => {
  if (['Declined', 'Cancelled'].includes(o.status) && !['Declined', 'Cancelled'].includes(before) && Array.isArray(o.lines) && o.lines.length && !o.restocked) {
    try { await restock(db, o.lines, o.id, 'cancel', note || ('Order ' + o.status.toLowerCase())); const x = await ordGet(db, o.id); if (x) { const v = x._v; x.restocked = true; await ordCas(db, x, v); } } catch (e) {} }
  if (o.cid) await cnotify(db, o.cid, o.status === 'Declined' ? 'Order ' + o.id + ' was declined: ' + (o.decline_reason || '') : 'Order ' + o.id + ' is now ' + o.status);
};
const ordPublic = (o, prods, now) => { const first = (o.lines && o.lines[0]) || {}; const pr = (prods || []).find(x => x.name === first.product); const t = oMs(o); const left = Math.max(0, t + CANCEL_MS - now); const can = ['Pending Confirmation', 'Confirmed'].includes(o.status) && left > 0;
  return { id: o.id, date: o.date, created_ms: t, items: o.items, lines: (o.lines || []).map(l => ({ product: l.product, size: l.size, qty: l.qty, price: l.price })), image: pr && pr.image || '', total: o.total, shipping: o.shipping, status: o.status, decline_reason: o.decline_reason || '', cancel_reason: o.cancel_reason || '', payment: o.payment, address: o.address, courier: o.courier, tracking: o.tracking, tracking_url: o.tracking_url, history: (o.history || []).map(h => ({ ts: h.ts, at: h.at, status: h.status, by: h.by === 'customer' ? 'You' : h.by ? 'Nøvra' : '', reason: h.reason })), server_now: now, can_cancel: can, cancel_left_ms: can ? left : 0 }; };

const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...h } });

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = await crypto.subtle.sign('HMAC', k, enc.encode(msg));
  return [...new Uint8Array(s)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function same(a, b) {
  const x = await hmac('cmp', a), y = await hmac('cmp', b);
  return x === y;
}
async function isAuthed(req, env) {
  const m = /(?:^|;\s*)nv=([^;]+)/.exec(req.headers.get('cookie') || '');
  if (!m || !env.ADMIN_PASSWORD) return false;
  const [ts, sig] = m[1].split('.');
  if (!ts || !sig || Date.now() - Number(ts) > 30 * 864e5) return false;
  return await same(sig, await hmac(env.ADMIN_PASSWORD + '|' + env.ADMIN_USER, 'session|' + ts));
}


const hex = a => [...new Uint8Array(a)].map(b => b.toString(16).padStart(2, '0')).join('');
async function pbk(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, k, 256));
}
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const cln = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
async function custFrom(req, kv) {
  const m = /(?:^|;\s*)nvc=([a-f0-9]{48})/.exec(req.headers.get('cookie') || '');
  if (!m || !kv) return null;
  const em = await kv.get('s:' + m[1]);
  if (!em) return null;
  const u = await kv.get('u:' + em);
  return u ? JSON.parse(u) : null;
}
const cleanAd = a => ({ name: cln(a.name, 80), phone: cln(a.phone, 20).replace(/[^0-9+]/g, ''), alt: cln(a.alt, 20).replace(/[^0-9+]/g, ''), pin: cln(a.pin, 10).replace(/\D/g, ''), house: cln(a.house, 100), street: cln(a.street, 120), area: cln(a.area, 120), landmark: cln(a.landmark, 100), city: cln(a.city, 60), district: cln(a.district, 60), state: cln(a.state, 60), type: ['Home', 'Work', 'Other'].includes(a.type) ? a.type : 'Home' });
const fmtAd = a => [a.house, a.street, a.area].filter(Boolean).join(', ') + (a.landmark ? ', Near ' + a.landmark : '') + ', ' + a.city + ', ' + a.state + ' - ' + a.pin;
const NOMAIL = '@phone.novra';
const pubU = u => ({ id: u.id, name: u.name, email: u.contact !== undefined ? u.contact : (String(u.email).endsWith(NOMAIL) ? '' : u.email), photo: u.photo || 0, phone: u.phone, addresses: u.addresses || [], wish: u.wish || [], created: u.created, verified: !!(u.verified || u.otpv) });
// OTP provider switch. 'demo' = code is returned to the browser and shown on screen (NO SMS is sent, NOT secure).
// Later: 'sms' / 'email' provider that sends the code and never returns it.
const OTP_MODE = 'demo'; // 'demo' | 'email' (email needs env.RESEND_API_KEY and env.MAIL_FROM, a sender on a domain verified in Resend)
const sendMail = async (env, to, code) => { const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: 'Your verification code', text: 'Your code is ' + code + '. It expires in 5 minutes. If you did not ask for it, ignore this email.' }) }); return r.ok; };
const OTP_DEMO_ACCOUNT_ACCESS = true; // while demo: OTP login / forgot password work for anyone who knows a phone number. Set false before launch if no real OTP provider.
const otpOk = async (kv, purpose, ph, code) => { const k = 'o:' + purpose + ':' + ph; const raw = await kv.get(k); if (!raw) return false; const o = JSON.parse(raw); if (o.t >= 5) { await kv.delete(k); return false; } if (o.h !== (await sha(String(code || '') + ':' + ph + ':' + purpose))) { o.t++; await kv.put(k, JSON.stringify(o), { expirationTtl: 300 }); return false; } await kv.delete(k); return true; };
const sha = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

export async function onRequest({ request, env, params }) {
  const p = (params.path || []);
  const method = request.method;
  const kv = env.NOVRA_KV;
  try {
    // public: content
    if (p[0] === 'c' && method === 'GET' && PUB.includes(p[1])) {
      let v = kv ? await kv.get('c:' + p[1]) : null;
      if (p[1] === 'products') {
        const db = await getDb(env);
        if (db) { try {
          await ensureSeed(db, kv); v = await kv.get('c:products');
          if (!v) { const r0 = await env.ASSETS.fetch(new URL('/content/products.json', request.url)); v = await r0.text(); }
          const pr = JSON.parse(v); const rows = (await db.prepare('SELECT product,colour,size,qty FROM inv').all()).results || [];
          for (const x of pr.products || []) { x.stock = x.stock || {}; for (const r of rows) if (r.product === x.name) x.stock[r.colour + '|' + r.size] = r.qty; }
          v = JSON.stringify(pr);
        } catch (e) {} }
      }
      if (v) return new Response(v, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      const r = await env.ASSETS.fetch(new URL('/content/' + p[1] + '.json', request.url));
      return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    // public: images
    if (p[0] === 'img' && method === 'GET' && p[1]) {
      const r = await kv.getWithMetadata('i:' + p[1], 'arrayBuffer');
      if (!r.value) return new Response('Not found', { status: 404 });
      return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg', 'cache-control': 'public, max-age=3600' } });
    }
    if (p[0] === 'cf-webhook' && method === 'POST') {
      const raw = await request.text(); const c = await cfCfg(env, kv); if (!c) return J({ ok: true });
      const ts = request.headers.get('x-webhook-timestamp') || '', sig = request.headers.get('x-webhook-signature') || '';
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(c.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ts + raw)))));
      if (mac !== sig) return J({ error: 'bad signature' }, 401);
      let j = {}; try { j = JSON.parse(raw); } catch (e) {} const oid = j.data && j.data.order && j.data.order.order_id;
      if (oid && /^NV[A-Z0-9]+$/.test(oid)) await finalizePaid(env, kv, oid);
      return J({ ok: true });
    }
    if (p[0] === 'cust') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const act = p[1];
      if (act === 'me' && method === 'GET') { const u = await custFrom(request, kv); return J({ user: u ? pubU(u) : null }); }
      if (act === 'logout') {
        const m = /(?:^|;\s*)nvc=([a-f0-9]{48})/.exec(request.headers.get('cookie') || ''); if (m) await kv.delete('s:' + m[1]);
        return J({ ok: true }, 200, { 'set-cookie': 'nvc=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
      }
      const sess = async u => { const t = rnd(24); await kv.put('s:' + t, u.email, { expirationTtl: 2592000 }); return { 'set-cookie': 'nvc=' + t + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000' }; };
      if (act === 'signup' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const name = cln(b.name, 80), email0 = cln(b.email, 120).toLowerCase(), email = email0 || ((cln(b.phone, 20).replace(/\D/g, '').slice(-10)) + NOMAIL), ph = cln(b.phone, 20).replace(/\D/g, '').slice(-10), pw = String(b.password || '');
        if (b.website) return J({ ok: true });
        if (name.length < 2) return J({ error: 'Please enter your name' }, 400);
        if (email0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email0)) return J({ error: 'Please enter a valid email or leave it empty' }, 400);
        if (b.terms !== true) return J({ error: 'Please accept the Terms and Privacy Policy' }, 400);
        if (ph.length !== 10) return J({ error: 'Please enter a 10 digit phone number' }, 400);
        if (pw.length < 8 || pw.length > 100) return J({ error: 'Password must be at least 8 characters' }, 400);
        if (!(await otpOk(kv, 'signup', ph, b.otp))) return J({ error: 'Wrong or expired OTP. Please request a new one.' }, 400);
        if (await kv.get('u:' + email)) return J({ error: 'This email already has an account. Please log in.' }, 409);
        if (await kv.get('ph:' + ph)) return J({ error: 'This phone number already has an account. Please log in.' }, 409);
        const salt = rnd(16);
        const u = { id: 'C' + Date.now().toString(36).toUpperCase(), name, email, phone: ph, salt, hash: await pbk(pw, salt), addresses: [], wish: [], otpv: OTP_MODE !== 'demo', terms: new Date().toISOString().slice(0, 10), created: new Date().toISOString().slice(0, 16).replace('T', ' ') };
        await kv.put('u:' + email, JSON.stringify(u)); await kv.put('ph:' + ph, email);
        const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); ix.unshift({ id: u.id, name, email, phone: ph, created: u.created, verified: !!u.otpv });
        await kv.put('idx:cust', JSON.stringify(ix.slice(0, 5000)));
        { const db = await getDb(env); if (db) await notify(db, 'customer', 'New customer: ' + name + ' (' + ph + ')', u.id); }
        return J({ user: pubU(u) }, 200, await sess(u));
      }
      if (act === 'otp' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const ph = cln(b.phone, 20).replace(/\D/g, '').slice(-10); const purpose = ['signup', 'login', 'reset'].includes(b.purpose) ? b.purpose : 'signup';
        if (ph.length !== 10) return J({ error: 'Please enter a 10 digit mobile number' }, 400);
        const rk = 'or:' + ph, n = Number((await kv.get(rk)) || 0); if (n >= 5) return J({ error: 'Too many OTP requests. Please wait 15 minutes.' }, 429);
        await kv.put(rk, String(n + 1), { expirationTtl: 900 });
        if (purpose === 'signup' && (await kv.get('ph:' + ph))) return J({ error: 'This mobile number already has an account. Please log in.' }, 409);
        if (purpose !== 'signup') { if (!OTP_DEMO_ACCOUNT_ACCESS) return J({ error: 'OTP login is not available yet.' }, 503); if (!(await kv.get('ph:' + ph))) return J({ error: 'No account found for this number.' }, 404); }
        const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
        await kv.put('o:' + purpose + ':' + ph, JSON.stringify({ h: await sha(code + ':' + ph + ':' + purpose), t: 0 }), { expirationTtl: 300 });
        if (OTP_MODE === 'email') { const to = purpose === 'signup' ? cln(b.email, 120).toLowerCase() : String(await kv.get('ph:' + ph)); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || to.endsWith(NOMAIL)) return J({ error: 'An email address is needed to send the OTP' }, 400); if (!(await sendMail(env, to, code))) return J({ error: 'Could not send the email. Try again later.' }, 502); return J({ ok: true, sent_to: to.replace(/^(.).*(@.*)$/, '$1***$2') }); }
        return J(OTP_MODE === 'demo' ? { ok: true, demo: true, demo_otp: code } : { ok: true });
      }
      if ((act === 'otplogin' || act === 'reset') && method === 'POST') {
        const b = await request.json().catch(() => ({})); const ph = cln(b.phone, 20).replace(/\D/g, '').slice(-10), purpose = act === 'reset' ? 'reset' : 'login';
        if (!OTP_DEMO_ACCOUNT_ACCESS) return J({ error: 'Not available yet.' }, 503);
        const em = await kv.get('ph:' + ph); if (!em || !(await otpOk(kv, purpose, ph, b.otp))) return J({ error: 'Wrong or expired OTP.' }, 400);
        const u = JSON.parse(await kv.get('u:' + em));
        if (act === 'reset') { const pw = String(b.password || ''); if (pw.length < 8 || pw.length > 100) return J({ error: 'Password must be at least 8 characters' }, 400); u.salt = rnd(16); u.hash = await pbk(pw, u.salt); await kv.put('u:' + em, JSON.stringify(u)); await kv.delete('f:' + em); }
        return J({ user: pubU(u) }, 200, await sess(u));
      }
      if (act === 'login' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        let id = cln(b.id, 120).toLowerCase(); const pw = String(b.password || '');
        if (id && !id.includes('@')) id = (await kv.get('ph:' + id.replace(/\D/g, '').slice(-10))) || '';
        const fk = 'f:' + id; const fails = Number((await kv.get(fk)) || 0);
        if (fails >= 8) return J({ error: 'Too many tries. Please wait 15 minutes.' }, 429);
        const raw = id && (await kv.get('u:' + id)); const u = raw ? JSON.parse(raw) : null;
        if (!u || (await pbk(pw, u.salt)) !== u.hash) { if (id) await kv.put(fk, String(fails + 1), { expirationTtl: 900 }); return J({ error: 'Wrong email/phone or password' }, 401); }
        return J({ user: pubU(u) }, 200, await sess(u));
      }
      const u = await custFrom(request, kv);
      if (!u) return J({ error: 'Please log in', login: true }, 401);
      if (act === 'addresses' && method === 'PUT') {
        const b = await request.json().catch(() => ({}));
        u.addresses = (Array.isArray(b.addresses) ? b.addresses : []).slice(0, 10).map(cleanAd);
        await kv.put('u:' + u.email, JSON.stringify(u));
        return J({ user: pubU(u) });
      }
      if (act === 'profile' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); const nm = cln(b.name, 80); if (nm.length < 2) return J({ error: 'Please enter your name' }, 400);
        const em = cln(b.email, 120).toLowerCase(); if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return J({ error: 'Please enter a valid email or leave it empty' }, 400);
        u.name = nm; u.contact = em; await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
      }
      if (act === 'photo') {
        if (method === 'GET') { const r = await kv.getWithMetadata('pf:' + u.id, 'arrayBuffer'); if (!r.value) return new Response('', { status: 404 }); return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg', 'cache-control': 'private, max-age=60' } }); }
        if (method === 'POST') { const type = request.headers.get('content-type') || ''; if (!/^image\/(jpeg|png|webp)$/.test(type)) return J({ error: 'Please choose a JPG, PNG or WebP image' }, 400); const buf = await request.arrayBuffer(); if (buf.byteLength > 400000) return J({ error: 'Image too big' }, 413);
          await kv.put('pf:' + u.id, buf, { metadata: { type } }); u.photo = Date.now(); await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) }); }
        if (method === 'DELETE') { await kv.delete('pf:' + u.id); u.photo = 0; await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) }); }
      }
      if (act === 'password' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const nw = String(b.new || '');
        if ((await pbk(String(b.old || ''), u.salt)) !== u.hash) return J({ error: 'Your current password is wrong' }, 400);
        if (nw.length < 8 || nw.length > 100) return J({ error: 'New password must be at least 8 characters' }, 400);
        u.salt = rnd(16); u.hash = await pbk(nw, u.salt); await kv.put('u:' + u.email, JSON.stringify(u)); return J({ ok: true });
      }
      if (act === 'deleteaccount' && method === 'POST') {
        const b = await request.json().catch(() => ({})); if ((await pbk(String(b.password || ''), u.salt)) !== u.hash) return J({ error: 'Password is wrong' }, 400);
        await kv.delete('u:' + u.email); await kv.delete('ph:' + u.phone); await kv.delete('pf:' + u.id); await kv.delete('f:' + u.email);
        const ix = JSON.parse((await kv.get('idx:cust')) || '[]').filter(c => c.email !== u.email); await kv.put('idx:cust', JSON.stringify(ix));
        const m = /(?:^|;\s*)nvc=([a-f0-9]{48})/.exec(request.headers.get('cookie') || ''); if (m) await kv.delete('s:' + m[1]);
        const db = await getDb(env); if (db) { await notify(db, 'customer', 'Customer deleted their account: ' + u.name + ' (' + u.phone + '). Past orders are kept for your records.', u.id); await db.prepare('DELETE FROM cnotif WHERE cid=?1').bind(u.id).run(); }
        return J({ ok: true }, 200, { 'set-cookie': 'nvc=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
      }
      if (act === 'cancel' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
        const mine = await ordGet(db, String(b.id || '')); if (!mine || !(mine.cid === u.id || (mine.email && mine.email === u.email))) return J({ error: 'Order not found' }, 404);
        const reason = cln(b.reason, 200); const now = Date.now();
        const res = await ordTx(env, kv, mine.id, o => { if (['Cancelled', 'Declined'].includes(o.status)) return 'This order is already ' + o.status.toLowerCase() + '.'; if (!['Pending Confirmation', 'Confirmed'].includes(o.status)) return 'This order is already ' + o.status + ' and can no longer be cancelled here. Please contact support.'; if (Date.now() - oMs(o) > CANCEL_MS) return 'The 1 hour cancellation window is over. Please contact support.';
          o.status = 'Cancelled'; o.cancel_reason = reason; o.history = (o.history || []).concat({ ts: nowSec(), at: Date.now(), status: 'Cancelled', by: 'customer', reason }); return null; });
        if (res.error) return J({ error: res.error }, res.code);
        await ordFinish(db, res.order, res.before, res.order.id, 'customer', 'Cancelled by customer'); await notify(db, 'order', 'Customer cancelled order ' + res.order.id + (reason ? ' (' + reason + ')' : ''), res.order.id);
        return J({ ok: true });
      }
      if (act === 'returns' || act === 'tickets' || act === 'notifications') {
        const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
        if (act === 'notifications') { if (method === 'POST') { await db.prepare('UPDATE cnotif SET seen=1 WHERE cid=?1').bind(u.id).run(); return J({ ok: true }); } const items = (await db.prepare('SELECT ts,text,seen FROM cnotif WHERE cid=?1 ORDER BY id DESC LIMIT 50').bind(u.id).all()).results || []; return J({ items, unseen: items.filter(x => !x.seen).length }); }
        if (method === 'GET') { const t = act === 'returns' ? 'returns' : 'tickets'; return J({ items: (await db.prepare('SELECT * FROM ' + t + ' WHERE cid=?1 ORDER BY ts DESC LIMIT 50').bind(u.id).all()).results || [] }); }
        if (method === 'POST') {
          const b = await request.json().catch(() => ({})); const id = (act === 'returns' ? 'RT' : 'TK') + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
          if (act === 'tickets') { const sub = cln(b.subject, 100), msg = cln(b.message, 1500); if (sub.length < 3 || msg.length < 5) return J({ error: 'Please write a subject and a message' }, 400);
            const rc = 'tr:' + u.id, n = Number((await kv.get(rc)) || 0); if (n >= 5) return J({ error: 'Too many requests today. Please try again tomorrow.' }, 429); await kv.put(rc, String(n + 1), { expirationTtl: 86400 });
            await db.prepare('INSERT INTO tickets(id,ts,cid,customer,phone,email,subject,message,status,reply,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)').bind(id, nowS(), u.id, u.name, u.phone, u.contact !== undefined ? u.contact : (String(u.email).endsWith(NOMAIL) ? '' : u.email), sub, msg, 'Open', '', nowS()).run();
            await notify(db, 'support', 'New support message from ' + u.name + ': ' + sub, id); return J({ ok: true, id }); }
          const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === b.order_id && (x.cid === u.id || (x.email && x.email === u.email)));
          if (!o) return J({ error: 'Order not found' }, 404); if (o.status !== 'Delivered') return J({ error: 'Return or exchange can be requested after the order is delivered.' }, 400);
          const kind = b.kind === 'exchange' ? 'exchange' : 'return'; const reasons = ['Wrong size', 'Defective or damaged', 'Not as described', 'Changed my mind', 'Other']; const reason = reasons.includes(b.reason) ? b.reason : 'Other';
          const open = await db.prepare("SELECT id FROM returns WHERE order_id=?1 AND status NOT IN ('Rejected','Closed')").bind(o.id).first(); if (open) return J({ error: 'A request for this order is already open (' + open.id + ').' }, 409);
          await db.prepare('INSERT INTO returns(id,ts,order_id,cid,customer,phone,kind,items,reason,details,status,refund,note,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)').bind(id, nowS(), o.id, u.id, o.customer, o.phone, kind, cln(b.items || o.items, 600), reason, cln(b.details, 800), 'Requested', '', '', nowS()).run();
          await notify(db, 'return', 'New ' + kind + ' request ' + id + ' for order ' + o.id + ' (' + reason + ')', id); await cnotify(db, u.id, 'Your ' + kind + ' request ' + id + ' was received'); return J({ ok: true, id });
        }
      }
      if (act === 'wishlist' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); u.wish = (Array.isArray(b.wish) ? b.wish : []).slice(0, 100).map(x => cln(x, 120)); await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
      }
      if (act === 'invoice' && method === 'GET') {
        const id = new URL(request.url).searchParams.get('id') || ''; const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === id && (x.cid === u.id || (x.email && x.email === u.email)));
        if (!o) return new Response('Not found', { status: 404 }); const st = JSON.parse((await kv.get('c:settings')) || '{}');
        return new Response(invoiceHtml(o, st), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      }
      if (act === 'orders' && method === 'GET') {
        const od = await ordList(env, kv); const pv = JSON.parse((await kv.get('c:products')) || '{"products":[]}'); const now = Date.now();
        return J({ orders: (od.items || []).filter(o => o.cid === u.id || (o.email && o.email === u.email)).slice(0, 30).map(o => ordPublic(o, pv.products, now)), server_now: now });
      }
      if (act === 'pay-verify' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const id = String(b.id || '').slice(0, 40);
        const f = await finalizePaid(env, kv, id);
        if (f.paid) { const r = f.rec; if (r.cid !== u.id) return J({ error: 'Not your order' }, 403); return J({ ok: true, paid: true, id, total: r.total, pay: 'online', demo: true, address: String(r.address).split('\n')[1] || '', created_ms: r.created_ms, server_now: Date.now(), status: r.status }); }
        if (f.gone) { const od = await ordList(env, kv); const o = (od.items || []).find(x => x.id === id && x.cid === u.id); if (o) return J({ ok: true, paid: true, id, total: o.total, pay: 'online', demo: true, address: String(o.address).split('\n')[1] || '', created_ms: o.created_ms, server_now: Date.now(), status: o.status }); return J({ ok: false, paid: false, status: 'EXPIRED' }); }
        return J({ ok: false, paid: false, status: f.status });
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'order' && method === 'POST') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const cu = await custFrom(request, kv);
      if (!cu) return J({ error: 'Please log in to place an order', login: true }, 401);
      const b = await request.json().catch(() => ({}));
      const cl = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      if (b.website) return J({ ok: true });
      const ad = cleanAd(b.addr || {});
      if (ad.name.length < 2 || ad.phone.replace(/\D/g, '').length < 10 || ad.pin.length !== 6 || !ad.house || !ad.street || !ad.city || !ad.state) return J({ error: 'Please fill the full delivery address' }, 400);
      const name = ad.name, phone = ad.phone;
      const pay = PAYNAME[b.pay] ? b.pay : 'cod'; const cod = pay === 'cod';
      const online = pay === 'online';
      if (!cod && !online) return J({ error: 'Payment was not completed' }, 402);
      if (online) { await sweepPP(env, kv); if (!(await cfCfg(env, kv))) return J({ error: 'Online payment is not available right now. Please use Cash on Delivery.' }, 503); }
      const list = (Array.isArray(b.items) && b.items.length ? b.items : [{ product: b.product, color: b.color, size: b.size, qty: b.qty }]).slice(0, 10);
      const idem = cl(b.idem, 60);
      if (idem) { const prev = await kv.get('idem:' + idem); if (prev) return J(JSON.parse(prev)); }
      const db = await getDb(env); if (db) await ensureSeed(db, kv);
      const pv = await kv.get('c:products'); const pr = pv ? JSON.parse(pv) : null;
      let total = 0; const lines = [], olines = [], dec = [];
      for (const it of list) {
        const prod = pr && (pr.products || []).find(x => x.name === it.product && x.active !== false);
        if (!prod) return J({ error: 'Product not found' }, 404);
        const qty = Math.max(1, Math.min(10, parseInt(it.qty) || 1));
        const col = String(it.color || ''), sz = String(it.size || '');
        if (db) {
          const r = await db.prepare('SELECT qty FROM inv WHERE k=?1').bind(ik(prod.name, col, sz)).first();
          if (r) { if (r.qty <= 0) return J({ error: prod.name + ': sorry, this colour and size is out of stock.' }, 409); if (qty > r.qty) return J({ error: prod.name + ': only ' + r.qty + ' left in stock.' }, 409); dec.push({ k: ik(prod.name, col, sz), qty }); }
        }
        total += Number(prod.price || 0) * qty;
        lines.push(prod.gender === 'beauty' ? prod.name + ' x' + qty : prod.name + ' x' + qty + ' | size ' + cl(it.size, 20) + ' | colour ' + cl(it.color, 20));
        olines.push({ product: prod.name, color: col, size: sz, qty, price: Number(prod.price || 0) });
      }
      const id = 'NV' + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
      if (db && dec.length) {
        // reservation: stock is taken atomically at order time. CHECK(qty>=0) aborts the whole batch if anyone else took the last unit.
        const st = []; for (const d of dec) { st.push(db.prepare('UPDATE inv SET qty=qty-?2, updated=?3 WHERE k=?1').bind(d.k, d.qty, nowS())); st.push(logSt(db, d.k, -d.qty, 'order', id, 'Customer order', cu.id)); }
        try { await db.batch(st); } catch (e) { return J({ error: 'Sorry, someone just bought the last unit. Please check the stock and try again.' }, 409); }
      }
      if (!db) return J({ error: 'Database not connected' }, 500); await ordMigrate(db, kv);
      const nowMs = Date.now(); const rec = { id, created_ms: nowMs, lines: olines, history: [{ ts: nowSec(), at: nowMs, status: 'Pending Confirmation', by: 'customer' }], shipping: 0, customer: name, phone, email: cu.contact !== undefined ? cu.contact : (String(cu.email).endsWith(NOMAIL) ? '' : cu.email), cid: cu.id, items: lines.join('\n'), address: ad.name + ', ' + ad.phone + (ad.alt ? ' (alt ' + ad.alt + ')' : '') + '\n' + fmtAd(ad) + ' [' + ad.type + ']', total, payment: cod ? 'Cash on Delivery' : 'DEMO - ' + PAYNAME[pay] + ' (simulated, no real money received)', demo: !cod, status: 'Pending Confirmation', date: new Date(nowMs + 19800000).toISOString().slice(0, 16).replace('T', ' ') };
      if (online) {
        rec.payment = 'Online - Cashfree TEST mode (no real money)'; rec.demo = true; rec.test_payment = true;
        const c = await cfCfg(env, kv); let cf;
        try { const phd = phone.replace(/\D/g, '').slice(-10); cf = await (await fetch(CF_BASE + '/orders', { method: 'POST', headers: cfH(c), body: JSON.stringify({ order_id: id, order_amount: total, order_currency: 'INR', customer_details: { customer_id: String(cu.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'cust', customer_phone: phd, customer_name: name }, order_meta: { return_url: new URL('/', request.url).origin + '/?pay=' + id }, order_expiry_time: new Date(Date.now() + 30 * 60000).toISOString() }) })).json(); } catch (e) { cf = {}; }
        if (!cf.payment_session_id) { if (dec.length) await restock(db, olines, id, 'cancel', 'Payment could not start'); return J({ error: 'Could not start the payment. Please try again or use Cash on Delivery.' }, 502); }
        await ppSave(kv, id, { rec, olines, t: nowMs, cid: cu.id, address: fmtAd(ad) });
        return J({ ok: true, awaiting: true, id, total, pay, demo: true, session: cf.payment_session_id, mode: 'sandbox' });
      }
      try { await db.prepare('INSERT INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, cu.id, nowMs, rec.status, JSON.stringify(rec)).run(); } catch (e) { if (dec.length) await restock(db, olines.filter(l => dec.some(d => d.k === ik(l.product, l.color, l.size))), id, 'cancel', 'Order could not be saved'); return J({ error: 'Could not save the order. Please try again.' }, 500); }
      const out = { ok: true, id, total, pay, demo: !cod, address: fmtAd(ad), created_ms: nowMs, server_now: nowMs, status: 'Pending Confirmation' };
      if (idem) await kv.put('idem:' + idem, JSON.stringify(out), { expirationTtl: 900 });
      if (db) { await notify(db, 'order', 'New order ' + id + ' from ' + name + ' (Rs ' + total + ', ' + (cod ? 'COD' : 'DEMO payment') + ')', id); await stockAlerts(db, kv, dec.map(d => d.k)); }
      return J(out);
    }
    if (p[0] === 'login' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const ok = env.ADMIN_PASSWORD && env.ADMIN_USER && await same(String(b.password || ''), env.ADMIN_PASSWORD) && await same(String(b.username || '').trim().toLowerCase(), String(env.ADMIN_USER).toLowerCase());
      if (!ok) { await new Promise(r => setTimeout(r, 800)); return J({ error: 'Wrong username or password' }, 401); }
      const ts = String(Date.now());
      const sig = await hmac(env.ADMIN_PASSWORD + '|' + env.ADMIN_USER, 'session|' + ts);
      return J({ ok: true }, 200, { 'set-cookie': `nv=${ts}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 86400}` });
    }
    if (p[0] === 'logout') return J({ ok: true }, 200, { 'set-cookie': 'nv=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    if (p[0] === 'me') return J({ ok: await isAuthed(request, env) });
    if (!(await isAuthed(request, env))) return J({ error: 'Login needed' }, 401);
    if (p[0] === 'cf-keys') {
      if (method === 'GET') return J({ configured: !!(await cfCfg(env, kv)), mode: 'sandbox' });
      if (method === 'POST') { const b = await request.json().catch(() => ({})); const id = String(b.id || '').trim(), secret = String(b.secret || '').trim(); if (!id || !secret || !id.startsWith('TEST')) return J({ error: 'Only Cashfree TEST keys are accepted here' }, 400); await kv.put('sec:cf', JSON.stringify({ id, secret })); return J({ ok: true }); }
    }
    if (p[0] === 'customers' && !p[1] && method === 'GET') return J({ items: JSON.parse((await kv.get('idx:cust')) || '[]') });
    if (p[0] === 'customers' && p[1] === 'delete' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const em = cln(b.email, 120).toLowerCase();
      const raw = await kv.get('u:' + em); if (!raw) return J({ error: 'No such customer' }, 404);
      const u = JSON.parse(raw); await kv.delete('u:' + em); await kv.delete('ph:' + u.phone);
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]').filter(c => c.email !== em); await kv.put('idx:cust', JSON.stringify(ix));
      return J({ ok: true });
    }
    if (p[0] === 'customers' && p[1] === 'password' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const em = cln(b.email, 120).toLowerCase(); const pw = String(b.password || '');
      const raw = await kv.get('u:' + em); if (!raw) return J({ error: 'No such customer' }, 404); if (pw.length < 8) return J({ error: 'Password must be at least 8 characters' }, 400);
      const u = JSON.parse(raw); u.salt = rnd(16); u.hash = await pbk(pw, u.salt); await kv.put('u:' + em, JSON.stringify(u)); await kv.delete('f:' + em);
      return J({ ok: true });
    }
    if (!kv) return J({ error: 'Storage not connected' }, 500);
    if (p[0] === 'c' && method === 'GET' && p[1] === 'orders') { const od = await ordList(env, kv); return J({ items: od.items, server_now: Date.now() }); }
    if (p[0] === 'order-action' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const id = cln(b.id, 40), act = cln(b.action, 20); const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const reasonIn = cln(b.reason, 40), custom = cln(b.note, 300);
      const stamp = (o, st, extra) => { o.status = st; o.history = (o.history || []).concat(Object.assign({ ts: nowSec(), at: Date.now(), status: st, by: 'admin' }, extra || {})); };
      let res;
      if (act === 'accept') res = await ordTx(env, kv, id, o => { if (o.status !== 'Pending Confirmation') return 'This order is already ' + o.status + '. Nothing to accept.'; stamp(o, 'Confirmed'); return null; });
      else if (act === 'decline') {
        if (!DECLINE_REASONS.includes(reasonIn)) return J({ error: 'Please choose a decline reason.' }, 400); if (reasonIn === 'Other' && custom.length < 3) return J({ error: 'Please write the reason.' }, 400);
        const full = reasonIn === 'Other' ? custom : (custom ? reasonIn + ': ' + custom : reasonIn);
        res = await ordTx(env, kv, id, o => { if (o.status !== 'Pending Confirmation') return 'This order is already ' + o.status + '. It can only be declined while it is waiting for confirmation.'; o.decline_reason = full; stamp(o, 'Declined', { reason: full }); return null; });
      }
      else if (act === 'status') {
        const to = cln(b.status, 30); if (to === 'Cancelled') { if (!reasonIn && !custom) return J({ error: 'Please give a reason for cancelling.' }, 400); }
        res = await ordTx(env, kv, id, o => { if (to === 'Cancelled') { if (!['Confirmed', 'Packing'].includes(o.status)) return 'Only Confirmed or Packing orders can be cancelled by you. This one is ' + o.status + '.'; o.cancel_reason = custom || reasonIn; stamp(o, 'Cancelled', { reason: custom || reasonIn }); return null; }
          if (NEXT[o.status] !== to) return 'This order is ' + o.status + '. The next step is ' + (NEXT[o.status] || 'none') + '.'; stamp(o, to); return null; });
      }
      else if (act === 'delete' && b.confirm === 'DELETE') { const cur = await ordGet(db, id); if (!cur) return J({ error: 'Order not found' }, 404); if (!['Cancelled', 'Declined'].includes(cur.status)) return J({ error: 'Only cancelled or declined orders can be removed.' }, 400); if (Date.now() - oMs(cur) < 180000) return J({ error: 'Too new to remove. Try again in 3 minutes.' }, 400); await db.prepare('DELETE FROM orders WHERE id=?1 AND ver=?2').bind(id, cur._v).run(); return J({ ok: true }); }
      else if (act === 'ship-info') res = await ordTx(env, kv, id, o => { for (const k of ['courier', 'tracking', 'tracking_url', 'dispatch']) if (b[k] !== undefined) o[k] = cln(b[k], 200); if (b.shipping !== undefined) o.shipping = Math.max(0, Number(b.shipping) || 0); return null; });
      else return J({ error: 'Unknown action' }, 400);
      if (res.error) return J({ error: res.error }, res.code);
      if (act !== 'ship-info') await ordFinish(db, res.order, res.before, id, 'admin');
      else if (res.order.cid && res.order.tracking) await cnotify(db, res.order.cid, 'Order ' + id + ' tracking: ' + (res.order.courier || 'courier') + ' ' + res.order.tracking);
      return J({ ok: true, order: res.order });
    }
    if (p[0] === 'c' && method === 'GET' && PRIV.includes(p[1])) {
      const v = await kv.get('c:' + p[1]);
      return v ? new Response(v, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }) : J(DEF[p[1]]);
    }
    if (p[0] === 'c' && method === 'PUT' && NAMES.includes(p[1])) {
      const t = await request.text();
      if (t.length > 900000) return J({ error: 'Too big' }, 413);
      const parsed = JSON.parse(t);
      if (p[1] === 'orders') return J({ error: 'Orders are changed with the order actions (Accept, Decline, status). Please refresh the page.' }, 400);
      if (p[1] === 'products') { const db = await getDb(env); if (db) { try { await seedFrom(db, parsed.products); for (const x of parsed.products || []) delete x.stock; } catch (e) {} } }
      await kv.put('c:' + p[1], JSON.stringify(parsed));
      return J({ ok: true });
    }
    if (p[0] === 'invoice' && method === 'GET') {
      const id = new URL(request.url).searchParams.get('id') || ''; const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === id);
      if (!o) return new Response('Not found', { status: 404 }); return new Response(invoiceHtml(o, JSON.parse((await kv.get('c:settings')) || '{}')), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (p[0] === 'inventory') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500); await ensureSeed(db, kv);
      if (method === 'GET') { const rows = (await db.prepare('SELECT k,product,colour,size,qty,damaged,updated FROM inv').all()).results || []; const log = (await db.prepare('SELECT ts,product,colour,size,delta,bal,kind,ref,note,who FROM inv_log ORDER BY id DESC LIMIT 150').all()).results || [];
        return J({ rows, log }); }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({})); const cl2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
        const product = cl2(b.product, 120), colour = cl2(b.colour, 20), size = cl2(b.size, 20), k = ik(product, colour, size), mode = b.mode, note = cl2(b.note, 200), val = Math.max(0, Math.min(100000, parseInt(b.value) || 0));
        const pv = JSON.parse((await kv.get('c:products')) || '{"products":[]}'); if (!(pv.products || []).some(x => x.name === product)) return J({ error: 'Unknown product' }, 400);
        const cur = await db.prepare('SELECT qty,damaged FROM inv WHERE k=?1').bind(k).first();
        if (mode === 'unlimited') { await db.batch([logSt(db, k, 0, 'unlimited', '', 'Stock tracking turned off', 'admin'), db.prepare('DELETE FROM inv WHERE k=?1').bind(k)]); return J({ ok: true }); }
        if (mode === 'set') { if (cur) { await db.batch([db.prepare('UPDATE inv SET qty=?2, updated=?3 WHERE k=?1').bind(k, val, nowS()), logSt(db, k, val - cur.qty, 'adjust', '', note || 'Manual set', 'admin')]); } else { await db.batch([db.prepare('INSERT INTO inv(k,product,colour,size,qty,updated) VALUES(?1,?2,?3,?4,?5,?6)').bind(k, product, colour, size, val, nowS()), logSt(db, k, val, 'opening', '', note || 'Tracking started', 'admin')]); } await stockAlerts(db, kv, [k]); return J({ ok: true }); }
        if (!cur) return J({ error: 'Stock is not tracked for this item. Set a number first.' }, 400);
        if (mode === 'add') { await db.batch([db.prepare('UPDATE inv SET qty=qty+?2, updated=?3 WHERE k=?1').bind(k, val, nowS()), logSt(db, k, val, 'adjust', '', note || 'Stock added', 'admin')]); return J({ ok: true }); }
        if (mode === 'damage') { if (val > cur.qty) return J({ error: 'Only ' + cur.qty + ' in stock' }, 400); await db.batch([db.prepare('UPDATE inv SET qty=qty-?2, damaged=damaged+?2, updated=?3 WHERE k=?1').bind(k, val, nowS()), logSt(db, k, -val, 'damaged', '', note || 'Marked damaged', 'admin')]); await stockAlerts(db, kv, [k]); return J({ ok: true }); }
        if (mode === 'undamage') { if (val > cur.damaged) return J({ error: 'Only ' + cur.damaged + ' damaged' }, 400); await db.batch([db.prepare('UPDATE inv SET qty=qty+?2, damaged=damaged-?2, updated=?3 WHERE k=?1').bind(k, val, nowS()), logSt(db, k, val, 'restored', '', note || 'Damaged unit passed inspection', 'admin')]); return J({ ok: true }); }
        return J({ error: 'Bad request' }, 400);
      }
    }
    if (p[0] === 'returns' || p[0] === 'tickets') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500); const t = p[0];
      if (method === 'GET') return J({ items: (await db.prepare('SELECT * FROM ' + t + ' ORDER BY ts DESC LIMIT 300').all()).results || [] });
      if (method === 'POST' && p[1] === 'delete') { const b = await request.json().catch(() => ({})); await db.prepare('DELETE FROM ' + t + ' WHERE id=?1').bind(String(b.id || '').slice(0, 30)).run(); return J({ ok: true }); }
      if (method === 'POST' && p[1] === 'update') {
        const b = await request.json().catch(() => ({})); const cl2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
        const r = await db.prepare('SELECT * FROM ' + t + ' WHERE id=?1').bind(cl2(b.id, 30)).first(); if (!r) return J({ error: 'Not found' }, 404);
        if (t === 'tickets') { const reply = cl2(b.reply, 1500), st = ['Open', 'Answered', 'Closed'].includes(b.status) ? b.status : (reply ? 'Answered' : r.status);
          await db.prepare('UPDATE tickets SET reply=?2,status=?3,updated=?4 WHERE id=?1').bind(r.id, reply || r.reply, st, nowS()).run(); if (reply && reply !== r.reply) await cnotify(db, r.cid, 'Support replied to "' + r.subject + '": ' + reply.slice(0, 120)); return J({ ok: true }); }
        const st = ['Requested', 'Approved', 'Rejected', 'Received', 'Closed'].includes(b.status) ? b.status : r.status, rf = ['', 'Pending', 'Refunded', 'Not applicable'].includes(b.refund) ? b.refund : r.refund, note = cl2(b.note, 500);
        let restocked = r.restocked;
        if ((b.action === 'restock' || b.action === 'damaged') && !r.restocked) { const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === r.order_id);
          if (o && Array.isArray(o.lines)) { const lines = o.lines; if (b.action === 'restock') await restock(db, lines, r.id, 'return', 'Return inspected: restocked'); else { const sts = []; for (const l of lines) { const k = ik(l.product, l.color, l.size); sts.push(db.prepare('UPDATE inv SET damaged=damaged+?2, updated=?3 WHERE k=?1').bind(k, l.qty, nowS())); sts.push(logSt(db, k, 0, 'damaged', r.id, 'Return inspected: damaged (' + l.qty + ')', 'admin')); } await db.batch(sts); } restocked = b.action === 'restock' ? 1 : 2; } else return J({ error: 'This order has no item lines to restock. Adjust stock in Inventory.' }, 400); }
        await db.prepare('UPDATE returns SET status=?2,refund=?3,note=?4,restocked=?5,updated=?6 WHERE id=?1').bind(r.id, st, rf, note || r.note, restocked, nowS()).run();
        if (st !== r.status || rf !== r.refund) await cnotify(db, r.cid, 'Your ' + r.kind + ' request ' + r.id + ' is now ' + st + (rf ? ' (refund: ' + rf + ')' : '')); return J({ ok: true });
      }
    }
    if (p[0] === 'customers' && p[1] === 'verify' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const em = cln(b.email, 120).toLowerCase(); const raw = await kv.get('u:' + em); if (!raw) return J({ error: 'No such customer' }, 404);
      const u = JSON.parse(raw); const v = !!b.verified; if (!!u.verified === v) return J({ ok: true, verified: !!(u.verified || u.otpv) });
      u.verified = v; u.vlog = [{ ts: new Date().toISOString().slice(0, 16).replace('T', ' '), action: v ? 'Verified by admin' : 'Unverified by admin' }].concat(u.vlog || []).slice(0, 30); await kv.put('u:' + em, JSON.stringify(u));
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); ix.forEach(c => { if (c.email === em) c.verified = !!(u.verified || u.otpv); }); await kv.put('idx:cust', JSON.stringify(ix));
      return J({ ok: true, verified: !!(u.verified || u.otpv) });
    }
    if (p[0] === 'customers' && p[1] === 'detail' && method === 'GET') {
      const em = cln(new URL(request.url).searchParams.get('email') || '', 120).toLowerCase(); const raw = await kv.get('u:' + em); if (!raw) return J({ error: 'No such customer' }, 404);
      const u = JSON.parse(raw); const od = (await ordList(env, kv));
      return J({ id: u.id, name: u.name, phone: u.phone, email: u.contact !== undefined ? u.contact : (em.endsWith(NOMAIL) ? '' : em), photo: u.photo || 0, created: u.created, verified: !!(u.verified || u.otpv), vlog: u.vlog || [], addresses: u.addresses || [], orders: (od.items || []).filter(o => o.cid === u.id || (o.email && o.email === u.email)).map(o => ({ id: o.id, date: o.date, total: o.total, status: o.status, payment: o.payment })) });
    }
    if (p[0] === 'customers' && p[1] === 'photo' && method === 'GET') { const r = await kv.getWithMetadata('pf:' + (new URL(request.url).searchParams.get('id') || ''), 'arrayBuffer'); if (!r.value) return new Response('', { status: 404 }); return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg' } }); }
    if (p[0] === 'notifications') {
      const db = await getDb(env); if (!db) return J({ items: [], unseen: 0 });
      if (method === 'POST') { await db.prepare('UPDATE notif SET seen=1').run(); return J({ ok: true }); }
      const items = (await db.prepare('SELECT id,ts,type,text,ref,seen FROM notif ORDER BY id DESC LIMIT 100').all()).results || []; return J({ items, unseen: items.filter(x => !x.seen).length });
    }
    if (p[0] === 'img' && method === 'POST') {
      const type = request.headers.get('content-type') || 'image/jpeg';
      if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return J({ error: 'Image only' }, 400);
      const buf = await request.arrayBuffer();
      if (buf.byteLength > 5e6) return J({ error: 'Image too big' }, 413);
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      await kv.put('i:' + id, buf, { metadata: { type } });
      return J({ url: '/api/img/' + id });
    }
    return J({ error: 'Not found' }, 404);
  } catch (e) {
    let detail = ''; try { if (await isAuthed(request, env)) detail = String(e && e.message || e).slice(0, 300); } catch (e2) {}
    return J({ error: 'Server error', detail }, 500);
  }
}
