"""Make the empty city scene wide enough for desktop screens without visible joins.
usage: python widen.py <scene.png> <out.webp>
1. remove the small clouds near the left/right edges (they'd show up mirrored at the joins)
2. even out the sky left-to-right so mirrored copies meet seamlessly
3. mirror | photo | mirror
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

scene = np.asarray(Image.open(sys.argv[1]).convert('L'), dtype=np.float32)
H, W = scene.shape
SKY_END = 990       # skyline starts a little below this
img = scene.copy()

# 2. flatten the sky horizontally: divide out a broad left-right brightness trend per row
trend = ndimage.gaussian_filter(img, sigma=(25, 120), mode='nearest')
row_mean = trend.mean(axis=1, keepdims=True)
flat = img * (row_mean / np.maximum(trend, 1))
y = np.arange(H)[:, None]
weight = np.clip((SKY_END + 20 - y) / 60, 0, 1)        # full effect in the sky, none in the city
img = img * (1 - weight) + flat * weight


# 1. clouds near the edges: repaint the horizon band at both edges with clean sky for that row
rows = slice(880, SKY_END - 5)
clean = np.percentile(img[rows, 170:W - 170], 70, axis=1)[:, None]   # sky between the clouds
band = np.zeros_like(img)
band[rows, :190] = 1
band[rows, W - 190:] = 1
band = ndimage.gaussian_filter(band, 10)
rng0 = np.random.default_rng(11)
sky_rows = np.broadcast_to(clean, (clean.shape[0], W)) + rng0.normal(0, 2.2, (clean.shape[0], W))
repaint = img.copy()
repaint[rows] = sky_rows
img = img * (1 - band) + repaint * band
clouds = band > 0.05

# film grain back over the touched-up cloud areas
rng = np.random.default_rng(3)
img = np.where(clouds, img + rng.normal(0, 2.2, img.shape), img)
img = np.clip(img, 0, 255).astype(np.uint8)

base = Image.fromarray(img, 'L').convert('RGB')
base = base.crop((10, 0, W - 10, H))   # drop the slightly darker photo edges so the joins vanish
W = base.width
mirror = base.transpose(Image.FLIP_LEFT_RIGHT)
wide = Image.new('RGB', (W * 3, H))
wide.paste(mirror, (0, 0)); wide.paste(base, (W, 0)); wide.paste(mirror, (W * 2, 0))
wide.save(sys.argv[2], quality=84, method=6)
wide.crop((0, 500, W * 3, H)).resize((1350, 467)).save('wide-check.png')
print('ok', wide.size)
