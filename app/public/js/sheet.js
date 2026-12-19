// Printable study sheet (#/s/<upload>/<part>): lesson boards with student ink and tutor explanations.
import { h, icon, rich, skel, svg } from './dom.js';
import { strokeOpacity, strokePath } from './ink.js';
import { renderReply } from './reply.js';
import { qLabel } from './sheets.js';
import { topBar } from './top.js';
import { LONG, api, courseOf, job as jobOf, store, subscribe, titleOf } from './store.js';

export function sheetView(root, jobId, part) {
  const body = h('main', { class: 'page study' });
  let all = false, ink = null, turns = null, key = '', alive = true;
  const allBtn = h('button', { class: 'btn secondary sm', 'aria-pressed': 'false', onclick: () => { all = !all; allBtn.setAttribute('aria-pressed', String(all)); draw(); } }, 'All boards');
  const printBtn = h('button', { class: 'btn primary sm', 'aria-label': 'Print or save as PDF', onclick: () => print() }, icon('print'), h('span', {}, 'Print or save as PDF'));
  root.replaceChildren(
    topBar({ title: 'Study sheet', back: { to: `/l/${jobId}/${part}`, label: 'Back to the lesson' },
      actions: [allBtn, printBtn] }).bar,
    h('div', { class: 'scroll' }, body));
  const get = (url, empty) => api(url).catch(() => empty);
  Promise.all([get(`/api/jobs/${jobId}/lessons/${part}/ink`, {}), get(`/api/tutor/${jobId}/${part}`, { turns: [] })]).then(([i, t]) => {
    if (!alive) return;
    ink = i; turns = t.turns; draw();
  });
  if (jobOf(jobId)?.kind === 'topic' || !store.loaded) get(`/api/jobs/${jobId}/cheatsheet`, null).then((c) => {
    if (!alive) return;
    key = c?.questions?.[0]?.keySentence || ''; if (key && ink) draw();
  });

  function draw() {
    const j = jobOf(jobId), l = j?.lessons?.[part];
    if (!l || !ink) return body.replaceChildren(store.loaded && !l ? h('div', { class: 'empty' }, h('b', {}, 'Lesson not found')) : skel(200));
    const q = j.questions?.find((x) => x.id === l.qid), talk = {};
    turns.forEach((t, i) => {
      const n = Number(/^board (\d+)/.exec(t.where || '')?.[1]), reply = turns[i + 1];
      if (t.role === 'user' && n && reply?.role === 'assistant') (talk[n - 1] ||= []).push({ ask: t.text, shown: reply.shown || [] });
    });
    const boards = (l.boards || []).map((b, i) => ({ ...b, i, strokes: ink[b.id] || [], talk: talk[i] || [] })).filter((b) => all || b.strokes.length || b.talk.length);
    body.replaceChildren(
      h('section', { class: 'study-head' },
        h('div', { class: 'muted small' }, [courseOf(j)?.name || j.subject, LONG[l.explanation], new Date().toLocaleDateString()].filter(Boolean).join(' · ')),
        ...(j.kind === 'topic' ? [h('h1', {}, rich(q?.teach?.topic || titleOf(j))), key ? h('p', { class: 'q-text key' }, rich(key)) : null]
          : [h('h1', {}, qLabel(l.qid)), h('p', { class: 'q-text' }, rich(q?.text || ''))]),
        q?.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(o)))) : null),
      ...(boards.length ? boards.map(card) : [h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Write on a board or ask the tutor about it, and it appears here. “All boards” shows every board.')]));
  }

  function card(b) {
    const pic = h('div', { class: 'study-board' }, h('img', { src: `/lesson/${jobId}/${part}/board/${b.id}.jpg`, alt: `Board ${b.i + 1}`, onerror: (e) => e.target.remove() }));
    if (b.strokes.length) {
      const s = svg('svg', { viewBox: '0 0 1920 1080' });
      for (const st of b.strokes) s.append(svg('path', { d: strokePath(st), fill: st.color, 'fill-opacity': strokeOpacity(st) }));
      pic.append(s);
    }
    return h('article', { class: 'study-card' }, h('h2', {}, h('span', { class: 'qn' }, b.i + 1), b.title), pic,
      ...b.talk.map((x) => h('div', { class: 'study-talk' }, h('div', { class: 'ask' }, icon('tutor'), x.ask), h('div', { class: 'msg-body' }, ...renderReply(x.shown.filter((e) => e.type === 'text'))))));
  }

  draw();
  const off = subscribe(draw);
  return () => { alive = false; off(); };
}
