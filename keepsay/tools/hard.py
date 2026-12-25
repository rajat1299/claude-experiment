"""Harder lives for a print: python hard.py outdir engraving.pgm...  Crumpled and flattened, photocopied, behind glass, water-run, folded for an envelope."""
import os, sys, numpy as np, cv2
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from camera import shoot
def noise(r, h, w, n): return cv2.resize(r.normal(0, 1, (max(2, n * h // w), n)).astype('f4'), (w, h), interpolation=cv2.INTER_CUBIC)
def warp(p, dx, dy): h, w = p.shape; y, x = np.mgrid[0:h, 0:w].astype('f4'); return cv2.remap(p, x + dx.astype('f4'), y + dy.astype('f4'), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
def facets(r, h, w, n):  # creased paper: many flat pieces, each tipped its own way, with worn ridges between
    k = 4; H, W = h // k, w // k; y, x = np.mgrid[0:H, 0:W].astype('f4'); z = np.zeros((H, W), 'f4'); ridge = np.zeros((H, W), 'f4')
    for _ in range(n):
        a = r.uniform(0, 6.28); d = x * np.cos(a) + y * np.sin(a) - (r.uniform(0, W) * np.cos(a) + r.uniform(0, H) * np.sin(a)); z += np.abs(d) * r.uniform(-1, 1); ridge = np.maximum(ridge, np.exp(-(d / 1.2) ** 2) * (noise(r, H, W, 9) > .1))
    gx = cv2.GaussianBlur(cv2.Sobel(z, cv2.CV_32F, 1, 0) / 8, (0, 0), 1.5); gy = cv2.GaussianBlur(cv2.Sobel(z, cv2.CV_32F, 0, 1) / 8, (0, 0), 1.5); up = lambda a: cv2.resize(a, (w, h), interpolation=cv2.INTER_LINEAR)
    return up(gx), up(gy), up(ridge)
def life(p, r, kind, c):  # p: 0..1 paper, c: pixels per cell
    h, w = p.shape
    if kind.startswith('crumple'):
        s = float(kind[7:]) / 10; gx, gy, ridge = facets(r, h, w, 14); n = np.std(gx) + 1e-6; k = c * s
        q = warp(p, gx / n * k * .5, gy / n * k * .5); q = q * (1 - .8 * s * ridge) + .93 * .8 * s * ridge; return np.clip(q * (1 + .16 * s * (gx + gy) / n), 0, 1)
    if kind.startswith('copy'):  # on an office copier, that many times over
        for _ in range(int(kind[4:])): p = cv2.GaussianBlur(p, (0, 0), c * .12); p = 1 / (1 + np.exp(-(p - .5 + .02 * r.normal(0, 1, p.shape)) * 14)); p = warp(p, .3 * c * noise(r, h, w, 3), .3 * c * noise(r, h, w, 3)); p = np.where(r.random(p.shape) < 2e-4, 0, p).astype('f4')
        return p
    if kind == 'glass':  # a window and a lamp mirrored in the frame
        m = np.zeros((h, w), 'f4'); x0, y0 = int(r.uniform(.1, .5) * w), int(r.uniform(.1, .5) * h)
        for j in range(2):
            for i in range(2): cv2.rectangle(m, (x0 + i * w // 6, y0 + j * h // 6), (x0 + i * w // 6 + w // 7, y0 + j * h // 6 + h // 7), .55, -1)
        return p * .9 + cv2.GaussianBlur(m, (0, 0), c * 1.5) + .05
    if kind == 'water':  # inkjet left in the rain: the ink runs downhill in patches
        run = cv2.blur(p, (max(1, int(c * .5)), int(c * 2.5))); k = 1 / (1 + np.exp(-(noise(r, h, w, 5) - .55) * 6)); return p * (1 - k) + (run * .8 + .1) * k
    if kind == 'folds':  # in thirds for an envelope, carried around for a year
        for f in (1 / 3, 2 / 3):
            Y = int(h * f); e = np.abs(np.arange(h) - Y - 0.0)[:, None] / c; p = p * (1 - .95 * np.exp(-(e / .9) ** 2)) + .9 * .95 * np.exp(-(e / .9) ** 2); p[Y:] *= .85
        return p
def one(a):
    out, src, kind, s = a; r = np.random.default_rng(s); im = cv2.imread(src, 0).astype('f4') / 255; cv2.setNumThreads(1)
    c = 10 if im.shape[0] > 2900 else 6; q = life(im, r, kind, c)
    cv2.imwrite(f'{out}/{kind}-{s}_{os.path.basename(src).split("_", 1)[1]}', shoot((np.clip(q, 0, 1) * 255).astype('u1'), seed=s, pxcell=c, cell=[8, 6.5, 5.5][s % 3], tilt=15, roll=180, bend=.02, phone=1, blur=.9))
if __name__ == '__main__':
    out, *src = sys.argv[1:]; os.makedirs(out, exist_ok=True); kinds = 'crumple3 crumple6 crumple10 copy1 copy2 copy4 glass water folds'.split()
    with ProcessPoolExecutor(4) as ex: list(ex.map(one, [(out, src[s % len(src)], k, 100 * i + s) for i, k in enumerate(kinds) for s in range(6)]))
