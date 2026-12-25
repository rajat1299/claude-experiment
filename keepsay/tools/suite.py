"""A pile of bad photos. python suite.py outdir baseseed perkind — then read them with tools/suite.sh"""
import sys, os, subprocess, numpy as np, cv2
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from camera import shoot
KINDS = {
 'plain': {}, 'tilt30': dict(tilt=30, roll=30), 'tilt40': dict(tilt=40, roll=45), 'anyway-up': dict(roll=180), 'bend5': dict(bend=.05), 'bend9': dict(bend=.09),
 'far6': dict(cell=6), 'far5': dict(cell=5, blur=.6), 'blur1.5': dict(blur=1.5), 'blur2': dict(blur=2.0), 'shake4': dict(motion=4), 'dark': dict(light=.8, grain=.04),
 'glare': dict(glare=.9), 'jpeg60': dict(jpeg=60), 'fade40': dict(kind='fade', amount=.4), 'fade65': dict(kind='fade', amount=.65),
 'tear20': dict(kind='tear', amount=.2), 'tear35': dict(kind='tear', amount=.35), 'stain25': dict(kind='stain', amount=.25), 'pen25': dict(kind='pen', amount=.25),
 'thumb15': dict(kind='thumb', amount=.15), 'crease': dict(kind='crease', amount=.03), 'side15': dict(kind='side', amount=.15), 'side30': dict(kind='side', amount=.30), 'trim8': dict(kind='trim', amount=.08), 'close60': dict(crop=.6, tilt=20, roll=40), 'close45': dict(crop=.45, tilt=20, roll=180),
 'messy': dict(tilt=22, roll=180, bend=.04, blur=1.2, grain=.025, light=.5, kind='stain', amount=.12)}
def one(a):
    out, src, kind, seed = a; g = os.path.basename(src)
    cv2.imwrite(f'{out}/{kind}-{seed}_{g.split("_", 1)[1]}', shoot(cv2.imread(src, 0), seed=seed, **KINDS[kind]))
if __name__ == '__main__':
    out, base, per = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]); srcs = sys.argv[4:]; only = os.environ.get('ONLY', '').split(); KINDS = {k: v for k, v in KINDS.items() if not only or k in only}; os.makedirs(out, exist_ok=True)
    jobs = [(out, srcs[(i + j) % len(srcs)], k, base + i * 100 + j) for i, k in enumerate(KINDS) for j in range(per)]
    cv2.setNumThreads(1)
    with ProcessPoolExecutor(4) as ex: list(ex.map(one, jobs))
