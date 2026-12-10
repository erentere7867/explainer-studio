// Study reminders: one-off or repeating, kept in SQLite, fired by one timer armed for the next due reminder and
// handed to `deliver` (the server sends it to the student's open pages and, as a notification, to their devices). A
// fired reminder stays listed under `recent` for a day. Repeats keep their local time of day: give `tz` as an IANA
// zone name to stay right across daylight-saving changes; minutes behind UTC (Date#getTimezoneOffset) give a fixed
// offset.
import { randomBytes } from 'node:crypto';
import { httpError } from './http.mjs';
import { clip, openSqlite } from './sqlite.mjs';

export const REPEATS = ['daily', 'weekdays', 'weekly'];
const DAY = 864e5, MAX_PER_USER = 50, RECENT_MS = DAY, LATE_MS = 12 * 3600e3, MAX_TIMER = 2 ** 31 - 1;
const PARTS = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' };

const validZone = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

/** Minutes the zone is behind UTC at instant `at` (Date#getTimezoneOffset's sign): `tz` is an IANA name or minutes. */
export function zoneOffset(tz, at) {
  if (typeof tz !== 'string') return Number(tz) || 0;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, ...PARTS }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Math.round((at - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)) / 6e4);
}

/** The first fire of a repeating reminder after `now`, at the same local time of day as `at`. */
export function nextFire(at, repeat, tz, now) {
  const wall = at - zoneOffset(tz, at) * 6e4, step = repeat === 'weekly' ? 7 * DAY : DAY;
  for (let k = Math.max(1, Math.floor((now - at) / step)); ; k++) {
    const w = wall + k * step;
    if (repeat === 'weekdays' && [0, 6].includes(new Date(w).getUTCDay())) continue;
    const t = w + zoneOffset(tz, w + zoneOffset(tz, w) * 6e4) * 6e4; // the offset at the target instant, not at `at`
    if (t > now) return t;
  }
}

export function openReminders(dbArg, { deliver = () => {}, now = Date.now } = {}) {
  const { db, q } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL, course_id TEXT,
      repeat TEXT, tz TEXT NOT NULL, next_at INTEGER, fired_at INTEGER, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_reminders_next ON reminders(next_at);
    CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_id, next_at);`);
  const st = {
    add: q('INSERT INTO reminders (id, user_id, text, course_id, repeat, tz, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    count: q('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND next_at IS NOT NULL'),
    list: q('SELECT id, text, next_at AS at, repeat, course_id AS courseId FROM reminders WHERE user_id = ? AND next_at IS NOT NULL ORDER BY next_at'),
    recent: q('SELECT id, text, fired_at AS at, course_id AS courseId FROM reminders WHERE user_id = ? AND fired_at > ? ORDER BY fired_at DESC'),
    cancel: q('DELETE FROM reminders WHERE user_id = ? AND id = ?'),
    due: q('SELECT id, user_id, text, course_id, repeat, tz, next_at, fired_at FROM reminders WHERE next_at <= ?'),
    soonest: q('SELECT MIN(next_at) AS at FROM reminders'),
    fired: q('UPDATE reminders SET next_at = ?, fired_at = ? WHERE id = ?'),
    prune: q('DELETE FROM reminders WHERE next_at IS NULL AND (fired_at IS NULL OR fired_at <= ?)'),
  };
  const shape = ({ courseId, repeat, ...r }) => ({ ...r, repeat: repeat || null, courseId: courseId || null });
  let timer = null;

  function arm() {
    clearTimeout(timer);
    const at = st.soonest.get().at;
    if (at == null) return;
    timer = setTimeout(deliverDue, Math.min(MAX_TIMER, Math.max(0, at - now())));
    timer.unref?.();
  }

  /** Sends every reminder that is due and moves repeats to their next time. One missed by more than 12 hours (the
   * server was down) is not sent late; a repeat still keeps its schedule. */
  function deliverDue() {
    const t = now();
    for (const r of st.due.all(t)) {
      const late = t - r.next_at > LATE_MS, tz = /^-?\d+$/.test(r.tz) ? Number(r.tz) : r.tz;
      if (!late) deliver(r.user_id, { id: r.id, text: r.text, at: r.next_at, courseId: r.course_id || null });
      st.fired.run(r.repeat ? nextFire(r.next_at, r.repeat, tz, t) : null, late ? r.fired_at : t, r.id);
    }
    st.prune.run(t - RECENT_MS);
    arm();
  }

  return {
    /** `at`: first fire, epoch ms. `repeat`: null or one of REPEATS. `tz`: IANA zone name or minutes behind UTC. */
    add(uid, { text, at, repeat = null, tz = 0, courseId = null }) {
      const t = now(), body = clip(text, 200), when = Number(at);
      if (!body) throw httpError(400, 'say what to be reminded of');
      if (!Number.isFinite(when)) throw httpError(400, 'a reminder needs a time');
      if (repeat != null && !REPEATS.includes(repeat)) throw httpError(400, `repeat: one of ${REPEATS.join(', ')}`);
      if (typeof tz === 'string' ? !validZone(tz) : !Number.isFinite(Number(tz)) || Math.abs(Number(tz)) > 840) throw httpError(400, 'unknown time zone');
      if (!repeat && when < t - 60e3) throw httpError(400, 'that time has already passed');
      if (st.count.get(uid).n >= MAX_PER_USER) throw httpError(400, `${MAX_PER_USER} reminders at most; cancel one first`);
      const first = repeat && when <= t ? nextFire(when, repeat, tz, t) : when, id = randomBytes(6).toString('hex');
      st.add.run(id, uid, body, courseId ? clip(courseId, 40) : null, repeat, String(tz), first, t);
      arm();
      return { id, at: first };
    },
    list: (uid) => st.list.all(uid).map(shape),
    recent: (uid) => st.recent.all(uid, now() - RECENT_MS).map(shape),
    cancel(uid, id) { const gone = st.cancel.run(uid, String(id)).changes > 0; if (gone) arm(); return gone; },
    start: deliverDue,
    stop: () => clearTimeout(timer),
  };
}
