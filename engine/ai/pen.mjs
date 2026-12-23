// The pen: the tutor draws by writing a few lines of Python (pen.py says what they can call), and what they work out comes back
// as shapes in the drawing's own units, which shared/pen.mjs puts on the page.
import { readFileSync } from 'node:fs';
import katex from 'katex';
import { splitMath, unmarked } from '../shared/text.mjs';
import { runPythonAsync } from './python.mjs';

const LIBRARY = readFileSync(new URL('./pen.py', import.meta.url), 'utf8');

/** What the pen can do, for the prompts of those who draw with it. */
export const PEN_RULES = String.raw`Points are (x, y), or (x, y, z) for a 3D view (x towards you, y right, z up). The view and the scale fit themselves and labels find a free spot: never add offsets for them.
2D: point(p) line(a, b, …) arrow(a, b) vector(at, components) circle(c, r) ellipse(c, rx, ry) arc(c, r, deg0, deg1) polygon(a, b, c, …) rect(corner, opposite) angle(vertex, towards_a, towards_b) right_angle(v, a, b) dim(a, b, "length mark") text(p, "words") into(p) out(p) (⊗ ⊙ vectors through the page)
Maths: axes("t (s)", "v (m/s)") curve(f, a, b) (f gives y, or a point for a path; arrow=True shows its direction) area(f, a, b, g=0) field(lambda x, y: (Fx, Fy)) (or field(F, [points])) hline(y) vline(x); axes(…, xticks={value: "name"}) names ticks.
3D: sphere(c, r) cylinder(a, b, r) ring(c, r, normal=n) plane(centre, half_u, half_v) cuboid(a, b); arrows, lines, points, curves and fields take 3D points too.
Between two points: resistor capacitor inductor battery source switch diode lamp ammeter voltmeter spring; also ground(p) wall(a, b).
panel("title") starts a second picture beside the first (at most 3).
Every call takes: a label as a string ("E_r", "Q_enc", "30°"; no $), color="blue|orange|green|purple|grey|yellow|pink|ink", dashed=True, fill=True, side="above|below|left|right", width="thin|thick", faint=True and id="name".
Python: loops, lambdas, f-strings and all of math; polar(r, deg) is a point; no imports.`;

const symbol = (cmd) => katex.renderToString(cmd, { output: 'mathml', throwOnError: false, strict: false }).replace(/<annotation[\s\S]*?<\/annotation>|<[^>]+>/g, '').trim();
/** TeX as plain writing, for a drawing's label: "$\vec{v}_0$" is "v_0", "$2\pi r$" is "2π r". _ and ^ stay, for whoever sets them. */
function words(s) {
  const plain = (t) => {
    let out = t, was;
    do { was = out; out = out.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2').replace(/\\sqrt\{([^{}]*)\}/g, '√($1)').replace(/\\(?:vec|hat|bar|text|mathrm|mathbf|mathit|ce)\{([^{}]*)\}/g, '$1'); } while (out !== was);
    return out.replace(/\\(?:left|right|q?quad)(?![A-Za-z])|\\[ ,;:!]/g, ' ').replace(/\\[A-Za-z]+/g, symbol).replace(/([_^])\{([^{}]*)\}|[{}]/g, (all, mark) => (mark ? all : '')).replace(/ {2,}/g, ' ').trim();
  };
  const text = unmarked(s);
  return text.includes('$') ? splitMath(text).map((part, i) => (i % 2 ? plain(part.replace(/^\$+|\$+$/g, '')) : part)).join('') : /\\[A-Za-z]/.test(text) ? plain(text) : text;
}

const clean = (code) => [code].flat().join('\n').replace(/^\s*```\w*\n?|\n?```\s*$/g, '').replace(/^\s*(?:from\s+(?:matplotlib|pylab|pen|manim|turtle)[\w.]*\s+import.*|import\s+(?:matplotlib|pylab|pen|manim|turtle)[\w., ]*.*|(?:plt|fig)\.(?:show|savefig|tight_layout)\(.*\)|(?:fig\s*,\s*)?ax\w*\s*=\s*plt\..*)$/gm, '');
/** Runs a drawing's lines. Resolves with { panels, errors }: a line that fails costs only itself, and nothing drawn means no panels. */
export async function runPen(lines) {
  const code = clean(lines), job = JSON.stringify(JSON.stringify([{ code, program: '', facts: {} }])).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const r = await runPythonAsync(code, { timeout: 8e3, wrap: () => LIBRARY.replace('(__JOB__)', () => `(${job})`) });
  if (!r.ok) return { panels: [], errors: [String(r.error).split('\n').pop()] };
  const [{ panels, errors }] = JSON.parse(r.stdout.trim().split('\n').pop());
  return { errors, panels: panels.map((p) => ({ ...p, title: words(p.title), ...(p.axes && { axes: { ...p.axes, x: words(p.axes.x), y: words(p.axes.y) } }), shapes: p.shapes.map((x) => ({ ...x, label: words(x.label) })) })) };
}
