"""Photograph a flat engraving badly, on purpose. Written apart from the reader so
the two can't share a mistake. python camera.py in.pgm out.pgm key=value..."""
import sys, numpy as np, cv2

def noise(rng, h, w, cells):
    return cv2.resize(rng.normal(0, 1, (max(2, cells * h // w), cells)).astype('f4'), (w, h), interpolation=cv2.INTER_CUBIC)

def damage(p, rng, kind, amount):
    """p: print, 0..1. amount: rough share of the picture lost."""
    H, W = p.shape; p = p.copy()
    if kind == 'tear':  # a corner torn off along a ragged line
        y, x = np.mgrid[0:H, 0:W]; c = rng.integers(4)
        u = x / W if c % 2 else 1 - x / W; v = y / H if c > 1 else 1 - y / H
        edge = 2 - np.sqrt(2 * amount) + .02 * noise(rng, H, W, 25)
        gone = u + v > edge; p[gone] = np.nan
    elif kind in ('side', 'trim'):  # a whole side ripped off, or every side trimmed away
        y, x = np.mgrid[0:H, 0:W]; e = .015 * noise(rng, H, W, 25); c = rng.integers(4)
        d = [x / W, 1 - x / W, y / H, 1 - y / H]
        p[(d[c] + e < amount) if kind == 'side' else (np.minimum.reduce(d) + e < amount)] = np.nan
    elif kind == 'stain':  # coffee: darkens and softens, does not erase cleanly
        r = np.sqrt(amount * W * H / np.pi); cx, cy = rng.uniform(.3, .7, 2) * (W, H)
        y, x = np.mgrid[0:H, 0:W]; d = np.hypot(x - cx, y - cy) / r + .06 * noise(rng, H, W, 12)
        soft = cv2.GaussianBlur(p, (0, 0), W / 254 * .45)
        k = 1 / (1 + np.exp((d - 1) * 40)); ring = np.exp(-((d - 1) / .04) ** 2)
        p = (p * (1 - k) + soft * k) * (1 - .35 * k - .35 * ring)
    elif kind == 'pen':  # scribble
        n = int(amount * W * H / (W * .02 * W * 1.2)); im = p.copy()
        for _ in range(max(1, n)):
            q = (np.cumsum(rng.normal(0, .12, (12, 2)), 0) + rng.uniform(.2, .8, 2)) * (W, H)
            cv2.polylines(im, [q.astype(int)], False, .1, int(W * .02), cv2.LINE_AA)
        p = im
    elif kind == 'thumb':
        c = (int(rng.uniform(0, 1) * W), H); a = int(np.sqrt(amount * W * H / np.pi * 2))
        cv2.ellipse(p, c, (int(a * .75), int(a * 1.3)), 0, 0, 360, .62, -1, cv2.LINE_AA)
    elif kind == 'crease':
        for _ in range(3):
            a, b = rng.uniform(0, 1, 2); cv2.line(p, (0, int(a * H)), (W, int(b * H)), .85, int(W * amount / 3), cv2.LINE_AA)
    elif kind == 'fade':
        p = 1 - (1 - p) * (1 - amount)
    return p

def shoot(p, seed=0, cell=8.0, pxcell=10, tilt=15, roll=5, bend=0.0, blur=.8, motion=0, grain=.015, jpeg=88, light=.3, glare=0, lens=.02, kind='', amount=0, spread=.10, fill=1.12, crop=1, phone=0):
    """cell: camera pixels per stroke cell. blur in camera pixels. bend: bulge as a share of width. crop: keep only this share of the view.
    phone: how heavily the phone processes the picture (1 is a cautious phone, 2 smears and re-sharpens hard)."""
    rng = np.random.default_rng(int(seed)); p = p.astype('f4') / 255
    p = cv2.GaussianBlur(p, (0, 0), spread * pxcell)          # ink creeps
    p = np.clip((p - .5) * 1.15 + .45, 0, 1) * .84 + .07 + .012 * rng.normal(0, 1, p.shape)
    if kind: p = damage(p.astype('f4'), rng, kind, amount).astype('f4')
    H, W = p.shape; f = cell / pxcell; ow = int(max(W, H) * f * fill * 1.05); oh = ow
    # sheet in 3D: a cylinder-ish bulge, then turned and seen from a phone's distance
    n = 48; v, u = np.mgrid[0:n + 1, 0:n + 1] / n; X = (u - .5) * W; Y = (v - .5) * H
    a = rng.uniform(0, np.pi); s = ((u - .5) * np.cos(a) + (v - .5) * np.sin(a)); Z = bend * W * (np.cos(s * np.pi * rng.uniform(.8, 1.4) + rng.uniform(-.6, .6)))
    t1, t2 = np.radians(tilt) * np.array([np.cos(b := rng.uniform(0, 2 * np.pi)), np.sin(b)]); r = np.radians(rng.uniform(-roll, roll) if roll < 180 else rng.uniform(-180, 180))
    Rx = np.array([[1, 0, 0], [0, np.cos(t1), -np.sin(t1)], [0, np.sin(t1), np.cos(t1)]]); Ry = np.array([[np.cos(t2), 0, np.sin(t2)], [0, 1, 0], [-np.sin(t2), 0, np.cos(t2)]]); Rz = np.array([[np.cos(r), -np.sin(r), 0], [np.sin(r), np.cos(r), 0], [0, 0, 1]])
    P = np.stack([X, Y, Z], -1) @ (Rz @ Ry @ Rx).T; D = 1.7 * max(W, H)
    x = P[..., 0] * D / (D + P[..., 2]); y = P[..., 1] * D / (D + P[..., 2])
    m = max(np.ptp(x), np.ptp(y)); x = (x - (x.max() + x.min()) / 2) * f + ow / 2; y = (y - (y.max() + y.min()) / 2) * f + oh / 2
    if m * f > ow * .97: g = ow * .97 / (m * f); x = (x - ow / 2) * g + ow / 2; y = (y - oh / 2) * g + oh / 2
    q = ((x - ow / 2) ** 2 + (y - oh / 2) ** 2) / (ow / 2) ** 2; x = ow / 2 + (x - ow / 2) * (1 - lens * q); y = oh / 2 + (y - oh / 2) * (1 - lens * q)
    # table underneath, with some clutter
    bg = .45 + .12 * noise(rng, oh, ow, 5) + .06 * cv2.resize(rng.normal(0, 1, (oh, 6)).astype('f4'), (ow, oh)) * .6
    for _ in range(4):
        c = rng.uniform(0, 1, 2) * ow; cv2.rectangle(bg, (c - ow * .15).astype(int).tolist(), (c + rng.uniform(.02, .3, 2) * ow).astype(int).tolist(), float(rng.uniform(.1, .95)), -1)
    src = cv2.GaussianBlur(np.nan_to_num(p, nan=0), (0, 0), max(.01, .42 / f if f < 1 else .01)); hole = np.isfinite(p).astype('f4')
    out = bg.astype('f4')
    for j in range(n):   # paint the bent sheet quad by quad
        for i in range(n):
            d = np.float32([[x[j, i], y[j, i]], [x[j, i + 1], y[j, i + 1]], [x[j + 1, i + 1], y[j + 1, i + 1]], [x[j + 1, i], y[j + 1, i]]])
            s0 = np.float32([[i * W / n, j * H / n], [(i + 1) * W / n, j * H / n], [(i + 1) * W / n, (j + 1) * H / n], [i * W / n, (j + 1) * H / n]]) - .5
            lo = np.floor(d.min(0)).astype(int) - 1; hi = np.ceil(d.max(0)).astype(int) + 2; lo = np.maximum(lo, 0); hi = np.minimum(hi, [ow, oh]); sz = tuple((hi - lo).tolist())
            if min(sz) < 2: continue
            M = cv2.getPerspectiveTransform(s0, d - lo.astype('f4')); w1 = cv2.warpPerspective(src, M, sz, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE); h1 = cv2.warpPerspective(hole, M, sz, flags=cv2.INTER_NEAREST)
            mask = np.zeros((sz[1], sz[0]), 'u1'); cv2.fillConvexPoly(mask, np.round((d - lo) * 256).astype(int), 1, shift=8); k = (mask > 0) & (h1 > .5); out[lo[1]:hi[1], lo[0]:hi[0]][k] = w1[k]
    yy, xx = np.mgrid[0:oh, 0:ow] / ow; a = rng.uniform(0, 6.28); out *= 1 - light * (.5 + (xx - .5) * np.cos(a) + (yy - .5) * np.sin(a)) * .9
    if glare: g = rng.uniform(.25, .75, 2); out += glare * np.exp(-((xx - g[0]) ** 2 + (yy - g[1]) ** 2) / .008)
    out = cv2.GaussianBlur(out, (0, 0), max(.01, blur))
    if motion: k = np.zeros((25, 25), 'f4'); a = rng.uniform(0, np.pi); cv2.line(k, tuple((12 - motion / 2 * np.array([np.cos(a), np.sin(a)])).round().astype(int).tolist()), tuple((12 + motion / 2 * np.array([np.cos(a), np.sin(a)])).round().astype(int).tolist()), 1); out = cv2.filter2D(out, -1, k / k.sum())
    out = out + grain * rng.normal(0, 1, out.shape) * np.sqrt(np.clip(out, .05, 1)); out = out + .5 * (out - cv2.GaussianBlur(out.astype('f4'), (0, 0), 1.2))  # phones sharpen
    out = (np.clip(out, 0, 1) ** .8 * 255).astype('u1')
    if phone:  # half-resolution colour sensor, noise removal that eats fine texture, local contrast, sharpening with halos
        h, w = out.shape; bay = cv2.resize(cv2.resize(out, (int(w * .75), int(h * .75)), interpolation=cv2.INTER_AREA), (w, h), interpolation=cv2.INTER_CUBIC)
        out = cv2.fastNlMeansDenoising(bay, None, 7 * phone, 5, 11); out = cv2.createCLAHE(1 + phone, (8, 8)).apply(out)
        g = out.astype('f4'); g += .9 * phone * (g - cv2.GaussianBlur(g, (0, 0), 1.6)); out = np.clip(g, 0, 255).astype('u1')
    if crop < 1: a, b = (rng.uniform(.35, .65, 2) * ow * (1 - crop)).astype(int); out = out[b:b + int(oh * crop), a:a + int(ow * crop)]
    return cv2.imdecode(cv2.imencode('.jpg', out, [1, int(jpeg)])[1], 0)

if __name__ == '__main__':
    kw = dict(a.split('=') for a in sys.argv[3:]); kw = {k: v if k == 'kind' else float(v) for k, v in kw.items()}
    cv2.imwrite(sys.argv[2], shoot(cv2.imread(sys.argv[1], 0), **kw))
