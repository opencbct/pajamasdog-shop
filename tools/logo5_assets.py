#!/usr/bin/env python3
"""11-29 형님 "이걸로 로고 다 바꾸자": colour version of the filed mark (serial 50241358, no colour claim) —
black "pajamas." + sky-blue rounded square with white "Dog" + small "pajamas" black / "Dog" sky-blue.
Source: iCloud Coding/Logo/pajamasDog/uspto/final_color_skyblue.webp. Each pixel is unmixed into white/black/blue,
then re-coloured per background, keeping the site's file names so every page/tool switches at once:
  logo3.png  dark pages: black letters → white, blue stays, square keeps white "Dog", paper → transparent
  ink.png    light pages (QR): original colours, paper → transparent
  tab3.png / logo3_mail.jpg  from logo3.png;  icon-*.png + favicon.ico = the blue "Dog" square
"""
import os
from PIL import Image
import numpy as np
SRC = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/Logo/pajamasDog/uspto/final_color_skyblue.webp')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
L = os.path.join(ROOT, 'img/logo2')
BLUE = np.array([119, 199, 227], float); DARK = np.array([21, 19, 28], float); WHITE = np.array([255, 255, 255], float)

a = np.asarray(Image.open(SRC).convert('RGB')).astype(float)
R, Bc = a[..., 0], a[..., 2]
b = np.clip((Bc - R) / (BLUE[2] - BLUE[0]), 0, 1)                 # blue share
w = np.clip((R - BLUE[0] * b) / 255, 0, 1)                       # white share
w = np.where(w > .93, 1, w)                                      # paper noise → pure white
k = np.clip(1 - w - b, 0, 1)                                     # black share
# the big square: bbox of solid blue right of the "."
solid = (b > .8); cols = np.nonzero(solid.sum(0) > 150)[0]; rows = np.nonzero(solid[:, cols.min():cols.max() + 1].sum(1) > 150)[0]
x0, x1, y0, y1 = cols.min(), cols.max(), rows.min(), rows.max()
from PIL import ImageDraw
m = Image.new('L', (b.shape[1], b.shape[0]), 0); ImageDraw.Draw(m).rounded_rectangle([x0, y0, x1, y1], radius=30, fill=255)
inside = np.asarray(m) > 127                                      # the rounded square (corners stay see-through)

def build(letter):
    ink = k + b
    alpha = np.where(inside, 1.0, ink)
    col = np.where(inside[..., None], w[..., None] * WHITE + b[..., None] * BLUE + k[..., None] * letter,
                   (k[..., None] * letter + b[..., None] * BLUE) / np.maximum(ink, 1e-6)[..., None])
    rgba = np.dstack([np.clip(col, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    im = Image.fromarray(rgba, 'RGBA'); return im.crop(im.getbbox())

def fit(im, wd): return im.resize((wd, round(wd * im.height / im.width)), Image.LANCZOS)
white, dark = build(WHITE), build(DARK)
fit(white, 900).save(os.path.join(L, 'logo3.png'), optimize=True)
fit(dark, 900).save(os.path.join(L, 'ink.png'), optimize=True)
white.resize((round(60 * white.width / white.height), 60), Image.LANCZOS).save(os.path.join(L, 'tab3.png'), optimize=True)
em = fit(white, 560); plate = Image.new('RGB', (em.width + 80, em.height + 60), (21, 19, 28)); plate.paste(em, (40, 30), em)
plate.save(os.path.join(L, 'logo3_mail.jpg'), quality=90)
# icons: the blue square with "Dog", made square with a little blue margin
ic = (w[..., None] * WHITE + (b + k)[..., None] * BLUE)          # the "." that touches the square → blue
ic[:, x0:x0 + 40] = BLUE                                          # and its white halo on the square's left edge
sq = Image.fromarray(np.clip(ic, 0, 255).astype(np.uint8), 'RGB').crop((x0, y0, x1 + 1, y1 + 1)); s = max(sq.size)
icon = Image.new('RGB', (s, s), tuple(BLUE.astype(int))); icon.paste(sq, ((s - sq.width) // 2, (s - sq.height) // 2))
for name, px in (('icon-512.png', 512), ('icon-192.png', 192), ('icon-32.png', 32)):
    icon.resize((px, px), Image.LANCZOS).save(os.path.join(ROOT, 'img', name), optimize=True)
icon.resize((64, 64), Image.LANCZOS).save(os.path.join(ROOT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
print('square', (x0, y0, x1, y1), 'logo', white.size)
