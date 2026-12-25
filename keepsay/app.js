import { GRIDS, plan, maxSeconds, cellFrames } from './src/layout.js';
import { PAD } from './src/engrave.js';
import { makePDF } from './src/pdf.js';
import { keepReader } from './src/keep.js';

const $ = (id) => document.getElementById(id);
const RATE = 24000, HOP = 1920;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// ---- the worker ----
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const jobs = new Map();
let nextJob = 1;
worker.onmessage = ({ data }) => {
  const j = jobs.get(data.job);
  if (!j) return;
  if (data.note) return j.note?.(data.note);
  jobs.delete(data.job);
  data.error ? j.no(new Error(data.error)) : j.yes(data.out);
};
worker.onerror = () => { for (const j of jobs.values()) j.no(new Error('This browser could not start the reader.')); jobs.clear(); };
const ask = (op, args, note) => new Promise((yes, no) => { const job = nextJob++; jobs.set(job, { yes, no, note }); worker.postMessage({ job, op, args }); });
const progress = (el) => (n) => {
  const mb = (v) => Math.round(v / 1e6);
  el.textContent = n.kind === 'fetch' ? `${/quiet/.test(n.name) ? 'Fetching the noise remover' : `Fetching the voice model, part ${/codes/.test(n.name) ? 1 : 2} of 2`}: ${mb(n.at)} of ${mb(n.total)} MB. It’s only needed once.` : n.kind === 'encode' ? 'Listening to the recording…' : 'Turning strokes back into sound…';
};

// ---- sound ----
let ctx, playing;
// iPhones hush web audio when the ring switch is off, unless told this is playback; recording needs the other setting
const session = (type) => { if (navigator.audioSession) navigator.audioSession.type = type; };
const sound = () => { session('playback'); ctx ||= new AudioContext(); ctx.resume(); return ctx; };
const stop = () => { playing?.stop(); };
function play(pcm, button, frame) {
  stop();
  const a = sound(), buf = a.createBuffer(1, pcm.length, RATE), src = a.createBufferSource(), label = button.textContent;
  buf.copyToChannel(pcm, 0); src.buffer = buf; src.connect(a.destination);
  const t0 = a.currentTime + 0.05;
  let raf;
  const end = () => { if (playing?.src !== src) return; playing = null; cancelAnimationFrame(raf); button.textContent = label; frame?.(-1); };
  playing = { src, button, stop() { try { src.stop(); } catch { /* already over */ } end(); } };
  src.onended = end;
  src.start(t0);
  button.textContent = 'Stop';
  const tick = () => { frame?.((a.currentTime - t0) * RATE / HOP); raf = requestAnimationFrame(tick); };
  if (frame) tick();
}
/** Wire a button that prepares a sound, plays it, and stops it when pressed again. */
function speaker(button, status, prepare, frame) {
  button.addEventListener('click', async () => {
    if (button.ariaDisabled === 'true') return;
    if (playing?.button === button) return stop();
    stop(); sound(); button.ariaDisabled = 'true'; // really disabling it would lose a keyboard user's place
    try { const pcm = await prepare(progress(status)); if (pcm) play(pcm, button, frame); } catch (e) { console.error(e); status.textContent = `That didn’t work: ${e.message}. Try again.`; } finally { button.ariaDisabled = null; }
  });
}

/** Light up the strokes that hold the moment being heard. */
function glower(canvas, get) {
  const g = canvas.getContext('2d');
  let by, from, last = -1;
  return (f) => {
    const r = get();
    if (f < 0 || !r?.when || calm.matches) { canvas.width = canvas.width; last = -1; return; }
    const { w, h } = GRIDS[r.id], k = 4;
    if (from !== r.when) { from = r.when; by = Array.from({ length: Math.ceil(r.seconds * 12.5) }, () => []); r.when.forEach((t, i) => { if (t >= 0) by[t].push(i); }); }
    if (Math.floor(f * 2) === last) return;
    last = Math.floor(f * 2);
    const W = (w + 2 * PAD) * k, H = (h + 2 * PAD) * k;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } else g.clearRect(0, 0, W, H);
    const now = Math.floor(f);
    for (let age = 5; age >= 0; age--) {
      g.fillStyle = age ? `rgba(255,190,0,${0.75 - age * 0.12})` : '#ff3b1d';
      const s = age ? 5 : 9, o = (s - k) / 2;
      for (const i of by[now - age] || []) g.fillRect((i % w + PAD) * k - o, (Math.floor(i / w) + PAD) * k - o, s, s);
    }
  };
}

// ---- pictures ----
const greyOf = (im) => { const n = im.width * im.height, d = im.data, g = new Uint8ClampedArray(n); for (let i = 0; i < n; i++) g[i] = d[i * 4 + 3] < 128 ? 205 : 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; return { gray: new Uint8Array(g.buffer), width: im.width, height: im.height }; };
const grab = (c) => greyOf(c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height));
/** Draw part of a picture smaller. Safari samples points when it shrinks a lot, which turns strokes black, so go by halves. */
function shrink(g, src, [x, y, w, h], W, H) {
  while (w > 2 * W && h > 2 * H) {
    const c = document.createElement('canvas'); c.width = Math.round(w / 2); c.height = Math.round(h / 2);
    c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    src = c; x = y = 0; w = c.width; h = c.height;
  }
  g.imageSmoothingQuality = 'high'; g.drawImage(src, x, y, w, h, 0, 0, W, H);
}
// Each print keeps its full-size sheet out of sight; the page shows a copy drawn at a
// whole or half number of screen dots per stroke, because anything else ripples or goes grey.
const sheets = new Map();
const sheetOf = (c) => { if (!sheets.has(c)) sheets.set(c, document.createElement('canvas')); return sheets.get(c); };
function redraw(c, resize = true) {
  const s = sheetOf(c), box = c.parentElement, room = box.parentElement;
  if (resize) {
    const col = getComputedStyle(room).gridTemplateColumns.split(' ').map(parseFloat), cells = +c.dataset.cells;
    const k = Math.max(1, Math.floor(2 * devicePixelRatio * (col.length > 1 ? col[[...room.children].indexOf(box)] : room.clientWidth) / cells) / 2) || 1;
    c.width = Math.round(cells * k); c.height = Math.round(c.width * s.height / s.width) || 1;
    box.style.width = c.width / devicePixelRatio + 'px';
  }
  if (!s.width || !s.height) return;
  const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); shrink(g, s, [0, 0, s.width, s.height], c.width, c.height);
}
addEventListener('resize', () => { for (const c of sheets.keys()) redraw(c); });
const show = (c, image, id) => { c.classList.add('drawn'); const s = sheetOf(c); c.dataset.cells = GRIDS[id].w + 2 * PAD; put(s, image); redraw(c); };
const put = (c, image) => { c.width = image.width; c.height = image.height; c.getContext('2d', { willReadFrequently: true }).putImageData(image, 0, 0); };

/** Which part of a photo to use for a w by h picture. x and y run 0 to 1 over the room there is to move. */
const within = (src, w, h, { x, y, zoom } = { x: 0.5, y: 0.5, zoom: 1 }) => { const f = Math.min(src.width / w, src.height / h) / zoom; return [(src.width - w * f) * x, (src.height - h * f) * y, w * f, h * f]; };
/** Average part of a photo down to one colour per stroke. */
function toCells(src, id, frame) {
  const { w, h } = GRIDS[id], S = 3, c = document.createElement('canvas');
  c.width = w * S; c.height = h * S;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  shrink(g, src, within(src, w, h, frame), c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data, rgb = new Uint8Array(w * h * 3), gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = [0, 0, 0];
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) for (let k = 0; k < 3; k++) s[k] += d[((y * S + j) * w * S + x * S + i) * 4 + k];
    const at = y * w + x;
    for (let k = 0; k < 3; k++) rgb[at * 3 + k] = s[k] / (S * S);
    gray[at] = (0.3 * s[0] + 0.59 * s[1] + 0.11 * s[2]) / (S * S * 255);
  }
  return { rgb, gray };
}
const sample = async (name) => {
  const [pic, codes] = await Promise.all([fetch(`samples/${name}.jpg`).then((r) => r.blob()).then(createImageBitmap), fetch(`samples/${name}.json`).then((r) => r.json())]);
  return { pic, codes: new Uint16Array(codes) };
};
const WHY = {
  'no-frame': 'No Keepsay picture found in that photo. Move closer so the strokes show, and hold still.',
  'no-strokes': 'No voice found. If you photographed a print, move closer or hold steadier. If someone sent you the picture, save the picture itself from the chat and choose that, because a screenshot is often too small. A picture without tiny leaning strokes is just an ordinary picture.',
  blurry: 'Found it, but it’s too blurry to read. Move closer, or tap the print to focus.',
  'too-damaged': 'Found it, but too much is missing or unclear to hear the voice. Try a sharper photo in even light.',
};
const spoke = (r) => `${r.seconds.toFixed(1)} seconds of voice. ${r.wrong < 0.0005 ? 'Nothing was lost' : `${(r.wrong * 100).toFixed(r.wrong < 0.01 ? 1 : 0)}% of the strokes were lost or misread, and repaired`}.${r.whole === false ? ' Some of the finer detail is gone for good.' : ''}`;

// ---- hero ----
let hero;
{
  const cv = $('hero'), print = $('heroPrint'), loupe = $('loupe'), lc = loupe.firstElementChild;
  const { w, h } = GRIDS[1]; sheetOf(cv).width = (w + 2 * PAD) * 6; sheetOf(cv).height = (h + 2 * PAD) * 6; cv.dataset.cells = w + 2 * PAD; redraw(cv);
  const ready = sample('speech').then(async ({ pic, codes }) => { show(cv, (await ask('engrave', { id: 1, codes, text: 'Inaugural address, 1961', ...toCells(pic, 1), px: 6 })).image, 1); })
    .catch((e) => { console.error(e); $('heroSay').textContent = 'The example didn’t load. Reload the page to try again.'; });
  speaker($('heroPlay'), $('heroSay'), async (note) => {
    $('heroSay').textContent = 'Looking at the picture…';
    await ready;
    hero ||= await ask('read', grab(sheetOf(cv)));
    if (!hero.ok) { const y = WHY[hero.why]; hero = null; $('heroSay').textContent = y; return null; }
    hero.pcm ||= (await ask('speak', { codes: hero.codes, layers: hero.layers }, note)).pcm;
    $('heroSay').textContent = `Read from the picture just now: ${spoke(hero)} The lit strokes hold the moment you’re hearing.`;
    return hero.pcm;
  }, glower($('heroGlow'), () => hero));
  const look = (e) => {
    const r = print.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, k = sheetOf(cv).width / r.width, s = 132, g = lc.getContext('2d');
    if (x < 0 || y < 0 || x > r.width || y > r.height) { loupe.hidden = true; return; }
    loupe.hidden = false; loupe.style.left = x + 'px'; loupe.style.top = y + 'px';
    g.fillStyle = '#fff'; g.fillRect(0, 0, 380, 380); g.drawImage(sheetOf(cv), x * k - s / 2, y * k - s / 2, s, s, 0, 0, 380, 380);
  };
  print.addEventListener('pointermove', look); print.addEventListener('pointerdown', look); print.addEventListener('pointerleave', () => { loupe.hidden = true; });
}

// ---- ruin it ----
let ruin, clean, reading, stale = false, seed = 7, corner = 0;
{
  const view = $('page'), cv = sheetOf(view), say = $('ruinSay'), g = cv.getContext('2d', { willReadFrequently: true });
  const { w, h } = GRIDS[1]; cv.width = (w + 2 * PAD) * 6; cv.height = (h + 2 * PAD) * 6; view.dataset.cells = w + 2 * PAD; redraw(view);
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const lives = () => [...$('lives').children].forEach((li, i) => {
    const on = ruin?.ok && ruin.layers >= [4, 8, 16][i];
    li.className = on ? 'on' : ''; li.lastElementChild.textContent = !ruin ? 'checking…' : on ? 'still there' : 'gone';
  });
  const reread = () => {
    stale = true;
    return (reading ||= (async () => {
      let r;
      while (stale) { stale = false; ruin = null; lives(); say.textContent = 'Looking at what’s left…'; r = await ask('read', grab(cv)); }
      ruin = r; reading = null; lives();
      say.textContent = ruin.ok ? spoke(ruin) : ruin.why === 'too-damaged' ? 'You killed it. Too little is left to be sure of the words, and it won’t guess.' : 'You killed it. There isn’t enough left to recognise.';
      return ruin;
    })());
  };
  const damaged = () => { stop(); redraw(view, false); reread().catch((e) => { reading = null; say.textContent = e.message; }); };
  sample('dream').then(async ({ pic, codes }) => { clean = (await ask('engrave', { id: 1, codes, text: 'As a bright dream', ...toCells(pic, 1), px: 6, wash: 1 })).image; show(view, clean, 1); damaged(); })
    .catch((e) => { console.error(e); say.textContent = 'The example didn’t load. Reload the page to try again.'; });

  $('fresh').addEventListener('click', () => { if (clean) { hops = 0; $('sent').textContent = ''; show(view, clean, 1); damaged(); } });
  $('tear').addEventListener('click', () => {
    // rip along a ragged line and let the ground show through
    const W = cv.width, H = cv.height, a = Math.PI / 4 + corner++ * 5 * Math.PI / 4 + (rnd() - 0.5) * 0.5, d = W * (corner % 2 ? 0.42 : 0.33) + rnd() * 0.08 * W, nx = Math.cos(a), ny = Math.sin(a), pts = [];
    let j = 0;
    for (let t = -W; t <= W; t += 14) { j = j * 0.93 + (rnd() - 0.5) * 34; pts.push([W / 2 + nx * (d + j) - ny * t * 1.3, H / 2 + ny * (d + j) + nx * t * 1.3]); }
    const cut = (o) => { g.beginPath(); pts.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x + nx * o, y + ny * o)); g.lineTo(pts.at(-1)[0] + nx * 4 * W, pts.at(-1)[1] + ny * 4 * W); g.lineTo(pts[0][0] + nx * 4 * W, pts[0][1] + ny * 4 * W); g.closePath(); };
    g.save(); g.fillStyle = '#fffdf6'; g.globalCompositeOperation = 'source-atop'; cut(0); g.fill();
    g.globalCompositeOperation = 'destination-out'; cut(16); g.fill(); g.restore();
    damaged();
  });
  $('spill').addEventListener('click', () => {
    const W = cv.width, x = W * (0.2 + rnd() * 0.6), y = cv.height * (0.2 + rnd() * 0.6), r = W * (0.2 + rnd() * 0.08), blob = (R, wob) => { g.beginPath(); const p = [rnd() * 6, rnd() * 6, rnd() * 6]; for (let i = 0; i <= 90; i++) { const a = i / 90 * Math.PI * 2, q = R * (1 + wob * (Math.sin(2 * a + p[0]) + 0.6 * Math.sin(3 * a + p[1]) + 0.35 * Math.sin(5 * a + p[2]))); g.lineTo(x + q * Math.cos(a), y + q * Math.sin(a)); } g.closePath(); };
    const paper = document.createElement('canvas'); paper.width = W; paper.height = cv.height; paper.getContext('2d').drawImage(cv, 0, 0);
    g.save(); g.globalCompositeOperation = 'multiply';
    blob(r, 0.09); g.fillStyle = 'rgba(134,82,38,.82)'; g.fill(); g.lineWidth = 16; g.strokeStyle = 'rgba(70,34,8,.75)'; g.stroke();
    for (let i = 0; i < 9; i++) { const a = rnd() * 7, q = r * (1.15 + rnd() * 0.7); g.beginPath(); g.arc(x + q * Math.cos(a), y + q * Math.sin(a), 8 + rnd() * 34, 0, 7); g.fill(); }
    g.globalCompositeOperation = 'destination-in'; g.drawImage(paper, 0, 0); // coffee stays on the paper
    g.restore(); damaged();
  });
  // what a chat app does to a picture, again and again: shrink it, squash it, hand it on
  let hops = 0, side = 0;
  $('send').addEventListener('click', async () => {
    if (!clean) return;
    const b = $('send'); b.disabled = true;
    side = hops++ ? Math.round(side * 0.85) : 1600;
    const k = side / Math.max(cv.width, cv.height), small = document.createElement('canvas'), q = small.getContext('2d'), edge = document.createElement('canvas');
    edge.width = cv.width; edge.height = cv.height; edge.getContext('2d').drawImage(cv, 0, 0);
    small.width = cv.width * k; small.height = cv.height * k; q.fillStyle = '#fff'; q.fillRect(0, 0, small.width, small.height); shrink(q, cv, [0, 0, cv.width, cv.height], small.width, small.height);
    const jpg = await new Promise((ok) => small.toBlob(ok, 'image/jpeg', 0.6)), got = await createImageBitmap(jpg);
    g.save(); g.globalCompositeOperation = 'source-over'; g.imageSmoothingQuality = 'high'; g.drawImage(got, 0, 0, cv.width, cv.height);
    g.globalCompositeOperation = 'destination-in'; g.drawImage(edge, 0, 0); g.restore(); // torn edges stay torn
    b.disabled = false; $('sent').textContent = `Sent ${hops === 1 ? 'once' : `${hops} times`}. It’s now ${small.width} × ${small.height} pixels and ${Math.round(jpg.size / 1024)} KB.`;
    damaged();
  });
  let pen = null;
  const at = (e) => { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  view.addEventListener('pointerdown', (e) => { if (!clean) return; view.setPointerCapture(e.pointerId); pen = at(e); });
  view.addEventListener('pointermove', (e) => { if (!pen) return; const p = at(e); g.globalCompositeOperation = 'source-atop'; g.strokeStyle = '#1b2a8f'; g.lineWidth = 26; g.lineCap = 'round'; g.beginPath(); g.moveTo(...pen); g.lineTo(...p); g.stroke(); pen = p; redraw(view, false); });
  for (const t of ['pointerup', 'pointercancel']) view.addEventListener(t, () => { if (pen) { pen = null; damaged(); } });
  speaker($('ruinPlay'), say, async (note) => {
    const r = reading ? await reading : ruin;
    if (!r?.ok) return null;
    r.pcm ||= (await ask('speak', { codes: r.codes, layers: r.layers }, note)).pcm;
    if (ruin !== r) return null; // damaged again meanwhile
    say.textContent = spoke(r);
    return r.pcm;
  }, glower($('pageGlow'), () => ruin));
}

// ---- make one ----
/** Sizes on offer: grid, printed inches of the strokes themselves, and a name. */
const SIZES = [
  { id: 0, name: '4 × 6 in, upright', w: 4 }, { id: 6, name: '6 × 4 in, sideways', w: 6 }, { id: 2, name: '5 × 7 in, upright', w: 5 },
  { id: 3, name: '5 × 5 in, square', w: 5 }, { id: 4, name: '8 × 10 in, upright', w: 7.6 },
];
/** Paper each grid is meant for, in inches. */
const PAPER = { 0: [4, 6], 2: [5, 7], 3: [5, 5], 4: [8, 10], 6: [6, 4] };
let pic, voice, made;
const frame = { x: 0.5, y: 0.5, zoom: 1 };
{
  const size = $('size'), drop = $('dropPic'), say = $('sndSay'), go = $('go'), goSay = $('goSay');
  size.innerHTML = SIZES.map((s, i) => `<option value="${i}">${s.name}</option>`).join('');
  const id = () => SIZES[size.value].id, words = () => new TextEncoder().encode($('caption').value.trim()).length;
  let busy = false;
  const longest = () => maxSeconds(id(), 8, words());
  /** The stretch of the recording to keep, in seconds. A picture too small for it all cuts the end short. */
  const cut = [0, 0], LEAST = 0.5;
  const ends = () => [cut[0], Math.min(cut[1], cut[0] + longest())];
  const part = () => { const [a, b] = ends(); return voice.subarray(Math.round(a * RATE), Math.round(b * RATE)); };
  const setCut = (end, v) => {
    const all = voice.length / RATE;
    if (end) { cut[1] = Math.max(LEAST, Math.min(all, v)); cut[0] = Math.max(cut[1] - longest(), Math.min(cut[0], cut[1] - LEAST), 0); }
    else { cut[0] = Math.max(0, Math.min(all - LEAST, v)); cut[1] = Math.max(cut[1], cut[0] + LEAST); }
    if (playing?.button === $('try')) stop();
    refresh();
  };
  /** The recording as bars, with what will be left out greyed. head: the moment being heard, in seconds. */
  const wave = (head = -1) => {
    const c = $('wave'), g = c.getContext('2d'), all = voice.length / RATE, [a, b] = ends(), col = getComputedStyle(c).color;
    c.width = c.clientWidth * 2; c.height = 180; g.fillStyle = col;
    for (let x = 0; x < c.width; x += 6) { let m = 0; const i0 = Math.floor(x / c.width * voice.length), i1 = Math.floor((x + 6) / c.width * voice.length); for (let i = i0; i < i1; i += 8) m = Math.max(m, Math.abs(voice[i])); const y = Math.max(2, m * 86), t = x / c.width * all; g.globalAlpha = t >= a - 0.01 && t <= b ? 1 : 0.2; g.fillRect(x, 90 - y, 4, 2 * y); }
    g.globalAlpha = 1;
    for (const t of [a, b]) { const x = Math.max(3, Math.min(c.width - 3, t / all * c.width)); g.fillRect(x - 3, 0, 6, 180); g.fillRect(x - 9, 0, 18, 18); g.fillRect(x - 9, 162, 18, 18); }
    if (head >= 0) { g.fillStyle = '#ff3b1d'; g.fillRect(head / all * c.width - 2, 0, 5, 180); }
  };

  const refresh = () => {
    if (pic) {
      const { w, h } = GRIDS[id()], c = $('crop'), k = 600 / Math.max(w, h);
      c.width = w * k; c.height = h * k; c.hidden = false; $('picHint').hidden = true; $('framing').hidden = false; drop.classList.add('full');
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); shrink(g, pic, within(pic, w, h, frame), c.width, c.height);
    }
    if (voice) {
      const all = voice.length / RATE, [a, b] = ends(), full = maxSeconds(id(), 16, words());
      $('cutBox').hidden = $('wave').hidden = false;
      for (const [k, v] of [['from', a], ['to', b]]) { $(k).max = all; $(k).value = v; $(k + 'At').textContent = v.toFixed(1) + ' s'; $(k).ariaValueText = v.toFixed(1) + ' seconds'; }
      wave();
      say.textContent = `Keeping ${(b - a).toFixed(1)} of ${all.toFixed(1)} seconds. ${cut[1] - b > 0.05 ? `This print size holds ${longest().toFixed(0)}.` : 'Drag the two ends to leave out a beep, a gap or anything else.'}`;
      const n = part().length, p = plan(id(), Math.ceil(n / HOP), words());
      $('fit').textContent = `${(n / RATE).toFixed(1)} seconds at this size keeps ${p.layers === 16 ? 'the words, the person and the fine detail' : `the words and the person, with a rougher sound. To keep the fine detail too, cut it to ${Math.floor(full)} seconds or pick a bigger print`}.`;
    }
    go.disabled = busy || !(pic && voice);
  };
  for (const e of ['size', 'caption']) $(e).addEventListener('input', refresh);
  for (const [k, end] of [['from', 0], ['to', 1]]) $(k).addEventListener('input', (e) => setCut(end, +e.target.value));
  { // drag either end on the drawing itself
    const c = $('wave'); let end = 0;
    const at = (e) => (e.clientX - c.getBoundingClientRect().left) / c.clientWidth * voice.length / RATE;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); const t = at(e), [a, b] = ends(); end = Math.abs(t - a) <= Math.abs(t - b) ? 0 : 1; setCut(end, t); });
    c.addEventListener('pointermove', (e) => { if (c.hasPointerCapture(e.pointerId)) setCut(end, at(e)); });
  }
  // whatever is changed after a picture is made, the one below is the old one
  for (const t of ['input', 'pointerup']) document.querySelector('.steps').addEventListener(t, () => { if (made && !busy) goSay.textContent = 'You’ve changed something. The picture below is still the earlier one until you make it again.'; });

  const takePic = async (file) => { if (!file) return; try { pic = await createImageBitmap(file); Object.assign(frame, { x: 0.5, y: 0.5, zoom: 1 }); $('zoom').value = 1; refresh(); } catch { $('picHint').hidden = false; $('picHint').textContent = 'This browser can’t open that picture. Try a JPEG or PNG.'; } };
  $('pic').addEventListener('change', (e) => takePic(e.target.files[0]));
  const crop = $('crop');
  /** Slide the photo under its frame by a share of the frame's size. */
  const slide = (dx, dy) => {
    const { w, h } = GRIDS[id()], [, , pw, ph] = within(pic, w, h, frame), hold = (v) => Math.max(0, Math.min(1, v));
    if (pic.width - pw > 1) frame.x = hold(frame.x - dx * pw / (pic.width - pw));
    if (pic.height - ph > 1) frame.y = hold(frame.y - dy * ph / (pic.height - ph));
    refresh();
  };
  crop.addEventListener('pointerdown', (e) => crop.setPointerCapture(e.pointerId));
  crop.addEventListener('pointermove', (e) => { if (crop.hasPointerCapture(e.pointerId)) slide(e.movementX / crop.clientWidth, e.movementY / crop.clientHeight); });
  crop.addEventListener('keydown', (e) => { const d = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]; if (d) { e.preventDefault(); slide(d[0] * 0.03, d[1] * 0.03); } });
  $('zoom').addEventListener('input', (e) => { frame.zoom = +e.target.value; if (pic) refresh(); });
  for (const t of ['dragover', 'dragleave', 'drop']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.toggle('over', t === 'dragover'); if (t === 'drop') takePic(e.dataTransfer.files[0]); });

  const resample = async (a, rate) => { const off = new OfflineAudioContext(1, Math.ceil(a.duration * rate), rate), s = off.createBufferSource(); s.buffer = a; s.connect(off.destination); s.start(); return off.startRendering(); };
  /** To 24 kHz mono, silence trimmed off both ends, at a sensible loudness. */
  async function tidy(a) {
    if ($('hush').checked) {
      const b = await resample(a, 16000), { pcm } = await ask('quieten', { pcm: b.getChannelData(0) }), c = sound().createBuffer(1, pcm.length, 16000);
      c.copyToChannel(pcm, 0); a = c;
    }
    const x = (await resample(a, RATE)).getChannelData(0), win = 480, loud = [];
    for (let i = 0; i < x.length; i += win) { let e = 0; for (let k = i; k < Math.min(x.length, i + win); k++) e += x[k] * x[k]; loud.push(Math.sqrt(e / win)); }
    const top = Math.max(...loud.slice(0, 50000)), on = loud.map((v) => v > top * 0.04), i0 = on.indexOf(true), i1 = on.lastIndexOf(true);
    if (top < 0.0005 || i0 < 0) throw new Error('That recording seems to be silent.');
    const y = x.slice(Math.max(0, (i0 - 5) * win), Math.min(x.length, (i1 + 9) * win));
    if (y.length < RATE / 2) throw new Error('That’s too short. Record at least half a second.');
    let peak = 0, sum = 0; for (const v of y) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
    const gain = Math.min(0.95 / peak, 0.09 / Math.sqrt(sum / y.length));
    return y.map((v) => v * gain);
  }
  let raw, turn = 0;
  const takeSound = async (blob) => { const mine = ++turn; say.classList.remove('rec'); say.textContent = 'Opening it…'; try { if (blob) raw = await sound().decodeAudioData(await blob.arrayBuffer()); if ($('hush').checked) say.textContent = 'Taking the noise out…'; const v = await tidy(raw); if (turn !== mine) return; if (!voice || blob) { cut[0] = 0; cut[1] = v.length / RATE; } voice = v; cut[1] = Math.min(cut[1], v.length / RATE); cut[0] = Math.max(0, Math.min(cut[0], cut[1] - LEAST)); $('hushBox').hidden = $('try').hidden = false; refresh(); } catch (e) { say.textContent = e.name === 'EncodingError' ? 'This browser can’t open that sound file. Try an MP3, M4A or WAV.' : e.message; } };
  $('snd').addEventListener('change', (e) => e.target.files[0] && takeSound(e.target.files[0]));

  $('hush').addEventListener('change', () => raw && takeSound());
  speaker($('try'), say, async () => part().slice(), (f) => wave(f < 0 ? -1 : ends()[0] + Math.max(0, f) * HOP / RATE));

  let tape;
  $('rec').addEventListener('click', async () => {
    if (tape) return tape.stop();
    const b = $('rec'); if (b.ariaDisabled === 'true') return; b.ariaDisabled = 'true';
    try {
      session('play-and-record');
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true }), bits = [], t0 = Date.now();
      stop(); const mine = tape = new MediaRecorder(mic);
      const tick = setInterval(() => { const s = (Date.now() - t0) / 1000; say.textContent = `Recording, ${s.toFixed(0)} s. This size holds up to ${longest().toFixed(0)}.`; if (s > 120) mine.stop(); }, 250);
      tape.ondataavailable = (e) => bits.push(e.data);
      tape.onstop = () => { clearInterval(tick); say.ariaLive = null; mic.getTracks().forEach((t) => t.stop()); $('rec').textContent = 'Record again'; const type = mine.mimeType; tape = null; takeSound(new Blob(bits, { type })); };
      tape.start(); $('rec').textContent = 'Stop recording'; say.classList.add('rec'); say.textContent = 'Recording…'; say.ariaLive = 'off'; // or a screen reader would talk over it
    } catch (e) { const no = e.name === 'NotAllowedError'; b.hidden = !no; say.textContent = no ? 'The microphone wasn’t allowed. Press Record to try again, or choose a sound file.' : 'The microphone isn’t available here. Record with your phone or computer and choose the file instead.'; } finally { b.ariaDisabled = null; }
  });

  go.addEventListener('click', async () => {
    stop(); busy = go.disabled = true;
    try { // everything is taken as it stands now, whatever gets changed while this runs
      const gid = id(), text = $('caption').value.trim(), pcm = part().slice(), inches = SIZES[size.value].w, look = { ...toCells(pic, gid, frame), wash: $('wash').checked ? 1 : 0 }, note = progress(goSay);
      goSay.textContent = 'Listening to the recording…';
      const { codes } = await ask('listen', { pcm }, note);
      ask('forget');
      goSay.textContent = 'Drawing the strokes…';
      const job = { id: gid, codes, text, ...look };
      const { image } = await ask('engrave', { ...job, px: 6 });
      goSay.textContent = 'Reading it back to make sure…';
      const r = await ask('read', greyOf(image));
      if (!r.ok || r.codes.slice(0, r.layers * r.frames).some((c, i) => c !== codes[i])) throw new Error('the picture did not read back correctly');
      made = { job, r, pcm, inches }; $('note').textContent = letter(r, text);
      $('made').hidden = false; show($('out'), image, gid);
      $('madeTitle').textContent = text || 'Listen before you print it';
      $('madeSay').textContent = `Read back correctly from the picture. ${spoke(r)}`;
      goSay.textContent = 'Done. It’s below.';
      $('made').scrollIntoView({ block: 'center' });
    } catch (e) { console.error(e); goSay.textContent = `That didn’t work: ${e.message}. Try again.`; } finally { busy = false; refresh(); }
  });
  speaker($('playIn'), $('madeSay'), async () => made.pcm);
  speaker($('playOut'), $('madeSay'), async (note) => { const { r } = made; r.pcm ||= (await ask('speak', { codes: r.codes, layers: r.layers }, note)).pcm; if (made.r !== r) return null; $('madeSay').textContent = `Read back from the picture. ${spoke(r)}`; return r.pcm; }, glower($('outGlow'), () => made?.r));

  // ---- take it away ----
  const saver = window.claude ? window.claude.use('downloads') : Promise.resolve({ save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); } });
  saver.then((s) => { if (!s) for (const b of ['saveLab', 'savePdf', 'saveJpg', 'keep']) $(b).hidden = true; });
  const save = (button, name, build) => $(button).addEventListener('click', async () => {
    const b = $(button), label = b.textContent; b.disabled = true; b.textContent = 'Preparing…';
    try { const data = await build(); await (await saver).save({ filename: name, data }); } catch (e) { console.error(e); $('madeSay').textContent = 'It wasn’t saved. Press the button again if you still want it.'; } finally { b.disabled = false; b.textContent = label; }
  });
  const fine = () => ask('engrave', { ...made.job, px: made.job.id === 4 ? 9 : 10 });
  // where to hear it: the page's own address once it has a public one
  const where = !window.claude && location.protocol === 'https:' ? `at ${location.host}${location.pathname.replace(/(index\.html)?$/, '').replace(/\/$/, '')}` : 'with the Keepsay reader';
  /** What to tell the person who gets it. */
  const letter = (r, text) => `This picture has ${r.seconds.toFixed(0)} seconds of a voice in it${text ? ` (${text})` : ''}. To hear it, open ${window.claude ? 'the Keepsay page' : location.href.replace(/[?#].*/, '')}, press “I was given one”, then “Choose pictures”, and pick this picture. If you have it on paper, take a sharp photo of it and pick that. Then press “Hear it”. The first time, it downloads about 76 MB. Use the picture itself, not a screenshot of it.`;
  /** The picture with a strip below it that says what it is. shape: paper to fill, with margins a photo lab can trim. */
  const framed = async (px, verb, quality, shape) => {
    const { image } = await ask('engrave', { ...made.job, px }), c = document.createElement('canvas'), pic = document.createElement('canvas'), g = c.getContext('2d');
    put(pic, image);
    const m = shape ? Math.round(image.width * 0.055) : 0, text = made.job.text, u = image.height / 100, strip = (text ? 9 : 6.6) * u;
    const [pw, ph] = shape || [image.width, image.height + strip];
    c.width = image.width + 2 * m; c.height = Math.round(c.width * ph / pw);
    if (shape && c.height < image.height + m + 11 * u) { c.height = Math.ceil(image.height + m + 11 * u); c.width = Math.round(c.height * pw / ph); }
    const left = (c.width - image.width) >> 1, base = m + image.height;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(pic, left, m); g.fillStyle = '#1a1a1a'; g.textBaseline = 'top';
    if (text) { g.font = `600 ${2.6 * u}px "Instrument Sans", system-ui, sans-serif`; g.fillText(text, left + PAD * 4, base + 0.6 * u, image.width - PAD * 8); }
    g.font = `${1.7 * u}px "Instrument Sans", system-ui, sans-serif`; [`This picture holds ${made.r.seconds.toFixed(0)} seconds of a voice. To hear it, ${verb}`, `${where}.`].forEach((s, i) => g.fillText(s, left + PAD * 4, base + ((text ? 4 : 1.6) + i * 2.2) * u, image.width - PAD * 8));
    return new Promise((ok) => c.toBlob(ok, 'image/jpeg', quality));
  };
  save('saveLab', 'keepsay-print.jpg', () => framed(made.job.id === 4 ? 6 : 8, 'photograph it and open the photo', 0.95, PAPER[made.job.id]));
  save('saveJpg', 'keepsay.jpg', () => framed(6, 'open it', 0.92));
  save('savePdf', 'keepsay.pdf', async () => {
    const { image } = await fine(), n = image.width * image.height, rgb = new Uint8Array(n * 3), cell = made.inches / GRIDS[made.job.id].w;
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = image.data[i * 4 + k];
    const px = image.width / (GRIDS[made.job.id].w + 2 * PAD);
    return makePDF({ rgb, width: image.width, height: image.height, inchesW: image.width / px * cell, inchesH: image.height / px * cell, lines: [
      `This picture holds ${made.r.seconds.toFixed(0)} seconds of a voice${/^[\x20-\xff‘’“”]+$/.test(made.job.text) ? ': ' + made.job.text : ''}. The strokes that draw it lean left or right, and the leans are the recording.`,
      `To hear it, photograph the picture and open the photo ${where}.`,
      'Print at 100% size. Keep the black border when you trim it.'] });
  });
  $('keep').addEventListener('click', async () => {
    const b = $('keep'), say = $('keepSay'); b.disabled = true;
    try { const data = await keepReader(document.baseURI, (a, n) => { say.textContent = `Gathering ${Math.min(100, Math.round(a / n * 100))}%`; }); await (await saver).save({ filename: 'keepsay-reader.html', data }); say.textContent = 'Saved as keepsay-reader.html. Open it once to be sure.'; } catch (e) { console.error(e); say.textContent = 'It wasn’t saved. Press the button again if you still want it.'; } finally { b.disabled = false; }
  });
  $('show').addEventListener('click', () => {
    // one stroke must cover a whole number of screen dots or the screen itself blurs it
    const c = $('fullPic'), dpr = devicePixelRatio, { w, h } = GRIDS[made.job.id], px = Math.max(2, Math.floor(Math.min(innerWidth * dpr / (w + 2 * PAD), innerHeight * dpr / (h + 2 * PAD))));
    ask('engrave', { ...made.job, px }).then(({ image }) => { put(c, image); c.style.width = image.width / dpr + 'px'; $('full').showModal(); });
  });
  $('shut').addEventListener('click', () => $('full').close());
}

// ---- read one ----
let found;
{
  const cv = $('photo'), vid = $('vid'), say = $('readSay'), btn = $('readPlay');
  const outline = (r, k) => { if (!r.corners) return; const g = cv.getContext('2d'); g.strokeStyle = r.ok ? '#ff3b1d' : '#ffb000'; g.lineWidth = Math.max(4, cv.width / 160); g.lineJoin = 'round'; g.beginPath(); r.corners.forEach((p, i) => g[i ? 'lineTo' : 'moveTo']((p.x ?? p[0]) * k, (p.y ?? p[1]) * k)); g.closePath(); g.stroke(); };
  async function look(src, w, h, live) {
    const k = Math.min(1, 3600 / Math.max(w, h));
    cv.width = w * k; cv.height = h * k;
    cv.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0, cv.width, cv.height);
    return ask('read', { ...grab(cv), add: true, live });
  }
  /** How much fine detail the middle of a frame has. */
  const probe = document.createElement('canvas'); probe.width = probe.height = 256;
  const pg = probe.getContext('2d', { willReadFrequently: true });
  const crisp = (f) => { pg.drawImage(f, (f.width - 256) / 2, (f.height - 256) / 2, 256, 256, 0, 0, 256, 256); const d = pg.getImageData(0, 0, 256, 256).data; let s = 0; for (let i = 1; i < d.length - 1032; i += 4) s += (d[i] - d[i + 4]) ** 2 + (d[i] - d[i + 1024]) ** 2; return s; };
  const pct = (v) => Math.round(v * 100) + '%';
  const report = (r) => {
    found = r.ok ? r : null; btn.hidden = !r.ok; cv.hidden = false; $('viewHint').hidden = true; if (r.seen >= 0.03) outline(r, 1);
    assemble(r.part);
    const whole = !r.part || r.part.photos < 2 ? '' : `${r.part.photos} photos together. `;
    say.textContent = !r.part || r.seen < 0.03 ? `${WHY[r.why] || WHY['no-frame']}${r.part ? ` That photo added nothing. The earlier ${r.part.photos === 1 ? 'one still counts' : 'ones still count'}.` : ''}`
      : !r.ok ? `${whole}That’s ${pct(r.part.share)} of the picture, not enough to hear it yet. Add a photo of another part.`
      : `${r.text ? `“${r.text}” ` : ''}${whole}${r.part.all ? spoke(r) : `${r.seconds.toFixed(1)} seconds of voice.`}${r.part.all ? '' : ` ${pct(r.part.share)} of the picture seen so far. Another photo would bring back more detail.`}`;
    if (r.ok) btn.scrollIntoView({ block: 'nearest' });
  };
  /** The picture as far as it has been seen, put together from every photo so far. */
  const assemble = (p) => {
    const c = $('sofar'); $('sofarBox').hidden = !p || (p.photos < 2 && p.all);
    if (!p) return;
    c.width = p.w; c.height = p.h;
    const im = new ImageData(p.w, p.h);
    p.shade.forEach((v, i) => { const o = i * 4, t = Math.max(0, Math.min(255, (v - 40) * 1.5)); im.data[o] = v ? t : 255; im.data[o + 1] = v ? t : 213; im.data[o + 2] = v ? t : 30; im.data[o + 3] = 255; });
    c.getContext('2d').putImageData(im, 0, 0);
  };
  const forget = () => { ask('clear'); found = null; $('sofarBox').hidden = true; btn.hidden = true; };
  $('over').addEventListener('click', () => { halt(); stop(); forget(); say.textContent = ''; cv.hidden = true; $('viewHint').hidden = false; });
  const open = async (list) => {
    const files = [...list].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    halt(); stop(); if (found?.part?.all) forget(); btn.hidden = true;
    for (const [i, f] of files.entries()) {
      say.textContent = files.length > 1 ? `Looking for a voice in photo ${i + 1} of ${files.length}…` : 'Looking for a voice in it…';
      try { const b = await createImageBitmap(f); report(await look(b, b.width, b.height)); } catch (err) { console.error(err); say.textContent = 'This browser can’t open that photo. Try a JPEG or PNG.'; }
    }
  };
  $('shot').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; open(files); });
  addEventListener('paste', (e) => { if ([...e.clipboardData.files].some((f) => f.type.startsWith('image/'))) { e.preventDefault(); $('read').scrollIntoView(); open(e.clipboardData.files); } });
  for (const t of ['dragover', 'drop']) $('view').addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop') open(e.dataTransfer.files); });
  let cam, watch = 0;
  const halt = () => { watch++; cam?.getTracks().forEach((t) => t.stop()); cam = null; vid.hidden = true; $('cam').textContent = 'Use the camera'; };
  $('cam').addEventListener('click', async () => {
    if (cam) { halt(); say.textContent = ''; return; }
    halt(); stop(); sound(); if (found?.part?.all) forget();
    const mine = watch; let got;
    try { got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } }); } catch (e) { const no = e.name === 'NotAllowedError'; $('cam').hidden = !no; say.textContent = no ? 'The camera wasn’t allowed. Press the button to try again, or take a photo and choose it.' : 'The live camera isn’t available here. Take a photo and choose it instead.'; return; }
    if (watch !== mine) { got.getTracks().forEach((t) => t.stop()); return; } // changed their mind while it was starting
    cam = got;
    vid.srcObject = cam; vid.hidden = false; cv.hidden = true; $('viewHint').hidden = true; $('cam').textContent = 'Stop the camera'; await vid.play().catch(() => {});
    say.textContent = 'Fill the frame with the print. If it’s big, move slowly across it.';
    while (watch === mine) {
      // hands shake: watch for a third of a second and keep the sharpest frame
      let still = null, sharp = -1;
      for (let i = 0; i < 6 && watch === mine; i++) {
        const f = await createImageBitmap(vid), v = crisp(f);
        if (v > sharp) { still?.close(); still = f; sharp = v; } else f.close();
        await new Promise((ok) => setTimeout(ok, 50));
      }
      if (watch !== mine) { still?.close(); break; }
      const r = await look(still, still.width, still.height, true); still.close();
      if (watch !== mine) break;
      if (r.ok && r.part.all) { halt(); report(r); btn.click(); break; }
      assemble(r.part);
      if (r.ok) { found = r; btn.hidden = false; }
      say.textContent = !r.part ? 'Fill the frame with the print. If it’s big, move slowly across it.' : `${pct(r.part.share)} of the picture seen. ${r.ok ? 'You can listen now, or keep moving to bring back more detail.' : 'Keep moving across it.'}`;
    }
  });
  if (!window.claude && 'serviceWorker' in navigator && /^http/.test(location.protocol)) { // on its own web address: an app that works offline and takes shared pictures
    document.head.insertAdjacentHTML('beforeend', '<link rel="manifest" href="app.webmanifest"><link rel="apple-touch-icon" href="icon-192.png"><meta name="theme-color" content="#ffd51e">');
    navigator.serviceWorker.register('sw.js').catch(console.error);
    if (new URLSearchParams(location.search).has('shared')) caches.open('keepsay-shared').then(async (c) => {
      const files = await Promise.all((await c.keys()).map(async (k) => { const b = await (await c.match(k)).blob(); await c.delete(k); return b; }));
      history.replaceState(null, '', './#read'); $('read').scrollIntoView(); open(files);
    });
  }
  speaker(btn, say, async (note) => {
    const r = found, before = say.textContent, live = watch;
    r.pcm ||= (await ask('speak', { codes: r.codes, layers: r.layers }, note)).pcm;
    if (found === r) say.textContent = before; else if (!found) say.textContent = '';
    return found === r || (found && cam && watch === live) ? r.pcm : null; // a live camera keeps finding better versions of the same voice
  });

  // a ready-made bad photo, so there is something to try without a printer
  const ex = $('again'); ex.hidden = false;
  ex.addEventListener('click', async () => { halt(); stop(); forget(); say.textContent = 'Looking for a voice in it…'; try { const b = await createImageBitmap(await (await fetch('samples/photo.jpg')).blob()); report(await look(b, b.width, b.height)); } catch (e) { console.error(e); say.textContent = 'The example didn’t load. Try again.'; } });
}

// ---- how it works ----
$('pair').innerHTML = [[1, 0.16], [0, 0.16], [1, 0.46], [0, 0.46]].map(([b, t]) => `<svg viewBox="0 0 100 100" role="img" aria-label="${b ? 'Leaning right, 1' : 'Leaning left, 0'}, ${t < 0.3 ? 'thin' : 'thick'}"><clipPath id="c${b}${t * 100}"><path d="M0 0h100v100H0z"/></clipPath><path clip-path="url(#c${b}${t * 100})" stroke="#0c0c0c" stroke-width="${t * 141}" d="${b ? 'M-50 150 150 -50' : 'M-50 -50 150 150'}"/></svg>`).join('');
$('fits').innerHTML = '<tr><th>Print</th><th>All the detail</th><th>Longest</th></tr>' + SIZES.filter((s) => s.id !== 6).map((s) => `<tr><td>${s.name.split(',')[0]}</td><td class="n">${maxSeconds(s.id, 16, 40).toFixed(0)} s</td><td class="n">${maxSeconds(s.id, 8, 40).toFixed(0)} s</td></tr>`).join('');
$('hurt').innerHTML = [['Everything wrong at once, picked at random', '199 of 200'], ['Tilted 40°, upside down, or curled paper', '20 of 20'], ['Blurred, shaken, dark, or with glare', '20 of 20'], ['Up to a third torn off or out of the shot', '28 of 28'], ['Crumpled, folded, rained on or behind glass', '36 of 36'], ['A photocopy, up to four copies deep', '18 of 18'], ['A quarter covered in coffee or pen', '8 of 8'], ['Faded by up to two thirds', '8 of 8'], ['Printed on a laser or inkjet printer', '24 of 24'], ['Printed by a photo lab, edges trimmed off', '45 of 45'], ['Photographed off a laptop screen', '12 of 12'], ['Shrunk to 1600 pixels and squashed twice', '15 of 15'], ['One close-up of less than half the picture', '7 of 10']].map(([a, b]) => `<tr><td>${a}</td><td class="n">${b}</td></tr>`).join('');

if (/^#(listen|ruin|make|read|how)$/.test(location.hash)) addEventListener('load', () => document.querySelector(location.hash)?.scrollIntoView());
window.keepsay = { ask, get hero() { return hero; }, get ruin() { return ruin; }, get made() { return made; }, get found() { return found; } };
