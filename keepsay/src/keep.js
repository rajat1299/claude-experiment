// Fold the reader, the voice model and the runtime into one HTML file that needs nothing else.
const CODE = ['src/code.js', 'src/layout.js', 'src/lattice.js', 'src/engrave.js', 'src/read.js', 'src/pile.js', 'src/voice.js', 'src/quiet.js', 'vendor/ort.wasm.min.mjs', 'vendor/ort-wasm-simd-threaded.mjs', 'worker.js', 'FORMAT.md'];
const b64 = async (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });

/** base: where the page's files are. tell(done, total) reports bytes. */
export async function keepReader(base, tell = () => {}) {
  const get = async (p) => { const r = await fetch(new URL(p, base)); if (!r.ok) throw new Error('could not fetch ' + p); return r.blob(); };
  const man = JSON.parse(await (await get('models/manifest.json')).text()), page = await (await get('reader.html')).text();
  const total = man['speak.onnx'].bytes + man['codes.bin'].bytes + 14.8e6; let done = 0;
  const out = [], block = (id, body) => out.push(`<script type="text/plain" id="${id}">`, body, '</script>\n');
  const pull = async (id, files) => { const parts = []; for (const f of files) { const b = await get(f); parts.push(b); done += b.size; tell(done, total); } block(id, await b64(new Blob(parts))); };
  block('keep-index', JSON.stringify(CODE.filter((f) => !f.endsWith('.md'))));
  for (const f of CODE) block('keep:' + f, await b64(await get(f)));
  for (const n of ['speak.onnx', 'codes.bin']) await pull('keep:' + n, man[n].parts.map((p) => 'models/' + p));
  await pull('keep:wasm', ['vendor/ort-wasm-simd-threaded.wasm']);
  const cut = page.indexOf('<script>');
  return new Blob([page.slice(0, cut), ...out, page.slice(cut)], { type: 'text/html' });
}
