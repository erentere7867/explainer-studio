// Practice (#/practice): what needs a few minutes now, any topic by name, and a timed mock exam with a report. A link with
// ideas, a course, a lesson's upload or a topic goes straight to its questions.
import { fill, fmt, h, icon, item, plural, scribble, skel, toast } from './dom.js';
import { go } from './main.js';
import { countdown, learnButton, nextExam, practicePath, runStep, slipList, stepName } from './plan.js';
import { practiceNow } from './study.js';
import { openHelp } from './help.js';
import { answerIn, choices, playRound } from './quiz.js';
import { slipText } from './judge.js';
import { inlineReply, renderReply } from './reply.js';
import { confirmSheet, openIdea } from './sheets.js';
import { EXAM, STATUS, apiJson, friendly, ideaOf, loadAccount, loadMemory, loadStudy, pref, setPref, store, streamJson, subscribe, titleOf } from './store.js';
import { topBar } from './top.js';

// The exam under way, with its answers and its clock, stays on this device: leaving the page does not lose it.
const examTime = (x) => Math.max(0, x.r.seconds - Math.floor((Date.now() - x.t0) / 1000)), answeredIn = (x) => x.r.questions.filter((q) => x.answers[q.id]?.trim()).length;
function examLeft() {
  const x = pref(EXAM, null);
  return x?.user === store.account?.user.id && (examTime(x) || answeredIn(x)) ? x : null;
}
const back = () => h('button', { class: 'btn quiet sm', onclick: () => go('/practice') }, 'All practice');

export function practiceView(root, params) {
  const get = (k) => params.get(k) || '', ideas = get('ideas').split(',').filter(Boolean), want = { ideas, topic: get('topic'), course: get('course'), mode: get('mode') || 'practice', count: Number(get('count')) || 0, minutes: Number(get('minutes')) || 0, title: get('title') };
  const body = h('main', { class: 'page' }), top = topBar({ title: 'Practice', back: { to: '/study', label: 'Study' } }), scroll = h('div', { class: 'scroll' }, body);
  let alive = true, timer = 0;
  root.replaceChildren(top, scroll);
  const course = () => store.memory?.courses.find((c) => c.id === want.course);

  // ── The hub ─────────────────────────────────────────────────────────────────────────────────
  function hub() {
    const s = store.study;
    
    if (!s) return fill(body, skel(140), skel(220));
    const now = practiceNow(), known = s.ideas.filter((x) => x.status !== 'new'), exam = nextExam();
    const words = h('input', { placeholder: 'Practise any topic', 'aria-label': 'Topic to practise', maxlength: 120 });
    const examCourse = exam?.course.covers.length ? exam.course : store.memory?.courses.find((c) => c.covers.length);
    const weakest = known.sort((a, b) => a.mastery - b.mastery), review = now?.kind === 'review', going = examLeft(), course = known.length ? null : examCourse;
    body.className = 'page practice';
    fill(body,
      h('section', { class: 'practice-now' }, h('h1', {}, review ? `${plural(now.ideas.length, 'topic')} to review` : now ? stepName(now) : known.length ? 'Nothing is due today' : 'Practise what you learn'),
        h('p', {}, review ? `${now.ideas.map((id) => ideaOf(id)?.name).join(', ')}. A few minutes now, before you forget them.` : now ? `Next in your plan, about ${now.minutes} min.` : known.length ? 'You can still work on what you know least.' : course ? 'Pick a topic to see what you can do already, or type any other.' : 'Watch a lesson first, or type any topic.'),
        now ? h('button', { class: 'btn primary', onclick: () => runStep(now) }, 'Start') : known.length ? h('button', { class: 'btn primary', onclick: () => go(practicePath({ ideas: weakest.slice(0, 4).map((x) => x.id) })) }, 'Practise the weakest') : null),
      h('form', { class: 'practice-any', onsubmit: (e) => { e.preventDefault(); if (words.value.trim()) go(practicePath({ topic: words.value.trim() })); } }, words, h('button', { class: 'icon-btn send', type: 'submit', 'aria-label': 'Practise it' }, icon('send'))),
      going ? h('div', { class: 'list' }, item({ lead: 'clock', title: 'Go on with your mock exam', sub: `${going.r.title}, ${fmt(examTime(going))} left`, end: icon('chevron'), onclick: () => go(practicePath({ mode: 'exam', course: going.want.course, ideas: going.want.ideas })) }))
        : examCourse ? h('div', { class: 'list' }, item({ lead: 'clock', title: `Mock exam, ${examCourse.name}`, sub: exam?.course === examCourse ? `The real one is ${countdown(exam.days)}` : 'Timed, no hints, then your score and gaps', end: icon('chevron'), onclick: () => go(practicePath({ mode: 'exam', course: examCourse.id })) })) : null,
      s.slips.length ? h('section', { class: 'section practice-slips' }, h('div', { class: 'section-head' }, h('h2', {}, 'Mistakes you keep making')), slipList(s.slips)) : null,
      course ? h('section', { class: 'section practice-known' }, h('div', { class: 'section-head' }, h('h2', {}, course.name)),
        h('div', { class: 'two-up' }, course.covers.slice(0, 8).map((x) => item({ title: x.name, end: icon('chevron'), onclick: () => go(practicePath({ ideas: [x.id], course: course.id })) })))) : null,
      known.length ? h('section', { class: 'section practice-known' }, h('div', { class: 'section-head' }, h('h2', {}, 'What you know')),
        h('div', { class: 'two-up' }, weakest.map((x) => item({ lead: h('i', { class: `st ${x.status}` }), title: x.name, end: STATUS[x.status], onclick: () => openIdea(x.id) })))) : null);
  }

  // ── A round ─────────────────────────────────────────────────────────────────────────────────
  function round() {
    const name = want.title || (ideas.length === 1 && ideaOf(ideas[0])?.name) || want.topic || course()?.name || 'Practice', cards = h('div', { class: 'review-cards' });
    fill(body, h('div', { class: 'review-head' }, h('h1', {}, name), back()), cards);
    playRound({ into: cards, alive: () => alive, body: want, tutor: openHelp, offers: (q) => [learnButton(q.idea, ideaOf(q.idea)?.name || 'this', want.course || null)],
      onEnd: ({ right, of, missed }) => {
        if (!alive) return;
        const end = h('div', { class: `review-end ${right === of ? 'all' : ''}` }, h('b', { class: 'score' }, h('span', {}, `${right} of ${of} right`), right === of ? scribble('ring') : null),
          h('p', {}, missed.length ? 'A lesson on what went wrong usually pays more than another round.' : 'These come back in a few days, just before you would forget them.'),
          h('div', { class: 'row-actions' }, missed.length ? learnButton(missed[0], ideaOf(missed[0])?.name || 'this', want.course || null, 'btn primary') : null, h('button', { class: 'btn secondary', onclick: round }, 'Another round'), h('button', { class: 'btn quiet', onclick: () => go('/') }, 'Done')));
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
    const like = h('p', { class: 'muted small' }), seg = h('div', { class: 'opts n3', role: 'group', 'aria-label': 'Length' }), draw = () => {
      fill(seg, [4, 6, 10].map((n) => h('button', { class: 'opt', 'aria-pressed': String(count === n), onclick: () => { count = n; draw(); } }, `${n} questions`, h('small', {}, `${n * each()} min`))));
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
    } }, h('span', {}, 'Start the exam'));
    const ready = ideas.length || courses.length;
    fill(body, h('section', { class: 'review-setup' }, h('h1', {}, 'Mock exam'),
      h('p', {}, ready ? 'Like the real one: a clock, no hints, and nothing marked until you hand in. Then your score, and what to do about each gap.' : 'A mock exam needs to know what the course covers. Add its topics on the course page, or ask your tutor to.'),
      ready && !ideas.length && courses.length > 1 ? h('label', { class: 'field' }, h('span', {}, 'Course'), pick) : null, ready ? h('div', { class: 'group' }, h('span', { class: 'group-label' }, 'Length'), seg) : null, courses.length ? like : null,
      h('div', { class: 'row-actions' }, ready ? start : h('button', { class: 'btn primary', onclick: () => go('/courses') }, 'Open your courses'), back())));
  }

  function exam(r, { answers = {}, t0 = Date.now() } = {}) {
    const me = { user: store.account?.user.id, want, r, answers, t0 }, clock = h('span', { class: 'exam-timer mono' }), done = h('span', { class: 'muted small tabular' });
    const count = () => { done.textContent = `${answeredIn(me)} of ${r.questions.length} answered`; setPref(EXAM, me); };
    let handed = false, again = 0; // not handed in for want of a connection: when to try again
    const handIn = async () => {
      if (handed) return;
      handed = true;
      try { const report = await apiJson('/api/practice/hand-in', 'POST', { round: r.id, answers, seconds: r.seconds - examTime(me) }); clearInterval(timer); setPref(EXAM, null); await loadStudy({ force: true }).catch(() => {}); if (alive) showReport(report); }
      catch (e) { handed = false; again = Date.now() + 5000; toast(friendly(e)); }
    };
    const finish = () => {
      const blank = r.questions.length - answeredIn(me);
      if (!blank) return handIn();
      confirmSheet({ title: `${plural(blank, 'question')} left out`, message: 'What you leave out counts as wrong, and you still have time.', cancel: 'Go on', confirm: 'Hand in', onConfirm: handIn });
    };
    const tick = () => { const left = examTime(me); clock.textContent = fmt(left); clock.className = `exam-timer mono${left <= 30 ? ' bad' : left <= 120 ? ' warn' : ''}`; if (!left && Date.now() >= again) { if (!again) toast('Time is up.'); handIn(); } };
    timer = setInterval(tick, 1000);
    tick(); count();
    fill(body, h('div', { class: 'exam-bar' }, h('div', { class: 'exam-bar-left' }, h('b', {}, r.title), done), h('div', { class: 'exam-bar-right' }, clock, h('button', { class: 'btn primary sm', onclick: finish }, 'Hand in'))),
      h('div', { class: 'review-cards' }, r.questions.map((q, i) => {
        const opts = choices(q, (letter, k) => { answers[q.id] = letter; opts.forEach((b, j) => b.classList.toggle('selected', j === k)); count(); });
        opts['ABCDEFGH'.indexOf(answers[q.id] || '?')]?.classList.add('selected');
        return h('article', { class: 'quiz-card' }, h('div', { class: 'quiz-n' }, `Question ${i + 1}`), h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
          opts.length ? h('div', { class: 'quiz-opts' }, opts) : h('div', { class: 'quiz-input' }, h('input', { class: 'input', autocomplete: 'off', placeholder: answerIn(q), value: answers[q.id] || '', oninput: (e) => { answers[q.id] = e.target.value; count(); } })));
      })), h('div', { class: 'exam-foot' }, h('button', { class: 'btn primary', onclick: finish }, 'Hand in')));
    scroll.scrollTop = 0;
  }

  function showReport(r) {
    const pct = Math.round((100 * r.score) / r.of), tone = pct >= 80 ? 'good' : pct >= 50 ? '' : 'warn', gaps = r.ideas.filter((x) => x.right < x.of), [first] = gaps;
    // What cost the most comes first: taught when nothing of it was right, practised when some was.
    const teach = first && learnButton(first.idea, first.name, want.course || null, first.right ? 'btn secondary' : 'btn primary'), practise = first && h('button', { class: first.right ? 'btn primary' : 'btn secondary', onclick: () => go(practicePath({ ideas: [first.idea], course: want.course })) }, `Practise ${first.right ? first.name : 'it'}`);
    fill(body, h('header', { class: `report-head ${tone}` }, h('b', { class: 'pct tabular' }, `${pct}%`), h('h1', {}, pct >= 80 ? 'You are ready for this' : gaps.length ? `Start with ${gaps[0].name}` : 'Keep going'),
      h('p', {}, `${r.title}: ${r.score} of ${r.of} right in ${fmt(r.seconds)}`), first ? h('div', { class: 'row-actions' }, first.right ? [practise, teach] : [teach, practise]) : null),
    h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Topic by topic')),
      h('div', { class: 'list' }, r.ideas.map((x) => item({ title: x.name, sub: x.right < x.of ? `${x.right} of ${x.of} right` : h('span', { class: 'chip good' }, icon('check'), 'All right'), end: icon('chevron'), onclick: () => openIdea(x.idea, want.course || null) })))),
    h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, 'Every answer')), h('div', { class: 'review-cards' }, r.questions.map((q, i) => h('article', { class: `quiz-card ${q.correct ? 'right' : ''}` },
      h('div', { class: 'quiz-n-row' }, h('span', { class: 'quiz-n' }, `Question ${i + 1}: ${ideaOf(q.idea)?.name || ''}`), h('span', { class: `chip ${q.correct ? 'good' : 'bad'}` }, q.correct ? 'Right' : q.given ? 'Wrong' : 'Left out')),
      h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])), q.given && !q.correct ? h('div', { class: 'muted small' }, 'You answered ', ...inlineReply(q.given)) : null,
      q.mistake ? h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, ...inlineReply(slipText(q)))) : null, h('div', { class: 'msg-body' }, ...renderReply([{ text: q.explain }])),
      q.correct ? null : h('button', { class: 'linkish', onclick: (e) => openHelp({ question: { round: r.id, id: q.id }, at: e.currentTarget.parentElement, asks: ['Why was I wrong?', 'Go through it step by step', 'Which part should I practise?'] }) }, 'Ask the tutor'))))));
    scroll.scrollTop = 0;
  }

  /** The exam they left, when it is the one asked for here; else a new one. */
  function examPage() {
    const x = examLeft(), same = x && (!want.course && !ideas.length || (x.want.course === want.course && x.want.ideas.join() === ideas.join()));
    if (same) { Object.assign(want, x.want); exam(x.r, x); } else examSetup();
  }
  const view = want.mode === 'exam' ? examPage : ideas.length || want.topic || want.course || want.mode === 'review' ? round : hub;
  const off = subscribe(() => { if (view === hub && !body.contains(document.activeElement)) hub(); });
  Promise.allSettled([loadStudy(), store.memory || loadMemory(), store.account || loadAccount()]).then(() => { if (alive) view(); });
  if (!store.study) fill(body, skel(140));
  return () => { alive = false; clearInterval(timer); off(); };
}
