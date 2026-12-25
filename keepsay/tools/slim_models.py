"""Cut Kyutai's Mimi (CC-BY 4.0, ONNX files by onnx-community) down to what Keepsay needs.

The code tables move out of both networks into one shared file, and only the first
16 of 32 layers are kept. Matching voice to codes is done in src/voice.js, where it
is faster and where a missing layer is simply not added.

python slim_models.py encoder_model_fp16.onnx decoder_model_q4f16.onnx outdir"""
import sys, os, hashlib, numpy as np, onnx
from onnx import numpy_helper as nh, helper, TensorProto as T

LAYERS = 16

def prune(g):
    made = {o: n for n in g.node for o in n.output}; keep = set(); stack = [o.name for o in g.output]; used = set()
    while stack:
        t = stack.pop()
        if t in used: continue
        used.add(t); n = made.get(t)
        if n is not None and id(n) not in keep:
            keep.add(id(n)); stack += [i for i in n.input if i]
    nodes = [n for n in g.node if id(n) in keep]; inits = [i for i in g.initializer if i.name in used]
    del g.node[:]; g.node.extend(nodes); del g.initializer[:]; g.initializer.extend(inits); del g.value_info[:]

def save(m, path):
    onnx.checker.check_model(m); onnx.save(m, path)

enc, dec, out = sys.argv[1:4]; os.makedirs(out, exist_ok=True)

m = onnx.load(enc); g = m.graph
P = {n.name: n for n in g.node}
a, b = P['/input_proj/Conv'].output[0], P['/input_proj_1/Conv'].output[0]
del g.output[:]
g.output.extend([helper.make_tensor_value_info(a, T.FLOAT16, [1, 256, 'T']), helper.make_tensor_value_info(b, T.FLOAT16, [1, 256, 'T'])])
prune(g)
g.node.extend([helper.make_node('Cast', [a], ['first'], to=T.FLOAT), helper.make_node('Cast', [b], ['rest'], to=T.FLOAT)])
del g.output[:]
g.output.extend([helper.make_tensor_value_info('first', T.FLOAT, [1, 256, 'T']), helper.make_tensor_value_info('rest', T.FLOAT, [1, 256, 'T'])])
save(m, f'{out}/listen.onnx')

m = onnx.load(dec); g = m.graph
P = {n.name: n for n in g.node}; I = {i.name: nh.to_array(i) for i in g.initializer}
books = np.stack([I[P['/Gather' + (f'_{k}' if k else '')].input[0]] for k in range(LAYERS)]).astype('<f2')
books.tofile(f'{out}/codes.bin'); print('codes', books.shape)
for conv, name in (('/output_proj/Conv', 'first'), ('/output_proj_1/Conv', 'rest')): P[conv].input[0] = name + '_half'
casts = [helper.make_node('Cast', [n], [n + '_half'], to=T.FLOAT16) for n in ('first', 'rest')]
del g.input[:]
g.input.extend([helper.make_tensor_value_info(n, T.FLOAT, [1, 256, 'T']) for n in ('first', 'rest')])
nodes = casts + list(g.node); del g.node[:]; g.node.extend(nodes)
prune(g)
save(m, f'{out}/speak.onnx')

for f in ('listen.onnx', 'speak.onnx', 'codes.bin'):
    d = open(f'{out}/{f}', 'rb').read(); print(f, round(len(d) / 1e6, 1), 'MB', hashlib.sha256(d).hexdigest())
