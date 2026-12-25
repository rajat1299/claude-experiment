"""python tally.py < lines of JSON from read.mjs"""
import sys, json, collections
d = collections.OrderedDict()
for l in sorted(sys.stdin):
    r = json.loads(l); d.setdefault(r['file'].rsplit('-', 1)[0], []).append(r)
T = G = 0
for k, v in d.items():
    good = [r for r in v if r['ok'] and r.get('right')]; lies = [r for r in v if r['ok'] and not r.get('right')]
    T += len(v); G += len(good)
    print(f"{k:12s} {len(good)}/{len(v)}  layers {'/'.join(str(r.get('layers') or 0) for r in v)}  wrong {'/'.join(str(r.get('wrong','-')) for r in v)}  {' '.join(sorted({r['why'] for r in v if r.get('why')}))} {'LIE' if lies else ''}")
print('read', G, 'of', T)
