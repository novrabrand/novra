import { sendPush, newVapidKeys, richPayload } from '../_lib/push.js';
// Payment provider switch. 'demo' = simulated online payments (no real money). Later: 'cashfree'.
const PAYMENT_MODE = 'cashfree'; // 'cashfree' = Cashfree SANDBOX (test) until live keys are added; keys live in KV sec:cf (admin-only write, never returned)
const CF_BASE = 'https://sandbox.cashfree.com/pg';
const CF_LIVE = 'https://api.cashfree.com/pg';
const cfCfg = async (env, kv) => { try { const mode = (await kv.get('cf:mode')) || 'sandbox'; if (mode === 'live') { const l = JSON.parse((await kv.get('sec:cfl')) || 'null'); if (l && l.id && l.secret) return { id: l.id, secret: l.secret, live: true, base: CF_LIVE }; return null; } const v = JSON.parse((await kv.get('sec:cf')) || 'null'); return v && v.id && v.secret ? { id: v.id, secret: v.secret, live: false, base: CF_BASE } : null; } catch (e) { return null; } };
const cfH = c => ({ 'x-client-id': c.id, 'x-client-secret': c.secret, 'x-api-version': '2023-08-01', 'content-type': 'application/json' });
const PAYNAME = { cod: 'Cash on Delivery', online: 'Online (UPI / Card / Net Banking)', cod30: 'Cash on Delivery with 30% advance', upi: 'UPI', card: 'Debit/Credit Card', netbanking: 'Net Banking' };
const PUB = ['site', 'hero', 'categories', 'products', 'marketing', 'brands'];
const PRIV = ['orders', 'coupons', 'settings'];
const NAMES = PUB.concat(PRIV);
const DEF = { orders: { items: [] }, coupons: { items: [] }, settings: { store_name: 'Novra', email: '', phone: '', whatsapp: '', address: '', currency: 'Rs' } };
const enc = new TextEncoder();
// ---- D1 (SQL) for inventory: atomic stock changes. CHECK(qty>=0) makes an oversell fail the whole batch. ----
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS inv(k TEXT PRIMARY KEY, product TEXT, colour TEXT, size TEXT, qty INTEGER NOT NULL CHECK(qty>=0), damaged INTEGER NOT NULL DEFAULT 0 CHECK(damaged>=0), updated TEXT)',
  'CREATE TABLE IF NOT EXISTS inv_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, k TEXT, product TEXT, colour TEXT, size TEXT, delta INTEGER, bal INTEGER, kind TEXT, ref TEXT, note TEXT, who TEXT)',
  'CREATE TABLE IF NOT EXISTS returns(id TEXT PRIMARY KEY, ts TEXT, order_id TEXT, cid TEXT, customer TEXT, phone TEXT, kind TEXT, items TEXT, reason TEXT, details TEXT, status TEXT, refund TEXT, note TEXT, restocked INTEGER DEFAULT 0, updated TEXT)',
  'CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, ip TEXT, action TEXT, path TEXT, status INTEGER, detail TEXT)',
  'CREATE TABLE IF NOT EXISTS tmsgs(id INTEGER PRIMARY KEY AUTOINCREMENT, tid TEXT, ts TEXT, who TEXT, body TEXT)',
  'CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY, ts TEXT, cid TEXT, customer TEXT, phone TEXT, email TEXT, subject TEXT, message TEXT, status TEXT, reply TEXT, updated TEXT)',
  'CREATE TABLE IF NOT EXISTS cnotif(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cid TEXT, text TEXT, seen INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS notif(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, type TEXT, text TEXT, ref TEXT, seen INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, cid TEXT, created INTEGER, status TEXT, ver INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS coins(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cid TEXT, delta INTEGER NOT NULL, kind TEXT, ref TEXT, note TEXT)',
  'CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, ts TEXT, cid TEXT, name TEXT, product TEXT, rating INTEGER, body TEXT, status TEXT, order_id TEXT, updated TEXT)',
  'CREATE UNIQUE INDEX IF NOT EXISTS coins_ev ON coins(cid,kind,ref) WHERE ref IS NOT NULL AND ref <> \'\'',
  'CREATE TABLE IF NOT EXISTS wanted(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cid TEXT, name TEXT, phone TEXT, product TEXT, size TEXT, colour TEXT, status TEXT, note TEXT, updated TEXT)',
  'CREATE TABLE IF NOT EXISTS offers(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cid TEXT, phone TEXT, name TEXT, product TEXT, channel TEXT, kind TEXT, coupon TEXT, discount TEXT, note TEXT)',
  'CREATE UNIQUE INDEX IF NOT EXISTS rv_cp ON reviews(cid,product)',
  'CREATE TABLE IF NOT EXISTS otrash(id TEXT PRIMARY KEY, ts TEXT, cid TEXT, json TEXT)',
  'CREATE TABLE IF NOT EXISTS blocklog(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, ip TEXT, phone TEXT, reason TEXT, kind TEXT)',
  'CREATE TABLE IF NOT EXISTS catwant(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, cat TEXT, phone TEXT)'
];
let dbReady = false;
const getDb = async env => { if (!env.DB) return null; if (!dbReady) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); try { await env.DB.prepare('ALTER TABLE returns ADD COLUMN photo TEXT').run(); } catch (e) {}
    try { await env.DB.prepare('ALTER TABLE tickets ADD COLUMN category TEXT').run(); } catch (e) {} dbReady = true; } return env.DB; };
const nowS = () => new Date(Date.now() + 19800000).toISOString().slice(0, 16).replace('T', ' ');
const ik = (p, c, s) => p + '\u0001' + c + '\u0001' + s;
const logSt = (db, k, delta, kind, ref, note, who) => db.prepare("INSERT INTO inv_log(ts,k,product,colour,size,delta,bal,kind,ref,note,who) SELECT ?1,k,product,colour,size,?3,qty,?4,?5,?6,?7 FROM inv WHERE k=?2").bind(nowS(), k, delta, kind, ref || '', note || '', who || '');
const notify = async (db, type, text, ref) => { try { await db.prepare('INSERT INTO notif(ts,type,text,ref) VALUES(?1,?2,?3,?4)').bind(nowS(), type, text, ref || '').run(); } catch (e) {} };
const ensureHt = async (db) => { try { await db.prepare('CREATE TABLE IF NOT EXISTS htickets(id TEXT PRIMARY KEY, ts TEXT, updated TEXT, customer TEXT, phone TEXT, order_id TEXT, subject TEXT, priority TEXT, status TEXT, assignee TEXT, created_by TEXT)').run(); await db.prepare('CREATE TABLE IF NOT EXISTS hmessages(id INTEGER PRIMARY KEY AUTOINCREMENT, tid TEXT, ts TEXT, who TEXT, kind TEXT, body TEXT)').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN category TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN source TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN resolution_ts TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN attach TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN email TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN fwd_ts TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN resolution TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE htickets ADD COLUMN department TEXT').run(); } catch (e) {}
  try { await db.prepare('CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, user TEXT, customer TEXT, phone TEXT, order_id TEXT, direction TEXT, outcome TEXT, note TEXT)').run(); } catch (e) {} };
// Mirror a customer/staff ticket into the helpdesk queue so admin and staff work one queue.
const htAdd = async (db, kv, o) => { try { await ensureHt(db); const id = String(o.id || '').slice(0, 30); if (!id) return; const ex = await db.prepare('SELECT id FROM htickets WHERE id=?1').bind(id).first();
  if (!ex) { let asg = ''; try { if (o.created_by === 'staff' && o.who && o.who !== 'customer' && o.who !== 'admin') asg = String(o.who).slice(0, 60); else if (kv) asg = await stfPick(db, kv); } catch (e) {}
    await db.prepare('INSERT INTO htickets(id,ts,updated,customer,phone,order_id,subject,priority,status,assignee,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)').bind(id, o.ts || nowS(), o.ts || nowS(), String(o.customer || '').slice(0, 60), String(o.phone || '').replace(/\D/g, '').slice(-10), String(o.order_id || '').slice(0, 40), String(o.subject || '').slice(0, 140), 'normal', o.status || 'Open', asg, o.created_by || 'customer').run(); }
  else await db.prepare('UPDATE htickets SET updated=?2, status=?3 WHERE id=?1').bind(id, o.ts || nowS(), o.status || 'Open').run();
  if (o.body) await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, o.ts || nowS(), o.who || 'customer', o.kind || 'reply', String(o.body).slice(0, 3000)).run();
} catch (e) {} };
const cnotify = async (db, cid, text) => { if (!cid) return; try { await db.prepare('INSERT INTO cnotif(ts,cid,text) VALUES(?1,?2,?3)').bind(nowS(), cid, text).run(); } catch (e) {} };
// coupon use counter: one KV record per code, incremented only when an order is actually saved
// fees come from the saved fee strip (Label|was|now). 'now' is what the customer pays; 'was' is the struck number.
const feeNowOf = (st, re, dflt) => { let v = null; try { const fl = Array.isArray(st && st.fee_lines) ? st.fee_lines : String((st && st.fee_lines) || '').split('\n'); for (const ln of fl) { const m = String(ln).split('|'); if (m.length >= 3 && re.test(m[0])) { const n = Number(String(m[2]).replace(/[^0-9.]/g, '')); if (isFinite(n) && n >= 0) v = n; } } } catch (e) {} return v == null ? dflt : v; };
const siteCfg = async kv => { try { const s = JSON.parse((await kv.get('c:site')) || 'null'); if (s && typeof s === 'object' && Object.keys(s).length) return s; } catch (e) {} try { return JSON.parse((await kv.get('c:settings')) || '{}'); } catch (e) { return {}; } };
const cpnGet = async (kv, code) => { try { return JSON.parse((await kv.get('cpn:' + String(code || '').toUpperCase())) || '{}'); } catch (e) { return {}; } };
const cpnAdd = async (kv, code, n) => { const c = String(code || '').toUpperCase(); if (!c) return 0; const k = 'cpn:' + c; const r = await cpnGet(kv, c); r.used = Math.max(0, (Number(r.used) || 0) + n); r.last = nowS(); await kv.put(k, JSON.stringify(r)); return r.used; };
const stockAlerts = async (db, kv, keys) => {
  let th = 5; try { const s = JSON.parse((await kv.get('c:settings')) || '{}'); if (Number(s.low_stock) > 0) th = Number(s.low_stock); } catch (e) {}
  for (const k of keys) { const r = await db.prepare('SELECT product,colour,size,qty FROM inv WHERE k=?1').bind(k).first(); if (!r) continue; const nm = r.product + ' (' + r.colour + ', ' + r.size + ')';
    if (r.qty === 0) await notify(db, 'out', nm + ' is out of stock', k); else if (r.qty <= th) await notify(db, 'low', nm + ': only ' + r.qty + ' left', k); }
};
const esc2 = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
const barcodeSvg = (txt) => { const s = String(txt).replace(/[^\x20-\x7e]/g, ''); const codes = [104]; let sum = 104; for (let i = 0; i < s.length; i++) { const v = s.charCodeAt(i) - 32; codes.push(v); sum += v * (i + 1); } codes.push(sum % 103, 106); let x = 0, bars = ''; for (const c of codes) { const p = C128[c]; for (let i = 0; i < p.length; i++) { const w = +p[i]; if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${w}" height="60" fill="#111"/>`; x += w; } } x += 0; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x} 60" preserveAspectRatio="none" class="bc" role="img" aria-label="Barcode ${esc2(s)}"><rect width="${x}" height="60" fill="#fff"/>${bars}</svg>`; };
const invoiceHtml = (o, st, prods) => {
  const E = esc2, money = n => 'Rs ' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const SL = { 'Pending Confirmation': 'Pending', Confirmed: 'Accepted', 'Out for Delivery': 'Out for Delivery' }; const status = SL[o.status] || o.status || 'Pending';
  const sc = { Delivered: '#166534', Cancelled: '#991b1b', Declined: '#991b1b', Shipped: '#1d4ed8', 'Out for Delivery': '#1d4ed8', Pending: '#92400e' }[status] || '#111';
  const adr = String(o.address || '').split('\n'); const first = adr[0] || ''; const addrLine = (adr.slice(1).join(', ') || '').replace(/\s*\[(Home|Work|Other)\]\s*$/i, ''); const tm = String(o.address || '').match(/\[(Home|Work|Other)\]\s*$/i); const atype = tm ? tm[1] : '';
  const phone = (first.match(/(\d[\d ]{8,}\d)/) || [])[1] || o.phone || '';
  const parsed = String(o.items || '').split('\n').filter(Boolean).map(t => { const m = t.match(/^(.*?) x(\d+)(?: \| size ([^|]*))?(?: \| colour (.*))?$/); return m ? { product: m[1].trim(), qty: +m[2], size: (m[3] || '').trim(), color: (m[4] || '').trim(), price: 0 } : null; }).filter(Boolean); if (parsed.length === 1 && !(o.lines && o.lines.length)) parsed[0].price = Number(o.total || 0) / (parsed[0].qty || 1);
  const lines = (o.lines && o.lines.length ? o.lines : (parsed.length === 1 ? parsed : [])); let sub = 0; const isB = nm => ((prods || []).find(x => x.name === nm) || {}).gender === 'beauty'; const allB = lines.length > 0 && lines.every(l => isB(l.product));
  const img = nm => { const p = (prods || []).find(x => x.name === nm); let u = p && p.image || ''; if (u && !/^(https?:|\/|data:)/.test(u)) u = '/' + u; return u; };
  const rows = lines.map(l => { const q = Number(l.qty) || 1, pr = Number(l.price) || 0; sub += q * pr; const u = img(l.product); const br = l.brand || ((prods || []).find(x => x.name === l.product) || {}).brand || ''; const sz = isB(l.product) ? '' : [l.size, l.color].filter(Boolean).map(E).join(' / '); return `<tr><td class="it"><div class="th">${u ? `<img src="${E(u)}" alt="">` : ''}</div><b>${E(l.product)}</b>${br ? `<br><small style="color:#777;font-weight:400">${E(br)}</small>` : ''}</td>${allB ? '' : `<td class="c">${sz || '-'}</td>`}<td class="c">${q}</td><td class="r">${money(pr)}</td><td class="r">${money(q * pr)}</td></tr>`; }).join('') || `<tr><td colspan="5">${E(o.items || '')}</td></tr>`;
  const ship = Number(o.shipping || 0), disc = Number(o.discount || 0), fe = Number(o.fees_total || 0), grand = lines.length ? sub - disc + ship + fe : Number(o.total || 0) + ship;
  const test = o.demo || /^DEMO/.test(o.payment || '');
  const sig = st.invoice_signature || '/images/signature.png'; const terms = (st.invoice_terms ? String(st.invoice_terms).split('\n') : ['Goods are packed and shipped after the order is confirmed.', 'Returns and exchanges follow the Returns section of the NOVRA website.', 'Cash on Delivery may be limited to selected areas.']).filter(Boolean).slice(0, 6);
  const sup = [st.phone ? 'Phone / WhatsApp: ' + st.phone : '', st.email ? 'Email: ' + st.email : ''].filter(Boolean).join('  |  ');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice ${E(o.id)} | NOVRA</title><style>
@page{size:A4;margin:0}*{box-sizing:border-box}html{background:#e9e9ec}body{margin:0;font:14px/1.45 Helvetica,Arial,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{max-width:794px;margin:12px auto 0;padding:0 12px;display:flex;gap:10px;justify-content:flex-end}.bar button{padding:11px 18px;background:#111;color:#fff;border:0;border-radius:8px;font:600 14px Helvetica,Arial;cursor:pointer}.bar button.g{background:#fff;color:#111;border:1px solid #111}
.pg{position:relative;width:794px;max-width:100%;min-height:1123px;margin:12px auto;background:#fff;overflow:hidden;padding:28px 44px 112px}
.wm{position:absolute;left:50%;top:48%;width:560px;max-width:90%;transform:translate(-50%,-50%);opacity:.05;filter:grayscale(1);pointer-events:none}
.c1{position:absolute;left:0;top:0;width:170px;height:60px;background:#111;clip-path:polygon(0 0,100% 0,0 100%)}.c1b{position:absolute;left:0;top:0;width:230px;height:84px;background:#bbb;clip-path:polygon(0 0,30% 0,0 100%);opacity:.8;transform:translateX(160px) scaleX(.4)}
.c2{position:absolute;right:0;bottom:0;width:240px;height:70px;background:#111;clip-path:polygon(100% 0,100% 100%,0 100%)}.c2b{position:absolute;right:0;bottom:0;width:150px;height:40px;background:#9a9a9a;clip-path:polygon(100% 0,100% 100%,30% 100%);opacity:.9;transform:translate(-90px,-8px)}
.in{position:relative}.hd{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-top:8px}.br{display:flex;align-items:center;gap:16px}.br img{width:96px;height:auto;filter:drop-shadow(0 2px 4px rgba(0,0,0,.25))}.wmk{border-left:1px solid #bbb;padding-left:16px}.wmk b{display:block;font-size:34px;letter-spacing:.22em;font-weight:500}.wmk span{display:block;font-size:11px;letter-spacing:.42em;margin-top:2px}
.rt{text-align:center;width:250px}.rt small{display:block;letter-spacing:.2em;font-size:10px;border-bottom:1px solid #ccc;padding-bottom:8px;margin-bottom:10px}.bc{width:100%;height:56px;display:block}.rt b{display:block;font-size:13px;letter-spacing:.08em;margin-top:4px}
.store{display:flex;gap:10px;margin:12px 0 10px;align-items:flex-start}.store svg{flex:none;margin-top:3px}.store b{font-size:16px}.store p{margin:0;color:#444;font-size:13px}hr{border:0;border-top:1px solid #ccc;margin:0}
.mid{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin:14px 0 10px;flex-wrap:wrap}.mid h1{margin:0;font-size:44px;letter-spacing:.04em;font-weight:900;line-height:1}.meta{display:grid;grid-template-columns:auto auto;gap:3px 14px;font-size:14px}.meta span{color:#111;font-weight:700}.chip{display:inline-block;padding:1px 10px;border-radius:99px;color:#fff;font-weight:700;font-size:12px}
.bill{margin:2px 0 12px}.bill h3{margin:0 0 6px;font-size:18px;display:flex;gap:10px;align-items:center}.bill .n{font-size:20px;font-weight:700;margin:2px 0}.bill p{margin:2px 0;color:#222}
table{width:100%;border-collapse:collapse;border:1px solid #ddd}th{background:#111;color:#fff;padding:11px 10px;font-size:14px;text-align:left}td{padding:7px 10px;border-bottom:1px solid #e3e3e3;vertical-align:middle}.c{text-align:center}.r{text-align:right;white-space:nowrap}th.c{text-align:center}th.r{text-align:right}
.it{display:flex;gap:14px;align-items:center}.th{width:52px;height:52px;flex:none;background:#f3f3f3;border:1px solid #e3e3e3;border-radius:6px;overflow:hidden}.th img{width:100%;height:100%;object-fit:cover;display:block}
.tt{margin:8px 0 0 auto;width:310px;font-size:14px}.tt div{display:flex;justify-content:space-between;padding:3px 12px}.tt .g{background:#e4e4e6;font-size:20px;font-weight:800;margin-top:4px;padding:9px 12px}
.sg{display:flex;justify-content:space-between;align-items:flex-end;gap:20px;margin-top:16px;flex-wrap:wrap}.tc h4{margin:0 0 8px;font-size:15px}.tc ul{margin:0;padding:0;list-style:none;font-size:12.5px;max-width:330px}.tc li{margin:3px 0}.tc li:before{content:"\\2713  "}
.sl{display:flex;gap:26px;align-items:flex-end}.seal{width:128px;height:128px}.sgn{width:190px;text-align:center}.sgn img{width:100%;height:auto;max-height:70px;object-fit:contain;mix-blend-mode:multiply;display:block}.sgn div{border-top:1px solid #111;margin-top:4px;padding-top:4px;font-size:12px}
.note{margin-top:16px;font-size:12px;color:#7c2d12;background:#fff7ed;border:1px solid #b45309;padding:8px 12px;border-radius:6px}
.ft{position:absolute;left:0;right:0;bottom:0;height:96px;background:#111;color:#fff;padding:18px 46px;clip-path:polygon(0 0,86% 0,90% 100%,0 100%);width:78%}.ft b{display:block;font-size:13px;letter-spacing:.2em;font-weight:400}.ft i{display:block;font-style:normal;letter-spacing:.5em;font-size:15px;margin-top:6px}.sp{position:absolute;right:46px;bottom:104px;font-size:11px;color:#555;text-align:right;max-width:46%}
@media(max-width:700px){.pg{padding:30px 16px 130px;min-height:0}.hd{flex-direction:column}.rt{width:100%}.mid h1{font-size:38px}.wmk b{font-size:26px}.th{width:48px;height:48px}.it{gap:8px}td,th{padding:8px 5px;font-size:12.5px}.tt{width:100%}.ft{width:100%;padding:16px;clip-path:none}.sp{position:static;max-width:100%;text-align:left;margin-top:14px}}
@media print{html{background:#fff}.bar{display:none}.pg{margin:0;width:210mm;min-height:297mm;box-shadow:none}}
</style></head><body><div class="bar"><button class="g" onclick="print()">Print</button><button onclick="print()">Download PDF</button></div>
<div class="pg"><div class="c1"></div><div class="c2"></div><img class="wm" src="/logo-clear.png" alt=""><div class="in">
<div class="hd"><div class="br"><img src="/logo-clear.png" alt="NOVRA"><div class="wmk"><b>NOVRA</b><span>WEAR THE NEXT</span></div></div><div class="rt"><small>PREMIUM FASHION BRAND</small>${barcodeSvg(o.id)}<b>${E(o.id)}</b></div></div>
<div class="store"><svg width="22" height="26" viewBox="0 0 24 28" fill="#111"><path d="M12 0C6 0 2 4.5 2 10c0 7 10 18 10 18s10-11 10-18C22 4.5 18 0 12 0zm0 14a4 4 0 110-8 4 4 0 010 8z"/></svg><div><b>${E(st.store_name || 'Novra')}</b><p>${E([st.address, st.phone].filter(Boolean).join(' | '))}${st.gstin ? '<br>GSTIN ' + E(st.gstin) : ''}</p></div></div><hr>
<div class="mid"><h1>INVOICE</h1><div class="meta"><span>Invoice No :</span><div>${E(o.id)}</div><span>Date :</span><div>${E(o.date)}</div><span>Status :</span><div><i class="chip" style="background:${sc};font-style:normal">${E(status)}</i></div><span>Payment :</span><div>${E(o.payment || '')}</div>${o.advance_paid ? `<span>Advance paid :</span><div>${money(o.advance_paid)}</div><span>Due on delivery :</span><div>${money(o.cod_due)}</div>` : ''}${o.tracking ? `<span>Tracking :</span><div>${E(o.courier || '')} ${E(o.tracking)}</div>` : ''}</div></div>
<div class="bill"><h3>Bill to / Ship to</h3><div class="n">${E(o.customer || (first.split(',')[0] || ''))}</div><p>${E(phone)}</p><p>${E(addrLine)}</p>${atype ? `<p><b>Address type:</b> ${E(atype)}</p>` : ''}</div>
<table><tr><th>Item</th>${allB ? '' : '<th class="c">Size / Colour</th>'}<th class="c">Qty</th><th class="r">Unit price</th><th class="r">Subtotal</th></tr>${rows}</table>
<div class="tt"><div><span>Subtotal</span><span>${money(sub || o.total)}</span></div>${disc ? `<div><span>Discount${o.coupon ? ' (' + E(o.coupon) + ')' : ''}</span><span>- ${money(disc)}</span></div>` : ''}${Number(o.platform_fee || 0) ? `<div><span>Platform fee</span><span>${money(o.platform_fee)}</span></div>` : ''}${Number(o.cod_fee || 0) ? `<div><span>COD fee</span><span>${money(o.cod_fee)}</span></div>` : ''}<div><span>Delivery charge</span><span>${ship ? money(ship) : 'Free'}</span></div><div class="g"><span>Grand total</span><span>${money(grand)}</span></div></div>
${test ? '<div class="note"><b>TEST order.</b> No real payment was received. This is not a tax invoice.</div>' : ''}
<div class="sg"><div class="tc"><h4>Terms &amp; Conditions</h4><ul>${terms.map(t => '<li>' + E(t) + '</li>').join('')}<li>Thank you for shopping with NOVRA.</li></ul></div><div class="sl">
<svg class="seal" viewBox="0 0 160 160"><defs><path id="ci" d="M80,80 m-58,0 a58,58 0 1,1 116,0 a58,58 0 1,1 -116,0"/></defs><circle cx="80" cy="80" r="76" fill="#fff" stroke="#111" stroke-width="3"/><circle cx="80" cy="80" r="70" fill="none" stroke="#111" stroke-width="1"/><circle cx="80" cy="80" r="44" fill="none" stroke="#999" stroke-width="1"/><text font-family="Helvetica,Arial" font-size="13" font-weight="700" letter-spacing="2.2" fill="#111"><textPath href="#ci" startOffset="2%">NOVRA \u2022 AUTHENTIC PRODUCT \u2022 NOVRA \u2022</textPath></text><image href="/logo-clear.png" x="46" y="50" width="68" height="60" preserveAspectRatio="xMidYMid meet"/></svg>
<div class="sgn"><img src="${E(sig)}" alt="Signature"><div>Authorized Signature</div></div></div></div></div>
<div class="ft"><b>THANK YOU FOR SHOPPING WITH US.</b><i>WEAR THE NEXT</i></div><div class="sp">${E(sup)}</div></div><script>(function(){function fit(){var p=document.querySelector(".pg");if(!p||innerWidth<700)return;p.style.zoom=1;p.style.width="794px";p.style.minHeight="1122px";var h=p.scrollHeight;if(h>1122){var z=1122/h;p.style.zoom=z;p.style.width=(794/z)+"px";p.style.minHeight=(1122/z)+"px";p.style.height=(1122/z)+"px"}}window.addEventListener("load",fit);window.addEventListener("beforeprint",fit);setTimeout(fit,300)})()</script></body></html>`;
};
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
  let o; try { o = await (await fetch(c.base + '/orders/' + encodeURIComponent(id), { headers: cfH(c) })).json(); } catch (e) { return { paid: false, status: 'UNKNOWN' }; }
  if (o.order_status !== 'PAID') return { paid: false, status: o.order_status || 'UNKNOWN' };
  if (o.order_currency && o.order_currency !== 'INR') return { paid: false, status: 'CURRENCY_MISMATCH' };
  if (pp.amt != null && Math.abs(Number(o.order_amount) - Number(pp.amt)) > 0.005) return { paid: false, status: 'AMOUNT_MISMATCH' };
  const db = await getDb(env); await ordMigrate(db, kv);
  const rec = pp.rec; rec.pay_ref = id;
try { const pl = await (await fetch(c.base + '/orders/' + encodeURIComponent(id) + '/payments', { headers: cfH(c) })).json(); const ok = (Array.isArray(pl) ? pl : []).find(x => x.payment_status === 'SUCCESS'); if (ok) rec.cf_payment_id = String(ok.cf_payment_id); } catch (e) {} rec.pay_status = rec.advance_paid ? (c.live ? 'Advance paid' : 'Advance paid (TEST)') : (c.live ? 'Paid online' : 'Paid online (TEST)'); rec.paid_at = nowSec(); rec.history.push({ ts: nowSec(), at: Date.now(), status: 'Pending Confirmation', by: 'payment verified' });
  const r = await db.prepare('INSERT OR IGNORE INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, rec.cid, rec.created_ms, rec.status, JSON.stringify(rec)).run();
  await ppDrop(kv, id);
  if (r && r.meta && r.meta.changes) { try { const cu0 = Number(rec.coins_used) || 0; if (cu0 > 0) await coinAdd(db, rec.cid, -cu0, 'redeem', id, 'Redeemed on ' + id); } catch (e) {} }
  if (r && r.meta && r.meta.changes && rec.coupon) { try { await cpnAdd(kv, rec.coupon, 1); } catch (e) {} }
  if (r && r.meta && r.meta.changes) { await notify(db, 'order', 'New order ' + id + ' from ' + rec.customer + ' (Rs ' + rec.total + ', Paid online)', id); try { await tgSend(kv, tgOrderText(id, rec.customer, rec.total, false, 'https://novra.pages.dev')); } catch (e) {} }
  return { paid: true, rec };
};
const sweepPP = async (env, kv) => {
  try { const ix = JSON.parse((await kv.get('pp:idx')) || '[]'); const old = ix.filter(x => Date.now() - x.t > 35 * 60000); if (!old.length) return; const db = await getDb(env);
    for (const x of old.slice(0, 5)) { const f = await finalizePaid(env, kv, x.id); if (f.paid || f.gone) { if (f.gone) await ppDrop(kv, x.id); continue; } if (f.status === 'UNKNOWN' || f.status === 'NOT_CONFIGURED') continue; const raw = await kv.get('pp:' + x.id); if (!raw) continue; const pp = JSON.parse(raw); { const dup = await db.prepare("SELECT 1 AS d FROM inv_log WHERE ref=?1 AND kind='cancel' LIMIT 1").bind(x.id).first(); if (!dup) await restock(db, pp.olines, x.id, 'cancel', 'Online payment not completed'); } { const sm = { rec: pp.rec, cid: pp.cid, address: pp.address, t: pp.t }; await kv.put('pf:' + x.id, JSON.stringify(sm), { expirationTtl: 604800 }); const pi = JSON.parse((await kv.get('pf:idx')) || '[]').filter(y => y.id !== x.id); pi.push({ id: x.id, t: pp.t }); await kv.put('pf:idx', JSON.stringify(pi.slice(-40))); } await ppDrop(kv, x.id); } } catch (e) {}
};
const ppItem = (id, pp, status, retry, prods) => { const r = pp.rec || {}; const first = (r.lines && r.lines[0]) || {}; const pr = (prods || []).find(x => x.name === first.product); return { id, date: r.date, created_ms: r.created_ms, items: r.items, lines: (r.lines || []).map(l => ({ product: l.product, brand: l.brand !== undefined ? l.brand : (((prods || []).find(x => x.name === l.product) || {}).brand || ''), size: l.size, qty: l.qty, price: l.price })), image: pr && pr.image || '', total: r.total, shipping: 0, status, decline_reason: '', cancel_reason: '', payment: r.payment, advance: r.advance_paid || 0, cod_due: r.cod_due || 0, pay_status: status === 'Payment Failed' ? 'Payment failed. No order was placed and nothing was charged.' : 'Waiting for payment', address: pp.address ? (r.customer || '') + ', ' + (r.phone || '') + '\n' + pp.address : r.address, history: [], server_now: Date.now(), can_cancel: false, cancel_left_ms: 0, unpaid: true, retry: retry || null, customer: r.customer, phone: r.phone, cid: r.cid }; };
const ppUnpaid = async (env, kv, cid, prods) => {
  const out = []; try {
    const c = await cfCfg(env, kv); const ix = JSON.parse((await kv.get('pp:idx')) || '[]').slice(-12).reverse();
    for (const x of ix) { const raw = await kv.get('pp:' + x.id); if (!raw) continue; const pp = JSON.parse(raw); if (cid && pp.cid !== cid) continue;
      let st = 'pending';
      if (c) { try { const o = await (await fetch(c.base + '/orders/' + encodeURIComponent(x.id), { headers: cfH(c) })).json(); if (o.order_status === 'PAID') { await finalizePaid(env, kv, x.id); continue; }
        if (o.order_status === 'EXPIRED' || o.order_status === 'TERMINATED') st = 'failed'; else { const pl = await (await fetch(c.base + '/orders/' + encodeURIComponent(x.id) + '/payments', { headers: cfH(c) })).json(); const last = Array.isArray(pl) && pl.length ? pl[0] : null; if (last && ['FAILED', 'USER_DROPPED', 'CANCELLED', 'VOID'].includes(last.payment_status)) st = 'failed'; } } catch (e) {} }
      out.push(ppItem(x.id, pp, st === 'failed' ? 'Payment Failed' : 'Payment Pending', pp.session && Date.now() - pp.t < 30 * 60000 ? { session: pp.session, mode: pp.rec && pp.rec.live_payment ? 'production' : 'sandbox', method: pp.rec && pp.rec.pay_code === 'cod30' ? 'cod30' : 'online' } : null, prods)); }
    const pf = JSON.parse((await kv.get('pf:idx')) || '[]').slice(-20).reverse();
    for (const x of pf) { if (out.some(o => o.id === x.id)) continue; const raw = await kv.get('pf:' + x.id); if (!raw) continue; const pp = JSON.parse(raw); if (cid && pp.cid !== cid) continue; out.push(ppItem(x.id, pp, 'Payment Failed', null, prods)); }
  } catch (e) {} return out; };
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
  if (o.status === 'Delivered' && before !== 'Delivered' && o.cid && !o.coins_paid) {
    const earn = coinsFor(o.total);
    try { if (earn > 0) await coinAdd(db, o.cid, earn, 'earn', o.id, 'Order delivered'); } catch (e) {}
    try { const x = await ordGet(db, o.id); if (x) { const v = x._v; x.coins_paid = true; x.coins_earned = earn; await ordCas(db, x, v); } } catch (e) {}
  }
  if (['Declined', 'Cancelled'].includes(o.status) && !['Declined', 'Cancelled'].includes(before) && Array.isArray(o.lines) && o.lines.length && !o.restocked) {
    try { await restock(db, o.lines, o.id, 'cancel', note || ('Order ' + o.status.toLowerCase())); const x = await ordGet(db, o.id); if (x) { const v = x._v; x.restocked = true; await ordCas(db, x, v); } } catch (e) {} }
  if (['Declined', 'Cancelled'].includes(o.status) && !['Declined', 'Cancelled'].includes(before)) { try { await coinReverse(db, o); } catch (e) {} }
  if (o.cid) await cnotify(db, o.cid, o.status === 'Declined' ? 'Order ' + o.id + ' was declined: ' + (o.decline_reason || '') : 'Order ' + o.id + ' is now ' + o.status);
};
const coinBal = async (db, cid) => { try { const r = await db.prepare('SELECT COALESCE(SUM(delta),0) AS b FROM coins WHERE cid=?1').bind(cid).first(); return Number(r && r.b) || 0; } catch (e) { return 0; } };
const coinAdd = async (db, cid, delta, kind, ref, note) => { if (!db || !cid || !delta) return; try { await db.prepare('INSERT OR IGNORE INTO coins(ts,cid,delta,kind,ref,note) VALUES(?1,?2,?3,?4,?5,?6)').bind(nowS(), cid, Math.round(delta), kind || '', ref || '', note || '').run(); } catch (e) {} };
const coinsFor = total => { const n = Number(total) || 0; return n >= 500 ? 5 : n >= 150 ? 2 : 0; };
const coinCapOf = async kv => { let n = 10; try { const s = JSON.parse((await kv.get('c:settings')) || '{}'); const v = Number(s.coin_cap); if (v > 0) n = Math.floor(v); } catch (e) {} return n; };
const coinReverse = async (db, o) => { if (!o || !o.cid) return; const used = Number(o.coins_used || 0), earned = o.coins_paid ? (Number(o.coins_earned) || 0) : 0; if (used > 0) await coinAdd(db, o.cid, used, 'redeem_rev', o.id, 'Coins returned on ' + o.id); if (earned > 0) await coinAdd(db, o.cid, -earned, 'earn_rev', o.id, 'Order coins reversed on ' + o.id); };
// Automatic refund of money paid online (full online payment or the 30% advance). Claimed once with compare-and-swap, so it can never be sent twice.
const autoRefund = async (env, kv, id, force, manual) => {
  try {
    const claim = await ordTx(env, kv, id, o => { if (!manual && !['Cancelled', 'Declined'].includes(o.status)) return 'Order is not cancelled or declined.'; if (!o.pay_ref || !(o.advance_paid || o.total)) return 'No online payment to refund.'; if (o.refund_claim && !(force && o.refund_status === 'FAILED')) return 'Refund already started.'; o.refund_claim = nowSec(); o.refund_status = 'Starting'; o.refund_error = ''; o.refund_amount = o.advance_paid || o.total; return null; });
    if (claim.error) return { skipped: claim.error };
    const o = claim.order; const c = await cfCfg(env, kv); let st = 'FAILED', rid = 'RF_' + id, err = '', cfid = '';
    if (!c) err = 'Payment keys not available';
    else try { const r = await fetch(c.base + '/orders/' + encodeURIComponent(id) + '/refunds', { method: 'POST', headers: cfH(c), body: JSON.stringify({ refund_amount: o.refund_amount, refund_id: rid, refund_note: o.status === 'Declined' ? 'Order declined' : o.status === 'Cancelled' ? 'Order cancelled' : 'Refund by admin', refund_speed: 'STANDARD' }) }); const j = await r.json().catch(() => ({})); if (r.ok && (j.refund_status || j.cf_refund_id)) { st = j.refund_status || 'PENDING'; cfid = String(j.cf_refund_id || ''); } else if (j && /already|duplicate|exist/i.test(String(j.message || '') + String(j.code || ''))) { st = 'PENDING'; err = ''; } else err = String(j.message || j.code || ('HTTP ' + r.status)).slice(0, 160); } catch (e) { err = 'Could not reach Cashfree'; }
    await ordTx(env, kv, id, x => { x.refund_id = rid; x.cf_refund_id = cfid; x.refund_status = st; x.refund_error = err; x.refund_at = nowSec(); x.history = (x.history || []).concat({ ts: nowSec(), at: Date.now(), status: x.status, by: 'system', reason: st === 'FAILED' ? 'Refund FAILED: ' + err : 'Refund initiated: Rs ' + x.refund_amount }); return null; });
    return { status: st, error: err };
  } catch (e) { return { error: 'refund error' }; }
};
const bclean = (o, prods) => { const B = new Set((prods || []).filter(x => x.gender === 'beauty').map(x => x.name)); if (!B.size || !o) return o; const c = { ...o }; if (Array.isArray(c.lines)) c.lines = c.lines.map(l => B.has(l.product) ? { ...l, size: '', color: '' } : l); if (c.items) c.items = String(c.items).split('\n').map(t => { const nm = t.split(' x')[0].trim(); return B.has(nm) ? t.replace(/\s*\|\s*size [^|\n]*/g, '').replace(/\s*\|\s*colour [^|\n]*/g, '') : t; }).join('\n'); return c; };
const ordPublic = (o0, prods, now) => { const o = bclean(o0, prods); const first = (o.lines && o.lines[0]) || {}; const pr = (prods || []).find(x => x.name === first.product); const t = oMs(o); const left = Math.max(0, t + CANCEL_MS - now); const can = ['Pending Confirmation', 'Confirmed'].includes(o.status) && left > 0;
  return { id: o.id, date: o.date, created_ms: t, items: o.items, subtotal: o.subtotal || 0, platform_fee: o.platform_fee || 0, cod_fee: o.cod_fee || 0, lines: (o.lines || []).map(l => { const lp = (prods || []).find(x => x.name === l.product) || {}; return { product: l.product, brand: l.brand !== undefined ? l.brand : (lp.brand || ''), size: l.size, qty: l.qty, price: l.price, image: lp.image || '' }; }), image: pr && pr.image || '', total: o.total, shipping: o.shipping, status: o.status, decline_reason: o.decline_reason || '', cancel_reason: o.cancel_reason || '', payment: o.payment, advance: o.advance_paid || 0, cod_due: o.cod_due || 0, pay_status: o.pay_status || '', refund_status: o.refund_status || '', refund_amount: o.refund_amount || 0, refund_synced_at: o.refund_synced_at || o.refund_at || 0, live_payment: o.live_payment === undefined ? null : !!o.live_payment, address: o.address, courier: o.courier, tracking: o.tracking, tracking_url: o.tracking_url, dispatch: o.dispatch || '', history: (o.history || []).map(h => ({ ts: h.ts, at: h.at, status: h.status, by: h.by === 'customer' ? 'You' : h.by ? 'Novra' : '', reason: h.reason })), server_now: now, can_cancel: can, cancel_left_ms: can ? left : 0 }; };

const DEFROLES = [{ id: 'manager', name: 'Manager', sections: ['orders', 'stock', 'returns', 'support', 'customers'], actions: ['order_status', 'order_cancel', 'stock_update', 'ticket_reply', 'customer_view', 'see_today_sales'] }, { id: 'packer', name: 'Packer', sections: ['orders', 'stock'], actions: ['order_status'] }, { id: 'support', name: 'Support', sections: ['orders', 'support', 'customers', 'stock'], actions: ['ticket_reply', 'customer_view', 'stock_view', 'tracking_save', 'cancel_request'] }];
const stfHash = async p => { const d = await crypto.subtle.digest('SHA-256', enc.encode('novra:' + String(p || ''))); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); };
const stfList = async kv => { try { const a = JSON.parse((await kv.get('stf:list')) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const stfRoles = async kv => { try { const a = JSON.parse((await kv.get('stf:roles')) || '[]'); return Array.isArray(a) && a.length ? a : DEFROLES; } catch (e) { return DEFROLES; } };
// Presence: a support member is active when their panel pinged the server in the last 5 minutes.
const stfSeen = async (kv, user) => { try { await kv.put('stf:seen:' + user, String(Date.now()), { expirationTtl: 300 }); } catch (e) {} };
const stfActive = async kv => { try { const l = await stfList(kv); const roles = await stfRoles(kv); const out = [];
  for (const rec of l) { if (!rec || !rec.user || rec.suspended) continue; const role = roles.find(r => r.id === rec.role) || { actions: [] };
    if (!(role.actions || []).includes('ticket_reply')) continue; if (await kv.get('stf:seen:' + rec.user)) out.push(rec.user); }
  return out.sort(); } catch (e) { return []; } };
// Every support action that touches a customer, an order or a ticket is written to the audit log.
const stfAudit = async (db, request, user, action, detail) => { try { const ip = String(request.headers.get('cf-connecting-ip') || '').slice(0, 40);
  await db.prepare('INSERT INTO audit(ts,ip,action,path,status,detail) VALUES(?1,?2,?3,?4,?5,?6)').bind(nowS(), ip, 'STAFF ' + action + ' [' + String(user || '').slice(0, 40) + ']', 'api/sp', 200, String(detail || '').slice(0, 300)).run(); } catch (e) {} };
// Load balance: the active support member with the fewest open tickets wins; ties go to the one who handled fewer overall.
const stfPick = async (db, kv) => { try { const act = await stfActive(kv); if (!act.length) return '';
  const rows = ((await db.prepare("SELECT assignee, SUM(CASE WHEN status<>'Resolved' THEN 1 ELSE 0 END) AS o, COUNT(*) AS a FROM htickets WHERE assignee<>'' GROUP BY assignee").all()).results) || [];
  const m = {}; rows.forEach(r => { m[r.assignee] = { o: Number(r.o) || 0, a: Number(r.a) || 0 }; });
  let best = act[0], bo = Infinity, ba = Infinity;
  for (const u of act) { const st = m[u] || { o: 0, a: 0 }; if (st.o < bo || (st.o === bo && st.a < ba)) { best = u; bo = st.o; ba = st.a; } }
  return best; } catch (e) { return ''; } };
const stfFrom = async (req, env) => { try { const c = req.headers.get('cookie') || ''; const m = c.match(/(?:^|;\s*)nvs=([^;]+)/); if (!m) return null; const kv = env.NOVRA_KV; if (!kv) return null; const raw = await kv.get('ss:' + m[1]); if (!raw) return null; const s = JSON.parse(raw); const l = await stfList(kv); const rec = l.find(x => x && x.user === s.user); if (!rec || rec.suspended) return null; const roles = await stfRoles(kv); const role = roles.find(r => r.id === rec.role) || { sections: [], actions: [] }; return { user: rec.user, name: rec.name || rec.user, role: rec.role, sections: role.sections || [], actions: role.actions || [], token: m[1] }; } catch (e) { return null; } };
const STF_ALLOW = new Set(['c/orders', 'order-action', 'cancel-request', 'ticket-new', 'stickets', 'cust-lookup', 'ht', 'qreplies', 'sp', 'img', 'inventory', 'stock-view', 'returns', 'tickets', 'customers', 'wanted', 'unpaid', 'notifications', 'fraud', 'staff-me', 'staff-logout', 'me']);
const tgOrderText = (id, name, total, cod, base) => 'NOVRA - New order\nOrder: ' + String(id) + '\nCustomer: ' + String(name || '') + '\nAmount: Rs ' + String(total) + '\nPayment: ' + (cod ? 'Cash on Delivery' : 'Paid online') + '\nAdmin: ' + String(base || 'https://novra.pages.dev') + '/admin/?order=' + encodeURIComponent(String(id));
const tgSend = async (kv, text) => { try { const st = JSON.parse((await kv.get('c:settings')) || '{}'); const tok = String(st.tg_token || '').replace(/\s+/g, ''), chat = String(st.tg_chat || '').replace(/\s+/g, ''); if (!tok || !chat) return; await fetch('https://api.telegram.org/bot' + tok + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: String(text || '').slice(0, 900), disable_web_page_preview: true }) }); } catch (e) {} };
const blkList = async kv => { try { const a = JSON.parse((await kv.get('blk:idx')) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const blkFind = async (kv, phone) => { const p10 = String(phone || '').replace(/\D/g, '').slice(-10); if (p10.length < 10) return null; const l = await blkList(kv); return l.find(x => x && x.phone === p10) || null; };
const blkLog = async (db, ip, phone, reason, kind) => { try { if (db) await db.prepare('INSERT INTO blocklog(ts,ip,phone,reason,kind) VALUES(?1,?2,?3,?4,?5)').bind(nowS(), String(ip || '').slice(0, 45), String(phone || '').replace(/\D/g, '').slice(-10), String(reason || '').slice(0, 120), String(kind || '').slice(0, 20)).run(); } catch (e) {} };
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
const ADM_IDLE = 1800, ADM_MAX = 8 * 3600;
const admCookie = t => `nv=${t}; Path=/; HttpOnly; Secure; SameSite=Strict`;
async function admStart(env) { const kv = env.NOVRA_KV; const t = rnd(32); const n = Date.now(); await kv.put('as:' + t, JSON.stringify({ c: n, l: n }), { expirationTtl: ADM_IDLE }); return admCookie(t); }
async function isAuthed(req, env) {
  // Staging demo: the owner asked for no admin password on staging only. Cloudflare Access still guards the host,
  // and its allow policy is exactly two emails (masudajhar058@gmail.com and mtechwebstudio@gmail.com), checked 19 Dec 2026.
  // Live is untouched: the exact hostname match means novra.pages.dev can never take this path.
  // Kill switch without a deploy: put sec:stglock = '1' in KV and staging asks for the password again.
  try {
    const host = String(req.headers.get('host') || '').toLowerCase();
    if (host === 'staging.novra.pages.dev') {
      const kv0 = env.NOVRA_KV;
      if (kv0) { const lock = await kv0.get('sec:stglock'); if (lock !== '1') return true; }
    }
  } catch (e) {}
  const m = /(?:^|;\s*)nv=([0-9a-f]{64})/.exec(req.headers.get('cookie') || '');
  const kv = env.NOVRA_KV; if (!m || !kv) return false;
  const raw = await kv.get('as:' + m[1]); if (!raw) return false;
  let o; try { o = JSON.parse(raw); } catch (e) { return false; }
  const n = Date.now();
  if (n - o.c > ADM_MAX * 1000 || n - o.l > ADM_IDLE * 1000) { await kv.delete('as:' + m[1]); return false; }
  if (n - o.l > 120000) { o.l = n; await kv.put('as:' + m[1], JSON.stringify(o), { expirationTtl: ADM_IDLE }); }
  return true;
}



// ---- Passkeys (WebAuthn). Verified on the server; the password login stays as backup. ----
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const cborDec = u8 => { let i = 0; const rd = () => { const ib = u8[i++]; const mt = ib >> 5; const ai = ib & 31; let len = ai;
  if (ai === 24) len = u8[i++]; else if (ai === 25) { len = (u8[i] << 8) | u8[i + 1]; i += 2; } else if (ai === 26) { len = u8[i] * 16777216 + (u8[i + 1] << 16) + (u8[i + 2] << 8) + u8[i + 3]; i += 4; } else if (ai > 26) throw new Error('cbor');
  if (mt === 0) return len; if (mt === 1) return -1 - len;
  if (mt === 2) { const v = u8.slice(i, i + len); i += len; return v; }
  if (mt === 3) { const v = new TextDecoder().decode(u8.slice(i, i + len)); i += len; return v; }
  if (mt === 4) { const a = []; for (let k = 0; k < len; k++) a.push(rd()); return a; }
  if (mt === 5) { const m = new Map(); for (let k = 0; k < len; k++) { const key = rd(); m.set(key, rd()); } return m; }
  throw new Error('cbor type'); }; return rd(); };
const derToRaw = der => { let i = 2; if (der[1] & 0x80) i += der[1] & 0x7f; const rd = () => { i++; let l = der[i++]; let v = der.slice(i, i + l); i += l; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; }; const r = rd(), x = rd(); const out = new Uint8Array(64); out.set(r, 0); out.set(x, 32); return out; };
const cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };
const sha256b = async d => new Uint8Array(await crypto.subtle.digest('SHA-256', d));
const rlHit = async (kv, key, max, ttl) => { const n = Number((await kv.get(key)) || 0); if (n >= max) return true; await kv.put(key, String(n + 1), { expirationTtl: ttl }); return false; };
const waMaxed = async (kv, request) => rlHit(kv, 'rl:wa:' + (request.headers.get('cf-connecting-ip') || 'x'), 20, 900);
const waCheckClient = async (kv, cdB64, type, request) => {
  const raw = unb64u(cdB64); const cd = JSON.parse(new TextDecoder().decode(raw));
  if (cd.type !== type) throw new Error('Wrong request type');
  if (cd.origin !== new URL(request.url).origin) throw new Error('Wrong site');
  const ck = 'wach:' + cd.challenge; const kind = await kv.get(ck); if (!kind) throw new Error('Expired. Please try again.'); await kv.delete(ck);
  if (kind !== (type === 'webauthn.create' ? 'reg' : 'login')) throw new Error('Wrong challenge');
  return await sha256b(raw);
};
const waCheckAuth = async (authData, request, needAT) => {
  const host = new URL(request.url).hostname; const rp = await sha256b(enc.encode(host));
  for (let k = 0; k < 32; k++) if (authData[k] !== rp[k]) throw new Error('Wrong site');
  const fl = authData[32]; if (!(fl & 1) || !(fl & 4)) throw new Error('Face or fingerprint check was not done'); if (needAT && !(fl & 0x40)) throw new Error('No key received');
  return fl;
};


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
const pubU = u => ({ id: u.id, prefs: u.prefs || {}, name: u.name, email: u.contact !== undefined ? u.contact : (String(u.email).endsWith(NOMAIL) ? '' : u.email), photo: u.photo || 0, phone: u.phone, pin: u.pin || '', addresses: u.addresses || [], wish: u.wish || [], created: u.created, verified: !!(u.verified || u.otpv), refcode: u.refcode || '' });
// OTP provider switch. 'demo' = code is returned to the browser and shown on screen (NO SMS is sent, NOT secure).
// Later: 'sms' / 'email' provider that sends the code and never returns it.
const OTP_MODE = 'demo'; // base mode: 'demo' | 'email' (email needs env.RESEND_API_KEY and env.MAIL_FROM, a sender on a domain verified in Resend)
// SMS gateway (Android phone running a local SMS REST server). Config lives in KV as otp:gw = {url,key};
// env.OTP_GW_URL / env.OTP_GW_KEY also work. It is only ever used on staging hostnames, so this code can be
// promoted to live without sending a single real SMS until the mode is deliberately switched.
const gwCfg = async (env, kv) => { let c = null; try { const raw = await kv.get('otp:gw'); if (raw) c = JSON.parse(raw); } catch (e) {} const url = String((c && c.url) || env.OTP_GW_URL || '').trim(); const key = String((c && c.key) || env.OTP_GW_KEY || '').trim(); return url && key ? { url: url.replace(/\/+$/, ''), key: key } : null; };
const sendSmsGw = async (env, kv, ph, code) => {
  const c = await gwCfg(env, kv);
  if (!c) return { ok: false, why: 'gateway not configured' };
  const text = 'Your Novra verification code is ' + code + '. It expires in 5 minutes.';
  const note = async o => { try { await kv.put('otp:last', JSON.stringify(o), { expirationTtl: 86400 }); } catch (e) {} };
  try {
    const r = await fetch(c.url + '/api/send', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': c.key }, body: JSON.stringify({ phone_number: '+91' + ph, message: text, request_id: 'novra-' + ph + '-' + Date.now() }) });
    const j = await r.json().catch(() => ({}));
    const ok = !!(r.ok && j.success !== false);
    await note({ ts: nowS(), to: '******' + ph.slice(-4), status: r.status, ok: ok, err: String(j.error || j.message || '').slice(0, 90), echo: JSON.stringify(j).slice(0, 400) });
    return { ok: ok, why: 'gateway replied ' + r.status };
  } catch (e) {
    await note({ ts: nowS(), to: '******' + ph.slice(-4), status: 0, ok: false, err: String((e && e.message) || e).slice(0, 90) });
    return { ok: false, why: 'gateway unreachable' };
  }
};
const otpModeFor = async (env, kv, request) => { try { if (!onStaging(request)) return OTP_MODE; } catch (e) { return OTP_MODE; } return (await gwCfg(env, kv)) ? 'sms' : OTP_MODE; };
const sendMail = async (env, to, code) => { const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: 'Your verification code', text: 'Your code is ' + code + '. It expires in 5 minutes. If you did not ask for it, ignore this email.' }) }); return r.ok; };
const OTP_DEMO_ACCOUNT_ACCESS = false;
// Demo OTP: the code is shown on screen instead of being sent, and it only ever works for these
// made-up numbers, and only on staging. A real customer's number is refused with a clear message.
const DEMO_NUMS = ['9000000001', '9000000002', '9000000003', '9000000004', '9000000005', '6003783441']; // 6003783441 is his own number, so he can walk staging while SMS is off

// test customers: flagged accounts, demo numbers and QA accounts. Their orders must never inflate public counts.
const isTestCust = u => { if (!u) return true; if (u.test) return true; const ph = String(u.phone || '').replace(/\D/g, '').slice(-10); if (DEMO_NUMS.includes(ph)) return true; if (/^qa\b|^qa /i.test(String(u.name || '').trim())) return true; return false; };
const testCustIds = async kv => { const out = new Set(); let cur = null; for (let i2 = 0; i2 < 20; i2++) { let r; try { r = await kv.list({ prefix: 'u:', cursor: cur }); } catch (e) { break; } for (const k of r.keys) { try { const u = JSON.parse(await kv.get(k.name)); if (isTestCust(u)) out.add(u.id); } catch (e) {} } if (r.list_complete) break; cur = r.cursor; } return out; };const onStaging = request => { try { return new URL(request.url).hostname.startsWith('staging.'); } catch (e) { return false; } };
const newDemoCode = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000)); // while demo: OTP login / forgot password work for anyone who knows a phone number. Set false before launch if no real OTP provider.
const otpOk = async (kv, purpose, ph, code) => { const k = 'o:' + purpose + ':' + ph; const raw = await kv.get(k); if (!raw) return false; const o = JSON.parse(raw); if (o.t >= 5) { await kv.delete(k); return false; } if (o.h !== (await sha(String(code || '') + ':' + ph + ':' + purpose))) { o.t++; await kv.put(k, JSON.stringify(o), { expirationTtl: 300 }); return false; } await kv.delete(k); return true; };
const sha = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

// --- notifications (browser push, free: no paid provider) ---
const PUSH_SUBJECT = 'mailto:mtechwebstudio@gmail.com';
const pushKeys = async kv => {
  let raw = null; try { raw = await kv.get('sec:push'); } catch (e) {}
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  const k = await newVapidKeys(PUSH_SUBJECT);
  try { await kv.put('sec:push', JSON.stringify(k)); } catch (e) {}
  return k;
};
const pushAbs = (origin, u) => { const s = String(u || '').trim(); if (!s) return ''; if (/^https?:\/\//i.test(s)) return s.slice(0, 500); if (s.charAt(0) === '/') return String(origin || '') + s.slice(0, 400); return ''; };
const pushSubK = async endpoint => 'ps:' + (await sha(String(endpoint))).slice(0, 40);
const pushList = async kv => {
  const out = []; let cur = null;
  for (let i = 0; i < 40; i++) {
    const r = await kv.list({ prefix: 'ps:', cursor: cur });
    for (const k of r.keys) { const v = await kv.get(k.name); if (v) { try { const j = JSON.parse(v); j.k = k.name; out.push(j); } catch (e) {} } }
    if (r.list_complete) break; cur = r.cursor;
  }
  return out;
};
const pushSend = async (env, kv, msg) => {
  const subs = await pushList(kv); if (!subs.length) return { sent: 0, dead: 0, failed: 0, total: 0 };
  const keys = await pushKeys(kv); const payload = JSON.stringify(msg);
  let sent = 0, dead = 0, failed = 0;
  for (let i = 0; i < subs.length; i += 20) {
    await Promise.all(subs.slice(i, i + 20).map(async s => {
      try {
        const r = await sendPush(s, payload, keys, PUSH_SUBJECT);
        if (r.ok) sent++;
        else if (r.status === 404 || r.status === 410) { dead++; try { await kv.delete(s.k); } catch (e) {} }
        else failed++;
      } catch (e) { failed++; }
    }));
  }
  return { sent, dead, failed, total: subs.length };
};
// one push per new product, one per product that just got a discount; capped so a bulk save cannot flood phones
const pushProductChanges = async (env, kv, next, origin) => {
  try {
    const st0 = JSON.parse((await kv.get('c:settings')) || '{}'); if (st0.push_on === false) return;
    const oldRaw = await kv.get('c:products'); const old = oldRaw ? (JSON.parse(oldRaw).products || []) : null;
    if (!old) return; // nothing to compare against on the very first save
    const by = {}; for (const x of old) by[String(x.name || '')] = x;
    const jobs = [];
    for (const x of next) {
      const nm = String(x.name || '').trim(); if (!nm) continue;
      const price = Number(x.price || 0), mrp = Number(x.mrp || 0);
      const d = mrp > price && price > 0 ? Math.round((1 - price / mrp) * 100) : 0;
      const o = by[nm];
      if (!o) { if (jobs.length < 5) jobs.push({ title: 'New at Novra', body: nm + (price > 0 ? ' is here. Have a look.' : ' is here.'), url: '/#product=' + encodeURIComponent(nm), image: pushAbs(origin, x.image), btn: 'Buy Now', tag: 'p-' + nm }); continue; }
      const op = Number(o.price || 0), omrp = Number(o.mrp || 0);
      const od = omrp > op && op > 0 ? Math.round((1 - op / omrp) * 100) : 0;
      if (d > od && d > 0 && jobs.length < 5) jobs.push({ title: 'Now ' + d + '% off', body: nm + ' is down to ₹' + price, url: '/#product=' + encodeURIComponent(nm), image: pushAbs(origin, x.image), btn: 'Buy Now', tag: 'd-' + nm });
    }
    for (const j of jobs) await pushSend(env, kv, richPayload(j));
  } catch (e) {}
};

async function onRequestInner({ request, env, params }) {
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
          let soldMap = {}; try { soldMap = JSON.parse((await kv.get('c:sold3')) || '{}'); } catch (e) {}
          // counts start from real orders only; test orders are excluded, so history is not backfilled
          for (const x of pr.products || []) { x.stock = x.stock || {}; for (const r of rows) if (r.product === x.name) x.stock[r.colour + '|' + r.size] = r.qty; x.sold = Number(soldMap[x.name] || 0); }
          v = JSON.stringify(pr);
        } catch (e) {} }
      }
      // cost price is admin-only: never send it to a customer
      if (p[1] === 'products' && v) { try { if (!(await isAuthed(request, env))) { const _p2 = JSON.parse(v); for (const _x of _p2.products || []) { delete _x.cost; delete _x.cost_price; } v = JSON.stringify(_p2); } } catch (e) {} }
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
    if (p[0] === 'return-photo' && method === 'GET') {
      const rid = String(new URL(request.url).searchParams.get('id') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
      if (!rid || !kv) return new Response('Not found', { status: 404 });
      const db = await getDb(env); if (!db) return new Response('Not found', { status: 404 });
      const row = await db.prepare('SELECT cid,photo FROM returns WHERE id=?1').bind(rid).first();
      if (!row || !row.photo) return new Response('Not found', { status: 404 });
      let allowed = await isAuthed(request, env);
      if (!allowed) { const cu5 = await custFrom(request, kv); allowed = !!(cu5 && cu5.id === row.cid); }
      if (!allowed) return new Response('Not found', { status: 404 });
      const r = await kv.getWithMetadata('rp:' + rid, 'arrayBuffer');
      if (!r.value) return new Response('Not found', { status: 404 });
      return new Response(r.value, { status: 200, headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg', 'cache-control': 'private, no-store' } });
    }
    if (p[0] === 'reviews' && p[1] === 'summary' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ items: {} });
      const rows = (await db.prepare("SELECT product, COUNT(*) AS n, AVG(rating) AS a FROM reviews WHERE status='approved' GROUP BY product").all()).results || [];
      const out = {}; for (const r of rows) out[r.product] = { count: Number(r.n) || 0, avg: Math.round((Number(r.a) || 0) * 10) / 10 };
      return J({ items: out });
    }
    if (p[0] === 'pay-mode' && method === 'GET') { const c = await cfCfg(env, kv); return J({ live: !!(c && c.live), configured: !!c }); }
    if (p[0] === 'geo' && method === 'GET') {
      const u = new URL(request.url); const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return J({ error: 'Bad location' }, 400);
      const gk = 'geo:' + lat.toFixed(2) + ',' + lon.toFixed(2);
      try { const c = await kv.get(gk); if (c) return J(JSON.parse(c)); } catch (e) {}
      let out = { pin: '', city: '', state: '' };
      try {
        const r = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=' + lat + '&lon=' + lon, { headers: { 'user-agent': 'novra-store/1.0 (novra.care@gmail.com)', accept: 'application/json' } });
        if (r.ok) { const j = await r.json().catch(() => ({})); const a = (j && j.address) || {}; out = { pin: String(a.postcode || '').replace(/\D/g, '').slice(0, 6), city: a.city || a.town || a.village || a.suburb || '', state: a.state || '' }; }
      } catch (e) {}
      try { await kv.put(gk, JSON.stringify(out), { expirationTtl: 2592000 }); } catch (e) {}
      return J(out);
    }
    // public: PIN -> area / city / district / state (India Post data, cached in KV)
    if (p[0] === 'pin' && method === 'GET') {
      const u0 = new URL(request.url);
      const code = String(u0.searchParams.get('p') || p[1] || '').replace(/\D/g, '').slice(0, 6);
      if (!/^[1-9][0-9]{5}$/.test(code)) return J({ ok: false, pin: code, error: 'bad pincode' }, 400);
      const ck = 'pin2:' + code;
      if (kv) { try { const c = await kv.get(ck); if (c) return J(JSON.parse(c)); } catch (e) {} }
      let out = { ok: false, pin: code };
      try {
        const r = await fetch('https://api.postalpincode.in/pincode/' + code, { headers: { accept: 'application/json', 'user-agent': 'novra-store/1.0 (novra.care@gmail.com)' } });
        if (r.ok) {
          const j = await r.json().catch(() => null);
          const row = Array.isArray(j) ? j[0] : null;
          const po = row && row.Status === 'Success' && row.PostOffice && row.PostOffice[0];
          if (po) {
            const cl = v => { const s = String(v == null ? '' : v).trim(); return (!s || s.toUpperCase() === 'NA') ? '' : s; };
            const district = cl(po.District), state = cl(po.State);
            const area = cl(po.Name).replace(/\s+(g\.?p\.?o|s\.?o|b\.?o|h\.?o)\.?$/i, '').trim() || cl(po.Block) || cl(po.Taluk) || district;
            const city = cl(po.Taluk) || district;
            out = { ok: true, pin: code, area, city, district, state, source: 'indiapost' };
          }
        }
      } catch (e) {}
      if (kv) { try { await kv.put(ck, JSON.stringify(out), { expirationTtl: out.ok ? 2592000 : 86400 }); } catch (e) {} }
      return J(out);
    }
    if (p[0] === 'cf-webhook' && method === 'POST') {
      const raw = await request.text(); const c = await cfCfg(env, kv); if (!c) return J({ ok: true });
      const ts = request.headers.get('x-webhook-timestamp') || '', sig = request.headers.get('x-webhook-signature') || '';
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(c.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ts + raw)))));
      const okSig = await same(mac, sig);
      let j = {}; try { j = JSON.parse(raw); } catch (e) {} const oid = j.data && j.data.order && j.data.order.order_id;
      const evt = String(j.type || j.event || '').slice(0, 60);
      let fin = '';
      if (okSig && oid && /^NV[A-Z0-9]+$/.test(oid)) { try { const f = await finalizePaid(env, kv, oid); fin = f && f.paid ? 'paid' : (f && f.gone ? 'no pending record' : 'status ' + (f && f.status)); } catch (e) { fin = 'error'; } }
      try { const db = await getDb(env); if (db) { await db.prepare('CREATE TABLE IF NOT EXISTS cfhook(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, order_id TEXT, event TEXT, sig TEXT, result TEXT)').run(); await db.prepare('INSERT INTO cfhook(ts,order_id,event,sig,result) VALUES(?1,?2,?3,?4,?5)').bind(nowS(), String(oid || ''), evt, okSig ? 'ok' : 'bad', fin || '-').run(); } } catch (e) {}
      if (!okSig) return J({ error: 'bad signature' }, 401);
      return J({ ok: true });
    }
    if (p[0] === 'cust') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const act = p[1];
      const MODE = await otpModeFor(env, kv, request);
      if (act === 'me' && method === 'GET') { const u = await custFrom(request, kv); return J({ user: u ? pubU(u) : null }); }
      if (act === 'pushkey' && method === 'GET') { try { const k = await pushKeys(kv); return J({ key: k.publicKey }); } catch (e) { return J({ error: 'Notifications are not available' }, 503); } }
      if (act === 'coins' && method === 'GET') {
        const u = await custFrom(request, kv); if (!u) return J({ balance: 0, rows: [], cap: 10, logged_in: false });
        const db = await getDb(env); if (!db) return J({ balance: 0, rows: [], logged_in: true });
        const r = await db.prepare('SELECT COALESCE(SUM(delta),0) AS bal FROM coins WHERE cid=?1').bind(u.id).first();
        const rows = (await db.prepare('SELECT ts,delta,kind,note FROM coins WHERE cid=?1 ORDER BY id DESC LIMIT 30').bind(u.id).all()).results || [];
        return J({ balance: Number(r && r.bal) || 0, rows, cap: await coinCapOf(kv), logged_in: true });
      }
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
        if (MODE !== 'demo' && !(await otpOk(kv, 'signup', ph, b.otp))) return J({ error: 'Wrong or expired OTP. Please request a new one.' }, 400);
        if (await kv.get('u:' + email)) return J({ error: 'This email already has an account. Please log in.' }, 409);
        if (await kv.get('ph:' + ph)) return J({ error: 'This phone number already has an account. Please log in.' }, 409);
        const salt = rnd(16);
        const u = { id: 'C' + Date.now().toString(36).toUpperCase(), name, email, phone: ph, salt, hash: await pbk(pw, salt), addresses: [], wish: [], otpv: MODE !== 'demo', terms: new Date().toISOString().slice(0, 10), created: new Date().toISOString().slice(0, 16).replace('T', ' ') };
        u.refcode = await newRefCode(kv, name);
        await kv.put('u:' + email, JSON.stringify(u)); await kv.put('ph:' + ph, email); await kv.put('rc:' + u.refcode, email);
        try { const refc = String(b.ref || '').trim().toUpperCase(); if (refc && refc !== u.refcode) { const rem = await kv.get('rc:' + refc); if (rem && rem !== email) { const ru = JSON.parse((await kv.get('u:' + rem)) || 'null'); const db0 = await getDb(env); if (ru && db0) { await coinAdd(db0, ru.id, 10, 'referral', u.id, 'Referral ' + refc + ' was used'); u.referred_by = refc; await kv.put('u:' + email, JSON.stringify(u)); } } } } catch (e) {}
        const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); ix.unshift({ id: u.id, name, email, phone: ph, created: u.created, verified: !!u.otpv });
        await kv.put('idx:cust', JSON.stringify(ix.slice(0, 5000)));
        { const db = await getDb(env); if (db) await notify(db, 'customer', 'New customer: ' + name + ' (' + ph + ')', u.id); }
        return J({ user: pubU(u) }, 200, await sess(u));
      }
      if (act === 'otp' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const ph = cln(b.phone, 20).replace(/\D/g, '').slice(-10); const purpose = ['signup', 'login', 'reset'].includes(b.purpose) ? b.purpose : 'signup';
        if (ph.length !== 10) return J({ error: 'Please enter a 10 digit mobile number' }, 400);
        const rk = 'or:' + ph, n = Number((await kv.get(rk)) || 0); if (n >= 5) return J({ error: 'Too many requests. Please wait 15 minutes.' }, 429);
        await kv.put(rk, String(n + 1), { expirationTtl: 900 });
        if (MODE === 'demo') {
          if (purpose !== 'login') return J({ error: 'OTP is not active yet.' }, 503);
          const code = newDemoCode();
          await kv.put('o:' + purpose + ':' + ph, JSON.stringify({ h: await sha(code + ':' + ph + ':' + purpose), t: 0 }), { expirationTtl: 300 });
          return J({ ok: true, demo: true, demo_code: code, phone: ph });
        }
        if (purpose === 'signup' && (await kv.get('ph:' + ph))) return J({ error: 'This mobile number already has an account. Please log in.' }, 409);
        if (purpose !== 'signup') { if (!OTP_DEMO_ACCOUNT_ACCESS) return J({ error: 'OTP login is not available yet.' }, 503); if (!(await kv.get('ph:' + ph))) return J({ error: 'No account found for this number.' }, 404); }
        const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
        await kv.put('o:' + purpose + ':' + ph, JSON.stringify({ h: await sha(code + ':' + ph + ':' + purpose), t: 0 }), { expirationTtl: 300 });
        if (MODE === 'email') { const to = purpose === 'signup' ? cln(b.email, 120).toLowerCase() : String(await kv.get('ph:' + ph)); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || to.endsWith(NOMAIL)) return J({ error: 'An email address is needed to send the OTP' }, 400); if (!(await sendMail(env, to, code))) return J({ error: 'Could not send the email. Try again later.' }, 502); return J({ ok: true, sent_to: to.replace(/^(.).*(@.*)$/, '$1***$2') }); }
        if (MODE === 'sms') { const g = await sendSmsGw(env, kv, ph, code); if (!g.ok) return J({ error: 'Could not send the SMS right now (' + g.why + '). Please try again in a minute.' }, 502); return J({ ok: true }); }
        return J(MODE === 'demo' ? { ok: true, demo: true, demo_otp: code } : { ok: true });
      }
      if ((act === 'otplogin' || act === 'reset') && method === 'POST') {
        const b = await request.json().catch(() => ({})); const ph = cln(b.phone, 20).replace(/\D/g, '').slice(-10), purpose = act === 'reset' ? 'reset' : 'login';
        if (MODE === 'demo') {
          if (act === 'reset') return J({ error: 'Password reset is not active yet.' }, 503);
          if (!(await otpOk(kv, purpose, ph, b.otp))) return J({ error: 'Wrong or expired code. Please request a new one.' }, 400);
          let em = await kv.get('ph:' + ph);
          if (!em) {
            // a demo number with no account yet: make a clearly marked test account, never touching a real one
            em = ph + NOMAIL;
            const nu = { id: 'C' + Date.now().toString(36).toUpperCase(), name: 'Test Account', email: em, phone: ph, salt: rnd(16), hash: '', addresses: [], wish: [], otpv: true, test: true, terms: new Date().toISOString().slice(0, 10), created: new Date().toISOString().slice(0, 16).replace('T', ' ') };
            nu.refcode = await newRefCode(kv, 'Test');
            await kv.put('u:' + em, JSON.stringify(nu)); await kv.put('ph:' + ph, em); await kv.put('rc:' + nu.refcode, em);
            const ix0 = JSON.parse((await kv.get('idx:cust')) || '[]'); ix0.unshift({ id: nu.id, name: nu.name, email: em, phone: ph, created: nu.created, verified: true, test: true });
            await kv.put('idx:cust', JSON.stringify(ix0.slice(0, 5000)));
          }
          const u0 = JSON.parse(await kv.get('u:' + em));
          return J({ user: pubU(u0), demo: true }, 200, await sess(u0));
        }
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
      if (act === 'push' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const sub = b.sub || {};
        const endpoint = String(sub.endpoint || '').slice(0, 600);
        if (!/^https:\/\//.test(endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return J({ error: 'Bad subscription' }, 400);
        const k = await pushSubK(endpoint);
        await kv.put(k, JSON.stringify({ cid: u.id, endpoint, keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 60) }, created: nowS(), ua: String(request.headers.get('user-agent') || '').slice(0, 100) }));
        return J({ ok: true });
      }
      if (act === 'pushoff' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const endpoint = String(b.endpoint || '');
        if (endpoint) { try { await kv.delete(await pushSubK(endpoint)); } catch (e) {} }
        return J({ ok: true });
      }
      if (act === 'quote' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const pv0 = JSON.parse((await kv.get('c:products')) || '{"products":[]}');
        const list0 = (Array.isArray(b.items) ? b.items : []).slice(0, 10);
        let sub = 0, mrp = 0;
        for (const it of list0) { const pr0 = (pv0.products || []).find(x => x.name === it.product && x.active !== false); if (!pr0) continue; const q = Math.max(1, Math.min(10, parseInt(it.qty) || 1)); sub += Number(pr0.price || 0) * q; mrp += Number(pr0.mrp || 0) * q; }
        const st0 = await siteCfg(kv);
        const pay = String(b.pay || 'cod');
        const pf = { now: feeNowOf(st0, /platform/i, 10), was: 0 }, cf0 = { now: feeNowOf(st0, /cod|cash on delivery/i, 10), was: 0 };
        const feesTotal = pf.now + ((pay === 'cod' || pay === 'cod30') ? cf0.now : 0);
        const code = String(b.coupon || '').trim().toUpperCase();
        const flatCode = String(st0.flat_code || '').trim().toUpperCase();
        const flatAmt = Number(String(st0.flat_offer || '').replace(/[^0-9.]/g, '')) || 0;
        const flatMin = Number(String(st0.flat_min || '').replace(/[^0-9.]/g, '')) || 0;
        const flatMax = Math.max(0, Math.round(Number(String(st0.flat_max || '0').replace(/[^0-9]/g, '')) || 0));
        const cpnUsed = flatCode ? (Number((await cpnGet(kv, flatCode)).used) || 0) : 0;
        const couponMaxed = !!(code && flatCode && code === flatCode && flatMax > 0 && cpnUsed >= flatMax);
        const couponOk = !!(code && flatCode && code === flatCode && flatAmt > 0 && !(flatMin > 0 && sub < flatMin) && !couponMaxed);
        const discount = couponOk ? Math.min(flatAmt, sub) : 0;
        const db = await getDb(env);
        const coinCap = await coinCapOf(kv);
        const cuQ = await custFrom(request, kv);
        const bal = (db && cuQ) ? await coinBal(db, cuQ.id) : 0;
        const want = Math.max(0, Math.floor(Number(b.coins) || 0));
        const useCoins = Math.min(want, coinCap, bal, Math.max(0, sub - discount));
        const total = Math.max(0, sub - discount - useCoins) + feesTotal;
        return J({ subtotal: sub, mrpTotal: mrp, discount, couponOk, couponMaxed, couponCode: flatCode, couponMin: flatMin, couponUsed: cpnUsed, couponLimit: flatMax, platFee: pf.now, platWas: pf.was, codFee: cf0.now, codWas: cf0.was, feesTotal, coins: useCoins, coinBalance: bal, coinCap, total });
      }
      if (act === 'pin' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const pn = String(b.pin == null ? '' : b.pin).replace(/\D/g, '').slice(0, 6);
        if (pn.length !== 6) return J({ error: 'Enter a 6-digit pincode.' }, 400);
        u.pin = pn; await kv.put('u:' + u.email, JSON.stringify(u));
        return J({ user: pubU(u) });
      }
      if (act === 'addresses' && method === 'PUT') {
        const b = await request.json().catch(() => ({}));
        u.addresses = (Array.isArray(b.addresses) ? b.addresses : []).slice(0, 10).map(cleanAd);
        await kv.put('u:' + u.email, JSON.stringify(u));
        return J({ user: pubU(u) });
      }
      if (act === 'profile' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); const nm = cln(b.name, 80); if (nm.length < 2) return J({ error: 'Please enter your name' }, 400);
        const em = cln(b.email, 120).toLowerCase(); if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return J({ error: 'Please enter a valid email or leave it empty' }, 400);
        u.name = nm; u.contact = em;
        if (b.prefs && typeof b.prefs === 'object') {
          const ok = ['gender','dob','height','weight','body_shape','size_top','size_bottom','size_footwear','brand_pref','fit_pref','body_type','skin_type','hair_type','skin_concern','fit_notes'];
          const np = Object.assign({}, u.prefs || {});
          for (const k of ok) { if (b.prefs[k] !== undefined) { const v = cln(b.prefs[k], 60); if (v) np[k] = v; else delete np[k]; } }
          u.prefs = np;
        }
        await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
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
        const reason = cln(b.reason, 200); if (!reason) return J({ error: 'Please choose a reason for cancelling.' }, 400); const note = cln(b.comments, 300); const now = Date.now();
        const res = await ordTx(env, kv, mine.id, o => { if (['Cancelled', 'Declined'].includes(o.status)) return 'This order is already ' + o.status.toLowerCase() + '.'; if (!['Pending Confirmation', 'Confirmed'].includes(o.status)) return 'This order is already ' + o.status + ' and can no longer be cancelled here. Please contact support.'; if (Date.now() - oMs(o) > CANCEL_MS) return 'The 1 hour cancellation window is over. Please contact support.';
          o.status = 'Cancelled'; o.cancel_reason = reason; o.cancel_note = note; o.history = (o.history || []).concat({ ts: nowSec(), at: Date.now(), status: 'Cancelled', by: 'customer', reason: reason + (note ? ' - ' + note : '') }); return null; });
        if (res.error) return J({ error: res.error }, res.code);
        await ordFinish(db, res.order, res.before, res.order.id, 'customer', 'Cancelled by customer'); await notify(db, 'order', 'Customer cancelled order ' + res.order.id + (reason ? ' (' + reason + ')' : ''), res.order.id);
        if (res.order.pay_ref && ['Cancelled', 'Declined'].includes(res.order.status)) await autoRefund(env, kv, res.order.id);
        return J({ ok: true });
      }
      if (act === 'returns' || act === 'tickets' || act === 'notifications') {
        const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
        if (act === 'notifications') { if (method === 'POST') { await db.prepare('UPDATE cnotif SET seen=1 WHERE cid=?1').bind(u.id).run(); return J({ ok: true }); } const items = (await db.prepare('SELECT ts,text,seen FROM cnotif WHERE cid=?1 ORDER BY id DESC LIMIT 50').bind(u.id).all()).results || []; return J({ items, unseen: items.filter(x => !x.seen).length }); }
        const tkMsgs = async (tk) => { const ms = ((await db.prepare('SELECT ts,who,body FROM tmsgs WHERE tid=?1 ORDER BY id').bind(tk.id).all()).results || []); const out = [{ ts: tk.ts, who: 'customer', body: tk.message }]; if (tk.reply && !ms.some(m => m.who === 'admin')) out.push({ ts: tk.updated || tk.ts, who: 'admin', body: tk.reply }); return out.concat(ms); };
        if (act === 'tickets' && method === 'GET') { const tid = cln(new URL(request.url).searchParams.get('id') || '', 30); if (tid) { const tk = await db.prepare('SELECT * FROM tickets WHERE id=?1 AND cid=?2').bind(tid, u.id).first(); if (!tk) return J({ error: 'Ticket not found' }, 404); return J({ ticket: { id: tk.id, subject: tk.subject, status: tk.status, ts: tk.ts }, msgs: await tkMsgs(tk) }); } }
        if (method === 'GET') { const t = act === 'returns' ? 'returns' : 'tickets'; return J({ items: (await db.prepare('SELECT * FROM ' + t + ' WHERE cid=?1 ORDER BY ts DESC LIMIT 50').bind(u.id).all()).results || [] }); }
        if (method === 'POST') {
          const b = await request.json().catch(() => ({})); const id = (act === 'returns' ? 'RT' : 'TK') + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
          if (act === 'tickets' && b.id) { const tk = await db.prepare('SELECT * FROM tickets WHERE id=?1 AND cid=?2').bind(cln(b.id, 30), u.id).first(); if (!tk) return J({ error: 'Ticket not found' }, 404); if (tk.status === 'Closed') return J({ error: 'This ticket is solved. Please raise a new ticket.' }, 400);
            const m = cln(b.message, 1500); if (m.length < 2) return J({ error: 'Please write a message' }, 400);
            const rc = 'tm:' + u.id, n = Number((await kv.get(rc)) || 0); if (n >= 40) return J({ error: 'Too many messages today. Please try again tomorrow.' }, 429); await kv.put(rc, String(n + 1), { expirationTtl: 86400 });
            if (tk.reply && !(await db.prepare('SELECT 1 x FROM tmsgs WHERE tid=?1 AND who=?2').bind(tk.id, 'admin').first())) await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(tk.id, tk.updated || tk.ts, 'admin', tk.reply).run();
            await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(tk.id, nowS(), 'customer', m).run(); await db.prepare('UPDATE tickets SET status=?2,updated=?3 WHERE id=?1').bind(tk.id, 'Open', nowS()).run();
            await htAdd(db, kv, { id: tk.id, customer: tk.customer || u.name, phone: tk.phone || u.phone, subject: tk.subject, body: m, who: 'customer', kind: 'reply', status: 'Open' });
            await notify(db, 'support', 'New message from ' + u.name + ' on "' + tk.subject + '"', tk.id); return J({ ok: true }); }
          if (act === 'tickets') { const sub = cln(b.subject, 100), msg = cln(b.message, 1500); const CATS = ['Raise a ticket', 'Refund', 'Order problem', 'Return or exchange', 'Other']; const cat = CATS.includes(b.category) ? b.category : 'Raise a ticket'; if (sub.length < 3 || msg.length < 5) return J({ error: 'Please write a subject and a message' }, 400);
            const rc = 'tr:' + u.id, n = Number((await kv.get(rc)) || 0); if (n >= 5) return J({ error: 'Too many requests today. Please try again tomorrow.' }, 429); await kv.put(rc, String(n + 1), { expirationTtl: 86400 });
            await db.prepare('INSERT INTO tickets(id,ts,cid,customer,phone,email,subject,message,status,reply,updated,category) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)').bind(id, nowS(), u.id, u.name, u.phone, u.contact !== undefined ? u.contact : (String(u.email).endsWith(NOMAIL) ? '' : u.email), sub, msg, 'Open', '', nowS(), cat).run();
            await htAdd(db, kv, { id, customer: u.name, phone: u.phone, subject: sub, body: msg, who: 'customer', kind: 'reply', created_by: 'customer' });
            await notify(db, 'support', 'New support message from ' + u.name + ': ' + sub, id); return J({ ok: true, id }); }
          const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === b.order_id && (x.cid === u.id || (x.email && x.email === u.email)));
          if (!o) return J({ error: 'Order not found' }, 404); if (o.status !== 'Delivered') return J({ error: 'Return or exchange can be requested after the order is delivered.' }, 400);
          const kind = b.kind === 'exchange' ? 'exchange' : 'return'; const reasons = ['Wrong size', 'Defective or damaged', 'Not as described', 'Changed my mind', 'Other']; const reason = reasons.includes(b.reason) ? b.reason : 'Other';
          const prod = cln(b.items, 200); const det = cln(b.details, 800);
          if (!prod) return J({ error: 'Please choose the product you want to send back.' }, 400);
          if (det.length < 10) return J({ error: 'Please write what the problem is (at least 10 characters).' }, 400);
          const ph = String(b.photo || '');
          const mm = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(ph);
          if (!mm) return J({ error: 'Please add a photo of the product. It is required.' }, 400);
          const bytes = Uint8Array.from(atob(mm[3]), c => c.charCodeAt(0));
          if (bytes.length > 5 * 1024 * 1024) return J({ error: 'That photo is too large. Please use one under 5 MB.' }, 400);
          const open = await db.prepare("SELECT id FROM returns WHERE order_id=?1 AND status NOT IN ('Rejected','Closed')").bind(o.id).first(); if (open) return J({ error: 'A request for this order is already open (' + open.id + ').' }, 409);
          await db.prepare('INSERT INTO returns(id,ts,order_id,cid,customer,phone,kind,items,reason,details,status,refund,note,updated,photo) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)').bind(id, nowS(), o.id, u.id, o.customer, o.phone, kind, prod, reason, det, 'Requested', '', '', nowS(), '1').run();
          try { await kv.put('rp:' + id, bytes, { metadata: { type: mm[1] }, expirationTtl: 60 * 86400 * 6 }); } catch (e) { return J({ error: 'Could not save the photo. Please try again.' }, 500); }
          await notify(db, 'return', 'New ' + kind + ' request ' + id + ' for order ' + o.id + ' (' + reason + ')', id); await cnotify(db, u.id, 'Your ' + kind + ' request ' + id + ' was received'); return J({ ok: true, id });
        }
      }
      if (act === 'wanted' && method === 'POST') {
        const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
        const cu5 = await custFrom(request, kv); const b = await request.json().catch(() => ({}));
        const prod = cln(b.product, 120), size = cln(b.size, 20), colour = cln(b.colour, 20);
        let name = cln(b.name, 80), phone = cln(b.phone, 20).replace(/\D/g, '').slice(-10);
        if (cu5) { if (!name) name = cu5.name || ''; if (!phone) phone = String(cu5.phone || '').replace(/\D/g, '').slice(-10); }
        if (!prod) return J({ error: 'Product is missing.' }, 400);
        if (name.length < 2) return J({ error: 'Please enter your name' }, 400);
        if (phone.length !== 10) return J({ error: 'Please enter a 10 digit mobile number' }, 400);
        const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 16).replace('T', ' ');
        const dup = await db.prepare("SELECT id FROM wanted WHERE phone=?1 AND product=?2 AND COALESCE(size,'')=?3 AND ts>?4 ORDER BY id DESC LIMIT 1").bind(phone, prod, size, since).first();
        if (dup) await db.prepare('UPDATE wanted SET ts=?2,status=?3,name=?4,colour=?5,updated=?6 WHERE id=?1').bind(dup.id, nowS(), 'new', name, colour, nowS()).run();
        else await db.prepare('INSERT INTO wanted(ts,cid,name,phone,product,size,colour,status,note,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)').bind(nowS(), cu5 ? cu5.id : '', name, phone, prod, size, colour, 'new', '', nowS()).run();
        await notify(db, 'wanted', 'Wanted: ' + prod + (size ? ' (' + size + ')' : '') + ' - ' + name + ' ' + phone, prod);
        return J({ ok: true });
      }
      if (act === 'review' && method === 'GET') {
        const cu3 = await custFrom(request, kv); const db = await getDb(env); if (!db) return J({ reviews: [], can_review: false });
        const prod = cln(new URL(request.url).searchParams.get('product') || '', 120);
        const rows = (await db.prepare("SELECT id,ts,name,product,rating,body FROM reviews WHERE product=?1 AND status='approved' ORDER BY id DESC LIMIT 20").bind(prod).all()).results || [];
        let can = false, mine = null;
        if (cu3) {
          const od = await ordList(env, kv);
          can = (od.items || []).some(o => o.cid === cu3.id && !['Cancelled', 'Declined'].includes(o.status) && ((o.lines || []).some(l => l.product === prod) || String(o.items || '').indexOf(prod) >= 0));
          const m = await db.prepare('SELECT id,rating,body,status FROM reviews WHERE cid=?1 AND product=?2').bind(cu3.id, prod).first();
          if (m) mine = { rating: m.rating, body: m.body, status: m.status };
        }
        const n = rows.length; const avg = n ? Math.round(rows.reduce((s, r) => s + (Number(r.rating) || 0), 0) / n * 10) / 10 : 0;
        return J({ reviews: rows.map(r => ({ name: r.name || 'Customer', rating: r.rating, body: r.body, ts: r.ts })), count: n, avg, can_review: can, mine });
      }
      if (act === 'review' && method === 'POST') {
        const cu4 = await custFrom(request, kv); if (!cu4) return J({ error: 'Please log in to write a review.' }, 401);
        const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
        const b = await request.json().catch(() => ({}));
        const prod = cln(b.product, 120), rating = Math.max(1, Math.min(5, Math.round(Number(b.rating) || 0))), body = cln(b.body, 800);
        if (!prod) return J({ error: 'Product is missing.' }, 400);
        if (!rating) return J({ error: 'Please choose a star rating.' }, 400);
        if (body.length < 3) return J({ error: 'Please write a few words.' }, 400);
        const od = await ordList(env, kv);
        const ord = (od.items || []).find(o => o.cid === cu4.id && !['Cancelled', 'Declined'].includes(o.status) && ((o.lines || []).some(l => l.product === prod) || String(o.items || '').indexOf(prod) >= 0));
        if (!ord) return J({ error: 'Reviews are open for products you have ordered. This one is not in your orders.' }, 403);
        const id = 'RV' + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
        await db.prepare("INSERT INTO reviews(id,ts,cid,name,product,rating,body,status,order_id,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8,?9) ON CONFLICT(cid,product) DO UPDATE SET rating=?6, body=?7, status='pending', updated=?9").bind(id, nowS(), cu4.id, cu4.name || 'Customer', prod, rating, body, ord.id, nowS()).run();
        await notify(db, 'review', 'New review from ' + (cu4.name || 'customer') + ' on ' + prod + ' (' + rating + ' stars)', id);
        return J({ ok: true, pending: true });
      }
      if (act === 'cart' && method === 'POST') {
        const cu2 = await custFrom(request, kv); if (!cu2) return J({ ok: false, logged_in: false });
        const b = await request.json().catch(() => ({}));
        const pv0 = JSON.parse((await kv.get('c:products')) || '{"products":[]}');
        const items = (Array.isArray(b.items) ? b.items : []).slice(0, 30).map(x => { const p = (pv0.products || []).find(z => z.name === cln(x.product, 120) && z.active !== false); if (!p) return null; const q = Math.max(1, Math.min(10, parseInt(x.qty) || 1)); return { product: p.name, qty: q, price: Number(p.price) || 0, image: p.image || '' }; }).filter(Boolean);
        const key = 'cart:' + cu2.id;
        if (!items.length) { await kv.delete(key); const ix0 = JSON.parse((await kv.get('cart:idx')) || '[]').filter(x => x.cid !== cu2.id); await kv.put('cart:idx', JSON.stringify(ix0.slice(-300))); return J({ ok: true, n: 0 }); }
        const rec = { cid: cu2.id, name: cu2.name || '', phone: cu2.phone || '', items, value: items.reduce((s, i) => s + i.price * i.qty, 0), ts: nowS(), at: Date.now() };
        await kv.put(key, JSON.stringify(rec), { expirationTtl: 60 * 86400 });
        const ix = JSON.parse((await kv.get('cart:idx')) || '[]').filter(x => x.cid !== cu2.id); ix.push({ cid: cu2.id, t: Date.now() }); await kv.put('cart:idx', JSON.stringify(ix.slice(-300)));
        return J({ ok: true, n: items.length });
      }
      if (act === 'wishlist' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); u.wish = (Array.isArray(b.wish) ? b.wish : []).slice(0, 100).map(x => cln(x, 120)); await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
      }
      if (act === 'invoice' && method === 'GET') {
        const id = new URL(request.url).searchParams.get('id') || ''; const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === id && (x.cid === u.id || (x.email && x.email === u.email)));
        if (!o) return new Response('Not found', { status: 404 }); if (o.status !== 'Delivered') return new Response('Your invoice is available after the order is delivered.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } }); const st = JSON.parse((await kv.get('c:settings')) || '{}'); const pv = JSON.parse((await kv.get('c:products')) || '{"products":[]}');
        return new Response(invoiceHtml(o, st, pv.products), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      }
      if (act === 'orders' && method === 'GET') {
        const od = await ordList(env, kv); const pv = JSON.parse((await kv.get('c:products')) || '{"products":[]}'); const now = Date.now();
        const up = await ppUnpaid(env, kv, u.id, pv.products); const od2 = await ordList(env, kv);
        return J({ orders: up.concat((od2.items || []).filter(o => o.cid === u.id || (o.email && o.email === u.email)).slice(0, 30).map(o => ordPublic(o, pv.products, now))), server_now: now });
      }
      if (act === 'pay-verify' && method === 'POST') {
        const b = await request.json().catch(() => ({})); const id = String(b.id || '').slice(0, 40);
        const f = await finalizePaid(env, kv, id);
        if (f.paid) { const r = f.rec; if (r.cid !== u.id) return J({ error: 'Not your order' }, 403); return J({ ok: true, paid: true, id, total: r.total, pay: r.pay_code || 'online', advance: r.advance_paid || 0, cod_due: r.cod_due || 0, demo: !r.live_payment, test: !r.live_payment, address: String(r.address).split('\n')[1] || '', created_ms: r.created_ms, server_now: Date.now(), status: r.status }); }
        if (f.gone) { const od = await ordList(env, kv); const o = (od.items || []).find(x => x.id === id && x.cid === u.id); if (o) return J({ ok: true, paid: true, id, total: o.total, pay: o.pay_code || 'online', advance: o.advance_paid || 0, cod_due: o.cod_due || 0, demo: !o.live_payment, test: !o.live_payment, address: String(o.address).split('\n')[1] || '', created_ms: o.created_ms, server_now: Date.now(), status: o.status }); return J({ ok: false, paid: false, status: 'EXPIRED' }); }
        return J({ ok: false, paid: false, status: f.status });
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'order' && method === 'POST') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const cu = await custFrom(request, kv); // null means a guest: ordering does not need an account
      const gcid = cu ? cu.id : '';
      const b = await request.json().catch(() => ({}));
      const cl = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      if (b.website) return J({ ok: true });
      const ad = cleanAd(b.addr || {});
      if (ad.name.length < 2 || ad.phone.replace(/\D/g, '').length < 10 || ad.pin.length !== 6 || !ad.house || !ad.street || !ad.city || !ad.state) return J({ error: 'Please fill the full delivery address' }, 400);
      const name = ad.name, phone = ad.phone;
      const p10 = String(phone).replace(/\D/g, '').slice(-10), ipx = String(request.headers.get('cf-connecting-ip') || 'x');
      const blk = await blkFind(kv, p10);
      if (blk) { await blkLog(await getDb(env), ipx, p10, blk.reason || 'Blocked customer', 'blocked'); return J({ error: 'This mobile number cannot place orders. Message us on WhatsApp and we will help.' }, 403); }
      const mMax = Number((await kv.get('lim:mob')) || 3) || 3, iMax = Number((await kv.get('lim:ip')) || 5) || 5;
      if (p10.length === 10 && await rlHit(kv, 'rl:ord:m:' + p10, mMax, 3600)) { await blkLog(await getDb(env), ipx, p10, 'More than ' + mMax + ' orders in one hour from this mobile', 'limit'); return J({ error: 'Too many orders from this number in the last hour. Please wait, or message us on WhatsApp.' }, 429); }
      if (await rlHit(kv, 'rl:ord:i:' + ipx, iMax, 3600)) { await blkLog(await getDb(env), ipx, p10, 'More than ' + iMax + ' orders in one hour from this network', 'limit'); return J({ error: 'Too many orders from this connection in the last hour. Please try again later.' }, 429); }
      const pay = PAYNAME[b.pay] ? b.pay : 'cod'; const cod = pay === 'cod'; const idem0 = String(b.idem == null ? '' : b.idem).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
      const online = pay === 'online' || pay === 'cod30'; const adv = pay === 'cod30';
      if (online && idem0) { const pi = await kv.get('ppi:' + idem0); if (pi) { const pr0 = await kv.get('pp:' + pi); if (pr0) { const q = JSON.parse(pr0); return J({ ok: true, awaiting: true, id: pi, total: q.rec.total, pay: q.rec.pay_code, demo: !q.rec.live_payment, session: q.session, mode: q.rec.live_payment ? 'production' : 'sandbox', advance: q.rec.advance_paid || 0, cod_due: q.rec.cod_due || 0 }); } } }
      if (!cod && !online) return J({ error: 'Payment was not completed' }, 402);
      if (adv && b.policy !== true) return J({ error: 'Please accept the Cancellation and Refund Policy to continue.' }, 400);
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
        olines.push({ product: prod.name, brand: prod.brand || '', color: col, size: sz, qty, price: Number(prod.price || 0) });
      }
      const st0 = await siteCfg(kv);
      const platFee = feeNowOf(st0, /platform/i, 10), codFee = feeNowOf(st0, /cod|cash on delivery/i, 10);
      const feesTotal = platFee + ((pay === 'cod' || pay === 'cod30') ? codFee : 0);
      const code = String(b.coupon || '').trim().toUpperCase();
      const flatCode = String(st0.flat_code || '').trim().toUpperCase();
      const flatAmt = Number(String(st0.flat_offer || '').replace(/[^0-9.]/g, '')) || 0;
      const flatMin = Number(String(st0.flat_min || '').replace(/[^0-9.]/g, '')) || 0;
      const flatMax = Math.max(0, Math.round(Number(String(st0.flat_max || '0').replace(/[^0-9]/g, '')) || 0));
      const cpnUsed = flatCode ? (Number((await cpnGet(kv, flatCode)).used) || 0) : 0;
      const couponMaxed = !!(code && flatCode && code === flatCode && flatMax > 0 && cpnUsed >= flatMax);
      if (couponMaxed) return J({ error: 'This coupon has reached its limit of ' + flatMax + ' uses. Please order without it.' }, 409);
      const couponOk = !!(code && flatCode && code === flatCode && flatAmt > 0 && !(flatMin > 0 && total < flatMin) && !couponMaxed);
      const couponOff = couponOk ? Math.min(flatAmt, total) : 0;
      const discount = couponOff;
      const subtotal = total;
      const coinCap = await coinCapOf(kv);
      const coinBalance = cu && db ? await coinBal(db, cu.id) : 0;
      const wantCoins = Math.max(0, Math.floor(Number(b.coins) || 0));
      const useCoins = Math.min(wantCoins, coinCap, coinBalance, Math.max(0, subtotal - discount));
      total = Math.max(0, subtotal - discount - useCoins) + feesTotal;
      const id = 'NV' + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
      if (db && dec.length) {
        // reservation: stock is taken atomically at order time. CHECK(qty>=0) aborts the whole batch if anyone else took the last unit.
        const st = []; for (const d of dec) { st.push(db.prepare('UPDATE inv SET qty=qty-?2, updated=?3 WHERE k=?1').bind(d.k, d.qty, nowS())); st.push(logSt(db, d.k, -d.qty, 'order', id, 'Customer order', gcid)); }
        try { await db.batch(st); } catch (e) { return J({ error: 'Sorry, someone just bought the last unit. Please check the stock and try again.' }, 409); }
      }
      if (!db) return J({ error: 'Database not connected' }, 500); await ordMigrate(db, kv);
      const nowMs = Date.now(); const rec = { id, created_ms: nowMs, lines: olines, history: [{ ts: nowSec(), at: nowMs, status: 'Pending Confirmation', by: 'customer' }], shipping: 0, customer: name, phone, email: cu ? (cu.contact !== undefined ? cu.contact : (String(cu.email).endsWith(NOMAIL) ? '' : cu.email)) : '', cid: gcid, subtotal, discount, coupon: couponOk ? code : '', coins_used: useCoins, coins_earned: coinsFor(total), fees_total: feesTotal, platform_fee: platFee, cod_fee: (pay === 'cod' || pay === 'cod30') ? codFee : 0, items: lines.join('\n'), address: ad.name + ', ' + ad.phone + (ad.alt ? ' (alt ' + ad.alt + ')' : '') + '\n' + fmtAd(ad) + ' [' + ad.type + ']', total, payment: cod ? 'Cash on Delivery' : 'DEMO - ' + PAYNAME[pay] + ' (simulated, no real money received)', demo: !cod, status: 'Pending Confirmation', date: new Date(nowMs + 19800000).toISOString().slice(0, 16).replace('T', ' ') };
      if (online) {
        const c = await cfCfg(env, kv); if (!c) return J({ error: 'Online payment is not set up yet. Please use Cash on Delivery.' }, 503); rec.payment = adv ? (c.live ? 'COD with 30% advance (Cashfree)' : 'COD with 30% advance - Cashfree TEST mode (no real money)') : (c.live ? 'Online (Cashfree)' : 'Online - Cashfree TEST mode (no real money)'); rec.demo = !c.live; rec.test_payment = !c.live; rec.live_payment = !!c.live; rec.pay_code = pay; const payAmt = adv ? Math.round(total * 30) / 100 : total; if (adv) { rec.advance_paid = payAmt; rec.cod_due = Math.round((total - payAmt) * 100) / 100; rec.policy_accepted = nowSec(); } rec.pay_status = 'Awaiting payment';
        let cf;
        try { const phd = phone.replace(/\D/g, '').slice(-10); cf = await (await fetch(c.base + '/orders', { method: 'POST', headers: cfH(c), body: JSON.stringify({ order_id: id, order_amount: payAmt, order_currency: 'INR', customer_details: { customer_id: String(gcid).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'guest', customer_phone: phd, customer_name: name }, order_meta: { return_url: new URL('/', request.url).origin + '/?pay=' + id }, order_expiry_time: new Date(Date.now() + 30 * 60000).toISOString() }) })).json(); } catch (e) { cf = {}; }
        if (!cf.payment_session_id) { if (dec.length) await restock(db, olines, id, 'cancel', 'Payment could not start'); return J({ error: 'Could not start the payment. Please try again or use Cash on Delivery.' }, 502); }
        await ppSave(kv, id, { rec, olines, t: nowMs, cid: gcid, address: fmtAd(ad), session: cf.payment_session_id, amt: payAmt }); if (idem0) await kv.put('ppi:' + idem0, id, { expirationTtl: 3600 });
        return J({ ok: true, awaiting: true, id, total, pay, demo: !c.live, session: cf.payment_session_id, mode: c.live ? 'production' : 'sandbox', advance: rec.advance_paid || 0, cod_due: rec.cod_due || 0 });
      }
      try { await db.prepare('INSERT INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, gcid, nowMs, rec.status, JSON.stringify(rec)).run(); } catch (e) { if (dec.length) await restock(db, olines.filter(l => dec.some(d => d.k === ik(l.product, l.color, l.size))), id, 'cancel', 'Order could not be saved'); return J({ error: 'Could not save the order. Please try again.' }, 500); }
      if (couponOk) { try { await cpnAdd(kv, code, 1); } catch (e) {} }
      try { if (cu && ad.pin && cu.pin !== ad.pin) { cu.pin = ad.pin; await kv.put('u:' + cu.email, JSON.stringify(cu)); } } catch (e) {}
      try { if (cu) { if (useCoins > 0) await coinAdd(db, cu.id, -useCoins, 'redeem', id, 'Redeemed on ' + id); } } catch (e) {}
      try { const sm0 = JSON.parse((await kv.get('c:sold3')) || '{}'); if (!isTestCust(cu || { phone: phone, name: name })) for (const l of olines) { const k = String(l.product || ''); if (k) sm0[k] = Number(sm0[k] || 0) + Number(l.qty || 1); } await kv.put('c:sold3', JSON.stringify(sm0)); } catch (e) {}
      const out = { ok: true, id, total, pay, demo: !cod, address: fmtAd(ad), created_ms: nowMs, server_now: nowMs, status: 'Pending Confirmation' };
      if (idem) await kv.put('idem:' + idem, JSON.stringify(out), { expirationTtl: 900 });
      if (db) { await notify(db, 'order', 'New order ' + id + ' from ' + name + ' (Rs ' + total + ', ' + (cod ? 'Cash on Delivery' : 'Paid online') + ')', id); await stockAlerts(db, kv, dec.map(d => d.k)); }
      { const base = (() => { try { const u = new URL(request.url); return u.origin; } catch (e) { return 'https://novra.pages.dev'; } })();
        await tgSend(kv, tgOrderText(id, name, total, cod, base)); }
      return J(out);
    }
    if (p[0] === 'track' && method === 'POST') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const b = await request.json().catch(() => ({}));
      const id = cln(b.id, 40).toUpperCase(), ph = String(b.phone || '').replace(/\D/g, '');
      if (!id || ph.length < 10) return J({ error: 'Enter your order id and the mobile number you ordered with.' }, 400);
      if (await rlHit(kv, 'rl:trk:' + String(request.headers.get('cf-connecting-ip') || 'x'), 40, 3600)) return J({ error: 'Too many lookups. Please wait a little and try again.' }, 429);
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      const o = await ordGet(db, id); if (!o) return J({ error: 'No order found with that id.' }, 404);
      const op = String(o.phone || '').replace(/\D/g, '').slice(-10);
      if (op && op !== ph.slice(-10)) return J({ error: 'That mobile number does not match this order.' }, 403);
      const hist = (o.history || []).map(h => ({ ts: h.ts, status: h.status }));
      return J({ ok: true, id: o.id, status: o.status, date: o.date, created_ms: o.created_ms, total: o.total, payment: o.payment,
        items: (o.lines || []).map(l => ({ product: l.product, size: l.size, color: l.color, qty: l.qty, price: l.price })),
        courier: o.courier || '', tracking: o.tracking || '', tracking_url: o.tracking_url || '', history: hist });
    }
    if (p[0] === 'staff-login' && method === 'POST') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const b = await request.json().catch(() => ({}));
      const user = cln(b.user, 60).toLowerCase(), pass = String(b.pass || '');
      if (!user || !pass) return J({ error: 'Enter your username and password.' }, 400);
      if (await rlHit(kv, 'rl:stf:' + String(request.headers.get('cf-connecting-ip') || 'x'), 12, 900)) return J({ error: 'Too many tries. Please wait 15 minutes.' }, 429);
      const l = await stfList(kv); const rec = l.find(x => x && x.user === user);
      if (!rec) return J({ error: 'Wrong username or password.' }, 401);
      if (rec.suspended) return J({ error: 'This login is suspended. Ask the owner.' }, 403);
      const h = await stfHash(pass);
      if (h !== rec.pass) return J({ error: 'Wrong username or password.' }, 401);
      const tok = rnd(32);
      try { rec.last = nowS(); const l2 = await stfList(kv); const ix2 = l2.findIndex(x => x && x.user === rec.user); if (ix2 >= 0) { l2[ix2] = rec; await kv.put('stf:list', JSON.stringify(l2)); } } catch (e) {}
      await kv.put('ss:' + tok, JSON.stringify({ user: rec.user, role: rec.role, name: rec.name || rec.user, at: Date.now() }), { expirationTtl: 43200 });
      return J({ ok: true, name: rec.name || rec.user, role: rec.role }, 200, { 'set-cookie': 'nvs=' + tok + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200' });
    }
    if (p[0] === 'staff-me') {
      const s = await stfFrom(request, env);
      if (!s) return J({ ok: false }, 200);
      if (kv) await stfSeen(kv, s.user);
      let ph6 = s.photo || '';
      if (!ph6 && kv) { try { const rec6 = (await stfList(kv)).find(x => x && x.user === s.user); if (rec6 && rec6.photo) ph6 = rec6.photo; } catch (e) {} }
      return J({ ok: true, user: s.user, name: s.name, role: s.role, sections: s.sections, actions: s.actions, photo: ph6 });
    }
    if (p[0] === 'staff-logout') {
      const s = await stfFrom(request, env);
      if (s && kv) { try { await kv.delete('ss:' + s.token); } catch (e) {} }
      return J({ ok: true }, 200, { 'set-cookie': 'nvs=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
    }
    if (p[0] === 'passkey' && method === 'POST' && kv) {
      if (await waMaxed(kv, request)) return J({ error: 'Too many tries. Please wait 15 minutes.' }, 429);
      const b = await request.json().catch(() => ({})); const list = JSON.parse((await kv.get('wa:list')) || '[]');
      if (p[1] === 'options') { if (!list.length) return J({ error: 'No passkey is set up yet.' }, 404); const ch = b64u(crypto.getRandomValues(new Uint8Array(32))); await kv.put('wach:' + ch, 'login', { expirationTtl: 180 });
        return J({ challenge: ch, rpId: new URL(request.url).hostname, allow: list.map(x => x.id), timeout: 60000 }); }
      if (p[1] === 'verify') { try {
        const cred = JSON.parse((await kv.get('wa:c:' + String(b.id || '').slice(0, 300))) || 'null'); if (!cred) return J({ error: 'This passkey is not registered.' }, 401);
        const cdh = await waCheckClient(kv, b.clientDataJSON, 'webauthn.get', request); const ad = unb64u(b.authenticatorData); await waCheckAuth(ad, request, false);
        const data = cat(ad, cdh); const sig = unb64u(b.signature); let ok = false;
        if (cred.alg === -7) { const k = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: cred.x, y: cred.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, derToRaw(sig), data); }
        else if (cred.alg === -257) { const k = await crypto.subtle.importKey('jwk', { kty: 'RSA', alg: 'RS256', n: cred.n, e: cred.e, ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']); ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, sig, data); }
        if (!ok) return J({ error: 'Passkey check failed.' }, 401);
        const cnt = (ad[33] << 24 | ad[34] << 16 | ad[35] << 8 | ad[36]) >>> 0; if (cnt || cred.count) { if (cnt <= (cred.count || 0)) return J({ error: 'Passkey check failed.' }, 401); } cred.count = cnt; cred.last = nowS(); await kv.put('wa:c:' + b.id, JSON.stringify(cred));
        return J({ ok: true }, 200, { 'set-cookie': await admStart(env) });
      } catch (e) { return J({ error: 'Passkey check failed. ' + String(e.message || '').slice(0, 80) }, 401); } }
    }
    if (p[0] === 'csp-report' && method === 'POST') { try { const db = await getDb(env); const ip = request.headers.get('cf-connecting-ip') || 'x'; if (db && kv && !(await rlHit(kv, 'rl:csp:' + ip, 8, 3600)) && !(await rlHit(kv, 'rl:cspg', 150, 86400))) { const raw = (await request.text()).slice(0, 4000); let j = {}; try { j = JSON.parse(raw); } catch (e) {} const r = j['csp-report'] || j || {}; const d = ['violated-directive', 'blocked-uri', 'document-uri'].map(k => k.split('-')[0] + '=' + String(r[k] || '').replace(/[?#].*$/, '').slice(0, 90)).join(' '); await db.prepare('INSERT INTO audit(ts,ip,action,path,status,detail) VALUES(?1,?2,?3,?4,?5,?6)').bind(nowS(), '', 'CSP report (browser)', '/api/csp-report', 0, d.slice(0, 300)).run(); } } catch (e) {} return new Response(null, { status: 204 }); }
    if (p[0] === 'login' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      if (kv && await rlHit(kv, 'rl:al:' + (request.headers.get('cf-connecting-ip') || 'x'), 10, 900)) return J({ error: 'Too many tries. Please wait 15 minutes.' }, 429);
      const ok = env.ADMIN_PASSWORD && env.ADMIN_USER && await same(String(b.password || ''), env.ADMIN_PASSWORD) && await same(String(b.username || '').trim().toLowerCase(), String(env.ADMIN_USER).toLowerCase());
      if (!ok) { await new Promise(r => setTimeout(r, 800)); return J({ error: 'Wrong username or password' }, 401); }
      return J({ ok: true }, 200, { 'set-cookie': await admStart(env) });
    }
    if (p[0] === 'logout') { try { const kv = env.NOVRA_KV; const m = /(?:^|;\s*)nv=([0-9a-f]{64})/.exec(request.headers.get('cookie') || ''); if (m) { await kv.delete('as:' + m[1]); } } catch (e) {} }
    if (p[0] === 'logout') return J({ ok: true }, 200, { 'set-cookie': 'nv=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    if (p[0] === 'me') return J({ ok: await isAuthed(request, env) });
    const _ck = request.headers.get('cookie') || '';
    const _admCookie = /(?:^|;\s*)nv=[0-9a-f]{64}/.test(_ck);
    const _isAdm = await isAuthed(request, env);
    const _stf = _admCookie ? null : await stfFrom(request, env);
    if (!_isAdm && !_stf) return J({ error: 'Login needed' }, 401);
    if (_stf) {
      const _route = p.join('/');
      if (!STF_ALLOW.has(_route)) return J({ error: 'Your role does not allow this.' }, 403);
      const SECMAP = { 'c/orders': 'orders', 'order-action': 'orders', inventory: 'stock', 'stock-view': 'stock', returns: 'returns', tickets: 'support', customers: 'customers', wanted: 'customers', fraud: 'orders' };
      const _sec = SECMAP[_route];
      if (_sec && !_stf.sections.includes(_sec)) return J({ error: 'Your role does not allow this section.' }, 403);
      if (_route === 'order-action') {
        let _b = {}; try { _b = JSON.parse(await request.clone().text()); } catch (e) {}
        const _act = String(_b.action || ''), _st = String(_b.status || '');
        const _has = k => _stf.actions.includes(k);
        if (['refund', 'refund-retry', 'refund-sync'].includes(_act)) return J({ error: 'Refunds are handled by the owner.' }, 403);
        if (_act === 'delete') { if (!_has('order_delete')) return J({ error: 'Your role cannot delete orders.' }, 403); }
        else if (_act === 'ship-info') { if (!(_has('tracking_save') || _has('order_status'))) return J({ error: 'Your role cannot save tracking.' }, 403); }
        else if (_act === 'status' && _st === 'Cancelled') { if (!_has('order_cancel')) return J({ error: 'Your role cannot cancel orders. Raise a cancel request instead.' }, 403); }
        else if (['accept', 'decline', 'status', 'cod-collected'].includes(_act)) { if (!_has('order_status')) return J({ error: 'Your role cannot change orders.' }, 403); }
      }
      if (_route === 'inventory' && !_stf.actions.includes('stock_update')) return J({ error: 'Your role cannot change stock.' }, 403);
    }
    if (p[0] === 'tg-test' && method === 'POST') {
      let st = {}; try { st = JSON.parse((await kv.get('c:settings')) || '{}'); } catch (e) {}
      const tok = String(st.tg_token || '').replace(/\s+/g, ''), chat = String(st.tg_chat || '').replace(/\s+/g, '');
      if (!tok || !chat) return J({ error: 'Add the bot token and chat id in Settings first.' }, 400);
      let ok = false, desc = '';
      try {
        const r = await fetch('https://api.telegram.org/bot' + tok + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: 'NOVRA test alert\nNew order NVEXAMPLE01 - Rs 1,299 - Cash on Delivery\nOpen in admin: ' + (() => { try { return new URL(request.url).origin; } catch (e) { return 'https://novra.pages.dev'; } })() + '/admin/?order=NVEXAMPLE01', disable_web_page_preview: true }) });
        const j = await r.json().catch(() => ({}));
        ok = !!(j && j.ok); desc = (j && (j.description || (j.result && j.result.message_id ? 'sent' : ''))) || '';
      } catch (e) { desc = String(e && e.message || e).slice(0, 120); }
      return J({ ok, description: desc });
    }
    if (p[0] === 'tg-updates' && method === 'POST') {
      let st = {}; try { st = JSON.parse((await kv.get('c:settings')) || '{}'); } catch (e) {}
      const tok = String(st.tg_token || '').replace(/\s+/g, '');
      if (!tok) return J({ error: 'Add the bot token in Settings first.' }, 400);
      try {
        const r = await fetch('https://api.telegram.org/bot' + tok + '/getUpdates?limit=50');
        const j = await r.json().catch(() => ({}));
        if (!j || !j.ok) return J({ ok: false, description: (j && j.description) || 'Telegram said no' }, 200);
        const seen = {};
        (j.result || []).forEach(u => { const c = (u.message && u.message.chat) || (u.edited_message && u.edited_message.chat) || (u.my_chat_member && u.my_chat_member.chat); if (c && c.id != null) seen[c.id] = { id: String(c.id), type: c.type || '', name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.title || c.username || '' }; });
        return J({ ok: true, chats: Object.values(seen) });
      } catch (e) { return J({ ok: false, description: String(e && e.message || e).slice(0, 120) }, 200); }
    }
    if (p[0] === 'catwant' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const cat = cln(b.cat, 40); if (!cat) return J({ error: 'Category missing' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      const ip = String(request.headers.get('cf-connecting-ip') || 'x');
      try { if (kv && await rlHit(kv, 'rl:cw:' + ip, 30, 3600)) return J({ error: 'Too many requests. Please try again later.' }, 429); } catch (e) {}
      const ph = String(b.phone || '').replace(/\D/g, '').slice(-10);
      try { await db.prepare('INSERT INTO catwant(ts,cat,phone) VALUES(?1,?2,?3)').bind(nowS(), cat, ph).run(); } catch (e) {}
      let n = 0; try { const r = await db.prepare('SELECT COUNT(*) AS n FROM catwant WHERE cat=?1').bind(cat).first(); n = (r && r.n) || 0; } catch (e) {}
      return J({ ok: true, count: n });
    }
    if (p[0] === 'catwant-list' && method === 'POST') {
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      let cats = [], recent = [];
      try { cats = (await db.prepare('SELECT cat, COUNT(*) AS n, MAX(ts) AS last FROM catwant GROUP BY cat ORDER BY n DESC').all()).results || []; } catch (e) {}
      try { recent = (await db.prepare('SELECT id,ts,cat,phone FROM catwant ORDER BY id DESC LIMIT 60').all()).results || []; } catch (e) {}
      return J({ cats: cats, recent: recent });
    }
    if (p[0] === 'catwant-del' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const id = Number(b.id) || 0; if (!id) return J({ error: 'Missing id' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      try { await db.prepare('DELETE FROM catwant WHERE id=?1').bind(id).run(); } catch (e) {}
      return J({ ok: true });
    }
    if (p[0] === 'refund-log') {
      const db = await getDb(env);
      if (method === 'GET') {
        let items = [];
        try { items = JSON.parse((await kv.get('c:refundlog')) || '[]'); } catch (e) {}
        return J({ items });
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const add = Array.isArray(b.items) ? b.items : [b];
        let list = [];
        try { list = JSON.parse((await kv.get('c:refundlog')) || '[]'); } catch (e) {}
        for (const x of add.slice(0, 200)) {
          if (!x) continue;
          const ref = String(x.ref == null ? '' : x.ref).replace(/[^0-9A-Za-z_\-]/g, '').slice(0, 40);
          const order = String(x.order == null ? '' : x.order).replace(/[^0-9A-Za-z]/g, '').slice(0, 24);
          if (!ref && !order) continue;
          if (list.some(y => y && y.ref === ref && y.order === order && ref)) continue;
          list.push({ id: 'R' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1000), order, ref, amount: Number(x.amount) || 0, status: cln(x.status, 20) || 'SUCCESS', when: cln(x.when, 24), note: cln(x.note, 200) });
        }
        await kv.put('c:refundlog', JSON.stringify(list.slice(-400)));
        return J({ ok: true, count: list.length });
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'purge-test' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      if (String(b.confirm || '') !== 'DELETE-TEST-DATA') return J({ error: 'Confirm string missing' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      const counts = {};
      const del = async (label, sql) => { try { const r = await db.prepare(sql).run(); counts[label] = (r && r.meta && (r.meta.changes != null ? r.meta.changes : r.meta.rows_written)) || 0; } catch (e) { counts[label] = 'skip'; } };
      await del('orders', 'DELETE FROM orders');
      await del('tickets', 'DELETE FROM tickets');
      await del('ticket_messages', 'DELETE FROM tmsgs');
      await del('coming_soon', 'DELETE FROM catwant');
      await del('otrash', 'DELETE FROM otrash');
      await del('staff_activity', "DELETE FROM audit WHERE action LIKE 'STAFF %'");
      let carts = 0;
      try {
        const ix = JSON.parse((await kv.get('cart:idx')) || '[]');
        for (const x of ix) { if (x && x.cid) { try { await kv.delete('cart:' + x.cid); carts++; } catch (e) {} } }
        await kv.put('cart:idx', '[]');
      } catch (e) {}
      counts.carts = carts;
      let wish = 0;
      try {
        const ci = JSON.parse((await kv.get('idx:cust')) || '[]');
        for (const c of ci) { if (!c || !c.email) continue; const raw = await kv.get('u:' + c.email); if (!raw) continue; let u = {}; try { u = JSON.parse(raw); } catch (e) { continue; } if (Array.isArray(u.wish) && u.wish.length) { u.wish = []; wish++; await kv.put('u:' + c.email, JSON.stringify(u)); } }
      } catch (e) {}
      counts.wishlists = wish;
      let pp = 0;
      try {
        const pidx = JSON.parse((await kv.get('pp:idx')) || '[]');
        for (const x of pidx) { if (x && x.id) { try { await kv.delete('pp:' + x.id); pp++; } catch (e) {} } }
        await kv.put('pp:idx', '[]');
        const fidx = JSON.parse((await kv.get('pf:idx')) || '[]');
        for (const x of fidx) { if (x && x.id) { try { await kv.delete('pf:' + x.id); pp++; } catch (e) {} } }
        await kv.put('pf:idx', '[]');
        for (const pre of ['pp:', 'ppi:']) {
          let cur;
          do {
            const ls = await kv.list({ prefix: pre, cursor: cur });
            for (const k of (ls.keys || [])) { try { await kv.delete(k.name); pp++; } catch (e) {} }
            cur = ls.list_complete ? null : ls.cursor;
          } while (cur);
        }
      } catch (e) {}
      counts.payment_attempts = pp;
      return J({ ok: true, counts });
    }
    // ---- Staff: separate panel logins, roles with per-section and per-action ticks, suspend, activity ----
    if (p[0] === 'staff' && method === 'GET') {
      const list = (await stfList(kv)).map(x => ({ user: x.user, name: x.name || '', contact: x.contact || '', role: x.role, suspended: !!x.suspended, created: x.created || '', last: x.last || '', photo: x.photo || '' }));
      const roles = await stfRoles(kv);
      let act = []; try { const db = await getDb(env); if (db) act = (await db.prepare("SELECT ts,ip,action,path,status,detail FROM audit WHERE action LIKE 'STAFF %' ORDER BY id DESC LIMIT 80").all()).results || []; } catch (e) {}
      return J({ items: list, roles, activity: act });
    }
    if (p[0] === 'staff-save' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      let user = cln(b.user, 60).toLowerCase().replace(/[^a-z0-9._-]/g, '');
      const l = await stfList(kv);
      if (!user && b.name) {
        const dup = l.find(x => x && String(x.name || '').toLowerCase() === String(b.name || '').toLowerCase() && String(x.contact || '') === String(b.contact || ''));
        if (dup) return J({ ok: true, user: dup.user, id: String(dup.user).toUpperCase(), existed: true });
      }
      if (!user) {
        const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for (let t = 0; t < 20; t++) {
          let s = 'NV';
          for (let k = 0; k < 4; k++) s += alpha[Math.floor(Math.random() * alpha.length)];
          if (!l.some(x => x && x.user === s.toLowerCase())) { user = s.toLowerCase(); break; }
        }
      }
      if (user.length < 3) return J({ error: 'Could not make a staff ID. Try again.' }, 400);
      const ix = l.findIndex(x => x && x.user === user);
      if (ix < 0 && String(b.pass || '').length < 6) return J({ error: 'Set a password of at least 6 characters.' }, 400);
      const rec = ix >= 0 ? l[ix] : { user, created: nowS() };
      rec.name = cln(b.name, 60) || rec.name || user;
      rec.contact = cln(b.contact, 80) || rec.contact || '';
      rec.role = cln(b.role, 30) || rec.role || 'packer';
      if (String(b.pass || '').length >= 6) rec.pass = await stfHash(b.pass);
      if (typeof b.photo === 'string' && /^data:image\//.test(b.photo) && b.photo.length < 90000) rec.photo = b.photo;
      if (b.rights && typeof b.rights === 'object') {
        const roles = await stfRoles(kv);
        const rid = rec.role;
        const rr = { id: rid, name: cln(b.roleName, 40) || rid, sections: (Array.isArray(b.rights.sections) ? b.rights.sections : []).map(x => cln(x, 20)).filter(Boolean), actions: (Array.isArray(b.rights.actions) ? b.rights.actions : []).map(x => cln(x, 20)).filter(Boolean) };
        const k2 = roles.findIndex(r => r && r.id === rid);
        if (k2 >= 0) roles[k2] = rr; else roles.push(rr);
        await kv.put('stf:roles', JSON.stringify(roles));
      }
      if (ix >= 0) l[ix] = rec; else l.push(rec);
      await kv.put('stf:list', JSON.stringify(l));
      return J({ ok: true, user: rec.user, id: rec.user.toUpperCase(), items: l.map(x => ({ user: x.user, name: x.name, contact: x.contact, role: x.role, suspended: !!x.suspended, created: x.created || '', photo: x.photo || '' })) });
    }
    if (p[0] === 'otp-gw') {
      const isAdmG = await isAuthed(request, env);
      if (!isAdmG) return J({ error: 'Login needed' }, 401);
      const kvG = env.NOVRA_KV;
      if (!kvG) return J({ error: 'Storage not connected' }, 500);
      if (method === 'GET') {
        const c = await gwCfg(env, kvG);
        let last = null; try { const raw = await kvG.get('otp:last'); if (raw) last = JSON.parse(raw); } catch (e) {}
        return J({ url: c ? c.url : '', has_key: !!(c && c.key), last: last });
      }
      const b = await request.json().catch(() => ({}));
      const url = String(b.url || '').trim(); const key = String(b.key || '').trim();
      if (!url) { await kvG.delete('otp:gw'); return J({ ok: true, cleared: true }); }
      if (!/^https:\/\/[a-z0-9.\-]+(:[0-9]+)?(\/.*)?$/i.test(url)) return J({ error: 'The gateway URL must start with https:// and use a normal host name.' }, 400);
      if (key.length < 8) return J({ error: 'That API key looks too short.' }, 400);
      await kvG.put('otp:gw', JSON.stringify({ url: url, key: key }));
      return J({ ok: true, url: url });
    }
    if (p[0] === 'staff-activity' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const day = String(b.day || '').replace(/[^0-9-]/g, '').slice(0, 10);
      const who = cln(b.user, 60).toLowerCase();
      let rows = [];
      try {
        const db = await getDb(env); if (db) {
          let sql = "SELECT id,ts,action,path,status,detail,edited FROM audit WHERE action LIKE 'STAFF %'" + (day ? " AND ts LIKE ?1" : "") + (who ? " AND detail LIKE ?2" : "") + " ORDER BY id DESC LIMIT 300";
          const runIt = async q2 => { const st = db.prepare(q2); const bound = day && who ? st.bind(day + '%', '%who=' + who + '%') : (day ? st.bind(day + '%') : (who ? st.bind('%who=' + who + '%') : st)); return (await bound.all()).results || []; };
          try { rows = await runIt(sql); } catch (e2) { rows = await runIt(sql.replace(',edited', '')); }
        }
      } catch (e) {}
      if (String(b.action) === 'del') {
        const isAdmD = await isAuthed(request, env);
        if (!isAdmD) return J({ error: 'Only the owner can remove activity.' }, 403);
        const dbD = await getDb(env); if (!dbD) return J({ error: 'Database not connected' }, 500);
        const uD = cln(b.user, 40).toLowerCase();
        if (uD) {
          if (uD === 'admin') return J({ error: 'Owner activity cannot be removed.' }, 400);
          const rs = await dbD.prepare("DELETE FROM audit WHERE action LIKE 'STAFF %' AND lower(action) LIKE ?1").bind('%[' + uD + ']%').run();
          return J({ ok: true, removed: (rs.meta && rs.meta.changes) || 0 });
        }
        const idD = Number(b.id) || 0; if (!idD) return J({ error: 'Missing entry' }, 400);
        await dbD.prepare("DELETE FROM audit WHERE id=?1 AND action LIKE 'STAFF %'").bind(idD).run();
        return J({ ok: true });
      }
      if (String(b.action) === 'edit') {
        const isAdm9 = await isAuthed(request, env);
        if (!isAdm9) return J({ error: 'Only the owner can edit activity.' }, 403);
        const id9 = Number(b.id) || 0; const det9 = cln(b.detail, 300);
        if (!id9) return J({ error: 'Missing entry' }, 400);
        const db9 = await getDb(env); if (!db9) return J({ error: 'Database not connected' }, 500);
        try { await db9.prepare('ALTER TABLE audit ADD COLUMN edited TEXT').run(); } catch (e) {}
        await db9.prepare('UPDATE audit SET detail=?2, edited=?3 WHERE id=?1').bind(id9, det9, nowS() + ' by admin').run();
        return J({ ok: true });
      }
      return J({ rows });
    }
    if (p[0] === 'staff-suspend' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const user = cln(b.user, 60).toLowerCase();
      const l = await stfList(kv); const rec = l.find(x => x && x.user === user);
      if (!rec) return J({ error: 'No staff member with that username.' }, 404);
      rec.suspended = b.suspended !== false;
      await kv.put('stf:list', JSON.stringify(l));
      return J({ ok: true, suspended: rec.suspended });
    }
    if (p[0] === 'staff-msg') {
      const kv = env.NOVRA_KV;
      const isAdm7 = await isAuthed(request, env);
      const stf7 = isAdm7 ? null : await stfFrom(request, env);
      if (method === 'GET') {
        if (!stf7) return J({ items: [] });
        let list7 = []; try { list7 = JSON.parse((await kv.get('stfmsg:' + stf7.user)) || '[]'); } catch (e) {}
        if (!Array.isArray(list7)) list7 = [];
        return J({ items: list7.slice(-30).reverse() });
      }
      const b7 = await request.json().catch(() => ({}));
      if (!isAdm7) {
        if (!stf7) return J({ error: 'Login needed' }, 401);
        let list8 = []; try { list8 = JSON.parse((await kv.get('stfmsg:' + stf7.user)) || '[]'); } catch (e) {}
        if (!Array.isArray(list8)) list8 = [];
        list8 = list8.map(x => ({ ...x, read: true }));
        await kv.put('stfmsg:' + stf7.user, JSON.stringify(list8));
        return J({ ok: true });
      }
      const user7 = String(b7.user || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30);
      const text7 = String(b7.text || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 800);
      if (!user7 || text7.length < 1) return J({ error: 'Pick a member and write a message.' }, 400);
      let list9 = []; try { list9 = JSON.parse((await kv.get('stfmsg:' + user7)) || '[]'); } catch (e) {}
      if (!Array.isArray(list9)) list9 = [];
      list9.push({ id: 'M' + Date.now().toString(36).toUpperCase(), text: text7, ts: nowS(), by: 'owner', read: false });
      await kv.put('stfmsg:' + user7, JSON.stringify(list9.slice(-60)));
      return J({ ok: true });
    }
    if (p[0] === 'staff-remove' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const user = cln(b.user, 60).toLowerCase();
      const l = (await stfList(kv)).filter(x => x && x.user !== user);
      await kv.put('stf:list', JSON.stringify(l));
      try { await kv.delete('stf:seen:' + user); } catch (e) {}
      return J({ ok: true });
    }
    if (p[0] === 'staff-roles' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const roles = (Array.isArray(b.roles) ? b.roles : []).slice(0, 20).map(r => ({ id: cln(r.id, 30).toLowerCase().replace(/[^a-z0-9-]/g, '') || ('r' + rnd(4)), name: cln(r.name, 40) || 'Role', sections: (Array.isArray(r.sections) ? r.sections : []).map(s => cln(s, 20)).filter(Boolean), actions: (Array.isArray(r.actions) ? r.actions : []).map(s => cln(s, 20)).filter(Boolean) }));
      await kv.put('stf:roles', JSON.stringify(roles));
      return J({ ok: true, roles });
    }
    // ---- Fake order protection: block list, per-mobile and per-IP order limits, blocked-attempt log ----
    if (p[0] === 'protection' && method === 'GET') {
      const items = await blkList(kv);
      let log = []; try { const db = await getDb(env); if (db) log = (await db.prepare('SELECT ts,ip,phone,reason,kind FROM blocklog ORDER BY id DESC LIMIT 120').all()).results || []; } catch (e) {}
      return J({ items, log, limits: { mobile: Number((await kv.get('lim:mob')) || 3) || 3, ip: Number((await kv.get('lim:ip')) || 5) || 5 } });
    }
    if (p[0] === 'protection-add' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const ph = String(b.phone || '').replace(/\D/g, '').slice(-10);
      if (ph.length !== 10) return J({ error: 'Enter a 10 digit mobile number' }, 400);
      const list = await blkList(kv), ix = list.findIndex(x => x && x.phone === ph);
      const rec = { phone: ph, reason: cln(b.reason, 120) || 'Blocked by admin', at: nowS() };
      if (ix >= 0) list[ix] = rec; else list.push(rec);
      await kv.put('blk:idx', JSON.stringify(list.slice(-1000)));
      return J({ ok: true, items: list });
    }
    if (p[0] === 'protection-remove' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const ph = String(b.phone || '').replace(/\D/g, '').slice(-10);
      const list = (await blkList(kv)).filter(x => x && x.phone !== ph);
      await kv.put('blk:idx', JSON.stringify(list));
      return J({ ok: true, items: list });
    }
    if (p[0] === 'protection-limits' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const m = Math.max(1, Math.min(50, parseInt(b.mobile) || 3)), i2 = Math.max(1, Math.min(50, parseInt(b.ip) || 5));
      await kv.put('lim:mob', String(m)); await kv.put('lim:ip', String(i2));
      return J({ ok: true, limits: { mobile: m, ip: i2 } });
    }
    // ---- Order trash: deleted orders kept 29 days, restorable ----
    if (p[0] === 'trash' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const rows = (await db.prepare('SELECT id,ts,cid,json FROM otrash ORDER BY ts DESC LIMIT 200').all()).results || [];
      const items = rows.map(r => { let o = {}; try { o = JSON.parse(r.json); } catch (e) {} return { id: r.id, ts: r.ts, cid: r.cid, customer: o.customer || '', phone: o.phone || '', total: o.total || 0, status: o.status || '', date: o.date || '', items: o.items || '' }; });
      const cut = new Date(Date.now() - 29 * 864e5 + 19800000).toISOString().slice(0, 16).replace('T', ' ');
      try { await db.prepare('DELETE FROM otrash WHERE ts < ?1').bind(cut).run(); } catch (e) {}
      return J({ items, keep_days: 29 });
    }
    if (p[0] === 'trash-restore' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const id = cln(b.id, 40);
      if (!id) return J({ error: 'Missing order' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const r = await db.prepare('SELECT json FROM otrash WHERE id=?1').bind(id).first();
      if (!r) return J({ error: 'That order is no longer in the trash.' }, 404);
      const ex = await db.prepare('SELECT id FROM orders WHERE id=?1').bind(id).first();
      if (ex) return J({ error: 'An order with this id already exists.' }, 409);
      let o = {}; try { o = JSON.parse(r.json); } catch (e) { return J({ error: 'That order could not be read.' }, 500); }
      delete o._v;
      try { await db.prepare('INSERT INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, o.cid || '', o.created_ms || Date.now(), o.status || 'Pending Confirmation', JSON.stringify(o)).run(); } catch (e) { return J({ error: 'Could not restore the order.' }, 500); }
      try { if (Array.isArray(o.lines) && o.lines.length) { const st = []; for (const l of o.lines) { const k = ik(l.product, l.color, l.size); st.push(db.prepare('UPDATE inv SET qty=qty-?2, updated=?3 WHERE k=?1 AND qty>=?2').bind(k, l.qty, nowS())); st.push(logSt(db, k, -Number(l.qty || 1), 'restore', id, 'Order restored from trash', 'admin')); } await db.batch(st); } } catch (e) {}
      await db.prepare('DELETE FROM otrash WHERE id=?1').bind(id).run();
      try { await notify(db, 'order', 'Order ' + id + ' was restored from the trash by admin', id); } catch (e) {}
      return J({ ok: true, id });
    }
    // ---- Stock view: dead stock, best sellers, reorder quantity, days of cover, stock value ----
    if (p[0] === 'stock-view' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const inv = (await db.prepare('SELECT k,product,colour,size,qty FROM inv').all()).results || [];
      const rows = (await db.prepare('SELECT id,created,status,json FROM orders').all()).results || [];
      const pv = JSON.parse((await kv.get('c:products')) || '{}');
      const prods = Array.isArray(pv.products) ? pv.products : [];
      const cost = {}, price = {};
      for (const x of prods) { const c = Number(x.cost); if (isFinite(c) && c > 0) cost[x.name] = c; price[x.name] = Number(x.price) || 0; }
      const since = Date.now() - 30 * 864e5, sold = {}, prodSold = {};
      for (const r of rows) {
        if (Number(r.created || 0) < since) continue;
        if (/^(Cancelled|Declined)$/.test(String(r.status || ''))) continue;
        let o = {}; try { o = JSON.parse(r.json); } catch (e) { continue; }
        for (const l of (o.lines || [])) { const k = ik(l.product, l.color || '', l.size || ''); const q = Number(l.qty) || 1; sold[k] = (sold[k] || 0) + q; prodSold[l.product] = (prodSold[l.product] || 0) + q; }
      }
      let vCost = 0, vSale = 0, units = 0;
      const items = inv.map(r => {
        const s30 = sold[r.k] || 0, qty = Number(r.qty) || 0, perDay = s30 / 30;
        const days = perDay > 0 ? Math.floor(qty / perDay) : null;
        const reorder = s30 > qty ? Math.ceil(s30 - qty) : 0;
        const c = cost[r.product], pr = price[r.product] == null ? 0 : price[r.product];
        if (c != null) vCost += qty * c; vSale += qty * pr; units += qty;
        return { product: r.product, colour: r.colour || '', size: r.size || '', qty, sold30: s30, days, reorder, dead: qty > 0 && s30 === 0, cost: c == null ? null : c, price: pr, value_cost: c == null ? null : qty * c, value_sale: qty * pr };
      });
      const best = Object.keys(prodSold).map(n => ({ product: n, sold30: prodSold[n] })).sort((a, b) => b.sold30 - a.sold30).slice(0, 12);
      return J({ items, best, totals: { units, value_cost: Math.round(vCost), value_sale: Math.round(vSale), skus: items.length, dead: items.filter(x => x.dead).length, reorder: items.filter(x => x.reorder > 0).length }, days: 30 });
    }
    // ---- Customer fraud check: own order history, delivered vs cancelled, safe rate ----
    if (p[0] === 'fraud' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const rows = (await db.prepare('SELECT id,created,status,json FROM orders').all()).results || [];
      const blocks = await blkList(kv);
      const map = {};
      for (const r of rows) {
        let o = {}; try { o = JSON.parse(r.json); } catch (e) { continue; }
        const ph = String(o.phone || '').replace(/\D/g, '').slice(-10) || ('x' + r.id);
        const m = map[ph] || (map[ph] = { phone: ph, name: '', orders: 0, delivered: 0, cancelled: 0, open: 0, value: 0, last: '', orders_list: [] });
        const st = String(r.status || o.status || '');
        m.orders++; m.value += Number(o.total) || 0;
        if (st === 'Delivered') m.delivered++; else if (/^(Cancelled|Declined)$/.test(st)) m.cancelled++; else m.open++;
        const d = String(o.date || ''); if (d > m.last) m.last = d;
        if (!m.name && o.customer) m.name = o.customer;
        m.orders_list.push({ id: r.id, date: d, status: st, total: Number(o.total) || 0 });
      }
      const items = Object.keys(map).map(k => {
        const m = map[k];
        m.orders_list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        m.orders_list = m.orders_list.slice(0, 12);
        m.safe = m.orders ? Math.round((m.delivered / m.orders) * 100) : 0;
        m.cancel_rate = m.orders ? Math.round((m.cancelled / m.orders) * 100) : 0;
        m.blocked = !!blocks.find(x => x && x.phone === m.phone);
        return m;
      }).sort((a, b) => b.cancel_rate - a.cancel_rate || b.orders - a.orders);
      return J({ items });
    }
    if (p[0] === 'push' && kv) {
      const st0 = JSON.parse((await kv.get('c:settings')) || '{}');
      if (method === 'GET') { const subs = await pushList(kv); return J({ on: st0.push_on !== false, count: subs.length }); }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        if (b.action === 'toggle') { st0.push_on = !!b.on; await kv.put('c:settings', JSON.stringify(st0)); return J({ ok: true, on: st0.push_on }); }
        if (b.action === 'send') {
          if (st0.push_on === false) return J({ error: 'Notifications are switched off. Turn them on first.' }, 400);
          const title = cln(b.title, 80) || 'NOVRA'; const body = cln(b.body, 160); const url = /^\//.test(String(b.url || '')) ? String(b.url).slice(0, 200) : '/';
          if (body.length < 2) return J({ error: 'Write the message first' }, 400);
          const img = pushAbs(new URL(request.url).origin, b.image); const btn = cln(b.btn, 30) || 'Buy Now';
          const r = await pushSend(env, kv, richPayload({ title, body, url, image: img, btn: (img || url !== '/') ? btn : '', tag: 'a' + Date.now() }));
          return J(Object.assign({ ok: true }, r));
        }
      }
      return J({ error: 'Bad request' }, 400);
    }
    if (p[0] === 'webauthn' && kv) {
      const list = JSON.parse((await kv.get('wa:list')) || '[]');
      if (p[1] === 'list' && method === 'GET') return J({ items: list });
      if (p[1] === 'remove' && method === 'POST') { const b = await request.json().catch(() => ({})); const nl = list.filter(x => x.id !== b.id); await kv.delete('wa:c:' + b.id); await kv.put('wa:list', JSON.stringify(nl)); return J({ ok: true, items: nl }); }
      if (p[1] === 'reg-options' && method === 'POST') { if (list.length >= 5) return J({ error: 'Remove an old passkey first (limit 5).' }, 400); const ch = b64u(crypto.getRandomValues(new Uint8Array(32))); await kv.put('wach:' + ch, 'reg', { expirationTtl: 180 });
        return J({ challenge: ch, rp: { name: 'Novra Admin', id: new URL(request.url).hostname }, user: { id: b64u(enc.encode('novra-admin')), name: String(env.ADMIN_USER || 'admin'), displayName: 'Novra Admin' }, exclude: list.map(x => x.id) }); }
      if (p[1] === 'reg-verify' && method === 'POST') { try {
        const b = await request.json().catch(() => ({})); await waCheckClient(kv, b.clientDataJSON, 'webauthn.create', request);
        const att = cborDec(unb64u(b.attestationObject)); const ad = att.get('authData'); await waCheckAuth(ad, request, true);
        let i = 37 + 16; const idLen = (ad[i] << 8) | ad[i + 1]; i += 2; const cid = b64u(ad.slice(i, i + idLen)); i += idLen; const key = cborDec(ad.slice(i)); const alg = key.get(3); let cred;
        if (alg === -7 && key.get(1) === 2 && key.get(-1) === 1) cred = { alg, x: b64u(key.get(-2)), y: b64u(key.get(-3)) }; else if (alg === -257) cred = { alg, n: b64u(key.get(-1)), e: b64u(key.get(-2)) }; else return J({ error: 'This device key type is not supported.' }, 400);
        if (list.some(x => x.id === cid)) return J({ error: 'This passkey is already added.' }, 409);
        const nm = cln(b.name, 40) || 'Passkey'; cred.count = (ad[33] << 24 | ad[34] << 16 | ad[35] << 8 | ad[36]) >>> 0; cred.name = nm; cred.created = nowS();
        await kv.put('wa:c:' + cid, JSON.stringify(cred)); list.push({ id: cid, name: nm, created: cred.created }); await kv.put('wa:list', JSON.stringify(list)); return J({ ok: true, items: list });
      } catch (e) { return J({ error: 'Could not add the passkey. ' + String(e.message || '').slice(0, 80) }, 400); } }
    }
    if (p[0] === 'pp-release' && method === 'POST') { const b = await request.json().catch(() => ({})); const db = await getDb(env); const ix = JSON.parse((await kv.get('pp:idx')) || '[]'); const done = []; for (const x of ix) { if (b.only && !b.only.includes(x.id)) continue; const raw = await kv.get('pp:' + x.id); if (!raw) continue; const pp = JSON.parse(raw); if (!(pp.rec && pp.rec.test_payment)) continue; const dup = await db.prepare("SELECT 1 AS d FROM inv_log WHERE ref=?1 AND kind='cancel' LIMIT 1").bind(x.id).first(); if (!dup) await restock(db, pp.olines, x.id, 'cancel', 'Test payment released'); await ppDrop(kv, x.id); done.push(x.id); } return J({ ok: true, released: done }); }
    if (p[0] === 'cf-order' && method === 'GET') {
      const id = String(new URL(request.url).searchParams.get('id') || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 40);
      if (!id) return J({ error: 'Missing id' }, 400);
      const c = await cfCfg(env, kv); if (!c) return J({ error: 'Cashfree is not configured' }, 400);
      let o = null, pl = null, st = 0;
      try { const r = await fetch(c.base + '/orders/' + encodeURIComponent(id), { headers: cfH(c) }); st = r.status; o = await r.json().catch(() => null); } catch (e) { return J({ error: 'Could not reach Cashfree' }, 502); }
      try { const r2 = await fetch(c.base + '/orders/' + encodeURIComponent(id) + '/payments', { headers: cfH(c) }); pl = await r2.json().catch(() => null); } catch (e) {}
      return J({ mode: c.live ? 'live' : 'sandbox', http: st, order: o, payments: Array.isArray(pl) ? pl.map(x => ({ payment_id: x.cf_payment_id, status: x.payment_status, amount: x.payment_amount, method: x.payment_group || x.payment_method, at: x.payment_time })) : pl });
    }
    if (p[0] === 'cf-hooks' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      try { await db.prepare('CREATE TABLE IF NOT EXISTS cfhook(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, order_id TEXT, event TEXT, sig TEXT, result TEXT)').run(); } catch (e) {}
      const rows = (await db.prepare('SELECT ts,order_id,event,sig,result FROM cfhook ORDER BY id DESC LIMIT 50').all()).results || [];
      return J({ items: rows });
    }
    if (p[0] === 'cf-keys') {
      if (method === 'GET') { const c = await cfCfg(env, kv); return J({ configured: !!c, mode: c && c.live ? 'live' : 'sandbox', live_keys_saved: !!(await kv.get('sec:cfl')), test_keys_saved: !!(await kv.get('sec:cf')) }); }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        if (b.mode) { if (!['live', 'sandbox'].includes(b.mode)) return J({ error: 'Mode must be live or sandbox' }, 400); if (b.mode === 'live' && !(await kv.get('sec:cfl'))) return J({ error: 'Live keys are not saved yet' }, 400); await kv.put('cf:mode', b.mode); return J({ ok: true, mode: b.mode }); }
        const id = String(b.id || '').trim(), secret = String(b.secret || '').trim(); if (!id || !secret) return J({ error: 'Missing keys' }, 400);
        if (b.live === true) { if (id.startsWith('TEST')) return J({ error: 'That looks like a test key' }, 400); await kv.put('sec:cfl', JSON.stringify({ id, secret })); return J({ ok: true, saved: 'live' }); }
        if (!id.startsWith('TEST')) return J({ error: 'Test keys must start with TEST' }, 400); await kv.put('sec:cf', JSON.stringify({ id, secret })); return J({ ok: true, saved: 'test' });
      }
    }
    if (p[0] === 'customers' && !p[1] && method === 'GET') return J({ items: JSON.parse((await kv.get('idx:cust')) || '[]') });
    if (p[0] === 'giveaway' && (method === 'GET' || method === 'POST')) {
      const gv = JSON.parse((await kv.get('c:giveaway')) || '{}');
      const st = await custStats(env, 0);
      const ids = Object.keys(st).filter(id => (st[id].spent || 0) > 0);
      ids.sort((a, b2) => (st[b2].spent || 0) - (st[a].spent || 0));
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const by = {}; ix.forEach(c => { by[c.id] = c; });
      const top = ids[0];
      const winner = top ? { id: top, name: (by[top] && by[top].name) || 'Unknown customer', phone: (by[top] && by[top].phone) || '', total: st[top].spent || 0, orders: st[top].orders || 0 } : null;
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        if (b.given) {
          if (!winner) return J({ error: 'No orders yet, so there is nobody to mark.' }, 400);
          gv.cur = { given: true, at: nowS(), name: winner.name, total: winner.total, orders: winner.orders };
        } else { delete gv.cur; }
        await kv.put('c:giveaway', JSON.stringify(gv));
        return J({ ok: true, given: !!b.given });
      }
      return J({ winner, prize: 2000, given: !!(gv.cur && gv.cur.given), givenAt: (gv.cur && gv.cur.at) || '', givenName: (gv.cur && gv.cur.name) || '' });
    }
    if (p[0] === 'leaderboard' && method === 'GET') {
      const want = String(new URL(request.url).searchParams.get('period') || '').toLowerCase();
      const period = want === 'month' ? 'month' : want === 'all' ? 'all' : (((await kv.get('c:rewardperiod')) || 'all') === 'month' ? 'month' : 'all');
      const nowI = new Date(Date.now() + 19800000);
      const sinceMs = period === 'month' ? Date.UTC(nowI.getUTCFullYear(), nowI.getUTCMonth(), 1) - 19800000 : 0;
      const st = await custStats(env, sinceMs);
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const by = {}; ix.forEach(c => { by[c.id] = c; });
      const items = Object.keys(st).map(id => ({ id, stats: st[id], cust: by[id] || {} }))
        .filter(x => x.stats.spent > 0 || x.stats.orders > 0)
        .sort((a, b) => b.stats.spent - a.stats.spent)
        .slice(0, 50)
        .map((x, i) => ({ rank: i + 1, id: x.id, name: x.cust.name || 'Unknown customer', email: x.cust.email || '', phone: x.cust.phone || '', orders: x.stats.orders, spent: x.stats.spent, cancelled: x.stats.cancelled, returned: x.stats.returned, last: x.stats.last ? new Date(Number(x.stats.last)).toISOString().slice(0, 10) : '' }));
      return J({ items, period, since: sinceMs ? new Date(sinceMs + 19800000).toISOString().slice(0, 10) : '', prize: 2000 });
    }
    if (p[0] === 'refcodes' && p[1] === 'migrate' && method === 'POST') {
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]');
      let changed = 0, kept = 0, skipped = 0;
      for (const c of ix) {
        const em = c.email; if (!em) { skipped++; continue; }
        const raw = await kv.get('u:' + em); if (!raw) { skipped++; continue; }
        const u = JSON.parse(raw);
        const old = String(u.refcode || '');
        if (old && !/^NV[A-Z0-9]{4,6}$/.test(old)) { skipped++; continue; }
        const code = await newRefCode(kv, u.name);
        u.refcode = code;
        await kv.put('u:' + em, JSON.stringify(u));
        await kv.put('rc:' + code, em);
        if (old) { await kv.put('rc:' + old, em); kept++; }
        changed++;
      }
      return J({ ok: true, changed, kept, skipped });
    }
    if (p[0] === 'custstats' && method === 'GET') {
      const period = String(new URL(request.url).searchParams.get('period') || '').toLowerCase() === 'month' ? 'month' : 'all';
      const nowI = new Date(Date.now() + 19800000);
      const sinceMs = period === 'month' ? Date.UTC(nowI.getUTCFullYear(), nowI.getUTCMonth(), 1) - 19800000 : 0;
      return J({ stats: await custStats(env, sinceMs), period });
    }
    if (p[0] === 'rewardperiod' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const v = b.period === 'month' ? 'month' : 'all';
      await kv.put('c:rewardperiod', v);
      return J({ ok: true, period: v });
    }
    if (p[0] === 'coins' && p[1] === 'list' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ items: [], cap: 10 });
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]');
      const rows = (await db.prepare('SELECT cid, SUM(delta) AS bal, COUNT(*) AS n, MAX(ts) AS last FROM coins GROUP BY cid').all()).results || [];
      const byId = {}; rows.forEach(r => byId[r.cid] = r);
      const items = ix.map(c => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, balance: Number((byId[c.id] || {}).bal) || 0, entries: Number((byId[c.id] || {}).n) || 0, last: (byId[c.id] || {}).last || '' }));
      const ledger = (await db.prepare('SELECT ts,cid,delta,kind,ref,note FROM coins ORDER BY id DESC LIMIT 60').all()).results || [];
      return J({ items, ledger, cap: await coinCapOf(kv) });
    }
    if (p[0] === 'coins' && p[1] === 'purge' && method === 'POST') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const ids = ix.map(c => c.id).filter(Boolean);
      const b0 = await db.prepare('SELECT COUNT(*) AS n FROM coins').first(); const before = Number((b0 || {}).n) || 0;
      if (ids.length) { const ph = ids.map((_, i) => '?' + (i + 1)).join(','); await db.prepare('DELETE FROM coins WHERE cid NOT IN (' + ph + ')').bind(...ids).run(); }
      else await db.prepare('DELETE FROM coins').run();
      const b1 = await db.prepare('SELECT COUNT(*) AS n FROM coins').first(); const left = Number((b1 || {}).n) || 0;
      return J({ ok: true, removed: before - left, left });
    }
    if (p[0] === 'coins' && p[1] === 'grant' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const em = cln(b.email, 120).toLowerCase(); const delta = Math.round(Number(b.delta) || 0);
      if (!delta) return J({ error: 'Enter a coin amount' }, 400);
      const raw = await kv.get('u:' + em); if (!raw) return J({ error: 'No such customer' }, 404); const u = JSON.parse(raw);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      await coinAdd(db, u.id, delta, 'admin', 'adm' + Date.now().toString(36), cln(b.note, 120) || 'Adjusted by admin');
      return J({ ok: true, balance: await coinBal(db, u.id) });
    }
    if (p[0] === 'custtest' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const id = String(b.id || '').slice(0, 40); if (!id) return J({ error: 'Missing customer' }, 400);
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const at = ix.find(x => x.id === id);
      if (!at) return J({ error: 'Customer not found' }, 404);
      const key = 'u:' + at.email; const raw = await kv.get(key); if (!raw) return J({ error: 'Customer record not found' }, 404);
      const u = JSON.parse(raw); u.test = !!b.test; await kv.put(key, JSON.stringify(u));
      at.test = !!b.test; await kv.put('idx:cust', JSON.stringify(ix));
      return J({ ok: true, id, test: !!b.test });
    }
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
    if (p[0] === 'c' && method === 'GET' && p[1] === 'orders') { const od = await ordList(env, kv); const pvv = JSON.parse((await kv.get('c:products')) || '{"products":[]}').products; return J({ items: od.items.map(o => bclean(o, pvv)), server_now: Date.now() }); }
    if (p[0] === 'reviews' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ items: [] });
      const rows = (await db.prepare('SELECT id,ts,cid,name,product,rating,body,status,order_id FROM reviews ORDER BY id DESC LIMIT 300').all()).results || [];
      return J({ items: rows });
    }
    if (p[0] === 'reviews' && p[1] === 'act' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const id = cln(b.id, 40), act2 = cln(b.action, 20);
      if (!['approve', 'reject', 'delete'].includes(act2)) return J({ error: 'Unknown action' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      if (act2 === 'delete') await db.prepare('DELETE FROM reviews WHERE id=?1').bind(id).run();
      else await db.prepare('UPDATE reviews SET status=?2, updated=?3 WHERE id=?1').bind(id, act2 === 'approve' ? 'approved' : 'rejected', nowS()).run();
      return J({ ok: true });
    }
    if (p[0] === 'offers' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ items: [] });
      const rows = (await db.prepare('SELECT id,ts,cid,phone,name,product,channel,kind,coupon,discount,note FROM offers ORDER BY id DESC LIMIT 1000').all()).results || [];
      return J({ items: rows });
    }
    if (p[0] === 'offers' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const kind = cln(b.kind, 20);
      if (!['opened', 'sent'].includes(kind)) return J({ error: 'Unknown action' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      await db.prepare('INSERT INTO offers(ts,cid,phone,name,product,channel,kind,coupon,discount,note) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)')
        .bind(nowS(), cln(b.cid, 40), cln(b.phone, 20), cln(b.name, 80), cln(b.product, 120), cln(b.channel, 10), kind, cln(b.coupon, 30), cln(b.discount, 10), cln(b.note, 120)).run();
      return J({ ok: true });
    }
    if (p[0] === 'consent' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const cid = cln(b.cid, 40), on = b.mkt === true;
      if (!cid) return J({ error: 'Missing customer' }, 400);
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const rec = ix.find(c => c && c.id === cid);
      const email = rec ? rec.email : '';
      if (!email) return J({ error: 'Customer not found' }, 404);
      const raw = await kv.get('u:' + email); if (!raw) return J({ error: 'Customer not found' }, 404);
      let u = {}; try { u = JSON.parse(raw); } catch (e) { return J({ error: 'Customer record is unreadable' }, 500); }
      u.mkt = on; u.mkt_at = on ? nowS() : '';
      await kv.put('u:' + email, JSON.stringify(u));
      return J({ ok: true, mkt: on });
    }
    if (p[0] === 'wanted' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ items: [] });
      const rows = (await db.prepare('SELECT id,ts,cid,name,phone,product,size,colour,status,note FROM wanted ORDER BY id DESC LIMIT 500').all()).results || [];
      return J({ items: rows });
    }
    if (p[0] === 'wanted' && p[1] === 'act' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const id = Number(b.id) || 0, a2 = cln(b.action, 20);
      if (!['contacted', 'done', 'delete'].includes(a2)) return J({ error: 'Unknown action' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      if (a2 === 'delete') await db.prepare('DELETE FROM wanted WHERE id=?1').bind(id).run();
      else await db.prepare('UPDATE wanted SET status=?2, updated=?3 WHERE id=?1').bind(id, a2, nowS()).run();
      return J({ ok: true });
    }
    if (p[0] === 'referrals' && method === 'GET') {
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const people = [];
      for (const c of ix.slice(0, 500)) { if (!c || !c.email) continue; const raw = await kv.get('u:' + c.email); if (!raw) continue; let u = {}; try { u = JSON.parse(raw); } catch (e) {} people.push({ name: u.name || c.name || '', phone: u.phone || c.phone || '', email: c.email || u.email || '', code: u.refcode || '', referred_by: u.referred_by || '', created: u.created || c.created || '', test: !!c.test }); }
      const byCode = {}; const codeByEmail = {}; people.forEach(p => { if (p.code) byCode[p.code] = { code: p.code, owner: p.name, phone: p.phone, count: 0, referred: [] }; if (p.email) codeByEmail[p.email] = p.code; });
      // an old code that was shared before the rename still resolves through rc:<code>; credit the owner's current code
      for (const p of people) { if (!p.referred_by) continue; let oc = p.referred_by; if (!byCode[oc]) { try { const em = await kv.get('rc:' + oc); const cur = em ? codeByEmail[em] : ''; if (cur && byCode[cur]) oc = cur; } catch (e) {} } if (byCode[oc]) { byCode[oc].count++; byCode[oc].referred.push({ name: p.name, created: p.created, via: p.referred_by }); } }
      const list = Object.values(byCode).sort((a, b) => b.count - a.count);
      return J({ items: list, people: people.map(p => ({ name: p.name, code: p.code, referred_by: p.referred_by, created: p.created })) });
    }
    if (p[0] === 'carts' && method === 'GET') {
      const ix = JSON.parse((await kv.get('cart:idx')) || '[]'); const out = [];
      for (const x of ix.slice(-200)) { const raw = await kv.get('cart:' + x.cid); if (!raw) continue; try { const r = JSON.parse(raw); if (Date.now() - (r.at || 0) > 30 * 864e5) continue; out.push(r); } catch (e) {} }
      out.sort((a, b) => (b.at || 0) - (a.at || 0));
      return J({ items: out.map(x => ({ ...x, mkt: !!x.mkt })) });
    }
    if (p[0] === 'wishlists' && method === 'GET') {
      const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const out = [];
      for (const c of ix.slice(0, 300)) { if (!c || !c.email) continue; const raw = await kv.get('u:' + c.email); if (!raw) continue; let u = {}; try { u = JSON.parse(raw); } catch (e) {} const w = Array.isArray(u.wish) ? u.wish.filter(Boolean) : []; if (w.length) out.push({ cid: u.id || c.id, name: u.name || c.name, phone: u.phone || c.phone, wish: w, test: !!c.test, mkt: !!u.mkt }); }
      return J({ items: out });
    }
    if (p[0] === 'order-reopen' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const id = cln(b.id, 40);
      if (!id) return J({ error: 'Missing order' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const res = await ordTx(env, kv, id, o => {
        if (!['Cancelled', 'Declined'].includes(o.status)) return 'Only a cancelled or declined order can be reset. This one is ' + o.status + '.';
        const was = o.status;
        const everConfirmed = (o.history || []).some(h => h && ['Confirmed', 'Packing', 'Shipped', 'Out for Delivery', 'Delivered'].includes(h.status));
        const to = everConfirmed ? 'Confirmed' : 'Pending Confirmation';
        o.status = to;
        o.history = (o.history || []).concat([{ ts: nowSec(), at: Date.now(), status: to, by: 'admin', note: 'Cancelled order reset to ' + to + ' (was ' + was + ')' }]);
        o.reopened = (o.reopened || []).concat([{ at: nowS(), from: was, to }]);
        o.cancel_reason = ''; o.cancelled_at = '';
        return null;
      });
      if (res.error) return J({ error: res.error }, res.code || 400);
      const o = res.order;
      try { if (Array.isArray(o.lines) && o.lines.length) { const st = []; for (const l of o.lines) { const k = ik(l.product, l.color, l.size); st.push(db.prepare('UPDATE inv SET qty=qty-?2, updated=?3 WHERE k=?1 AND qty>=?2').bind(k, l.qty, nowS())); st.push(logSt(db, k, -l.qty, 'reset', o.id, 'Order reset by admin', 'admin')); } if (st.length) await db.batch(st); const x = await ordGet(db, o.id); if (x) { const v = x._v; x.restocked = false; await ordCas(db, x, v); } } } catch (e) {}
      try { if (o.cid) await cnotify(db, o.cid, 'Order ' + id + ' is active again: ' + o.status); } catch (e) {}
      try { await notify(db, 'order', 'Cancelled order ' + id + ' was reset to ' + o.status + ' by admin', id); } catch (e) {}
      return J({ ok: true, id, status: o.status });
    }
    if (p[0] === 'order-remove' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const id = cln(b.id, 40);
      if (!id) return J({ error: 'Missing order' }, 400);
      if (String(b.confirm || '').trim().toUpperCase() !== id.toUpperCase()) return J({ error: 'Type the order id exactly to confirm.' }, 400);
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const o = await ordGet(db, id); if (!o) return J({ error: 'Order not found' }, 404);
      try { if (Array.isArray(o.lines) && o.lines.length && !o.restocked) await restock(db, o.lines, o.id, 'cancel', 'Order removed by admin'); } catch (e) {}
      try { await coinReverse(db, o); } catch (e) {}
      try { await db.prepare('INSERT OR REPLACE INTO otrash(id,ts,cid,json) VALUES(?1,?2,?3,?4)').bind(id, nowS(), o.cid || '', JSON.stringify(o)).run(); } catch (e) {}
      const r = await db.prepare('DELETE FROM orders WHERE id=?1 AND ver=?2').bind(id, o._v).run();
      if (!(r.meta && r.meta.changes)) return J({ error: 'The order changed while deleting. Please try again.' }, 409);
      try { await notify(db, 'order', 'Order ' + id + ' was removed by admin', id); } catch (e) {}
      return J({ ok: true, id });
    }
    if (p[0] === 'orderfeed' && method === 'GET') { const od = await ordList(env, kv); const items = (od.items || []).slice(0, 12).map(o => ({ id: o.id, customer: o.customer || '', total: Number(o.total) || 0, status: o.status || '', date: o.date || '' }));
      let tks = []; try { const db = await getDb(env); if (db) { await ensureHt(db); tks = ((await db.prepare("SELECT t.id,t.updated,t.subject,t.customer,t.phone,t.source FROM htickets t WHERE ((t.status='Open' AND (SELECT who FROM hmessages WHERE tid=t.id ORDER BY id DESC LIMIT 1)='customer') OR (t.source='escalation' AND t.status='New')) ORDER BY t.updated DESC LIMIT 30").all()).results || []); } } catch (e) {}
      return J({ count: (od.items || []).length, items, tickets: tks, server_now: Date.now() }); }
    if (p[0] === 'couponreset' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const c = String(b.code || '').trim().toUpperCase();
      if (!c) return J({ error: 'Missing code' }, 400);
      await kv.put('cpn:' + c, JSON.stringify({ used: 0, last: nowS(), reset_by: 'admin' }));
      return J({ ok: true, code: c, used: 0 });
    }
    if (p[0] === 'couponuse' && method === 'GET') { const c = String(new URL(request.url).searchParams.get('code') || '').toUpperCase(); const r = await cpnGet(kv, c); return J({ code: c, used: Number(r.used) || 0, last: r.last || '' }); }
    if (p[0] === 'manual-order' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const name = cln(b.customer, 80), phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
      const pay = cln(b.payment, 40) || 'Cash on Delivery';
      const lines = Array.isArray(b.lines) ? b.lines.filter(l => l && l.product).map(l => ({ product: cln(l.product, 120), qty: Math.max(1, Math.min(99, Math.round(Number(l.qty) || 1))), size: cln(l.size, 20), color: cln(l.color, 40), price: Math.max(0, Number(l.price) || 0) })) : [];
      if (!name) return J({ error: 'Customer name is required' }, 400);
      if (!lines.length) return J({ error: 'Add at least one item' }, 400);
      const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
      const shipping = Math.max(0, Number(b.shipping) || 0);
      const total = Math.max(0, Math.round((subtotal + shipping) * 100) / 100);
      const status = ['Confirmed', 'Packing', 'Shipped', 'Out for Delivery', 'Delivered'].includes(b.status) ? b.status : 'Confirmed';
      const id = 'NV' + Date.now().toString(36).toUpperCase() + rnd(1).toUpperCase();
      const nowMs = Date.now();
      const rec = { id, created_ms: nowMs, manual: true, lines, history: [{ ts: nowSec(), at: nowMs, status, by: 'admin' }], shipping, customer: name, phone, email: cln(b.email, 120), cid: cln(b.cid, 40), subtotal, discount: 0, coupon: '', coins_used: 0, coins_earned: 0, fees_total: 0, platform_fee: 0, cod_fee: 0, items: lines.map(l => l.product + ' x' + l.qty + (l.size ? ' | size ' + l.size : '') + (l.color ? ' | colour ' + l.color : '')).join('\n'), address: cln(b.address, 400), total, payment: pay, status, date: new Date(nowMs + 19800000).toISOString().slice(0, 16).replace('T', ' '), pay_status: /cash on delivery/i.test(pay) ? 'COD' : 'Paid (manual entry)', note: cln(b.note, 300) };
      const st = []; for (const l of lines) { const k = ik(l.product, l.color, l.size); st.push(db.prepare('UPDATE inv SET qty=qty-?2, updated=?3 WHERE k=?1 AND qty>=?2').bind(k, l.qty, nowS())); st.push(logSt(db, k, -l.qty, 'manual', id, 'Manual order', 'admin')); }
      try { if (st.length) await db.batch(st); } catch (e) {}
      try { await db.prepare('INSERT INTO orders(id,cid,created,status,ver,json) VALUES(?1,?2,?3,?4,0,?5)').bind(id, rec.cid || '', nowMs, status, JSON.stringify(rec)).run(); } catch (e) { return J({ error: 'Could not save the order' }, 500); }
      try { const sm = JSON.parse((await kv.get('c:sold3')) || '{}'); for (const l of lines) sm[l.product] = Number(sm[l.product] || 0) + l.qty; await kv.put('c:sold3', JSON.stringify(sm)); } catch (e) {}
      await notify(db, 'order', 'Manual order ' + id + ' for ' + name + ' (Rs ' + total + ', ' + pay + ')', id);
      return J({ ok: true, id, total });
    }
    if (p[0] === 'unpaid' && method === 'GET') { const pvv = JSON.parse((await kv.get('c:products')) || '{"products":[]}').products; return J({ items: await ppUnpaid(env, kv, null, pvv) }); }
    if (p[0] === 'cancel-request') {
      const db = await getDb(env); if (!db) return J({ error: 'Storage not connected' }, 500);
      try { await db.prepare('CREATE TABLE IF NOT EXISTS creq(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, order_id TEXT, user TEXT, reason TEXT, status TEXT)').run(); } catch (e) {}
      const isAdm2 = await isAuthed(request, env);
      if (method === 'GET') {
        const stf = isAdm2 ? null : await stfFrom(request, env);
        if (!isAdm2 && !stf) return J({ error: 'Login needed' }, 401);
        const rows = isAdm2
          ? ((await db.prepare('SELECT id,ts,order_id,user,reason,status FROM creq ORDER BY id DESC LIMIT 100').all()).results || [])
          : ((await db.prepare('SELECT id,ts,order_id,user,reason,status FROM creq WHERE user=?1 ORDER BY id DESC LIMIT 50').bind(stf.user).all()).results || []);
        return J({ items: rows });
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const act2 = String(b.action || 'raise');
        if (act2 === 'raise') {
          const stf = await stfFrom(request, env);
          if (!isAdm2) {
            if (!stf) return J({ error: 'Login needed' }, 401);
            if (!stf.actions.includes('cancel_request')) return J({ error: 'Your role cannot raise cancel requests.' }, 403);
          }
          const oid = cln(b.order, 40); if (!/^NV[A-Z0-9]+$/.test(oid)) return J({ error: 'Pick an order first.' }, 400);
          const reason = cln(b.reason, 300); if (reason.length < 3) return J({ error: 'Write why the order should be cancelled.' }, 400);
          const who = isAdm2 ? 'admin' : stf.user;
          const dupe = await db.prepare("SELECT 1 AS d FROM creq WHERE order_id=?1 AND status='open' LIMIT 1").bind(oid).first();
          if (dupe) return J({ error: 'A cancel request for this order is already waiting.' }, 409);
          await db.prepare('INSERT INTO creq(ts,order_id,user,reason,status) VALUES(?1,?2,?3,?4,?5)').bind(nowS(), oid, who, reason, 'open').run();
          try { await notify(db, 'order', 'Cancel request for ' + oid + ' from ' + who + ': ' + reason, oid); } catch (e) {}
          return J({ ok: true });
        }
        if (!isAdm2) return J({ error: 'Only the owner can approve or reject a cancel request.' }, 403);
        const rid = Number(b.id) || 0; if (!rid) return J({ error: 'Missing request' }, 400);
        const row = await db.prepare('SELECT id,order_id,status FROM creq WHERE id=?1').bind(rid).first();
        if (!row) return J({ error: 'Request not found' }, 404);
        if (act2 === 'reject') { await db.prepare("UPDATE creq SET status='rejected' WHERE id=?1").bind(rid).run(); return J({ ok: true, status: 'rejected' }); }
        if (act2 !== 'approve') return J({ error: 'Unknown action' }, 400);
        const res = await ordTx(env, kv, row.order_id, o => { if (!['Pending Confirmation', 'Confirmed', 'Packing'].includes(o.status)) return 'This order is ' + o.status + ' and cannot be cancelled.'; o.status = 'Cancelled'; o.cancel_reason = 'Customer Request'; o.cancel_note = 'Approved from a support cancel request'; o.history = (o.history || []).concat({ ts: nowSec(), at: Date.now(), status: 'Cancelled', by: 'admin', reason: 'Support cancel request approved' }); return null; });
        if (res.error) return J({ error: res.error }, res.code);
        try { await ordFinish(db, res.order, res.before, row.order_id, 'admin'); } catch (e) {}
        try { if (res.order.pay_ref) await autoRefund(env, kv, row.order_id); } catch (e) {}
        await db.prepare("UPDATE creq SET status='approved' WHERE id=?1").bind(rid).run();
        return J({ ok: true, status: 'approved' });
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'order-action' && method === 'POST') {
      const b = await request.json().catch(() => ({})); const id = cln(b.id, 40), act = cln(b.action, 20); const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const reasonIn = cln(b.reason, 40), custom = cln(b.note, 300);
      const stamp = (o, st, extra) => { o.status = st; o.history = (o.history || []).concat(Object.assign({ ts: nowSec(), at: Date.now(), status: st, by: 'admin' }, extra || {})); };
      if (act === 'refund-sync') {
        const c = await cfCfg(env, kv); if (!c) return J({ error: 'Payment keys not available' }, 409);
        const r = await fetch(c.base + '/orders/' + encodeURIComponent(id) + '/refunds/RF_' + encodeURIComponent(id), { headers: cfH(c) }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {}; const stt = String(j.refund_status || '').toUpperCase();
        if (!r || !r.ok || !stt) return J({ error: 'Could not read refund status', code: r && r.status, detail: String(j.message || '').slice(0, 120) }, 502);
        await ordTx(env, kv, id, x => { x.refund_status = stt; x.refund_synced_at = nowSec(); });
        return J({ ok: true, status: stt, processed_at: j.processed_at || '', cf_refund_id: j.cf_refund_id || '' });
      }
      if (act === 'refund-retry') { const r = await autoRefund(env, kv, id, true); return J({ ok: !r.error && !r.skipped, ...r }, r.skipped || r.error ? 409 : 200); }
      if (act === 'refund') { const r = await autoRefund(env, kv, id, true, true); return J({ ok: !r.error && !r.skipped, ...r }, r.skipped || r.error ? 409 : 200); }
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
      else if (act === 'cod-collected') res = await ordTx(env, kv, id, o => { const isCod = o.payment === 'Cash on Delivery'; if (!o.advance_paid && !isCod) return 'This order has no cash on delivery amount.'; if (o.cod_collected) return 'The cash on delivery amount is already marked as collected.'; if (!['Out for Delivery', 'Delivered'].includes(o.status)) return 'You can mark the cash as collected once the order is Out for Delivery or Delivered. This one is ' + o.status + '.'; const amt = o.cod_due || o.total; o.cod_collected = nowSec(); o.pay_status = o.advance_paid ? 'Fully paid (advance + cash collected)' : 'Paid on delivery (cash collected)'; o.history = (o.history || []).concat({ ts: nowSec(), at: Date.now(), status: o.status, by: 'admin', reason: 'Cash on delivery collected: Rs ' + amt }); return null; });
      else if (act === 'delete' && b.confirm === 'DELETE') { const cur = await ordGet(db, id); if (!cur) return J({ error: 'Order not found' }, 404); if (!['Cancelled', 'Declined'].includes(cur.status)) return J({ error: 'Only cancelled or declined orders can be removed.' }, 400); if (Date.now() - oMs(cur) < 180000) return J({ error: 'Too new to remove. Try again in 3 minutes.' }, 400); await db.prepare('DELETE FROM orders WHERE id=?1 AND ver=?2').bind(id, cur._v).run(); return J({ ok: true }); }
      else if (act === 'ship-info') res = await ordTx(env, kv, id, o => { for (const k of ['courier', 'tracking', 'tracking_url', 'dispatch']) if (b[k] !== undefined) o[k] = cln(b[k], 200); if (b.shipping !== undefined) o.shipping = Math.max(0, Number(b.shipping) || 0); return null; });
      else return J({ error: 'Unknown action' }, 400);
      if (res.error) return J({ error: res.error }, res.code);
      if (act !== 'ship-info') await ordFinish(db, res.order, res.before, id, 'admin');
      if (res.order.pay_ref && ['Cancelled', 'Declined'].includes(res.order.status)) await autoRefund(env, kv, id);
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
      if (p[1] === 'products') { try { await pushProductChanges(env, kv, parsed.products || [], new URL(request.url).origin); } catch (e) {} }
      await kv.put('c:' + p[1], JSON.stringify(parsed));
      return J({ ok: true });
    }
    if (p[0] === 'invoice' && method === 'GET') {
      const id = new URL(request.url).searchParams.get('id') || ''; const od = (await ordList(env, kv)); const o = (od.items || []).find(x => x.id === id);
      if (!o) return new Response('Not found', { status: 404 }); return new Response(invoiceHtml(o, JSON.parse((await kv.get('c:settings')) || '{}'), (JSON.parse((await kv.get('c:products')) || '{"products":[]}')).products), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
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
    if (p[0] === 'ht') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      try {
        await db.prepare('CREATE TABLE IF NOT EXISTS htickets(id TEXT PRIMARY KEY, ts TEXT, updated TEXT, customer TEXT, phone TEXT, order_id TEXT, subject TEXT, priority TEXT, status TEXT, assignee TEXT, created_by TEXT)').run();
        await db.prepare('CREATE TABLE IF NOT EXISTS hmessages(id INTEGER PRIMARY KEY AUTOINCREMENT, tid TEXT, ts TEXT, who TEXT, kind TEXT, body TEXT)').run();
      } catch (e) {}
      const isAdm4 = await isAuthed(request, env);
      const stf4 = isAdm4 ? null : await stfFrom(request, env);
      if (!isAdm4 && !stf4) return J({ error: 'Login needed' }, 401);
      const who4 = isAdm4 ? 'admin' : String(stf4.user);
      const c4 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      if (method === 'GET') {
        const one = String(new URL(request.url).searchParams.get('id') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 30);
        if (one) {
          const t = await db.prepare('SELECT * FROM htickets WHERE id=?1').bind(one).first();
          if (!t) return J({ error: 'Ticket not found' }, 404);
          if (!isAdm4 && String(t.source || '') === 'escalation' && String(t.created_by || '') !== who4 && String(t.assignee || '') !== who4) return J({ error: 'This escalation belongs to another staff member.' }, 403);
          const msgs = (await db.prepare('SELECT ts,who,kind,body FROM hmessages WHERE tid=?1 ORDER BY id ASC LIMIT 500').bind(one).all()).results || [];
          let orders = [], tickets = [];
          if (t.phone || t.order_id) {
            const all = await ordList(env, kv);
            orders = (all.items || []).filter(o => (t.order_id && o.id === t.order_id) || (t.phone && String(o.phone || '').replace(/\D/g, '').slice(-10) === String(t.phone).replace(/\D/g, '').slice(-10))).slice(0, 15).map(o => ({ id: o.id, date: o.date, status: o.status, total: o.total, payment: o.payment, tracking: o.tracking || '', courier: o.courier || '', items: o.items }));
            tickets = ((await db.prepare('SELECT id,ts,subject,status FROM htickets WHERE phone=?1 AND id<>?2 ORDER BY ts DESC LIMIT 15').bind(String(t.phone || ''), one).all()).results || []);
          }
          return J({ ticket: t, messages: msgs, orders, tickets, me: who4, admin: isAdm4 });
        }
        const st = String(new URL(request.url).searchParams.get('status') || '').replace(/[^A-Za-z]/g, '');
        const rows0 = st && ['Open', 'Pending', 'Resolved', 'In Progress', 'Waiting for Customer', 'Escalated', 'New', 'Under Review', 'Assigned', 'Waiting for Information', 'Closed'].includes(st)
          ? ((await db.prepare('SELECT * FROM htickets WHERE status=?1 ORDER BY updated DESC LIMIT 200').bind(st).all()).results || [])
          : ((await db.prepare('SELECT * FROM htickets ORDER BY updated DESC LIMIT 200').all()).results || []);
        const rows = isAdm4 ? rows0 : rows0.filter(x => String(x.source || '') !== 'escalation' || String(x.created_by || '') === who4 || String(x.assignee || '') === who4);
        return J({ items: rows, me: who4, admin: isAdm4 });
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const act4 = String(b.action || '');
        if (act4 === 'create') {
          const customer = c4(b.customer, 60), phone = c4(b.phone, 20), subject = c4(b.subject, 140), body2 = c4(b.body, 3000), order = c4(b.order, 40), priority = ['low', 'normal', 'high', 'urgent'].includes(b.priority) ? b.priority : 'normal';
          const esc = b.source === 'escalation';
          if (customer.length < 2 || (!esc && phone.replace(/\D/g, '').length < 10)) return J({ error: 'Enter the customer name and mobile number.' }, 400);
          if (subject.length < 2 || body2.length < 2) return J({ error: 'Enter a subject and what the customer needs.' }, 400);
          const id = 'H' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100).toString().padStart(2, '0');
          const asg0 = isAdm4 ? await stfPick(db, kv) : who4;
          const src0 = esc ? 'escalation' : (['chat', 'whatsapp', 'email', 'call', 'request'].includes(b.source) ? b.source : 'chat');
          const st0 = esc ? 'New' : 'Open';
          const asg1 = esc ? '' : asg0;
          const att = Array.isArray(b.attach) ? JSON.stringify(b.attach.filter(x => /^\/api\/img\/[a-z0-9]+$/i.test(String(x))).slice(0, 6)) : '';
          const DEPTS = ['Customer Support', 'Packing Team', 'Manager', 'Delivery Team', 'Other Staff'];
          const dept = DEPTS.includes(b.department) ? b.department : (esc ? (String(stf4 && stf4.role || '') === 'packer' ? 'Packing Team' : 'Customer Support') : '');
          await db.prepare('INSERT INTO htickets(id,ts,updated,customer,phone,order_id,subject,priority,status,assignee,created_by,category,source,attach,department) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)').bind(id, nowS(), nowS(), customer, phone.replace(/\D/g, '').slice(-10), order, subject, priority, st0, asg1, who4, c4(b.category, 60), src0, att, dept).run();
          if (b.email) { try { await db.prepare('UPDATE htickets SET email=?2 WHERE id=?1').bind(id, c4(b.email, 120)).run(); } catch (e) {} }
          if (esc) { const note = c4(b.staffNote, 1500); if (note) await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), who4, 'internal', note).run(); }
          await stfAudit(db, request, who4, esc ? 'escalation_create' : 'ticket_create', id + ' ' + subject);
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), who4, 'reply', body2).run();
          try { await notify(db, 'support', 'Ticket ' + id + ' for ' + customer + ' (' + priority + ')', id); } catch (e) {}
          return J({ ok: true, id });
        }
        const id = c4(b.id, 30); if (!id) return J({ error: 'Missing ticket' }, 400);
        const t = await db.prepare('SELECT * FROM htickets WHERE id=?1').bind(id).first(); if (!t) return J({ error: 'Ticket not found' }, 404);
        if (act4 === 'reply' || act4 === 'note') {
          const body3 = c4(b.body, 3000); if (body3.length < 1) return J({ error: 'Write something first.' }, 400);
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), who4, act4 === 'note' ? 'internal' : 'reply', body3).run();
          await db.prepare('UPDATE htickets SET updated=?2, status=?3 WHERE id=?1').bind(id, nowS(), act4 === 'note' ? t.status : 'Pending').run();
          await stfAudit(db, request, who4, act4 === 'note' ? 'ticket_note' : 'ticket_reply', id);
          if (act4 === 'reply' && String(t.source || '') === 'escalation' && t.created_by) { try { await notify(db, 'support', 'Owner replied on your issue ' + id, id); } catch (e) {} }
          if (act4 === 'reply') { try { const tkr = await db.prepare('SELECT * FROM tickets WHERE id=?1').bind(id).first();
            if (tkr) { await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(id, nowS(), 'admin', body3).run();
              await db.prepare('UPDATE tickets SET reply=?2,status=?3,updated=?4 WHERE id=?1').bind(id, body3, 'Answered', nowS()).run();
              if (tkr.cid) await cnotify(db, tkr.cid, 'Support replied to "' + tkr.subject + '": ' + body3.slice(0, 120)); }
          } catch (e) {} try { await notify(db, 'support', 'Reply on ' + id + ' by ' + who4, id); } catch (e) {} }
          return J({ ok: true });
        }
        if (act4 === 'status') { const s2 = ['Open', 'In Progress', 'Pending', 'Waiting for Customer', 'Escalated', 'Resolved', 'New', 'Under Review', 'Assigned', 'Waiting for Information', 'Closed'].includes(b.status) ? b.status : t.status; await db.prepare('UPDATE htickets SET status=?2,updated=?3 WHERE id=?1').bind(id, s2, nowS()).run();
          try { const tkr2 = await db.prepare('SELECT id,reply FROM tickets WHERE id=?1').bind(id).first(); if (tkr2) await db.prepare('UPDATE tickets SET status=?2,updated=?3 WHERE id=?1').bind(id, s2 === 'Resolved' ? 'Closed' : (tkr2.reply ? 'Answered' : 'Open'), nowS()).run(); } catch (e) {}
          await stfAudit(db, request, who4, 'ticket_status', id + ' -> ' + s2);
          return J({ ok: true, status: s2 }); }
        if (act4 === 'priority') { const pr = ['low', 'normal', 'high', 'urgent'].includes(b.priority) ? b.priority : t.priority; await db.prepare('UPDATE htickets SET priority=?2,updated=?3 WHERE id=?1').bind(id, pr, nowS()).run(); return J({ ok: true, priority: pr }); }
        if (act4 === 'delete') { if (!isAdm4) return J({ error: 'Only the owner can delete a ticket.' }, 403); await db.prepare('DELETE FROM hmessages WHERE tid=?1').bind(id).run(); await db.prepare('DELETE FROM htickets WHERE id=?1').bind(id).run();
          try { await db.prepare('DELETE FROM tmsgs WHERE tid=?1').bind(id).run(); await db.prepare('DELETE FROM tickets WHERE id=?1').bind(id).run(); } catch (e) {}
          return J({ ok: true }); }
        if (act4 === 'assign') { const as = c4(b.assignee, 60) || who4; await db.prepare('UPDATE htickets SET assignee=?2,updated=?3 WHERE id=?1').bind(id, as, nowS()).run(); await stfAudit(db, request, who4, 'ticket_assign', id + ' -> ' + as); return J({ ok: true, assignee: as }); }
        if (act4 === 'accept') { if (!isAdm4) return J({ error: 'Only the owner can accept an escalation.' }, 403);
          const as = c4(b.assignee, 60); await db.prepare("UPDATE htickets SET status='Assigned',updated=?2,assignee=?3 WHERE id=?1").bind(id, nowS(), as || t.assignee || '').run();
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), 'admin', 'reply', 'Escalation accepted' + (as ? ' and assigned to ' + as.toUpperCase() : '') + '. You can work on it now.').run();
          await stfAudit(db, request, who4, 'escalation_accept', id); return J({ ok: true }); }
        if (act4 === 'reject') { if (!isAdm4) return J({ error: 'Only the owner can reject an escalation.' }, 403);
          const why = c4(b.note, 500); await db.prepare("UPDATE htickets SET status='Closed',updated=?2 WHERE id=?1").bind(id, nowS()).run();
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), 'admin', 'reply', 'Escalation closed by the owner.' + (why ? ' ' + why : '')).run();
          await stfAudit(db, request, who4, 'escalation_reject', id + ' ' + why); return J({ ok: true }); }
        if (act4 === 'instruction') { if (!isAdm4) return J({ error: 'Only the owner can send instructions.' }, 403);
          const body4 = c4(b.body, 1500); if (!body4) return J({ error: 'Write the instruction first.' }, 400);
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), 'admin', 'instruction', body4).run();
          await db.prepare('UPDATE htickets SET updated=?2 WHERE id=?1').bind(id, nowS()).run();
          await stfAudit(db, request, who4, 'escalation_instruction', id + ' ' + body4.slice(0, 80)); return J({ ok: true }); }
        if (act4 === 'resolve') {
          if (!isAdm4) return J({ error: 'Only the owner can send the final resolution.' }, 403);
          const res = c4(b.resolution, 2000); if (res.length < 3) return J({ error: 'Write the resolution first.' }, 400);
          await db.prepare("UPDATE htickets SET status='Resolved',resolution=?2,resolution_ts=?3,updated=?3 WHERE id=?1").bind(id, res, nowS()).run();
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), 'admin', 'resolution', res).run();
          try { const tkr3 = await db.prepare('SELECT * FROM tickets WHERE id=?1').bind(id).first();
            if (tkr3) { await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(id, nowS(), 'admin', res).run();
              await db.prepare("UPDATE tickets SET reply=?2,status='Answered',updated=?3 WHERE id=?1").bind(id, res, nowS()).run();
              if (tkr3.cid) await cnotify(db, tkr3.cid, 'Your issue "' + tkr3.subject + '" is resolved: ' + res.slice(0, 140)); } } catch (e) {}
          await stfAudit(db, request, who4, 'ticket_resolve', id + ' ' + res.slice(0, 80));
          try { await notify(db, 'support', 'Owner resolved ticket ' + id + ' - reply to the customer: ' + res.slice(0, 100), id); } catch (e) {}
          return J({ ok: true, status: 'Resolved' }); }
        if (act4 === 'forward') { await db.prepare("UPDATE htickets SET fwd_ts=?2,status=CASE WHEN status IN ('Resolved','Closed') THEN status ELSE 'Under Review' END,updated=?2 WHERE id=?1").bind(id, nowS()).run();
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), who4, 'forward', 'Forwarded to the main admin by ' + String(who4).toUpperCase() + (c4(b.note, 500) ? ': ' + c4(b.note, 500) : '')).run();
          await stfAudit(db, request, who4, 'ticket_forward', id);
          try { await notify(db, 'support', 'Ticket ' + id + ' forwarded to the main admin by ' + String(who4).toUpperCase(), id); } catch (e) {}
          return J({ ok: true }); }
        if (act4 === 'escalate') { await db.prepare("UPDATE htickets SET status='Escalated',priority='urgent',updated=?2 WHERE id=?1").bind(id, nowS()).run(); await stfAudit(db, request, who4, 'ticket_escalate', id); try { await notify(db, 'support', 'Ticket ' + id + ' escalated by ' + who4, id); } catch (e) {} return J({ ok: true, status: 'Escalated' }); }
        if (act4 === 'category') { const cat2 = c4(b.category, 60); await db.prepare('UPDATE htickets SET category=?2,updated=?3 WHERE id=?1').bind(id, cat2, nowS()).run(); await stfAudit(db, request, who4, 'ticket_category', id + ' -> ' + cat2); return J({ ok: true, category: cat2 }); }
        return J({ error: 'Unknown action' }, 400);
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'sp') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const isAdm6 = await isAuthed(request, env);
      const stf6 = isAdm6 ? null : await stfFrom(request, env);
      if (!isAdm6 && !stf6) return J({ error: 'Login needed' }, 401);
      const me6 = isAdm6 ? 'admin' : String(stf6.user);
      await ensureHt(db);
      if (stf6 && kv) await stfSeen(kv, me6);
      const u6 = new URL(request.url);
      const view = String(u6.searchParams.get('view') || 'stats');
      const C6 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      const today = nowS().slice(0, 10);
      const normS = s2 => (s2 === 'Pending' ? 'In Progress' : (s2 || 'Open'));
      const aud6 = (a, d) => stfAudit(db, request, me6, a, d);
      if (method === 'GET' && view === 'stats') {
        const rows = ((await db.prepare("SELECT t.id,t.subject,t.customer,t.phone,t.status,t.priority,t.assignee,t.category,t.source,t.created_by,t.ts,t.updated,(SELECT who FROM hmessages WHERE tid=t.id ORDER BY id DESC LIMIT 1) AS last_who,(SELECT body FROM hmessages WHERE tid=t.id ORDER BY id DESC LIMIT 1) AS last_body FROM htickets t ORDER BY t.updated DESC LIMIT 400").all()).results) || [];
        const open = rows.filter(x => normS(x.status) !== 'Resolved');
        const pending = open.filter(x => x.last_who === 'customer');
        const resolvedToday = rows.filter(x => normS(x.status) === 'Resolved' && String(x.updated || '').slice(0, 10) === today);
        const urgent = open.filter(x => x.priority === 'urgent' || x.status === 'Escalated');
        let act = []; try { act = ((await db.prepare("SELECT ts,action,detail FROM audit WHERE action LIKE 'STAFF %' ORDER BY id DESC LIMIT 12").all()).results) || []; } catch (e) {}
        const forMe = rows.filter(x => (String(x.assignee || '') === me6 || String(x.created_by || '') === me6) && normS(x.status) !== 'Resolved' && String(x.status) !== 'Closed' && String(x.last_who || '') === 'admin').length;
        return J({ counts: { open: open.length, pending: pending.length, resolved_today: resolvedToday.length, urgent: urgent.length, for_me: forMe },
          recent: open.slice(0, 6).map(x => ({ id: x.id, subject: x.subject, customer: x.customer, phone: x.phone, status: normS(x.status), priority: x.priority, updated: x.updated, last_who: x.last_who, last_body: String(x.last_body || '').slice(0, 140), assignee: x.assignee })),
          activity: act, me: me6 });
      }
      if (method === 'GET' && view === 'cust') {
        const q = C6(u6.searchParams.get('q'), 60); const digits = q.replace(/\D/g, '');
        const all = await ordList(env, kv); const oitems = all.items || [];
        let phone = digits.length >= 10 ? digits.slice(-10) : ''; let email = ''; let name = '';
        const byId = oitems.find(o => String(o.id).toUpperCase() === q.toUpperCase());
        if (byId) { phone = String(byId.phone || '').replace(/\D/g, '').slice(-10) || phone; email = String(byId.email || ''); name = byId.customer || ''; }
        if (!email && q.includes('@')) { const raw0 = await kv.get('u:' + q.toLowerCase()); if (raw0) { const uu = JSON.parse(raw0); phone = uu.phone; email = uu.email; } }
        if (phone && !email) { const e2 = await kv.get('ph:' + phone); if (e2) email = e2; }
        let cust = null; if (email) { const raw = await kv.get('u:' + email); if (raw) cust = JSON.parse(raw); }
        if (!cust && q && !digits) { const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const hit = ix.find(c => String(c.name || '').toLowerCase().includes(q.toLowerCase())); if (hit) { email = hit.email; phone = String(hit.phone || ''); const raw = await kv.get('u:' + email); if (raw) cust = JSON.parse(raw); } }
        const orders = oitems.filter(o => (phone && String(o.phone || '').replace(/\D/g, '').slice(-10) === phone) || (email && String(o.email || '') === email)).slice(0, 40);
        const tks = phone ? (((await db.prepare('SELECT id,ts,updated,subject,status,priority,category,source FROM htickets WHERE phone=?1 ORDER BY ts DESC LIMIT 20').bind(phone).all()).results) || []) : [];
        const cls = phone ? (((await db.prepare('SELECT id,ts,user,customer,phone,order_id,direction,outcome,note FROM calls WHERE phone=?1 ORDER BY id DESC LIMIT 20').bind(phone).all()).results) || []) : [];
        const live = orders.filter(o => !/^(Cancelled|Declined)$/.test(String(o.status || '')));
        const spent = live.reduce((a, o) => a + (Number(o.total) || 0), 0);
        const addr = (cust && (cust.addresses || [])[0]) || (orders[0] && orders[0].address) || '';
        const addrText = typeof addr === 'string' ? addr : [addr.line1 || addr.line, addr.area, addr.city, addr.state, addr.pin].filter(Boolean).join(', ');
        const found = !!(cust || orders.length || tks.length);
        if (q.length >= 3) await aud6('customer_lookup', q + ' -> ' + (found ? ((cust && cust.name) || (orders[0] && orders[0].customer) || 'found') : 'not found'));
        return J({ found, query: q,
          customer: { name: (cust && cust.name) || name || (orders[0] && orders[0].customer) || '', phone, email: (cust && cust.email) || email, address: addrText, since: (cust && cust.created) || '', total_orders: orders.length, total_spent: spent, complaints: tks.length },
          orders: orders.map(o => ({ id: o.id, date: o.date, status: o.status, total: o.total, payment: o.payment, paid: !!o.pay_ref, tracking: o.tracking || '', courier: o.courier || '', items: o.items || '' })),
          tickets: tks.map(t => ({ id: t.id, subject: t.subject, status: normS(t.status), priority: t.priority, category: t.category || '', ts: t.ts })), calls: cls });
      }
      if (method === 'GET' && view === 'orders') {
        const q = C6(u6.searchParams.get('q'), 60); const dg = q.replace(/\D/g, '');
        const all = await ordList(env, kv); let list = all.items || [];
        if (q) list = list.filter(o => String(o.id).toUpperCase().includes(q.toUpperCase()) || (dg.length >= 4 && String(o.phone || '').includes(dg.slice(-10))) || String(o.customer || '').toLowerCase().includes(q.toLowerCase()));
        await aud6('order_search', q || 'all');
        return J({ count: list.length, items: list.slice(0, 60).map(o => ({ id: o.id, date: o.date, customer: o.customer, phone: o.phone, status: o.status, total: o.total, payment: o.payment, paid: !!o.pay_ref, tracking: o.tracking || '', courier: o.courier || '' })) });
      }
      if (method === 'GET' && view === 'order') {
        const id = C6(u6.searchParams.get('id'), 40).toUpperCase();
        const all = await ordList(env, kv); const o = (all.items || []).find(x => String(x.id).toUpperCase() === id);
        if (!o) return J({ error: 'Order not found' }, 404);
        let dd = ''; try { const st = JSON.parse((await kv.get('c:site')) || '{}'); dd = st.delivery_days || ''; } catch (e) {}
        let exp = ''; if (dd && o.date) { const m = String(dd).match(/(\d+)\s*-\s*(\d+)/); const d0 = new Date(String(o.date).slice(0, 10) + 'T00:00:00');
          const add = n => { const x = new Date(d0); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
          exp = m ? add(Number(m[1])) + ' to ' + add(Number(m[2])) : (String(dd) + ' days from order'); }
        await aud6('order_view', id);
        return J({ order: { id: o.id, date: o.date, customer: o.customer, phone: o.phone, email: o.email || '', address: o.address || '', status: o.status, total: o.total, payment: o.payment, paid: !!o.pay_ref, advance: o.advance_paid || 0, cod_due: o.cod_due || 0, items: o.items || '', lines: o.lines || [], tracking: o.tracking || '', courier: o.courier || '', tracking_url: o.tracking_url || '', history: o.history || [], expected: exp, delivery_days: dd } });
      }
      if (method === 'GET' && view === 'calls') {
        const rows = ((await db.prepare('SELECT id,ts,user,customer,phone,order_id,direction,outcome,note FROM calls ORDER BY id DESC LIMIT 80').all()).results) || [];
        return J({ items: rows });
      }
      // ---- Manager: team overview, staff requests and approvals. No payment data leaves these views. ----
      const mgrOK = isAdm6 || (stf6 && String(stf6.role) === 'manager');
      const REQ_KINDS = { leave: 'Leave Request', shift: 'Shift Change', bonus: 'Bonus / Operational', other: 'Other Request' };
      const reqList6 = async () => { try { const a = JSON.parse((await kv.get('req:list')) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
      const dept6 = r => r === 'support' ? 'Customer Support' : r === 'packer' ? 'Packing Team' : r === 'manager' ? 'Operations' : r === 'delivery' ? 'Delivery' : 'Other';
      const reqOut = r => ({ id: r.id, user: r.user, name: r.name, role: r.role, kind: r.kind, kind_label: REQ_KINDS[r.kind] || 'Request', title: r.title, detail: r.detail || '', from: r.from || '', to: r.to || '', status: r.status, created: r.created, decided_by: r.decided_by || '', decided_at: r.decided_at || '', note: r.note || '' });
      if (method === 'GET' && view === 'mstats') {
        if (!mgrOK) return J({ error: 'This screen is for managers.' }, 403);
        const l = await stfList(kv); const active = l.filter(x => x && !x.suspended).length;
        const rq = await reqList6(); const pend = rq.filter(x => x.status === 'pending').length;
        let openTk = 0; try { openTk = (await db.prepare("SELECT count(*) c FROM stickets WHERE status='Open'").first()).c || 0; } catch (e) {}
        const resolvedToday = rq.filter(x => (x.status === 'approved' || x.status === 'rejected') && String(x.decided_at || '').slice(0, 10) === today).length;
        await aud6('manager_stats', 'staff=' + l.length + ' pending=' + (pend + openTk));
        return J({ counts: { total: l.length, active, pending: pend + openTk, resolved_today: resolvedToday, activity: l.length ? Math.round(active * 100 / l.length) : 0 }, me: me6 });
      }
      if (method === 'GET' && view === 'mteam') {
        if (!mgrOK) return J({ error: 'This screen is for managers.' }, 403);
        const l = await stfList(kv);
        await aud6('manager_team_view', String(l.length) + ' staff');
        return J({ items: l.map(x => ({ user: x.user, name: x.name || '', role: x.role || '', department: dept6(String(x.role || '')), suspended: !!x.suspended, created: x.created || '', last: x.last || '' })) });
      }
      if (method === 'GET' && view === 'mreqs') {
        const rq = await reqList6();
        let items = rq.filter(x => String(x.user || '') === String((stf6 && stf6.user) || (isAdm6 ? 'admin' : '')));
        let tks = [];
        if (mgrOK) {
          items = rq.slice().sort((a, b) => ((a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)) || String(b.created || '').localeCompare(String(a.created || '')));
          try { tks = ((await db.prepare("SELECT id,ts,user,subject,body,order_id,status FROM stickets WHERE status='Open' ORDER BY ts DESC LIMIT 60").all()).results) || []; } catch (e) {}
        }
        return J({ manager: !!mgrOK, me: me6, items: items.map(reqOut), tickets: tks.map(t => ({ id: t.id, user: t.user, subject: t.subject, body: t.body || '', ts: t.ts, order_id: t.order_id || '', source: 'ticket' })) });
      }
      // ---- Packer / Picker: picking, packing checklist and status moves. No payment fields leave these views. ----
      const PACK_STEPS = ['verify_order', 'select_product', 'verify_size_colour', 'check_quality', 'confirm_quantity', 'pack_properly', 'novra_packaging', 'shipping_label', 'ready_to_ship'];
      const packerOK = isAdm6 || (stf6 && String(stf6.role) === 'packer');
      if (method === 'GET' && view === 'pstats') {
        if (!packerOK) return J({ error: 'This screen is for the packing team.' }, 403);
        const all = await ordList(env, kv); const list = all.items || [];
        const cnt = st => list.filter(o => String(o.status) === st).length;
        let pickedToday = 0;
        list.forEach(o => { (o.history || []).forEach(h => { if (String(h.status) === 'Packing' && String(h.ts || '').slice(0, 10) === today) pickedToday++; }); });
        return J({ counts: { pending: cnt('Pending Confirmation') + cnt('Confirmed'), picked_today: pickedToday, in_packing: cnt('Packing'), ready: cnt('Shipped'), packed_total: list.filter(o => ['Shipped', 'Out for Delivery', 'Delivered'].includes(String(o.status))).length }, me: me6 });
      }
      if (method === 'GET' && view === 'porders') {
        if (!packerOK) return J({ error: 'This screen is for the packing team.' }, 403);
        const tab = C6(u6.searchParams.get('tab'), 20) || 'pending', q = C6(u6.searchParams.get('q'), 60);
        const all = await ordList(env, kv); let list = all.items || [];
        if (tab === 'pending') list = list.filter(o => ['Pending Confirmation', 'Confirmed'].includes(String(o.status)));
        else if (tab === 'progress') list = list.filter(o => String(o.status) === 'Packing');
        else if (tab === 'packed') list = list.filter(o => ['Shipped', 'Out for Delivery', 'Delivered'].includes(String(o.status)));
        else list = list.filter(o => !['Cancelled', 'Declined'].includes(String(o.status)));
        if (q) { const ql = q.toLowerCase(), dg = q.replace(/\D/g, '');
          list = list.filter(o => String(o.id).toLowerCase().includes(ql) || String(o.customer || '').toLowerCase().includes(ql) || (dg.length >= 4 && String(o.phone || '').includes(dg.slice(-10)))); }
        return J({ count: list.length, items: list.slice(0, 80).map(o => ({ id: o.id, date: o.date, customer: o.customer, phone: o.phone, status: o.status, items: (o.lines || []).length || String(o.items || '').split('\n').filter(Boolean).length, lines: (o.lines || []).map(l => ({ product: l.product, size: l.size, color: l.color || l.colour || '', qty: l.qty || 1 })), priority: o.priority || (o.express ? 'high' : 'normal') })) });
      }
      if (method === 'GET' && view === 'porder') {
        if (!packerOK) return J({ error: 'This screen is for the packing team.' }, 403);
        const id = C6(u6.searchParams.get('id'), 40).toUpperCase();
        const all = await ordList(env, kv); const o = (all.items || []).find(x => String(x.id).toUpperCase() === id);
        if (!o) return J({ error: 'Order not found' }, 404);
        let pack = {}; try { pack = JSON.parse((await kv.get('pack:' + id)) || '{}'); } catch (e) {}
        await aud6('pack_order_view', id);
        return J({ order: { id: o.id, date: o.date, customer: o.customer, phone: o.phone, address: o.address || '', status: o.status,
          lines: (o.lines || []).map(l => ({ product: l.product, size: l.size, color: l.color || l.colour || '', qty: l.qty || 1 })),
          instructions: o.pack_note || o.note || '', courier: o.courier || '', tracking: o.tracking || '',
          history: (o.history || []).map(h => ({ ts: h.ts, status: h.status })) }, pack: pack.steps || {}, steps: PACK_STEPS });
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({})); const a = String(b.action || '');
        if (a === 'pstep') {
          if (!packerOK) return J({ error: 'This screen is for the packing team.' }, 403);
          const id = C6(b.id, 40).toUpperCase(), step = C6(b.step, 30);
          if (!PACK_STEPS.includes(step)) return J({ error: 'Unknown packing step.' }, 400);
          let pack = {}; try { pack = JSON.parse((await kv.get('pack:' + id)) || '{}'); } catch (e) {}
          pack.steps = pack.steps || {}; pack.steps[step] = !!b.done; pack.by = me6; pack.ts = nowS();
          await kv.put('pack:' + id, JSON.stringify(pack));
          await aud6('pack_step', id + ' ' + step + '=' + (b.done ? 'done' : 'open'));
          return J({ ok: true, steps: pack.steps });
        }
        if (a === 'pstatus') {
          if (!packerOK) return J({ error: 'This screen is for the packing team.' }, 403);
          const id = C6(b.id, 40).toUpperCase(), to = C6(b.status, 30);
          const ALLOW = { Confirmed: ['Packing'], Packing: ['Shipped'], 'Pending Confirmation': ['Confirmed'] };
          const cur0 = await ordGet(db, id); if (!cur0) return J({ error: 'Order not found' }, 404);
          const can = (ALLOW[String(cur0.status)] || []).includes(to);
          if (!can) return J({ error: 'This order is ' + cur0.status + '. Packing can move it to ' + ((ALLOW[String(cur0.status)] || ['nothing'])[0]) + '.' }, 409);
          if (to === 'Shipped') {
            let pack = {}; try { pack = JSON.parse((await kv.get('pack:' + id)) || '{}'); } catch (e) {}
            const done = pack.steps || {}; const missing = PACK_STEPS.filter(s => !done[s]);
            if (missing.length) return J({ error: 'Finish the packing checklist first: ' + missing.length + ' step(s) left.' }, 409);
          }
          const res6 = await ordTx(env, kv, id, o => { o.status = to; o.history = (o.history || []).concat({ ts: nowSec(), at: Date.now(), status: to, by: me6 }); return null; });
          if (res6.error) return J({ error: res6.error }, res6.code || 400);
          await ordFinish(db, res6.order, res6.before, id, me6, 'Packer: ' + to);
          await aud6('pack_status', id + ' -> ' + to);
          return J({ ok: true, status: to });
        }
        if (a === 'sreq') {
          if (!stf6 && !isAdm6) return J({ error: 'Login needed' }, 401);
          const kind = REQ_KINDS[b.kind] ? b.kind : 'other';
          const title = C6(b.title, 120), detail = C6(b.detail, 800), from = C6(b.from, 20), to = C6(b.to, 20);
          if (title.length < 3) return J({ error: 'Write what the request is for.' }, 400);
          const l = await reqList6();
          const rec = { id: 'RQ' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100).toString().padStart(2, '0'), user: (stf6 && stf6.user) || 'admin', name: (stf6 && (stf6.name || stf6.user)) || 'Owner', role: (stf6 && stf6.role) || 'admin', kind, title, detail, from, to, status: 'pending', created: nowS(), decided_by: '', decided_at: '', note: '' };
          l.unshift(rec); await kv.put('req:list', JSON.stringify(l.slice(0, 500)));
          await aud6('staff_request', rec.id + ' ' + REQ_KINDS[kind] + ' - ' + title);
          try { await notify(db, 'support', 'Staff request ' + rec.id + ' from ' + String(rec.user).toUpperCase() + ': ' + title, rec.id); } catch (e) {}
          return J({ ok: true, id: rec.id });
        }
        if (a === 'mreqact') {
          if (!mgrOK) return J({ error: 'Only a manager can approve or reject.' }, 403);
          const id = C6(b.id, 40), src = b.source === 'ticket' ? 'ticket' : 'request', dec = b.decision === 'approve' ? 'approved' : 'rejected';
          const note = C6(b.note, 300);
          if (src === 'ticket') {
            const row = await db.prepare('SELECT * FROM stickets WHERE id=?1').bind(id).first(); if (!row) return J({ error: 'Request not found' }, 404);
            if (String(row.status) !== 'Open') return J({ error: 'This issue is already ' + row.status + '.' }, 409);
            const rep = (dec === 'approved' ? 'Approved' : 'Rejected') + ' by manager ' + ((stf6 && (stf6.name || stf6.user)) || me6) + (note ? ': ' + note : '');
            await db.prepare('UPDATE stickets SET status=?2,reply=?3,updated=?4 WHERE id=?1').bind(id, dec === 'approved' ? 'Answered' : 'Closed', rep, nowS()).run();
            await aud6('manager_' + dec, 'ticket ' + id);
            return J({ ok: true, status: dec });
          }
          const l = await reqList6(); const ix = l.findIndex(x => x && x.id === id);
          if (ix < 0) return J({ error: 'Request not found' }, 404);
          if (l[ix].status !== 'pending') return J({ error: 'This request is already ' + l[ix].status + '.' }, 409);
          l[ix].status = dec; l[ix].decided_by = (stf6 && (stf6.name || stf6.user)) || me6; l[ix].decided_at = nowS(); l[ix].note = note;
          await kv.put('req:list', JSON.stringify(l));
          await aud6('manager_' + dec, id + ' ' + l[ix].title);
          return J({ ok: true, status: dec });
        }
        if (a === 'mreqdel') {
          if (!mgrOK) return J({ error: 'Only a manager can remove a request.' }, 403);
          const id6 = C6(b.id, 40); const l6 = await reqList6(); const keep = l6.filter(x => x && x.id !== id6);
          await kv.put('req:list', JSON.stringify(keep)); await aud6('manager_req_delete', id6);
          return J({ ok: true, removed: l6.length - keep.length });
        }
        if (a === 'call') {
          const customer = C6(b.customer, 60), phone = C6(b.phone, 20).replace(/\D/g, '').slice(-10), order = C6(b.order_id, 40), dir = b.direction === 'out' ? 'out' : 'in', outcome = C6(b.outcome, 40), note = C6(b.note, 800);
          if (!customer || phone.length < 10) return J({ error: 'Enter the customer name and mobile number.' }, 400);
          await db.prepare('INSERT INTO calls(ts,user,customer,phone,order_id,direction,outcome,note) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)').bind(nowS(), me6, customer, phone, order, dir, outcome, note).run();
          await aud6('call_log', customer + ' ' + phone + ' ' + dir + ' ' + outcome);
          return J({ ok: true });
        }
        if (a === 'request') {
          const kind = ['cancel', 'return', 'refund'].includes(b.kind) ? b.kind : 'cancel';
          const oid = C6(b.order_id, 40).toUpperCase(); const note = C6(b.note, 800);
          const all = await ordList(env, kv); const o = (all.items || []).find(x => String(x.id).toUpperCase() === oid);
          if (!o) return J({ error: 'Order not found' }, 404);
          const cat = kind === 'cancel' ? 'Order Cancellation' : kind === 'return' ? 'Return & Exchange' : 'Refund Issues';
          const id = 'H' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100).toString().padStart(2, '0');
          const asg = await stfPick(db, kv);
          await db.prepare('INSERT INTO htickets(id,ts,updated,customer,phone,order_id,subject,priority,status,assignee,created_by,category,source) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)').bind(id, nowS(), nowS(), String(o.customer || ''), String(o.phone || '').replace(/\D/g, '').slice(-10), oid, cat + ' request - ' + oid, 'high', 'Open', asg, me6, cat, 'request').run();
          await db.prepare('INSERT INTO hmessages(tid,ts,who,kind,body) VALUES(?1,?2,?3,?4,?5)').bind(id, nowS(), me6, 'note', (note || (cat + ' requested for order ' + oid)) + ' (request only - the owner approves it)').run();
          await aud6(kind + '_request', oid + ' ' + note);
          try { await notify(db, 'support', cat + ' request by ' + me6 + ' for ' + oid, id); } catch (e) {}
          return J({ ok: true, id });
        }
        return J({ error: 'Unknown action' }, 400);
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'qreplies') {
      const isAdm5 = await isAuthed(request, env);
      if (method === 'GET') { let items = []; try { items = JSON.parse((await kv.get('c:qreplies')) || '[]'); } catch (e) {} if (!items.length) items = [{ title: 'Where is my order', body: 'I checked your order and it is currently at this stage. I will update you the moment it moves.' }, { title: 'Refund question', body: 'Refund is processed after the parcel is delivered, the item comes back to us as a return, and our team checks it. I will confirm the amount and date once that is done.' }, { title: 'Cancel request', body: 'I have raised a cancellation request for your order. The owner will review it and I will confirm as soon as it is approved.' }]; return J({ items }); }
      if (!isAdm5) return J({ error: 'Only the owner can change quick replies.' }, 403);
      const b = await request.json().catch(() => ({}));
      const list = (Array.isArray(b.items) ? b.items : []).slice(0, 20).map(x => ({ title: String((x && x.title) || '').replace(/[<>]/g, '').slice(0, 60), body: String((x && x.body) || '').replace(/[<>]/g, '').slice(0, 600) })).filter(x => x.title && x.body);
      await kv.put('c:qreplies', JSON.stringify(list));
      return J({ ok: true, items: list });
    }
    if (p[0] === 'cust-lookup' && method === 'GET') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const q = String(new URL(request.url).searchParams.get('q') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
      if (q.length < 4) return J({ error: 'Type a phone number or an order ID.' }, 400);
      const p10 = q.replace(/\D/g, '').slice(-10);
      const all = await ordList(env, kv);
      let orders = [];
      if (/^NV[A-Z0-9]+$/i.test(q)) { const hit = (all.items || []).find(o => o.id === q.toUpperCase()); if (hit) orders = (all.items || []).filter(o => (hit.cid && o.cid === hit.cid) || (o.phone && o.phone === hit.phone)); if (!orders.length && hit) orders = [hit]; }
      if (!orders.length && p10.length === 10) orders = (all.items || []).filter(o => String(o.phone || '').replace(/\D/g, '').slice(-10) === p10);
      orders = orders.slice(0, 25);
      const one = orders[0] || null;
      const phone = one ? String(one.phone || '') : (p10.length === 10 ? p10 : '');
      let cust = null;
      try { const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); const c = ix.find(x => x && (x.phone === phone || (one && one.cid && x.id === one.cid))); if (c) cust = { id: c.id, name: c.name || '', phone: c.phone || '', email: c.email || '', joined: c.created || '' }; } catch (e) {}
      let tickets = [];
      try { tickets = ((await db.prepare('SELECT id,ts,subject,message,status,reply,updated FROM tickets WHERE phone=?1 ORDER BY ts DESC LIMIT 25').bind(phone).all()).results || []); } catch (e) {}
      return J({ found: !!(orders.length || cust || tickets.length), phone, customer: cust, orders: orders.map(o => ({ id: o.id, date: o.date, status: o.status, total: o.total, payment: o.payment, paid: !!o.pay_ref, advance: o.advance_paid || 0, cod_due: o.cod_due || 0, items: o.items, courier: o.courier || '', tracking: o.tracking || '', tracking_url: o.tracking_url || '' })), tickets });
    }
    if (p[0] === 'ticket-new' && method === 'POST') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      const stf = await isAuthed(request, env) ? null : await stfFrom(request, env);
      if (!stf) return J({ error: 'Login needed' }, 401);
      if (!stf.actions.includes('ticket_reply')) return J({ error: 'Your role cannot open tickets.' }, 403);
      const b = await request.json().catch(() => ({}));
      const c2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      const customer = c2(b.customer, 60), phone = c2(b.phone, 20), order = c2(b.order, 40), subject = c2(b.subject, 120), message = c2(b.message, 2000);
      if (customer.length < 2 || phone.replace(/\D/g, '').length < 10) return J({ error: 'Enter the customer name and mobile number.' }, 400);
      if (subject.length < 2 || message.length < 2) return J({ error: 'Enter a subject and what the customer needs.' }, 400);
      if (order && !/^NV[A-Z0-9]+$/.test(order)) return J({ error: 'Order ID looks wrong. It starts with NV.' }, 400);
      const id = 'T' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100).toString().padStart(2, '0');
      const p10 = phone.replace(/\D/g, '').slice(-10);
      await db.prepare('INSERT INTO tickets(id,ts,cid,customer,phone,email,subject,message,status,reply,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)').bind(id, nowS(), '', customer, p10, '', subject, (order ? 'Order: ' + order + '\n' : '') + message + '\n\nOpened by staff ' + String(stf.user).toUpperCase(), 'Open', '', nowS()).run();
      try { await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(id, nowS(), 'staff', message).run(); } catch (e) {}
      await htAdd(db, kv, { id, customer, phone: p10, order_id: order, subject, body: message, who: 'staff', kind: 'reply', created_by: 'staff' });
      try { await notify(db, 'support', 'Ticket ' + id + ' opened by staff ' + String(stf.user).toUpperCase() + ' for ' + customer, id); } catch (e) {}
      return J({ ok: true, id });
    }
    if (p[0] === 'stickets') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500);
      try { await db.prepare('CREATE TABLE IF NOT EXISTS stickets(id TEXT PRIMARY KEY, ts TEXT, user TEXT, subject TEXT, body TEXT, order_id TEXT, status TEXT, reply TEXT, updated TEXT)').run(); } catch (e) {}
      const isAdm3 = await isAuthed(request, env);
      const stf3 = isAdm3 ? null : await stfFrom(request, env);
      if (!isAdm3 && !stf3) return J({ error: 'Login needed' }, 401);
      if (method === 'GET') {
        const rows = isAdm3
          ? ((await db.prepare('SELECT * FROM stickets ORDER BY ts DESC LIMIT 200').all()).results || [])
          : ((await db.prepare('SELECT * FROM stickets WHERE user=?1 ORDER BY ts DESC LIMIT 50').bind(stf3.user).all()).results || []);
        return J({ items: rows });
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const c3 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
        const act3 = String(b.action || 'raise');
        if (act3 === 'raise') {
          if (!stf3 && !isAdm3) return J({ error: 'Login needed' }, 401);
          const subject = c3(b.subject, 120), body2 = c3(b.body, 2000), order = c3(b.order, 40);
          if (subject.length < 2 || body2.length < 2) return J({ error: 'Write a subject and what you need help with.' }, 400);
          const id = 'S' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100).toString().padStart(2, '0');
          await db.prepare('INSERT INTO stickets(id,ts,user,subject,body,order_id,status,reply,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)').bind(id, nowS(), isAdm3 ? 'admin' : stf3.user, subject, body2, order, 'Open', '', nowS()).run();
          try { await notify(db, 'support', 'Staff problem ' + id + ' from ' + String(isAdm3 ? 'admin' : stf3.user).toUpperCase() + ': ' + subject, id); } catch (e) {}
          return J({ ok: true, id });
        }
        if (!isAdm3) return J({ error: 'Only the owner can reply or close.' }, 403);
        const id = c3(b.id, 30); if (!id) return J({ error: 'Missing ticket' }, 400);
        const row = await db.prepare('SELECT * FROM stickets WHERE id=?1').bind(id).first(); if (!row) return J({ error: 'Not found' }, 404);
        if (act3 === 'delete') { await db.prepare('DELETE FROM stickets WHERE id=?1').bind(c3(b.id, 30)).run(); return J({ ok: true }); }
        if (act3 === 'close') { await db.prepare("UPDATE stickets SET status='Closed',updated=?2 WHERE id=?1").bind(id, nowS()).run(); return J({ ok: true }); }
        if (act3 === 'reply') { const reply = c3(b.reply, 2000); if (reply.length < 1) return J({ error: 'Write a reply.' }, 400); await db.prepare("UPDATE stickets SET reply=?2,status='Answered',updated=?3 WHERE id=?1").bind(id, reply, nowS()).run(); return J({ ok: true }); }
        return J({ error: 'Unknown action' }, 400);
      }
      return J({ error: 'Not found' }, 404);
    }
    if (p[0] === 'returns' || p[0] === 'tickets') {
      const db = await getDb(env); if (!db) return J({ error: 'Database not connected' }, 500); const t = p[0];
      if (method === 'GET') { const items = (await db.prepare('SELECT * FROM ' + t + ' ORDER BY ts DESC LIMIT 300').all()).results || []; if (t === 'tickets') { const ms = (await db.prepare('SELECT tid,ts,who,body FROM tmsgs ORDER BY id LIMIT 5000').all()).results || []; const by = {}; ms.forEach(m => { (by[m.tid] = by[m.tid] || []).push(m); }); items.forEach(x => { const l = by[x.id] || []; x.msgs = [{ ts: x.ts, who: 'customer', body: x.message }].concat(x.reply && !l.some(m => m.who === 'admin') ? [{ ts: x.updated || x.ts, who: 'admin', body: x.reply }] : [], l); }); } return J({ items }); }
      if (method === 'POST' && p[1] === 'delete') { const b = await request.json().catch(() => ({})); await db.prepare('DELETE FROM ' + t + ' WHERE id=?1').bind(String(b.id || '').slice(0, 30)).run(); if (t === 'tickets') await db.prepare('DELETE FROM tmsgs WHERE tid=?1').bind(String(b.id || '').slice(0, 30)).run(); return J({ ok: true }); }
      if (method === 'POST' && p[1] === 'update') {
        const b = await request.json().catch(() => ({})); const cl2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
        const r = await db.prepare('SELECT * FROM ' + t + ' WHERE id=?1').bind(cl2(b.id, 30)).first(); if (!r) return J({ error: 'Not found' }, 404);
        if (t === 'tickets') { const reply = cl2(b.reply, 1500), st = ['Open', 'Answered', 'Closed'].includes(b.status) ? b.status : (reply ? 'Answered' : r.status);
          if (reply && reply !== r.reply && !(await db.prepare('SELECT 1 x FROM tmsgs WHERE tid=?1 AND who=?2').bind(r.id, 'admin').first()) && r.reply) await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(r.id, r.updated || r.ts, 'admin', r.reply).run();
          if (reply && reply !== r.reply) await db.prepare('INSERT INTO tmsgs(tid,ts,who,body) VALUES(?1,?2,?3,?4)').bind(r.id, nowS(), 'admin', reply).run();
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
      return J({ id: u.id, prefs: u.prefs || {}, name: u.name, phone: u.phone, email: u.contact !== undefined ? u.contact : (em.endsWith(NOMAIL) ? '' : em), photo: u.photo || 0, created: u.created, verified: !!(u.verified || u.otpv), vlog: u.vlog || [], addresses: u.addresses || [], orders: (od.items || []).filter(o => o.cid === u.id || (o.email && o.email === u.email)).map(o => ({ id: o.id, date: o.date, total: o.total, status: o.status, payment: o.payment })) });
    }
    if (p[0] === 'customers' && p[1] === 'photo' && method === 'GET') { const r = await kv.getWithMetadata('pf:' + (new URL(request.url).searchParams.get('id') || ''), 'arrayBuffer'); if (!r.value) return new Response('', { status: 404 }); return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg' } }); }
    if (p[0] === 'audit' && method === 'GET') { const db = await getDb(env); if (!db) return J({ items: [] }); return J({ items: (await db.prepare('SELECT id,ts,ip,action,status,detail FROM audit WHERE path NOT LIKE "/api/cust/%" ORDER BY id DESC LIMIT 200').all()).results || [] }); }
    if (p[0] === 'notifications') {
      const db = await getDb(env); if (!db) return J({ items: [], unseen: 0 });
      if (method === 'POST') { await db.prepare('UPDATE notif SET seen=1').run(); return J({ ok: true }); }
      const items = (await db.prepare('SELECT id,ts,type,text,ref,seen FROM notif ORDER BY id DESC LIMIT 100').all()).results || []; return J({ items, unseen: items.filter(x => !x.seen).length });
    }
    if (p[0] === 'img' && method === 'POST') {
      const type = request.headers.get('content-type') || 'image/jpeg';
      const isImg = /^image\/(jpeg|png|webp|gif)$/.test(type), isVid = /^video\/(mp4|webm|quicktime)$/.test(type);
      if (!isImg && !isVid) return J({ error: 'Image or video only' }, 400);
      const buf = await request.arrayBuffer();
      if (buf.byteLength > (isVid ? 20e6 : 5e6)) return J({ error: isVid ? 'Video too big' : 'Image too big' }, 413);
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


// ---- Referral codes: first name plus 4 random digits, e.g. Masud2453. Strips spaces, dots and anything that is not a letter or digit; falls back to Novra for names with no Latin letters. Always unique across the rc: index. ----
const refBase = name => {
  let s = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim();
  let w = (s.split(/\s+/)[0] || '').replace(/[^A-Za-z0-9]/g, '');
  if (!w) w = 'Novra';
  w = w.charAt(0).toUpperCase() + w.slice(1, 14);
  return w;
};
const newRefCode = async (kv, name) => {
  const base = refBase(name);
  for (let i = 0; i < 30; i++) {
    const code = base + String(1000 + Math.floor(Math.random() * 9000));
    if (!(await kv.get('rc:' + code))) return code;
  }
  return base + Date.now().toString(36).toUpperCase().slice(-4);
};

// ---- Per-customer figures: money actually earned, plus cancelled and returned counts. One source for the admin customers table, the customer detail and the rewards leaderboard. ----
const custStats = async (env, sinceMs) => {
  const db = await getDb(env); if (!db) return {};
  const out = {};
  const ordSql = "SELECT cid, COUNT(*) AS n, SUM(CAST(COALESCE(json_extract(json,'$.total'),0) AS REAL)) AS gross, SUM(CASE WHEN status IN ('Cancelled','Declined') THEN 1 ELSE 0 END) AS cancelled, SUM(CASE WHEN status IN ('Cancelled','Declined') THEN CAST(COALESCE(json_extract(json,'$.total'),0) AS REAL) ELSE 0 END) AS cancelled_val, SUM(CASE WHEN status IN ('Cancelled','Declined') THEN 0 ELSE CAST(COALESCE(json_extract(json,'$.total'),0) AS REAL) END) AS spent, MAX(created) AS last FROM orders WHERE cid IS NOT NULL AND cid <> ''" + (sinceMs ? ' AND created >= ' + sinceMs : '') + ' GROUP BY cid';
  const rows = (await db.prepare(ordSql).all()).results || [];
  rows.forEach(r => { out[r.cid] = { orders: Number(r.n) || 0, spent: Math.round(Number(r.spent) || 0), cancelled: Number(r.cancelled) || 0, cancelledVal: Math.round(Number(r.cancelled_val) || 0), returned: 0, returns: 0, last: r.last || 0 }; });
  try {
    const rr = (await db.prepare("SELECT cid, items FROM returns WHERE cid IS NOT NULL AND cid <> ''" + (sinceMs ? " AND ts >= datetime(" + Math.floor(sinceMs / 1000) + ",'unixepoch')" : '')).all()).results || [];
    rr.forEach(r => {
      const o = out[r.cid] = out[r.cid] || { orders: 0, spent: 0, cancelled: 0, cancelledVal: 0, returned: 0, returns: 0, last: 0 };
      const lines = String(r.items || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      o.returns += 1;
      o.returned += lines.length || 1;
    });
  } catch (e) {}
  return out;
};

// ---- Audit log: records admin sign-ins and every admin change (who/when/what). Never stores passwords, keys or bodies. ----
const AUD_KEYS = ['id', 'action', 'status', 'email', 'order', 'ticket', 'name', 'code', 'sku'];
export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  let body = null; const m = request.method; const p = params.path || [];
  const isLogin = p[0] === 'login' && m === 'POST';
  const isLogout = p[0] === 'logout';
  const mut = m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
  let adminCall = false;
  try { if (mut && env.DB && (isLogin || isLogout || (await isAuthed(request, env)))) { adminCall = true; if (!isLogin && !(p[0] === 'img')) { try { body = await request.clone().json(); } catch (e) {} } } } catch (e) {}
  const res = await onRequestInner(ctx);
  if (adminCall && p[0] !== 'notifications' && p[0] !== 'cust') {
    try {
      const db = await getDb(env); if (db) {
        let d = ''; if (body && typeof body === 'object' && !Array.isArray(body)) d = AUD_KEYS.filter(k => body[k] != null && typeof body[k] !== 'object').map(k => k + '=' + String(body[k]).replace(/\s+/g, ' ').slice(0, 60)).join(' ');
        const act = isLogin ? (res.status === 200 ? 'admin sign-in' : 'admin sign-in FAILED') : isLogout ? 'admin sign-out' : (m + ' ' + p.join('/'));
        if (!(isLogout && res.status !== 200)) {
          await db.prepare('INSERT INTO audit(ts,ip,action,path,status,detail) VALUES(?1,?2,?3,?4,?5,?6)').bind(nowS(), String(request.headers.get('cf-connecting-ip') || '').slice(0, 45), act, '/api/' + p.join('/'), res.status, d.slice(0, 300)).run();
          if (Math.random() < 0.02) await db.prepare('DELETE FROM audit WHERE id < (SELECT MAX(id) FROM audit) - 5000').run();
        }
      }
    } catch (e) {}
  }
  return res;
}
