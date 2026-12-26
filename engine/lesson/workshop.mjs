// The room a lesson is made in: its folder, the stage it is tried on, and the tools the maker has. Everything the maker writes
// is run at once, so it always knows whether the lesson plays, everything that is wrong with it, and what a student could not read.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { runPythonAsync } from '../ai/python.mjs';
import { wrongSums } from '../shared/numbers.mjs';
import { movement, stills } from '../stage/timeline.mjs';
import { clock, transcript } from './transcript.mjs';

const LONG = 630; // seconds: a student does not stay longer, and every reader's wish makes a lesson grow
const STILL = 12; // seconds a student looks at a stage on which nothing happens before their eyes leave
const FULL = { across: 1, down: 1, width: 1280 }; // a picture is worth some 600 tokens to the model, or at most 900, however much is on it: one moment each, or it sees nothing small
const LOOKS = 2; // of a critic at a part, and of a teacher at the plan: once for what is weak in it, once for whether that was put right
const OWN = /^(?:parts\/[\w-]+\.js|quiz\.json|notes\.md)$/;
export const SHARED = 'shared.js';
/** What the maker can put right itself: told to it, not to our log. */
const no = (message) => Object.assign(new Error(message), { status: 400 });

// Schemas, short enough to read.
const str = (description) => ({ type: 'string', description }), list = (items, description) => ({ type: 'array', items, description });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });

/** What is wrong with a quiz as a file, or ''. */
export function quizFault(raw, parts = Infinity) {
  let quiz;
  try { quiz = JSON.parse(raw); } catch (e) { return `it is not JSON: ${e.message}`; }
  if (!Array.isArray(quiz) || quiz.length < 4 || quiz.length > 8) return 'it is a list of 4 to 8 questions';
  const isText = (o) => typeof o === 'string' && o.trim();
  for (const [i, q] of quiz.entries()) {
    const at = `question ${i + 1}: `;
    if (!q?.question || !q.why) return `${at}"question" and "why" are needed`;
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 5 || !q.options.every(isText)) return `${at}"options" are 2 to 5 texts`;
    if (new Set(q.options).size < q.options.length) return `${at}two options are the same`;
    if (!Number.isInteger(q.answer) || !q.options[q.answer]) return `${at}"answer" is the index of the right option, from 0`;
    if (!Number.isInteger(q.part) || q.part < 1 || q.part > parts) return `${at}"part" is the number of the part that explains it, from 1`;
  }
  if (quiz.every((q) => q.answer === quiz[0].answer)) return 'the right answer is always in the same place: mix them';
  const telling = quiz.flatMap((q, i) => (q.options[q.answer].length > 1.6 * Math.max(20, ...q.options.filter((_, k) => k !== q.answer).map((o) => o.length)) ? [i + 1] : []));
  return telling.length > 1 ? `in questions ${telling.join(', ')} the right answer is far longer than the others, which gives it away: make them alike` : '';
}

const CODE = /[\^_]\{|[\w)]\^[\w({-]|\\[A-Za-z]{2,}|\blambda\s*=/;
/** What is written wrong on the stage, false sums and formulas left as code: [{ t, what }]. */
export function miswritten(lesson) {
  const written = lesson.things.filter((x) => x.kind === 'math' || x.kind === 'text').flatMap((x) => [[x.b, x.said], ...(x.tr?.said || []).map(([t, , said]) => [t, said])]);
  const code = lesson.things.filter((x) => x.kind === 'text' && !String(x.said).includes('$') && CODE.test(x.said)).map((x) => ({ t: x.b, what: `"${x.said.slice(0, 60)}" stands there as code: write it in $…$` }));
  return [...code, ...written.flatMap(([t, said]) => wrongSums([said]).map((w) => ({ t, what: `this sum is false: ${w.find} (it is${w.replace.slice(w.replace.lastIndexOf(' '))})` })))];
}

/** The code of a lesson, in the order it runs. */
export const filesIn = (dir) => readdirSync(join(dir, 'parts')).filter((f) => f.endsWith('.js')).sort().map((name) => ({ name, code: readFileSync(join(dir, 'parts', name), 'utf8') }));

export async function python(code) {
  const r = await runPythonAsync(String(code || ''));
  if (/^docker: /m.test(r.error)) throw new Error(r.error); // the sandbox is broken, not the program
  if (!r.ok) throw no(`the program stopped: ${String(r.error).trim().split('\n').slice(-3).join('\n').slice(0, 800)}`);
  return r.stdout.slice(0, 12000) || 'It printed nothing.';
}
export const PYTHON = { name: 'python', exact: true, description: 'Run a Python program and read what it prints (math, sympy, numpy and fractions are there).',
  parameters: obj({ code: str('The program. Print what you want to know.') }, ['code']), run: ({ code }) => python(code) };

/**
 * `studio` runs and photographs the code, `reviewer` ({ review, plan }) has it read by others, `publish` records it, `library(id)` is the
 * folder of another lesson. Returns the tools, `play` and `report` for whoever starts the work, and `planned`: whether the plan is done.
 */
export function openWorkshop({ dir, studio, library = null, reviewer, publish, log = () => {} }) {
  mkdirSync(join(dir, 'parts'), { recursive: true });
  let now = null; // the lesson as it stands: { errors, lesson, raw, problems, remarks }, or { empty }
  let playing = Promise.resolve(), next = null, watched = false, plans = 0, planned = false; // whether a student saw it; how often the plan was read, and whether it is done
  const gone = new Map(); // what was reviewed, by what it was then → what in it has to be put right, or ''
  const looks = new Map(); // how often a part was gone through
  const at = (p) => join(dir, p), read = (p) => readFileSync(at(p), 'utf8'), files = () => filesIn(dir), parts = () => files().filter((f) => f.name !== SHARED);

  async function run() {
    if (!parts().length) return (now = { empty: true });
    const r = await studio.run(files()), seen = r.lesson && await studio.inspect(r.lesson).catch((e) => { log(`the pictures could not be checked: ${e.stack}`); return { problems: [], remarks: [] }; });
    const over = r.lesson?.dur > LONG ? [{ t: r.lesson.dur, what: `the lesson is ${clock(r.lesson.dur)} long, and students leave after 10 minutes: leave out what serves its question least (a second example of the same kind, a side case, what was said already), not a word here and there` }] : [];
    return (now = { ...r, films: new Map(), ...(seen && { problems: [...over, ...miswritten(r.lesson), ...seen.problems], remarks: seen.remarks }) });
  }
  /** Runs the lesson as its files stand now: once for all that was written in one go. */
  const play = () => (next ||= playing = playing.catch(() => {}).then(() => new Promise((ok) => setImmediate(ok))).then(() => { next = null; return run(); }));
  /** The lesson, when it can be looked at; `whole`: when nothing of it is broken. */
  async function played(whole = false) {
    await playing;
    if (!now?.lesson || (whole && now.errors.length)) throw no(report());
    return now.lesson;
  }
  const partAt = (t) => Math.max(0, now.lesson.parts.findLastIndex((p) => t >= p.t - 0.01)), where = (t) => `part ${partAt(t) + 1}, ${clock(t)}`;
  const few = (list, n, line) => [...list.slice(0, n).map((x) => `- ${line(x)}`), ...(list.length > n ? [`- and ${list.length - n} more`] : [])].join('\n');
  function broken(e) {
    const code = e.line && files().find((f) => f.name === e.file)?.code.split('\n')[e.line - 1]?.trim();
    return `parts/${e.file}${e.line ? `, line ${e.line}` : ''}${e.by ? ` (called from ${e.by})` : ''}: ${e.message}${code ? `\n    ${code.slice(0, 140)}` : ''}`;
  }

  /** How the lesson stands, in words: all of it, or what one file brought. */
  function report(file = null) {
    if (now.empty) return 'There is no part yet. Write all of them, and quiz.json, in one message.';
    const { errors, lesson, raw, problems = [], remarks = [] } = now, only = file && file !== SHARED ? parts().findIndex((f) => f.name === file) : -1, here = (part) => only < 0 || part === only;
    const own = errors.filter((e) => only < 0 || e.file === file), rest = lesson?.parts.length ?? 0;
    const words = (i) => lesson.says.filter((s) => s.part === i).reduce((n, s) => n + s.text.split(/\s+/).length, 0);
    const length = (i) => `${i + 1} "${lesson.parts[i].title}" ${clock((lesson.parts[i + 1]?.t ?? lesson.dur) - lesson.parts[i].t)}, ${words(i)} words`;
    const seen = problems.filter((p) => here(partAt(p.t))), still = lesson ? stills(lesson, STILL).filter((x) => here(partAt(x.from))) : [], hints = remarks.filter((r) => here(r.part)), away = errors.length - own.length + problems.length - seen.length;
    const during = ({ from, to }) => `${Math.round(to - from)} s from ${clock(from)}, "${lesson.subs.filter(([a]) => a >= from - 1 && a < to).map(([, , s]) => s).join(' ').slice(0, 90)}…"`;
    return [
      own.length ? `It does not run yet:\n${few(own, 14, broken)}` : only < 0 && !errors.length && `It runs: ${clock(lesson.dur)} in all.`,
      rest > 0 && (only < 0 ? `${lesson.parts.map((_, i) => length(i)).join('; ')}.` : `Part ${length(only)}${errors.length ? '' : `; the lesson runs, ${clock(lesson.dur)} in all`}.`),
      seen.length && `Put this right:\n${few(seen, 14, (p) => `${where(p.t)}: ${p.what}`)}`,
      away > 0 && `(${away} more in other parts.)`,
      hints.length && `Is this meant to be so?\n${few(hints, 8, (r) => `part ${r.part + 1}: ${r.what}`)}`,
      only < 0 && raw?.never.length && `Made but never shown: ${raw.never.slice(0, 6).join(', ')}.`,
      still.length && `The voice goes on while nothing happens on the stage. Let the picture show what is said there, or say less:\n${few(still, 6, during)}`,
    ].filter(Boolean).join('\n');
  }

  // ── Files ──
  function own(path) {
    const p = normalize(String(path || '')).replace(/^\.\//, '');
    if (!OWN.test(p)) throw no('the files are parts/<name>.js (parts/shared.js for what they share), quiz.json, and notes.md for yourself');
    return p;
  }
  /** Every place where these words stand, in every part. */
  function everywhere(edits) {
    const all = files().map((f) => ({ ...f, was: f.code }));
    for (const { old, new: next } of edits) {
      if (typeof old !== 'string' || !old || typeof next !== 'string') throw no('give `old` and `new`');
      if (!all.some((f) => f.code.includes(old))) throw no(`"${old.slice(0, 60)}" stands in no part; nothing was changed`);
      for (const f of all) f.code = f.code.replaceAll(old, () => next);
    }
    const touched = all.filter((f) => f.code !== f.was);
    for (const f of touched) writeFileSync(at(join('parts', f.name)), f.code);
    return `Changed: ${touched.map((f) => `parts/${f.name}`).join(', ')}.`;
  }
  async function planRead() {
    const found = await reviewer.plan(read('notes.md'));
    planned = !found || ++plans >= LOOKS;
    return !found ? 'A teacher read it and would teach it like that. Now write all of it.'
      : `A TEACHER who has taught this for twenty years read it:\n${found}\n\n${planned ? 'Take over what is right about that while you write all of it now.' : 'Plan it again by that, in `notes.md`, before you write a part.'}`;
  }
  /** What a changed file means for the lesson. */
  async function changed(path, what) {
    if (path === 'notes.md') return parts().length || planned || !reviewer.plan ? what : `${what}\n${await planRead()}`;
    if (path === 'quiz.json') { await playing; const fault = quizFault(read(path), now?.lesson?.parts.length); return fault ? `${what} But ${fault}.` : `${what} It is a good file.`; }
    await play();
    return `${what}\n${report(existsSync(at(path)) ? path.slice('parts/'.length) : null)}`;
  }
  function edit(text, edits, path) {
    for (const [i, e] of edits.entries()) {
      if (typeof e.old !== 'string' || !e.old || typeof e.new !== 'string') throw no('give `old` and `new`');
      const n = text.split(e.old).length - 1;
      if (n !== 1) throw no(`${edits.length > 1 ? `edit ${i + 1}: ` : ''}the old text stands ${n ? `${n} times` : 'nowhere'} in ${path}; nothing was changed`);
      text = text.replace(e.old, () => e.new);
    }
    return text;
  }
  function readAny(path) {
    const p = normalize(String(path || '.')).replace(/^\.\//, '').replace(/\/$/, ''), [, id, rest] = /^lessons\/([\w-]+)\/?(.*)$/.exec(p) || [];
    if (p.startsWith('..') || p.startsWith('/') || rest?.includes('..')) throw no('that is outside');
    const base = id ? library?.(id) : dir;
    if (!base) throw no(`there is no lesson "${id}"`);
    const file = join(base, id ? rest : p);
    if (!existsSync(file)) throw no('no such file');
    if (statSync(file).isDirectory()) return readdirSync(file).filter((n) => /^(?:parts|[\w-]+\.(?:js|md|json))$/.test(n)).join('\n') || '(empty)';
    return readFileSync(file, 'utf8').slice(0, 60e3);
  }

  // ── Looking ──
  const words = (text) => ({ type: 'text', text }), image = (jpeg) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } });
  /** The whole lesson at a glance: the end of every sentence, six on a sheet. */
  const overview = async (lesson) => (await studio.pictures(lesson, lesson.says.map((s) => ({ t: s.rest, label: `${clock(s.rest)} · ${s.text}` })))).map(image);
  /** A part as a student sees it: every line of the voice with the stage at its end, and what moved in a sentence. A long sentence shows many things
   *  before it is over, and what stands there wrong meanwhile is seen. `print`: what it is known by, its code and what comes out of it, whenever
   *  in the lesson that is. */
  async function film(part) {
    const { lesson, films } = now;
    if (!films.has(part)) films.set(part, (async () => {
      const lines = lesson.says.filter((s) => s.part === part).flatMap((s) => lesson.subs.filter(([a]) => a >= s.t0 - 0.01 && a < s.t1).map(([from, to, text], i, all) => ({ from, text, t: i === all.length - 1 ? s.rest : to - 0.05, says: i ? null : s })));
      const rests = await studio.pictures(lesson, lines.map(({ t }) => ({ t })), FULL), content = [], print = createHash('sha1').update(parts()[part].code);
      for (const [i, { from, text, t, says }] of lines.entries()) {
        const moves = says && movement(lesson, says), same = i > 0 && rests[i].equals(rests[i - 1]);
        const strip = moves && await studio.pictures(lesson, [0.1, 0.4, 0.7].map((q) => ({ t: moves.from + (moves.to - moves.from) * q })), { across: 3, down: 1 });
        content.push(...(strip ? [words(`From ${clock(moves.from)} to ${clock(moves.to)} this moves, from left to right:`), ...strip.map(image)] : []),
          words(`${clock(from)} "${text}"${same ? ' (the stage stays as it was)' : ` and at its end, ${clock(t)}:`}`), ...(same ? [] : [image(rests[i])]));
        print.update(text).update(rests[i]);
      }
      return { content, print: print.digest('hex') };
    })());
    return films.get(part);
  }

  // ── Reviews ──
  const quizPrint = () => createHash('sha1').update(read('quiz.json')).digest('hex');
  /** Has these parts gone through by others, or all that was not yet as it is now; the first time a student watches too. */
  async function review({ parts: asked, reply, student, accept }) {
    const lesson = await played(true), every = lesson.parts.map((_, i) => i);
    const some = asked?.length ? [asked].flat().map((n) => Number(n) - 1) : null, odd = some?.find((i) => !lesson.parts[i]);
    if (odd !== undefined) throw no(`there are ${lesson.parts.length} parts`);
    const fault = some ? '' : existsSync(at('quiz.json')) ? quizFault(read('quiz.json'), lesson.parts.length) : 'it is not written yet';
    if (fault) throw no(`quiz.json comes first, it is reviewed too: ${fault}`);
    const flaws = now.problems.filter((p) => !some || some.includes(partAt(p.t)));
    if (flaws.length && !accept) throw no(`first put this right, it changes what they would look at; or say in \`accept\` why it is meant to be so:\n${few(flaws, 14, (p) => `${where(p.t)}: ${p.what}`)}`);
    const open = (print) => !gone.has(print) || (reply && gone.get(print)), films = new Map(await Promise.all((some || every).map(async (i) => [i, await film(i)])));
    const fresh = [...films].filter(([, f]) => open(f.print)), quiz = !some && open(quizPrint()) ? quizPrint() : null, watch = student || (!watched && !some);
    if (!fresh.length && !quiz && !watch) return `Nothing changed since it was last gone through. ${stillOpen([...films.values()].map((f) => f.print).concat(some ? [] : quizPrint()))}`;
    const said = await reviewer.review({ text: transcript(lesson), parts: fresh.map(([i, f]) => ({ n: i + 1, from: lesson.parts[i].t, text: transcript(lesson, [i]), film: f.content })), quiz: quiz && read('quiz.json'), whole: watch ? { text: transcript(lesson), pictures: await overview(lesson) } : null, reply,
      closed: fresh.map(([i]) => i + 1).filter((n) => (looks.get(n) || 0) >= LOOKS) });
    for (const [i, f] of fresh) { looks.set(i + 1, (looks.get(i + 1) || 0) + 1); gone.set(f.print, said.wrong[i + 1] || ''); }
    if (quiz) gone.set(quiz, said.wrong.quiz || '');
    watched ||= Boolean(watch);
    return said.report;
  }
  /** What the last review found in these and still has to be put right. */
  function stillOpen(prints) {
    const open = prints.map((p) => gone.get(p)).filter(Boolean);
    return open.length ? `This is still to be put right; change it and have it reviewed again, or say in \`reply\` why it is right as it is:\n${open.join('\n')}` : '';
  }
  /** What stands between the lesson and its students, or ''. */
  async function unfinished(accept) {
    const lesson = await played(true);
    if (now.problems.length && !accept) return `there are still places to put right; or say in \`accept\` why one is meant to be so.\n${report()}`;
    const fault = existsSync(at('quiz.json')) ? quizFault(read('quiz.json'), lesson.parts.length) : 'it is not written yet';
    if (fault) return `quiz.json: ${fault}`;
    const prints = [...await Promise.all(lesson.parts.map(async (_, i) => [`part ${i + 1}`, (await film(i)).print])), ['the quiz', quizPrint()]], never = prints.filter(([, p]) => !gone.has(p)).map(([name]) => name).join(', ');
    return never ? `not reviewed as it is now: ${never}` : stillOpen(prints.map(([, p]) => p));
  }

  const tools = [
    {
      name: 'write_file', exact: true, apart: true,
      description: 'Write a file of the lesson, whole. Parts are run at once: the answer says everything that is wrong with it, how long it is, and what a student could not read.',
      parameters: obj({ path: str('parts/01-name.js, parts/shared.js, quiz.json, or notes.md (for yourself).'), content: str('Everything the file holds.') }, ['path', 'content']),
      run({ path, content }) { const p = own(path); writeFileSync(at(p), String(content)); return changed(p, `Written: ${p}.`); },
    },
    {
      name: 'edit_file', exact: true, apart: true,
      description: 'Change a file: `old`, which stands in it exactly once, becomes `new`. Several edits of one file go in one call, as `edits`. With the path "parts": wherever `old` stands in any part (a name, a colour).',
      parameters: obj({
        path: str('The file.'), old: str('Text copied exactly from the file, long enough to stand there only once.'), new: str('What it becomes.'),
        edits: list(obj({ old: str('As above.'), new: str('As above.') }, ['old', 'new']), 'Instead of old and new: several changes, made in order.'),
      }, ['path']),
      async run({ path, old, new: next, edits }) {
        const list = Array.isArray(edits) && edits.length ? edits : [{ old, new: next }];
        if (/^(?:\.\/)?parts\/?$/.test(path)) { const said = everywhere(list); await play(); return `${said}\n${report()}`; }
        const p = own(path);
        writeFileSync(at(p), edit(read(p), list, p));
        return changed(p, `Changed: ${p}.`);
      },
    },
    {
      name: 'delete_file', apart: true, description: 'Remove a file of the lesson.', parameters: obj({ path: str('The file.') }, ['path']),
      run({ path }) { const p = own(path); rmSync(at(p)); return changed(p, `Removed: ${p}.`); },
    },
    {
      name: 'read_file', apart: true,
      description: 'Read a file of this lesson, or an earlier lesson of the library: lessons/<id>/lesson.md is all it says and shows, lessons/<id>/parts/… its code. A folder gives the names in it.',
      parameters: obj({ path: str('The file or folder.') }, ['path']), run: ({ path }) => readAny(path),
    },
    { ...PYTHON, apart: true, description: `${PYTHON.description} For every number and result of the lesson; it cannot reach your files.` },
    {
      name: 'watch', apart: true,
      description: 'See the lesson. With `part`: that part as a student sees it, the stage at the end of every line the voice says and what moves in between, one picture each. With `at`: these seconds of the lesson. With neither: all of it at a glance, small.',
      parameters: obj({ part: { type: 'integer', description: 'The part, from 1.' }, at: list({ type: 'number' }, 'Seconds from the start of the lesson, up to 12.') }),
      async run({ part, at: seconds }) {
        const lesson = await played();
        if (seconds?.length) {
          const moments = [seconds].flat().map(Number).filter((t) => t >= 0 && t <= lesson.dur).slice(0, 12);
          if (!moments.length) throw no(`the lesson runs from 0 to ${lesson.dur.toFixed(0)} seconds`);
          const pictures = await studio.pictures(lesson, moments.map((t) => ({ t })), FULL);
          return { content: moments.flatMap((t, i) => [words(`${clock(t)}, while it says "${lesson.says.findLast((s) => s.t0 <= t)?.text || ''}"`), image(pictures[i])]) };
        }
        if (part == null) return { content: [words(`The whole lesson: ${lesson.says.length} sentences, in reading order; each picture is the stage at the end of the sentence above it.`), ...await overview(lesson)] };
        if (!lesson.parts[part - 1]) throw no(`there are ${lesson.parts.length} parts`);
        return { content: [words(`Part ${part}, line by line.`), ...(await film(part - 1)).content] };
      },
    },
    {
      name: 'review', apart: true,
      description: 'Have the lesson gone through by people who have not seen it: for every part a checker, who recomputes it, and a critic, who looks at every picture of it; one for the quiz; and a student who watches the whole, knowing only what comes before. Asked again, they look at what you changed.',
      parameters: obj({
        parts: list({ type: 'integer' }, 'Only these parts, from 1, at any time; without: all that has not been gone through as it is now, and the quiz.'),
        reply: str('About something they reported that is right as it is: why. They look at that again.'),
        accept: str('Only if a reported place that "a student could not read" is meant to be so: why.'),
        student: { type: 'boolean', description: 'Also have it watched by a new student, from the beginning: worth it once you have rewritten a part because the last one was lost there.' },
      }),
      run: review,
    },
    {
      name: 'finish',
      description: 'Hand the lesson in. It is then recorded with the real voice and given to students. Refused while something is wrong with it.',
      parameters: obj({
        title: str('What the lesson is called, at most 8 words.'),
        goal: str('What the student can do or explain afterwards: one sentence, starting with a verb.'),
        summary: str('For the teachers of later lessons, 3 to 5 lines: what it taught and how, its notation, the cases and numbers it used.'),
        takeaway: str('What the whole topic comes down to, in one plain sentence: it stands on the student\'s cheat sheet.'),
        formulas: list({ type: 'string' }, 'The 0 to 4 formulas or rules to know by heart, each in $TeX$, with a few words if it needs them.'),
        needs: list({ type: 'string' }, 'What has to be understood before it: 0 to 3 topics by their usual names, one level down only (for LU decomposition: "Gaussian elimination", not "multiplication").'),
        answer: str('Only for a lesson about one problem: its result, with its unit, and the letter of the option.'),
        accept: str('Only if a reported place that "a student could not read" is meant to be so: why.'),
      }, ['title', 'goal', 'summary', 'takeaway', 'needs']),
      async run(about) {
        const why = await unfinished(about.accept);
        if (why) throw no(why);
        const done = await publish({ raw: now.raw, about, quiz: JSON.parse(read('quiz.json')) });
        return { content: `Handed in: ${clock(done.dur)}.`, done };
      },
    },
  ];
  return { tools, play, report: () => report(), planned: () => planned };
}
