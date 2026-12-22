// Practice (#/practice): what needs a few minutes now, any topic by name, and a timed mock exam with a report. A link with
// ideas, a course, a lesson's upload or a topic goes straight to its questions.
import { fill, fmt, h, icon, plural, scribble, skel, toast } from './dom.js';
import { go } from './main.js';
import { countdown, ideaChip, learnButton, nextExam, practicePath } from './plan.js';
import { answerIn, choices, playRound } from './quiz.js';
import { slipText } from './judge.js';
import { inlineReply, renderReply } from './reply.js';
import { openIdea } from './sheets.js';
import { COUNTED, apiJson, friendly, ideaOf, loadMemory, loadStudy, store, streamJson, subscribe, titleOf } from './store.js';
import { topBar } from './top.js';

const back = () => h('button', { class: 'btn quiet sm', onclick: () => go('/practice') }, icon('left'), 'All practice');

export function practiceView(root, params) {
  const get = (k) => params.get(k) || '', ideas = get('ideas').split(',').filter(Boolean), want = { ideas, topic: get('topic'), course: get('course'), mode: get('mode') || 'practice', count: Number(get('count')) || 0, minutes: Number(get('minutes')) || 0, title: get('title') };
  const body = h('main', { class: 'page review-page' }), top = topBar({ title: 'Practice', back: { to: '/study', label: 'Study' } }), scroll = h('div', { class: 'scroll' }, body);
  let alive = true, timer = 0, off = () => {};
  root.replaceChildren(top.bar, scroll);
  const course = () => store.memory?.courses.find((c) => c.id === want.course);

  // ── The hub ─────────────────────────────────────────────────────────────────────────────────
  function hub() {
    const s = store.study;
    top.sync();
    if (!s) return fill(body, skel(140), skel(220));
    const now = s.days[0].steps.find((x) => x.kind === 'review') || s.days[0].steps.find((x) => x.kind === 'practice'), known = s.ideas.filter((x) => x.status !== 'new'), exam = nextExam();
    const words = h('input', { class: 'input', placeholder: 'Any topic: buffer pH, integration by parts…', 'aria-label': 'Topic to practise', maxlength: 120 });
    const examCourse = exam?.course.covers.length ? exam.course : store.memory?.courses.find((c) => c.covers.length);
    fill(body,
      h('section', { class: 'card review-intro' },
        h('h1', {}, now?.kind === 'review' ? `${plural(now.ideas.length, 'idea')} to review` : now ? now.title : known.length ? 'Nothing is due today' : 'Practise what you learn'),
        h('p', { class: 'muted' }, now?.kind === 'review' ? `${now.ideas.map((id) => ideaOf(id)?.name).join(', ')}: a few minutes now keeps what took hours to learn.` : now ? `${now.why[0].toUpperCase()}${now.why.slice(1)}. New questions every time, and you see exactly where you went wrong.` : 'New questions every time, and you see exactly where you went wrong.'),
        h('div', { class: 'go' }, now ? h('button', { class: 'btn primary', onclick: () => go(practicePath({ ideas: now.ideas, mode: now.kind === 'review' ? 'review' : 'practice', title: now.kind === 'review' ? 'Review' : '' })) }, icon('play'), `Start (${now.minutes} min)`)
          : known.length ? h('button', { class: 'btn primary', onclick: () => go(practicePath({ ideas: known.sort((a, b) => a.mastery - b.mastery).slice(0, 4).map((x) => x.id) })) }, icon('play'), 'Practise the weakest') : null)),
      h('form', { class: 'practice-any', onsubmit: (e) => { e.preventDefault(); if (words.value.trim()) go(practicePath({ topic: words.value.trim() })); } }, words, h('button', { class: 'btn secondary', type: 'submit' }, 'Practise it')),
      examCourse ? h('button', { class: 'agent-card', onclick: () => go(practicePath({ mode: 'exam', course: examCourse.id })) }, h('span', { class: 'glyph' }, icon('clock')),
        h('span', { class: 'what' }, h('b', {}, `Mock exam: ${examCourse.name}`), h('small', {}, exam?.course === examCourse ? `The real one is ${countdown(exam.days)}` : 'Timed, no hints, then your score and gaps')), icon('chevron')) : null,
      s.slips.length ? h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Slips you keep making')), slipList(s.slips)) : null,
      known.length ? h('section', { class: 'section' }, h('div', { class: 'section-head wrap' }, h('h2', {}, 'What you know'), h('span', { class: 'muted small' }, ['weak', 'learning', 'fading', 'secure'].map((k) => [known.filter((x) => x.status === k).length, COUNTED[k]]).filter(([n]) => n).map(([n, k]) => `${n} ${k}`).join(', '))),
        h('div', { class: 'concepts' }, known.sort((a, b) => a.mastery - b.mastery).map((x) => ideaChip(x, () => openIdea(x.id))))) : null);
  }

  // ── A round ─────────────────────────────────────────────────────────────────────────────────
  function round() {
    const name = want.title || (ideas.length === 1 && ideaOf(ideas[0])?.name) || want.topic || course()?.name || 'Practice', cards = h('div', { class: 'review-cards' });
    fill(body, h('div', { class: 'review-head' }, h('div', { class: 'review-head-row' }, h('h1', {}, name), back())), cards);
    playRound({ into: cards, alive: () => alive, body: want, offers: (q) => [learnButton(q.idea, ideaOf(q.idea)?.name || 'this', want.course || null)],
      onEnd: ({ right, of, missed }) => {
        if (!alive) return;
        const end = h('div', { class: `card review-end ${right === of ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${of} right`), right === of ? scribble('ring') : null),
          h('p', { class: 'muted' }, missed.length ? 'A lesson on what went wrong usually pays more than another round.' : 'These come back in a few days, just before you would forget them.'),
          h('div', { class: 'go' }, missed.length ? learnButton(missed[0], ideaOf(missed[0])?.name || 'this', want.course || null, 'btn primary') : null, h('button', { class: 'btn secondary', onclick: round }, icon('quiz'), 'Another round'), h('button', { class: 'btn quiet', onclick: () => go('/') }, 'Done')));
        cards.append(end);
        end.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } });
  }

  // ── A mock exam ─────────────────────────────────────────────────────────────────────────────
  function examSetup() {
    const courses = (store.memory?.courses || []).filter((c) => c.covers.length);
    let count = want.count || 6;
    want.course ||= courses[0]?.id || '';
    // A past exam says how long a question takes there; the new ones are written like it.
    const real = () => store.jobs.find((j) => j.courseId === want.course && j.paper), each = () => { const x = real(); return x?.paper.minutes ? Math.max(2, Math.round(x.paper.minutes / x.questions.length)) : 3; };
    const like = h('p', { class: 'muted small' }), seg = h('div', { class: 'seg' }), draw = () => {
      fill(seg, [4, 6, 10].map((n) => h('button', { 'aria-pressed': String(count === n), onclick: () => { count = n; draw(); } }, `${n} questions, ${n * each()} min`)));
      fill(like, real() ? `Written like ${titleOf(real())}.` : ['Have a past exam? ', h('button', { class: 'linkish', onclick: () => go(`/c/${want.course}`) }, 'Send it'), ' and this one is written like it.']);
    };
    draw();
    const pick = h('select', { class: 'input', onchange: () => { want.course = pick.value; draw(); } }, courses.map((c) => h('option', { value: c.id, selected: c.id === want.course }, c.name)));
    const start = h('button', { class: 'btn primary', onclick: async () => {
      start.disabled = true; start.lastChild.textContent = 'Creating your exam…';
      let made = null, problem = '';
      try { await streamJson('/api/practice', { ...want, mode: 'exam', count, minutes: want.minutes || count * each() }, (e) => { if (e.type === 'done') made = e; if (e.type === 'error') problem = e.error; }); } catch (e) { problem = friendly(e); }
      if (!alive) return;
      if (made) exam(made); else { toast(problem || 'The exam could not be made just now.'); start.disabled = false; start.lastChild.textContent = 'Start the exam'; }
    } }, icon('play'), h('span', {}, 'Start the exam'));
    const ready = ideas.length || courses.length;
    fill(body, h('section', { class: 'card review-intro' }, h('div', { class: 'review-head-row' }, h('h1', {}, 'Mock exam'), back()),
      h('p', { class: 'muted' }, ready ? 'Like the real one: a clock, no hints, and nothing marked until you hand in. Then your score, and what to do about each gap.' : 'A mock exam needs to know what the course covers. Add its topics on the course page, or ask your tutor to.'),
      ready ? h('div', { class: 'setup-grid' }, ideas.length || courses.length < 2 ? null : h('label', { class: 'field' }, h('span', {}, 'Course'), pick), h('div', { class: 'field' }, h('span', {}, 'Length'), seg)) : null, courses.length ? like : null,
      h('div', { class: 'go' }, ready ? start : h('button', { class: 'btn primary', onclick: () => go('/courses') }, 'Open your courses'))));
  }

  function exam(r) {
    const answers = {}, t0 = Date.now(), clock = h('span', { class: 'exam-timer mono' }), done = h('span', { class: 'muted small tabular' });
    const count = () => { done.textContent = `${r.questions.filter((q) => answers[q.id]?.trim()).length} of ${r.questions.length} answered`; };
    let handed = false;
    const handIn = async () => {
      if (handed) return;
      handed = true; clearInterval(timer);
      try { const report = await apiJson('/api/practice/hand-in', 'POST', { round: r.id, answers, seconds: (Date.now() - t0) / 1000 }); await loadStudy({ force: true }).catch(() => {}); if (alive) showReport(report); }
      catch (e) { handed = false; toast(friendly(e)); }
    };
    const tick = () => { const left = Math.max(0, r.seconds - Math.floor((Date.now() - t0) / 1000)); clock.textContent = fmt(left); clock.className = `exam-timer mono${left <= 30 ? ' bad' : left <= 120 ? ' warn' : ''}`; if (!left) { toast('Time is up.'); handIn(); } };
    timer = setInterval(tick, 1000);
    tick(); count();
    fill(body, h('div', { class: 'exam-bar card' }, h('div', { class: 'exam-bar-left' }, h('b', {}, r.title), done), h('div', { class: 'exam-bar-right' }, clock, h('button', { class: 'btn primary sm', onclick: handIn }, 'Hand in'))),
      h('div', { class: 'review-cards' }, r.questions.map((q, i) => {
        const opts = choices(q, (letter, k) => { answers[q.id] = letter; opts.forEach((b, j) => b.classList.toggle('selected', j === k)); count(); });
        return h('article', { class: 'quiz-card' }, h('div', { class: 'quiz-n' }, `Question ${i + 1}`), h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
          opts.length ? h('div', { class: 'quiz-opts' }, opts) : h('div', { class: 'quiz-input' }, h('input', { class: 'input', autocomplete: 'off', placeholder: answerIn(q), oninput: (e) => { answers[q.id] = e.target.value; count(); } })));
      })), h('div', { class: 'exam-foot' }, h('button', { class: 'btn primary', onclick: handIn }, 'Hand in')));
    scroll.scrollTop = 0;
  }

  function showReport(r) {
    const pct = Math.round((100 * r.score) / r.of), tone = pct >= 80 ? 'good' : pct >= 50 ? 'accent' : 'warn', gaps = r.ideas.filter((x) => x.right < x.of);
    fill(body, h('section', { class: `card report-hero ${tone}` }, h('div', { class: 'report-score' }, h('b', { class: 'mono' }, `${pct}%`), h('span', {}, `${r.score} of ${r.of} right`)),
      h('div', { class: 'report-meta' }, h('h1', {}, pct >= 80 ? 'You are ready for this' : gaps.length ? `Start with ${gaps[0].name}` : 'Keep going'), h('p', { class: 'muted small' }, `${r.title}, handed in after ${fmt(r.seconds)}`), back())),
    h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Idea by idea')),
      h('div', { class: 'gap-list' }, r.ideas.map((x) => h('div', { class: 'gap-row card' }, h('div', {}, h('b', {}, x.name), h('span', { class: 'muted small' }, `${x.right} of ${x.of} right`)), x.right < x.of ? h('div', { class: 'row-actions' }, learnButton(x.idea, 'this', want.course || null, 'btn primary sm'), h('button', { class: 'btn secondary sm', onclick: () => go(practicePath({ ideas: [x.idea] })) }, 'Practise')) : h('span', { class: 'chip good' }, icon('check'), 'Solid'))))),
    h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Every answer')), h('div', { class: 'review-cards' }, r.questions.map((q, i) => h('article', { class: `quiz-card ${q.correct ? 'right' : ''}` },
      h('div', { class: 'quiz-n-row' }, h('span', { class: 'quiz-n' }, `Question ${i + 1}: ${ideaOf(q.idea)?.name || ''}`), h('span', { class: `chip ${q.correct ? 'good' : 'bad'}` }, q.correct ? 'Right' : q.given ? 'Wrong' : 'Left out')),
      h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])), q.given && !q.correct ? h('div', { class: 'muted small' }, 'You answered ', ...inlineReply(q.given)) : null,
      q.mistake ? h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, ...inlineReply(slipText(q)))) : null, h('div', { class: 'msg-body' }, ...renderReply([{ text: q.explain }])))))));
    scroll.scrollTop = 0;
  }

  const open = () => (want.mode === 'exam' ? examSetup() : ideas.length || want.topic || want.course || want.mode === 'review' ? round() : hub());
  if (want.mode === 'exam' || !(ideas.length || want.topic || want.course)) off = subscribe(() => { if (alive && want.mode !== 'exam' && !body.contains(document.activeElement)) hub(); });
  Promise.allSettled([loadStudy(), store.memory || loadMemory()]).then(() => { if (alive) open(); });
  if (!store.study) fill(body, skel(140));
  return () => { alive = false; clearInterval(timer); off(); };
}

/** Slips in the student's own words, with practice on the idea behind each. */
export const slipList = (slips) => h('div', { class: 'radar-list' }, slips.map((s) => h('div', { class: 'radar-item card' }, h('div', { class: 'radar-info' }, h('div', { class: 'radar-cat' }, h('b', {}, `You ${s.says}`), s.count > 1 ? h('span', { class: 'chip warn' }, `${s.count} times`) : null), h('span', { class: 'muted small' }, s.name)),
  h('button', { class: 'btn soft sm', onclick: () => go(practicePath({ ideas: [s.idea] })) }, 'Practise'))));
