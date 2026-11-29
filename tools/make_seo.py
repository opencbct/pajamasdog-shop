#!/usr/bin/env python3
"""11-28 형님: Google could not read our products (product.html fills itself with JS).
Writes one plain HTML page per live product at p/<id>.html (name, price, photo, schema.org Product),
plus sitemap.xml and robots.txt. Run after every feed change:  python3 tools/make_seo.py
"""
import json, re, html, os, datetime
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = 'https://pajamasdog.com'
feed = json.load(open(f'{ROOT}/products/feed.json'))
shop = open(f'{ROOT}/shop.js').read()
broken = set(re.findall(r"'(cj-[0-9A-F]+)'", re.search(r'const BROKEN = new Set\(\[(.*?)\]\)', shop).group(1)))
EDIBLE = re.compile(r'\b(treat|food|kibble|jerky|chew stick|supplement|cbd|vitamin)s?\b', re.I)

def live(p):
    if p.get('src') != 'pd' or p['id'] in broken: return False
    if p.get('cat') == 'food' or EDIBLE.search(p['name']): return False
    return True

seen, items = set(), []
for p in feed:
    if live(p) and p['id'] not in seen:
        seen.add(p['id']); items.append(p)

CAT = {'pajamas': 'Pajamas', 'coat': 'Coats & jackets', 'sweater': 'Sweaters', 'dress': 'Dresses', 'costume': 'Costumes',
       'socks': 'Boots & socks', 'hat': 'Hats', 'harness': 'Harnesses & leashes', 'carrier': 'Carriers', 'bowl': 'Bowls'}
e = lambda s: html.escape(str(s), quote=True)
os.makedirs(f'{ROOT}/p', exist_ok=True)
for f in os.listdir(f'{ROOT}/p'):
    if f.endswith('.html') and f[:-5] not in seen: os.remove(f'{ROOT}/p/{f}')   # item gone → page gone

for p in items:
    pid, name = p['id'], p['name']
    pet = 'cats' if p.get('pet') == 'cat' else 'dogs'
    cat = CAT.get(p.get('cat'), 'Pet clothes')
    img = f"{SITE}/{p['img']}"
    price = f"{p['price']:.2f}"
    note = p.get('note', '')
    sizes = ', '.join(p.get('sizes') or [])
    colors = ', '.join(p.get('colors') or [])
    desc = f"{name} for {pet}. {note}. Free shipping to the US and Canada. 10% off your first order with code WELCOME10."
    buy = f"{SITE}/product.html?id={pid}&src=seo"
    ld = {"@context": "https://schema.org", "@type": "Product", "name": name, "image": [img], "sku": pid,
          "description": desc, "brand": {"@type": "Brand", "name": "PajamasDog"}, "category": cat,
          "offers": {"@type": "Offer", "url": f"{SITE}/p/{pid}.html", "priceCurrency": "USD", "price": price,
                     "availability": "https://schema.org/InStock", "itemCondition": "https://schema.org/NewCondition",
                     "shippingDetails": {"@type": "OfferShippingDetails",
                                         "shippingRate": {"@type": "MonetaryAmount", "value": "0", "currency": "USD"},
                                         "shippingDestination": [{"@type": "DefinedRegion", "addressCountry": "US"},
                                                                 {"@type": "DefinedRegion", "addressCountry": "CA"}]}}}
    page = f'''<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(name)} for {pet} · ${price} · PajamasDog</title>
<meta name="description" content="{e(desc)}">
<link rel="canonical" href="{SITE}/p/{pid}.html">
<meta property="og:type" content="product"><meta property="og:title" content="{e(name)} · PajamasDog">
<meta property="og:description" content="{e(desc)}"><meta property="og:image" content="{e(img)}">
<meta property="og:url" content="{SITE}/p/{pid}.html"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico?v=4" sizes="48x48"><meta name="theme-color" content="#15131c">
<script type="application/ld+json">{json.dumps(ld)}</script>
<style>body{{margin:0;background:#15131c;color:#fff;font:300 16px/1.5 Nunito,-apple-system,Helvetica,Arial,sans-serif}}
main{{max-width:880px;margin:0 auto;padding:16px}}header a{{color:#fff;text-decoration:none}}header img{{height:40px}}
.two{{display:grid;gap:24px}}@media(min-width:768px){{.two{{grid-template-columns:1fr 1fr;align-items:start}}}}
.two>img{{width:100%;aspect-ratio:1;object-fit:cover;border-radius:24px}}h1{{font-weight:300;font-size:28px;line-height:1.2;margin:0 0 6px}}
.price{{font-size:26px;margin:6px 0}}.m{{opacity:.7}}.btn{{display:inline-block;background:#ff3d7f;color:#fff;border-radius:999px;padding:14px 28px;text-decoration:none;margin:14px 0}}
nav a{{color:#9ecbff;margin-right:12px}}</style>
<script defer src="/track.js?v=1"></script>
</head><body><main>
<header><a href="/?src=seo"><img src="/img/logo2/bone.webp?v=2" alt="PajamasDog" style="width:200px;height:auto"></a></header>
<div class="two"><img src="{e(img)}" alt="{e(name)}" width="600" height="600">
<div><p class="m">{e(cat)} · for {pet}</p><h1>{e(name)}</h1>
<div class="price">${price}</div>
<p>{e(note)}</p>
{f'<p class="m">Sizes: {e(sizes)}</p>' if sizes else ''}{f'<p class="m">Colors: {e(colors)}</p>' if colors else ''}
<p class="m">Free shipping to the US (7–12 days) and Canada (7–15 days). New customers: 10% off the first order with code WELCOME10.</p>
<a class="btn" href="{e(buy)}">Choose size &amp; buy</a>
<nav><a href="/help.html">Help &amp; returns</a><a href="/?src=seo#shop">More pet clothes</a></nav></div></div>
</main></body></html>
'''
    open(f'{ROOT}/p/{pid}.html', 'w').write(page)

today = datetime.date.today().isoformat()
urls = [f'{SITE}/', f'{SITE}/show.html', f'{SITE}/card.html', f'{SITE}/gallery.html', f'{SITE}/partners.html', f'{SITE}/help.html']
urls += [f'{SITE}/p/{p["id"]}.html' for p in items]
sm = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
sm += ''.join(f'<url><loc>{u}</loc><lastmod>{today}</lastmod></url>\n' for u in urls) + '</urlset>\n'
open(f'{ROOT}/sitemap.xml', 'w').write(sm)
open(f'{ROOT}/robots.txt', 'w').write(f'User-agent: *\nAllow: /\nDisallow: /admin/\nSitemap: {SITE}/sitemap.xml\n')
print(f'{len(items)} product pages, {len(urls)} sitemap urls')
