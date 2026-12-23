// Opening a lesson. It is made when it is opened, and what the app cannot know yet (where to start, how to teach) is asked first:
// a tap each, never more than two, and "Just start" is always there.
import { fill, h, toast } from './dom.js';
import { go } from './main.js';
import { inlineReply } from './reply.js';
import { sheet } from './sheets.js';
import { LONG, friendly, startIdea, startLesson, store } from './store.js';

const STYLE_HINT = { teach: 'Every step, nothing skipped', explain: 'One example, with the why behind it', quick: 'Only what you need' };

/** Asks what is missing; resolves with the answers, or null when the sheet is closed. */
function askFirst({ ask, title }) {
  return new Promise((done) => {
    const said = {}, body = h('div', { class: 'start-ask', 'aria-live': 'polite' }), opt = (label, key, value, hint = null) => h('button', { class: 'opt', onclick: () => { said[key] = value; next(); } }, h('span', {}, label), hint ? h('small', {}, hint) : null);
    const steps = [ask.level && [h('p', { class: 'muted' }, 'One question, so it starts in the right place.'), h('h3', {}, ...inlineReply(ask.level.question)), h('div', { class: 'opts' }, ask.level.options.map((o, i) => opt(inlineReply(o), 'answer', i)), opt('I haven’t learned this', 'answer', 'none'))],
      ask.style && [h('h3', {}, 'How should I teach you?'), h('div', { class: 'opts' }, Object.keys(store.styles).map((k) => opt(LONG[k], 'style', k, STYLE_HINT[k]))), h('p', { class: 'muted small' }, 'I’ll remember this. You can change it in any lesson.')]].filter(Boolean);
    let over = false;
    const finish = (x) => { if (over) return; over = true; done(x); close(); }, next = () => { const step = steps.shift(); if (step) fill(body, step); else finish(said); };
    const close = sheet({ title: title || 'Before we start', body, foot: [h('button', { class: 'btn quiet', onclick: () => finish({ ...said, start: true }) }, 'Just start')], onClose: () => finish(null) });
    next();
  });
}

/** Opens the lesson that `post(answers)` gives, after what has to be asked. False when the student turned back or it failed. */
async function open(post) {
  try {
    let r = await post({});
    if (r.ask) { const said = await askFirst(r); if (!said) return false; r = await post(said); }
    go(`/l/${r.id}/${r.part}`);
    return true;
  } catch (e) { toast(friendly(e)); return false; }
}
/** A lesson on an idea (or `topic`: its name in any words). `style` asks for it taught another way. */
export const learn = ({ idea = null, topic = '', courseId = null, style = null }) => open((said) => startIdea({ idea, topic, courseId, ...(style ? { style, start: true } : said) }));
/** The lesson of a question or topic in an upload; `style` when it was already chosen. */
export const solve = (job, qid, style = null) => open((said) => startLesson(job, qid, style ? { style, start: true } : said));

/** The three ways to be taught, the lesson's own one pressed: a tap on another opens it taught that way, from now on. */
export const styleSwitch = (style, change) => h('div', { class: 'seg style-switch', role: 'group', 'aria-label': 'How it is taught' },
  Object.keys(store.styles).map((k) => h('button', { 'aria-pressed': String(k === style), onclick: () => k !== style && change(k) }, LONG[k])));
