#!/usr/bin/env python3
"""11-29 형님 "차콜이 조타..이걸로 다 바꾸고 올려": charcoal version of the filed mark (serial 50241358).
Source: iCloud Coding/Logo/pajamasDog/uspto/final_charcoal.webp (charcoal #3d3b3c on white).
Charcoal disappears on our near-black pages, so each background gets its own reading of the same art:
  ink.png        light backgrounds (QR, white mail): charcoal as drawn, paper → transparent
  logo3.png      dark pages: charcoal → soft white, the "Dog" inside the square → see-through (page colour)
  tab3.png / logo3_mail.jpg from logo3.png
  icon-*.png, favicon.ico, sns profile: charcoal square with the white "Dog" (works on any background)
"""
import os
from PIL import Image, ImageDraw
import numpy as np
SRC = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/Logo/pajamasDog/uspto/final_charcoal.webp')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
L = os.path.join(ROOT, 'img/logo2')
CHAR = np.array([61, 59, 60], float); SOFT = np.array([242, 240, 238], float)

a = np.asarray(Image.open(SRC).convert('RGB')).astype(float)
lum = a.mean(2)
k = np.clip((255 - lum) / (255 - CHAR.mean()), 0, 1)              # charcoal share (rest = white paper)
k = np.where(k < .05, 0, k)
solid = k > .9
r = np.nonzero(solid[230])[0]; r = r[r > a.shape[1] // 2]; x0, x1 = r.min(), r.max()        # row 230: above "Dog", only the square
c = np.nonzero(solid[:, x0 + 60])[0]; y0, y1 = c.min(), c.max()
m = Image.new('L', (a.shape[1], a.shape[0]), 0); ImageDraw.Draw(m).rounded_rectangle([x0, y0, x1, y1], radius=30, fill=255)
inside = np.asarray(m) > 127

def rgba(col, alpha):
    im = Image.fromarray(np.dstack([np.broadcast_to(col, a.shape), np.clip(alpha * 255, 0, 255)]).astype(np.uint8), 'RGBA')
    return im
def fit(im, wd): return im.resize((wd, round(wd * im.height / im.width)), Image.LANCZOS)

light = rgba(CHAR, k); bb = light.getbbox()
dark = rgba(SOFT, k); bb = bb or dark.getbbox()
fit(light.crop(bb), 900).save(os.path.join(L, 'ink.png'), optimize=True)
dk = dark.crop(bb)
fit(dk, 900).save(os.path.join(L, 'logo3.png'), optimize=True)
dk.resize((round(60 * dk.width / dk.height), 60), Image.LANCZOS).save(os.path.join(L, 'tab3.png'), optimize=True)
em = fit(dk, 560); plate = Image.new('RGB', (em.width + 80, em.height + 60), (21, 19, 28)); plate.paste(em, (40, 30), em)
plate.save(os.path.join(L, 'logo3_mail.jpg'), quality=90)

# icon: charcoal square, white Dog; the "." touching the left edge and its halo → charcoal
ic = (1 - k)[..., None] * 255 + k[..., None] * CHAR
ic[:, x0:x0 + 40] = CHAR
ic[~inside] = CHAR                                                # outside the rounded square → charcoal
sq = Image.fromarray(np.clip(ic, 0, 255).astype(np.uint8), 'RGB').crop((x0 + 4, y0 + 4, x1 - 3, y1 - 3)); s = max(sq.size)
icon = Image.new('RGB', (s, s), tuple(CHAR.astype(int))); icon.paste(sq, ((s - sq.width) // 2, (s - sq.height) // 2))
for name, px in (('icon-512.png', 512), ('icon-192.png', 192), ('icon-32.png', 32)):
    icon.resize((px, px), Image.LANCZOS).save(os.path.join(ROOT, 'img', name), optimize=True)
icon.resize((64, 64), Image.LANCZOS).save(os.path.join(ROOT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
prof = Image.new('RGB', (1080, 1080), tuple(CHAR.astype(int))); t = int(1080 * .78)
prof.paste(icon.resize((t, t), Image.LANCZOS), ((1080 - t) // 2, (1080 - t) // 2))
prof.save(os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/pajamasDog/sns/profile_pajamasdog_v3_charcoal.jpg'), quality=93)
print('square', (x0, y0, x1, y1))
