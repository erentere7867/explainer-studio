// The tutor on every page: the box at a page's foot, and the conversation that opens over the page it is about. What stands on
// the page goes with each message, so "this" and "which one" need no explaining.
import { askBox } from './ask.js';
import { createChat } from './chat.js';
import { fill, h, icon, item } from './dom.js';
import { sheet } from './sheets.js';

/** What the box says on a page that has none of its own. */
const BOX = { practice: 'Stuck? Ask your tutor', calendar: 'Too much? Tell your tutor', study: 'Ask anything', courses: 'Not sure what to add? Ask', cheat: 'Ask about this sheet', s: 'Ask about this sheet', u: 'Ask about any of these', memory: 'Tell your tutor something' };
let talk = null; // the conversation of the page we are on

/** What an element shows, as text: formulas as TeX, what can be tapped in brackets, what was typed as it stands. */
function words(el) {
  if (el.nodeType === Node.TEXT_NODE) return el.data;
  if (el.nodeType !== Node.ELEMENT_NODE || el.matches('svg, [aria-hidden=true]')) return '';
  if (el.matches('.katex')) return `$${el.querySelector('annotation')?.textContent || el.textContent}$`;
  if (el.matches('input, textarea')) return el.value ? ` (they typed: ${el.value}) ` : '';
  const { display } = getComputedStyle(el), inner = display === 'none' ? '' : [...el.childNodes].map(words).join('').trim() || (el.matches('button') && el.getAttribute('aria-label')) || '';
  const text = inner && el.matches('button, a') ? `[${inner}]` : inner;
  return /^(inline|contents)$/.test(display) ? text : `\n${text}\n`;
}
/** The page the student is on, for the tutor. */
export function here() {
  const app = document.getElementById('app'), page = app.querySelector('.topbar .title')?.textContent.trim() || app.dataset.view, shown = app.querySelector('.scroll');
  return { page, screen: shown ? words(shown).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, 3500) : '' };
}

function start() {
  const log = h('div', { class: 'agent-log help-log', role: 'log', 'aria-live': 'polite' }), asks = h('div', { class: 'list' });
  const say = ({ message, lesson = false, picture = null }) => chat.say(message, { ...(lesson && { lesson }), ...(picture && { image: picture.base64, source: 'photo' }) }, { photo: picture?.url });
  const chat = createChat({ log, place: () => ({ ...here(), question: talk.question }), onBusy: (on) => box.lock(on), onStart: () => asks.remove() }), box = askBox({ placeholder: 'Ask your tutor', send: say, stop: () => chat.halt() });
  return { log, asks, say, chat, box, question: null, open: false };
}

/**
 * Opens the tutor over this page. `message` is sent at once; without one, `asks` are there to tap. `question`: the practice
 * question it is about, { round, id }, shown by the element `at`.
 */
export function openHelp({ message = '', question = null, asks = [], at = null, ...extra }) {
  talk ||= start();
  const t = talk;
  if (question) t.question = question;
  if (!t.open) {
    t.open = true;
    sheet({ title: 'Tutor', body: t.log, foot: t.box.el, cls: 'help', modal: false, onClose: () => { t.open = false; } });
  }
  at?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (message) return t.say({ message, ...extra });
  fill(t.asks, asks.map((x) => item({ title: x, end: icon('chevron'), onclick: () => t.say({ message: x }) })));
  t.log.append(t.asks); t.chat.down(true);
  if (matchMedia('(pointer: fine)').matches) setTimeout(() => t.box.text.focus(), 80);
}

/** The box for a page (null where there is one already, or none is wanted). */
export function helpFoot(view) {
  if (!BOX[view]) return null;
  return h('div', { class: 'agent-foot' }, askBox({ placeholder: BOX[view], send: (x) => { openHelp(x); } }).el);
}
export function leaveHelp() { talk?.chat.stop(); talk = null; }
