// The pen for whoever draws with a model: the lesson writer and the tutor. The model writes a few lines of Python; pen.py
// turns them into shapes in the sandbox; engine/shared/pen.mjs draws them. A slip costs its own line, never the drawing.
import { readFileSync } from 'node:fs';
import { plainTex } from '../plan/fit.mjs';
import { findPhrase } from '../plan/fix.mjs';
import { knownValues } from '../plan/numbers.mjs';
import { runPythonAsync } from './python.mjs';

const LIBRARY = readFileSync(new URL('./pen.py', import.meta.url), 'utf8');

/** What the pen can do, for the prompts of those who draw with it. */
export const PEN_RULES = String.raw`Points are (x, y), or (x, y, z) for a 3D view (x towards you, y right, z up). The view and the scale fit themselves and labels find a free spot: never add offsets for them.
2D: point(p) line(a, b, …) arrow(a, b) vector(at, components) circle(c, r) ellipse(c, rx, ry) arc(c, r, deg0, deg1) polygon(a, b, c, …) rect(corner, opposite) angle(vertex, towards_a, towards_b) right_angle(v, a, b) dim(a, b, "length mark") text(p, "words") into(p) out(p) (⊗ ⊙ vectors through the page)
Maths: axes("t (s)", "v (m/s)") curve(f, a, b) (f gives y, or a point for a path; arrow=True shows its direction) area(f, a, b, g=0) field(lambda x, y: (Fx, Fy)) (or field(F, [points])) hline(y) vline(x); axes(…, xticks={value: "name"}) names ticks.
3D: sphere(c, r) cylinder(a, b, r) ring(c, r, normal=n) plane(centre, half_u, half_v) cuboid(a, b); arrows, lines, points, curves and fields take 3D points too.
Between two points: resistor capacitor inductor battery source switch diode lamp ammeter voltmeter spring; also ground(p) wall(a, b).
panel("title") starts a second picture beside the first (at most 3).
Every call takes: a label as a string ("E_r", "Q_enc", "30°"; no $), color="blue|orange|green|purple|grey|yellow|pink|ink", dashed=True, fill=True, side="above|below|left|right", width="thin|thick", faint=True, id="name", and when="words the voice says": it appears as they are said (without when, it is there from the start).
Python: loops, lambdas, f-strings and all of math; polar(r, deg) is a point; no imports.`;

const clean = (code) => [code].flat().join('\n').replace(/^\s*```\w*\n?|\n?```\s*$/g, '').replace(/^\s*(?:from\s+(?:matplotlib|pylab|pen|manim|turtle)[\w.]*\s+import.*|import\s+(?:matplotlib|pylab|pen|manim|turtle)[\w., ]*.*|(?:plt|fig)\.(?:show|savefig|tight_layout)\(.*\)|(?:fig\s*,\s*)?ax\w*\s*=\s*plt\..*)$/gm, '');

/**
 * Runs drawings: `jobs` are { code, program, facts }, the lesson's program and numbers being there to draw with. Resolves
 * with one { panels, errors } a job; a drawing with nothing in it has no panels.
 */
export async function runPen(jobs, { timeout = 8e3 } = {}) {
  const list = jobs.map((j) => ({ code: clean(j.code), program: clean(j.program || ''), facts: Object.fromEntries(Object.entries(j.facts || {}).filter(([, v]) => typeof v === 'number')) }));
  const r = await runPythonAsync(list.map((j) => `${j.code}\n${j.program}`).join('\n'), { timeout, wrap: () => LIBRARY.replace('(__JOB__)', () => `(${ JSON.stringify(JSON.stringify(list)).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)})`) });
  if (!r.ok) return jobs.map(() => ({ panels: [], errors: [String(r.error).split('\n').pop()] }));
  const words = (s) => plainTex(s, { scripts: true });
  return JSON.parse(r.stdout.trim().split('\n').pop()).map(({ panels, errors }) => ({ errors, panels: panels.map((p) => ({ ...p, title: words(p.title), ...(p.axes && { axes: { ...p.axes, x: words(p.axes.x), y: words(p.axes.y) } }), shapes: p.shapes.map((s) => ({ ...s, label: words(s.label) })) })) }));
}

/**
 * Runs the drawings of a board that is about to be settled: each gets its shapes, and a part with `when` a cue at those
 * words. One that comes out empty goes back to its writer once (`repair(block, errors)`), and is left out if that fails too.
 */
export async function drawBoard(plan, board, { repair = null, log = () => {} } = {}) {
  const beats = Array.isArray(board?.beats) ? board.beats : [], blocks = beats.flatMap((beat) => (Array.isArray(beat?.show) ? beat.show : []).filter((b) => b?.type === 'drawing' && !b.panels));
  if (!blocks.length) return;
  const facts = knownValues({ ...plan, boards: [...(plan.boards || []).filter((b) => b && b !== board), board] }).scope, job = (b) => ({ code: b.code, program: plan.program, facts });
  const made = await runPen(blocks.map(job));
  await Promise.all(blocks.map(async (b, i) => {
    if (made[i].panels.length || !repair) return;
    log(`a drawing came out empty (${made[i].errors.join('; ') || 'it draws nothing'}); asking for it again`);
    const code = await repair(b, made[i].errors.length ? made[i].errors : ['it draws nothing']);
    if (code) { b.code = code; [made[i]] = await runPen([job(b)]); }
  }));
  const taken = new Set(beats.flatMap((beat) => (beat?.show || []).map((b) => b?.id))), names = new Map(); // a drawing's id -> the names it has had on this board
  for (const [i, b] of blocks.entries()) {
    const { panels, errors } = made[i], from = beats.findIndex((beat) => beat?.show?.includes(b));
    for (const e of errors) log(`drawing${b.id ? ` ${b.id}` : ''}: ${e}`);
    if (!panels.length) { beats[from].show = beats[from].show.filter((x) => x !== b); log('a drawing was left out'); continue; }
    const said = b.id || 'd', had = names.get(said) || (b.id ? names.set(said, [said]) && [] : [...taken]);
    if (had.length) { // the same drawing again, changed: it goes by a name of its own, and what points at it from here on means this one
      let n = 2;
      while (taken.has(`${said}_${n}`)) n++;
      b.id = `${said}_${n}`; taken.add(b.id); names.get(said)?.push(b.id);
      if (names.has(said)) for (const c of beats.slice(from).flatMap((beat) => beat?.cues || [])) { const [head, ...part] = String(c?.target ?? '').split('.'); if (had.includes(head)) c.target = [b.id, ...part].join('.'); }
    } else if (!b.id) { b.id = said; taken.add(said); }
    b.panels = panels;
  }
  // A part with `when` is cued where its words are said, as long as its drawing stands; without them it is there at once.
  for (const b of blocks.filter((x) => x.panels)) {
    const from = beats.findIndex((beat) => beat?.show?.includes(b)), next = beats.findIndex((beat, k) => k > from && beat?.show?.some((x) => x?.type === 'drawing' && x.side === b.side));
    const standing = beats.slice(from, next < 0 ? undefined : next).filter((beat) => typeof beat?.say === 'string');
    for (const shape of b.panels.flatMap((p) => p.shapes)) {
      if (!shape.when) continue;
      for (const unique of [false, true]) {
        const beat = standing.find((x) => findPhrase(shape.when, x.say, { unique })), at = beat && findPhrase(shape.when, beat.say, { unique });
        if (at && (!unique || 2 * at.split(/\s+/).length > shape.when.split(/\s+/).length)) { (beat.cues ||= []).push({ do: 'reveal', target: `${b.id}.${shape.id}`, at }); break; }
      }
    }
  }
}
