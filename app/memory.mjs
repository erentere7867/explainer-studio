// Student memory: who they are, their courses (what each covers, its exams) and the notes the agent keeps about them.
import { randomBytes } from 'node:crypto';
import { httpError } from './http.mjs';
import { dayOf } from './learner.mjs';
import { clip, openSqlite } from './sqlite.mjs';

export const LEVELS = { 'high-school': 'High school', university: 'University', self: 'On my own' };
export const GOALS = { learn: 'Learn something new', exam: 'Pass my exams', homework: 'Get help with homework', top: 'Be the top student' };
export const LANGUAGES = { en: 'English', tr: 'Turkish' };
export const KINDS = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
export const NOTE_CHARS = 200, NOTES_CHARS = 1200;
const MAX_COURSES = 30, MAX_EXAMS = 12, MAX_IDEAS = 60;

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

export const upcoming = (exams, today) => exams.filter((e) => e.date >= today);
export const examName = (e) => e.title || KINDS[e.kind] || 'Exam';

export function openMemory(dbArg) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`
    CREATE TABLE IF NOT EXISTS student_profile (user_id TEXT PRIMARY KEY, level TEXT NOT NULL DEFAULT '', year INTEGER, major TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'en', onboarded_at INTEGER, updated_at INTEGER NOT NULL, goal TEXT NOT NULL DEFAULT '', minutes INTEGER, rest TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, exam TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (user_id, name));
    CREATE TABLE IF NOT EXISTS exams (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'exam', title TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_exams_user ON exams(user_id, date);
    CREATE TABLE IF NOT EXISTS preferences (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL, course_id TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS idx_preferences_user ON preferences(user_id, created_at);
    CREATE TABLE IF NOT EXISTS course_ideas (course TEXT NOT NULL, idea TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY (course, idea));`);
  const id = () => randomBytes(6).toString('hex');
  const st = {
    profile: q('SELECT * FROM student_profile WHERE user_id = ?'),
    putProfile: q('INSERT INTO student_profile (user_id, level, year, major, language, onboarded_at, updated_at, goal, minutes, rest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET level=excluded.level, year=excluded.year, major=excluded.major, language=excluded.language, onboarded_at=excluded.onboarded_at, updated_at=excluded.updated_at, goal=excluded.goal, minutes=excluded.minutes, rest=excluded.rest'),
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
    ideasOf: q('SELECT idea FROM course_ideas WHERE course = ? ORDER BY pos'), dropIdeas: q('DELETE FROM course_ideas WHERE course = ?'), addIdea: q('INSERT OR IGNORE INTO course_ideas (course, idea, pos) VALUES (?, ?, ?)'),
  };
  const profile = (uid) => {
    const r = st.profile.get(uid);
    return { level: r?.level || '', year: r?.year || null, major: r?.major || '', language: r?.language || 'en', onboarded: Boolean(r?.onboarded_at),
      goal: r?.goal || '', minutes: r?.minutes || null, rest: [...(r?.rest || '')].map(Number) };
  };
  const pub = ({ course_id, ...e }) => ({ ...e, courseId: course_id });
  const withExams = (c, all, today) => { const exams = all.filter((e) => e.course_id === c.id).map(({ course_id, ...e }) => e); return { ...c, exam: upcoming(exams, today)[0]?.date || '', exams, ideas: st.ideasOf.all(c.id).map((r) => r.idea) }; };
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
    get, courses, course, addExam, languageOf: (uid) => profile(uid).language,
    setProfile(uid, patch = {}) {
      const p = profile(uid), r = st.profile.get(uid), has = (k) => Object.hasOwn(patch, k), before = p.level;
      if (has('level')) p.level = oneOf(patch.level, LEVELS, 'level');
      if (p.level !== before) p.year = null;
      if (has('year')) {
        const y = patch.year === '' || patch.year == null ? null : Number(patch.year);
        if (y !== null && !(Number.isInteger(y) && y >= 1 && y <= 13)) throw fail('the year must be a whole number from 1 to 13');
        p.year = y;
      }
      if (has('major')) p.major = clip(patch.major, 80);
      if (has('language')) p.language = oneOf(patch.language, LANGUAGES, 'language') || 'en';
      if (p.level === 'self') p.year = null;
      if (has('goal')) p.goal = oneOf(patch.goal, GOALS, 'goal');
      if (has('minutes')) {
        const n = patch.minutes == null ? null : Number(patch.minutes);
        if (n !== null && !(Number.isInteger(n) && n >= 10 && n <= 480)) throw fail('study time is 10 to 480 minutes a day');
        p.minutes = n;
      }
      if (has('rest')) {
        const days = [...new Set(Array.isArray(patch.rest) ? patch.rest : [])];
        if (days.length > 6 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw fail('keep at least one day to study');
        p.rest = days.sort();
      }
      const now = Date.now();
      st.putProfile.run(uid, p.level, p.year, p.major, p.language, r?.onboarded_at || (patch.onboarded === true ? now : null), now, p.goal, p.minutes, p.rest.join(''));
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
      st.dropExamsOf.run(uid, courseId); st.dropPreferencesOf.run(uid, courseId); st.dropIdeas.run(courseId);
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
    /** What a course covers, in syllabus order. `replace` starts the list again, `first` puts these before what is there (a
     *  syllabus says the order); otherwise new ideas join its end. */
    setIdeas(uid, courseId, given, { replace = false, first = false } = {}) {
      if (!st.course.get(uid, courseId)) return null;
      tx(() => {
        const ids = first ? [...new Set([...given, ...st.ideasOf.all(courseId).map((r) => r.idea)])] : given;
        if (replace || first) st.dropIdeas.run(courseId);
        const from = st.ideasOf.all(courseId).length;
        ids.slice(0, Math.max(0, MAX_IDEAS - from)).forEach((idea, i) => st.addIdea.run(courseId, idea, from + i));
      });
      return course(uid, courseId);
    },
    removeIdea(uid, courseId, idea) { return st.course.get(uid, courseId) ? q('DELETE FROM course_ideas WHERE course = ? AND idea = ?').run(courseId, idea).changes > 0 : false; },
  };
}
