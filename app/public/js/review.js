// The daily review (#/review): the ideas that are due, a short round of questions on them (written from each idea's own
// lesson, answers computed by code, like a quiz), the mistake named under a wrong answer, and what each answer did to
// the student's mastery. The home screen gets a card for it and a strip of strengths and ideas to practise.
import { fill, h, icon, scribble, toast } from './dom.js';
import { go } from './main.js';
import { quizCard } from './quiz.js';
import { qLabel } from './sheets.js';
import { api, friendly } from './store.js';

const STATUS = { secure: 'Secure', learning: 'Learning', shaky: 'To practise', new: 'New' };
const TONE = { secure: 'good', learning: 'accent', shaky: 'warn', new: '' };
const load = () => api(`/api/review?tz=${new Date().getTimezoneOffset()}`);
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
let last = null; // the latest overview, so the home screen draws at once and updates when it arrives

/** "today", "tomorrow", "in 3 days", or the date. */
function when(ms) {
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? `in ${days} days` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** A mastery meter (0–1); its value is said, not shown: it is an estimate, not a computed number. */
const meter = (p, label) => h('span', { class: 'meter', role: 'img', 'aria-label': `${label}: mastery about ${Math.round(p * 10) * 10}%` }, h('i', { style: { width: `${Math.round(p * 100)}%` } }));
/** An idea with its mastery; it opens the lesson that taught it. */
function conceptChip(c) {
  const l = c.lessons?.[0];
  return h('button', { class: `mastery-chip ${c.status}`, type: 'button', title: l ? `${qLabel(l.qid)} · ${l.title}` : '', disabled: !l,
    onclick: () => l && go(`/l/${l.job}/${l.part}`) }, h('span', { class: 'name' }, c.concept), meter(c.mastery, c.concept));
}
const streakPill = (n) => (n ? h('span', { class: 'streak', title: `${plural(n, 'day')} in a row with learning in them` }, icon('sun'), h('span', {}, h('b', {}, n), '-day streak')) : null);

// ── on the home screen ──────────────────────────────────────────────────────────────────────────────────────────
/** The review card and the strengths strip; the element fills itself (and stays hidden until there is something). */
export function reviewHome() {
  const el = h('section', { class: 'section review-home', hidden: true });
  const draw = (d) => {
    el.hidden = !d?.concepts.length;
    if (el.hidden) return;
    const due = d.due.length;
    const strong = d.concepts.filter((c) => c.status === 'secure').sort((a, b) => b.mastery - a.mastery).slice(0, 6);
    const weak = d.concepts.filter((c) => c.status === 'shaky' || c.status === 'learning').sort((a, b) => a.mastery - b.mastery).slice(0, 6);
    fill(el,
      h('button', { class: `review-card ${due ? 'due' : ''}`, type: 'button', onclick: () => go('/review') },
        h('span', { class: 'badge' }, icon('replay'), due ? h('b', {}, due) : null),
        h('span', { class: 'text' }, h('b', {}, due ? `Review · ${plural(due, 'idea')} due` : 'Review'),
          h('span', { class: 'sub' }, due ? d.due.slice(0, 3).map((c) => c.concept).join(' · ') + (due > 3 ? ' …' : '')
            : d.next ? `All caught up. Next review ${when(d.next)}.` : 'All caught up.')),
        streakPill(d.streak),
        due ? h('span', { class: 'btn primary sm go' }, 'Start') : icon('chevron')),
      strong.length || weak.length ? h('div', { class: 'mastery-strip' },
        strong.length ? h('div', { class: 'row' }, h('span', { class: 'label' }, 'Strengths'), h('div', { class: 'chips-row' }, strong.map(conceptChip))) : null,
        weak.length ? h('div', { class: 'row' }, h('span', { class: 'label' }, 'To practise'), h('div', { class: 'chips-row' }, weak.map(conceptChip))) : null) : null);
  };
  draw(last);
  load().then((d) => { last = d; draw(d); }).catch(() => {});
  return el;
}

// ── the review itself ───────────────────────────────────────────────────────────────────────────────────────────
/** What an answer did: the idea, its mastery moving from before to after, and where it stands now. */
function moved(m) {
  const bar = h('i', { style: { width: `${Math.round((m.before ?? m.after) * 100)}%` } });
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${Math.round(m.after * 100)}%`; })); // it moves
  const up = m.before == null || m.after >= m.before;
  return h('div', { class: `mastery-move ${m.status}` },
    h('span', { class: 'name' }, m.concept),
    h('span', { class: 'meter', role: 'img', 'aria-label': `mastery ${up ? 'up' : 'down'}, now about ${Math.round(m.after * 10) * 10}%` }, bar),
    h('span', { class: `trend ${up ? 'up' : 'down'}` }, up ? 'Mastery up' : 'Mastery down'),
    h('span', { class: `chip ${TONE[m.status]}` }, STATUS[m.status]),
    m.due ? h('span', { class: 'muted small' }, `Back ${when(m.due)}`) : null);
}

export function reviewView(root) {
  const body = h('main', { class: 'page review-page' });
  root.replaceChildren(
    h('header', { class: 'topbar' }, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Home', onclick: () => go('/') }, icon('left')),
      h('div', { class: 'title' }, h('div', { class: 'stack' }, h('b', {}, 'Daily review'), h('span', { class: 'sub' }, 'Answers computed by code')))),
    h('div', { class: 'scroll' }, body));
  let alive = true;
  fill(body, h('div', { class: 'card review-intro' }, h('div', { class: 'skeleton', style: { height: '120px', borderRadius: 'var(--r-md)' } })));

  function intro(d) {
    const due = d.due.length, practise = !due;
    const err = h('p', { class: 'error small', role: 'alert', hidden: true });
    const startBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => start(practise, startBtn, err) }, icon('play'), h('span', {}, practise ? 'Practise anyway' : 'Start review'));
    fill(body, h('div', { class: 'card review-intro' },
      h('div', { class: 'head' }, h('h1', {}, due ? `${plural(due, 'idea')} to review` : 'Nothing due today'), streakPill(d.streak)),
      h('p', { class: 'muted' }, due ? 'A few questions on what you studied, new numbers each time. A wrong answer tells you which slip it comes from.'
        : d.next ? `Your next review is ${when(d.next)}. You can practise the ideas you are least sure of now.` : 'Finish a lesson and its ideas come back here the next day.'),
      due ? h('ul', { class: 'due-list' }, d.due.map((c) => h('li', {}, conceptChip(c),
        c.lessons[0] ? h('span', { class: 'from' }, `from ${qLabel(c.lessons[0].qid)} · ${c.lessons[0].title}`) : null))) : null,
      h('div', { class: 'counts muted small' }, [plural(d.counts.concepts, 'idea'), d.counts.secure && `${d.counts.secure} secure`, d.counts.shaky && `${d.counts.shaky} to practise`].filter(Boolean).join(' · ')),
      d.counts.concepts ? h('div', { class: 'go' }, err, startBtn) : null));
  }

  /** A round: the one written ahead opens at once; otherwise it is written now (a few seconds). */
  async function start(practice, btn, err = null) {
    btn.disabled = true;
    btn.lastChild.textContent = 'Writing your questions…';
    let r;
    try { r = await post('/api/review/round', { practice }); } catch (e) {
      btn.disabled = false;
      btn.lastChild.textContent = 'Try again';
      if (err) { err.textContent = friendly(e); err.hidden = false; } else toast(friendly(e));
      return;
    }
    if (!alive) return;
    const list = h('div', { class: 'review-cards' });
    let left = r.questions.length, right = 0;
    const finished = async (v, card) => {
      (v.mastery || []).forEach((m) => card.append(moved(m)));
      right += v.correct ? 1 : 0;
      if (--left) return;
      const d = await load().catch(() => null);
      if (!alive) return;
      last = d || last;
      const all = right === r.questions.length;
      list.append(h('div', { class: `card review-end ${all ? 'all' : ''}` },
        h('b', { class: 'score' }, h('span', {}, `${right} of ${r.questions.length} right`), all ? scribble('ring') : null),
        h('p', { class: 'muted' }, d?.next ? `Done for now. Your next review is ${when(d.next)}.` : 'Done for now.'),
        h('div', { class: 'go' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => go('/') }, 'Home'),
          h('button', { class: 'btn secondary', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; start(true, e.currentTarget); } }, icon('quiz'), h('span', {}, 'More practice')))));
      list.lastChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    r.questions.forEach((q, i) => list.append(quizCard({ q, label: `Question ${i + 1} of ${r.questions.length} · ${q.concepts.join(', ')}`, onDone: finished,
      answer: (reply, reveal) => post('/api/review/answer', { round: r.round, id: q.id, reply, reveal }) })));
    fill(body, h('div', { class: 'review-head' }, h('h1', {}, practice ? 'Practice' : 'Review'),
      h('p', { class: 'muted' }, `${plural(r.questions.length, 'question')} on ${r.concepts.join(', ')}. Two tries each.`)), list);
  }

  load().then((d) => { if (alive) { last = d; intro(d); } }).catch((e) => alive && fill(body, h('div', { class: 'empty' }, h('b', {}, 'Could not load your review'), friendly(e))));
  return () => { alive = false; };
}

