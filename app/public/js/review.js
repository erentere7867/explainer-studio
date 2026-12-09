// The daily review (#/review): the ideas that are due, a short round of questions on them (written from each idea's own
// lesson, answers computed by code, like a quiz), the mistake named under a wrong answer, and what each answer did to
// the student's mastery. The home screen gets a card for it and a strip of strengths and ideas to practise.
import { fill, h, icon, scribble, toast } from './dom.js';
import { go } from './main.js';
import { quizCard } from './quiz.js';
import { openConceptSheet, qLabel } from './sheets.js';
import { topBar } from './top.js';
import { api, friendly, loadReviewOverview, recentLessons, titleOf } from './store.js';

const STATUS = { secure: 'Secure', learning: 'Learning', shaky: 'To practise', new: 'New' };
const TONE = { secure: 'good', learning: 'accent', shaky: 'warn', new: '' };
const load = () => loadReviewOverview(new Date().getTimezoneOffset());
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const navPath = (r) => String(r || '/').replace(/^#/, '');
let last = null; // the latest overview, so the home screen draws at once and updates when it arrives

/** "today", "tomorrow", "in 3 days", or the date. */
export function when(ms) {
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? `in ${days} days` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** A mastery meter (0–1); its value is said, not shown: it is an estimate, not a computed number. */
const meter = (p, label) => h('span', { class: 'meter', role: 'img', 'aria-label': `${label}: mastery about ${Math.round(p * 10) * 10}%` }, h('i', { style: { width: `${Math.round(p * 100)}%` } }));
/** An idea with its mastery; clicking opens its concept detail sheet. */
export function conceptChip(c) {
  const l = c.lessons?.[0];
  return h('button', { class: `mastery-chip ${c.status}`, type: 'button', title: l ? `${c.concept} · ${qLabel(l.qid)} · ${l.title}` : c.concept,
    onclick: () => openConceptSheet(c.concept) }, h('span', { class: 'name' }, c.concept), meter(c.mastery, c.concept));
}
const streakPill = (n) => (n ? h('span', { class: 'streak', title: `${plural(n, 'day')} in a row with learning in them` }, icon('sun'), h('span', {}, h('b', {}, n), '-day streak')) : null);

function readinessCard(r, counts) {
  if (!r) return null;
  const pct = Math.max(0, Math.min(100, Math.round(r.pct ?? 0)));
  const bd = r.breakdown || counts || {};
  const tone = pct >= 80 ? 'good' : pct >= 55 ? 'accent' : 'warn';
  return h('div', { class: `card readiness-card ${tone}` },
    h('div', { class: 'readiness-head' },
      h('span', { class: 'readiness-score tabular' }, `${pct}%`),
      h('div', { class: 'readiness-meta' },
        h('b', {}, 'Readiness Estimate'),
        h('span', { class: 'muted small' }, r.label)),
      h('span', { class: 'readiness-bd small muted' }, `${bd.secure ?? 0} secure · ${bd.learning ?? 0} learning · ${bd.shaky ?? 0} shaky`)),
    h('div', { class: 'meter' }, h('i', { style: { width: `${pct}%` } })));
}

function recommendedCard(rec) {
  if (!rec) return null;
  const route = navPath(rec.route || '/review');
  return h('div', { class: 'card recommended-card' },
    h('span', { class: 'rec-badge' }, icon('sparkle')),
    h('div', { class: 'rec-text' },
      h('span', { class: 'rec-eyebrow' }, 'Recommended next'),
      h('b', {}, rec.title),
      rec.subtitle ? h('span', { class: 'muted small' }, rec.subtitle) : null),
    h('button', { class: 'btn primary sm', type: 'button', onclick: () => go(route) }, rec.cta || 'Go', icon('chevron')));
}

function radarCard(list) {
  if (!list?.length) return null;
  return h('div', { class: 'card radar-strip' },
    h('div', { class: 'radar-head' },
      h('span', { class: 'radar-title' }, icon('help'), h('b', {}, 'Mistake Radar')),
      h('span', { class: 'muted small' }, 'Recurring slip themes')),
    h('div', { class: 'radar-list' }, list.slice(0, 3).map((m) => h('div', { class: 'radar-item' },
      h('div', { class: 'radar-info' },
        h('div', { class: 'radar-cat' },
          h('b', {}, m.category),
          m.count != null ? h('span', { class: 'chip warn' }, `${m.count}×`) : null),
        m.example ? h('span', { class: 'radar-ex muted small' }, m.example) : null),
      h('button', {
        class: 'btn soft sm', type: 'button',
        onclick: () => go(`/review?mistake=${encodeURIComponent(m.category)}`),
      }, 'Drill')))));
}

// ── on the home screen ──────────────────────────────────────────────────────────────────────────────────────────
/** The review card and the strengths strip; the element fills itself (and stays hidden until there is something). */
export function reviewHome({ card = true, onData = null } = {}) {
  const el = h('section', { class: 'section review-home', hidden: true });
  const draw = (d) => {
    const hasContent = Boolean(d && (d.concepts?.length || d.recommendedNext || d.mistakeRadar?.length || d.readiness));
    el.hidden = !hasContent;
    if (el.hidden) return;
    const due = d.due?.length || 0;
    const concepts = d.concepts || [];
    const strong = concepts.filter((c) => c.status === 'secure').sort((a, b) => b.mastery - a.mastery).slice(0, 6);
    const weak = concepts.filter((c) => c.status === 'shaky' || c.status === 'learning').sort((a, b) => a.mastery - b.mastery).slice(0, 6);
    fill(el,
      readinessCard(d.readiness, d.counts),
      recommendedCard(d.recommendedNext),
      card && concepts.length ? h('button', { class: `review-card ${due ? 'due' : ''}`, type: 'button', onclick: () => go('/review') },
        h('span', { class: 'badge' }, icon('replay'), due ? h('b', {}, due) : null),
        h('span', { class: 'text' }, h('b', {}, due ? `Review · ${plural(due, 'idea')} due` : 'Review'),
          h('span', { class: 'sub' }, due ? d.due.slice(0, 3).map((c) => c.concept).join(' · ') + (due > 3 ? ' …' : '')
            : d.next ? `All caught up. Next review ${when(d.next)}.` : 'All caught up.')),
        streakPill(d.streak),
        due ? h('span', { class: 'btn primary sm go' }, 'Start') : icon('chevron')) : null,
      radarCard(d.mistakeRadar),
      strong.length || weak.length ? h('div', { class: 'mastery-strip' },
        strong.length ? h('div', { class: 'row' }, h('span', { class: 'label' }, 'Strengths'), h('div', { class: 'chips-row' }, strong.map(conceptChip))) : null,
        weak.length ? h('div', { class: 'row' }, h('span', { class: 'label' }, 'To practise'), h('div', { class: 'chips-row' }, weak.map(conceptChip))) : null) : null);
  };
  const show = (d) => { draw(d); onData?.(d); };
  show(last);
  load().then((d) => { last = d; show(d); }).catch(() => {});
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

export function reviewView(root, params) {
  // One idea to drill, or a course's due ideas (several `concept`, named by `label`).
  const concepts = params?.getAll?.('concept').filter(Boolean) || [];
  const concept = concepts.length ? params.get('label') || concepts.join(', ') : '';
  const mistake = params?.get?.('mistake') || '';
  const targeted = Boolean(concept || mistake);
  const drillLabel = concept || mistake;

  const body = h('main', { class: 'page review-page' });
  root.replaceChildren(topBar({ title: targeted ? `Practising: ${drillLabel}` : 'Review', back: targeted ? { to: '/review', label: 'Review' } : null }).bar, h('div', { class: 'scroll' }, body));
  let alive = true;
  fill(body, h('div', { class: 'card review-intro' },
    targeted ? h('div', { class: 'head' }, h('h1', {}, `Drilling: ${drillLabel}`),
      h('button', { class: 'btn quiet sm', type: 'button', onclick: () => go('/') }, icon('left'), 'Back')) : null,
    h('div', { class: 'skeleton', style: { height: '120px', borderRadius: 'var(--r-md)' } })));

  function intro(d) {
    const due = d.due.length, practise = !due;
    const resume = recentLessons().find((x) => x.lesson.status === 'done' && !x.lesson.resume?.done) || recentLessons().find((x) => x.lesson.status === 'done');
    const err = h('p', { class: 'error small', role: 'alert', hidden: true });
    const startBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => start(practise, startBtn, err) }, icon('play'), h('span', {}, practise ? 'Practise anyway' : 'Start review'));
    fill(body, h('div', { class: 'card review-intro' },
      h('div', { class: 'head' }, h('h1', {}, due ? `${plural(due, 'idea')} to review` : 'Nothing due today'), streakPill(d.streak)),
      h('p', { class: 'muted' }, due ? 'A few questions on what you studied, new numbers each time. A wrong answer tells you which slip it comes from.'
        : d.next ? `Your next review is ${when(d.next)}. You can practise the ideas you are least sure of now.` : 'Finish a lesson and its ideas come back here the next day.'),
      due ? h('ul', { class: 'due-list' }, d.due.map((c) => h('li', {}, conceptChip(c),
        c.lessons[0] ? h('span', { class: 'from' }, `from ${qLabel(c.lessons[0].qid)} · ${c.lessons[0].title}`) : null))) : null,
      !d.counts.concepts ? null : h('div', { class: 'counts muted small' }, [plural(d.counts.concepts, 'idea'), d.counts.secure && `${d.counts.secure} secure`, d.counts.shaky && `${d.counts.shaky} to practise`].filter(Boolean).join(' · ')),
      d.counts.concepts ? h('div', { class: 'go' }, err, startBtn) : null,
      // Nothing to review yet, or nothing today: the way on is a lesson.
      due ? null : h('div', { class: 'review-next' },
        resume ? h('button', { class: 'agent-card', type: 'button', onclick: () => go(`/l/${resume.job.id}/${resume.part}`) }, h('span', { class: 'glyph' }, icon('play')),
          h('span', { class: 'what' }, h('b', {}, 'Continue your last lesson'), h('small', {}, titleOf(resume.job))), icon('chevron')) : null,
        h('button', { class: 'agent-card', type: 'button', onclick: () => go('/') }, h('span', { class: 'glyph' }, icon('sparkle')),
          h('span', { class: 'what' }, h('b', {}, 'Start a new lesson'), h('small', {}, 'Name a topic and be taught it in a few minutes')), icon('chevron')))));
  }

  /** A round: the one written ahead opens at once; otherwise it is written now (a few seconds). */
  async function start(practice, btn = null, err = null) {
    if (btn) {
      btn.disabled = true;
      btn.lastChild.textContent = 'Writing your questions…';
    }
    const payload = targeted
      ? { practice: true, ...(concepts.length && { focus: concepts }), ...(mistake && { mistakeCategory: mistake }) }
      : { practice };
    let r;
    try { r = await post('/api/review/round', payload); } catch (e) {
      if (btn) {
        btn.disabled = false;
        btn.lastChild.textContent = 'Try again';
      }
      if (err) { err.textContent = friendly(e); err.hidden = false; }
      else if (targeted) {
        fill(body, h('div', { class: 'card review-intro' },
          h('div', { class: 'head' }, h('h1', {}, `Drilling: ${drillLabel}`),
            h('button', { class: 'btn quiet sm', type: 'button', onclick: () => go('/') }, icon('left'), 'Home')),
          h('p', { class: 'error' }, friendly(e)),
          h('div', { class: 'go' },
            h('button', { class: 'btn secondary', type: 'button', onclick: () => go('/') }, 'Back to home'),
            h('button', { class: 'btn primary', type: 'button', onclick: () => start(true) }, 'Try again'))));
      } else toast(friendly(e));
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
    fill(body,
      h('div', { class: 'review-head' },
        h('div', { class: 'review-head-row' },
          h('h1', {}, targeted ? `Drilling: ${drillLabel}` : practice ? 'Practice' : 'Review'),
          r.fromBank ? h('span', { class: 'badge-instant' }, icon('sparkle'), 'Instant · Verified') : null,
          targeted ? h('button', { class: 'btn quiet sm', type: 'button', onclick: () => go('/') }, icon('left'), 'Home') : null),
        h('p', { class: 'muted' }, `${plural(r.questions.length, 'question')} on ${r.concepts.join(', ')}. Two tries each.`)),
      list);
  }

  if (targeted) start(true);
  else load().then((d) => { if (alive) { last = d; intro(d); } }).catch((e) => alive && fill(body, h('div', { class: 'empty' }, h('b', {}, 'Could not load your review'), friendly(e))));
  return () => { alive = false; };
}

