// Active Recall Studio (#/review): Daily Spaced Review, Timed Mock Exam Simulator, and Instant Topic Diagnostic.
import { fill, fmt, h, icon, plural, radarList, scribble, toast } from './dom.js';
import { launchTopicGap } from './home.js';
import { go } from './main.js';
import { quizCard } from './quiz.js';
import { inlineReply, renderReply } from './reply.js';
import { openConceptSheet, qLabel } from './sheets.js';
import {
  answerPractice, apiJson, friendly, loadMemory, loadReviewOverview, startPracticeRound, streamPracticeRound,
  store, submitPracticeExam,
} from './store.js';
import { topBar } from './top.js';

const STATUS = { secure: 'Secure', learning: 'Learning', shaky: 'To practise', new: 'New' };
const TONE = { secure: 'good', learning: 'accent', shaky: 'warn', new: '' };
const LETTERS = 'ABCDEFGH';
const load = () => loadReviewOverview(new Date().getTimezoneOffset()).then((d) => { store.overview = d; return d; });
let lastOverview = null;

export function when(ms) {
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? `in ${days} days` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const meter = (p, label) => h('span', { class: 'meter', role: 'img', 'aria-label': `${label}: mastery about ${Math.round(p * 10) * 10}%` }, h('i', { style: { width: `${Math.round(p * 100)}%` } }));

export function conceptChip(c) {
  const l = c.lessons?.[0];
  return h('button', { class: `mastery-chip ${c.status}`, title: l ? `${c.concept} · ${qLabel(l.qid)} · ${l.title}` : c.concept, onclick: () => openConceptSheet(c.concept) },
    h('span', { class: 'name' }, c.concept), meter(c.mastery, c.concept));
}
const streakPill = (n) => (n ? h('span', { class: 'streak', title: `${plural(n, 'day')} in a row with learning` }, icon('sun'), h('span', {}, h('b', {}, n), '-day streak')) : null);

function moved(m) {
  const bar = h('i', { style: { width: `${Math.round((m.before ?? m.after) * 100)}%` } });
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${Math.round(m.after * 100)}%`; }));
  const up = m.before == null || m.after >= m.before;
  return h('div', { class: `mastery-move ${m.status}` },
    h('span', { class: 'name' }, m.concept),
    h('span', { class: 'meter', role: 'img', 'aria-label': `mastery ${up ? 'up' : 'down'}, now about ${Math.round(m.after * 10) * 10}%` }, bar),
    h('span', { class: `trend ${up ? 'up' : 'down'}` }, up ? 'Mastery up' : 'Mastery down'),
    h('span', { class: `chip ${TONE[m.status]}` }, STATUS[m.status]),
    m.due ? h('span', { class: 'muted small' }, `Next ${when(m.due)}`) : null);
}

export function reviewView(root, params) {
  const concepts = params?.getAll?.('concept').filter(Boolean) || [];
  const conceptLabel = concepts.length ? params.get('label') || concepts.join(', ') : '';
  const mistakeParam = params?.get?.('mistake') || '';
  const modeParam = params?.get?.('mode') || '';
  const courseParam = params?.get?.('course') || '';
  const topicParam = params?.get?.('topic') || '';
  const jobParam = params?.get?.('job') || '';
  const targetedReview = Boolean(conceptLabel || mistakeParam);

  let mode = modeParam === 'exam' ? 'exam' : modeParam === 'diagnostic' ? 'diagnostic' : 'review';
  let masteryFilter = 'all', alive = true, timerId = null;
  const clearTimer = () => { if (timerId) { clearInterval(timerId); timerId = null; } };

  const body = h('main', { class: 'page review-page' });
  const modeSeg = h('div', { class: 'seg practice-modes', role: 'group', 'aria-label': 'Practice mode' });
  const stageEl = h('div', { class: 'practice-stage' });
  const top = topBar({
    title: targetedReview ? `Drilling: ${conceptLabel || mistakeParam}` : 'Practice and review',
    back: targetedReview ? { to: '/review', label: 'Practice' } : null,
  });
  root.replaceChildren(top.bar, h('div', { class: 'scroll' }, body));

  const drawModes = () => {
    const items = [['review', 'Daily review'], ['exam', 'Timed mock exam'], ['diagnostic', 'Topic diagnostic']];
    fill(modeSeg, items.map(([k, label]) => h('button', {
      'aria-pressed': String(mode === k),
      onclick: () => { if (mode === k) return; clearTimer(); mode = k; drawModes(); renderHub(); },
    }, label)));
  };

  function renderHub() {
    clearTimer();
    const d = lastOverview;
    if (mode === 'exam') return renderExamSetup();
    if (mode === 'diagnostic') return renderDiagnosticSetup();
    if (!d) return fill(stageEl, h('div', { class: 'card review-intro' }, h('div', { class: 'skeleton', style: { height: '140px', borderRadius: 'var(--r-md)' } })));
    renderDailyReviewHub(d);
  }

  function renderDailyReviewHub(d) {
    const due = d.due.length, practise = !due;
    const err = h('p', { class: 'error small', role: 'alert', hidden: true });
    const startBtn = h('button', { class: 'btn primary', onclick: () => startSpacedRound(practise, startBtn, err) }, icon('play'), h('span', {}, practise ? 'Practise weak concepts' : `Start ${due}-idea review`));

    const hero = h('section', { class: 'card review-intro' },
      h('div', { class: 'head' },
        h('div', {},
          h('h1', {}, due ? `${plural(due, 'concept')} due today` : d.counts.concepts ? 'All caught up today' : 'Start active recall'),
          h('p', { class: 'byline' }, 'Spaced repetition, with every number checked in Python.')),
        streakPill(d.streak)),
      h('p', { class: 'muted' }, due
        ? 'Fresh verified numbers every time. Any wrong answer identifies the exact slip that produced it.'
        : d.next
          ? `Your next scheduled review is ${when(d.next)}. You can drill weak ideas now or run a topic diagnostic on anything new.`
          : 'Try a topic diagnostic or a timed mock exam now, or finish a lesson and its concepts schedule themselves here.'),
      due ? h('ul', { class: 'due-list' }, d.due.map((c) => h('li', {}, conceptChip(c), c.lessons[0] ? h('span', { class: 'from' }, `${qLabel(c.lessons[0].qid)} · ${c.lessons[0].title}`) : null))) : null,
      d.counts.concepts ? h('div', { class: 'counts muted small tabular' }, [`${plural(d.counts.concepts, 'concept')} tracked`, d.counts.secure && `${d.counts.secure} secure`, d.counts.shaky && `${d.counts.shaky} shaky`].filter(Boolean).join(', ')) : null,
      h('div', { class: 'go' }, err,
        d.counts.concepts ? startBtn : h('button', { class: 'btn primary', onclick: () => { mode = 'diagnostic'; drawModes(); renderHub(); } }, icon('sparkle'), 'Start a topic diagnostic'),
        d.counts.concepts ? h('button', { class: 'btn secondary', onclick: () => { mode = 'exam'; drawModes(); renderHub(); } }, icon('quiz'), 'Timed mock exam') : null));

    const radar = d.mistakeRadar?.length ? h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', {}, 'Mistake radar'), h('span', { class: 'muted small' }, 'Recurring error patterns detected across your work')),
      radarList(d.mistakeRadar, { card: true, onDrill: (m) => go(`/review?mistake=${encodeURIComponent(m.category)}`) })) : null;

    const allConcepts = d.concepts || [];
    let masterySec = null;
    if (allConcepts.length) {
      const chipWrap = h('div', { class: 'chips-row' });
      const filterSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter concepts' });
      const drawChips = () => {
        const filters = [['all', `All (${allConcepts.length})`], ['shaky', 'To practise'], ['learning', 'Learning'], ['secure', 'Secure']];
        fill(filterSeg, filters.map(([k, l]) => h('button', { 'aria-pressed': String(masteryFilter === k), onclick: () => { masteryFilter = k; drawChips(); } }, l)));
        const filtered = allConcepts.filter((c) => masteryFilter === 'all' || c.status === masteryFilter).sort((a, b) => a.mastery - b.mastery);
        fill(chipWrap, filtered.length ? filtered.map(conceptChip) : h('span', { class: 'muted small' }, 'No concepts in this category yet.'));
      };
      drawChips();
      masterySec = h('section', { class: 'section' },
        h('div', { class: 'section-head wrap' }, h('h2', {}, 'Concept mastery'), filterSeg),
        chipWrap);
    }

    fill(stageEl, hero, radar, masterySec);
  }

  function renderExamSetup() {
    const courses = store.memory?.courses || [];
    let selectedCourse = courseParam || courses[0]?.id || '', count = 6, level = 2;
    const topicIn = h('input', { class: 'input', placeholder: 'Optional focus topic (leave blank for mixed course exam)', value: topicParam });
    const courseSel = h('select', { class: 'input', onchange: (e) => { selectedCourse = e.target.value; } },
      courses.map((c) => h('option', { value: c.id, selected: c.id === selectedCourse }, c.name)),
      h('option', { value: '', selected: !selectedCourse }, 'General / custom topic'));
    const countSeg = h('div', { class: 'seg' }), lvlSeg = h('div', { class: 'seg' });
    const drawSegs = () => {
      fill(countSeg, [[4, '4 in 12 min'], [6, '6 in 18 min'], [8, '8 in 24 min']].map(([n, l]) => h('button', { 'aria-pressed': String(count === n), onclick: () => { count = n; drawSegs(); } }, l)));
      fill(lvlSeg, [[1, 'Foundations'], [2, 'Exam level'], [3, 'Challenge']].map(([lv, l]) => h('button', { 'aria-pressed': String(level === lv), onclick: () => { level = lv; drawSegs(); } }, l)));
    };
    drawSegs();
    const err = h('p', { class: 'error small', hidden: true });
    const goBtn = h('button', {
      class: 'btn primary',
      onclick: async () => {
        err.hidden = true;
        if (!selectedCourse && !topicIn.value.trim()) { err.textContent = 'Pick a course or enter a topic.'; err.hidden = false; return; }
        goBtn.disabled = true; goBtn.lastChild.textContent = 'Building verified exam…';
        try {
          const r = await startPracticeRound({ mode: 'exam', courseId: selectedCourse || undefined, topic: topicIn.value.trim() || undefined, count, level });
          if (alive) renderActiveExam(r);
        } catch (e) { err.textContent = friendly(e); err.hidden = false; goBtn.disabled = false; goBtn.lastChild.textContent = 'Start the mock exam'; }
      },
    }, icon('quiz'), h('span', {}, 'Start the mock exam'));

    fill(stageEl, h('section', { class: 'card review-intro' },
      h('div', {},
        h('h1', {}, 'Timed mock exam'),
        h('p', { class: 'byline' }, 'An exam simulator: no hints until you submit.'),
        h('p', { class: 'muted' }, 'Mixed Python-verified questions under a real countdown clock. Submit to get your score, concept breakdown, Mistake Radar diagnosis, and 1-click lessons on anything you missed.')),
      h('div', { class: 'setup-grid' },
        courses.length ? h('label', { class: 'field' }, h('span', {}, 'Course'), courseSel) : null,
        h('label', { class: 'field' }, h('span', {}, courses.length ? 'Focus topic (optional)' : 'Topic or subject'), topicIn),
        h('div', { class: 'field' }, h('span', {}, 'Length'), countSeg),
        h('div', { class: 'field' }, h('span', {}, 'Difficulty'), lvlSeg)),
      err,
      h('div', { class: 'go' }, goBtn)));
  }

  function renderActiveExam(round) {
    clearTimer();
    const answers = {}, startedAt = Date.now();
    let remaining = round.durationSec || round.questions.length * 180;
    const timerEl = h('span', { class: 'exam-timer mono' }, fmt(remaining));
    const countEl = h('span', { class: 'muted small tabular' }, `0 of ${round.questions.length} answered`);
    const updateCount = () => {
      const done = round.questions.filter((q) => String(answers[q.id] || '').trim()).length;
      countEl.textContent = `${done} of ${round.questions.length} answered`;
    };
    const submitBtn = h('button', { class: 'btn primary sm', onclick: () => finishExam() }, icon('check'), h('span', {}, 'Submit Exam'));
    const bar = h('div', { class: 'exam-bar card' },
      h('div', { class: 'exam-bar-left' }, h('b', {}, round.courseName || round.topic || 'Timed mock exam'), countEl),
      h('div', { class: 'exam-bar-right' }, timerEl, submitBtn));

    const cards = round.questions.map((q, i) => {
      const opts = (q.options || []).map((o, k) => {
        const letter = LETTERS[k];
        const btn = h('button', {
          class: 'opt',
          onclick: () => {
            answers[q.id] = letter;
            opts.forEach((b, idx) => b.classList.toggle('selected', idx === k));
            updateCount();
          },
        }, h('b', {}, letter), h('span', {}, ...inlineReply(o)));
        return btn;
      });
      const input = h('input', {
        class: 'input', inputmode: 'decimal', autocomplete: 'off',
        placeholder: q.unit ? `Enter numeric answer in ${q.unit}` : 'Enter your answer',
        oninput: (e) => { answers[q.id] = e.target.value; updateCount(); },
      });
      return h('article', { class: 'quiz-card' },
        h('div', { class: 'quiz-n' }, `Question ${i + 1} of ${round.questions.length}${q.concepts?.length ? `, ${q.concepts[0]}` : ''}`),
        h('div', { class: 'msg-body' }, ...renderReply([{ text: q.text }])),
        opts.length ? h('div', { class: 'quiz-opts' }, opts) : h('div', { class: 'quiz-input' }, input));
    });

    async function finishExam(auto = false) {
      clearTimer();
      submitBtn.disabled = true; submitBtn.lastChild.textContent = 'Grading…';
      if (auto) toast('Time is up — grading your exam now.');
      try {
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        const report = await submitPracticeExam({ round: round.round || round.id, answers, elapsedSec });
        lastOverview = await load().catch(() => lastOverview);
        loadMemory().catch(() => {});
        if (alive) renderExamReport(report);
      } catch (e) { submitBtn.disabled = false; submitBtn.lastChild.textContent = 'Submit Exam'; toast(friendly(e)); }
    }

    timerId = setInterval(() => {
      remaining = Math.max(0, remaining - 1);
      timerEl.textContent = fmt(remaining);
      timerEl.classList.toggle('warn', remaining <= 120 && remaining > 30);
      timerEl.classList.toggle('bad', remaining <= 30);
      if (remaining === 0) finishExam(true);
    }, 1000);

    fill(stageEl, bar, h('div', { class: 'review-cards' }, cards),
      h('div', { class: 'exam-foot' }, h('button', { class: 'btn primary', onclick: () => finishExam() }, icon('check'), 'Submit & Grade Exam')));
  }

  function renderExamReport(rep) {
    const tone = rep.pct >= 80 ? 'good' : rep.pct >= 55 ? 'accent' : 'warn';
    const gapCards = rep.teachGaps?.length ? h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', {}, 'Close your gaps now'), h('span', { class: 'muted small' }, 'Generate a targeted narrated board lesson for anything you missed')),
      h('div', { class: 'gap-list' }, rep.teachGaps.map((g) => {
        const btn = h('button', {
          class: 'btn primary sm',
          onclick: async () => {
            btn.disabled = true; btn.textContent = 'Starting…';
            try { await launchTopicGap({ topic: g.topic, knows: g.knows, courseId: g.courseId || null }); }
            catch (e) { btn.disabled = false; btn.textContent = 'Teach me this'; toast(friendly(e)); }
          },
        }, icon('play'), 'Teach me this');
        return h('div', { class: 'gap-row card' },
          h('div', {}, h('b', {}, g.concept), h('span', { class: 'muted small' }, g.knows)),
          btn);
      }))) : null;

    const breakdown = rep.conceptBreakdown?.length ? h('section', { class: 'card report-breakdown' },
      h('h2', {}, 'Concept breakdown'),
      h('div', { class: 'breakdown-rows' }, rep.conceptBreakdown.map((c) => h('div', { class: 'breakdown-row' },
        h('span', { class: 'breakdown-name' }, c.concept),
        h('span', { class: 'meter' }, h('i', { style: { width: `${c.pct}%`, background: c.pct >= 80 ? 'var(--good)' : c.pct >= 50 ? 'var(--accent)' : 'var(--warn)' } })),
        h('b', { class: 'mono small' }, `${c.right}/${c.total}`))))) : null;

    const slips = rep.mistakes?.length ? h('section', { class: 'card report-slips' },
      h('h2', {}, 'Detected slip patterns'),
      h('ul', { class: 'concept-mistakes' }, rep.mistakes.map((m) => h('li', {}, icon('help'),
        h('span', {}, 'That is what you get if ', ...inlineReply(m.mistake), '.', m.count > 1 ? h('b', { class: 'muted' }, ` (${m.count}×)`) : null))))) : null;

    const qRows = h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', {}, 'Verified answer breakdown')),
      h('div', { class: 'review-cards' }, rep.results.map((r, i) => h('article', { class: `quiz-card ${r.correct ? 'right' : ''}` },
        h('div', { class: 'quiz-n-row' },
          h('span', { class: 'quiz-n' }, `Question ${i + 1}: ${(r.concepts || []).join(', ')}`),
          h('span', { class: `chip ${r.correct ? 'good' : 'bad'}` }, r.correct ? 'Correct' : r.given ? 'Missed' : 'Skipped')),
        h('div', { class: 'msg-body' }, ...renderReply([{ text: r.text }])),
        r.given && !r.correct ? h('div', { class: 'muted small' }, `Your answer: ${r.given}`) : null,
        r.mistake ? h('div', { class: 'quiz-why' }, icon('help'), h('span', {}, 'That is what you get if ', ...inlineReply(r.mistake), '.')) : null,
        h('div', { class: 'quiz-answer' }, 'Verified answer: ', h('b', {}, ...inlineReply(r.answer))),
        h('div', { class: 'msg-body' }, ...renderReply(r.explain))))));

    fill(stageEl,
      h('section', { class: `card report-hero ${tone}` },
        h('div', { class: 'report-score' }, h('b', { class: 'mono' }, `${rep.pct}%`), h('span', {}, `${rep.score} of ${rep.total} right`)),
        h('div', { class: 'report-meta' },
          h('h1', {}, rep.pct >= 80 ? 'Strong exam performance' : rep.pct >= 55 ? 'Solid progress — a few gaps to close' : 'Good diagnostic — now you know exactly what to study'),
          h('p', { class: 'muted small' }, `${rep.courseName || rep.topic || 'Mock exam'}, finished in ${fmt(rep.elapsedSec)}`),
          h('div', { class: 'go', style: { justifyContent: 'flex-start', marginTop: 'var(--s3)' } },
            h('button', { class: 'btn secondary sm', onclick: () => renderExamSetup() }, icon('replay'), 'New Mock Exam'),
            rep.courseId ? h('button', { class: 'btn quiet sm', onclick: () => go(`/c/${rep.courseId}`) }, 'Back to course') : null))),
      gapCards, breakdown, slips, qRows);
  }

  function renderDiagnosticSetup({ autoStart = false } = {}) {
    const courses = store.memory?.courses || [];
    let selectedCourse = courseParam || '', level = 2;
    const topicIn = h('input', { class: 'input', placeholder: 'e.g. Buffer pH, Integration by parts, Kirchhoff’s laws…', value: topicParam });
    const courseSel = h('select', { class: 'input', onchange: (e) => { selectedCourse = e.target.value; } },
      h('option', { value: '', selected: !selectedCourse }, 'Any / standalone topic'),
      courses.map((c) => h('option', { value: c.id, selected: c.id === selectedCourse }, c.name)));
    const lvlSeg = h('div', { class: 'seg' });
    const drawLvl = () => fill(lvlSeg, [[1, 'Foundations'], [2, 'Standard'], [3, 'Hard']].map(([lv, l]) => h('button', { 'aria-pressed': String(level === lv), onclick: () => { level = lv; drawLvl(); } }, l)));
    drawLvl();
    const err = h('p', { class: 'error small', hidden: true });
    const goBtn = h('button', { class: 'btn primary', onclick: () => launch() }, icon('sparkle'), h('span', {}, 'Start 4-Question Diagnostic'));

    async function launch() {
      err.hidden = true;
      const t = topicIn.value.trim();
      if (!t && !selectedCourse && !jobParam) { err.textContent = 'Enter a topic or pick a course.'; err.hidden = false; return; }
      goBtn.disabled = true; goBtn.lastChild.textContent = 'Generating verified questions…';
      // The round opens with its first checked question; the rest join it as they pass their checks.
      let view = null;
      try {
        await streamPracticeRound({ mode: 'diagnostic', topic: t || undefined, courseId: selectedCourse || undefined, jobId: jobParam || undefined, count: 4, level }, (e) => {
          if (!alive) return;
          if (e.type === 'round') view = renderInteractivePractice({ ...e, questions: [] }, { endpoint: 'practice', streaming: true });
          else if (e.type === 'question') view?.add(e.question);
          else if (e.type === 'done') view?.done(e);
          else if (e.type === 'error') { if (!view) throw new Error(e.error); view.done({}, e.error); }
        });
        if (!view) throw new Error('Could not generate verified questions right now. Try again.');
      } catch (e) {
        if (view) return view.done({}, friendly(e)); // the round shows what it has and why it stopped
        err.textContent = friendly(e); err.hidden = false; goBtn.disabled = false; goBtn.lastChild.textContent = 'Start 4-Question Diagnostic';
      }
    }

    const quickTopics = ['Limiting reagent & percent yield', 'Integration by parts', 'Newton’s laws on inclines', 'First law of thermodynamics'];
    fill(stageEl, h('section', { class: 'card review-intro' },
      h('div', {},
        h('h1', {}, 'Topic diagnostic'),
        h('p', { class: 'byline' }, 'Test first, and watch only what you miss.'),
        h('p', { class: 'muted' }, 'No prior lesson required. Get 4 Python-verified questions immediately — if you miss one, launch a custom narrated board lesson for that exact gap in one click.')),
      h('div', { class: 'setup-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Topic'), topicIn),
        courses.length ? h('label', { class: 'field' }, h('span', {}, 'Course (optional)'), courseSel) : null,
        h('div', { class: 'field' }, h('span', {}, 'Difficulty'), lvlSeg)),
      h('div', { class: 'tries' }, quickTopics.map((qt) => h('button', { class: 'chip try', onclick: () => { topicIn.value = qt; launch(); } }, qt))),
      err,
      h('div', { class: 'go' }, goBtn)));

    if (autoStart && (topicParam || courseParam || jobParam)) launch();
  }

  // A round of questions to answer. A streamed round (`streaming`) starts with what has passed its checks so far:
  // `add` appends each next question and `done` closes it; the end card comes once it is closed and all are answered.
  function renderInteractivePractice(r, { endpoint = 'review', title = null, streaming = false } = {}) {
    const list = h('div', { class: 'review-cards' }), note = h('p', { class: 'muted' }), questions = [];
    let total = streaming ? null : r.questions.length, closed = false, answered = 0, right = 0, endCard = null;
    const missedConcepts = new Set();
    const describe = (problem = null) => {
      note.textContent = problem ? `${problem}${questions.length ? '' : ' Go back and try again.'}`
        : closed ? `${plural(questions.length, 'Python-verified question')}${r.concepts?.length ? ` on ${r.concepts.join(', ')}` : ''}. Two tries each.`
          : `${plural(questions.length, 'verified question')} ready; checking the next…`;
    };
    const end = async () => {
      const [d] = await Promise.all([load().catch(() => null), loadMemory().catch(() => null)]);
      if (!alive) return;
      if (d) lastOverview = d;
      const all = right === questions.length;
      const teachAll = missedConcepts.size ? h('button', {
        class: 'btn primary',
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await launchTopicGap({ topic: [...missedConcepts][0], knows: `Missed during ${r.topic || 'practice'}`, courseId: r.courseId || null }); }
          catch (err) { e.currentTarget.disabled = false; toast(friendly(err)); }
        },
      }, icon('play'), `Teach me ${[...missedConcepts][0]}`) : null;
      endCard?.remove();
      endCard = h('div', { class: `card review-end ${all ? 'all' : ''}` },
        h('b', { class: 'score' }, h('span', {}, `${right} of ${questions.length} right`), all ? scribble('ring') : null),
        h('p', { class: 'muted' }, all ? 'Mastery moved up across every question.' : 'Turn any missed concept into a focused 4-minute board lesson.'),
        h('div', { class: 'go' },
          h('button', { class: 'btn quiet', onclick: () => renderHub() }, 'Back to Practice'),
          teachAll,
          h('button', { class: 'btn secondary', onclick: () => (endpoint === 'practice' ? renderDiagnosticSetup() : startSpacedRound(true)) }, icon('quiz'), 'More practice')));
      list.append(endCard);
      endCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    const finished = async (v, card, q) => {
      (v.mastery || []).forEach((m) => card.append(moved(m)));
      if (v.correct) right++;
      else {
        for (const c of q.concepts || []) missedConcepts.add(c);
        const teachBtn = h('button', {
          class: 'btn soft sm offer',
          onclick: async () => {
            teachBtn.disabled = true; teachBtn.textContent = 'Starting board lesson…';
            try { await launchTopicGap({ topic: q.concepts?.[0] || r.topic || 'this concept', knows: v.mistake ? `Got tripped up by: ${v.mistake}` : '', courseId: r.courseId || null }); }
            catch (e) { teachBtn.disabled = false; teachBtn.textContent = 'Teach me this gap'; toast(friendly(e)); }
          },
        }, icon('play'), `Teach me ${q.concepts?.[0] || 'this gap'} on the board`);
        card.append(teachBtn);
      }
      if (++answered === questions.length && closed) await end();
    };
    const add = (q) => {
      questions.push(q);
      const card = quizCard({
        q, label: `Question ${questions.length}${total ? ` of ${total}` : ''}${q.concepts?.length ? `, ${q.concepts.join(', ')}` : ''}`,
        onHint: () => (endpoint === 'practice'
          ? answerPractice({ round: r.round, id: q.id, hint: true })
          : apiJson('/api/review/answer', 'POST', { round: r.round, id: q.id, hint: true })),
        onTwin: async (origQ) => {
          try {
            const res = await apiJson('/api/practice/twin', 'POST', { round: r.round, id: origQ.id });
            if (!alive || !res?.question) return;
            endCard?.remove(); endCard = null;
            if (total != null) total++;
            add(res.question);
            list.lastChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch (e) { toast(friendly(e)); }
        },
        onDone: (v, el) => finished(v, el, q),
        answer: (reply, reveal) => (endpoint === 'practice'
          ? answerPractice({ round: r.round, id: q.id, reply, reveal })
          : apiJson('/api/review/answer', 'POST', { round: r.round, id: q.id, reply, reveal })),
      });
      list.append(card);
      describe();
    };
    const done = (meta = {}, problem = null) => {
      if (closed) return;
      closed = true;
      Object.assign(r, meta);
      describe(problem);
      if (!questions.length) list.append(h('div', { class: 'go' }, h('button', { class: 'btn quiet', onclick: () => renderHub() }, 'Back to Practice')));
      else if (answered === questions.length) end();
    };

    fill(stageEl,
      h('div', { class: 'review-head' },
        h('div', { class: 'review-head-row' },
          h('h1', {}, title || r.topic || (endpoint === 'practice' ? 'Diagnostic Practice' : 'Review')),
          r.fromBank ? h('span', { class: 'badge-instant' }, icon('sparkle'), 'Instant, verified') : null,
          h('button', { class: 'btn quiet sm', onclick: () => (targetedReview ? go('/review') : renderHub()) }, icon('left'), 'Back')),
        note),
      list);
    for (const q of r.questions) add(q);
    if (!streaming) done();
    return { add, done, count: () => questions.length };
  }

  async function startSpacedRound(practice, btn = null, err = null) {
    if (btn) { btn.disabled = true; btn.lastChild.textContent = 'Preparing verified questions…'; }
    const payload = targetedReview ? { practice: true, ...(concepts.length && { focus: concepts }), ...(mistakeParam && { mistakeCategory: mistakeParam }) } : { practice };
    try {
      const r = await apiJson('/api/review/round', 'POST', payload);
      if (alive) renderInteractivePractice(r, { endpoint: 'review', title: targetedReview ? `Drilling: ${conceptLabel || mistakeParam}` : practice ? 'Practice' : 'Daily review' });
    } catch (e) {
      if (btn) { btn.disabled = false; btn.lastChild.textContent = 'Try again'; }
      if (err) { err.textContent = friendly(e); err.hidden = false; }
      else {
        fill(stageEl, h('div', { class: 'card review-intro' },
          h('h1', {}, `Drilling: ${conceptLabel || mistakeParam}`),
          h('p', { class: 'error' }, friendly(e)),
          h('div', { class: 'go' },
            h('button', { class: 'btn secondary', onclick: () => go('/review') }, 'Back'),
            h('button', { class: 'btn primary', onclick: () => go(`/review?mode=diagnostic&topic=${encodeURIComponent(conceptLabel || mistakeParam)}${courseParam ? `&course=${encodeURIComponent(courseParam)}` : ''}`) }, 'Run fresh diagnostic instead'))));
      }
    }
  }

  drawModes();
  fill(body, targetedReview ? null : h('div', { class: 'practice-top' }, modeSeg), stageEl);

  if (targetedReview) {
    fill(stageEl, h('div', { class: 'card review-intro' }, h('h1', {}, `Drilling: ${conceptLabel || mistakeParam}`), h('div', { class: 'skeleton', style: { height: '120px', borderRadius: 'var(--r-md)' } })));
    startSpacedRound(true);
  } else if (mode === 'diagnostic' && (topicParam || courseParam || jobParam)) {
    renderDiagnosticSetup({ autoStart: true });
    load().then((d) => { if (alive) lastOverview = d; }).catch(() => {});
  } else {
    renderHub();
    load().then((d) => { if (!alive) return; lastOverview = d; if (mode === 'review') renderHub(); }).catch((e) => {
      if (alive && mode === 'review') fill(stageEl, h('div', { class: 'empty' }, h('b', {}, 'Could not load practice overview'), friendly(e)));
    });
  }

  return () => { alive = false; clearTimer(); };
}
