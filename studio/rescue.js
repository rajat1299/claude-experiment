import { agents } from './night.js';
import { $, el, svg } from './dom.js';

for (const [x, y, s] of [[40, 446, 1.3], [66, 462, 1.6], [96, 440, 1.1], [128, 452, 1.4], [158, 432, 1], [176, 456, 1.5], [184, 392, .8], [170, 404, .9], [280, 446, 1.2], [304, 462, 1.6], [272, 416, .9], [330, 448, 1.1], [292, 392, .8], [356, 468, 1.3], [20, 476, 1.7], [620, 480, 1.2], [646, 488, 1.5], [594, 492, 1.4]]) {
  $('firs').append(svg('use', { href: '#fir', transform: `translate(${x} ${y}) scale(${s * 0.8} ${s * 1.15})` }));
}

const everyone = agents.filter((a) => a.did.length && a.name !== 'Intake agent');
const list = ['Dispatcher', 'Drone pilot', 'Medic lead', 'Quartermaster', 'Family liaison', 'Search planner', 'Weather officer', 'Radio operator', 'Volunteer coordinator', 'Base camp'].map((n) => everyone.find((a) => a.name === n));
const count = (a, state) => a.did.filter((d) => d.state === state).length;
const sent = list.flatMap((a) => a.did).filter((d) => /^(Radio call|Notice|Phone call) to/.test(d.was[0][0]) && d.now);

let fixed = false;
const words = (pairs) => pairs.map(([what, text]) => [el('b', {}, what), el('p', {}, text)]);

function draw() {
  const total = list.flatMap((a) => a.did);
  const n = (s) => total.filter((d) => d.state === s).length;
  $('crew').replaceChildren(
    el('h2', {}, fixed ? 'Seven agents were asked again. Three were left alone.' : 'Everyone did their job well, with the wrong mountain in mind'),
    el('p', {}, fixed
      ? `Retcon checked what each agent had looked at. Where that was still the same, the decision stood and nobody was bothered. The other seven agents were shown what had changed and asked about ${n('kept') + n('changed')} decisions. They kept ${n('kept')} and changed ${n('changed')}.`
      : 'Each agent read what the others had written and built on it. Open any of them to see their own words.'),
    el('div', { class: 'team' }, list.map((a) => {
      const ch = count(a, 'changed'), kept = count(a, 'kept');
      const say = !fixed ? `${a.did.length} ${a.did.length === 1 ? 'decision' : 'decisions'}` : ch ? `Changed ${ch}${kept ? `, kept ${kept}` : ''}` : kept ? `Asked again, kept all ${kept}` : 'Not asked. Nothing it saw had changed';
      return el('details', { class: fixed ? (ch ? 'changed' : kept ? 'kept' : 'left') : '' }, el('summary', {}, el('b', {}, a.name), el('span', {}, say)),
        a.did.map((d) => el('div', { class: 'said' + (fixed && d.now ? ' both' : '') }, el('div', {}, words(d.was)), fixed && d.now && el('div', {}, words(d.now)))));
    })),
    el('div', { class: 'out' }, el('h3', {}, fixed ? 'Three messages had already gone out. Here is what to say now.' : 'And these had already gone out'),
      el('div', { class: 'msgs' }, sent.map((d) => el('div', {}, el('b', {}, d.was[0][0]), el('p', { class: fixed ? 'old' : '' }, d.was[0][1]), fixed && el('p', { class: 'new' }, d.now[0][1]))))),
    el('p', { class: 'meta' }, 'Recorded from a real run on December 24, 2026: ten Claude agents, each with its own job, working only through Retcon. The wrong note was planted. The place, the people and the search are invented; every decision and reason is in the agents’ own words.'));
}
draw();

$('fix').addEventListener('click', () => {
  fixed = !fixed;
  $('scene').dataset.now = fixed ? 'now' : 'was';
  $('word').classList.toggle('fixed', fixed);
  $('fix').textContent = fixed ? 'Put the wrong word back' : 'Correct that one word';
  draw();
});
