#!/usr/bin/env python3
"""12-03 형님 "???" at empty paw cards: Amazon shelf cards get a category mood photo from our own img/p
(a picture of the kind of item, not a claim it is the Amazon product). Re-run safely."""
import json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = {'az-dog-raincoats': 'puffer_pom', 'az-dog-coats-jackets': 'puffer_four', 'az-dog-sweaters-hoodies': 'pom_sweater',
       'az-dog-vests': 'yorkie_tee', 'az-dog-harnesses': 'maltese_harness', 'az-dog-leashes': 'leash_jack',
       'az-dog-collars-tags': 'corgi_walk', 'az-dog-boots-socks': 'running', 'az-dog-goggles-sunglasses': 'goggles',
       'az-dog-beds-blankets': 'cavalier_blanket', 'az-pet-bowls-feeders': 'paw_bowls', 'az-dog-toys': 'ball_toy',
       'az-pet-carriers-bags': 'yorkie', 'az-more-dog-clothes-gear': 'plaid_pug', 'az-luxury-dog-collars-leashes': 'tophat',
       'az-luxury-dog-beds': 'pajama_bichon', 'az-grooming-paw-gloves': 'lying_dog', 'az-slow-feeder-ceramic-bowls': 'food_circle',
       'az-custom-name-collars': 'scarf_poodle', 'az-custom-name-tags': 'collie', 'az-custom-pet-blankets-mugs': 'pug_blanket',
       'az-cat-trees-beds': 'cat_white', 'az-cat-toys': 'rope_toys'}
F = f'{ROOT}/products/feed.json'
feed = json.load(open(F)); n = 0
for p in feed:
    if p.get('shelf') and p['id'] in IMG: p['img'] = f"img/p/{IMG[p['id']]}.webp"; n += 1
json.dump(feed, open(F, 'w'), ensure_ascii=False, indent=1)
print('shelf images', n, '| missing', [p['id'] for p in feed if p.get('shelf') and not p.get('img')])
