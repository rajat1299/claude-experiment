"""Split the models into pieces small enough to host anywhere. python pack_models.py models"""
import sys, json, glob, os
d = sys.argv[1]; out = {}
for f in glob.glob(d + '/*.part*'): os.remove(f)
for n in ('listen.onnx', 'speak.onnx', 'codes.bin', 'quiet.onnx'):
    b = open(f'{d}/{n}', 'rb').read(); parts = []
    for i in range(0, len(b), 20_000_000):
        p = f"{n.split('.')[0]}.part{i // 20_000_000}.bin"; open(f'{d}/{p}', 'wb').write(b[i:i + 20_000_000]); parts.append(p)
    out[n] = dict(bytes=len(b), parts=parts)
json.dump(out, open(d + '/manifest.json', 'w'), indent=1); print(out)
