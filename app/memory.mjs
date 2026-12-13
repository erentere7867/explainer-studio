// Student memory: profile, courses, multiple exams per course, preferences/notes, and lesson cache variant.
import { randomBytes } from 'node:crypto';
import { httpError } from './http.mjs';
import { clip, openSqlite } from './sqlite.mjs';

export const LEVELS = { 'high-school': 'High school', university: 'University', self: 'On my own' };
export const PACES = { slower: 'Slower', normal: 'Normal pace', faster: 'Faster' };
export const ORDERS = { examples: 'Examples first', theory: 'Theory first' };
export const LANGUAGES = { en: 'English', tr: 'Turkish' };
export const KINDS = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
export const PLAN_KINDS = { lesson: 'Lesson', drill: 'Drill', mock: 'Mock Exam', review: 'Review', notes: 'Notes' };
export const NOTE_CHARS = 200, NOTES_CHARS = 1200;
const MAX_COURSES = 30, MAX_EXAMS = 12, MAX_PLAN_ITEMS = 40;

const fail = (message) => httpError(400, message);
const WORDS = new Set('the and for with that this they them their from are was has have not but its into when than then all any can will also only about student wants want prefers prefer likes like in on of to is it be as at by or an so do no'.split(' '));
const words = (t) => new Set((String(t).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).filter((w) => !WORDS.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));
const oneOf = (v, set, what) => { if (v === '' || v == null) return ''; if (!Object.hasOwn(set, v)) throw fail(`${what}: choose one of ${Object.keys(set).join(', ')}`); return v; };

export function alike(a, b) {
  const x = words(a), y = words(b), shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 2 && shared / Math.min(x.size, y.size) >= 0.6;
}

function examDate(v) {
  if (v === '' || v == null) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw fail('the exam date must be a real date, as YYYY-MM-DD');
  return m[0];
}

export const dayOf = (tz = 0, at = Date.now()) => new Date(at - (Number(tz) || 0) * 60e3).toISOString().slice(0, 10);
export const upcoming = (exams, today) => exams.filter((e) => e.date >= today);
export const examName = (e) => e.title || KINDS[e.kind] || 'Exam';

const SAYS = {
  'high-school': 'High-school student.', university: 'University student.', self: 'Studies on their own.',
  slower: 'Go slower: smaller steps, nothing skipped.', faster: 'Go faster: skip what is routine at their level.',
  examples: 'Start from a worked example, then the idea behind it.', theory: 'Give the idea first, then the worked example.',
};
const who = (p) => {
  const year = p.year ? (p.level === 'high-school' ? `grade ${p.year}` : `year ${p.year}`) : '';
  const level = { 'high-school': 'High-school student', university: 'University student', self: 'Studies on their own' }[p.level] || '';
  return [[level, year].filter(Boolean).join(', '), p.major && `field: ${p.major}`].filter(Boolean).join('; ');
};

export const lessonVariant = (p) => [p?.level, p?.pace !== 'normal' && p?.pace, p?.order].filter(Boolean).join('|');
export const lessonText = (variant) => String(variant || '').split('|').map((k) => SAYS[k]).filter(Boolean).join(' ');

export function tutorText({ profile: p, courses, preferences }, today = '', courseId = '') {
  const asked = preferences.filter((x) => !x.course || !courseId || x.course === courseId)
    .map((x) => { const of = x.course && x.course !== courseId && courses.find((c) => c.id === x.course)?.name; return of ? `${x.text} (for ${of})` : x.text; });
  const ahead = (c) => upcoming(c.exams || [], today || '').map((e) => `${examName(e).toLowerCase()} ${e.date}`).join(', ');
  const list = courses.map((c) => (ahead(c) ? `${c.name} (${ahead(c)})` : c.name)).join(', ');
  return [
    who(p) && `${who(p)}.`,
    list && `Courses: ${list}.${today && courses.some(ahead) ? ` Today is ${today}.` : ''}`,
    [SAYS[p.pace], SAYS[p.order]].filter(Boolean).join(' '),
    p.language && p.language !== 'en' && `Answer in ${LANGUAGES[p.language]}, keeping technical terms in English as well.`,
    asked.length && `Remembered about them: ${asked.join('; ')}.`,
  ].filter(Boolean).join(' ');
}

export function openMemory(dbArg) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`
    CREATE TABLE IF NOT EXISTS student_profile (user_id TEXT PRIMARY KEY, level TEXT NOT NULL DEFAULT '', year INTEGER, major TEXT NOT NULL DEFAULT '', pace TEXT NOT NULL DEFAULT 'normal', teach_order TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'en', onboarded_at INTEGER, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, exam TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (user_id, name));
    CREATE TABLE IF NOT EXISTS exams (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'exam', title TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_exams_user ON exams(user_id, date);
    CREATE TABLE IF NOT EXISTS preferences (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL, course_id TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS idx_preferences_user ON preferences(user_id, created_at);
    CREATE TABLE IF NOT EXISTS study_plan (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'lesson', target_date TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '', concept TEXT NOT NULL DEFAULT '', job_id TEXT NOT NULL DEFAULT '', part TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_study_plan_course ON study_plan(user_id, course_id, done, target_date, sort_order);`);
  if (!q('PRAGMA table_info(preferences)').all().some((c) => c.name === 'course_id')) db.exec("ALTER TABLE preferences ADD COLUMN course_id TEXT NOT NULL DEFAULT ''");
  // Migrate legacy single-exam column on courses into exams rows.
  db.exec(`INSERT INTO exams (id, user_id, course_id, kind, title, date, created_at)
    SELECT lower(hex(randomblob(6))), user_id, id, 'exam', '', exam, created_at FROM courses WHERE exam != '';
    UPDATE courses SET exam = '' WHERE exam != '';`);
  const id = () => randomBytes(6).toString('hex');
  const st = {
    profile: q('SELECT * FROM student_profile WHERE user_id = ?'),
    putProfile: q('INSERT INTO student_profile (user_id, level, year, major, pace, teach_order, language, onboarded_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET level=excluded.level, year=excluded.year, major=excluded.major, pace=excluded.pace, teach_order=excluded.teach_order, language=excluded.language, onboarded_at=excluded.onboarded_at, updated_at=excluded.updated_at'),
    courses: q('SELECT id, name FROM courses WHERE user_id = ? ORDER BY created_at, rowid'),
    course: q('SELECT id, name FROM courses WHERE user_id = ? AND id = ?'),
    courseNamed: q('SELECT id FROM courses WHERE user_id = ? AND name = ?'),
    addCourse: q("INSERT INTO courses (id, user_id, name, exam, created_at) VALUES (?, ?, ?, '', ?)"),
    setCourse: q('UPDATE courses SET name = ? WHERE user_id = ? AND id = ?'),
    dropCourse: q('DELETE FROM courses WHERE user_id = ? AND id = ?'),
    exams: q('SELECT id, course_id, kind, title, date FROM exams WHERE user_id = ? ORDER BY date, created_at, rowid'),
    exam: q('SELECT id, course_id, kind, title, date FROM exams WHERE user_id = ? AND id = ?'),
    addExam: q('INSERT INTO exams (id, user_id, course_id, kind, title, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    setExam: q('UPDATE exams SET kind = ?, title = ?, date = ? WHERE user_id = ? AND id = ?'),
    dropExam: q('DELETE FROM exams WHERE user_id = ? AND id = ?'),
    dropExamsOf: q('DELETE FROM exams WHERE user_id = ? AND course_id = ?'),
    preferences: q('SELECT id, text, course_id AS course FROM preferences WHERE user_id = ? ORDER BY created_at, rowid'),
    addPreference: q('INSERT INTO preferences (id, user_id, text, created_at, course_id) VALUES (?, ?, ?, ?, ?)'),
    setPreference: q('UPDATE preferences SET text = ?, course_id = ? WHERE user_id = ? AND id = ?'),
    dropPreferencesOf: q('DELETE FROM preferences WHERE user_id = ? AND course_id = ?'),
    dropPreference: q('DELETE FROM preferences WHERE user_id = ? AND id = ?'),
    planOfCourse: q("SELECT id, course_id AS courseId, title, kind, target_date AS targetDate, topic, concept, job_id AS jobId, part, done, sort_order AS sortOrder, created_at AS createdAt FROM study_plan WHERE user_id = ? AND course_id = ? ORDER BY done ASC, CASE WHEN target_date = '' THEN 1 ELSE 0 END ASC, target_date ASC, sort_order ASC, created_at ASC"),
    allPlanItems: q("SELECT id, course_id AS courseId, title, kind, target_date AS targetDate, topic, concept, job_id AS jobId, part, done, sort_order AS sortOrder, created_at AS createdAt FROM study_plan WHERE user_id = ? ORDER BY done ASC, CASE WHEN target_date = '' THEN 1 ELSE 0 END ASC, target_date ASC, sort_order ASC, created_at ASC"),
    planItem: q('SELECT id, course_id AS courseId, title, kind, target_date AS targetDate, topic, concept, job_id AS jobId, part, done, sort_order AS sortOrder, created_at AS createdAt FROM study_plan WHERE user_id = ? AND id = ?'),
    addPlanItem: q('INSERT INTO study_plan (id, user_id, course_id, title, kind, target_date, topic, concept, job_id, part, done, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updatePlanItem: q('UPDATE study_plan SET title = ?, kind = ?, target_date = ?, done = ? WHERE user_id = ? AND id = ?'),
    dropPlanItem: q('DELETE FROM study_plan WHERE user_id = ? AND id = ?'),
    dropPlanOfCourse: q('DELETE FROM study_plan WHERE user_id = ? AND course_id = ?'),
    dropOpenPlanOfCourse: q('DELETE FROM study_plan WHERE user_id = ? AND course_id = ? AND done = 0'),
  };
  const profile = (uid) => {
    const r = st.profile.get(uid);
    return { level: r?.level || '', year: r?.year || null, major: r?.major || '', pace: r?.pace || 'normal', order: r?.teach_order || '', language: r?.language || 'en', onboarded: Boolean(r?.onboarded_at) };
  };
  const pub = ({ course_id, ...e }) => ({ ...e, courseId: course_id });
  const withExams = (c, all, today) => { const exams = all.filter((e) => e.course_id === c.id).map(({ course_id, ...e }) => e); return { ...c, exam: upcoming(exams, today)[0]?.date || '', exams }; };
  const courses = (uid, today = dayOf()) => { const all = st.exams.all(uid); return st.courses.all(uid).map((c) => withExams(c, all, today)); };
  const course = (uid, cid, today = dayOf()) => { const c = st.course.get(uid, cid); return c ? withExams(c, st.exams.all(uid), today) : null; };
  const usedChars = (notes) => notes.reduce((n, x) => n + x.text.length, 0);
  const get = (uid, tz = 0) => ({ profile: profile(uid), courses: courses(uid, dayOf(tz)), preferences: st.preferences.all(uid) });
  const examFields = (patch, was = { kind: 'exam', title: '', date: '' }) => {
    const has = (k) => Object.hasOwn(patch, k), date = has('date') ? examDate(patch.date) : was.date;
    if (!date) throw fail('give the exam a date, as YYYY-MM-DD');
    return [has('kind') ? oneOf(patch.kind, KINDS, 'kind') || 'exam' : was.kind, has('title') ? clip(patch.title, 60) : was.title, date];
  };
  const addExam = (uid, courseId, fields) => {
    const c = st.course.get(uid, courseId);
    if (!c) return null;
    if (st.exams.all(uid).filter((e) => e.course_id === c.id).length >= MAX_EXAMS) throw fail(`${MAX_EXAMS} exams a course at most; remove one first`);
    const row = [id(), uid, c.id, ...examFields(fields), Date.now()];
    st.addExam.run(...row);
    return pub(st.exam.get(uid, row[0]));
  };
  const courseName = (uid, raw, except = null) => {
    const name = clip(raw, 80);
    if (!name) throw fail('name the course');
    const same = st.courseNamed.get(uid, name);
    if (same && same.id !== except) throw httpError(409, `you already have a course named ${name}`);
    return name;
  };

  return {
    get, courses, course, addExam,
    setProfile(uid, patch = {}) {
      const p = profile(uid), r = st.profile.get(uid), has = (k) => Object.hasOwn(patch, k), before = p.level;
      if (has('level')) p.level = oneOf(patch.level, LEVELS, 'level');
      if (p.level !== before) p.year = null;
      if (has('year')) {
        const y = patch.year === '' || patch.year == null ? null : Number(patch.year);
        if (y !== null && !(Number.isInteger(y) && y >= 1 && y <= 12)) throw fail('the year must be a whole number from 1 to 12');
        p.year = y;
      }
      if (has('major')) p.major = clip(patch.major, 80);
      if (has('pace')) p.pace = oneOf(patch.pace, PACES, 'pace') || 'normal';
      if (has('order')) p.order = oneOf(patch.order, ORDERS, 'order');
      if (has('language')) p.language = oneOf(patch.language, LANGUAGES, 'language') || 'en';
      if (p.level === 'self') p.year = null;
      const now = Date.now();
      st.putProfile.run(uid, p.level, p.year, p.major, p.pace, p.order, p.language, r?.onboarded_at || (patch.onboarded === true ? now : null), now);
      return get(uid);
    },
    addCourse(uid, { name, exam } = {}, tz = 0) {
      if (st.courses.all(uid).length >= MAX_COURSES) throw fail(`${MAX_COURSES} courses at most`);
      const row = [id(), uid, courseName(uid, name), Date.now()], date = examDate(exam);
      st.addCourse.run(...row);
      if (date) addExam(uid, row[0], { date });
      return course(uid, row[0], dayOf(tz));
    },
    updateCourse(uid, courseId, patch = {}, tz = 0) {
      const today = dayOf(tz), c = course(uid, courseId, today);
      if (!c) return null;
      if (Object.hasOwn(patch, 'name')) st.setCourse.run(courseName(uid, patch.name, c.id), uid, c.id);
      if (Object.hasOwn(patch, 'exam')) {
        const date = examDate(patch.exam), next = upcoming(c.exams, today)[0];
        if (next && date) st.setExam.run(next.kind, next.title, date, uid, next.id);
        else if (next) st.dropExam.run(uid, next.id);
        else if (date) addExam(uid, c.id, { date });
      }
      return course(uid, c.id, today);
    },
    removeCourse(uid, courseId) {
      if (!st.dropCourse.run(uid, courseId).changes) return false;
      st.dropExamsOf.run(uid, courseId); st.dropPreferencesOf.run(uid, courseId); st.dropPlanOfCourse.run(uid, courseId);
      return true;
    },
    exams: (uid) => st.exams.all(uid).map(pub),
    setExam(uid, examId, patch = {}) {
      const e = st.exam.get(uid, examId);
      if (!e) return null;
      st.setExam.run(...examFields(patch, e), uid, e.id);
      return pub(st.exam.get(uid, e.id));
    },
    removeExam: (uid, examId) => st.dropExam.run(uid, examId).changes > 0,
    addPreference(uid, raw) {
      const text = clip(raw, NOTE_CHARS);
      if (!text) throw fail('say what you prefer');
      if (usedChars(st.preferences.all(uid)) + text.length > NOTES_CHARS) throw fail('There is no room for another note; remove one first');
      const row = [id(), uid, text, Date.now(), ''];
      st.addPreference.run(...row);
      return { id: row[0], text, course: '' };
    },
    curate(uid, ops) {
      const now = st.preferences.all(uid), next = now.map((x) => ({ ...x })), done = [], fresh = [];
      const listed = () => (now.length ? ` The notes now: ${now.map((x) => `[${x.id}] ${x.text}`).join(' | ')}` : '');
      const at = (ref) => { const i = next.findIndex((x) => x.id === String(ref ?? '').trim()); if (i < 0) throw fail(`no note with the id "${clip(ref, 20)}".${listed() || ' Nothing is saved yet.'}`); return i; };
      const said = (op) => {
        const text = clip(op.text, 1000);
        if (!text) throw fail(`"${op.action}" needs the note's text`);
        if (text.length > NOTE_CHARS) throw fail(`a note is at most ${NOTE_CHARS} characters; this one is ${text.length}. Say it more shortly.`);
        return text;
      };
      for (const op of ops) {
        if (op.action === 'remove') { const [x] = next.splice(at(op.id), 1); done.push({ action: 'remove', text: x.text }); }
        else if (op.action === 'rewrite') { const x = next[at(op.id)], was = x.text; Object.assign(x, { text: said(op), ...(op.course != null && { course: op.course }), changed: true }); done.push({ action: 'rewrite', text: x.text, was }); }
        else if (op.action === 'add') { const x = { id: id(), text: said(op), course: op.course || '', made: true }; next.push(x); fresh.push(x); done.push({ action: 'add', text: x.text }); }
        else throw fail('action is one of add, rewrite, remove');
      }
      for (const x of fresh) {
        const twin = next.find((y) => y !== x && (!x.course || !y.course || x.course === y.course) && alike(x.text, y.text));
        if (twin) throw fail(`"${x.text}" says much the same as the note [${twin.id}] "${twin.text}". Nothing was saved. Rewrite [${twin.id}] so that one note says both, or leave it as it is.`);
      }
      const used = usedChars(next);
      if (used > NOTES_CHARS && used > usedChars(now)) throw fail(`no room: the notes would take ${used} of ${NOTES_CHARS} characters. Nothing was saved. In one call, remove or shorten notes that matter less and make this change again.${listed()}`);
      tx(() => {
        for (const x of now) if (!next.some((y) => y.id === x.id)) st.dropPreference.run(uid, x.id);
        let t = Date.now();
        for (const x of next) { if (x.made) st.addPreference.run(x.id, uid, x.text, t++, x.course); else if (x.changed) st.setPreference.run(x.text, x.course, uid, x.id); }
      });
      return { done, used, max: NOTES_CHARS };
    },
    removePreference: (uid, prefId) => st.dropPreference.run(uid, prefId).changes > 0,
    plan: (uid, courseId) => st.planOfCourse.all(uid, courseId).map((x) => ({ ...x, done: Boolean(x.done) })),
    allPlans: (uid) => st.allPlanItems.all(uid).map((x) => ({ ...x, done: Boolean(x.done) })),
    addPlanItem(uid, courseId, item = {}) {
      if (!st.course.get(uid, courseId)) return null;
      const cur = st.planOfCourse.all(uid, courseId);
      if (cur.length >= MAX_PLAN_ITEMS) throw fail(`at most ${MAX_PLAN_ITEMS} plan steps per course`);
      const title = clip(item.title, 140);
      if (!title) throw fail('give the study step a title');
      const kind = Object.hasOwn(PLAN_KINDS, item.kind) ? item.kind : 'lesson';
      const targetDate = item.targetDate ? examDate(item.targetDate) : '';
      const rowId = id();
      st.addPlanItem.run(rowId, uid, courseId, title, kind, targetDate, clip(item.topic || '', 160), clip(item.concept || '', 80),
        clip(item.jobId || '', 24), clip(item.part || '', 40), item.done ? 1 : 0, Number(item.sortOrder ?? cur.length) || 0, Date.now());
      const out = st.planItem.get(uid, rowId);
      return out ? { ...out, done: Boolean(out.done) } : null;
    },
    replacePlan(uid, courseId, items = [], { keepDone = true } = {}) {
      if (!st.course.get(uid, courseId)) return null;
      const list = (Array.isArray(items) ? items : []).slice(0, MAX_PLAN_ITEMS).map((it, i) => {
        const title = clip(it?.title, 140);
        if (!title) return null;
        return {
          id: id(), title, kind: Object.hasOwn(PLAN_KINDS, it.kind) ? it.kind : 'lesson',
          targetDate: it.targetDate ? examDate(it.targetDate) : '', topic: clip(it.topic || '', 160),
          concept: clip(it.concept || '', 80), jobId: clip(it.jobId || '', 24), part: clip(it.part || '', 40),
          done: it.done ? 1 : 0, sortOrder: i,
        };
      }).filter(Boolean);
      tx(() => {
        if (keepDone) st.dropOpenPlanOfCourse.run(uid, courseId); else st.dropPlanOfCourse.run(uid, courseId);
        let now = Date.now();
        for (const it of list) st.addPlanItem.run(it.id, uid, courseId, it.title, it.kind, it.targetDate, it.topic, it.concept, it.jobId, it.part, it.done, it.sortOrder, now++);
      });
      return st.planOfCourse.all(uid, courseId).map((x) => ({ ...x, done: Boolean(x.done) }));
    },
    updatePlanItem(uid, itemId, patch = {}) {
      const cur = st.planItem.get(uid, itemId);
      if (!cur) return null;
      const title = Object.hasOwn(patch, 'title') ? clip(patch.title, 140) || cur.title : cur.title;
      const kind = Object.hasOwn(patch, 'kind') && Object.hasOwn(PLAN_KINDS, patch.kind) ? patch.kind : cur.kind;
      const targetDate = Object.hasOwn(patch, 'targetDate') ? (patch.targetDate ? examDate(patch.targetDate) : '') : cur.targetDate;
      const done = Object.hasOwn(patch, 'done') ? (patch.done ? 1 : 0) : cur.done;
      st.updatePlanItem.run(title, kind, targetDate, done, uid, itemId);
      const out = st.planItem.get(uid, itemId);
      return out ? { ...out, done: Boolean(out.done) } : null;
    },
    removePlanItem: (uid, itemId) => st.dropPlanItem.run(uid, itemId).changes > 0,
    lessonVariant: (uid) => lessonVariant(profile(uid)),
    tutorText: (uid, tz = 0, courseId = '') => tutorText(get(uid, tz), dayOf(tz), courseId),
  };
}
