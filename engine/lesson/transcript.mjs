// A lesson as text: everything it says and what stands on the stage meanwhile. The checkers, the tutor and the makers of later
// lessons read this.
import { onStage } from '../stage/timeline.mjs';

export const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** `\lambda` and `I` side by side must not read as `\lambdaI`. */
const glue = (a, b) => (/\\[a-z]+$/i.test(a) && /^[a-z]/i.test(b) ? `${a} ${b}` : a + b);
/** What stands on the stage, as text: TeX without its colours, on one line. */
export function plain(said) {
  let s = said.replace(/\s+/g, ' ');
  for (let m; (m = /\\(?:ink|grey|faint|blue|orange|green|purple|yellow|pink)\s*\{/.exec(s));) {
    const from = m.index + m[0].length;
    let i = from, deep = 1;
    for (; i < s.length && deep; i++) if (s[i] === '{') deep++; else if (s[i] === '}') deep--;
    s = glue(glue(s.slice(0, m.index), s.slice(from, i - 1)), s.slice(i));
  }
  return s;
}

/** How to read a transcript. */
export const LEGEND = 'Under a sentence: what comes onto the stage by its end (+), what changes (~) and what leaves (-), as far as it can be written; drawings are only in the pictures.';

/** What changed on the stage between two moments, each { id → text }, as lines. */
function changes(was, now) {
  const came = [...now].filter(([id]) => !was.has(id)).map(([, t]) => t);
  const turned = [...now].filter(([id, t]) => was.has(id) && was.get(id) !== t).map(([id, t]) => `${was.get(id)} → ${t}`);
  const left = [...was].filter(([id]) => !now.has(id)).map(([, t]) => t);
  return [['+', came], ['~', turned], ['-', left]].filter(([, list]) => list.length).map(([sign, list]) => `    ${sign} ${list.join(' ┃ ')}`);
}

/** All a lesson says and shows, sentence by sentence; `only`: of these parts (from 0). */
export function transcript(lesson, only = null) {
  const out = [];
  for (const [i, part] of lesson.parts.entries()) {
    if (only && !only.includes(i)) continue;
    const lines = [`## Part ${i + 1}: ${part.title} (from ${clock(part.t)})`];
    let was = new Map();
    for (const s of lesson.says.filter((x) => x.part === i)) {
      const now = new Map(onStage(lesson, s.rest).filter((x) => x.said).map((x) => [x.id, plain(x.said)]));
      lines.push(`[${clock(s.t0)}] "${s.text}"`, ...changes(was, now));
      was = now;
    }
    out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}
