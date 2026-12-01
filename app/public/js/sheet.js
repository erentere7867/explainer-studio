// The study sheet: the boards the student wrote on or asked about, each as the finished board with their ink on it
// and the tutor's explanations underneath. Printed, or saved as a PDF from the print dialog (on an iPad: Share →
// Print → pinch out), with each board kept on one page.
import { h, icon, rich } from './dom.js';
import { strokeOpacity, strokePath } from './ink.js';
import { go } from './main.js';
import { qLabel } from './sheets.js';
import { LONG, job as jobOf, store, subscribe } from './store.js';
import { renderReply } from './tutor.js';

const NS = 'http://www.w3.org/2000/svg';

export function sheetView(root, jobId, part) {
  const body = h('main', { class: 'page study' });
  let all = false, ink = null, turns = null;
  const allBtn = h('button', { class: 'btn secondary sm', type: 'button', 'aria-pressed': 'false', onclick: () => { all = !all; allBtn.setAttribute('aria-pressed', String(all)); draw(); } }, 'All boards');
  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back to the lesson', onclick: () => go(`/l/${jobId}/${part}`) }, icon('left')),
      h('div', { class: 'title' }, h('b', {}, 'Study sheet')),
      allBtn,
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => print() }, icon('print'), 'Print or save as PDF')),
    h('div', { class: 'scroll' }, body));
  const get = (url, empty) => fetch(url).then((r) => (r.ok ? r.json() : empty)).catch(() => empty);
  Promise.all([get(`/api/jobs/${jobId}/lessons/${part}/ink`, {}), get(`/api/tutor/${jobId}/${part}`, { turns: [] })])
    .then(([i, t]) => { ink = i; turns = t.turns; draw(); });

  function draw() {
    const j = jobOf(jobId), l = j?.lessons?.[part];
    if (!l || !ink) {
      body.replaceChildren(store.loaded && !l ? h('div', { class: 'empty' }, h('b', {}, 'Lesson not found')) : h('div', { class: 'skeleton', style: { height: '200px' } }));
      return;
    }
    const q = j.questions?.find((x) => x.id === l.qid);
    // The tutor's answers, by the board the student was on when asking.
    const talk = {};
    turns.forEach((t, i) => {
      const n = Number(/^board (\d+)/.exec(t.where || '')?.[1]), reply = turns[i + 1];
      if (t.role === 'user' && n && reply?.role === 'assistant') (talk[n - 1] ||= []).push({ ask: t.text, about: t.about, shown: reply.shown || [] });
    });
    const boards = (l.boards || []).map((b, i) => ({ ...b, i, strokes: ink[b.id] || [], talk: talk[i] || [] }))
      .filter((b) => all || b.strokes.length || b.talk.length);
    body.replaceChildren(
      h('section', { class: 'study-head' },
        h('div', { class: 'muted small' }, [j.subject, LONG[l.explanation], new Date().toLocaleDateString()].filter(Boolean).join(' · ')),
        h('h1', {}, qLabel(l.qid)),
        h('p', { class: 'q-text' }, rich(q?.text || '')),
        q?.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(o)))) : null),
      ...(boards.length ? boards.map(card) : [h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'),
        'Write on a board or ask the tutor about it, and it appears here. “All boards” shows every board.')]));
  }

  function card(b) {
    const pic = h('div', { class: 'study-board' }, h('img', { src: `/lesson/${jobId}/${part}/board/${b.id}.jpg`, alt: `Board ${b.i + 1}`, onerror: (e) => e.target.remove() }));
    if (b.strokes.length) {
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 1920 1080');
      for (const s of b.strokes) {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', strokePath(s)); p.setAttribute('fill', s.color); p.setAttribute('fill-opacity', strokeOpacity(s));
        svg.append(p);
      }
      pic.append(svg);
    }
    return h('article', { class: 'study-card' },
      h('h2', {}, h('span', { class: 'qn' }, b.i + 1), b.title),
      pic,
      ...b.talk.map((x) => h('div', { class: 'study-talk' },
        h('div', { class: 'ask' }, icon('tutor'), x.ask),
        h('div', { class: 'msg-body' }, ...renderReply(x.shown.filter((e) => e.type === 'text'))))));
  }

  draw();
  return subscribe(draw);
}
