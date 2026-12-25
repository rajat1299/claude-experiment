"""What a printer or a screen does to a picture before the camera sees it. output.py photo.ppm outdir pxcell seed"""
import sys, os, numpy as np, cv2
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from camera import shoot
L = np.float32([.11, .59, .30])
def clustered(v, lpi, dpi, deg):  # office laser: dots on a slanted screen
    h, w = v.shape; y, x = np.mgrid[0:h, 0:w].astype('f4'); a = np.radians(deg); f = 2 * np.pi * lpi / dpi
    t = .5 + .25 * (np.cos(f * (x * np.cos(a) + y * np.sin(a))) + np.cos(f * (y * np.cos(a) - x * np.sin(a)))); return (v > t * .98 + .01).astype('f4')
def scattered(v, rng):  # photo inkjet: fine random dots
    n = cv2.GaussianBlur(rng.normal(0, 1, v.shape).astype('f4'), (0, 0), .7); n = (n - n.min()) / np.ptp(n); r = np.argsort(np.argsort(n[::7, ::7].ravel())); n = np.interp(n, np.sort(n[::7, ::7].ravel()), np.linspace(0, 1, r.size)); return (v > n * .98 + .01).astype('f4')
def out(im, how, dpi, rng):
    p = im.astype('f4') / 255
    if how == 'laser grey': return clustered(p @ L, 106, dpi, 45)
    if how == 'laser colour': k = p.max(2); q = [clustered(np.where(k > .02, p[..., c] / np.maximum(k, .02), 1) , 141, dpi, d) for c, d in ((0, 0), (1, 75), (2, 15))]; return (np.stack(q, -1) @ L) * clustered(k, 141, dpi, 45)
    if how == 'inkjet': return np.stack([scattered(p[..., c], rng) for c in range(3)], -1) @ L
    return p @ L
def one(a):
    f, o, pxcell, how, kw, seed = a; im = cv2.imread(f); rng = np.random.default_rng(seed); g = os.path.basename(f).split('_', 1)[1].replace('ppm', 'pgm')
    if how == 'screen':  # stripes of red, green and blue with dark gaps, seen up close
        n = 6; p = (im.astype('f4') / 255) ** 2.2; h, w = p.shape[:2]; s = np.zeros((h * n, w * n), 'f4')
        for c, x in ((2, 0), (1, 2), (0, 4)):
            for d in (0, 1): s[:, x + d::n] = np.repeat(p[..., c], n, 0) * (.9 if c == 1 else .55)
        s[n - 1::n] *= .25; p = s ** (1 / 2.2); pxcell *= n; spread = .001
    else: p = out(im, how, pxcell * 60, rng); spread = .06
    cv2.imwrite(f"{o}/{how.replace(' ', '-')}{kw.pop('tag', '')}-{seed}_{g}", shoot((np.clip(p, 0, 1) * 255).astype('u1'), seed=seed, pxcell=pxcell, spread=spread, **kw))
if __name__ == '__main__':
    o, base, per, mode = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]; srcs = sys.argv[5:]; os.makedirs(o, exist_ok=True); cv2.setNumThreads(1); J = []
    for i, f in enumerate(srcs):
        for s in range(per):
            if mode == 'screen': px = int(f.split('px')[1][0]); J += [(f, o, px, 'screen', dict(tag=f'{px}px-c{c}', cell=c, tilt=10, roll=4, grain=.02), base + 10 * i + s) for c in (6, 8, 11)]
            else: J += [(f, o, 10, h, dict(tag='-far' if c < 7 else '', cell=c, tilt=15), base + 10 * i + s) for h in ('none', 'laser grey', 'laser colour', 'inkjet') for c in (6, 9)]
    with ProcessPoolExecutor(4) as e: list(e.map(one, J))
