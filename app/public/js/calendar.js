// Calendar (#/calendar): the month at a glance, built only from what the student already has: each course's exam dates,
// the dated steps of the study plans (the ones the study assistant writes, and the ones added by hand) and the
// reminders the assistant set. Tapping a day lists it; plan steps can be started or ticked off, reminders cancelled.
import { daysTo, launchPlanStep } from './courses.js';
import { fill, h, icon, plural, toast } from './dom.js';
import { go } from './main.js';
import { api, friendly, store, subscribe, updatePlanItem } from './store.js';
import { localDay } from './today.js';
import { topBar } from './top.js';

const KIND = { lesson: 'Lesson', drill: 'Practice', mock: 'Mock exam', review: 'Review', notes: 'Cheat sheet' };
const EXAM = { midterm: 'Midterm', final: 'Final', quiz: 'Quiz', exam: 'Exam' };
const REPEAT = { daily: 'every day', weekdays: 'on weekdays', weekly: 'every week' };
const dayOf = (d) => localDay(d);
const parse = (iso) => new Date(`${iso}T12:00`);
const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const longDay = (iso) => parse(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** The days of a reminder inside [from, to] (ISO days): one for a one-off, every matching day for a repeat. */
function reminderDays(r, from, to) {
  const first = new Date(r.at), out = [];
  if (!r.repeat) { const d = dayOf(first); return d >= from && d <= to ? [d] : []; }
  for (let d = new Date(first); dayOf(d) <= to && out.length < 62; d.setDate(d.getDate() + 1)) {
    const iso = dayOf(d), wd = d.getDay();
    if (iso < from) continue;
    if (r.repeat === 'weekdays' && (wd === 0 || wd === 6)) continue;
    if (r.repeat === 'weekly' && wd !== first.getDay()) continue;
    out.push(iso);
  }
  return out;
}

export function calendarView(root) {
  const body = h('main', { class: 'page cal-page' });
  const acct = topBar({ title: 'Calendar' });
  root.replaceChildren(acct.bar, h('div', { class: 'scroll' }, body));

  const now = new Date();
  let year = now.getFullYear(), month = now.getMonth(), picked = localDay(), reminders = [], remindersLoaded = false;
  const head = h('header', { class: 'cal-head' }), grid = h('div', { class: 'cal-grid', role: 'grid' }), agenda = h('section', { class: 'cal-day', 'aria-live': 'polite' });
  const legend = h('p', { class: 'cal-legend' },
    h('span', {}, h('i', { class: 'mark m-exam' }), 'Exam'), h('span', {}, h('i', { class: 'mark m-step' }), 'Study plan'), h('span', {}, h('i', { class: 'mark m-rem' }), 'Reminder'));
  const intro = h('div', { class: 'cal-intro', hidden: true });
  fill(body, head, intro, h('div', { class: 'cal-layout' }, h('div', { class: 'cal-month' }, grid, legend), agenda));

  const loadReminders = () => api('/api/reminders').then((r) => { reminders = r.items || []; remindersLoaded = true; draw(); }).catch(() => { remindersLoaded = true; draw(); });

  /** Everything on each day between two ISO days. */
  function itemsBetween(from, to) {
    const by = new Map(), add = (d, item) => { if (d >= from && d <= to) (by.get(d) || by.set(d, []).get(d)).push(item); };
    const courses = store.memory?.courses || [];
    for (const course of courses) for (const exam of course.exams || []) if (exam.date) add(exam.date, { type: 'exam', course, exam });
    for (const step of store.memory?.plans || []) {
      const course = courses.find((c) => c.id === step.courseId);
      if (step.targetDate && course) add(step.targetDate, { type: 'step', course, step });
    }
    for (const r of reminders) for (const d of reminderDays(r, from, to)) add(d, { type: 'reminder', reminder: r });
    return by;
  }

  function move(by) {
    month += by;
    if (month < 0) { month = 11; year--; } else if (month > 11) { month = 0; year++; }
    draw();
  }

  function draw() {
    acct.sync();
    const first = new Date(year, month, 1), lead = (first.getDay() + 6) % 7, start = new Date(year, month, 1 - lead);
    const weeks = Math.ceil((lead + new Date(year, month + 1, 0).getDate()) / 7);
    const cells = Array.from({ length: weeks * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    const from = dayOf(cells[0]), to = dayOf(cells.at(-1)), by = itemsBetween(from, to), today = localDay();
    const thisMonth = year === now.getFullYear() && month === now.getMonth();

    fill(head,
      h('h1', {}, monthName(year, month)),
      h('div', { class: 'cal-nav' },
        thisMonth ? null : h('button', { class: 'btn secondary sm', onclick: () => { year = now.getFullYear(); month = now.getMonth(); picked = today; draw(); } }, 'Today'),
        h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => move(-1) }, icon('left')),
        h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => move(1) }, icon('chevron'))));

    const anything = (store.memory?.plans || []).some((p) => p.targetDate) || (store.memory?.courses || []).some((c) => (c.exams || []).length) || reminders.length;
    intro.hidden = !store.loaded || !remindersLoaded || !!anything;
    if (!intro.hidden) {
      fill(intro, h('p', {}, 'Nothing is planned yet. Ask the study assistant to plan your days to an exam (say the course, the exam date, how long you can study a day and your days off) or to remind you of something. It all shows up here.'),
        h('button', { class: 'btn primary', onclick: () => go('/a') }, icon('tutor'), 'Plan with the assistant'));
    }

    const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));
    fill(grid,
      h('div', { class: 'cal-row cal-weekdays', role: 'row' }, weekdays.map((w) => h('span', { role: 'columnheader' }, w))),
      Array.from({ length: weeks }, (_, row) => h('div', { class: 'cal-row', role: 'row' }, cells.slice(row * 7, row * 7 + 7).map((d) => {
        const iso = dayOf(d), list = by.get(iso) || [], out = d.getMonth() !== month;
        const has = (t) => list.some((x) => x.type === t);
        const open = list.filter((x) => x.type === 'step' && !x.step.done).length;
        const label = [longDay(iso), has('exam') ? 'exam' : null, open ? plural(open, 'study step') : null, has('reminder') ? 'reminder' : null].filter(Boolean).join(', ');
        return h('button', { class: `cal-cell${out ? ' out' : ''}${iso === today ? ' today' : ''}${iso === picked ? ' picked' : ''}${iso < today ? ' past' : ''}`,
          role: 'gridcell', 'aria-label': label, 'aria-pressed': String(iso === picked), onclick: () => { picked = iso; if (out) { year = d.getFullYear(); month = d.getMonth(); } draw(); } },
        h('span', { class: 'n tabular' }, d.getDate()),
        list.length ? h('span', { class: 'marks', 'aria-hidden': 'true' },
          has('exam') ? h('i', { class: 'mark m-exam' }) : null,
          list.some((x) => x.type === 'step') ? h('i', { class: `mark m-step${open ? '' : ' done'}` }) : null,
          has('reminder') ? h('i', { class: 'mark m-rem' }) : null) : null);
      }))));

    drawDay(itemsBetween(picked, picked).get(picked) || [], today);
  }

  function drawDay(list, today) {
    const exams = list.filter((x) => x.type === 'exam'), steps = list.filter((x) => x.type === 'step'), rems = list.filter((x) => x.type === 'reminder');
    const title = picked === today ? `Today, ${longDay(picked)}` : longDay(picked);
    if (!list.length) {
      return fill(agenda, h('h2', {}, title), h('p', { class: 'muted cal-none' }, picked < today ? 'Nothing was planned for this day.' : 'Nothing planned for this day.'));
    }
    fill(agenda, h('h2', {}, title),
      exams.map(({ course, exam }) => {
        const d = daysTo(exam.date), name = exam.title || EXAM[exam.kind] || 'Exam';
        return h('button', { class: 'cal-item is-exam', onclick: () => go(`/c/${course.id}`) },
          h('i', { class: 'mark m-exam', 'aria-hidden': 'true' }),
          h('span', { class: 'what' }, h('b', {}, `${course.name}: ${name}`), h('small', {}, d == null ? '' : d < 0 ? 'Passed' : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `In ${d} days`)),
          icon('chevron'));
      }),
      steps.length ? h('ol', { class: 'cal-steps' }, steps.map(({ course, step }) => h('li', { class: `cal-item is-step${step.done ? ' done' : ''}` },
        h('button', { class: `plan-check${step.done ? ' on' : ''}`, 'aria-label': step.done ? `Mark “${step.title}” not done` : `Mark “${step.title}” done`, 'aria-pressed': String(!!step.done),
          onclick: async () => { try { await updatePlanItem(step.id, { done: !step.done }); } catch (e) { toast(friendly(e)); } } }, step.done ? icon('check') : null),
        h('span', { class: 'what' }, h('b', {}, step.title), h('small', {}, `${KIND[step.kind] || 'Study'}, ${course.name}`)),
        step.done ? null : h('button', { class: 'btn secondary sm', onclick: () => launchPlanStep(step, course) }, 'Start')))) : null,
      rems.map(({ reminder: r }) => h('div', { class: 'cal-item is-rem' },
        h('i', { class: 'mark m-rem', 'aria-hidden': 'true' }),
        h('span', { class: 'what' }, h('b', {}, r.text), h('small', { class: 'tabular' }, [clock(r.at), REPEAT[r.repeat]].filter(Boolean).join(', '))),
        h('button', { class: 'btn quiet sm', onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await api(`/api/reminders/${r.id}`, { method: 'DELETE' }); reminders = reminders.filter((x) => x.id !== r.id); toast('Reminder cancelled.'); draw(); }
          catch (err) { e.currentTarget.disabled = false; toast(friendly(err)); }
        } }, r.repeat ? 'Stop' : 'Cancel'))));
  }

  draw();
  loadReminders();
  const onReminder = () => loadReminders();
  window.addEventListener('reminder', onReminder);
  const off = subscribe(draw);
  return () => { off?.(); window.removeEventListener('reminder', onReminder); };
}
