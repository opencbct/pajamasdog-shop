#!/usr/bin/env python3
"""11-29 형님 "바꿔": items big marketplaces sell for less than our CJ cost+shipping (COMMON in
outreach/price_review.json, from tools/price_review.py) leave our own shop. In their place: one honest
"… on Amazon" shelf card per kind, linking to an Amazon search with our tag (pajamasdog-20).
No CJ photos on shelves (they would not be the Amazon item) — plain colour card.
Removed ids are kept in products/moved_to_amazon.json so this can be undone (python3 tools/move_common_to_amazon.py --undo)."""
import json, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FEED, MOVED = f'{ROOT}/products/feed.json', f'{ROOT}/products/moved_to_amazon.json'
TAG = 'pajamasdog-20'
feed = json.load(open(FEED))
if '--undo' in sys.argv:
    back = json.load(open(MOVED)); feed = [p for p in feed if not p['id'].startswith('az-')] + back['items']
    json.dump(feed, open(FEED, 'w'), ensure_ascii=False, indent=1); os.remove(MOVED); print('restored', len(back['items'])); sys.exit()
common = {r['id'] for r in json.load(open(f'{ROOT}/outreach/price_review.json')) if r['g'] == 'COMMON'}
# kind → (shelf name, amazon query, our cat, colour)
KINDS = [   # (match, shelf, amazon query, our cat, colour, filter tags)
  (r'raincoat|rain', 'Dog raincoats', 'dog raincoat', 'pajamas', '#2f5d62', ['coat']),
  (r'coat|jacket|parka|down|padded', 'Dog coats & jackets', 'dog winter coat', 'pajamas', '#3d4a6b', ['coat']),
  (r'sweater|hoodie|sweatshirt|knit', 'Dog sweaters & hoodies', 'dog sweater', 'pajamas', '#6b3d4a', ['sweater']),
  (r'vest|anxiety', 'Dog vests', 'dog vest', 'pajamas', '#4a4a3d', ['coat']),
  (r'harness|brace', 'Dog harnesses', 'dog harness', 'acc', '#3d6b4a', ['harness', 'leash']),
  (r'leash|lead', 'Dog leashes', 'dog leash', 'acc', '#5d4a2f', ['harness', 'leash']),
  (r'collar|tag', 'Dog collars & tags', 'dog collar', 'acc', '#6b5a3d', ['harness', 'leash']),
  (r'boot|shoe|sock', 'Dog boots & socks', 'dog boots', 'acc', '#3d3b3c', ['socks', 'glove']),
  (r'goggle|glasses', 'Dog goggles & sunglasses', 'dog goggles', 'acc', '#2f4f6b', ['glasses']),
  (r'bed|cushion|mat|blanket|sofa|nest', 'Dog beds & blankets', 'dog bed', 'acc', '#5a4a6b', ['bed']),
  (r'bowl|feeder|fountain|dispenser', 'Pet bowls & feeders', 'dog bowl', 'acc', '#3d5a6b', ['bowl']),
  (r'toy|ball|chew|plush', 'Dog toys', 'dog toys', 'acc', '#6b3d5a', ['toy']),
  (r'carrier|bag|backpack|seat', 'Pet carriers & bags', 'pet carrier', 'acc', '#4a3d6b', ['carrier']),
  (r'.', 'More dog clothes & gear', 'dog clothes', 'acc', '#3d3b3c', []),
]
# 11-29 형님 home boxes: shelves we have no own items for yet (partner feeds fill them later)
EXTRA = [('Luxury dog collars & leashes', 'luxury designer dog collar', 'acc', '#2b2620', ['luxury', 'harness', 'leash']),
         ('Luxury dog beds', 'luxury dog bed', 'acc', '#2b2620', ['luxury', 'bed']),
         ('Grooming & paw gloves', 'pet grooming glove', 'acc', '#3d4a4a', ['glove']),
         ('Slow feeder & ceramic bowls', 'dog slow feeder ceramic bowl', 'acc', '#3d5a6b', ['bowl']),
         ('Custom name collars', 'personalized dog collar with name', 'acc', '#5a3d2f', ['custom', 'harness', 'leash']),
         ('Custom name tags', 'personalized dog id tag engraved', 'acc', '#5a3d2f', ['custom']),
         ('Custom pet blankets & mugs', 'custom pet photo blanket', 'acc', '#5a3d2f', ['custom', 'bed']),
         ('Cat trees & beds', 'cat tree', 'acc', '#4a3d5a', ['cats', 'bed']),
         ('Cat toys', 'cat toys interactive', 'acc', '#4a3d5a', ['cats', 'toy'])]
moved, used = [], {}
for p in feed:
    if p.get('src') == 'pd' and p['id'] in common:
        moved.append(p)
        k = next(k for k in KINDS if re.search(k[0], p['name'], re.I)); used[k[1]] = used.get(k[1], 0) + 1
keep = [p for p in feed if not (p.get('src') == 'pd' and p['id'] in common) and not p['id'].startswith('az-')]
shelves = []
def shelf(name, q, cat, col, tags):
    slug = re.sub(r'[^a-z]+', '-', name.lower()).strip('-')
    return {'id': f'az-{slug}', 'src': 'amazon', 'cat': cat, 'name': f'{name} on Amazon', 'tags': tags,
            'note': 'Compare many brands and prices · ships from Amazon', 'color': col,
            'url': f"https://www.amazon.com/s?k={q.replace(' ', '+')}&tag={TAG}", 'shelf': True}
for rx, name, q, cat, col, tags in KINDS:
    if name in used: shelves.append(shelf(name, q, cat, col, tags))
shelves += [shelf(*e) for e in EXTRA]
json.dump({'note': '11-29 COMMON items moved to Amazon shelves; --undo restores', 'items': moved}, open(MOVED, 'w'), ensure_ascii=False, indent=1)
json.dump(keep + shelves, open(FEED, 'w'), ensure_ascii=False, indent=1)
print('moved', len(moved), '| shelves', len(shelves), '| pd left', sum(p.get('src') == 'pd' for p in keep))
