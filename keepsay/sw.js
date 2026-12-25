// Only for the hosted page: keeps it working with no internet, and takes pictures shared from other apps.
const SHELL = 'keepsay-page-1'; // change this when anything in vendor/ changes
const FILES = ['./', 'app.js', 'worker.js', 'src/code.js', 'src/layout.js', 'src/lattice.js', 'src/engrave.js', 'src/read.js', 'src/pile.js', 'src/voice.js', 'src/quiet.js', 'src/pdf.js', 'src/keep.js', 'reader.html', 'FORMAT.md', 'models/manifest.json', 'vendor/ort.wasm.min.mjs', 'vendor/ort-wasm-simd-threaded.mjs', 'vendor/ort-wasm-simd-threaded.wasm', 'samples/speech.json', 'samples/speech.jpg', 'samples/dream.json', 'samples/dream.jpg', 'samples/photo.jpg'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('keepsay-page-') && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const { request: r } = e, u = new URL(r.url);
  if (r.method === 'POST' && u.pathname.endsWith('/shared')) {
    e.respondWith((async () => {
      const files = (await r.formData()).getAll('pictures'), c = await caches.open('keepsay-shared');
      await Promise.all(files.map((f, i) => c.put('shared/' + i, new Response(f, { headers: { 'content-type': f.type } }))));
      return Response.redirect('./?shared#read', 303);
    })());
    return;
  }
  if (r.method !== 'GET') return;
  const own = u.origin === location.origin, big = /\/(vendor|models)\//.test(u.pathname) && !u.pathname.endsWith('.json');
  if (big) { e.respondWith(caches.match(r).then((hit) => hit || fetch(r))); return; } // these never change
  e.respondWith(fetch(r).then((res) => { if (res.ok && (own || /fonts\.g/.test(u.host))) { const copy = res.clone(); e.waitUntil(caches.open(SHELL).then((c) => c.put(r, copy))); } return res; }).catch(async () => (await caches.match(r, { ignoreSearch: true })) || Response.error()));
});
