#!/usr/bin/env python3
"""11-29 형님 "정리해": split our CJ items into
  COMMON  = sold everywhere (big marketplaces sell them for less than our CJ cost + shipping) → send to Amazon (tag pajamasdog-20)
  UNIQUE  = hard to find elsewhere (prints, costumes, matching, gift-able looks) → keep selling ourselves
  CHECK   = unclear → 형님 decides
Read-only on the shop: writes outreach/price_review.html (+ .json) for review. Nothing on the site changes."""
import json, os, re, html
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TAG = 'pajamasdog-20'
feed = [p for p in json.load(open(f'{ROOT}/products/feed.json')) if p.get('src') == 'pd']
COMMON = re.compile(r'\b(coat|jacket|hoodie|sweater|sweatshirt|vest|raincoat|harness|leash|lead|collar|bowl|feeder|fountain|toy|ball|chew|bed|cushion|mat|blanket|boots?|shoes?|socks?|goggles?|sunglasses|glasses|carrier|bag|backpack|seat|brush|comb|tag|life ?jacket|brace)\b', re.I)
UNIQUE = re.compile(r'\b(costume|cosplay|pajamas?|satin|silk|print|printed|duck|frog|bee|dino\w*|strawberry|cow|tiger|mermaid|santa|elk|reindeer|christmas|halloween|skull|pumpkin|witch|wedding|tuxedo|princess|sailor|dress|skirt|lace|bow ?tie|bathrobe|plaid|matching|cartoon|animal|fruit|knit hat|crown|cape|wings?|kimono|hanbok|cheongsam)\b', re.I)
rows = []
for p in feed:
    n = p['name']; u, c = bool(UNIQUE.search(n)), bool(COMMON.search(n)); pop = p.get('pop') or 0
    if u: g = 'UNIQUE'
    elif c or pop >= 500: g = 'COMMON'
    else: g = 'CHECK'
    landed = round(p['price'] / 2.3, 2)
    pet = 'cat' if p.get('pet') == 'cat' else 'dog'
    q = re.sub(r'\b(winter|warm|thick|fashionable|creative|new)\b', '', f"{pet} {n}", flags=re.I).strip()
    rows.append(dict(id=p['id'], g=g, name=n, price=p['price'], landed=landed, pop=pop, img=p.get('img', ''),
                     amazon=f"https://www.amazon.com/s?k={q.replace(' ', '+')}&tag={TAG}"))
order = {'COMMON': 0, 'CHECK': 1, 'UNIQUE': 2}
rows.sort(key=lambda r: (order[r['g']], -r['pop']))
json.dump(rows, open(f'{ROOT}/outreach/price_review.json', 'w'), indent=1)
cnt = {g: sum(r['g'] == g for r in rows) for g in order}
LAB = {'COMMON': ('흔한 상품 → 아마존으로', '#ff8a65'), 'CHECK': ('애매 → 형님 판단', '#ffd54f'), 'UNIQUE': ('독특한 상품 → 우리가 계속 판매', '#81c784')}
out = [f"""<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>가격 정리</title>
<style>body{{background:#15131c;color:#eee;font:300 14px/1.45 -apple-system,sans-serif;margin:0;padding:16px}}h1,h2{{font-weight:300}}
.g{{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}}.c{{background:#221f2b;border-radius:12px;padding:8px}}
.c img{{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;background:#333}}.n{{font-size:12px;margin:4px 0}}.m{{font-size:11px;opacity:.7}}
a{{color:#9ecbff}}.tag{{display:inline-block;border-radius:20px;padding:2px 10px;color:#111;margin-right:6px}}</style>
<h1>가격 정리 (476개) — 제안만, 사이트는 그대로</h1>
<p>우리 가격 = (CJ 원가 + 배송) × 2.3. 흔한 상품은 큰 쇼핑몰 판매가가 우리 원가보다 싸서 가격으로는 못 이겨요.</p>
<p>""" + ''.join(f"<span class=tag style='background:{LAB[g][1]}'>{LAB[g][0]}: {cnt[g]}</span>" for g in order) + "</p>"]
for g in order:
    out.append(f"<h2 style='color:{LAB[g][1]}'>{LAB[g][0]} ({cnt[g]})</h2><div class=g>")
    for r in rows:
        if r['g'] != g: continue
        out.append(f"<div class=c><img loading=lazy src='/{html.escape(r['img'])}'><div class=n>{html.escape(r['name'])}</div>"
                   f"<div class=m>${r['price']} · 원가+배송 ≈${r['landed']} · {r['pop']}곳 판매</div>"
                   + (f"<a class=m href='{html.escape(r['amazon'])}' target=_blank>아마존 검색 링크</a>" if g != 'UNIQUE' else '') + "</div>")
    out.append('</div>')
open(f'{ROOT}/outreach/price_review.html', 'w').write('\n'.join(out))
print(cnt)
