// The study sheet of a lesson (#/s/<id>), to print: the parts the student wrote on or asked about, each with its picture, their
// writing and what the tutor said.
import { loadFaces, stageOf } from '/engine/stage/player.js';
import { fullest } from '/engine/stage/timeline.mjs';
import { h, icon, rich, skel, svg } from './dom.js';
import { strokeOpacity, strokePath } from './ink.js';
import { renderReply } from './reply.js';
import { topBar } from './top.js';
import { api, courseOfLesson, friendly, lessonOf } from './store.js';

export function sheetView(root, id) {
  const body = h('main', { class: 'page study' });
  let all = false, data = null, alive = true;
  const allBtn = h('button', { class: 'btn secondary sm', 'aria-pressed': 'false', onclick: () => { all = !all; allBtn.setAttribute('aria-pressed', String(all)); draw(); } }, 'All parts');
  const printBtn = h('button', { class: 'btn primary sm', 'aria-label': 'Print or save as PDF', onclick: () => print() }, icon('print'), h('span', {}, 'Print or save as PDF'));
  root.replaceChildren(topBar({ title: 'Study sheet', back: { to: `/l/${id}`, label: 'Back to the lesson' }, actions: [allBtn, printBtn] }), h('div', { class: 'scroll' }, body));
  body.replaceChildren(skel(200));
  Promise.all([api(`/lesson/${id}/lesson.json`), api(`/api/lessons/${id}`), api(`/api/lessons/${id}/ink`).catch(() => ({})), api(`/api/agent?lesson=${id}`).catch(() => ({ items: [] }))])
    .then(async ([film, { lesson, takeaway, formulas = [] }, ink, { items }]) => { if (film.format !== 'open-stage') await loadFaces(film); if (alive) { data = { film, lesson, takeaway, formulas, ink, talk: talkOf(items, film) }; draw(); } })
    .catch((e) => { if (alive) body.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'The study sheet did not load'), friendly(e))); });

  /** What was asked and answered, under the part it was asked in ("2:31"). */
  function talkOf(items, film) {
    const talk = {};
    let at = null;
    for (const it of items) {
      const [m, s] = String(it.where || '').split(':').map(Number);
      if (it.role === 'user') { if (Number.isFinite(s)) (talk[Math.max(0, film.parts.findLastIndex((p) => m * 60 + s >= p.t - 1))] ||= []).push(at = { ask: it.text, shown: [] }); } else if (at && it.events) at.shown.push(...it.events);
    }
    return talk;
  }
  function draw() {
    const { film, takeaway, formulas, ink, talk } = data, parts = film.parts.map((p, i) => ({ ...p, i, strokes: ink[i] || [], talk: talk[i] || [] })).filter((p) => all || p.strokes.length || p.talk.length);
    body.replaceChildren(h('section', { class: 'study-head' }, h('div', { class: 'muted small' }, [courseOfLesson(lessonOf(id))?.name, new Date().toLocaleDateString()].filter(Boolean).join(' · ')), h('h1', {}, rich(film.title)),
      takeaway ? h('p', { class: 'q-text key' }, rich(takeaway)) : null, formulas.length ? h('div', { class: 'msg-body' }, formulas.map((f) => h('p', {}, rich(f)))) : null),
    ...(parts.length ? parts.map(card) : [h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Write on the lesson or ask the tutor about it, and it appears here. “All parts” shows the whole lesson.')]));
  }
  function card(p) {
    const { film } = data;
    let pic;
    if (film.format === 'open-stage') {
      pic = h('div', { class: 'study-board' }, h('img', { class: 'film', src: p.still || `/lesson/${id}/cover.jpg`, alt: p.title }));
    } else {
      const film1 = svg('svg', { class: 'film' });
      pic = h('div', { class: 'study-board' }, film1);
      stageOf(film1, film).show(fullest(film, p.i));
    }
    if (p.strokes.length) { const s = svg('svg', { class: 'ink', viewBox: '0 0 1920 1080' }); for (const st of p.strokes) s.append(svg('path', { d: strokePath(st), fill: st.color, 'fill-opacity': strokeOpacity(st) })); pic.append(s); }
    return h('article', { class: 'study-card' }, h('h2', {}, h('span', { class: 'qn' }, p.i + 1), rich(p.title)), pic,
      ...p.talk.map((x) => h('div', { class: 'study-talk' }, h('div', { class: 'ask' }, icon('tutor'), x.ask), h('div', { class: 'msg-body' }, ...renderReply(x.shown.filter((e) => e.type === 'text'))))));
  }
  return () => { alive = false; };
}
