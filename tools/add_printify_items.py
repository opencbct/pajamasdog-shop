#!/usr/bin/env python3
"""11-29 형님 "Printify 상품만 먼저 열자" + "제품에서 / 커스텀에서 / 포장에서 남기고":
three custom-name items made by Printify (US). Price = item price; the name is a separate custom fee line.
Writes into server/catalog.json (checkout), products/feed.json (site), products/prices.json (per-variant price).
Printify variant ids from the sample products (outreach/printify/*.json). Re-run safely (replaces pf-* entries)."""
import json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TAG = {  # Pet Tag (Engraving), blueprint 10674, provider 99 — cost $8.69 + ship $5.69
    'id': 'pf-tag', 'name': 'Custom Engraved Name Tag', 'cat': 'acc', 'tags': ['custom', 'tag', 'collar'],
    'note': "Your pet's name laser-engraved · 3 shapes · 5 colors · made in the USA",
    'img': 'img/pf/tag_bone.webp', 'fee': 799, 'bp': 10674, 'pp': 99, 'pos': 'front', 'area': [756, 907], 'how': 'engrave',
    'sizes': [], 'base': 1999,
    'variants': {f'{s} {c}': 397011 + i * 5 + j for i, s in enumerate(['Circle', 'Heart', 'Bone']) for j, c in enumerate(['Black', 'Blue', 'Silver', 'Red', 'Pink'])},
}
BANDANA = {  # Clip-on Pet Bandana, blueprint 1672, provider 99 — cost $8.89–12.99 + ship $5.69
    'id': 'pf-bandana', 'name': 'Custom Name Bandana', 'cat': 'acc', 'tags': ['custom', 'scarf', 'bandana'],
    'note': "Your pet's name printed big · clip-on collar · made in the USA",
    'img': 'img/pf/bandana.webp', 'fee': 799, 'bp': 1672, 'pp': 99, 'pos': 'front', 'area': [2175, 1237], 'how': 'print',
    'sizes': ['S', 'M', 'XL'], 'base': 2199, 'vbase': {'XL': 2499},
    'variants': {'Sky Blue-S': 115222, 'Sky Blue-M': 115223, 'Sky Blue-XL': 115225},
}
HOODIE = {  # Pet Hoodie with Collar Hole, blueprint 10741, provider 99 — cost $37.47–46.60 + ship $5.89
    'id': 'pf-hoodie', 'name': 'Custom Name Pet Hoodie', 'cat': 'pajamas', 'tags': ['custom', 'hoodie', 'tops'],
    'note': "Your pet's name printed on the back · 4 colors · XS–2XL · made in the USA",
    'img': 'img/pf/hoodie_black.webp', 'fee': 999, 'bp': 10741, 'pp': 99, 'pos': 'back_dtg', 'area': [2126, 2717], 'how': 'print',
    'sizes': ['XS', 'S', 'M', 'L', 'XL', '2XL'], 'base': 5999, 'vbase': {'XL': 6999, '2XL': 6999},
    'variants': {f'{c}-{s}': vid for c, base in (('Black', 399941), ('Grey', 399947), ('Navy', 399953), ('Pink', 399959))
                 for s, vid in zip(['2XL', 'L', 'M', 'S', 'XL', 'XS'], range(base, base + 6))},
}
ITEMS = [TAG, BANDANA, HOODIE]

def colors_of(it):
    seen = []
    for k in it['variants']:
        c = k.rsplit('-', 1)[0] if it['sizes'] else k
        if c not in seen: seen.append(c)
    return seen

def vprice(it, key):
    size = key.rsplit('-', 1)[1] if it['sizes'] else ''
    return it.get('vbase', {}).get(size, it['base'])

cat = json.load(open(f'{ROOT}/server/catalog.json'))
feed = [p for p in json.load(open(f'{ROOT}/products/feed.json')) if not p['id'].startswith('pf-')]
prices = json.load(open(f'{ROOT}/products/prices.json'))
for it in ITEMS:
    cols = colors_of(it)
    cat['items'][it['id']] = {'name': it['name'], 'price': it['base'], 'colors': cols, 'sizes': it['sizes'], 'variants': it['variants'],
                              'vprice': {k: vprice(it, k) for k in it['variants']}, 'custom_fee': it['fee'], 'custom_required': True,
                              'pf': {'blueprint': it['bp'], 'provider': it['pp'], 'position': it['pos'], 'area': it['area'], 'how': it['how']}}
    prices[it['id']] = {'c': cols, 'one': not it['sizes'], 'v': {k: vprice(it, k) for k in it['variants']}}
    feed.insert(0, {'id': it['id'], 'src': 'pd', 'cat': it['cat'], 'name': it['name'], 'note': it['note'], 'img': it['img'], 'price': it['base'] / 100,
                    'sizes': it['sizes'], 'colors': cols, 'tags': it['tags'], 'pop': 0, 'custom_fee': it['fee'] / 100, 'custom_required': True,
                    'pf': {'area': it['area'], 'how': it['how']}, 'badge': 'NEW'})
json.dump(cat, open(f'{ROOT}/server/catalog.json', 'w'), ensure_ascii=False, indent=1)
json.dump(feed, open(f'{ROOT}/products/feed.json', 'w'), ensure_ascii=False, indent=1)
json.dump(prices, open(f'{ROOT}/products/prices.json', 'w'), ensure_ascii=False)
print('added', [(it['id'], len(it['variants']), colors_of(it)) for it in ITEMS])
