// The owner's developer tools, behind the account sheet, and the way back from looking at the app as a new student.
import { fill, h, icon, item, skel, toast } from './dom.js';
import { go } from './main.js';
import { sheet, toggleRow } from './sheets.js';
import { api, apiJson, friendly } from './store.js';

const leaveTo = async (path) => { try { await apiJson(`/api/dev/${path}`, 'POST', {}); location.replace('/'); } catch (e) { toast(friendly(e)); } };
export const comeBack = () => leaveTo('back');

let slow = 0;
/** Every animation at a quarter of its speed, to look at it closely. */
function slowMotion(on) {
  cancelAnimationFrame(slow); slow = 0;
  if (!on) return;
  const tick = () => { for (const a of document.getAnimations()) if (a.playbackRate === 1) a.playbackRate = 0.25; slow = requestAnimationFrame(tick); };
  tick();
}

const cost = (m) => h('details', { class: 'dev-disclosure' }, h('summary', {}, `What the AI cost in 30 days: $${m.usd.toFixed(2)}`), h('div', { class: 'dev-metrics' },
  h('div', {}, `${m.lessons.made} lessons made${m.lessons.usd == null ? '' : `, usually $${m.lessons.usd.toFixed(3)} and ${Math.round(m.lessons.took)} min each`}.`),
  h('div', {}, m.stages.map((s) => h('div', { class: 'dev-stage-row' }, h('span', { class: 'mono' }, s.kind), h('span', { class: 'muted tabular' }, `${s.calls} calls, ${s.cachedPct}% cached, ${(s.ms / 1000).toFixed(1)} s`), h('b', { class: 'mono' }, `$${s.usd.toFixed(4)}`))))));

export function openDevTools() {
  const box = h('div', { class: 'list' }, skel(240)), link = (title, sub, onclick) => item({ title, sub, end: icon('chevron'), onclick });
  const close = sheet({ title: 'Developer tools', body: box });
  api('/api/dev').then(({ ahead, metrics }) => fill(box,
    link('Start the onboarding again', 'On your own account. Nothing is deleted.', () => { close(); go('/welcome'); }),
    link('Be a new student', 'A fresh account, from the first screen on. It is deleted when you come back, from its account menu.', () => leaveTo('student')),
    toggleRow('Make lessons and questions ahead', 'The next three lessons of every plan, about $0.21 each, and practice questions for a lesson that is opened, about $0.003. Off: they are made when someone needs them.', ahead, (on) => apiJson('/api/dev', 'PATCH', { ahead: on }).catch((e) => toast(friendly(e)))),
    toggleRow('Slow motion', 'Every animation at a quarter of its speed, until you reload.', Boolean(slow), slowMotion),
    cost(metrics))).catch((e) => fill(box, h('p', { class: 'error' }, friendly(e))));
}
