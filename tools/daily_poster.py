#!/usr/bin/env python3
"""11-28 형님: one SNS poster a day. Full-bleed product photo, words straight on the photo (no boxes),
PajamasDog logo + small QR to the product page. Writes poster + caption to iCloud
Coding/pajamasDog/sns/daily/ so 형님 can post from the phone.

  python3 tools/daily_poster.py              # next product by popularity not featured yet
  python3 tools/daily_poster.py --id cj-21179136 [--img path] [--head "Holiday sweater weather"]
"""
import argparse, datetime, json, os, re
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import qrcode

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/pajamasDog/sns/daily')
STATE = os.path.join(OUT, 'featured.json')
FONT = '/System/Library/Fonts/Supplemental/Arial Rounded Bold.ttf'
LOGO = os.path.join(ROOT, 'img/logo2/logo3.png')
W, H = 1080, 1350
EDIBLE = re.compile(r'\b(treat|food|kibble|jerky|chew stick|supplement|cbd|vitamin)s?\b', re.I)

ap = argparse.ArgumentParser(); ap.add_argument('--id'); ap.add_argument('--img'); ap.add_argument('--head'); a = ap.parse_args()
os.makedirs(OUT, exist_ok=True)
feed = [p for p in json.load(open(f'{ROOT}/products/feed.json')) if p.get('src') == 'pd' and not EDIBLE.search(p['name'])]
live = {f[:-5] for f in os.listdir(f'{ROOT}/p') if f.endswith('.html')}          # same filter as the site (make_seo.py)
feed = [p for p in feed if p['id'] in live]
done = json.load(open(STATE)) if os.path.exists(STATE) else []
if a.id: p = next(x for x in feed if x['id'] == a.id)
else: p = sorted([x for x in feed if x['id'] not in done], key=lambda x: -(x.get('pop') or 0))[0]

def cover(im, w, h):
    s = max(w / im.width, h / im.height); im = im.resize((int(im.width * s + .5), int(im.height * s + .5)), Image.LANCZOS)
    l, t = (im.width - w) // 2, (im.height - h) // 2; return im.crop((l, t, l + w, t + h))

src = Image.open(a.img or os.path.join(ROOT, p['img'])).convert('RGB')
# photo fills the whole poster; a soft blurred copy fills any gap so square photos still look full-bleed
bg = cover(src, W, H).filter(ImageFilter.GaussianBlur(28))
fg = src.copy(); fg.thumbnail((W, H)) if src.width / src.height > W / H else None
fg = cover(src, W, int(W * src.height / src.width)) if src.width / src.height >= W / H * 0.95 else cover(src, W, H)
canvas = bg.copy(); canvas.paste(fg, (0, (H - fg.height) // 2 if fg.height < H else 0))
im = canvas.convert('RGBA')

# dark gradients top and bottom so white words read on any photo (no boxes)
grad = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(grad)
for y in range(H):
    top = max(0, 1 - y / (H * .34)); bot = max(0, (y - H * .58) / (H * .42))
    d.line([(0, y), (W, y)], fill=(12, 10, 18, int(200 * max(top ** 1.4, bot ** 1.2))))
im.alpha_composite(grad)
d = ImageDraw.Draw(im)

def fit(text, size, maxw):
    f = ImageFont.truetype(FONT, size)
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if d.textlength(t, font=f) <= maxw: cur = t
        else: lines.append(cur); cur = w
    lines.append(cur); return f, lines

def shadow_text(xy, text, font, fill='white'):
    x, y = xy
    for dx, dy in ((0, 3), (2, 2)): d.text((x + dx, y + dy), text, font=font, fill=(0, 0, 0, 150))
    d.text((x, y), text, font=font, fill=fill)

pad = 72
head = a.head or p['name']
f1, lines = fit(head, 86, W - 2 * pad)
if len(lines) > 3: f1, lines = fit(head, 70, W - 2 * pad)
y = 110
for ln in lines[:3]: shadow_text((pad, y), ln, f1); y += int(f1.size * 1.12)
note = (p.get('note') or '').split('·')[0].strip()
if note:
    f2 = ImageFont.truetype(FONT, 38); shadow_text((pad, y + 14), note, f2, fill=(255, 225, 236))

# bottom: price + offer on the left, QR on the right, logo under the price
f3 = ImageFont.truetype(FONT, 64); f4 = ImageFont.truetype(FONT, 32)
shadow_text((pad, H - 330), f"${p['price']:.2f}", f3)
shadow_text((pad, H - 252), 'Free shipping US & Canada', f4)
shadow_text((pad, H - 210), 'WELCOME10 = 10% off your first order', f4, fill=(255, 205, 225))
lg = Image.open(LOGO).convert('RGBA'); lw = 330; lg = lg.resize((lw, int(lw * lg.height / lg.width)), Image.LANCZOS)
im.alpha_composite(lg, (pad - 8, H - 150))
url = f"https://pajamasdog.com/p/{p['id']}.html?src=qr"
q = qrcode.QRCode(border=2, box_size=10); q.add_data(url); q.make(fit=True)
qr = q.make_image(fill_color='#15131c', back_color='white').convert('RGBA').resize((190, 190), Image.NEAREST)
m = Image.new('L', qr.size, 0); ImageDraw.Draw(m).rounded_rectangle([0, 0, *qr.size], 18, fill=255)
im.paste(qr, (W - pad - 190, H - 280), m)
shadow_text((W - pad - 190, H - 80), 'pajamasdog.com', ImageFont.truetype(FONT, 24))

day = datetime.date.today().isoformat()
base = os.path.join(OUT, f"{day}_{p['id']}")
im.convert('RGB').save(base + '.jpg', quality=92)
pet = 'cat' if p.get('pet') == 'cat' else 'pup'
tags = '#pajamasdog #dogsofinstagram #petfashion #dogclothes' if pet == 'pup' else '#pajamasdog #catsofinstagram #catlovers #petfashion'
cap = (f"{p['name']} 🐾\n{p.get('note', '')}\n${p['price']:.2f} · Free shipping to the US & Canada.\n"
       f"New here? Code WELCOME10 = 10% off your first order.\n🛍️ Link in bio → pajamasdog.com\n\n{tags}\n")
open(base + '.txt', 'w').write(cap)
if p['id'] not in done: done.append(p['id']); json.dump(done, open(STATE, 'w'))
print(base + '.jpg'); print(base + '.txt')
