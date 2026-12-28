// Practice, reviews, mock exams and "quiz me": one engine. Questions come from checked templates first (free, and with new
// numbers every time where there are numbers), then from the model, whose new templates are kept for every student. Grading is by code.
import { randomBytes } from 'node:crypto';
import { isDear } from '../engine/ai/prices.mjs';
import { NO_CREDIT } from '../engine/ai/provider.mjs';
import { answerText, checkReply, instantiate, questionRequest, writeTemplates } from '../engine/ai/questions.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { quotaCheck } from './entitlements.mjs';
import { httpError, readJson, reply, startNdjson } from './http.mjs';
import { DAY, mastery, standing } from './learner.mjs';
import { clip, openSqlite } from './sqlite.mjs';

const KEEP_ROUNDS = 60, ALIKE = 3, TRIED = 6, HOPELESS = 0.8;
const READY = 4, FILLS = 2; // questions kept ready for an idea at a level (a round's worth), and how often they are written ahead, ever
const inLanguage = (language) => (language === 'en' ? '' : ` Write the question and steps in ${language === 'tr' ? 'Turkish' : language}.`);
const within = (taught) => taught && ` The student started from nothing and knows only what these lessons showed. Ask nothing else, and ask it in the everyday words and with the things they used, with no letter, sign, coordinate or term they did not use: ${taught}`;

/** What a page may see of a question: never its steps, answer or mistakes. */
const shown = (q) => ({ id: q.id, text: q.text, options: q.options, unit: q.unit, idea: q.idea, hints: Math.max(0, q.steps.length - 1 - (q.hints || 0)), ...(!q.givens?.length && { once: true }) });
/** The same for one they come back to: with the hints they had, and how it went. */
const asLeft = (q) => ({ ...shown(q), told: q.steps.slice(0, q.hints || 0), ...(q.done ? { done: q.done } : q.tries && { tried: { given: q.last, mistake: q.slip || null } }) });
/** The questions of a round, without the extra goes at one with new numbers. */
const asked = (round) => round.questions.filter((x) => !x.again);
/** Is this a round they left less than a day ago, on what they want now? The plan's own rounds (a check, a review) ask for less
 *  with every answer, so there one topic in common is enough. An exam always starts anew. */
function isLeft(r, { mode, lesson, course, about, now }) {
  const open = asked(r).filter((x) => !x.done);
  if (mode === 'exam' || r.mode !== mode || r.lesson !== lesson || r.course !== course || now - r.at > DAY) return false;
  return mode === 'practice' ? open.length > 0 && open.every((x) => about.includes(x.idea)) && about.every((id) => r.ideas.includes(id)) : open.some((x) => about.includes(x.idea));
}

export function openPractice({ db: dbArg, llm, ideas, learner, memory, usage = () => {}, allow = () => ({ ok: true }), overBudget = () => false, aheadOn = () => true, log = console.log }) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY, idea TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 2, language TEXT NOT NULL DEFAULT 'en', body TEXT NOT NULL, lesson TEXT NOT NULL DEFAULT '', uses INTEGER NOT NULL DEFAULT 0, wrong INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS questions_idea ON questions (idea, language);
    CREATE TABLE IF NOT EXISTS question_fills (idea TEXT NOT NULL, language TEXT NOT NULL, level INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (idea, language, level));
    CREATE TABLE IF NOT EXISTS practice (id TEXT PRIMARY KEY, user TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS practice_user ON practice (user, at);`);
  const st = {
    add: q('INSERT OR IGNORE INTO questions (id, idea, level, language, body, lesson, at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    get: q('SELECT * FROM questions WHERE id = ?'), 
    answered: q('UPDATE questions SET uses = uses + 1, wrong = wrong + ? WHERE id = ?'), harder: q('UPDATE questions SET level = level + 1, uses = 0, wrong = 0 WHERE id = ? AND level < 3'), drop: q('DELETE FROM questions WHERE id = ?'),
    of: q('SELECT id, idea, level, body, lesson FROM questions WHERE idea = ? AND language = ? AND level <= ? ORDER BY lesson = ? DESC, uses, at DESC LIMIT 40'),
    ofExam: q('SELECT id, idea, level, body, lesson FROM questions WHERE idea = ? AND language = ? AND lesson = ? ORDER BY uses, at DESC LIMIT 40'),
    same: q("SELECT id FROM questions WHERE idea = ? AND language = ? AND json_extract(body, '$.text') = ?"),
    texts: q("SELECT level, json_extract(body, '$.text') AS text FROM questions WHERE idea = ? AND language = ? ORDER BY at"),
    fills: q('SELECT n FROM question_fills WHERE idea = ? AND language = ? AND level = ?'), filled: q('INSERT INTO question_fills VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = excluded.n'),
    save: q('INSERT OR REPLACE INTO practice (id, user, at, body) VALUES (?, ?, ?, ?)'), round: q('SELECT body FROM practice WHERE user = ? AND id = ?'),
    recent: q('SELECT body FROM practice WHERE user = ? ORDER BY at DESC LIMIT ?'),
    prune: q('DELETE FROM practice WHERE user = ? AND id NOT IN (SELECT id FROM practice WHERE user = ? ORDER BY at DESC LIMIT ?)'),
  };
  const busy = new Map(); // who is having questions written: { round, on: which ideas, done: when they are }
  const save = (user, r) => st.save.run(r.id, user, r.at, JSON.stringify(r));
  const load = (user, id) => safeJsonParse(st.round.get(user, String(id ?? ''))?.body, null) || (() => { throw httpError(404, 'no such practice round'); })();
  const questionOf = (r, id) => r.questions.find((x) => x.id === id) || (() => { throw httpError(404, 'no such question'); })();
  const recent = (user, n = 12) => st.recent.all(user, n).map((r) => JSON.parse(r.body));

  /** Keeps a checked template for its idea; the same question written twice is one. */
  function keep(template, { idea, level = 2, language = 'en', lesson = '' }) {
    const id = randomBytes(6).toString('hex'), same = st.same.get(idea, language, template.text);
    if (same) return same.id;
    st.add.run(id, idea, level, language, JSON.stringify(template), lesson, Date.now());
    return id;
  }

  async function draw(row, { mc = false } = {}) {
    const made = await instantiate(JSON.parse(row.body), { mc });
    if (!made.question) return null;
    return { ...made.question, idea: row.idea, from: row.id };
  }

  // ── Questions written ahead, for every student ────────────────────────────────────────────────
  /** Who wants to be the top student gets harder questions (and, from the bank, no choices to lean on). */
  const levelOf = (s, goal, now) => { const m = mastery(s, now); return Math.min(3, (m < 0.4 ? 1 : m < 0.75 ? 2 : 3) + (goal === 'top' ? 1 : 0)); };
  const ahead = [];
  let filling = null, quiet = 0; // until when nothing is tried, because there is no credit
  /** Has an idea's questions at a level written before anyone asks, one idea at a time. What may not be written now is
   *  dropped: the next lesson opened or round played on the idea asks again. */
  function prepare(x) {
    if (![filling, ...ahead].some((y) => y && y.idea === x.idea && y.language === x.language && y.level === x.level)) ahead.push(x);
    if (!filling) pump();
  }
  async function pump() {
    while ((filling = ahead.shift() || null)) await fill(filling).catch((e) => log(`questions ahead: ${e.message}`));
  }
  async function fill(x) {
    const { idea, language, level, lesson, taught = '' } = x, had = st.texts.all(idea, language), n = READY - had.filter((y) => y.level === level).length, fills = st.fills.get(idea, language, level)?.n || 0;
    if (!aheadOn() || n <= 0 || fills >= FILLS || isDear(llm) || Date.now() < quiet || overBudget() || [...busy.values()].some((b) => b.on.includes(idea))) return;
    st.filled.run(idea, language, level, fills + 1); // before the call, so that no crash or restart makes it endless
    x.stop = new AbortController();
    try {
      const name = ideas.nameOf(idea), w = await writeTemplates({ llm, n, signal: x.stop.signal, log,
        request: questionRequest({ ideas: [name], level, asked: had.map((y) => y.text), about: `${name}.${inLanguage(language)}${within(taught)}`, method: lesson?.method }),
        onTemplate: (t) => { keep(t, { idea, level, language, lesson: lesson?.key }); } });
      await w.rest;
      usage({ userId: 'app', kind: 'practice', model: llm, usage: w.usage, ms: w.ms });
    } catch (e) {
      if (e.message === NO_CREDIT) { quiet = Date.now() + 9 * 60e3; st.filled.run(idea, language, level, fills); }
      if (!x.stop.signal.aborted) throw e;
    }
  }

  /**
   * A round of `count` questions on `about` (ideas, most needed first). `onQuestion` sees each one as it is ready.
   * A round they left is gone on with: its questions come back as they were, and only what is missing is written.
   * mode: practice | check | review | exam (an exam gives no hints and is marked at the end). `like`: how their course is examined
   * (study.examined); its questions are then written after the real ones, and only those are used.
   */
  async function start(user, { ideas: about = [], mode = 'practice', count = 4, title = '', lesson = null, course = '', taught = '', like = null, minutes = null, signal, onQuestion = () => {} }) {
    const uid = user.id, states = learner.states(uid), now = Date.now(), { language, goal } = memory.get(uid).profile, at = (id) => levelOf(states.get(id), goal, now);
    if (!about.length) throw httpError(400, 'Name an idea to practise.');
    const ok = allow(user), own = lesson?.key || (ok.ok && like?.key) || '', choices = own === like?.key ? like.choices : null;
    const pick = (easy) => choices ?? (mode !== 'exam' && easy);
    const before = recent(uid), left = before.find((r) => isLeft(r, { mode, lesson: lesson?.key || '', course, about, now }));
    const round = left || { id: randomBytes(5).toString('hex'), at: now, mode, title, course, lesson: lesson?.key || '', ideas: about, count, questions: [] };
    ({ ideas: about, count } = round);
    for (const x of asked(round)) await onQuestion(asLeft(x), round);
    if (busy.get(uid)?.round === round.id) { // opened again while the rest of it is being written: it gets that too
      const had = asked(round).length;
      await busy.get(uid).done;
      round.questions = load(uid, round.id).questions;
      for (const x of asked(round).slice(had)) await onQuestion(asLeft(x), round);
    }
    // They answer while the rest is still being written, so what is kept is read again before anything is added to it.
    const current = () => { if (round.questions.length) round.questions = load(uid, round.id).questions; return round; };
    const askedTexts = before.flatMap((r) => r.questions.map((x) => x.text)), lately = new Map(before.slice(0, 4).flatMap((r) => r.questions.map((x) => [x.from, 1])));
    // Questions are written side by side, so several can be ready for the last place: only one gets it.
    const give = async (x) => { if (asked(round).length >= count) return; current().questions.push(x); save(uid, round); await onQuestion(shown(x), round); };

    // One question an idea in turn, from the bank: the level the student is at, this lesson's own first, not one just seen.
    const shelf = new Map(about.map((id) => [id, (choices == null ? st.of.all(id, language, at(id) + 1, own || null) : st.ofExam.all(id, language, own))
      .sort((a, b) => (lately.has(a.id) ? 1 : 0) - (lately.has(b.id) ? 1 : 0) || (own && b.lesson === own ? 1 : 0) - (own && a.lesson === own ? 1 : 0) || Math.abs(a.level - at(id)) - Math.abs(b.level - at(id)))]));
    // Several ideas share a round evenly: one with a full shelf does not crowd out the others.
    const each = Math.ceil(count / Math.min(count, about.length));
    for (let more = true, turn = 0; more && turn < each && asked(round).length < count; turn++) {
      more = false;
      for (const id of about) {
        if (asked(round).length >= count) break;
        if (asked(round).filter((x) => x.idea === id).length > turn) { more = true; continue; }
        // Weak ideas get choices to lean on; stronger ones answer from nothing. One without numbers is asked once.
        for (let row, given = false; !given && (row = shelf.get(id).shift());) {
          const x = await draw(row, { mc: pick(at(id) === 1) }).catch(() => null);
          if (x && !askedTexts.includes(x.text)) { await give(x); more = given = true; }
        }
      }
    }
    const missing = count - asked(round).length;
    if (missing > 0 && !signal?.aborted) {
      if (!ok.ok) { if (!round.questions.length) throw httpError(ok.status, ok.error); }
      else {
        for (let other; (other = busy.get(uid));) { // a round they left is still being written: this one comes after it
          if (other.next) throw httpError(409, 'Questions are still being made; wait for them to finish.');
          other.next = true; await other.done;
          if (signal?.aborted) break;
        }
        if (!signal?.aborted) {
        const has = new Set(round.questions.map((x) => x.idea)), wanted = [...about.filter((id) => !has.has(id)), ...about.filter((id) => has.has(id))].slice(0, 6);
        const { promise: done, resolve: free } = Promise.withResolvers();
        busy.set(uid, { round: round.id, on: wanted, done });
        if (wanted.includes(filling?.idea)) filling.stop?.abort(); // the student's own are written now, and kept as well
        try {
          const spare = [], add = async (row) => { const x = await draw(row, { mc: pick(round.questions.length % 2 === 0) }); if (x) await give(x); };
          const w = await writeTemplates({ llm, n: missing, signal, log,
            request: questionRequest({ ideas: wanted.map(ideas.nameOf), level: at(wanted[0]), asked: askedTexts, learner: standing({ states, slips: learner.slips(uid), nameOf: ideas.nameOf, now }),
              about: `${title}${course ? ` (${course})` : ''}.${inLanguage(language)}${within(taught)}`, ...(lesson ? { method: lesson.method } : choices != null && { like }) }),
            onTemplate: async (t) => {
              const id = wanted.find((x) => ideas.find(t.idea) === x || ideas.nameOf(x).toLowerCase() === t.idea.toLowerCase()) || wanted[0];
              const row = { id: keep(t, { idea: id, level: at(id), language, lesson: own }), idea: id, body: JSON.stringify(t) };
              if (asked(round).length < count && asked(round).filter((x) => x.idea === id).length < each) await add(row); else spare.push(row); // it stays in the bank either way
            } });
          if (asked(round).length < count) await w.rest;
          for (const row of spare) if (asked(round).length < count) await add(row);
          usage({ userId: uid, kind: 'practice', model: llm, usage: w.usage, ms: w.ms });
        } finally { if (busy.get(uid)?.done === done) busy.delete(uid); free(); }
        }
      }
    }
    if (!round.questions.length) throw httpError(502, 'No question passed its check this time. Try again.');
    if (!signal?.aborted) current().count = asked(round).length; // what could not be written is not tried again when they come back
    if (mode === 'exam') round.seconds = 60 * (minutes || Math.max(5, round.questions.length * 3));
    save(uid, round);
    st.prune.run(uid, uid, KEEP_ROUNDS);
    // Too few left that this student has not seen: a level up is written while they work on these.
    if (!left && choices == null) for (const id of new Set(round.questions.map((x) => x.idea))) if (shelf.get(id).filter((x) => !lately.has(x.id)).length < each) prepare({ idea: id, language, level: Math.min(3, at(id) + 1), lesson, taught });
    return { id: round.id, mode, title: round.title, ...(round.seconds && { seconds: round.seconds }), questions: asked(round).map(shown) };
  }

  /** What answers say about a question: one that nearly everyone misses is moved up a level, and at the top it goes (a new
   *  one is written when it is needed). Only a student's first go at it counts. */
  function weigh(uid, round, x, correct) {
    if (!x.from || [round, ...recent(uid, KEEP_ROUNDS)].some((r) => r.questions.some((y) => y.from === x.from && y.id !== x.id && y.done))) return;
    st.answered.run(correct ? 0 : 1, x.from);
    const row = st.get.get(x.from);
    if (row?.uses >= TRIED && row.wrong / row.uses >= HOPELESS && !st.harder.run(row.id).changes) st.drop.run(row.id);
  }

  /** Marks a question for good and tells the student model; an exam handed in without one answer (`tried`) says nothing about them. */
  function settle(uid, round, x, { correct, given = '', mistake = null, tried = true }) {
    const o = !correct ? 0 : (x.tries || 0) > 1 ? 0.6 : x.hints ? 0.7 : 1;
    const moved = tried && learner.record(uid, { kind: 'answer', ideas: [x.idea], o, mc: x.options.length > 0, ref: `${round.id}/${x.id}`, ...(mistake && { says: mistake }), ...(round.mode === 'exam' && { exam: true }) });
    if (correct || given || x.tries) weigh(uid, round, x, correct);
    x.done = { correct, given, ...(mistake && { mistake }), answer: answerText(x), explain: x.explain, ...(moved && { mastery: moved }) };
    return x.done;
  }

  return {
    keep, start,
    /** A student opened the lesson every student has on an idea: its first round of questions is written while they watch. */
    opened(uid, { key, idea, method, taught = '' }) {
      const { language, goal } = memory.get(uid).profile, level = levelOf(learner.states(uid).get(idea), goal, Date.now());
      if (st.of.all(idea, language, level + 1, key).length < READY) prepare({ idea, language, level, lesson: { key, method }, taught });
    },
    /** A reply, a hint or giving up. Two tries; the slip behind a wrong value is named when the question knows it. */
    answer(uid, { round: rid, id, reply, hint, reveal }) {
      const round = load(uid, rid), x = questionOf(round, id);
      if (round.mode === 'exam' && !round.report) throw httpError(400, 'Hand in the exam first.');
      if (x.done) return { done: true, ...x.done };
      if (hint) {
        const n = x.hints || 0;
        if (n >= x.steps.length - 1) return { hint: null, hints: 0 };
        x.hints = n + 1;
        save(uid, round);
        return { hint: x.steps[n], hints: x.steps.length - 1 - x.hints };
      }
      const r = reveal ? { correct: false } : checkReply(x, String(reply ?? '').slice(0, 60));
      if (r.why === 'unreadable') return { correct: false, why: 'unreadable', done: false };
      if (!reveal) { x.tries = (x.tries || 0) + 1; x.last = String(reply ?? '').slice(0, 60); }
      if (r.mistake) x.slip = r.mistake.says;
      const over = r.correct || reveal || x.tries >= 2, out = { correct: r.correct, why: r.why || null, mistake: r.mistake?.says || null, done: Boolean(over) };
      if (over) Object.assign(out, settle(uid, round, x, { correct: r.correct, given: String(reply ?? ''), mistake: r.correct ? null : x.slip }));
      save(uid, round);
      return out;
    },
    /** The same question with new numbers; without choices when the last one had them. */
    async again(uid, { round: rid, id }) {
      const round = load(uid, rid), x = questionOf(round, id), row = x.givens?.length && st.get.get(x.from || '');
      if (!row) throw httpError(404, 'This question has only one version.');
      if (round.questions.filter((y) => y.from === x.from).length > ALIKE) throw httpError(429, 'You have done this one a few times now. Take a fresh round.');
      const y = await draw(row, { mc: !x.options.length && x.done?.correct === false });
      if (!y) throw httpError(404, 'No other version of this one right now.');
      const now = load(uid, rid);
      now.questions.push({ ...y, again: true });
      save(uid, now);
      return shown(y);
    },
    /** Marks an exam: score, each question, and which ideas cost the points. */
    handIn(uid, { round: rid, answers = {}, seconds = 0 }) {
      const round = load(uid, rid);
      if (round.report) return round.report;
      const by = new Map(), of = (x) => String(answers[x.id] ?? '').trim().slice(0, 60), tried = round.questions.some(of);
      for (const x of round.questions) {
        const given = of(x), r = given ? checkReply(x, given) : { correct: false };
        settle(uid, round, x, { tried, correct: r.correct, given, mistake: r.mistake?.says || null });
        const e = by.get(x.idea) || { idea: x.idea, name: ideas.nameOf(x.idea), right: 0, of: 0 };
        by.set(x.idea, { ...e, of: e.of + 1, right: e.right + (r.correct ? 1 : 0) });
      }
      round.report = { id: round.id, title: round.title, course: round.course, score: round.questions.filter((x) => x.done.correct).length, of: round.questions.length, seconds: Math.max(0, Math.round(Number(seconds) || 0)),
        ideas: [...by.values()].sort((a, b) => a.right / a.of - b.right / b.of), questions: round.questions.map((x) => ({ ...shown(x), ...x.done })) };
      save(uid, round);
      return round.report;
    },
    /** One question as the tutor gets it: with its solution, which was checked, and what the student did so far. */
    forTutor(uid, { round: rid, id }) {
      const round = load(uid, rid), x = questionOf(round, id), slip = x.done?.mistake || x.slip;
      if (round.mode === 'exam' && !round.report) throw httpError(400, 'Hand in the exam first.');
      const sofar = x.done?.correct ? 'they got it right' : x.done ? `it is over, and they did not get it${x.done.given ? `; they answered ${x.done.given}` : ''}` : x.tries ? `one wrong try, ${x.last}; one more is left` : 'no answer yet';
      return [`THE QUESTION THEY ASK ABOUT (${ideas.nameOf(x.idea)}): ${x.text}`, x.options.map((o, i) => `${'ABCDEFGH'[i]}) ${o}`).join('  '), `ITS SOLUTION, checked, for you alone: ${x.steps.join(' ')} Answer: ${answerText(x)}.`,
        `SO FAR: ${sofar}${slip ? `. Their slip: ${slip}` : ''}${x.hints ? `. Hints they had: ${x.hints}` : ''}.`].filter(Boolean).join('\n');
    },
    /** What went wrong lately, newest first, with the worked answer: for the agent and the mistakes list. */
    mistakes: (uid, n = 6) => recent(uid, 30).flatMap((r) => r.questions.filter((x) => x.done && !x.done.correct).map((x) => ({ ref: `${r.id}/${x.id}`, at: r.at, idea: x.idea, name: ideas.nameOf(x.idea), text: x.text, options: x.options, ...x.done }))).slice(0, n),
    counts: () => ({ questions: db.prepare('SELECT COUNT(*) AS n FROM questions').get().n }),
  };
}

/** /api/practice: start (streamed), answer, again, hand-in. */
export function createPracticeRoutes({ db, auth, practice, ideas, names, memory, learner, study, lessons }) {
  return async function handlePracticeRoute(req, res, url, user) {
    const m = /^\/api\/practice(?:\/(answer|again|hand-in))?$/.exec(url.pathname);
    if (!m || req.method !== 'POST') return false;
    const body = await readJson(req, 64 * 1024);
    if (m[1] === 'answer') return reply(res, 200, practice.answer(user.id, body));
    if (m[1] === 'again') return reply(res, 200, { question: await practice.again(user.id, body) });
    if (m[1] === 'hand-in') return reply(res, 200, practice.handIn(user.id, body));
    let about = (Array.isArray(body.ideas) ? body.ideas : []).map(String).filter((id) => ideas.get(id));
    const topic = !about.length && body.topic ? clip(body.topic, 160) : '';
    if (topic && !ideas.isFiled(topic)) {
      const quota = db && quotaCheck(db, user, 'practice');
      if (quota && !quota.ok) return reply(res, quota.status, { error: quota.error });
      if (auth && !auth.allow(`ideas:${user.id}`, 20, 3600e3)) return reply(res, 429, { error: 'Too many requests. Wait a little and try again.' });
    }
    startNdjson(res);
    const write = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
    try {
      const mode = ['check', 'review', 'exam'].includes(body.mode) ? body.mode : 'practice', course = body.course ? study.course(user, String(body.course)) : null;
      const l = body.lesson ? lessons.get(body.lesson) : null, lesson = l && lessons.canSee(user.id, l) ? { key: l.id, idea: l.idea, method: lessons.about(l).summary || '' } : null;
      if (topic) about = (await ideas.resolve([topic], { userId: user.id })).filter(Boolean);
      if (!about.length && lesson?.idea) about = [lesson.idea];
      if (!about.length && course) about = study.weakestFirst(user, course.ideas);
      if (!about.length) about = study.weakestFirst(user, [...learner.states(user.id).keys()]).slice(0, 5);
      const n = Math.max(1, Math.min(12, Number(body.count) || (mode === 'exam' ? 8 : Math.max(4, Math.min(6, about.length)))));
      const title = clip(body.title, 80) || (about.length === 1 ? names.shown(ideas.nameOf(about[0]), memory.languageOf(user.id)) : course?.name || (mode === 'review' ? 'Review' : 'Practice'));
      const taught = course && study.onPath(user, course) ? about.map((id) => lessons.about(lessons.get(lessons.topic(id, course)?.id)).summary).filter(Boolean).slice(0, 3).join(' ') : '';
      const like = course && !lesson ? study.examined(user, course.id, about) : null;
      write({ type: 'done', ...await practice.start(user, { ideas: about, mode, count: n, title, lesson, like, taught, course: course?.name || '', minutes: Number(body.minutes) || null, signal: AbortSignal.timeout(10 * 60e3), // not cut when the connection goes: what is written is paid for, and waits in the bank
        onQuestion: (question, round) => write({ type: 'question', round: round.id, question }) }) });
    } catch (e) {
      if (!e.status) console.error(`practice: ${e.stack || e.message}`);
      write({ type: 'error', error: e.status ? e.message : 'The questions could not be made just now. Try again.' });
    }
    res.end();
    return true;
  };
}
