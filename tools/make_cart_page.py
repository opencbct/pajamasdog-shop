#!/usr/bin/env python3
"""11-29 형님: bag (cart) page with shipping + tax + total, built from product.html's head/header/footer."""
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(ROOT, 'product.html')).read()
head = src[:src.index('<style>')].replace('<title>PajamasDog</title>', '<title>Your bag — PajamasDog</title>')
body_head = src[src.index('<link rel="stylesheet" href="logo-motion.css">'):src.index('<main id="main"')]
footer = src[src.index('<footer>'):src.index('</footer>') + 9]
scripts = [l for l in src.splitlines() if l.startswith('<script') and 'src=' in l and 'track.js' not in l]
CSS = """<style>
.bag{max-width:640px;margin:0 auto;padding:8px 16px 40px}
.bag h1{font-weight:300;font-size:28px;margin:6px 0 14px}
.ln{display:grid;grid-template-columns:76px 1fr auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.08)}
.ln img{width:76px;height:76px;object-fit:cover;border-radius:14px;background:#2a2636}
.ln b{font-weight:300;display:block}.ln small{opacity:.6;font-size:12px}
.ln .pr{text-align:right;font-weight:300;color:#77c7e3}.ln button{background:none;border:0;color:#ff8fb8;font:inherit;font-size:12px;cursor:pointer;padding:4px 0}
.sum{margin-top:18px;border-radius:18px;background:var(--card);padding:16px 18px;font-weight:300}
.sum div{display:flex;justify-content:space-between;gap:12px;padding:5px 0}.sum small{opacity:.6;font-size:12px;display:block;margin-top:-2px}
.sum .tot{border-top:1px solid rgba(255,255,255,.12);margin-top:8px;padding-top:10px;font-size:20px}
.sum .tot span:last-child{color:#77c7e3}
.empty{opacity:.7;padding:30px 0}
.brk{grid-column:2 / 4;display:grid;grid-template-columns:1fr auto;gap:2px 10px;font-size:12px;font-weight:300;opacity:.75;margin-top:6px;padding-top:6px;border-top:1px dashed rgba(255,255,255,.12)}
.brk span:nth-last-child(-n+2){opacity:1;font-weight:400}
.cbtn{color:#77c7e3;font-size:12px;text-decoration:none}
</style>
"""
JS = """<script>
(async () => {
  const list = document.getElementById('list'), sum = document.getElementById('sum');
  const P = await PRICES;
  let draw = async () => {
    const bag = bagGet();
    if(!bag.length){ list.innerHTML = '<p class="empty">Your bag is empty. <a href="/#shop" style="text-decoration:underline">Keep shopping</a></p>'; sum.innerHTML = ''; return; }
    const rows = await Promise.all(bag.map(async (l, i) => ({ l, i, p: await getProduct(l.id) })));
    // 11-29 형님: each line + the summary show item / custom / shipping / tax / subtotal separately.
    // CUSTOM_FEE stays 0 until name printing really ships (Printify); then set it and the server must charge the same.
    const CUSTOM_FEE = 0, SHIP = 0, TAX = 0;
    let sub = 0, cust = 0;
    list.innerHTML = rows.map(({l, i, p}) => {
      if(!p) return '';
      const price = priceSync(P, p, l.c, l.size) ?? p.price; sub += price;
      const cf = (l.custom && p.custom_required) ? (p.custom_fee || 0) : 0; cust += cf;
      const money = v => v ? '$' + v.toFixed(2) : '$0.00';
      const color = (p.colors||[])[l.c] || '';
      return `<div class="ln"><a href="product.html?id=${encodeURIComponent(p.id)}">${p.img?`<img src="${p.img}" alt="">`:'<img alt="">'}</a>
        <div><b>${p.name}</b><small>${[color, l.size].filter(Boolean).join(' · ')}</small>
        ${l.custom ? `<small style="opacity:.9;color:#77c7e3">✏️ Name: <b style="display:inline">${String(l.custom.name).replace(/[<>&"]/g,'')}</b> · ${p.custom_required ? 'made into the item' : 'preview only'}</small>` : ''}<br>
        <a class="cbtn" href="name.html?id=${encodeURIComponent(p.id)}&line=${i}">${l.custom ? '✏️ Edit name' : '✏️ Custom name'}</a> · <button data-del="${i}">Remove</button></div>
        <div class="pr">$${(price + cf).toFixed(2)}</div>
        <div class="brk"><span>Item</span><span>${money(price)}</span><span>Custom name</span><span>${l.custom ? (cf ? money(cf) : 'free preview') : (p.custom_required ? 'add a name' : '—')}</span><span>Shipping</span><span>Free</span><span>Tax</span><span>$0.00</span><span>Subtotal</span><span>${money(price + cf + SHIP + TAX)}</span></div></div>`;
    }).join('');
    sum.innerHTML = `<div class="sum">
      <div><span>Items (${bag.length})</span><span>$${sub.toFixed(2)}</span></div>
      <div><span>Custom names<small>${cust ? 'made in the USA · AI picture after you order' : 'preview only on these items'}</small></span><span>$${cust.toFixed(2)}</span></div>
      <div><span>Shipping<small>US 7–12 days · Canada 7–15 days · tracking by e-mail</small></span><span>Free</span></div>
      <div><span>Sales tax</span><span>$0.00</span></div>
      <div><span>Discount<small>WELCOME10 or partner code — enter it on the next page</small></span><span>at checkout</span></div>
      <div class="tot"><span>Subtotal</span><span>$${(sub + cust + SHIP + TAX).toFixed(2)}</span></div>
    </div><div style="display:grid;gap:10px;margin-top:14px"><button class="btn" id="pay">Checkout · $${(sub + cust + SHIP + TAX).toFixed(2)}</button><a class="btn ghost" href="/#shop">Keep shopping</a></div>
    <p style="font-size:12px;opacity:.55;margin-top:10px">Secure payment by Stripe. All sales final — <a href="returns.html" style="text-decoration:underline">Shipping &amp; Returns</a>.</p>`;
    document.getElementById('pay').onclick = () => payDirect(bagGet());
  };
  // 11-29 형님: lines with a saved name show the photo with the name on it
  const decorate = () => bagGet().forEach((l, i) => { if (!l.custom || /^pf-/.test(l.id)) return; const a = list.querySelectorAll('.ln')[i]?.querySelector('a img'); if (!a) return;
    namedPreview(a.getAttribute('src'), l.custom, 240).then(cv => { if (cv) { cv.style.cssText = 'width:76px;height:76px;border-radius:14px;display:block'; a.replaceWith(cv); } }); });
  const _draw = draw; draw = async () => { await _draw(); decorate(); };
  list.addEventListener('click', e => { const b = e.target.closest('[data-del]'); if(!b) return; const bag = bagGet(); bag.splice(+b.dataset.del, 1); bagSet(bag); draw(); });
  draw();
})();
</script>
"""
page = head + CSS + body_head + '<main class="bag"><h1>Your bag</h1><div id="list"></div><div id="sum"></div></main>\n' + footer + '\n' + '\n'.join(scripts) + '\n' + JS + '</body>\n</html>\n'
open(os.path.join(ROOT, 'cart.html'), 'w').write(page)
print('cart.html', scripts)
