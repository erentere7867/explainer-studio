// The library of lessons. A topic has one lesson in each subject that teaches it, made once by the lesson agent (engine/lesson)
// and given to every student. A student's own problems and own versions of a lesson are made the same way and stay theirs.
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDear } from '../engine/ai/prices.mjs';
import { NO_CREDIT } from '../engine/ai/provider.mjs';
import { writeNotebook } from '../engine/lesson/notebook.mjs';
import { questionMark } from '../engine/shared/question.mjs';
import { safeJsonParse } from '../engine/shared/text.mjs';
import { quotaCheck } from './entitlements.mjs';
import { httpError } from './http.mjs';
import { clip, openSqlite } from './sqlite.mjs';

const AHEAD = 3, WATCHED = 0.85, DEAR = 0.5; // dollars: a lesson that costs more than this is worth a look
// shortcut: both retries can go within minutes, so a long outage uses them up; space them out when that is seen to happen.
const RETRIES = 2; // how often a failed lesson is made again with nobody asking for it
const WAITING = 'Waiting for its turn', BUSY = ['waiting', 'making'];

/** A rule to know by heart, as a page can show it: words as words, TeX between its signs. */
const ruleOf = (f) => { const s = String(f).replace(/^\\text\{([^{}]*)\}$/, '$1'); return s.includes('$') || !/\\[A-Za-z]/.test(s) ? s : `$${s}$`; };

export function openLessons({ db: appDb, config, ideas, learner, sse, runEngine, aheadOn = () => true, titlesFor = () => (title) => title, onReady = () => {}, log = console.log }) {
  const DIR = join(config.DATA, 'lessons'), { db, q } = openSqlite(appDb.db);
  db.exec(`CREATE TABLE IF NOT EXISTS lessons (id TEXT PRIMARY KEY, idea TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', user TEXT, job TEXT, qid TEXT, mark TEXT, of TEXT, request TEXT, plan TEXT,
      status TEXT NOT NULL DEFAULT 'waiting', label TEXT NOT NULL DEFAULT '', error TEXT, title TEXT NOT NULL, about TEXT, usd REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, ready_at INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS lessons_one ON lessons (idea, subject) WHERE user IS NULL;
    CREATE INDEX IF NOT EXISTS lessons_job ON lessons (job, qid); CREATE INDEX IF NOT EXISTS lessons_mark ON lessons (mark) WHERE mark IS NOT NULL;
    CREATE TABLE IF NOT EXISTS lesson_retries (lesson TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS lesson_seen (user TEXT NOT NULL, lesson TEXT NOT NULL, t REAL NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (user, lesson));
    CREATE INDEX IF NOT EXISTS lesson_seen_lesson ON lesson_seen (lesson);
    CREATE TABLE IF NOT EXISTS lesson_ink (user TEXT NOT NULL, lesson TEXT NOT NULL, part INTEGER NOT NULL, strokes TEXT NOT NULL, PRIMARY KEY (user, lesson, part));
    CREATE TABLE IF NOT EXISTS notebooks (subject TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);`);
  const st = {
    get: q('SELECT * FROM lessons WHERE id = ?'), topic: q('SELECT * FROM lessons WHERE idea = ? AND subject = ? AND user IS NULL'), elsewhere: q("SELECT * FROM lessons WHERE idea = ? AND user IS NULL AND status = 'ready' ORDER BY subject = ? DESC LIMIT 1"),
    asked: q('SELECT * FROM lessons WHERE job = ? AND qid = ? ORDER BY created_at DESC LIMIT 1'), marked: q("SELECT * FROM lessons WHERE mark = ? AND status <> 'failed' ORDER BY status = 'ready' DESC, created_at LIMIT 1"),
    add: q('INSERT INTO lessons (id, idea, subject, user, job, qid, mark, of, request, plan, label, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    state: q('UPDATE lessons SET status = ?, label = ?, error = ? WHERE id = ?'), spent: q('UPDATE lessons SET usd = usd + ? WHERE id = ?'), ready: q("UPDATE lessons SET status = 'ready', label = '', error = NULL, title = ?, about = ?, ready_at = ? WHERE id = ?"),
    retry: q(`INSERT INTO lesson_retries (lesson) VALUES (?) ON CONFLICT DO UPDATE SET n = n + 1 WHERE n < ${RETRIES}`),
    drop: q('DELETE FROM lessons WHERE id = ?'), open: q("SELECT * FROM lessons WHERE status IN ('waiting', 'making') ORDER BY user IS NULL, created_at"), ids: q('SELECT id FROM lessons'),
    done: q("SELECT * FROM lessons WHERE status = 'ready'"), told: q('UPDATE lessons SET about = ? WHERE id = ?'),
    see: q('INSERT INTO lesson_seen (user, lesson, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at'), progress: q('UPDATE lesson_seen SET t = ?, done = MAX(done, ?), at = ? WHERE user = ? AND lesson = ?'),
    seen: q('SELECT * FROM lesson_seen WHERE user = ? AND lesson = ?'), viewers: q('SELECT user FROM lesson_seen WHERE lesson = ?'), forget: q('DELETE FROM lesson_seen WHERE user = ? AND lesson = ?'),
    mine: q('SELECT l.*, s.t, s.done, s.at FROM lesson_seen s JOIN lessons l ON l.id = s.lesson WHERE s.user = ? ORDER BY s.at DESC LIMIT 300'),
    ink: q('SELECT part, strokes FROM lesson_ink WHERE user = ? AND lesson = ?'), putInk: q('INSERT OR REPLACE INTO lesson_ink (user, lesson, part, strokes) VALUES (?, ?, ?, ?)'), dropInk: q('DELETE FROM lesson_ink WHERE user = ? AND lesson = ? AND part = ?'),
    notebook: q('SELECT body FROM notebooks WHERE subject = ?'), putNotebook: q('INSERT OR REPLACE INTO notebooks (subject, body, at) VALUES (?, ?, ?)'),
  };
  const textOf = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  const dirOf = (id) => join(DIR, id), aboutOf = (l) => { const a = safeJsonParse(l?.about, null) || {}; return { ...a, ...(a.formulas && { formulas: a.formulas.map(ruleOf) }) }; };

  // ── What a student sees ───────────────────────────────────────────────────────────────────────
  const canSee = (uid, l) => Boolean(l && (!l.user || l.user === uid || st.seen.get(uid, l.id)));
  /** A lesson as pages know it. `s`: how far this student got (none: never opened). */
  function shown(l, s = null) {
    const a = aboutOf(l);
    const making = { label: l.label, error: l.error || undefined, position: Math.max(0, queue.findIndex((x) => x.id === l.id)) };
    return { id: l.id, idea: l.idea, subject: l.subject, title: l.title, status: l.status, ...(l.status === 'ready' ? { goal: a.goal, dur: a.dur } : making),
      ...(l.job && { job: l.job, qid: l.qid }), ...(l.of && { of: l.of, request: l.request }), ...(s && { t: s.t, done: Boolean(s.done), at: s.at }) };
  }
  /** A lesson on a topic is called what the topic is called in their language. */
  const own = (uid, l, s, titled = titlesFor(uid)) => ({ ...shown(l, s), ...(!l.job && !l.of && { title: titled(l.title) }) }), public_ = (uid, l) => own(uid, l, st.seen.get(uid, l.id));
  function tell(l) { for (const { user } of st.viewers.all(l.id)) if (sse.clientCount(user)) sse.pushToUser(user, 'lesson', public_(user, l)); }
  const setState = (l, status, label = '', error = null) => { st.state.run(status, label, error, l.id); Object.assign(l, { status, label, error }); tell(l); };

  // ── Making them ───────────────────────────────────────────────────────────────────────────────
  // A lesson takes about 0.5 GB within seconds and up to 0.8 later. With this much free before each start, and starts far enough
  // apart to see what the last one took, all of them fit at their largest, also on a small server; one is always made.
  const SPARE = 5 * 2 ** 30, SETTLE = 10e3;
  const queue = [];
  let running = 0, ahead = 0, closing = false, quiet = 0; // until when nothing is tried, because there is no credit
  let started = 0, again = null;
  /** The line: first the lessons a student waits for (`asked`), in the order they asked, then those made ahead. */
  const lastAsked = () => queue.findLastIndex((x) => x.asked) + 1;
  function enqueue(l, asked = Boolean(st.viewers.get(l.id))) {
    if (queue.some((x) => x.id === l.id)) return;
    l.asked = asked; queue.splice(asked ? lastAsked() : queue.length, 0, l); pump();
  }
  /** Someone is waiting for it now: it goes before those made ahead. */
  function hurry(l) { const i = queue.findIndex((x) => x.id === l.id && !x.asked); if (i >= 0) enqueue(queue.splice(i, 1)[0], true); }
  /** One made ahead leaves half of the slots to students who wait, and is not made in the hours the model costs double. */
  const mayStart = (l) => l.asked || (ahead < Math.ceil(config.PARALLEL / 2) && !isDear(config.LESSON_MODEL));
  function pump() {
    while (!closing && Date.now() >= quiet && running < config.PARALLEL) {
      const i = queue.findIndex(mayStart);
      if (i < 0) return;
      if (running && (Date.now() - started < SETTLE || process.availableMemory() < SPARE)) { clearTimeout(again); again = setTimeout(pump, SETTLE).unref(); return; }
      const [l] = queue.splice(i, 1), early = l.asked ? 0 : 1;
      running++; ahead += early; started = Date.now();
      make(l).catch((e) => {
        if (closing) return;
        if (e.message === NO_CREDIT) { quiet = Date.now() + 9 * 60e3; log(`lesson ${l.id} (${l.title}) waits: ${NO_CREDIT}`); setState(l, 'waiting', 'Waiting: the AI account is out of credit'); l.asked = Boolean(st.viewers.get(l.id)); queue.splice(l.asked ? 0 : lastAsked(), 0, l); return; }
        log(`lesson ${l.id} (${l.title}): ${e.message}`); setState(l, 'failed', '', clip(e.message, 300));
      }).finally(() => { running--; ahead -= early; pump(); });
    }
  }

  const clock = setInterval(pump, 10 * 60e3);
  clock.unref();

  /** The subject a course is about: the one most of its ideas belong to. */
  function subjectOf(course) {
    const count = new Map();
    for (const id of course?.ideas || []) { const s = ideas.get(id)?.subject; if (s) count.set(s, (count.get(s) || 0) + 1); }
    return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  }
  async function notebookOf(subject, list) {
    const had = st.notebook.get(subject)?.body;
    if (had || !subject) return had || '';
    const r = await writeNotebook({ model: config.LESSON_MODEL, subject, lessons: list, log });
    appDb.recordUsage({ userId: 'app', kind: 'notebook', model: config.LESSON_MODEL, usage: r.usage, ms: r.ms });
    st.putNotebook.run(subject, r.text, Date.now());
    return r.text;
  }
  /** What the lesson agent is told: the topic, its place in the subject, and what it can build on. */
  async function briefOf(l) {
    const base = { model: config.LESSON_MODEL, voice: config.VOICE, library: DIR, topic: l.title, subject: l.subject, ...(ideas.path(l.subject).length && { zero: true }) };
    if (l.request) return { ...base, of: l.of, request: l.request };
    if (l.qid) return { ...base, question: safeJsonParse(textOf(join(dirOf(l.id), 'question.json')), null) };
    const about = (id) => { const x = st.topic.get(id, l.subject) || st.elsewhere.get(id, l.subject); return { name: ideas.nameOf(id), ...(x?.status === 'ready' && { id: x.id, summary: aboutOf(x).summary }) }; };
    // The course that asked for it first knows the order; without one, the subject's own list.
    const order = safeJsonParse(l.plan, null) || ideas.all().filter((x) => x.subject === l.subject).map((x) => x.id), list = [...new Set([...order, l.idea])], source = st.elsewhere.get(l.idea, l.subject);
    return { ...base, notebook: await notebookOf(l.subject, list.map(ideas.nameOf)), lessons: list.map((id) => ({ ...about(id), ...(id === l.idea && { here: true }) })), needs: ideas.needsOf(l.idea).map(about),
      ...(source && source.id !== l.id && { source: { id: source.id, subject: source.subject } }) };
  }
  async function make(l) {
    const dir = dirOf(l.id), t0 = Date.now();
    setState(l, 'making', 'Getting started'); // before anything is awaited: one that is off the queue and still 'waiting' would be queued again
    await mkdir(dir, { recursive: true });
    const from = l.of || (!existsSync(join(dir, 'session.json')) && !l.qid && st.elsewhere.get(l.idea, l.subject)?.id);
    if (from && !existsSync(join(dir, 'parts'))) for (const f of ['parts', 'quiz.json']) await cp(join(dirOf(from), f), join(dir, f), { recursive: true }).catch(() => {});
    if (!existsSync(join(dir, 'brief.json'))) await writeFile(join(dir, 'brief.json'), JSON.stringify(await briefOf(l), null, 1));
    const out = createWriteStream(join(dir, 'log.txt'), { flags: 'a' }), payer = l.user || 'app';
    out.on('error', (e) => log(`lesson ${l.id}: no log: ${e.message}`)); // a full disk must not take the server down
    let spent = 0, end = null;
    const r = await runEngine([dir], { log: out, onEvent(e) {
      if (e.type === 'stage' && e.label !== l.label) setState(l, 'making', e.label);
      else if (e.type === 'cost') {
        spent += Number(e.usd) || 0; st.spent.run(Number(e.usd) || 0, l.id);
        appDb.recordUsage({ userId: payer, kind: 'lesson-work', jobId: l.id, part: e.stage, model: e.model, usage: { ...e, cost: e.usd }, ms: e.ms });
      }
      else if (e.type === 'done' || e.type === 'failed') end = e;
    } });
    out.end();
    if (closing) return;
    const about = safeJsonParse(textOf(join(dir, 'about.json')), null);
    if (end?.type !== 'done' || !about) throw new Error(r.stalled ? 'nothing happened for too long' : end?.error || r.lastError || `it stopped (exit ${r.code})`);
    about.needIds = l.qid ? [] : (await ideas.resolve(about.needs || [], { subject: l.subject })).filter((id) => id && id !== l.idea);
    st.ready.run(l.qid || l.of ? about.title : l.title, JSON.stringify(about), Date.now(), l.id);
    Object.assign(l, st.get.get(l.id));
    const mins = (seconds) => `${Math.round(seconds / 60)} min`;
    log(`lesson ${l.id} (${l.title}, ${l.subject || 'a problem'}) is ready: ${mins(about.dur)} long, $${spent.toFixed(3)}, made in ${mins((Date.now() - t0) / 1000)}${spent > DEAR ? ' (DEAR: look at its log.txt)' : ''}`);
    tell(l);
    onReady(l, st.viewers.all(l.id).filter((v) => !st.seen.get(v.user, l.id).t).map((v) => v.user));
  }
  function add({ idea = '', subject = '', user = null, job = null, qid = null, mark = null, of = null, request = null, plan = null, title }) {
    const id = randomBytes(6).toString('hex');
    st.add.run(id, idea, subject, user, job, qid, mark, of, request, plan && JSON.stringify(plan), WAITING, clip(title, 120), Date.now());
    return st.get.get(id);
  }
  /** A student asked for it: it is in their list, and if it has to be made, it is made next. */
  function give(uid, l) {
    st.see.run(uid, l.id, Date.now());
    if (l.status === 'failed') setState(l, 'waiting', WAITING);
    if (l.status === 'waiting') { if (queue.some((x) => x.id === l.id)) hurry(l); else enqueue(l, true); }
    return public_(uid, st.get.get(l.id));
  }
  /** A lesson that has to be made costs the student a credit, also when it is made ahead for their course. */
  const spendCredit = (user) => appDb.recordUsage({ userId: user.id, kind: 'lesson', model: 'made' });
  function mayMake(user) {
    const x = quotaCheck(appDb, user, 'lesson');
    if (!x.ok) throw httpError(x.status, x.error);
    spendCredit(user);
  }
  const forTopic = (idea, course) => { const subject = (course && subjectOf(course)) || ideas.get(idea)?.subject || ''; return { subject, lesson: st.topic.get(idea, subject) }; };

  // A lesson recorded again with another voice (engine/lesson/cli.mjs) is as long as that voice takes.
  for (const l of st.done.all()) {
    const { dur, parts } = safeJsonParse(textOf(join(dirOf(l.id), 'about.json')), {}), a = aboutOf(l);
    if (dur && dur !== a.dur) st.told.run(JSON.stringify({ ...a, dur, parts }), l.id);
  }
  // Lessons that were being made when the server stopped go on where they were.
  for (const l of st.open.all()) enqueue(l);

  return {
    dirOf, canSee, subjectOf, get: (id) => st.get.get(String(id ?? '')) || null, about: aboutOf,
    shown: public_, mine: (uid) => { const titled = titlesFor(uid); return st.mine.all(uid).map((r) => own(uid, r, r, titled)); },
    /** The lesson on an idea as this course teaches it, as far as a plan needs it, or null while there is none. */
    topic: (idea, course = null) => { const { lesson: l } = forTopic(idea, course), a = l?.status === 'ready' ? aboutOf(l) : {}; return l ? { id: l.id, status: l.status, goal: a.goal, dur: a.dur } : null; },
    /** Opens the lesson on an idea; the first student to want it has it made. */
    open(user, { idea, course = null }) {
      const { subject, lesson } = forTopic(idea, course);
      if (lesson) return give(user.id, lesson);
      mayMake(user);
      return give(user.id, add({ idea, subject, plan: course?.ideas, title: ideas.nameOf(idea) }));
    },
    /** The lesson on a question of an upload: the student's own, or the one another student had made for the same question,
     *  finished or not. Nothing is awaited in here, so two who ask at once cannot both start one. */
    explain(user, job, question) {
      const had = st.asked.get(job.id, question.id), mark = questionMark(question, job.constants), same = !had && st.marked.get(mark);
      if (had || same) return give(user.id, had || same);
      mayMake(user);
      const l = add({ idea: question.ideas?.[0] || '', subject: job.subject || '', user: user.id, job: job.id, qid: question.id, mark, title: clip(question.text.split('\n')[0], 110) });
      mkdirSync(dirOf(l.id), { recursive: true });
      writeFileSync(join(dirOf(l.id), 'question.json'), JSON.stringify({ ...question, constants: job.constants || '', ...(job.file && { file: join(config.DATA, 'jobs', job.id, job.file) }) }));
      return give(user.id, l);
    },
    /** A lesson changed the way one student asked for it. It is theirs; everyone else keeps the lesson as it is. */
    version(user, id, request) {
      const l = st.get.get(id);
      if (!canSee(user.id, l) || l.status !== 'ready') throw httpError(409, 'That lesson is not finished yet.');
      mayMake(user);
      return give(user.id, add({ idea: l.idea, subject: l.subject, user: user.id, job: l.job, of: l.id, request: clip(request, 800), title: l.title }));
    },
    /** Keeps the next lessons of a plan ready: `next` is [{ idea, course }], what the student has not learned yet, in order.
     *  One that failed is paid for already; it is made again RETRIES times, and after that when a student opens it. */
    ahead(user, next) {
      let n = 0;
      if (!aheadOn()) return n;
      for (const { idea, course } of next.slice(0, AHEAD)) {
        const { subject, lesson } = forTopic(idea, course);
        if (lesson) {
          if (lesson.status === 'failed' && st.retry.run(lesson.id).changes) { setState(lesson, 'waiting', WAITING); enqueue(lesson); n++; }
          continue;
        }
        if (!quotaCheck(appDb, user, 'lesson').ok) break;
        spendCredit(user);
        enqueue(add({ idea, subject, plan: course?.ideas, title: ideas.nameOf(idea) })); n++;
      }
      return n;
    },
    progress(uid, id, t) {
      const l = st.get.get(id), dur = aboutOf(l).dur, s = st.seen.get(uid, id), done = dur && t >= WATCHED * dur;
      if (!l || !dur) return null;
      if (!s) st.see.run(uid, id, Date.now());
      st.progress.run(Math.min(t, dur), done ? 1 : 0, Date.now(), uid, id);
      if (done && !s?.done && l.idea) learner.record(uid, { kind: 'watched', ideas: [l.idea], job: id, ref: `lesson/${id}` });
      return { done: Boolean(done || s?.done) };
    },
    /** Out of the student's list; a lesson that only they had is deleted. */
    async remove(uid, id) {
      st.forget.run(uid, id);
      const l = st.get.get(id);
      if (l?.user !== uid || BUSY.includes(l.status) || st.viewers.get(id)) return;
      st.drop.run(id);
      await rm(dirOf(id), { recursive: true, force: true });
    },
    ink: (uid, id) => Object.fromEntries(st.ink.all(uid, id).map((r) => [r.part, safeJsonParse(r.strokes, [])])),
    setInk: (uid, id, part, strokes) => (strokes.length ? st.putInk.run(uid, id, part, JSON.stringify(strokes)) : st.dropInk.run(uid, id, part)),
    /** All the lesson says and shows, for the tutor. */
    text: (id) => textOf(join(dirOf(id), 'lesson.md')),
    stats: () => ({ running, waiting: queue.length }),
    /** Removes the folders of lessons that are gone. */
    async prune() {
      const have = new Set(st.ids.all().map((r) => r.id));
      let n = 0;
      for (const name of await readdir(DIR).catch(() => [])) {
        const s = !have.has(name) && await stat(join(DIR, name)).catch(() => null);
        if (s && Date.now() - s.mtimeMs > 2 * 3600e3) { await rm(join(DIR, name), { recursive: true, force: true }); n++; }
      }
      return n;
    },
    close() { closing = true; queue.length = 0; clearInterval(clock); },
  };
}
