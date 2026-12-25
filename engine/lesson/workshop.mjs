// The room a lesson is made in: its folder, the stage it is tried on, and the tools the maker has. Everything the maker writes
// is run at once, so it always knows whether the lesson plays and what a student could not read.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { runPythonAsync } from '../ai/python.mjs';
import { wrongSums } from '../shared/numbers.mjs';
import { stills } from '../stage/timeline.mjs';
import { clock, transcript } from './transcript.mjs';

const STILL = 12; // seconds a student looks at a stage on which nothing happens before their eyes leave
const OWN = /^(?:parts\/[\w-]+\.js|quiz\.json|notes\.md)$/, SHARED = 'shared.js';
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
  if (!r.ok) throw no(`the program stopped: ${String(r.error).trim().split('\n').slice(-3).join('\n').slice(0, 800)}`);
  return r.stdout.slice(0, 12000) || 'It printed nothing.';
}
export const PYTHON = { name: 'python', exact: true, description: 'Run a Python program and read what it prints (math, sympy, numpy and fractions are there).',
  parameters: obj({ code: str('The program. Print what you want to know.') }, ['code']), run: ({ code }) => python(code) };

/**
 * `studio` runs and photographs the code, `reviewer` has it read by others, `publish` records it, `library(id)` is the folder of
 * another lesson. Returns the tools, and `play` and `report` for whoever starts the work.
 */
export function openWorkshop({ dir, studio, library = null, reviewer, publish }) {
  mkdirSync(join(dir, 'parts'), { recursive: true });
  let now = null; // the lesson as it stands: { lesson, raw, problems, roomy }, { error } or { empty }
  let checked = null; // what the last review saw, and whether it found something wrong
  const at = (p) => join(dir, p), read = (p) => readFileSync(at(p), 'utf8'), files = () => filesIn(dir), parts = () => files().filter((f) => f.name !== SHARED);

  async function play() {
    if (!parts().length) return (now = { empty: true });
    const r = await studio.run(files());
    if (r.error) return (now = r);
    const { problems, roomy } = await studio.inspect(r.lesson);
    return (now = { ...r, problems: [...miswritten(r.lesson), ...problems], roomy });
  }
  const played = () => { if (!now?.lesson) throw no(report()); return now.lesson; };
  const partAt = (t) => now.lesson.parts.findLastIndex((p) => t >= p.t - 0.01), where = (t) => `part ${partAt(t) + 1}, ${clock(t)}`;

  /** How the lesson stands, in words; `only`: what is wrong in this part. */
  function report(only = null) {
    if (now.empty) return 'There is no part yet.';
    if (now.error) return `It does not run. parts/${now.error.file}${now.error.line ? `, line ${now.error.line}` : ''}: ${now.error.message}`;
    const { lesson, raw, problems, roomy } = now, here = (part) => only == null || part === only;
    const words = (i) => lesson.says.filter((s) => s.part === i).reduce((n, s) => n + s.text.split(/\s+/).length, 0);
    const length = (i) => clock((lesson.parts[i + 1]?.t ?? lesson.dur) - lesson.parts[i].t);
    const seen = problems.filter((p) => here(partAt(p.t))), still = stills(lesson, STILL).filter((x) => here(partAt(x.from)));
    const during = ({ from, to }) => `${Math.round(to - from)} s from ${clock(from)}, "${lesson.subs.filter(([a]) => a >= from - 1 && a < to).map(([, , s]) => s).join(' ').slice(0, 90)}…"`;
    return [
      `It runs: ${clock(lesson.dur)} in all. ${lesson.parts.map((p, i) => `${i + 1} "${p.title}" ${length(i)}, ${words(i)} words`).join('; ')}.`,
      seen.length && `Put this right:\n${seen.slice(0, 14).map((p) => `- ${where(p.t)}: ${p.what}`).join('\n')}${seen.length > 14 ? `\n- and ${seen.length - 14} more` : ''}`,
      problems.length > seen.length && `(${problems.length - seen.length} such places in other parts.)`,
      ...roomy.filter((r) => here(r.part)).map((r) => `Part ${r.part + 1} never leaves ${r.across ? 'x' : 'y'} ${r.from} to ${r.to}: the rest of the stage stays black all the time. On a phone, bigger is clearer.`),
      raw.never.length && `Made but never shown: ${raw.never.slice(0, 6).join(', ')}.`,
      still.length && `The voice goes on while nothing happens on the stage. Let the picture show what is said there, or say less:\n${still.slice(0, 6).map((x) => `- ${during(x)}`).join('\n')}`,
    ].filter(Boolean).join('\n');
  }

  // ── Files ──
  function own(path) {
    const p = normalize(String(path || '')).replace(/^\.\//, '');
    if (!OWN.test(p)) throw no('the files are parts/<name>.js (parts/shared.js for what they share), quiz.json, and notes.md for yourself');
    return p;
  }
  /** What a changed file means for the lesson. */
  async function changed(path, what) {
    if (path === 'notes.md') return what;
    if (path === 'quiz.json') { const fault = quizFault(read(path), now?.lesson?.parts.length); return fault ? `${what} But ${fault}.` : `${what} It is a good file.`; }
    await play();
    const part = parts().findIndex((f) => `parts/${f.name}` === path);
    return `${what}\n${report(part < 0 ? null : part)}`;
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
  async function look(moments, layout) {
    const pictures = await studio.pictures(played(), moments, layout);
    return pictures.map((jpeg) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } }));
  }
  /** The end of every sentence of these parts, when all it brought is there. */
  function rests(only) {
    const { says, dur } = played(), said = says.filter((s) => only.includes(s.part));
    return said.length ? said.map((s) => ({ t: s.rest, label: `${clock(s.rest)} (${s.rest.toFixed(1)}) · ${s.text}` })) : [{ t: dur - 0.7, label: 'the end' }];
  }
  const every = () => played().parts.map((_, i) => i);

  // ── Reviews ──
  const hash = (x) => createHash('sha1').update(JSON.stringify(x)).digest('hex');
  /** What a review looks at: the quiz, and every part together with what the parts share. */
  function version() {
    const shared = files().find((f) => f.name === SHARED)?.code;
    return { quiz: hash(read('quiz.json')), parts: parts().map((f) => hash([shared, f.code])) };
  }
  async function review({ reply, student }) {
    const lesson = played(), fault = existsSync(at('quiz.json')) ? quizFault(read('quiz.json'), lesson.parts.length) : 'it is not written yet';
    if (fault) throw no(`quiz.json comes first, it is reviewed too: ${fault}`);
    const v = version(), all = every(), fresh = checked ? all.filter((i) => !checked.v.parts.includes(v.parts[i])) : all;
    const see = async (these) => ({ text: transcript(lesson, these), pictures: these.length ? await look(rests(these)) : [] });
    const changes = await see(fresh);
    const whole = checked && !student ? null : fresh.length === all.length ? changes : await see(all);
    const said = await reviewer({ changed: changes, whole, names: fresh.map((i) => i + 1), quiz: checked?.v.quiz === v.quiz ? null : read('quiz.json'), reply });
    checked = { v, wrong: said.wrong };
    return said.report;
  }

  const tools = [
    {
      name: 'write_file', exact: true,
      description: 'Write a file of the lesson, whole. Parts are run at once: the answer says whether the lesson plays, how long it is, and what a student could not read.',
      parameters: obj({ path: str('parts/01-name.js, parts/shared.js, quiz.json, or notes.md (for yourself).'), content: str('Everything the file holds.') }, ['path', 'content']),
      run({ path, content }) { const p = own(path); writeFileSync(at(p), String(content)); return changed(p, `Written: ${p}.`); },
    },
    {
      name: 'edit_file', exact: true,
      description: 'Change a file: `old`, which stands in it exactly once, becomes `new`. Several edits of one file go in one call, as `edits`.',
      parameters: obj({
        path: str('The file.'), old: str('Text copied exactly from the file, long enough to stand there only once.'), new: str('What it becomes.'),
        edits: list(obj({ old: str('As above.'), new: str('As above.') }, ['old', 'new']), 'Instead of old and new: several changes, made in order.'),
      }, ['path']),
      run({ path, old, new: next, edits }) {
        const p = own(path);
        writeFileSync(at(p), edit(read(p), Array.isArray(edits) && edits.length ? edits : [{ old, new: next }], p));
        return changed(p, `Changed: ${p}.`);
      },
    },
    {
      name: 'delete_file', description: 'Remove a file of the lesson.', parameters: obj({ path: str('The file.') }, ['path']),
      run({ path }) { const p = own(path); rmSync(at(p)); return changed(p, `Removed: ${p}.`); },
    },
    {
      name: 'read_file',
      description: 'Read a file of this lesson, or an earlier lesson of the library: lessons/<id>/lesson.md is all it says and shows, lessons/<id>/parts/… its code. A folder gives the names in it.',
      parameters: obj({ path: str('The file or folder.') }, ['path']), run: ({ path }) => readAny(path),
    },
    { ...PYTHON, description: `${PYTHON.description} For every number and result of the lesson.` },
    {
      name: 'watch',
      description: 'See the lesson. With `part`: how the stage looks at the end of every sentence of that part. With `at`: at these seconds of the lesson, bigger (for a movement, several moments close together). With neither: the whole lesson.',
      parameters: obj({ part: { type: 'integer', description: 'The part, from 1.' }, at: list({ type: 'number' }, 'Seconds from the start of the lesson, up to 12.') }),
      async run({ part, at: seconds }) {
        const lesson = played();
        if (seconds?.length) {
          const moments = [seconds].flat().map(Number).filter((t) => t >= 0 && t <= lesson.dur).slice(0, 12).map((t) => ({ t, label: `${clock(t)} (${t}) · ${lesson.says.findLast((s) => s.t0 <= t)?.text || ''}` }));
          if (!moments.length) throw no(`the lesson runs from 0 to ${lesson.dur.toFixed(0)} seconds`);
          return { content: [{ type: 'text', text: `${moments.length} moments, in reading order.` }, ...await look(moments, { across: 2, down: 2 })] };
        }
        if (part != null && !lesson.parts[part - 1]) throw no(`there are ${lesson.parts.length} parts`);
        const moments = rests(part == null ? every() : [part - 1]);
        return { content: [{ type: 'text', text: `${part ? `Part ${part}` : 'The whole lesson'}: ${moments.length} sentences, in reading order; each picture is the stage at the end of the sentence above it.` }, ...await look(moments)] };
      },
    },
    {
      name: 'review',
      description: 'Have the finished lesson gone through by two people who have not seen it: a checker who recomputes everything (the quiz too), and a student who knows only what comes before. Asked again, the checker looks at what you changed.',
      parameters: obj({
        reply: str('To the checker, about something it reported that is right as it is: why. It looks at that again.'),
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
        played();
        if (now.problems.length && !about.accept) throw no(`there are still places to put right; or say in \`accept\` why one is meant to be so.\n${report()}`);
        if (!checked) throw no('it has not been reviewed');
        if (hash(checked.v) !== hash(version())) throw no('it has changed since it was reviewed: have it reviewed again');
        if (checked.wrong) throw no('the last review found something wrong in it: put that right and have it reviewed again, or say in `reply` why it is right as it is');
        const done = await publish({ raw: now.raw, about, quiz: JSON.parse(read('quiz.json')) });
        return { content: `Handed in: ${clock(done.dur)}.`, done };
      },
    },
  ];
  return { tools, play, report: () => report() };
}
