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
    if (p[0] === 'order' && method === 'POST') {
      if (!kv) return J({ error: 'Storage not connected' }, 500);
      const b = await request.json().catch(() => ({}));
      const cl = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
      const name = cl(b.name, 80), phone = cl(b.phone, 20).replace(/[^0-9+]/g, ''), address = cl(b.address, 300), pin = cl(b.pincode, 10).replace(/[^0-9]/g, '');
      if (b.website) return J({ ok: true });
      if (!name || phone.replace(/\D/g, '').length < 10 || !address || pin.length < 5) return J({ error: 'Please fill name, phone, address and pincode' }, 400);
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
      od.items.unshift({ id, customer: name, phone, email: '', items: lines.join('\n') + '\nAddress: ' + address + ', PIN ' + pin, total, payment: 'Pending (online payment not connected)', status: 'New', date: new Date().toISOString().slice(0, 16).replace('T', ' ') });
      await kv.put('c:orders', JSON.stringify(od));
      return J({ ok: true, id, total });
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
