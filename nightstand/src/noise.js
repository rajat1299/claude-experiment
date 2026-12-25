// The sound of it, made here: a rumble that follows the recording, and a knock for everything that lands.
export function makeSound() {
  let ctx, out, rumble, creak, on = true, film, last = 0;
  const wake = () => {
    if (!ctx) {
      ctx = new AudioContext(); out = ctx.createDynamicsCompressor(); out.connect(ctx.destination);
      const n = ctx.sampleRate * 4, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0); let v = 0; for (let i = 0; i < n; i++) { v = v * 0.985 + (Math.random() * 2 - 1) * 0.12; d[i] = v; }
      const src = () => { const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; s.start(0, Math.random() * 3); return s; };
      const low = ctx.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 95; rumble = ctx.createGain(); rumble.gain.value = 0; src().connect(low).connect(rumble).connect(out);
      const mid = ctx.createBiquadFilter(); mid.type = 'bandpass'; mid.frequency.value = 420; mid.Q.value = 2; creak = ctx.createGain(); creak.gain.value = 0; src().connect(mid).connect(creak).connect(out);
    }
    ctx.resume();
  };
  const TONE = { wardrobe: 85, narrow: 95, bookcase: 105, lowcase: 120, tallboy: 100, drawers: 95, desk: 130, bedside: 170, mirror: 900, picture: 700, tv: 240, lamp: 500, suitcase: 140, boxes: 190, books: 210, strap: 1200 };
  return {
    start(f) { film = f; last = 0; if (on) wake(); },
    now(t, i, slow) { if (!on || !ctx || !film) return; const k = Math.floor(i), a = k >= 0 && k < film.trace.length ? Math.abs(film.trace[k]) : 0; last = Math.max(a, last * 0.93); const g = Math.min(1, last / 6); rumble.gain.setTargetAtTime(g * 3.2, ctx.currentTime, 0.04); creak.gain.setTargetAtTime(g * g * 0.7, ctx.currentTime, 0.05); },
    bang({ e, kind, soft }) {
      if (!on || !ctx) return; const t = ctx.currentTime, loud = Math.min(0.9, 0.09 * Math.sqrt(e)) * (soft ? 0.5 : 1), f = (TONE[kind] || 150) * (0.92 + Math.random() * 0.16), glass = kind === 'mirror' || kind === 'picture' || kind === 'lamp';
      const n = Math.floor(ctx.sampleRate * (glass ? 0.5 : 0.28)), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0), fall = glass ? 0.09 : 0.045; for (let i = 0; i < n; i++) { const s = i / ctx.sampleRate; d[i] = (Math.sin(6.283 * f * s) * Math.exp(-s / (fall * 1.6)) + Math.sin(6.283 * f * 2.7 * s) * 0.4 * Math.exp(-s / fall) + (Math.random() * 2 - 1) * (glass ? 0.7 : 0.5) * Math.exp(-s / (glass ? 0.07 : 0.018))) * loud; }
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(out); s.start(t);
    },
    stop() { if (ctx) { rumble.gain.setTargetAtTime(0, ctx.currentTime, 0.25); creak.gain.setTargetAtTime(0, ctx.currentTime, 0.1); } },
    toggle() { on = !on; if (!on) this.stop(); return on; },
  };
}
