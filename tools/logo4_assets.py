#!/usr/bin/env python3
"""11-29 형님 "바꿔": site logo = the USPTO-filed mark (serial 50241358) — big "pajamas." + "Dog" in a rounded square
+ small "pajamasDog". Source: iCloud Coding/Logo/pajamasDog/uspto/final.png (black on white).
Writes into img/logo2 under the SAME names the site already uses, so every page/tool switches at once:
  logo3.png  white mark, transparent (dark pages, posters, canvas tools)   "Dog" = see-through cut in a white square
  tab3.png   small white mark for product-card tabs
  logo3_mail.jpg  white mark on our dark plate (e-mail, og:image)
  ink.png    dark mark, transparent (QR on white)
"""
import os
from PIL import Image
SRC = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/Logo/pajamasDog/uspto/final.png')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
L = os.path.join(ROOT, 'img/logo2')

g = Image.open(SRC).convert('L')
ink = Image.eval(g, lambda v: 255 - v)                 # alpha: black ink = opaque, white paper = clear
ink = ink.point(lambda v: 0 if v < 40 else (255 if v > 215 else v))   # drop paper noise, keep soft edges
g = g.crop(ink.getbbox()); ink = ink.crop(ink.getbbox())

def mark(rgb):
    m = Image.new('RGBA', g.size, rgb + (0,)); m.putalpha(ink); return m

white, dark = mark((255, 255, 255)), mark((21, 19, 28))
def fit(im, w): return im.resize((w, round(w * im.height / im.width)), Image.LANCZOS)
fit(white, 900).save(os.path.join(L, 'logo3.png'), optimize=True)
fit(dark, 900).save(os.path.join(L, 'ink.png'), optimize=True)
white.resize((round(60 * white.width / white.height), 60), Image.LANCZOS).save(os.path.join(L, 'tab3.png'), optimize=True)
em = fit(white, 560)
plate = Image.new('RGB', (em.width + 80, em.height + 60), (21, 19, 28)); plate.paste(em, (40, 30), em)
plate.save(os.path.join(L, 'logo3_mail.jpg'), quality=90)
print('logo3/ink/tab3/logo3_mail from', SRC, g.size)
