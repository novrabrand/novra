// Payment provider switch. 'demo' = simulated online payments (no real money). Later: 'cashfree'.
const PAYMENT_MODE = 'demo';
const PAYNAME = { cod: 'Cash on Delivery', upi: 'UPI', card: 'Debit/Credit Card', netbanking: 'Net Banking' };
const PUB = ['site', 'hero', 'categories', 'products', 'marketing'];
const PRIV = ['orders', 'coupons', 'settings'];
const NAMES = PUB.concat(PRIV);
const DEF = { orders: { items: [] }, coupons: { items: [] }, settings: { store_name: 'Nøvra', email: '', phone: '', whatsapp: '', address: '', currency: 'Rs' } };
const enc = new TextEncoder();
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
const cleanAd = a => ({ name: cln(a.name, 80), phone: cln(a.phone, 20).replace(/[^0-9+]/g, ''), alt: cln(a.alt, 20).replace(/[^0-9+]/g, ''), pin: cln(a.pin, 10).replace(/\D/g, ''), house: cln(a.house, 100), street: cln(a.street, 120), area: cln(a.area, 120), landmark: cln(a.landmark, 100), city: cln(a.city, 60), state: cln(a.state, 60), type: ['Home', 'Work', 'Other'].includes(a.type) ? a.type : 'Home' });
const fmtAd = a => [a.house, a.street, a.area].filter(Boolean).join(', ') + (a.landmark ? ', Near ' + a.landmark : '') + ', ' + a.city + ', ' + a.state + ' - ' + a.pin;
const NOMAIL = '@phone.novra';
const pubU = u => ({ id: u.id, name: u.name, email: String(u.email).endsWith(NOMAIL) ? '' : u.email, phone: u.phone, addresses: u.addresses || [], wish: u.wish || [], created: u.created });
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
        const u = { id: 'C' + Date.now().toString(36).toUpperCase(), name, email, phone: ph, salt, hash: await pbk(pw, salt), addresses: [], wish: [], terms: new Date().toISOString().slice(0, 10), created: new Date().toISOString().slice(0, 16).replace('T', ' ') };
        await kv.put('u:' + email, JSON.stringify(u)); await kv.put('ph:' + ph, email);
        const ix = JSON.parse((await kv.get('idx:cust')) || '[]'); ix.unshift({ id: u.id, name, email, phone: ph, created: u.created });
        await kv.put('idx:cust', JSON.stringify(ix.slice(0, 5000)));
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
        u.addresses = (Array.isArray(b.addresses) ? b.addresses : []).slice(0, 5).map(cleanAd);
        await kv.put('u:' + u.email, JSON.stringify(u));
        return J({ user: pubU(u) });
      }
      if (act === 'profile' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); const nm = cln(b.name, 80); if (nm.length < 2) return J({ error: 'Please enter your name' }, 400);
        u.name = nm; await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
      }
      if (act === 'wishlist' && method === 'PUT') {
        const b = await request.json().catch(() => ({})); u.wish = (Array.isArray(b.wish) ? b.wish : []).slice(0, 100).map(x => cln(x, 120)); await kv.put('u:' + u.email, JSON.stringify(u)); return J({ user: pubU(u) });
      }
      if (act === 'orders' && method === 'GET') {
        const od = JSON.parse((await kv.get('c:orders')) || '{"items":[]}');
        return J({ orders: (od.items || []).filter(o => o.cid === u.id || (o.email && o.email === u.email)).slice(0, 30).map(o => ({ id: o.id, date: o.date, items: o.items, total: o.total, status: o.status, payment: o.payment })) });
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
      if (ad.name.length < 2 || ad.phone.replace(/\D/g, '').length < 10 || ad.pin.length !== 6 || !ad.house || !ad.street || !ad.area || !ad.city || !ad.state) return J({ error: 'Please fill the full delivery address' }, 400);
      const name = ad.name, phone = ad.phone;
      const pay = PAYNAME[b.pay] ? b.pay : 'cod'; const cod = pay === 'cod';
      if (!cod && (PAYMENT_MODE !== 'demo' || b.demo !== 'success')) return J({ error: 'Payment was not completed' }, 402);
      const list = (Array.isArray(b.items) && b.items.length ? b.items : [{ product: b.product, color: b.color, size: b.size, qty: b.qty }]).slice(0, 10);
      const pv = await kv.get('c:products'); const pr = pv ? JSON.parse(pv) : null;
      let total = 0, stockChanged = false; const lines = [];
      for (const it of list) {
        const prod = pr && (pr.products || []).find(x => x.name === it.product && x.active !== false);
        if (!prod) return J({ error: 'Product not found' }, 404);
        const qty = Math.max(1, Math.min(10, parseInt(it.qty) || 1));
        const sk = String(it.color || '') + '|' + String(it.size || '');
        if (prod.stock && prod.stock[sk] !== undefined && prod.stock[sk] !== '' && prod.stock[sk] !== null) {
          const left = Number(prod.stock[sk]) || 0;
          if (left <= 0) return J({ error: prod.name + ': sorry, this colour and size is out of stock.' }, 409);
          if (qty > left) return J({ error: prod.name + ': only ' + left + ' left in stock.' }, 409);
          prod.stock[sk] = left - qty; stockChanged = true;
        }
        total += Number(prod.price || 0) * qty;
        lines.push(prod.name + ' x' + qty + ' | size ' + cl(it.size, 20) + ' | colour ' + cl(it.color, 20));
      }
      if (stockChanged) await kv.put('c:products', JSON.stringify(pr));
      const ov = await kv.get('c:orders'); const od = ov ? JSON.parse(ov) : { items: [] };
      od.items = od.items || [];
      if (od.items.length > 3000) return J({ error: 'Try later' }, 429);
      const id = 'NV' + Date.now().toString(36).toUpperCase();
      od.items.unshift({ id, customer: name, phone, email: String(cu.email).endsWith(NOMAIL) ? '' : cu.email, cid: cu.id, items: lines.join('\n'), address: ad.name + ', ' + ad.phone + (ad.alt ? ' (alt ' + ad.alt + ')' : '') + '\n' + fmtAd(ad) + ' [' + ad.type + ']', total, payment: cod ? 'Cash on Delivery' : 'DEMO - ' + PAYNAME[pay] + ' (simulated, no real money received)', demo: !cod, status: 'New', date: new Date().toISOString().slice(0, 16).replace('T', ' ') });
      await kv.put('c:orders', JSON.stringify(od));
      return J({ ok: true, id, total, pay, demo: !cod, address: fmtAd(ad) });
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
    if (p[0] === 'customers' && method === 'GET') return J({ items: JSON.parse((await kv.get('idx:cust')) || '[]') });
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
    if (p[0] === 'c' && method === 'GET' && PRIV.includes(p[1])) {
      const v = await kv.get('c:' + p[1]);
      return v ? new Response(v, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }) : J(DEF[p[1]]);
    }
    if (p[0] === 'c' && method === 'PUT' && NAMES.includes(p[1])) {
      const t = await request.text();
      if (t.length > 900000) return J({ error: 'Too big' }, 413);
      JSON.parse(t);
      await kv.put('c:' + p[1], t);
      return J({ ok: true });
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
    return J({ error: 'Server error' }, 500);
  }
}
