#!/usr/bin/env python3
"""11-29 형님 "모든 헤더와 피더에 이걸로": the bone-sweep logo animation (iCloud Coding/Logo/pajamasDog/uspto/뼈다구.gif,
charcoal mark on near-white, 120 frames x 70 ms) re-cut for our dark pages:
  paper → transparent, charcoal → soft white (the "Dog" square keeps its see-through letters), the bone keeps its cream colour.
Writes img/logo2/bone.webp (animated, transparent, looping) + bone_still.webp (last full frame, for reduced motion)."""
import os
import numpy as np
from PIL import Image, ImageSequence
SRC = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/Logo/pajamasDog/uspto/뼈다구.gif')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'img/logo2')
PAPER = np.array([253, 251, 254], float); CHAR = 62.0; SOFT = np.array([246, 244, 242], float)

src = Image.open(SRC); frames, durs = [], []
for n, f in enumerate(ImageSequence.Iterator(src)):
    if n % 2: continue                                              # every 2nd frame, 2x duration: half the file, same speed
    a = np.asarray(f.convert('RGB')).astype(float)
    warm = (a[..., 0] - a[..., 2])                                  # bone is cream: red well above blue
    bone = np.clip((warm - 10) / 18, 0, 1)
    lum = a.mean(2)
    ink = np.clip((PAPER.mean() - lum) / (PAPER.mean() - CHAR), 0, 1) * (1 - bone)   # charcoal share (0 paper … 1 ink)
    alpha = np.clip(ink + bone, 0, 1)
    rgb = (ink[..., None] * SOFT + bone[..., None] * a) / np.maximum(alpha, 1e-6)[..., None]
    rgba = np.dstack([np.clip(rgb, 0, 255), alpha * 255]).astype(np.uint8)
    frames.append(Image.fromarray(rgba, 'RGBA')); durs.append(2 * (f.info.get('duration', 70) or 70))
box = None
for fr in frames:
    b = fr.getbbox()
    if b: box = b if box is None else (min(box[0], b[0]), min(box[1], b[1]), max(box[2], b[2]), max(box[3], b[3]))
pad = 6; box = (max(0, box[0] - pad), max(0, box[1] - pad), box[2] + pad, box[3] + pad)
W = 480
out = [fr.crop(box).resize((W, round(W * (box[3] - box[1]) / (box[2] - box[0]))), Image.LANCZOS) for fr in frames]
durs[-1] += 0
# still: the frame where the full mark is solid (most opaque pixels)
best = max(range(len(out)), key=lambda i: (np.asarray(out[i])[..., 3] > 200).sum())
# 11-29 형님 "한번 나오면 반복하지마": play once, stop on the full logo (no fade-out, no loop)
out, durs = out[:best + 1], durs[:best + 1]
# 11-29 형님 "끝나면 스카이블루로 바꿔서 고정": a short cross-fade into the sky-blue logo (same place, same size), then it stays.
SKY = os.path.expanduser('~/Library/Mobile Documents/com~apple~CloudDocs/Coding/Logo/pajamasDog/uspto/final_color_skyblue.webp')
BLUE = np.array([119, 199, 227], float)
s = np.asarray(Image.open(SKY).convert('RGB')).astype(float)
b = np.clip((s[..., 2] - s[..., 0]) / (BLUE[2] - BLUE[0]), 0, 1)          # blue share
w = np.clip((s[..., 0] - BLUE[0] * b) / 255, 0, 1); w = np.where(w > .93, 1, w)
k = np.clip(1 - w - b, 0, 1)                                               # black share
solid = b > .8; r = np.nonzero(solid[230])[0]; r = r[r > s.shape[1] // 2]; x0, x1 = r.min(), r.max()
c = np.nonzero(solid[:, x0 + 60])[0]; y0, y1 = c.min(), c.max()
from PIL import ImageDraw
m = Image.new('L', (s.shape[1], s.shape[0]), 0); ImageDraw.Draw(m).rounded_rectangle([x0, y0, x1, y1], radius=30, fill=255)
inside = np.asarray(m) > 127
alpha = np.where(inside, 1.0, k + b)
rgb = np.where(inside[..., None], w[..., None] * 255 + b[..., None] * BLUE + k[..., None] * 255,
               (k[..., None] * SOFT + b[..., None] * BLUE) / np.maximum(k + b, 1e-6)[..., None])
sky = Image.fromarray(np.dstack([np.clip(rgb, 0, 255), alpha * 255]).astype(np.uint8), 'RGBA'); sky = sky.crop(sky.getbbox())
last = out[-1]; lb = last.getbbox()
sky = sky.resize((lb[2] - lb[0], lb[3] - lb[1]), Image.LANCZOS)
final = Image.new('RGBA', last.size, (0, 0, 0, 0)); final.alpha_composite(sky, (lb[0], lb[1]))
for t in (.25, .5, .75):
    out.append(Image.blend(last, final, t)); durs.append(90)
out.append(final); durs.append(200)
out[0].save(os.path.join(OUT, 'bone.webp'), save_all=True, append_images=out[1:], duration=durs, loop=1, quality=72, method=6, lossless=False)
out[-1].save(os.path.join(OUT, 'bone_still.webp'), quality=90)
print('bone.webp', out[0].size, len(out), 'frames', os.path.getsize(os.path.join(OUT, 'bone.webp')) // 1024, 'KB; still frame', best)
