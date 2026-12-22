// Calendar (#/calendar): the month at a glance: exams, the steps planned for the days ahead (worked out again on every
// visit) and the reminders the tutor set. Tapping a day lists it.
import { fill, h, icon, localDay, plural, toast } from './dom.js';
import { ask as askAgent } from './agent.js';
import { go } from './main.js';
import { countdown, dayText, daysTo, examLabel, stepRow } from './plan.js';
import { api, friendly, loadStudy, store, subscribe } from './store.js';
import { topBar } from './top.js';

const REPEAT = { daily: 'every day', weekdays: 'on weekdays', weekly: 'every week' };
const dayOf = (d) => localDay(d);
const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const longDay = (iso) => dayText(iso, { weekday: 'long', day: 'numeric', month: 'long' });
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

export function calendarView(root, params) {
  const body = h('main', { class: 'page cal-page' });
  const acct = topBar({ title: 'Calendar', back: { to: '/study', label: 'Study' } });
  root.replaceChildren(acct.bar, h('div', { class: 'scroll' }, body));

  const now = new Date(), asked = /^\d{4}-\d\d-\d\d$/.test(params.get('day')) ? params.get('day') : localDay();
  let year = Number(asked.slice(0, 4)), month = Number(asked.slice(5, 7)) - 1, picked = asked, reminders = [], remindersLoaded = false;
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
    for (const d of store.study?.days || []) for (const step of d.steps) add(d.date, { type: 'step', step });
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

    const anything = store.study?.days.some((d) => d.steps.length) || (store.memory?.courses || []).some((c) => c.exams.length) || reminders.length;
    intro.hidden = !store.loaded || !remindersLoaded || !!anything;
    if (!intro.hidden) {
      fill(intro, h('p', {}, 'Nothing planned yet. Add a course and its exam date to get a plan for each day, or ask your tutor to set it up.'),
        h('button', { class: 'btn primary', onclick: () => askAgent('Plan my days') }, icon('tutor'), 'Plan with your tutor'));
    }

    const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));
    fill(grid,
      h('div', { class: 'cal-row cal-weekdays', role: 'row' }, weekdays.map((w) => h('span', { role: 'columnheader' }, w))),
      Array.from({ length: weeks }, (_, row) => h('div', { class: 'cal-row', role: 'row' }, cells.slice(row * 7, row * 7 + 7).map((d) => {
        const iso = dayOf(d), list = by.get(iso) || [], out = d.getMonth() !== month;
        const has = (t) => list.some((x) => x.type === t);
        const open = list.filter((x) => x.type === 'step').length;
        const label = [longDay(iso), has('exam') ? 'exam' : null, open ? plural(open, 'study step') : null, has('reminder') ? 'reminder' : null].filter(Boolean).join(', ');
        return h('button', { class: `cal-cell${out ? ' out' : ''}${iso === today ? ' today' : ''}${iso === picked ? ' picked' : ''}${iso < today ? ' past' : ''}`,
          role: 'gridcell', 'aria-label': label, 'aria-pressed': String(iso === picked), onclick: () => { picked = iso; if (out) { year = d.getFullYear(); month = d.getMonth(); } draw(); } },
        h('span', { class: 'n tabular' }, d.getDate()),
        list.length ? h('span', { class: 'marks', 'aria-hidden': 'true' },
          has('exam') ? h('i', { class: 'mark m-exam' }) : null,
          open ? h('i', { class: 'mark m-step' }) : null,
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
        return h('button', { class: 'cal-item is-exam', onclick: () => go(`/c/${course.id}`) },
          h('i', { class: 'mark m-exam', 'aria-hidden': 'true' }),
          h('span', { class: 'what' }, h('b', {}, `${course.name}: ${examLabel(exam)}`), h('small', {}, countdown(daysTo(exam.date)))),
          icon('chevron'));
      }),
      steps.length ? h('ol', { class: 'today-steps' }, steps.map(({ step }, i) => h('li', {}, stepRow(step, { next: picked === today && !i })))) : null,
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
  loadStudy().catch(() => {});
  loadReminders();
  const onReminder = () => loadReminders();
  window.addEventListener('reminder', onReminder);
  const off = subscribe(draw);
  return () => { off?.(); window.removeEventListener('reminder', onReminder); };
}
