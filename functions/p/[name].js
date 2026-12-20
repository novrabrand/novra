export async function onRequestGet({ params, env, request }) {
  const name = decodeURIComponent(String((params && params.name) || ''));
  const url = new URL(request.url);
  const origin = url.origin;
  const coupon = String(url.searchParams.get('coupon') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  let p = null;
  try {
    const raw = await env.NOVRA_KV.get('c:products');
    const j = raw ? JSON.parse(raw) : null;
    p = ((j && j.products) || []).find(x => x && x.name === name) || null;
  } catch (e) {}
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const price = p ? Number(p.price || 0) : 0;
  const mrp = p ? Number(p.mrp || 0) : 0;
  const money = n => 'Rs ' + Number(n || 0).toLocaleString('en-IN');
  const desc = p ? (money(price) + (mrp > price ? ' (MRP ' + money(mrp) + ')' : '') + ' \u00b7 ' + String(p.category || 'NOVRA') + '. ' + String(p.description || '').replace(/\s+/g, ' ').slice(0, 130)).trim() : 'Small-batch menswear from NOVRA.';
  let img = p && p.image ? String(p.image) : '/og.png';
  if (!/^https?:/i.test(img)) img = origin + '/' + img.replace(/^\.?\//, '');
  const canonical = origin + '/p/' + encodeURIComponent(name);
  const target = '/?p=' + encodeURIComponent(name) + (coupon ? '&coupon=' + encodeURIComponent(coupon) : '');
  const title = p ? p.name : 'NOVRA';
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + esc(title) + ' | NOVRA</title>'
    + '<meta name="description" content="' + esc(desc) + '">'
    + '<meta property="og:type" content="product"><meta property="og:site_name" content="NOVRA">'
    + '<meta property="og:title" content="' + esc(title) + '">'
    + '<meta property="og:description" content="' + esc(desc) + '">'
    + '<meta property="og:image" content="' + esc(img) + '">'
    + '<meta property="og:image:alt" content="' + esc(title) + '">'
    + '<meta property="og:url" content="' + esc(canonical) + '">'
    + '<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + esc(title) + '">'
    + '<meta name="twitter:description" content="' + esc(desc) + '"><meta name="twitter:image" content="' + esc(img) + '">'
    + '<link rel="canonical" href="' + esc(canonical) + '">'
    + '<script>location.replace(' + JSON.stringify(target) + ');</script>'
    + '</head><body style="font:16px system-ui;padding:24px;color:#111">'
    + '<h1 style="margin:0 0 8px">' + esc(title) + '</h1><p style="color:#555">' + esc(desc) + '</p>'
    + '<p><a href="' + esc(target) + '" style="color:#111">Open this product on NOVRA</a></p></body></html>';
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
