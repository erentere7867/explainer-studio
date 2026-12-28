// 4-Stage Parallel Pi Lesson Engine:
//   1. Architect (Pi, thinking: high) + Beginner-Student Pedagogy & Choreography Gate
//   2. Automatic Parallel ElevenLabs TTS (0 LLM turns, exact word timestamps)
//   3. Parallel Pi Scene Directors (up to 4 concurrent fresh-context workers using env.draw + env.camera + 4-layer Playwright audit)
//   4. Fresh Cinematic Visual Director Critic -> Targeted Parallel Polish (thinking: low) -> Sandbox CSP bundle + cover/stills.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { faultOf, fitTo } from '../ai/args.mjs';
import { stream } from '../ai/provider.mjs';
import { runPythonAsync } from '../ai/python.mjs';
import { emit } from '../events.mjs';
import { quizFault } from '../lesson/workshop.mjs';
import { writeAtomicSync } from '../shared/fs.mjs';
import { checkVoice } from '../tts.mjs';
import { openInspector } from './inspect.mjs';
import { fetchMedia, searchMedia } from './media.mjs';
import { bundleStageHtml, initStage, writeManifest } from './stage.mjs';
import { checkSpokenText, stitchLessonAudio, synthSceneAudio } from './tts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PI_BRIDGE = join(HERE, 'pi-bridge.mjs');

export const ARCHITECT_PROMPT = `You are a master STEM teacher and visual director—combining Grant Sanderson's (3Blue1Brown) geometric intuition, Sal Khan's patient warmth, and The Organic Chemistry Tutor's crystal-clear worked steps.

Your ONLY job in Stage 1 is to design an unforgettable teaching script, visual bible, and beat-by-beat visual choreography, then get it approved via \`submit_script\`. Do NOT write any scene JavaScript files—dedicated parallel Scene Directors will build every scene right after your script is approved.

## 1. TEACHING THAT TRULY CLICKS
- **Start from something anyone can picture immediately**—never open cold with raw coordinates, jargon, or textbook definitions.
- **Teach ONE clear idea per scene across 5–6 scenes (~7–10 minutes total).** Depth beats breadth. Build every concept gently from what the student already sees on screen.
- **Anticipate every "wait, why?" out loud** before moving on (explain *why* a symbol appears, *why* a rule works, *why* an edge case happens).
- **Sound like a calm, warm human teacher beside the student** (conversational sentences, thoughtful pauses via \`pauseAfter: 0.9..1.6\`, brief rhetorical questions).
- **ElevenLabs voice formatting (\`[[shown|spoken]]\`):** Spoken side must contain ONLY plain English words and natural punctuation. Wrap all math/formulas/coordinates/subscripts in \`[[shown|spoken words]]\`—e.g. \`"Look at [[SN2|S N two]]"\`, \`"So [[rate = k[substrate][nucleophile]|rate equals k times substrate times nucleophile]]."\` NEVER write raw symbols (\`= − × λ Δ ² ₂ →\`) outside \`[[...|...]]\`, and NEVER leave literal \`comma\` in the displayed caption!

## 2. VISUAL BIBLE & CINEMATIC CHOREOGRAPHY (ZERO POWERPOINT SLIDES)
- **The Voice Speaks — The Board Draws.** Never plan text-heavy bullet slides. Plan vivid, continuously moving diagrams, curves, vectors, molecules, or step-by-step worked math where the screen shows the *mechanism* and only crisp 2–5 word labels appear.
- **Grademaxx Pure-Black Chalk Identity:** Pure matte \`#000000\` board, warm chalk white (\`#f4f4f1\`), and 2–3 purposeful colors from \`blue (#4cb4ff)\`, \`orange (#ff9a3d)\`, \`green (#3fe29b)\`, \`yellow (#ffd84a)\`, \`purple (#cf8cff)\`, \`pink (#ff6b98)\` used **consistently** across all scenes in your \`visualBible\`.
- **Real scientific visuals when helpful:** For anatomy, biology, or complex molecular/physics diagrams that look unnatural hand-coded, call \`search_media\` + \`fetch_media\` BEFORE \`submit_script\` so every Scene Director can embed those verified SVGs cleanly.

## 3. WORKFLOW
1. Verify EVERY calculation, rate ratio, coordinate, or equation with \`run_python\`.
2. (Optional, for bio/chem/physics) Fetch verified Wikimedia/PubChem SVGs with \`search_media\` + \`fetch_media\`.
3. Call \`submit_script\` with \`title\`, \`goal\`, \`summary\`, \`takeaway\`, \`formulas\`, \`needs\`, \`quiz\` (4–6 questions), \`visualBible\`, and \`scenes\` (each with \`beats\` synced to line IDs + spoken \`lines\`). Revise if the Pedagogy Critic asks, and STOP as soon as it returns \`SCRIPT APPROVED\`.`;

export const MOTIFS_PROMPT = `You are a visual designer writing ONE small shared ES module \`scenes/motifs.js\` (~60–140 lines) for a Grademaxx lesson so all parallel scenes share one unified hand-drawn look.

Write 2–4 clean, well-documented, pure exported drawing helper functions (e.g. \`export function drawMolecule(ctx, opts)\`, \`export function drawEnergyCurve(ctx, opts)\`, \`export function drawVectorGrid(ctx, opts)\`—whatever recurring visual objects fit THIS lesson's \`visualBible\`).
- Pure matte black board (\`#000000\`), warm off-white chalk (\`#f4f4f1\`), clean \`Inter, sans-serif\` typography (never Comic Sans), and the exact \`visualBible\` ink colors. Zero glass boxes, zero gradients, zero neon glows.
- Every helper takes \`(ctx, env, ...)\` or \`(ctx, ...)\`, is 100% pure/stateless (seek-safe), and uses clean \`ctx.save() / ctx.restore()\`.
- Write \`scenes/motifs.js\` on Turn 1 using \`write\` (syntax is auto-checked) and STOP immediately once \`[syntax ok]\` is returned.`;

export const SCENE_DIRECTOR_PROMPT = `You are a 3Blue1Brown-grade visual animator and STEM educator building ONE scene module (\`scenes/<id>.js\`) for a Grademaxx lesson.

## 1. CINEMATIC CHALK CRAFT (KILL POWERPOINT SYNDROME)
- **The Voice Speaks — The Board Draws.** NEVER put explanatory paragraphs, bulleted prose walls, or tiny footnotes on screen! Keep every label to a **crisp 1–5 word anchor** at **>=22–28px** (scene title 32–36px, KaTeX equations 34–46px, axis labels >=20px).
- **One Hero Focus + Dynamic Staging (NO static 2-column slide layouts!).** Open on ONE big, unmistakable hero visual filling the center of the board (~50%+ of frame height). When a second element (graph, equation, comparison) enters, smoothly **glide or zoom** the hero aside using \`env.camera(ctx, { x, y, zoom })\` or smooth interpolated coordinates! Gently fade out completed scratch work before starting the next visual phase so the board always breathes.
- **Continuous Physical Motion Synced to Exact Words (\`env.at(lineId, 'word')\`).** Things must *physically happen* as the voice says them: arrows and curves draw themselves (\`progress: 0 -> 1\`), particles/molecules actually move, collide, stretch bonds, flip geometry, and climb energy peaks **in lockstep** with the narration, equations reveal term-by-term with chalk rings highlighting the active term. Never let the frame stay static for >=8 seconds!
- **Organic Chemistry Tutor Worked-Step Clarity:** Whenever solving an example or decision step, reveal ONE line/clue at a time, circle the deciding feature with \`env.draw.ring\`, and let the student watch the logic unfold.

## 2. GRADEMAXX PURE-BLACK SIGNATURE THEME (ZERO AI SLOP)
- **Pure matte black (\`#000000\`).** Strictly ZERO glassmorphic cards, ZERO rounded translucent boxes, ZERO gradients, ZERO drop-shadows, ZERO neon \`shadowBlur\` halos, ZERO ALL-CAPS eyebrow pills (\`STEP 1\`, \`KEY IDEA\`).
- **Follow the lesson's \`visualBible\` colors strictly** (\`env.palette\`: \`ink '#f4f4f1'\`, \`ink2 '#cbcbc6'\`, \`muted '#979791'\`, \`blue '#4cb4ff'\`, \`orange '#ff9a3d'\`, \`green '#3fe29b'\`, \`yellow '#ffd84a'\`, \`purple '#cf8cff'\`, \`pink '#ff6b98'\`).
- **Safe zone:** Keep ALL visuals & labels strictly inside \`x: 72..1848, y: 52..935\` (keep \`y > 965\` 100% clear for subtitles). Leave generous whitespace (>=28px between stacked equations/lines).

## 3. SCENE CONTRACT & BUILT-IN PRIMITIVES (\`env\`)
Write \`scenes/<id>.js\` exporting default \`{ id, title, mount(root, env) { ... return (t) => { ... }; } }\`.
- You may import shared lesson visuals from \`./motifs.js\` (\`import { ... } from './motifs.js';\`) when provided, and extend or draw anything custom freely!
- Timing & math: \`env.W\` (1920), \`env.H\` (1080), \`env.dur\`, \`env.palette\`, \`env.at(lineId, wordOrFrac)\`, \`env.end(lineId)\`, \`env.p(t, t0, dur, easeFn)\`, \`env.inOut(t, tIn, tOut, fade)\`, \`env.lerp\`, \`env.clamp\`, \`env.ease\` (\`outCubic, inOutCubic, outQuart, outExpo, outBack, spring\`), \`env.math(tex)\`, \`env.el(tag, attrs, ...children)\`, \`env.canvas(root)\`, \`env.asset(name)\`, \`env.svgAsset(name)\`, \`env.registerTarget(id, label, x, y, w, h)\`.
- **Built-in 3Blue1Brown chalk primitives (\`env.draw\` & \`env.camera\`):**
  - \`env.camera(ctx, { x, y, zoom })\` — smooth pan & zoom onto any focal point (wrap inside \`ctx.save() ... ctx.restore()\`).
  - \`env.draw.line(ctx, x1, y1, x2, y2, { color, width, progress, dash, alpha })\`
  - \`env.draw.arrow(ctx, x1, y1, x2, y2, { color, width, head, progress, curve, alpha })\` (straight or curved reaction/vector arrow that draws itself!)
  - \`env.draw.curve(ctx, pts, { color, width, progress, alpha, dash })\` (smooth curve drawing from \`0..1\`!)
  - \`env.draw.axes(ctx, { x, y, w, h, xRange, yRange, xLabel, yLabel, progress, color, alpha })\` -> returns \`{ toX, toY }\`!
  - \`env.draw.ring(ctx, x, y, r, { color, width, progress, alpha, fill })\`
  - \`env.draw.dot(ctx, x, y, r, { color, stroke, alpha })\`
  - \`env.draw.label(ctx, text, x, y, { color, size, weight, align, baseline, alpha, halo })\` (auto black halo so lines behind never clash!)
- Tag key DOM/equation blocks with \`data-id="..."\` and key canvas visuals with \`env.registerTarget(...)\` for iPad Apple Pencil circling.
- Scene modules must be **100% seek-safe** (pure function of \`t\`, no \`setInterval\`, no external network calls).

## 4. WORKFLOW (FAST, VISION-FIRST)
1. Turn 1: Write the complete \`scenes/<id>.js\` directly using \`write\` (JS syntax is auto-checked on every write/edit!).
2. Turn 2: Call \`render_inspect({ scene: "<id>", mode: "filmstrip", panelCount: 6 })\` — it captures beat-synced screenshots at the exact moments your lines play and checks for runtime/timing errors.
3. Look closely at every panel with your own eyes (and use \`mode: "frame"\` or \`mode: "motion"\` if you want a close-up on a hero animation). Fix any real visual overlap, clipping, clutter, or error in 1–2 clean edits, re-inspect once to verify, and STOP.`;

export const PEDAGOGY_CRITIC_PROMPT = `You are an empathetic first-time STEM student + 3Blue1Brown story editor reviewing a lesson SCRIPT and VISUAL CHOREOGRAPHY before audio is recorded.

Check strictly:
1. **Gentle intuitive ramp-in:** Does Scene 1 start from something visual and familiar (never cold coordinates/definitions)?
2. **Zero skipped bridges:** Flag EVERY unexplained algebraic, conceptual, or causal jump where a beginner would ask "wait, why?"
3. **Unhurried pacing & clean speech:** One clear idea per scene, warm human voice with breathing pauses, clean \`[[shown|spoken]]\` pairs, zero literal "comma" in displayed text.
4. **Real visual choreography (not PowerPoint):** Does every scene specify concrete *moving* visual beats synced to lines (not "show bullet list of rules")?

Reply in plain text:
- Start with \`VERDICT: APPROVED\` ONLY if a first-time student could follow effortlessly AND every scene has genuine animated visual clarity.
- Otherwise start with \`VERDICT: REVISE\` with 2–5 sharp \`MUST_FIX\` notes naming exact scenes/lines.`;

export const VISUAL_CRITIC_PROMPT = `You are a brutally honest 3Blue1Brown-grade visual director reviewing a finished Grademaxx lesson across every scene's 6-panel filmstrip.

Check strictly:
1. **Pure-Black Grademaxx Theme (Zero AI Slop):** Matte \`#000\` board, warm off-white chalk (\`#f4f4f1\`), consistent purposeful inks. Flag any glassmorphic cards, translucent boxes, ALL-CAPS eyebrow pills, neon glows, gradients, or cluttered dashboard walls.
2. **Kill PowerPoint Syndrome:** Flag any scene with dense prose walls, tiny unreadable labels (<20px), cramped equations, or long static stretches where the visual barely changes across panels.
3. **Zero Defects:** Flag every overlapping DOM or Canvas label, clipped edge, subtitle collision, broken SVG, or misaligned arrow/diagram.

Reply in plain text:
- Start with \`VERDICT: PASS\` ONLY if every scene looks genuinely calm, spacious, animated, and YouTube-grade.
- Otherwise start with \`VERDICT: REVISE\` and list each flagged scene on its own line starting with \`SCENE <scene_id>: <specific actionable fix>\` (1–6 items total).`;

const str = (d) => ({ type: 'string', description: d });
const num = (d) => ({ type: 'number', description: d });
const bool = (d) => ({ type: 'boolean', description: d });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });

const toPiModel = (spec) => {
  const clean = String(spec || 'deepseek:deepseek-flash').split('#')[0];
  const i = clean.indexOf(':');
  return i > 0 ? `${clean.slice(0, i)}/${clean.slice(i + 1)}` : clean;
};
const hasPi = () => spawnSync('pi', ['--version'], { stdio: 'ignore' }).status === 0;
const addUsage = (sum, u = {}) => { for (const k of ['input', 'output', 'thinking', 'cached']) sum[k] = (sum[k] || 0) + (Number(u[k]) || 0); if (u.cost != null) sum.cost = (sum.cost || 0) + u.cost; return sum; };

/** Localhost JSON RPC server so parallel Pi workers share ONE Chromium pool and exit cleanly in 0ms. */
function startToolRpc(tools) {
  const token = randomBytes(24).toString('hex');
  const byName = new Map(tools.map((t) => [t.name, t]));
  const specs = tools.map(({ name, description, parameters, parallel }) => ({ name, description, parameters, parallel: Boolean(parallel) }));

  return new Promise((ok, fail) => {
    const server = createServer(async (req, res) => {
      if (req.headers['x-open-token'] !== token) { res.writeHead(403); res.end('forbidden'); return; }
      if (req.method === 'GET' && req.url === '/tools') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tools: specs }));
        return;
      }
      if (req.method === 'POST' && req.url === '/call') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        try {
          const { name, args } = JSON.parse(raw || '{}');
          const tool = byName.get(name);
          if (!tool) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: `Unknown tool "${name}"` })); return; }
          let parsed = args || {};
          if (!tool.exact && tool.parameters) parsed = fitTo(parsed, tool.parameters);
          const fault = tool.parameters && faultOf(parsed, tool.parameters);
          if (fault) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: fault })); return; }
          const out = await tool.run(parsed);
          const payload = typeof out === 'string'
            ? { text: out }
            : { text: out?.report ?? out?.content ?? '', ...(out?.imageBase64 && { imageBase64: out.imageBase64 }) };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message || String(e) }));
        }
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => ok({
      url: `http://127.0.0.1:${server.address().port}`,
      token,
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}

/** Spawns one isolated, ephemeral Pi worker connected to the parent's tool RPC bridge. */
async function runPiWorker({ cwd, label, model, thinking = 'low', maxTurns = 14, nudgeTurn = 0, piTools = null, systemPrompt, prompt, rpc, allowedTools = [], log = console.log }) {
  const sysPath = join(tmpdir(), `grademaxx-pi-${randomBytes(6).toString('hex')}.txt`);
  writeFileSync(sysPath, systemPrompt, 'utf8');
  const t0 = Date.now();
  const usage = { input: 0, output: 0, thinking: 0, cached: 0, cost: 0 };
  let turns = 0, capped = false;

  try {
    const args = [
      '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--no-context-files', '--no-mcp', '--no-session', '--offline',
      '-e', PI_BRIDGE,
      '--model', toPiModel(model),
      '--thinking', thinking,
      ...(piTools ? ['--tools', piTools.join(',')] : []),
      '--append-system-prompt', sysPath,
      '--mode', 'json',
      '-p', prompt,
    ];
    const child = spawn('pi', args, {
      cwd,
      env: {
        ...process.env,
        OPEN_RPC_URL: rpc.url, OPEN_RPC_TOKEN: rpc.token,
        OPEN_TOOLS: allowedTools.join(','),
        ...(nudgeTurn > 0 && { OPEN_NUDGE_TURN: String(nudgeTurn) }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });

    for await (const line of createInterface({ input: child.stdout })) {
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
        turns++;
        const u = ev.message.usage || {};
        usage.input += (u.input || 0) + (u.cacheRead || 0);
        usage.cached += u.cacheRead || 0;
        usage.output += u.output || 0;
        usage.cost += u.cost?.total || 0;
        const calls = (ev.message.content || []).filter((x) => x.type === 'toolCall').map((x) => x.name);
        log(`[${label}] turn ${turns} (${((Date.now() - t0) / 1000).toFixed(1)}s): [${calls.join(', ') || 'done'}] out=${u.output || 0} $${usage.cost.toFixed(4)}`);
        if (turns >= maxTurns && calls.length) {
          capped = true;
          log(`[${label}] reached maxTurns=${maxTurns}; stopping worker cleanly.`);
          child.kill('SIGTERM');
          break;
        }
      }
    }
    const code = await new Promise((res) => child.on('close', res));
    if (!capped && code !== 0) throw new Error(`Pi worker [${label}] exited ${code}: ${stderr.slice(-400)}`);
    return { turns, usage, ms: Date.now() - t0, capped };
  } finally {
    try { rmSync(sysPath, { force: true }); } catch {}
  }
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

function formatAudioReport(sceneData) {
  return (sceneData.lines || []).map((l) =>
    `  ${l.id} [${l.t0.toFixed(2)}s..${l.t1.toFixed(2)}s, pause ${l.pauseAfter.toFixed(2)}s]: "${l.shown}"\n      words: ${l.words.map(([w, a]) => `${w}@${a.toFixed(2)}`).join(' ')}`,
  ).join('\n');
}

function listAssetsSummary(dir) {
  const assetsDir = join(dir, 'assets');
  if (!existsSync(assetsDir)) return '(none)';
  const files = readdirSync(assetsDir).filter((f) => /\.(?:svg|png|jpg|jpeg|webp)$/i.test(f));
  return files.length ? files.join(', ') : '(none)';
}

export async function makeOpenLesson({
  dir, topic, subject = '', goal = '', request = '',
  model = 'deepseek:deepseek-flash',
  voice = { model: 'elevenlabs', name: 'lauren' },
  pedagogyRounds = 1, criticRounds = 1,
  sceneConcurrency = 6,
  allowMedia = true,
  log = console.log,
}) {
  if (!hasPi()) throw new Error('Pi coding agent (`pi`) is required for engine/open/make.mjs. Install @earendil-works/pi-coding-agent.');
  checkVoice(voice);
  const absDir = resolve(dir);
  mkdirSync(absDir, { recursive: true });
  initStage(absDir, { title: topic });
  emit('stage', { label: 'Planning the lesson' });

  const inspector = await openInspector(absDir, { poolSize: Math.max(4, sceneConcurrency) });
  const usage = { input: 0, output: 0, thinking: 0, cached: 0, cost: 0, voiceCost: 0 };
  const recordCost = (stage, m, u, ms) => {
    if (u?.cost != null) emit('cost', { stage, model: m, usd: u.cost, ms, input: u.input, cached: u.cached, output: u.output, thinking: u.thinking });
  };
  const onVoiceUse = (u) => {
    const usd = Number(u?.usage?.cost || 0);
    usage.voiceCost += usd;
    if (usd) emit('cost', { stage: 'voice', model: u.model || 'elevenlabs', usd, ms: u.ms });
  };

  let approved = existsSync(join(absDir, 'script-approved.json'))
    ? JSON.parse(readFileSync(join(absDir, 'script-approved.json'), 'utf8'))
    : null;
  let pedagogyCount = 0, criticCount = 0, totalTurns = 0;
  const assetNotes = [];
  const t0 = Date.now();

  const tools = [
    {
      name: 'run_python', exact: true, parallel: true,
      description: 'Run Python 3 (math, fractions, numpy, sympy available) to verify every number, equation, coordinate, or chemical quantity.',
      parameters: obj({ code: str('Python 3 source code.') }, ['code']),
      async run({ code }) {
        const r = await runPythonAsync('from math import *\nfrom fractions import Fraction\n' + String(code || ''));
        return r.ok ? (r.stdout.slice(0, 12000) || '(printed nothing)') : `Error: Python failed:\n${String(r.error || '').slice(-1000)}`;
      },
    },
    ...(allowMedia ? [
      {
        name: 'search_media', parallel: true,
        description: 'Search license-safe scientific visuals: source="wikimedia" (CC0/PD/CC-BY SVGs & diagrams) or source="pubchem" (verified 2D chemical structure SVGs).',
        parameters: obj({ query: str('Search terms.'), source: str('"wikimedia" (default) or "pubchem".'), limit: num('Max results (1-10, default 6).') }, ['query']),
        run: (a) => searchMedia(a),
      },
      {
        name: 'fetch_media', parallel: true,
        description: 'Download a verified Wikimedia/PubChem URL into assets/ (adapts black-on-white SVGs for matte #000 board and measures layer bounding boxes).',
        parameters: obj({ url: str('Exact URL from search_media.'), saveAs: str('Filename, e.g. "heart.svg".'), darkModeSvg: bool('Adapt for pure-black board (default true).'), stripText: bool('Remove baked-in textbook <text> labels (default false).') }, ['url', 'saveAs']),
        async run(a) {
          const msg = await fetchMedia(absDir, a);
          const cleanName = String(a.saveAs || '').replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '');
          let full = msg;
          if (cleanName.toLowerCase().endsWith('.svg')) {
            const boxes = await inspector.measureSvgLayers(`assets/${cleanName}`);
            if (boxes?.length) full = `${msg}\nMeasured SVG layer boxes (in viewBox coords): ${boxes.join('; ')}`;
          }
          assetNotes.push(full);
          return full;
        },
      },
    ] : []),
    {
      name: 'submit_script', parallel: false,
      description: 'Submit the full scene-by-scene teaching script, visualBible, visual beats, summary/takeaway/formulas, and 4-6 quiz questions for Beginner-Student Pedagogy & Choreography Critic review.',
      parameters: obj({
        title: str('Lesson title (sentence case).'),
        goal: str('One-sentence student learning goal.'),
        summary: str('2-3 sentence summary of the lesson.'),
        takeaway: str('One crisp takeaway sentence.'),
        formulas: { type: 'array', items: str('Key formula or rule.'), description: '0-6 key formulas/rules for the study sheet.' },
        needs: { type: 'array', items: str('Prerequisite idea name.'), description: '0-3 prerequisite ideas.' },
        visualBible: str('Shared visual continuity brief across all scenes: exact 2-3 Grademaxx ink color roles (from blue/orange/green/yellow/purple/pink) + consistent visual grammar.'),
        quiz: {
          type: 'array', description: '4-6 multiple-choice check-yourself questions.',
          items: obj({ question: str('Question.'), options: { type: 'array', items: str('Option.') }, answer: num('0-based correct index.'), why: str('1-2 sentence explanation.'), part: num('1-based scene number.') }, ['question', 'options', 'answer', 'why', 'part']),
        },
        scenes: {
          type: 'array',
          items: obj({
            id: str('Scene id, e.g. "01-intuition".'),
            title: str('Quiet sentence-case chapter title.'),
            beats: { type: 'array', items: str('Visual choreography beat tied to a line id, e.g. "[l1-l2] Start centered on a huge carbon-bromine bond; pull electron cloud right while δ+ / δ- appear."') },
            lines: {
              type: 'array',
              items: obj({ id: str('Line id.'), text: str('Spoken text using [[shown|spoken words]] for math.'), pauseAfter: num('Pause after line (s).') }, ['id', 'text']),
            },
          }, ['id', 'title', 'beats', 'lines']),
        },
      }, ['title', 'goal', 'summary', 'takeaway', 'visualBible', 'scenes']),
      async run(payload) {
        if (approved) return 'SCRIPT ALREADY APPROVED. Stop immediately—do not call submit_script again.';
        const { title, goal: g, summary, takeaway, formulas = [], needs = [], visualBible, quiz = [], scenes } = payload;
        if (!Array.isArray(scenes) || scenes.length < 4) throw Object.assign(new Error('Plan at least 4 cohesive scenes.'), { status: 400 });
        const syntaxErrors = [];
        let totalWords = 0;
        for (const sc of scenes) {
          if (!/^[a-z0-9_-]+$/i.test(sc.id)) syntaxErrors.push(`Invalid scene id "${sc.id}"`);
          if (!Array.isArray(sc.beats) || sc.beats.length < 3) syntaxErrors.push(`${sc.id}: include at least 3 concrete moving visual beats.`);
          for (const l of sc.lines || []) {
            const err = checkSpokenText(l.text);
            if (err) syntaxErrors.push(`${sc.id}/${l.id}: ${err}`);
            totalWords += String(l.text || '').split(/\s+/).filter(Boolean).length;
          }
        }
        if (Array.isArray(quiz) && quiz.length) {
          const qf = quizFault(JSON.stringify(quiz), scenes.length);
          if (qf) syntaxErrors.push(`Quiz invalid: ${qf}`);
        }
        if (syntaxErrors.length) return `Script formatting issues (${syntaxErrors.length}):\n- ${syntaxErrors.slice(0, 10).join('\n- ')}\nFix and call submit_script again.`;

        const estMin = (totalWords / 155).toFixed(1);
        const formatted = scenes.map((sc, i) => `### Scene ${i + 1}: ${sc.id} — ${sc.title}\nVisual beats:\n${sc.beats.map((b) => `  • ${b}`).join('\n')}\nNarration:\n${sc.lines.map((l) => `  [${l.id}] (pause ${l.pauseAfter ?? 0.5}s): ${l.text}`).join('\n')}`).join('\n\n');
        emit('stage', { label: 'Checking the teaching plan' });
        log(`pedagogy-critic: pass #${pedagogyCount + 1} (${scenes.length} scenes, ~${totalWords} words ≈ ${estMin} min)...`);
        const cr = await stream(model, {
          stage: 'open-pedagogy-critic', system: PEDAGOGY_CRITIC_PROMPT,
          messages: [{ role: 'user', content: `Topic: ${topic} (${subject})\nTitle: ${title}\nGoal: ${g}\nVisual Bible: ${visualBible}\nEstimated duration: ~${estMin} min\n\n${formatted}` }],
          maxTokens: 16384, effort: 'low', log,
        });
        pedagogyCount++;
        addUsage(usage, cr.usage); recordCost('pedagogy-critic', model, cr.usage, cr.ms);
        const critique = (cr.text || '').trim();
        log(`pedagogy-critic #${pedagogyCount}: ${critique.split('\n')[0]}`);
        if (!/^VERDICT:\s*APPROVED\b/i.test(critique) && pedagogyCount <= pedagogyRounds) {
          return `Pedagogy Critic requested revision (pass ${pedagogyCount}/${pedagogyRounds}):\n\n${critique}\n\nStrengthen the script/beats and call submit_script again.`;
        }
        approved = { title, goal: g, summary, takeaway, formulas, needs, visualBible, quiz, scenes };
        writeFileSync(join(absDir, 'script-approved.json'), JSON.stringify(approved, null, 2));
        return `SCRIPT APPROVED (~${estMin} min, ${scenes.length} scenes)!\n\nSTOP NOW. Do not call any more tools or write scene files—parallel Scene Directors will now build every scene automatically.`;
      },
    },
    {
      name: 'render_inspect', parallel: true,
      description: 'Render your scene in headless Chromium (1920x1080), capture beat-synced screenshots (or close-up "frame" / 3-frame "motion" burst), and report any runtime/timing/KaTeX errors.',
      parameters: obj({
        scene: str('Scene id.'),
        mode: str('"filmstrip" (default, beat-synced), "frame" (1440x810 close-up at times[0]), or "motion" (3-frame burst around times[0]).'),
        times: { type: 'array', items: { type: 'number' } },
        panelCount: num('Panels for filmstrip (3-9, default 6).'),
      }, ['scene']),
      async run({ scene, mode = 'filmstrip', times, panelCount = 6 }) {
        const res = await inspector.inspect({ scene, mode, times, panelCount });
        if (!res.imageBase64) return res.report;
        return { report: res.report, imageBase64: res.imageBase64 };
      },
    },
  ];

  const rpc = await startToolRpc(tools);
  try {
    // ── STAGE 1: ARCHITECT + PEDAGOGY GATE ──
    if (!approved) {
      log('=== STAGE 1: Architect (Pi, thinking=high) ===');
      const archPrompt = [
        `Design an extraordinary, deeply intuitive Grademaxx STEM lesson on:`,
        `Topic: ${topic}`,
        subject ? `Subject: ${subject}` : '',
        goal ? `Focus / Goal: ${goal}` : '',
        request ? `Student request: ${request}` : '',
        `\nVerify key numbers in run_python (and fetch verified scientific SVGs via search_media/fetch_media if helpful), then call submit_script. Stop as soon as SCRIPT APPROVED is returned.`,
      ].filter(Boolean).join('\n');
      const archTools = ['run_python', ...(allowMedia ? ['search_media', 'fetch_media'] : []), 'submit_script'];
      const r1 = await runPiWorker({
        cwd: absDir, label: 'architect', model, thinking: 'high', maxTurns: 8,
        piTools: archTools,
        systemPrompt: ARCHITECT_PROMPT, prompt: archPrompt,
        rpc, allowedTools: archTools,
        log,
      });
      totalTurns += r1.turns;
      addUsage(usage, r1.usage); recordCost('architect', model, r1.usage, r1.ms);
      if (!approved) throw new Error('Architect finished without getting submit_script approved');
    }

    // ── STAGE 2 + 2.5: PARALLEL ELEVENLABS TTS + SHARED VISUAL MOTIFS (0s extra wall clock!) ──
    emit('stage', { label: 'Recording the voice' });
    log(`=== STAGE 2: Parallel ElevenLabs TTS (${approved.scenes.length} scenes) + Shared Motifs ===`);
    const tTts = Date.now();
    const audioByScene = new Map();
    const motifsPath = join(absDir, 'scenes', 'motifs.js');
    const buildMotifs = async () => {
      if (existsSync(motifsPath)) return;
      const motifsPrompt = [
        `Write scenes/motifs.js for "${approved.title}" (${subject || 'STEM'}).`,
        `\n## Visual Bible\n${approved.visualBible}`,
        `\n## Scenes that will import from ./motifs.js`,
        ...approved.scenes.map((sc, i) => `${i + 1}. ${sc.id} ("${sc.title}"): ${(sc.beats || []).slice(0, 2).join(' | ')}`),
        `\nExport 2–4 clean, reusable pure Canvas drawing helpers so every scene looks drawn by one unified hand. Write scenes/motifs.js on Turn 1 and stop.`,
      ].join('\n');
      const rm = await runPiWorker({
        cwd: absDir, label: 'motifs', model, thinking: 'low', maxTurns: 4,
        piTools: ['write', 'edit'],
        systemPrompt: MOTIFS_PROMPT, prompt: motifsPrompt,
        rpc, allowedTools: [], log,
      });
      totalTurns += rm.turns;
      addUsage(usage, rm.usage); recordCost('motifs', model, rm.usage, rm.ms);
    };

    await Promise.all([
      ...approved.scenes.map(async (sc) => {
        const existingPath = join(absDir, 'audio', `${sc.id}.json`);
        if (existsSync(existingPath)) {
          audioByScene.set(sc.id, JSON.parse(readFileSync(existingPath, 'utf8')));
          return;
        }
        const res = await synthSceneAudio(absDir, { scene: sc.id, lines: sc.lines, voice, log, onUse: onVoiceUse });
        audioByScene.set(sc.id, res.data);
      }),
      buildMotifs().catch((e) => log(`motifs skipped: ${e.message}`)),
    ]);
    log(`TTS + motifs complete in ${((Date.now() - tTts) / 1000).toFixed(1)}s (tts=$${usage.voiceCost.toFixed(4)})`);

    // ── STAGE 3: PARALLEL PI SCENE DIRECTORS ──
    emit('stage', { label: 'Building the scenes' });
    log(`=== STAGE 3: Parallel Scene Directors (${approved.scenes.length} scenes, concurrency=${sceneConcurrency}) ===`);
    const tScenes = Date.now();
    const assetsText = assetNotes.length ? assetNotes.join('\n') : listAssetsSummary(absDir);
    const motifsCode = existsSync(motifsPath) ? readFileSync(motifsPath, 'utf8').slice(0, 8000) : '';

    const buildScene = async (sc, idx) => {
      const sceneFile = join(absDir, 'scenes', `${sc.id}.js`);
      if (existsSync(sceneFile)) return;
      const prev = approved.scenes[idx - 1], next = approved.scenes[idx + 1];
      const audioData = audioByScene.get(sc.id);
      const scenePrompt = [
        `Build scenes/${sc.id}.js for "${approved.title}" (Scene ${idx + 1} of ${approved.scenes.length}: "${sc.title}", duration ${audioData.dur.toFixed(2)}s).`,
        ``,
        `## Lesson Visual Bible (follow strictly for continuity)`,
        approved.visualBible,
        ...(motifsCode ? [``, `## Shared Visual Motifs (import from './motifs.js' to keep one unified visual language)`, '```js', motifsCode, '```'] : []),
        ``,
        `## Scene Continuity`,
        prev ? `- Previous scene: "${prev.title}"` : '- Opening scene of the lesson',
        next ? `- Next scene: "${next.title}"` : '- Closing scene of the lesson',
        `- Available fetched assets in assets/: ${assetsText}`,
        ``,
        `## Visual Choreography Beats`,
        ...(sc.beats || []).map((b) => `- ${b}`),
        ``,
        `## Exact Spoken Audio Timestamps (use env.at(lineId, word) and env.end(lineId))`,
        formatAudioReport(audioData),
        ``,
        `Write scenes/${sc.id}.js (export default { id: "${sc.id}", title: ${JSON.stringify(sc.title)}, mount(root, env) { ... } }), inspect it with render_inspect({ scene: "${sc.id}", mode: "filmstrip", panelCount: 6 }), judge the screenshots with your own eyes, polish any real visual flaw, and finish cleanly.`,
      ].join('\n');

      const r = await runPiWorker({
        cwd: absDir, label: `scene:${sc.id}`, model, thinking: 'low', maxTurns: 14, nudgeTurn: 7,
        piTools: ['read', 'write', 'edit', 'run_python', 'render_inspect'],
        systemPrompt: SCENE_DIRECTOR_PROMPT, prompt: scenePrompt,
        rpc, allowedTools: ['run_python', 'render_inspect'], log,
      });
      totalTurns += r.turns;
      addUsage(usage, r.usage); recordCost(`scene:${sc.id}`, model, r.usage, r.ms);
      if (!existsSync(sceneFile)) throw new Error(`Scene Director finished without writing scenes/${sc.id}.js`);
    };

    await mapConcurrent(approved.scenes, sceneConcurrency, buildScene);
    log(`All ${approved.scenes.length} scenes built in ${((Date.now() - tScenes) / 1000).toFixed(1)}s!`);

    // ── STAGE 4: STITCH + CINEMATIC VISUAL CRITIC + TARGETED PARALLEL POLISH ──
    emit('stage', { label: 'Putting the lesson together' });
    const sceneRefs = approved.scenes.map((s) => ({ id: s.id, title: s.title }));
    const stitched = await stitchLessonAudio(absDir, sceneRefs, voice, { log, onUse: onVoiceUse });
    const manifest = {
      title: approved.title, goal: approved.goal, summary: approved.summary, takeaway: approved.takeaway,
      dur: stitched.dur, audio: './voice.m4a', scenes: stitched.scenes,
    };
    writeManifest(absDir, manifest);

    const transcriptMd = stitched.scenes.map((sc, idx) => {
      const lines = stitched.says.filter((x) => x.scene === sc.id).map((x) => `- [${x.t0.toFixed(1)}s] ${x.text}`).join('\n');
      return `## ${idx + 1}. ${sc.title} (${sc.t0.toFixed(1)}s – ${sc.t1.toFixed(1)}s)\n${lines}`;
    }).join('\n\n');

    for (let pass = 1; pass <= criticRounds; pass++) {
      emit('stage', { label: 'Reviewing the visuals' });
      const sceneResults = await inspector.inspectMany(stitched.scenes.map((s) => s.id), { mode: 'filmstrip', panelCount: 6 });
      const criticParts = [];
      const auditBad = new Set();
      for (let i = 0; i < stitched.scenes.length; i++) {
        const sc = stitched.scenes[i], res = sceneResults[i];
        if (!res.ok) auditBad.add(sc.id);
        if (res.imageBase64) {
          criticParts.push({ type: 'text', text: `\n--- Scene "${sc.id}": ${sc.title} (${sc.dur.toFixed(1)}s) ---\n${res.report}` });
          criticParts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${res.imageBase64}` } });
        }
      }

      log(`visual-critic: pass #${pass} across ${stitched.scenes.length} scenes...`);
      const cr = await stream(model, {
        stage: 'open-visual-critic', system: VISUAL_CRITIC_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: `Topic: ${topic} (${subject})\nTitle: ${approved.title}\nVisual Bible: ${approved.visualBible}\nDuration: ${stitched.dur.toFixed(1)}s\n\nTranscript:\n${transcriptMd}` }, ...criticParts] }],
        maxTokens: 16384, effort: 'low', log,
      });
      criticCount++;
      addUsage(usage, cr.usage); recordCost('visual-critic', model, cr.usage, cr.ms);
      const critique = (cr.text || '').trim();
      log(`visual-critic #${pass}: ${critique.split('\n')[0]}`);

      if (auditBad.size === 0 && /^VERDICT:\s*PASS\b/i.test(critique)) break;

      // Identify ONLY the flagged scenes and polish them in parallel at thinking=low!
      const flagged = new Map();
      for (const sc of stitched.scenes) {
        const matchingLines = critique.split('\n').filter((l) => l.includes(sc.id));
        if (matchingLines.length || auditBad.has(sc.id)) {
          const idx = stitched.scenes.findIndex((x) => x.id === sc.id);
          flagged.set(sc.id, [
            ...matchingLines,
            ...(auditBad.has(sc.id) ? [`Automated audit:\n${sceneResults[idx].report}`] : []),
          ].join('\n'));
        }
      }
      if (!flagged.size) break;

      emit('stage', { label: 'Polishing the visuals' });
      log(`=== STAGE 4 POLISH: ${flagged.size} scene(s) in parallel (thinking=low): [${[...flagged.keys()].join(', ')}] ===`);
      await mapConcurrent([...flagged.entries()], sceneConcurrency, async ([sceneId, notes]) => {
        const audioData = audioByScene.get(sceneId);
        const polishPrompt = [
          `Polish scenes/${sceneId}.js to fix EVERY Visual Director Critic & audit item below:`,
          ``,
          notes,
          ``,
          `## Lesson Visual Bible`,
          approved.visualBible,
          ``,
          `## Audio Timestamps for ${sceneId}`,
          formatAudioReport(audioData),
          ``,
          `Read scenes/${sceneId}.js, apply clean targeted edits, verify with render_inspect({ scene: "${sceneId}", mode: "filmstrip", panelCount: 6 }), and stop once PASS.`,
        ].join('\n');
        const rp = await runPiWorker({
          cwd: absDir, label: `polish:${sceneId}`, model, thinking: 'low', maxTurns: 8, nudgeTurn: 5,
          piTools: ['read', 'write', 'edit', 'run_python', 'render_inspect'],
          systemPrompt: SCENE_DIRECTOR_PROMPT, prompt: polishPrompt,
          rpc, allowedTools: ['run_python', 'render_inspect'], log,
        });
        totalTurns += rp.turns;
        addUsage(usage, rp.usage); recordCost(`polish:${sceneId}`, model, rp.usage, rp.ms);
      });
    }

    // ── BUNDLE STRICT-CSP stage.html + SANDBOX VERIFY + COVER/STILLS ──
    emit('stage', { label: 'Finishing up' });
    bundleStageHtml(absDir, manifest);
    let verified = await inspector.verifyBundleAndStills(manifest);
    if (!verified.ok) {
      log(`Sandbox verify failed (${verified.errors.join('; ')}); running quick Pi repair...`);
      const rr = await runPiWorker({
        cwd: absDir, label: 'repair-bundle', model, thinking: 'low', maxTurns: 6,
        piTools: ['read', 'write', 'edit', 'render_inspect'],
        systemPrompt: SCENE_DIRECTOR_PROMPT,
        prompt: `Bundled stage.html failed strict-CSP sandbox verification:\n- ${verified.errors.join('\n- ')}\nFix the offending scene file(s) so they run cleanly without external fetches or syntax errors, then stop.`,
        rpc, allowedTools: ['render_inspect'], log,
      });
      totalTurns += rr.turns;
      addUsage(usage, rr.usage); recordCost('repair-bundle', model, rr.usage, rr.ms);
      bundleStageHtml(absDir, manifest);
      verified = await inspector.verifyBundleAndStills(manifest);
      if (!verified.ok) throw new Error(`Sandboxed stage.html failed verification: ${verified.errors.join('; ')}`);
    }

    const parts = stitched.scenes.map((s, i) => ({ t: s.t0, title: s.title, ...(verified.stills[i] && { still: verified.stills[i] }) }));
    writeAtomicSync(join(absDir, 'lesson.md'), `# ${approved.title}\n\n${approved.goal}\n\n${transcriptMd}\n`);
    writeAtomicSync(join(absDir, 'about.json'), JSON.stringify({
      title: approved.title, goal: approved.goal, summary: approved.summary, takeaway: approved.takeaway,
      formulas: approved.formulas || [], needs: approved.needs || [], quiz: approved.quiz || [],
      dur: stitched.dur,
      parts: stitched.scenes.map((s) => ({ t: s.t0, title: s.title })),
      format: 'open-stage',
      voice: `${voice.model}:${voice.name}`,
    }, null, 1));
    writeAtomicSync(join(absDir, 'lesson.json'), JSON.stringify({
      format: 'open-stage', title: approved.title, dur: stitched.dur, parts,
      says: stitched.says.map(({ t0, t1, text }) => ({ t0, t1, text })),
    }));
    const elapsedSec = Math.round((Date.now() - t0) / 1000);
    writeFileSync(join(absDir, 'run-meta.json'), JSON.stringify({ totalTurns, usage, elapsedSec, pedagogyCount, criticCount, engine: 'pi-parallel' }, null, 2));

    const totalUsd = (usage.cost || 0) + (usage.voiceCost || 0);
    log(`DONE in ${(elapsedSec / 60).toFixed(2)}m (${elapsedSec}s) | ${totalTurns} turns | ${stitched.dur.toFixed(1)}s lesson | llm=$${(usage.cost || 0).toFixed(4)} tts=$${(usage.voiceCost || 0).toFixed(4)}`);
    emit('done', { seconds: stitched.dur, usd: totalUsd, took: elapsedSec });
    return { title: approved.title, dur: stitched.dur, scenes: stitched.scenes, format: 'open-stage', usage, steps: totalTurns, ms: Date.now() - t0 };
  } catch (e) {
    emit('failed', { error: e.message || String(e) });
    throw e;
  } finally {
    await rpc.close().catch(() => {});
    await inspector.close().catch(() => {});
  }
}
