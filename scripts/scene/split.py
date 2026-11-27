"""Split the wallpaper into (1) the blimp with a transparent background and (2) the empty sky + city,
widened for desktop screens by mirroring the photo on both sides.
usage: python split.py <source.jpg> <out_dir>
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

src, out = Path(sys.argv[1]), Path(sys.argv[2])
rgb = np.asarray(Image.open(src).convert('RGB'), dtype=np.float32)
L = rgb.mean(axis=2)
H, W = L.shape

# ---- 1. find the blimp: the big dark shape in the sky (the white lettering is a hole we fill) ----
region = np.zeros_like(L, dtype=bool)
region[740:960, 140:600] = True
dark = (L < 48) & region
labels, n = ndimage.label(dark)
sizes = ndimage.sum(dark, labels, range(1, n + 1))
core = labels == (int(np.argmax(sizes)) + 1)        # largest dark shape = the blimp
core = ndimage.binary_fill_holes(core)              # include the white text
core = ndimage.binary_closing(core, iterations=2)
core = ndimage.binary_fill_holes(core)
edge_zone = ndimage.binary_dilation(core, iterations=3)

# ---- 2. rebuild the sky behind it: per row, interpolate between the sky on either side ----
fill = ndimage.binary_dilation(core, iterations=10)
bg = rgb.copy()
for y in np.where(fill.any(axis=1))[0]:
    xs = np.where(fill[y])[0]
    x0, x1 = max(xs.min() - 1, 0), min(xs.max() + 1, W - 1)
    # average a few clean pixels on each side so noise doesn't streak
    left = rgb[y, max(x0 - 6, 0):x0 + 1].mean(axis=0)
    right = rgb[y, x1:min(x1 + 7, W)].mean(axis=0)
    t = np.linspace(0, 1, x1 - x0 + 1)[:, None]
    bg[y, x0:x1 + 1] = left * (1 - t) + right * t
# smooth the patch vertically a touch, then add film grain like the rest of the photo
patch = ndimage.gaussian_filter(bg, sigma=(4, 1, 0))
bg = np.where(fill[..., None], patch, bg)
noise_sd = float(np.std(L[600:700, 20:120] - ndimage.gaussian_filter(L[600:700, 20:120], 3)))
rng = np.random.default_rng(7)
grain = rng.normal(0, noise_sd, size=(H, W, 1))
bg = np.where(fill[..., None], np.clip(bg + grain, 0, 255), bg)

# ---- 3. blimp with soft alpha: edges un-mixed from the sky they were photographed against ----
bgL = bg.mean(axis=2)
body = 13.0
alpha = np.clip((bgL - L) / np.maximum(bgL - body, 1), 0, 1)
alpha[core] = 1.0
alpha[~edge_zone] = 0.0
a3 = np.maximum(alpha, 1e-3)[..., None]
colour = np.clip((rgb - (1 - a3) * bg) / a3, 0, 255)
ys, xs = np.where(alpha > 0.02)
y0, y1, x0, x1 = ys.min() - 2, ys.max() + 3, xs.min() - 2, xs.max() + 3
blimp = np.dstack([colour, alpha[..., None] * 255])[y0:y1, x0:x1].astype(np.uint8)
Image.fromarray(blimp, 'RGBA').save(out / 'blimp.png', optimize=True)
print('blimp', blimp.shape[1], 'x', blimp.shape[0], 'from', (x0, y0))

# ---- 4. widen the scene: mirror | photo | mirror ----
scene = Image.fromarray(bg.astype(np.uint8), 'RGB')
mirror = scene.transpose(Image.FLIP_LEFT_RIGHT)
wide = Image.new('RGB', (W * 3, H))
wide.paste(mirror, (0, 0))
wide.paste(scene, (W, 0))
wide.paste(mirror, (W * 2, 0))
wide.save(out / 'city-sky.webp', quality=84, method=6)
scene.save(out / 'scene-check.png')
print('scene', wide.size)
