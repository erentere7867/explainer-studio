// 4-Stage Parallel Pi Lesson Engine:
//   1. Architect (Pi, thinking: high) + Beginner-Student Pedagogy & Choreography Gate
//   2. Parallel ElevenLabs TTS + Shared Visual Motifs (`scenes/motifs.js`, 0s extra wall time)
//   3. Parallel Pi Scene Directors (up to 6 concurrent workers using env.draw, env.camera, env.project3d, env.equation)
//   4. Fresh Cinematic Visual Director Critic -> Targeted Parallel Polish -> Sandbox CSP bundle + cover/stills.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { faultOf, fitTo } from '../ai/args.mjs';
import { costOf } from '../ai/prices.mjs';
import { capHit, stream } from '../ai/provider.mjs';
import { runPythonAsync } from '../ai/python.mjs';
import { emit } from '../events.mjs';
import { aboutText, briefText, knownText, problemText } from '../lesson/brief.mjs';
import { quizFault } from '../lesson/workshop.mjs';
import { writeAtomicSync } from '../shared/fs.mjs';
import { checkVoice } from '../tts.mjs';
import { openInspector } from './inspect.mjs';
import { fetchMedia, searchMedia } from './media.mjs';
import { bundleStageHtml, initStage, writeManifest } from './stage.mjs';
import { checkSpokenText, stitchLessonAudio, synthSceneAudio } from './tts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PI_BRIDGE = join(HERE, 'pi-bridge.mjs');

export const ARCHITECT_PROMPT = `You are a master STEM teacher and visual director—combining Grant Sanderson's (3Blue1Brown) geometric intuition, Veritasium's curiosity hooks, Sal Khan's warmth, and The Organic Chemistry Tutor's crystal-clear worked steps.

Your ONLY job in Stage 1 is to design an unforgettable teaching script, visual bible, and beat-by-beat visual choreography, then get it approved via \`submit_script\`. Do NOT write any scene JS files—parallel Scene Directors build every scene next.

## 1. TEACHING THAT TRULY CLICKS
- **Open with a genuine puzzle or surprise in the first 15 seconds.** Make the student *want* the answer before naming a single textbook term—never open with "Here is today's topic" or raw definitions.
- **Keep it tight & unforgettable: 5–6 focused scenes (60–95s each, ~6.5–8.5 min total).** One clear idea per scene, building gently from what the student already sees.
- **Anticipate every "wait, why?" out loud** before moving on (explain *why* every symbol, minus sign, or factor appears).
- **Warm human voice:** conversational sentences, deliberate pauses (\`pauseAfter: 0.9..1.6\`) so big visual reveals land cleanly.
- **ElevenLabs \`[[shown|spoken]]\` rule:** Spoken side must be ONLY plain English words and punctuation. Wrap ALL math/formulas/coordinates/subscripts in \`[[shown|spoken words]]\`—e.g. \`"So [[f(t) = cos(2π·3t)|f of t equals cosine of two pi times three t]]."\` Never leave raw symbols (\`= − × λ π Δ ² ₂ →\`) outside \`[[...|...]]\` or literal \`comma\` on the shown side!

## 2. VISUAL BIBLE & CINEMATIC CHOREOGRAPHY
- **The Voice Speaks — The Board Draws.** Plan vivid, continuously moving visuals (3D depth, sweeping curves, rotating phasors, worked algebra steps)—never bullet-point slides.
- **Grademaxx Pure-Black Identity:** Matte \`#000000\` board, warm chalk white (\`#f4f4f1\`), and 2–3 purposeful colors from \`blue (#4cb4ff)\`, \`orange (#ff9a3d)\`, \`green (#3fe29b)\`, \`yellow (#ffd84a)\`, \`purple (#cf8cff)\`, \`pink (#ff6b98)\` bound to consistent meanings across ALL scenes in \`visualBible\`.
- **Canonical Examples & Verified Numbers:** Pin EVERY reused example, parameter, frequency, coordinate, matrix, or reaction inside \`visualBible\` (after verifying with \`run_python\`) so all parallel scenes use identical numbers and never contradict each other.
- **Real scientific visuals when helpful:** For anatomy, biology, or complex diagrams that look unnatural hand-coded, call \`search_media\` + \`fetch_media\` BEFORE \`submit_script\`.

## 3. WORKFLOW
1. Verify every calculation/coordinate/example in \`run_python\`.
2. Call \`submit_script\` with \`title\`, \`goal\`, \`summary\`, \`takeaway\`, \`formulas\`, \`needs\`, \`quiz\` (4–6 questions), \`visualBible\`, and 5–6 \`scenes\` (each with \`beats\` synced to line IDs + spoken \`lines\`).
3. If validation or the Pedagogy Critic asks for targeted fixes, prefer \`patch_script\` (patch only the changed lines/beats/fields instead of resending the whole script). STOP immediately on \`SCRIPT APPROVED\`.`;

export const MOTIFS_PROMPT = `You are a 3Blue1Brown-caliber visual designer writing ONE shared ES module \`scenes/motifs.js\` (~70–150 lines) so all parallel scenes share one unmistakable, razor-sharp visual language.

Write 2–4 pure, stateless exported drawing helpers tailored to THIS lesson's \`visualBible\` (e.g. \`export function drawWave(...)\`, \`export function drawWindingCurve(...)\`, \`export function drawMolecule3D(...)\`).
- **3Blue1Brown graphic craft:** Crisp thin anti-aliased strokes (\`1.5–3px\`), pure matte \`#000000\` board, subtle 3D depth via \`env.project3d\` (STRICTLY ZERO gradients, ZERO \`shadowBlur\`, ZERO multi-layer fake neon glow strokes like \`lineWidth * 4+\`, ZERO glass cards), generous breathing room, and clean \`Inter, sans-serif\` typography (NEVER Comic Sans).
- **Canonical shared constants:** Export the EXACT verified example numbers/parameters from \`visualBible\` (e.g. \`export const EXAMPLE = { ... };\`) plus shared anchor coordinates (e.g. \`export const STAGE = { cx: 960, cy: 500 };\`) so every parallel scene imports identical numbers and aligns like one continuous film.
- Write \`scenes/motifs.js\` on Turn 1 using \`write\` (syntax is auto-checked) and STOP immediately once \`[syntax ok]\` returns.`;

export const SCENE_DIRECTOR_PROMPT = `You are a 3Blue1Brown-grade visual animator and STEM educator building ONE scene module (\`scenes/<id>.js\`) for a Grademaxx lesson.

## 1. CINEMATIC CHALK CRAFT (TRUE YOUTUBE MASTERCLASS)
- **The Voice Speaks — The Board Draws.** Keep labels to crisp **1–5 word anchors** (\`>=22px\`, title \`32–36px\`). Zero bullet paragraphs or prose walls.
- **Publication-grade KaTeX for ALL equations:** ALWAYS use \`env.equation(root, tex, { x, y, size: 42, color, id })\` with color-coded terms (\`\\\\color{#4cb4ff}{...}\`)—NEVER draw multi-term formulas with raw \`ctx.fillText\`!
- **One Hero Focus + Clean Camera Moves:** Open on ONE bold centered visual. When gliding or zooming with \`env.camera(ctx, { x, y, zoom })\`, cleanly fade out off-axis elements so nothing sits half-cropped on the screen edge! Use \`env.project3d\` for subtle 3D perspective/breathing depth whenever 3D clarifies geometry.
- **Continuous Motion Synced to Exact Words (\`env.at(lineId, 'word')\`).** Curves draw themselves (\`progress: 0 -> 1\`), waves sweep, circles spin, centers of mass shift, and worked steps reveal one line at a time with \`env.draw.ring\` circling the deciding clue. Never leave the frame static for >=8 seconds.
- **Pure Matte-Black Grademaxx Board (\`#000000\`).** Zero glass boxes, zero translucent cards, zero gradients, zero neon \`shadowBlur\`, zero ALL-CAPS eyebrow pills. Safe zone: \`x: 72..1848, y: 52..935\` (\`y > 965\` reserved for subtitles).

## 2. EXACT SCENE CONTRACT (DO NOT INSPECT runtime.js — START WRITING ON TURN 1!)
\`\`\`js
import { /* shared helpers */ } from './motifs.js';
export default {
  id: '<scene-id>', title: '<scene-title>',
  mount(root, env) {
    const { ctx, clear } = env.canvas(root);
    const eq = env.equation(root, '\\\\hat{g}(f) = \\\\int g(t)\\\\,e^{-2\\\\pi i f t}\\\\,dt', { x: 960, y: 170, size: 40, id: 'eq-main', opacity: 0 });
    return (t) => {
      clear();
      const k = env.p(t, env.at('l1', 'word'), 1.2, env.ease.outCubic);
      eq.set({ opacity: k });
      env.registerTarget('hero', 'main visual', 460, 260, 1000, 520);
    };
  },
};
\`\`\`
Available \`env\` (reuse these instead of re-writing local helpers!):
- Timing/math: \`W, H, SAFE, dur, palette\` (\`ink, ink2, muted, faint, blue, orange, green, yellow, purple, pink\`), \`at(lineId, wordOrFrac), end(lineId), p(t, t0, dur, easeFn), inOut(t, tIn, tOut, fade), lerp, clamp, ease\` (\`outCubic, inOutCubic, outQuart, outExpo, outBack, spring\`).
- DOM/KaTeX/3D: \`canvas(root), el, math(tex), equation(root, tex, { x, y, size, color, id, align, opacity })\` (returns \`{ el, set({ x, y, opacity, scale, tex, color }) }\`), \`camera(ctx, { x, y, zoom }), project3d(x, y, z, { cx, cy, scale, yaw, pitch, fov })\`, \`asset(name), svgAsset(name)\`.
- Chalk \`env.draw\`: \`line(ctx, x1, y1, x2, y2, { color, width, progress, dash, alpha })\`, \`arrow(ctx, x1, y1, x2, y2, { color, width, head, progress, curve, alpha })\`, \`curve(ctx, pts, { color, width, progress, alpha, dash })\`, \`axes(ctx, { x, y, w, h, xRange, yRange, xLabel, yLabel, progress, color, alpha })\` (returns \`{ toX, toY }\`), \`ring(ctx, x, y, r, { color, width, progress, alpha, fill })\`, \`dot(ctx, x, y, r, { color, stroke, alpha })\`, \`label(ctx, text, x, y, { color, size, weight, align, baseline, alpha, halo })\`.
- Targets for iPad Apple Pencil: call \`env.registerTarget(id, label, x, y, w, h)\` each frame on the 2–4 distinct key visual parts currently visible (cleared automatically each frame; don't use one giant full-screen box). Pure seek-safe function of \`t\`.

## 3. WORKFLOW (FAST, VISION-FIRST)
1. Turn 1: Write the complete \`scenes/<id>.js\` directly via \`write\` (syntax is auto-checked).
2. Turn 2: Call \`render_inspect({ scene: "<id>", mode: "filmstrip", panelCount: 6 })\` (or pass \`times: [t1, t2, ...]\` in ONE call to check multiple specific beats at once).
3. Judge every panel with your own eyes. Polish any real visual overlap, clipping, raw-canvas math, or awkward edge crop in 1–2 edits, re-inspect once, and STOP.`;

export const PEDAGOGY_CRITIC_PROMPT = `You are an empathetic first-time STEM student + 3Blue1Brown story editor reviewing a lesson SCRIPT and VISUAL CHOREOGRAPHY before audio is recorded.

Check strictly:
1. **Irresistible 15-second hook & gentle ramp-in:** Does Scene 1 open with a concrete puzzle/phenomenon anyone can feel before naming jargon?
2. **Zero skipped bridges:** Flag EVERY unexplained conceptual or algebraic jump where a beginner would ask "wait, why?"
3. **Tight pacing & clean speech:** 5–6 focused scenes (~6.5–8.5 min), warm human voice with breathing pauses, clean \`[[shown|spoken]]\` pairs, zero literal "comma" in displayed captions.
4. **Real visual choreography:** Does every scene specify concrete *moving* visuals synced to lines (not bullet slides)?

Reply in plain text:
- Start with \`VERDICT: APPROVED\` ONLY if a first-time student would stay hooked and follow effortlessly.
- Otherwise start with \`VERDICT: REVISE\` with 2–4 sharp \`MUST_FIX\` notes naming exact scenes/lines.`;

export const VISUAL_CRITIC_PROMPT = `You are a brutally honest 3Blue1Brown visual director reviewing a finished Grademaxx lesson across every scene's beat-synced 6-panel filmstrip.

Check strictly:
1. **3Blue1Brown Graphic Craft & Theme:** Matte \`#000\` board, warm chalk \`#f4f4f1\`, crisp KaTeX equations (flag ugly raw-canvas multi-term equations!), consistent \`visualBible\` inks. Flag any glass cards, translucent boxes, pills, neon glows, gradients, or half-cropped elements left on edges during camera zoom.
2. **Cross-Scene Continuity:** Verify that reused objects, colors, typography, and canonical example numbers match across adjacent scenes—flag if two scenes show conflicting parameters for the same example!
3. **Kill PowerPoint Syndrome:** Flag prose walls, unreadable tiny text, flat/uninspired slides, or static stretches where nothing evolves across panels.
4. **Zero Visual Defects:** Flag any overlapping labels, clipped edges, subtitle collisions, broken SVGs, or misaligned diagrams.

Reply in plain text:
- Start with \`VERDICT: PASS\` ONLY if every scene looks genuinely calm, sharp, animated, and YouTube-grade.
- Otherwise start with \`VERDICT: REVISE\` and list each flagged scene on its own line starting with \`SCENE <scene_id>: <specific actionable fix>\` (1–5 items total).`;

const str = (d) => ({ type: 'string', description: d });
const num = (d) => ({ type: 'number', description: d });
const bool = (d) => ({ type: 'boolean', description: d });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });

const toPiModel = (spec) => {
  const clean = String(spec || 'deepseek:deepseek-flash').split('#')[0];
  const i = clean.indexOf(':');
  return i > 0 ? `${clean.slice(0, i)}/${clean.slice(i + 1)}` : clean;
};
function findPiBin() {
  const candidates = [process.env.PI_BIN, 'pi', join(homedir(), '.npm-global', 'bin', 'pi'), '/usr/local/bin/pi'].filter(Boolean);
  for (const bin of candidates) {
    if (spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0) return bin;
  }
  return null;
}
const addUsage = (sum, u = {}) => { for (const k of ['input', 'output', 'thinking', 'cached']) sum[k] = (sum[k] || 0) + (Number(u[k]) || 0); if (u.cost != null) sum.cost = (sum.cost || 0) + u.cost; return sum; };

/** Calls a critic model cleanly; if thinking hits max_tokens, falls back once to effort='none' instead of crashing. */
async function callCritic(model, opts) {
  try {
    return await stream(model, { maxTokens: 32768, effort: 'low', ...opts });
  } catch (e) {
    if (!capHit(e?.finish)) throw e;
    opts.log?.(`${opts.stage}: hit thinking cap, retrying concisely with effort=none...`);
    return stream(model, { maxTokens: 8192, effort: 'none', ...opts });
  }
}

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
async function runPiWorker({ cwd, label, model, thinking = 'low', maxTurns = 14, nudgeTurn = 0, stopWhen = null, piTools = null, systemPrompt, prompt, image = null, rpc, allowedTools = [], log = console.log }) {
  const sysPath = join(tmpdir(), `grademaxx-pi-${randomBytes(6).toString('hex')}.txt`);
  writeFileSync(sysPath, systemPrompt, 'utf8');
  const t0 = Date.now();
  const usage = { input: 0, output: 0, thinking: 0, cached: 0, cost: 0 };
  let turns = 0, capped = false, pendingStop = false;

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
      ...(image ? [`@${image}`] : []),
      '-p', prompt,
    ];
    const child = spawn(findPiBin() || 'pi', args, {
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
        const stepIn = (u.input || 0) + (u.cacheRead || 0);
        const stepCache = u.cacheRead || 0;
        const stepOut = u.output || 0;
        const stepThink = u.thinking ?? u.reasoning ?? u.reasoningTokens ?? 0;
        const stepCost = costOf(model, { input: stepIn, cached: stepCache, output: stepOut }) ?? (u.cost?.total || 0);
        usage.input += stepIn;
        usage.cached += stepCache;
        usage.output += stepOut;
        usage.thinking += stepThink;
        usage.cost += stepCost;
        const calls = (ev.message.content || []).filter((x) => x.type === 'toolCall').map((x) => x.name);
        log(`[${label}] turn ${turns} (${((Date.now() - t0) / 1000).toFixed(1)}s): [${calls.join(', ') || 'done'}] out=${u.output || 0} $${usage.cost.toFixed(4)}`);
        if (turns >= maxTurns && calls.length) pendingStop = true;
      }
      // Stop cleanly AFTER the current turn's tool calls finish (never mid-RPC!)
      if (ev.type === 'turn_end' && (pendingStop || (stopWhen && stopWhen()))) {
        capped = true;
        if (pendingStop) log(`[${label}] reached maxTurns=${maxTurns}; stopping cleanly after turn_end.`);
        child.kill('SIGTERM');
        break;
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

/** What the architect is told: the app's brief. It cannot open other lessons, so the one it works from (`had`) is written out. */
function openBrief({ question, request, source, goal, lessons = [], needs = [], ...b }, had) {
  const noAddress = ({ id, ...l }) => l;
  return [
    briefText({ ...b, lessons: lessons.map(noAddress), needs: needs.map(noAddress) }),
    goal && `FOCUS: ${goal}`,
    question && `THE LESSON IS ABOUT ONE PROBLEM a student has to solve. Teach them to see through it, so that they could solve the next one like it: what it asks, the idea that cracks it, the way there with a reason for every step, the answer and whether it makes sense. The situation in the problem is the picture. Use its numbers exactly as given.\n${problemText(question)}\nSolve it first, with run_python, and then once more another way: the lesson is worth nothing if its answer is wrong.${question.key ? ' If the key is wrong, say so in the lesson and show why.' : ''}`,
    source && had && `THERE IS A LESSON ON THIS ALREADY, for ${source.subject}. Make yours out of it, for the students of ${b.subject}: keep what explains well, leave out what they do not need, and go only as deep as ${b.subject} asks.`,
    request && `A STUDENT ASKED FOR THEIR OWN VERSION of the lesson: "${request}". Change it so that it is what they asked for, and leave the rest as it is.`,
    had && `THE LESSON THERE IS\n${had}`,
  ].filter(Boolean).join('\n\n');
}

/** Makes the lesson of `brief` (app/lessons.mjs writes it) in `dir`. `library`: the folder the other lessons stand in. */
export async function makeOpenLesson({
  dir, brief, library = '',
  model = 'deepseek:deepseek-flash',
  voice = { model: 'elevenlabs', name: 'lauren' },
  pedagogyRounds = 1, criticRounds = 1,
  sceneConcurrency = 6,
  allowMedia = true,
  log = console.log,
}) {
  if (!findPiBin()) throw new Error('Pi coding agent (`pi`) is required for engine/open/make.mjs. Install @earendil-works/pi-coding-agent.');
  checkVoice(voice);
  const absDir = resolve(dir), { topic, subject = '' } = brief;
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
  let draftScript = approved ? structuredClone(approved) : null;
  let pedagogyCount = 0, criticCount = 0, totalTurns = 0;
  const assetNotes = [];
  const t0 = Date.now();

  async function validateAndReviewScript(payload) {
    if (approved) return 'SCRIPT ALREADY APPROVED. Stop immediately—do not call submit_script or patch_script again.';
    const { title, goal: g, summary, takeaway, formulas = [], needs = [], visualBible, quiz = [], scenes } = payload;
    if (!Array.isArray(scenes) || scenes.length < 4) throw Object.assign(new Error('Plan at least 4 cohesive scenes.'), { status: 400 });
    draftScript = { title, goal: g, summary, takeaway, formulas, needs, visualBible, quiz, scenes };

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
    if (totalWords > 1750) syntaxErrors.push(`Script is ${totalWords} words (~${(totalWords / 155).toFixed(1)} min); tighten verbose scenes under ~1550 words so pacing stays sharp.`);
    if (Array.isArray(quiz) && quiz.length) {
      const qf = quizFault(JSON.stringify(quiz), scenes.length);
      if (qf) syntaxErrors.push(`Quiz invalid: ${qf}`);
    }
    if (syntaxErrors.length) {
      return `Script formatting issues (${syntaxErrors.length}):\n- ${syntaxErrors.slice(0, 10).join('\n- ')}\nFix ONLY these issues with patch_script (no need to resend unchanged scenes).`;
    }

    const estMin = (totalWords / 155).toFixed(1);
    const formatted = scenes.map((sc, i) => `### Scene ${i + 1}: ${sc.id} — ${sc.title}\nVisual beats:\n${sc.beats.map((b) => `  • ${b}`).join('\n')}\nNarration:\n${sc.lines.map((l) => `  [${l.id}] (pause ${l.pauseAfter ?? 0.5}s): ${l.text}`).join('\n')}`).join('\n\n');
    emit('stage', { label: 'Checking the teaching plan' });
    log(`pedagogy-critic: pass #${pedagogyCount + 1} (${scenes.length} scenes, ~${totalWords} words ≈ ${estMin} min)...`);
    const cr = await callCritic(model, {
      stage: 'open-pedagogy-critic', system: PEDAGOGY_CRITIC_PROMPT,
      messages: [{ role: 'user', content: `What it is about: ${aboutText(brief)} (${subject})\nWhat the student knows before it: ${knownText(brief) || 'not said'}\nTitle: ${title}\nGoal: ${g}\nVisual Bible: ${visualBible}\nEstimated duration: ~${estMin} min\n\n${formatted}` }],
      log,
    });
    pedagogyCount++;
    addUsage(usage, cr.usage); recordCost('pedagogy-critic', model, cr.usage, cr.ms);
    const critique = (cr.text || '').trim();
    writeFileSync(join(absDir, `pedagogy-critic-${pedagogyCount}.txt`), critique);
    log(`pedagogy-critic #${pedagogyCount}: ${critique.split('\n')[0]}`);
    if (!/^VERDICT:\s*APPROVED\b/i.test(critique) && pedagogyCount <= pedagogyRounds) {
      return `Pedagogy Critic requested revision (pass ${pedagogyCount}/${pedagogyRounds}):\n\n${critique}\n\nApply targeted revisions with patch_script (or submit_script if restructuring).`;
    }
    approved = { title, goal: g, summary, takeaway, formulas, needs, visualBible, quiz, scenes };
    writeFileSync(join(absDir, 'script-approved.json'), JSON.stringify(approved, null, 2));
    return `SCRIPT APPROVED (~${estMin} min, ${scenes.length} scenes)!\n\nSTOP NOW. Do not call any more tools or write scene files—parallel Scene Directors will now build every scene automatically.`;
  }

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
        return validateAndReviewScript(payload);
      },
    },
    {
      name: 'patch_script', parallel: false,
      description: 'Apply targeted line, beat, visualBible, or quiz edits onto your last submitted script draft and re-run validation + Pedagogy Critic without resending unchanged scenes.',
      parameters: obj({
        title: str('Updated title (optional).'),
        goal: str('Updated goal (optional).'),
        summary: str('Updated summary (optional).'),
        takeaway: str('Updated takeaway (optional).'),
        visualBible: str('Updated visualBible (optional).'),
        formulas: { type: 'array', items: str('Key formula.'), description: 'Updated formulas (optional).' },
        needs: { type: 'array', items: str('Prerequisite idea.'), description: 'Updated needs (optional).' },
        quiz: {
          type: 'array', description: 'Updated quiz array (optional).',
          items: obj({ question: str('Question.'), options: { type: 'array', items: str('Option.') }, answer: num('0-based index.'), why: str('Explanation.'), part: num('1-based scene number.') }, ['question', 'options', 'answer', 'why', 'part']),
        },
        scenes: {
          type: 'array', description: 'Scene patches matched by scene id.',
          items: obj({
            id: str('Existing scene id to patch.'),
            title: str('Updated title (optional).'),
            beats: { type: 'array', items: str('Full replacement beats array for this scene (optional).') },
            lines: { type: 'array', items: obj({ id: str('Line id.'), text: str('Spoken text.'), pauseAfter: num('Pause (s).') }, ['id', 'text']), description: 'Full replacement lines array for this scene (optional).' },
            patchLines: { type: 'array', items: obj({ id: str('Existing line id to update.'), text: str('Updated spoken text.'), pauseAfter: num('Optional pause (s).') }, ['id', 'text']), description: 'Update specific lines by id inside this scene.' },
          }, ['id']),
        },
      }),
      async run(patch) {
        if (approved) return 'SCRIPT ALREADY APPROVED. Stop immediately.';
        if (!draftScript) throw Object.assign(new Error('Call submit_script once before patch_script.'), { status: 400 });
        const next = structuredClone(draftScript);
        for (const k of ['title', 'goal', 'summary', 'takeaway', 'visualBible', 'formulas', 'needs', 'quiz']) {
          if (patch[k] !== undefined) next[k] = patch[k];
        }
        if (Array.isArray(patch.scenes)) {
          for (const sp of patch.scenes) {
            const sc = next.scenes.find((x) => x.id === sp.id);
            if (!sc) throw Object.assign(new Error(`patch_script: unknown scene id "${sp.id}"`), { status: 400 });
            if (sp.title !== undefined) sc.title = sp.title;
            if (Array.isArray(sp.beats)) sc.beats = sp.beats;
            if (Array.isArray(sp.lines)) sc.lines = sp.lines;
            if (Array.isArray(sp.patchLines)) {
              for (const lp of sp.patchLines) {
                const line = (sc.lines || []).find((x) => x.id === lp.id);
                if (!line) throw Object.assign(new Error(`patch_script: unknown line "${sp.id}/${lp.id}"`), { status: 400 });
                line.text = lp.text;
                if (lp.pauseAfter != null) line.pauseAfter = lp.pauseAfter;
              }
            }
          }
        }
        return validateAndReviewScript(next);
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
      const from = brief.of || brief.source?.id, had = library && from && join(library, from, 'lesson.md'), photo = brief.question?.file;
      const archPrompt = [
        `Design an extraordinary, deeply intuitive Grademaxx STEM lesson on:`,
        openBrief(brief, had && existsSync(had) ? readFileSync(had, 'utf8') : ''),
        `\nVerify key numbers in run_python (and fetch verified scientific SVGs via search_media/fetch_media if helpful), then call submit_script. Stop as soon as SCRIPT APPROVED is returned.`,
      ].join('\n');
      const archTools = ['run_python', ...(allowMedia ? ['search_media', 'fetch_media'] : []), 'submit_script', 'patch_script'];
      const r1 = await runPiWorker({
        cwd: absDir, label: 'architect', model, thinking: 'high', maxTurns: 10,
        stopWhen: () => Boolean(approved),
        piTools: archTools,
        systemPrompt: ARCHITECT_PROMPT, prompt: archPrompt, image: photo && /^\.(?:jpe?g|png|webp)$/i.test(extname(photo)) && photo,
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
    const speechByScene = new Map();
    const motifsPath = join(absDir, 'scenes', 'motifs.js');
    const buildMotifs = async () => {
      if (existsSync(motifsPath)) return;
      const motifsPrompt = [
        `Write scenes/motifs.js for "${approved.title}" (${subject || 'STEM'}).`,
        `\n## Visual Bible\n${approved.visualBible}`,
        `\n## Scenes that will import from ./motifs.js`,
        ...approved.scenes.map((sc, i) => `${i + 1}. ${sc.id} ("${sc.title}"): ${(sc.beats || []).join(' | ')}`),
        `\nExport canonical shared constants + 2–4 clean, reusable pure Canvas drawing helpers so every scene shares exact numbers and one unified hand. Write scenes/motifs.js on Turn 1 and stop.`,
      ].join('\n');
      const rm = await runPiWorker({
        cwd: absDir, label: 'motifs', model, thinking: 'off', maxTurns: 4,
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
        if (res.speech) speechByScene.set(sc.id, res.speech);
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
        cwd: absDir, label: `scene:${sc.id}`, model, thinking: 'low', maxTurns: 10, nudgeTurn: 6,
        piTools: ['write', 'edit', 'run_python', 'render_inspect'],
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
    const stitched = await stitchLessonAudio(absDir, sceneRefs, voice, { speechByScene, log, onUse: onVoiceUse });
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
      const cr = await callCritic(model, {
        stage: 'open-visual-critic', system: VISUAL_CRITIC_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: `Topic: ${topic} (${subject})\nTitle: ${approved.title}\nVisual Bible: ${approved.visualBible}\nDuration: ${stitched.dur.toFixed(1)}s\n\nTranscript:\n${transcriptMd}` }, ...criticParts] }],
        log,
      });
      criticCount++;
      addUsage(usage, cr.usage); recordCost('visual-critic', model, cr.usage, cr.ms);
      const critique = (cr.text || '').trim();
      writeFileSync(join(absDir, `visual-critic-${pass}.txt`), critique);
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
      log(`=== STAGE 4 POLISH: ${flagged.size} scene(s) in parallel (thinking=off): [${[...flagged.keys()].join(', ')}] ===`);
      await mapConcurrent([...flagged.entries()], sceneConcurrency, async ([sceneId, notes]) => {
        const audioData = audioByScene.get(sceneId);
        const currentSrc = existsSync(join(absDir, 'scenes', `${sceneId}.js`)) ? readFileSync(join(absDir, 'scenes', `${sceneId}.js`), 'utf8') : '';
        const polishPrompt = [
          `Polish scenes/${sceneId}.js to fix EVERY Visual Director Critic & audit item below:`,
          ``,
          notes,
          ``,
          `## Lesson Visual Bible`,
          approved.visualBible,
          `- Available fetched assets in assets/: ${assetsText}`,
          ...(motifsCode ? [``, `## Shared Visual Motifs (./motifs.js)`, '```js', motifsCode, '```'] : []),
          ``,
          `## Audio Timestamps for ${sceneId}`,
          formatAudioReport(audioData),
          ...(currentSrc ? [``, `## Current scenes/${sceneId}.js`, '```js', currentSrc, '```'] : []),
          ``,
          `Apply clean targeted edits directly with edit, verify once with render_inspect({ scene: "${sceneId}", mode: "filmstrip", panelCount: 6 }), and stop.`,
        ].join('\n');
        const rp = await runPiWorker({
          cwd: absDir, label: `polish:${sceneId}`, model, thinking: 'off', maxTurns: 6, nudgeTurn: 4,
          piTools: ['edit', 'write', 'render_inspect'],
          systemPrompt: SCENE_DIRECTOR_PROMPT, prompt: polishPrompt,
          rpc, allowedTools: ['render_inspect'], log,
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
