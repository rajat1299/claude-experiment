import { svg, when } from './dom.js';
import { clip } from '../src/words.js';

const LOOK = { removed: 'gone', dropped: 'gone', changed: 'changed', inserted: 'changed', held: 'held', stands: 'same', adjusted: 'same' };

/** The week as a transit map: one line per actor, one stop per action. */
export function timeline(box, { onPick }) {
  let data = null, stops = new Map(), chosen = null, focus = 0;
  const root = svg('svg', { role: 'group', 'aria-label': 'Timeline of every action. Use the arrow keys to move between stops.' });
  box.replaceChildren(root);

  // Stops are small, so a tap anywhere near one counts.
  root.addEventListener('click', (e) => {
    if (e.target.classList.contains('stop')) return;
    const at = root.getBoundingClientRect(), px = e.clientX - at.left, py = e.clientY - at.top;
    let best = null, near = 24;
    for (const c of stops.values()) { const d = Math.hypot(c.cx.baseVal.value - px, c.cy.baseVal.value - py); if (d < near) { near = d; best = c; } }
    best?.dispatchEvent(new MouseEvent('click'));
  });

  const hush = () => root.querySelector('.tip')?.remove();
  // The names of the lines stay in sight.
  const pin = () => { for (const t of root.querySelectorAll('.lane')) t.setAttribute('x', box.scrollLeft); };
  box.addEventListener('scroll', pin, { passive: true });

  function draw() {
    if (!data) return;
    const { actions, marks = {} } = data, seen = box.clientWidth, even = data.even, crowd = even && actions.length * 14 > seen - 170, narrow = crowd || seen < 640;
    const lanes = [...new Set(data.lanes ?? actions.map((a) => a.actor))];
    const left = narrow ? 0 : 138, gap = narrow ? 42 : 36, top = 48;
    const t0 = actions[0].ts, t1 = actions.at(-1).ts, span = Math.max(1, t1 - t0);
    // Agents work in bursts. When stops would sit on top of each other, space them evenly in order instead of by the clock.
    // Too many for that and they go on to the side.
    const w = crowd ? Math.max(seen, 28 + actions.length * (seen < 640 ? 24 : 16)) : seen, room = w - left - 28, order = new Map(actions.map((a, i) => [a.id, i]));
    const x = (t) => left + 14 + ((t - t0) / span) * room, at = (a) => (even ? left + 14 + (order.get(a.id) / Math.max(1, actions.length - 1)) * room : x(a.ts)), y = (a) => top + lanes.indexOf(a) * gap + (narrow ? 14 : 0);
    const h = top + lanes.length * gap;
    root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    root.setAttribute('height', h);
    root.style.width = w > seen ? w + 'px' : '';
    box.classList.toggle('wide', w > seen);
    root.replaceChildren();
    let last = -1e3;
    const day = 864e5, first = Math.ceil(t0 / day) * day;
    if (even) actions.forEach((a, i) => {
      const stamp = new Date(a.ts).toLocaleString('en', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }), prev = i && new Date(actions[i - 1].ts).toLocaleString('en', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
      if (stamp === prev || at(a) - last < 96) return;
      last = at(a);
      const late = last + 80 > w, label = svg('text', { class: 'day', x: late ? w : last, y: 14, ...(late && { 'text-anchor': 'end' }) }); label.textContent = stamp; root.append(label);
    });
    else if (span < 60 * day) for (let d = first - day; d <= t1; d += day) {
      const dx = x(Math.max(d, t0));
      if (d > t0) root.append(svg('line', { x1: dx, x2: dx, y1: 22, y2: h - gap / 2, stroke: 'currentColor', 'stroke-opacity': 0.25 }));
      if (span < 15 * day) { const label = svg('text', { class: 'day', x: dx + (d > t0 ? 6 : 0), y: 14 }); label.textContent = new Date(Math.max(d, t0)).toLocaleDateString('en', { weekday: narrow ? 'short' : 'long', timeZone: 'UTC' }); root.append(label); }
    }
    for (const l of lanes) {
      const text = svg('text', { class: 'lane', x: 0, y: narrow ? y(l) - 11 : y(l) + 4.5 });
      const name = [...text.textContent = l ?? 'Outside Retcon'];
      root.append(svg('line', { x1: x(t0), x2: x(t1), y1: y(l), y2: y(l), stroke: 'var(--track)', 'stroke-width': narrow ? 9 : 13, 'stroke-linecap': 'round' }), text);
      if (!narrow) while (name.length > 1 && text.getComputedTextLength() > left - 4) { name.pop(); text.textContent = name.join('') + '…'; }
    }
    stops = new Map();
    const start = data.from ?? t0;
    actions.forEach((a, i) => {
      const look = marks[a.id] ? LOOK[marks[a.id]] ?? 'same' : data.after && a.ts >= start ? 'same' : '';
      const big = look === 'changed' || look === 'held' || look === 'gone' || a.id === data.wrong;
      const c = svg('circle', { class: `stop ${a.id === data.wrong ? 'wrong' : look || (a.state === 'failed' ? 'failed' : '')}`, cx: at(a), cy: y(a.actor), r: big ? (narrow ? 4.5 : 6) : narrow ? 3 : 4, tabindex: i === focus ? 0 : -1, role: 'button', 'aria-label': `${a.actor}, ${when(a.ts)}: ${a.note ?? a.name}${marks[a.id] ? ', ' + marks[a.id] : a.state === 'failed' ? ', failed' : ''}` });
      c.style.transitionDelay = `${data.sweep && a.ts > start ? ((a.ts - start) / (t1 - start || 1)) * 900 : 0}ms`;
      c.append(svg('title')); c.lastChild.textContent = `${when(a.ts)}. ${a.note ?? a.name}`;
      const pick = () => { focus = i; onPick(a.id); };
      const tell = () => {
        hush();
        const t = svg('text', { class: 'tip', y: 34 }); t.textContent = clip(`${when(a.ts)}. ${a.note ?? a.name}`, Math.floor(seen / 7.5));
        root.append(t);
        t.setAttribute('x', Math.max(box.scrollLeft, Math.min(at(a) - 8, box.scrollLeft + seen - t.getComputedTextLength() - 8)));
      };
      c.addEventListener('click', pick);
      c.addEventListener('pointerenter', tell); c.addEventListener('focus', tell);
      c.addEventListener('pointerleave', hush); c.addEventListener('blur', hush);
      c.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        c.setAttribute('tabindex', -1);
        focus = Math.min(actions.length - 1, Math.max(0, i + step));
        const n = stops.get(actions[focus].id); n.setAttribute('tabindex', 0); n.focus();
      });
      stops.set(a.id, c);
      root.append(c);
    });
    if (even && w > seen) { const c = stops.get(data.wrong ?? chosen); if (c || !data.at) box.scrollLeft = c ? c.cx.baseVal.value - seen / 2 : w; data.at = true; }
    pin();
    if (data.wrong != null && data.callout) {
      const a = actions.find((q) => q.id === data.wrong);
      if (a) {
        const cx = at(a), t = svg('text', { class: 'callout', x: Math.min(cx + 10, w - 120), y: 34 });
        t.textContent = data.callout;
        root.append(svg('line', { x1: cx, x2: cx, y1: 24, y2: y(a.actor) - 6, stroke: 'var(--red)', 'stroke-width': 3 }), t);
      }
    }
    if (chosen != null && stops.has(chosen)) { const c = stops.get(chosen); root.append(svg('circle', { class: 'ring', cx: c.getAttribute('cx'), cy: c.getAttribute('cy'), r: 11 })); }
  }
  const ro = new ResizeObserver(draw);
  ro.observe(box);
  return {
    set(next) { data = { ...data, ...next }; draw(); data.sweep = false; },
    choose(id) { chosen = id; draw(); },
  };
}
