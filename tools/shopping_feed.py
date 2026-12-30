#!/usr/bin/env python3
"""12-20 형님: free product listings. Writes products/shopping_feed.tsv (Google/Pinterest catalog format)
from products/feed.json: our own items only (src=pd), the ones that can really be bought.
Pinterest Catalogs and Google Merchant Center both read this URL: https://pajamasdog.com/products/shopping_feed.tsv
Re-run after any feed change: python3 -I tools/shopping_feed.py"""
import csv, json, os, re
from urllib.parse import urljoin
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = 'https://pajamasdog.com/'
feed = json.load(open(os.path.join(ROOT, 'products/feed.json')))
shop = open(os.path.join(ROOT, 'shop.js')).read()
broken = set(re.findall(r"'(cj-[\w]+)'", re.search(r'BROKEN = new Set\(\[(.*?)\]\)', shop, re.S).group(1)))
pages = set(os.listdir(os.path.join(ROOT, 'p')))
EDIBLE = re.compile(r'\b(treat|food|kibble|jerky|chew stick|supplement|cbd|vitamin)s?\b', re.I)
def gcat(p):
    t = set(p.get('tags') or [])
    if p.get('pet') == 'cat': return 'Animals & Pet Supplies > Pet Supplies > Cat Supplies'
    if p.get('cat') in ('pajamas', 'matching') or t & {'coat', 'sweater', 'hoodie', 'dress', 'costume', 'socks', 'hat', 'tops', 'jumpsuit', 'set', 'scarf'}:
        return 'Animals & Pet Supplies > Pet Supplies > Dog Supplies > Dog Apparel'
    if t & {'leash', 'collar', 'harness'}: return 'Animals & Pet Supplies > Pet Supplies > Pet Leashes'
    if 'bowl' in t: return 'Animals & Pet Supplies > Pet Supplies > Pet Bowls, Feeders & Waterers'
    if 'bed' in t: return 'Animals & Pet Supplies > Pet Supplies > Pet Beds'
    if 'toy' in t: return 'Animals & Pet Supplies > Pet Supplies > Pet Toys'
    return 'Animals & Pet Supplies > Pet Supplies'
KIND = {'socks': 'Dog shoes & boots', 'coat': 'Dog winter coat', 'sweater': 'Dog sweater', 'hoodie': 'Dog hoodie', 'costume': 'Dog costume',
        'dress': 'Dog dress', 'hat': 'Dog hat', 'harness': 'Dog harness', 'leash': 'Dog leash', 'bowl': 'Pet bowl', 'carrier': 'Pet carrier'}
rows, seen = [], set()
for p in feed:
    if p.get('src') != 'pd' or not p.get('img') or not p.get('price') or p['id'] in broken or p['id'] in seen: continue
    if EDIBLE.search(p['name']): continue
    if p.get('custom_required'): continue          # needs the pet's name typed in first
    seen.add(p['id'])
    tags = p.get('tags') or []
    kind = next((KIND[t] for t in tags if t in KIND), 'Dog pajamas' if p.get('cat') == 'pajamas' else 'Pet accessory')
    link = SITE + 'p/' + p['id'] + '.html' if p['id'] + '.html' in pages else SITE + 'product.html?id=' + p['id']
    sizes = ', '.join(p.get('sizes') or [])
    colors = p.get('colors') or []
    desc = f"{p['name']} by PajamasDog. {p.get('note') or ''} " + (f"Sizes {sizes}. " if sizes else '') + \
           (f"Colors: {', '.join(colors[:6])}. " if colors else '') + 'Free shipping to the US and Canada. Secure checkout, tracking by e-mail.'
    rows.append({'id': p['id'], 'title': f"{p['name']} – {kind}"[:150], 'description': re.sub(r'\s+', ' ', desc).strip()[:5000],
                 'link': link, 'image_link': urljoin(SITE, p['img']), 'price': f"{p['price']:.2f} USD",
                 'availability': 'in stock', 'condition': 'new', 'brand': 'PajamasDog', 'google_product_category': gcat(p),
                 'product_type': kind, 'color': colors[0] if len(colors) == 1 else '', 'size': sizes.split(', ')[0] if sizes else '',
                 'identifier_exists': 'no', 'shipping': 'US:::0.00 USD', 'age_group': 'adult'})
out = os.path.join(ROOT, 'products/shopping_feed.tsv')
with open(out, 'w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0]), delimiter='\t'); w.writeheader(); w.writerows(rows)
print(len(rows), 'items ->', out)
