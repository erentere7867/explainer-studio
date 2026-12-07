// The student's memory: what they told the app about themselves (level, year, field), their courses with exam dates,
// how they like to be taught, and the preferences they stated. What the app learns from their work is the learner
// model (app/learner.mjs). The tutor gets all of it; the lesson writer gets only the part that is in the lesson's
// cache key (`variant`), since written lessons are shared between students.
import { randomBytes } from 'node:crypto';

export const LEVELS = { 'high-school': 'High school', university: 'University', self: 'On my own' };
export const PACES = { slower: 'Slower', normal: 'Normal pace', faster: 'Faster' };
export const ORDERS = { examples: 'Examples first', theory: 'Theory first' };
export const LANGUAGES = { en: 'English', tr: 'Turkish' };
export const MAX_COURSES = 30, MAX_PREFERENCES = 20;

const fail = (message) => Object.assign(new Error(message), { status: 400 });
const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const oneOf = (v, set, what) => { if (v === '' || v == null) return ''; if (!Object.hasOwn(set, v)) throw fail(`${what}: choose one of ${Object.keys(set).join(', ')}`); return v; };

/** A calendar date "YYYY-MM-DD" that exists, or '' for none. */
export function examDate(v) {
  if (v === '' || v == null) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw fail('the exam date must be a real date, as YYYY-MM-DD');
  return m[0];
}

const who = (p) => {
  const year = p.year ? (p.level === 'high-school' ? `grade ${p.year}` : `year ${p.year}`) : '';
  const level = { 'high-school': 'High-school student', university: 'University student', self: 'Studies on their own' }[p.level] || '';
  return [[level, year].filter(Boolean).join(', '), p.major && `field: ${p.major}`].filter(Boolean).join('; ');
};
const SAYS = {
  'high-school': 'High-school student.', university: 'University student.', self: 'Studies on their own.',
  slower: 'Go slower: smaller steps, nothing skipped.', faster: 'Go faster: skip what is routine at their level.',
  examples: 'Start from a worked example, then the idea behind it.', theory: 'Give the idea first, then the worked example.',
};
const teaching = (p) => [SAYS[p.pace], SAYS[p.order]].filter(Boolean).join(' ');

/** The part of the profile a written lesson depends on: '' for a student who set nothing (the lesson everyone shares). */
export const lessonVariant = (p) => [p?.level, p?.pace !== 'normal' && p?.pace, p?.order].filter(Boolean).join('|');
/** What the lesson writer is told, from the variant alone: a lesson is cached under exactly what it was written for. */
export const lessonText = (variant) => String(variant || '').split('|').map((k) => SAYS[k]).filter(Boolean).join(' ');

/** What the tutor is told about the student (`today` "YYYY-MM-DD" gives the exam dates their meaning). */
export function tutorText({ profile: p, courses, preferences }, today = '') {
  const list = courses.map((c) => (c.exam ? `${c.name} (exam ${c.exam})` : c.name)).join(', ');
  return [
    who(p) && `${who(p)}.`,
    list && `Courses: ${list}.${today && courses.some((c) => c.exam) ? ` Today is ${today}.` : ''}`,
    teaching(p),
    p.language && p.language !== 'en' && `Answer in ${LANGUAGES[p.language]}, keeping technical terms in English as well.`,
    preferences.length && `They asked: ${preferences.map((x) => x.text).join('; ')}.`,
  ].filter(Boolean).join(' ');
}

export function openMemory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS student_profile (
      user_id TEXT PRIMARY KEY, level TEXT NOT NULL DEFAULT '', year INTEGER, major TEXT NOT NULL DEFAULT '',
      pace TEXT NOT NULL DEFAULT 'normal', teach_order TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'en',
      onboarded_at INTEGER, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, exam TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, UNIQUE (user_id, name)
    );
    CREATE TABLE IF NOT EXISTS preferences (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_preferences_user ON preferences(user_id, created_at);`);
  const q = (sql) => db.prepare(sql);
  const st = {
    profile: q('SELECT * FROM student_profile WHERE user_id = ?'),
    putProfile: q(`INSERT INTO student_profile (user_id, level, year, major, pace, teach_order, language, onboarded_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET level = excluded.level, year = excluded.year, major = excluded.major, pace = excluded.pace,
        teach_order = excluded.teach_order, language = excluded.language, onboarded_at = excluded.onboarded_at, updated_at = excluded.updated_at`),
    courses: q('SELECT id, name, exam FROM courses WHERE user_id = ? ORDER BY created_at, rowid'),
    course: q('SELECT id, name, exam FROM courses WHERE user_id = ? AND id = ?'),
    courseNamed: q('SELECT id FROM courses WHERE user_id = ? AND name = ?'),
    addCourse: q('INSERT INTO courses (id, user_id, name, exam, created_at) VALUES (?, ?, ?, ?, ?)'),
    setCourse: q('UPDATE courses SET name = ?, exam = ? WHERE user_id = ? AND id = ?'),
    dropCourse: q('DELETE FROM courses WHERE user_id = ? AND id = ?'),
    preferences: q('SELECT id, text FROM preferences WHERE user_id = ? ORDER BY created_at, rowid'),
    addPreference: q('INSERT INTO preferences (id, user_id, text, created_at) VALUES (?, ?, ?, ?)'),
    dropPreference: q('DELETE FROM preferences WHERE user_id = ? AND id = ?'),
  };
  const id = () => randomBytes(6).toString('hex');
  const profile = (uid) => {
    const r = st.profile.get(uid);
    return { level: r?.level || '', year: r?.year || null, major: r?.major || '', pace: r?.pace || 'normal', order: r?.teach_order || '',
      language: r?.language || 'en', onboarded: Boolean(r?.onboarded_at) };
  };
  const get = (uid) => ({ profile: profile(uid), courses: st.courses.all(uid), preferences: st.preferences.all(uid) });
  const courseName = (uid, raw, except = null) => {
    const name = line(raw, 80);
    if (!name) throw fail('name the course');
    const same = st.courseNamed.get(uid, name);
    if (same && same.id !== except) throw Object.assign(new Error(`you already have a course named ${name}`), { status: 409 });
    return name;
  };

  return {
    get,
    /** Changes the given fields of the profile; `onboarded: true` marks the first-run questions as answered or skipped. */
    setProfile(uid, patch = {}) {
      const p = profile(uid), r = st.profile.get(uid), has = (k) => Object.hasOwn(patch, k);
      const before = p.level;
      if (has('level')) p.level = oneOf(patch.level, LEVELS, 'level');
      if (p.level !== before) p.year = null; // grade 11 is not year 11 of university
      if (has('year')) {
        const y = patch.year === '' || patch.year == null ? null : Number(patch.year);
        if (y !== null && !(Number.isInteger(y) && y >= 1 && y <= 12)) throw fail('the year must be a whole number from 1 to 12');
        p.year = y;
      }
      if (has('major')) p.major = line(patch.major, 80);
      if (has('pace')) p.pace = oneOf(patch.pace, PACES, 'pace') || 'normal';
      if (has('order')) p.order = oneOf(patch.order, ORDERS, 'order');
      if (has('language')) p.language = oneOf(patch.language, LANGUAGES, 'language') || 'en';
      if (p.level === 'self') p.year = null;
      const now = Date.now();
      st.putProfile.run(uid, p.level, p.year, p.major, p.pace, p.order, p.language, r?.onboarded_at || (patch.onboarded === true ? now : null), now);
      return get(uid);
    },
    addCourse(uid, { name, exam } = {}) {
      if (st.courses.all(uid).length >= MAX_COURSES) throw fail(`${MAX_COURSES} courses at most`);
      const row = [id(), uid, courseName(uid, name), examDate(exam), Date.now()];
      st.addCourse.run(...row);
      return st.course.get(uid, row[0]);
    },
    /** Renames a course or moves its exam (`exam: ''` clears it); null when the course is not this student's. */
    updateCourse(uid, courseId, patch = {}) {
      const c = st.course.get(uid, courseId);
      if (!c) return null;
      st.setCourse.run(Object.hasOwn(patch, 'name') ? courseName(uid, patch.name, c.id) : c.name, Object.hasOwn(patch, 'exam') ? examDate(patch.exam) : c.exam, uid, c.id);
      return st.course.get(uid, c.id);
    },
    removeCourse: (uid, courseId) => st.dropCourse.run(uid, courseId).changes > 0,
    addPreference(uid, raw) {
      const text = line(raw, 200);
      if (!text) throw fail('say what you prefer');
      if (st.preferences.all(uid).length >= MAX_PREFERENCES) throw fail(`${MAX_PREFERENCES} preferences at most; remove one first`);
      const row = [id(), uid, text, Date.now()];
      st.addPreference.run(...row);
      return { id: row[0], text };
    },
    removePreference: (uid, prefId) => st.dropPreference.run(uid, prefId).changes > 0,
    lessonVariant: (uid) => lessonVariant(profile(uid)),
    /** `tz`: the student's clock, in minutes behind UTC (Date#getTimezoneOffset), so "today" is their day. */
    tutorText: (uid, tz = 0) => tutorText(get(uid), new Date(Date.now() - tz * 60e3).toISOString().slice(0, 10)),
  };
}
