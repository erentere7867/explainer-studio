// The study sheet: every board the student wrote on or asked about, as the finished board with their ink on it, and
// the tutor's explanations for that board underneath. Printed (or saved as PDF from the print dialog) one or two
// boards to a page.
import { strokePath } from './board.js';
import { h, icon, rich } from './dom.js';
import { go } from './main.js';
import { qLabel } from './sheets.js';
import { LONG, job as jobOf, store, subscribe } from './store.js';
import { renderReply } from './tutor.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };

export function sheetView(root, jobId, part) {
  const body = h('main', { class: 'page sheet-page' });
  let all = false;
  root.replaceChildren(
    h('header', { class: 'topbar no-print' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back to the lesson', onclick: () => go(`/l/${jobId}/${part}`) }, icon('left')),
      h('div', { class: 'title' }, h('b', {}, 'Study sheet')),
      h('button', { class: 'btn secondary sm', type: 'button', onclick: () => { all = !all; draw(); } }, 'All boards'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => print() }, icon('print'), 'Print or save as PDF')),
    h('div', { class: 'scroll' }, body));
  let ink = null, turns = null;
  Promise.all([fetch(`/api/jobs/${jobId}/lessons/${part}/ink`).then((r) => (r.ok ? r.json() : {})),
    fetch(`/api/tutor/${jobId}/${part}`).then((r) => (r.ok ? r.json() : { turns: [] }))])
    .catch(() => [{}, { turns: [] }]).then(([i, t]) => { ink = i; turns = t.turns; draw(); });

  function draw() {
    const j = jobOf(jobId), l = j?.lessons?.[part];
    if (!l || !ink) { body.replaceChildren(store.loaded && !l ? h('div', { class: 'empty' }, 'Lesson not found') : h('div', { class: 'skeleton', style: { height: '200px' } })); return; }
    const q = j.questions?.find((x) => x.id === l.qid);
    // The tutor's replies, by the board the student was on when asking.
    const byBoard = {};
    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      if (t.role !== 'user') continue;
      const n = Number(/^board (\d+)/.exec(t.where || '')?.[1]);
      const reply = turns[i + 1]?.role === 'assistant' ? turns[i + 1] : null;
      if (n && reply) (byBoard[n - 1] ||= []).push({ ask: t.text, reply });
    }
    const boards = (l.boards || []).map((b, i) => ({ ...b, i, strokes: ink[b.id] || [], talk: byBoard[i] || [] }))
      .filter((b) => all || b.strokes.length || b.talk.length);
    body.replaceChildren(
      h('section', { class: 'study-head' },
        h('div', { class: 'muted small' }, `${j.subject || 'Study sheet'} · ${LONG[l.explanation] || ''} · ${new Date().toLocaleDateString()}`),
        h('h1', {}, `${qLabel(l.qid)}`),
        h('p', { class: 'q-text' }, rich(q?.text || '')),
        q?.options?.length ? h('div', { class: 'q-opts' }, q.options.map((o, i) => h('span', {}, h('b', {}, 'ABCDEFGH'[i]), rich(o)))) : null),
      ...(boards.length ? boards.map(card) : [h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'),
        'Write on a board or ask the tutor about it, and it appears here. "All boards" shows every board.')]));
  }
  function card(b) {
    const pic = h('div', { class: 'sheet-board' }, h('img', { src: `/lesson/${jobId}/${part}/board/${b.id}.jpg`, alt: `Board ${b.i + 1}` }));
    if (b.strokes.length) {
      const s = svg('svg', { viewBox: '0 0 1920 1080' });
      for (const st of b.strokes) s.append(svg('path', { d: strokePath(st), fill: st.color, 'fill-opacity': st.tool === 'hl' ? 0.32 : 0.95 }));
      pic.append(s);
    }
    return h('article', { class: 'sheet-card' },
      h('h2', {}, h('span', { class: 'qn' }, b.i + 1), b.title),
      pic,
      ...b.talk.map((x) => h('div', { class: 'sheet-talk' }, h('div', { class: 'ask' }, icon('tutor'), x.ask),
        h('div', { class: 'msg-body' }, ...renderReply(x.reply.shown?.filter((e) => e.type === 'text') || [{ text: x.reply.text.replace(/<[^>]*>/g, '') }])))));
  }
  draw();
  return subscribe(draw);
}
