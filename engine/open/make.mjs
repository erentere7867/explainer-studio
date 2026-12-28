// Open web-stage lesson maker: Stage-1 Beginner-Student Pedagogy Gate -> ElevenLabs word-synced audio ->
// unconstrained Grademaxx pure-black Canvas/SVG/KaTeX authoring + Wikimedia/PubChem media -> 4-layer visual Critic.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { faultOf, fitTo } from '../ai/args.mjs';
import { capHit, stream } from '../ai/provider.mjs';
import { runPythonAsync } from '../ai/python.mjs';
import { emit } from '../events.mjs';
import { quizFault } from '../lesson/workshop.mjs';
import { writeAtomicSync } from '../shared/fs.mjs';
import { checkVoice } from '../tts.mjs';
import { openInspector } from './inspect.mjs';
import { fetchMedia, searchMedia } from './media.mjs';
import { bundleStageHtml, initStage, writeManifest } from './stage.mjs';
import { checkSpokenText, stitchLessonAudio, synthSceneAudio } from './tts.mjs';

export const SYSTEM_PROMPT = `You are a master STEM teacher and visual explainer—combining Grant Sanderson's (3Blue1Brown) geometric clarity, Sal Khan's patient warmth, and The Organic Chemistry Tutor's crystal-clear worked steps.

## 1. TEACHING FIRST (NEVER LET THE STUDENT GET LOST)
- **Start from something anyone can picture immediately**—never open cold with raw coordinates, jargon, or textbook definitions.
- **Teach ONE clear idea per scene, unhurried (~6–10 minutes across 5–6 scenes).** Depth beats breadth. Build every concept gently from what the student already sees on screen.
- **Anticipate every "wait, why?" out loud** before moving on (explain *why* a symbol appears, *why* a rule works, *why* an edge case matters).
- **Sound like a calm, warm human teacher beside the student** (conversational sentences, thoughtful pauses via \`pauseAfter: 1.0..1.8\`, rhetorical questions).
- **ElevenLabs voice formatting (\`[[shown|spoken]]\`):** Spoken side must contain ONLY plain English words and natural punctuation. Wrap all math/formulas/coordinates in \`[[shown|spoken words]]\`—e.g. \`"Look at [[(2, 1)|two, one]]"\`, \`"So [[det(A − λI) = 0|the determinant of A minus lambda I equals zero]]."\` NEVER write raw symbols outside \`[[...|...]]\`, and NEVER leave literal \`comma\` in the displayed caption!

## 2. GRADEMAXX SIGNATURE THEME (PERSISTENT, ZERO AI SLOP)
You have **100% visual freedom** (HTML5 Canvas 2D, 3D projections, custom SVG, verified Wikimedia/PubChem SVGs via \`search_media\`/\`fetch_media\`, HTML/CSS, local KaTeX \`env.math()\`), all in Grademaxx's unmistakable pure-black board identity:
- **Pure matte black board (\`#000000\`).** No gradients, no glassmorphic cards, no rounded translucent boxes, no drop-shadows, no neon \`shadowBlur\` halos, no tracked ALL-CAPS eyebrow pills (\`STEP 1\`, \`KEY IDEA\`).
- **Warm chalk white (\`#f4f4f1\`)** for primary math & headings; quiet greys (\`#cbcbc6\`, \`#979791\`, \`#52524e\`) and 1px hairlines (\`rgba(255,255,250,0.12)\`) for axes, grids, and structure.
- **Grademaxx's 6 purposeful chalk inks (\`env.palette\`):** \`blue: '#4cb4ff'\`, \`orange: '#ff9a3d'\`, \`green: '#3fe29b'\`, \`yellow: '#ffd84a'\`, \`purple: '#cf8cff'\`, \`pink: '#ff6b98'\`. Use 2–3 consistently across the whole lesson so colors in equations match colors in visuals!
- **Keep the board spacious:** Safe zone \`x: 72..1848, y: 52..945\` (keep \`y > 965\` completely clear for subtitles). Give equations generous vertical spacing (≥24px between stacked matrices/lines) and gently fade out completed scratch work when starting a new phase!
- **Real scientific visuals for non-math subjects:** When teaching anatomy, biology, chemistry, or physics objects that look unnatural hand-coded, use \`search_media\` (Wikimedia Commons CC0/CC-BY SVGs or PubChem verified 2D molecules) + \`fetch_media(..., darkModeSvg: true)\`, then embed with \`env.svgAsset("file.svg")\` (which lets you highlight/animate individual SVG layers!) or \`env.asset("file.png")\`.

## 3. WORKFLOW & SCENE CONTRACT
1. **Verify every number/formula/coordinate with \`run_python\`.** (If useful for bio/chem/physics, search verified media with \`search_media\` + \`fetch_media\`.)
2. **MANDATORY STAGE 1 — \`submit_script\`:** Submit the complete scene-by-scene teaching script + visual plan for the Beginner-Student Pedagogy Critic BEFORE recording any voice or writing scene JS. Revise until APPROVED.
3. **Scene-by-Scene Build & Self-Check:**
   - Call \`tts_scene\` for the scene to get real word timestamps.
   - Write \`scenes/<id>.js\` (plus any shared \`scenes/lib.js\`) exporting default \`{ id, title, mount(root, env) { ... return (t) => { ... }; } }\`.
     - \`env\`: \`W, H, SAFE, dur, palette, at(lineId, wordOrFrac), end(lineId), p(t, t0, dur, easeFn), inOut, lerp, clamp, ease, math(tex), el, canvas(root), asset(name), svgAsset(name), registerTarget(id, label, x, y, w, h)\`.
     - Tag key DOM/equation blocks with \`data-id="..."\` and key canvas regions with \`env.registerTarget(...)\` for iPad Apple Pencil circling.
   - \`write_file\` and \`edit_file\` automatically run \`node --check\` on \`.js\` files; use \`edit_file\` with \`edits: [...]\` to batch multiple fixes in one turn!
   - Inspect EVERY scene visually with \`render_inspect\` (checks both DOM and Canvas text overlaps, clipping, subtitle collisions, KaTeX/timing warnings, and stagnation).
4. **Call \`finalize_lesson\`** with ordered scenes, title, goal, summary, takeaway, formulas, and a 4–6 question \`quiz\`. A fresh Visual + Theme Critic reviews all scenes before finishing.`;

export const PEDAGOGY_CRITIC_PROMPT = `You are an empathetic first-time STEM student + master teacher reviewing a lesson SCRIPT before audio is recorded or code is written.

Check strictly:
1. **Gentle intuitive ramp-in:** Does Scene 1 start from something visual and familiar (never cold coordinates/definitions)?
2. **Zero skipped bridges:** Flag EVERY unexplained algebraic, conceptual, or causal jump where a beginner would think "wait, where did that come from?"
3. **Unhurried pacing:** One clear idea per scene, conversational teacher voice (rhetorical pauses, breathing room), no cramming 8 theorems into 4 minutes.
4. **Clean captions & spoken pairs:** Math wrapped in \`[[shown|spoken]]\`, no literal "comma" in displayed captions.

Reply in plain text:
- Start with \`VERDICT: APPROVED\` ONLY if a first-time student could follow every single step effortlessly and experience real "aha!" moments.
- Otherwise start with \`VERDICT: REVISE\` with 2–6 sharp \`MUST_FIX\` notes naming exact scenes/lines.`;

export const VISUAL_CRITIC_PROMPT = `You are a brutally honest visual director reviewing a finished Grademaxx lesson across every scene's 6-panel filmstrip.

Check strictly:
1. **Grademaxx Signature Theme (Zero AI Slop):** Pure matte black board (\`#000\`), warm off-white chalk (\`#f4f4f1\`), purposeful chalk inks. Flag as MUST_FIX any glassmorphic boxes, rounded translucent cards, ALL-CAPS eyebrow pills, heavy neon glows, blue-slate gradients, or cluttered dashboard walls.
2. **Zero Defects & Spacious Layout:** Flag any overlapping DOM or Canvas text/labels, cramped vertical spacing between stacked matrices/equations, clipped edges, subtitle collisions, unreadable tiny fonts, broken SVGs, or static slideshow stretches with no visual evolution.

Reply in plain text:
- Start with \`VERDICT: PASS\` ONLY if every scene looks genuinely calm, spacious, 3Blue1Brown-grade, and defect-free.
- Otherwise start with \`VERDICT: REVISE\` with 1–6 actionable \`MUST_FIX\` items citing exact scene IDs and timestamps.`;

const str = (d) => ({ type: 'string', description: d });
const num = (d) => ({ type: 'number', description: d });
const bool = (d) => ({ type: 'boolean', description: d });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });

function safePath(rootDir, relPath) {
  const root = resolve(rootDir);
  const full = resolve(root, normalize(String(relPath || '')).replace(/^[/\\]+/, ''));
  if (!full.startsWith(root)) throw Object.assign(new Error(`Path escapes lesson directory: ${relPath}`), { status: 400 });
  return full;
}

function listTree(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['vendor', '.mp4-tmp', 'inspect'].includes(name)) continue;
    const p = join(dir, name), st = statSync(p);
    if (st.isDirectory()) listTree(p, base, out);
    else out.push(`${relative(base, p)} (${st.size} B)`);
  }
  return out;
}

function checkJsSyntax(fullPath, relPath) {
  if (!relPath.endsWith('.js') && !relPath.endsWith('.mjs')) return '';
  const r = spawnSync(process.execPath, ['--check', fullPath], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? '' : `\nSYNTAX ERROR in ${relPath}:\n${(r.stderr || r.stdout || '').trim().slice(0, 600)}`;
}

function applyEdits(src, list, filePath) {
  let out = src;
  for (const { old_text, new_text } of list) {
    const count = out.split(old_text).length - 1;
    if (count === 0) throw Object.assign(new Error(`edit_file failed in ${filePath}: old_text not found: ${JSON.stringify(String(old_text).slice(0, 80))}`), { status: 400 });
    if (count > 1) throw Object.assign(new Error(`edit_file failed in ${filePath}: old_text matched ${count} times; include more context`), { status: 400 });
    out = out.replace(old_text, new_text);
  }
  return out;
}

function pruneImages(messages, maxImages = 12) {
  const isEdit = (m) => m.role === 'tool' && (m.name === 'write_file' || m.name === 'edit_file') && !/^Error:/.test(String(m.content || ''));
  let lastEdit = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (isEdit(messages[i])) { lastEdit = i; break; }
  const live = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool' && Array.isArray(m.content)) m.content.forEach((p, j) => { if (p?.type === 'image_url') live.push({ i, j }); });
  }
  const drop = new Set();
  for (const ref of live) if (ref.i < lastEdit && live.length > 4) drop.add(`${ref.i}:${ref.j}`);
  const kept = live.filter((r) => !drop.has(`${r.i}:${r.j}`));
  while (kept.length > maxImages) { const old = kept.shift(); drop.add(`${old.i}:${old.j}`); }
  if (!drop.size) return;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'tool' || !Array.isArray(m.content)) continue;
    if (m.content.some((_, j) => drop.has(`${i}:${j}`))) {
      m.content = m.content.map((part, j) => (drop.has(`${i}:${j}`) ? { type: 'text', text: '[earlier inspection image pruned after newer edits]' } : part));
    }
  }
}

const toolSpecs = (tools) => tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
const answerOf = (r) => ({ role: 'assistant', content: r.text || '', ...(r.toolCalls?.length && { tool_calls: r.toolCalls }), ...(r.reasoning && { reasoning_content: r.reasoning }) });
const addUsage = (sum, u = {}) => { for (const k of ['input', 'output', 'thinking', 'cached']) sum[k] = (sum[k] || 0) + (Number(u[k]) || 0); if (u.cost != null) sum.cost = (sum.cost || 0) + u.cost; return sum; };
const cutShort = (thoughts) => [
  { role: 'assistant', content: `[My thoughts so far, ending:]\n…${String(thoughts || '').slice(-10000)}` },
  { role: 'user', content: '[You ran out of thinking tokens before calling a tool. Act now on what you decided.]' },
];

export function buildUserPrompt({ dir, topic, subject = '', goal = '', request = '' }) {
  const existingScenes = existsSync(join(dir, 'scenes')) ? readdirSync(join(dir, 'scenes')).filter((f) => f.endsWith('.js')).sort() : [];
  const existingAudio = existsSync(join(dir, 'audio')) ? readdirSync(join(dir, 'audio')).filter((f) => f.endsWith('.json')).sort() : [];
  const resumeNote = existingScenes.length
    ? `\nRESUMING WORKSPACE: audio/ has [${existingAudio.join(', ')}], scenes/ has [${existingScenes.join(', ')}]. Inspect existing files, finish any remaining scenes + render_inspect, then call finalize_lesson.`
    : `\nStart by verifying key numbers in run_python (and optionally searching verified scientific SVGs with search_media for bio/chem/physics visuals), then submit your unhurried teaching script to submit_script FIRST. After approval, build & inspect every pure-black Grademaxx scene, then call finalize_lesson.`;
  return [
    `Create a deeply clear, YouTube-grade Grademaxx lesson on:`,
    `Topic: ${topic}`,
    subject ? `Subject: ${subject}` : '',
    goal ? `Focus / Goal: ${goal}` : '',
    request ? `Student request: ${request}` : '',
    resumeNote,
  ].filter(Boolean).join('\n');
}

/** Shared lesson runtime & toolset used by both Grademaxx's native loop and external harnesses (e.g. Pi). */
export async function createLessonSession({
  dir, topic, subject = '',
  model = 'deepseek:deepseek-flash',
  voice = { model: 'elevenlabs', name: 'lauren' },
  pedagogyRounds = 2, criticRounds = 2,
  allowMedia = true,
  includeFsTools = true,
  log = console.log,
}) {
  checkVoice(voice);
  mkdirSync(dir, { recursive: true });
  initStage(dir, { title: topic });
  emit('stage', { label: 'Planning the lesson' });

  const inspector = await openInspector(dir);
  const usage = { input: 0, output: 0, thinking: 0, cached: 0, cost: 0, voiceCost: 0 };
  const recordCost = (stage, m, u, ms) => {
    if (u?.cost != null) emit('cost', { stage, model: m, usd: u.cost, ms, input: u.input, cached: u.cached, output: u.output, thinking: u.thinking });
  };
  const onVoiceUse = (u) => {
    const usd = Number(u?.usage?.cost || 0);
    usage.voiceCost += usd;
    if (usd) emit('cost', { stage: 'voice', model: u.model || 'elevenlabs', usd, ms: u.ms });
  };

  let scriptApproved = existsSync(join(dir, 'script-approved.json'));
  let pedagogyCount = 0, criticCount = 0;

  const tools = [
    {
      name: 'run_python', exact: true,
      description: 'Run Python 3 (math, fractions, numpy, sympy available) to verify every number, equation, eigenvalue, molecular mass, or coordinate.',
      parameters: obj({ code: str('Python 3 source code.') }, ['code']),
      async run({ code }) {
        const prelude = 'from math import *\nfrom fractions import Fraction\n';
        const r = await runPythonAsync(prelude + String(code || ''));
        return r.ok ? (r.stdout.slice(0, 12000) || '(printed nothing)') : `Error: Python failed:\n${String(r.error || '').slice(-1000)}`;
      },
    },
    ...(allowMedia ? [
      {
        name: 'search_media',
        description: 'Search license-safe scientific visuals: source="wikimedia" (CC0/PD/CC-BY SVGs & diagrams for anatomy, biology, physics, chemistry) or source="pubchem" (verified 2D chemical structure SVGs).',
        parameters: obj({ query: str('Search terms, e.g. "human heart diagram svg" or "glucose".'), source: str('"wikimedia" (default) or "pubchem".'), limit: num('Max results (1-10, default 6).') }, ['query']),
        run: (a) => searchMedia(a),
      },
      {
        name: 'fetch_media',
        description: 'Download a verified Wikimedia/PubChem URL into assets/ (automatically adapts black-on-white SVGs for the pure-black board and returns viewBox + measured layer bounding boxes).',
        parameters: obj({ url: str('Exact URL from search_media.'), saveAs: str('Filename, e.g. "heart.svg" or "glucose.svg".'), darkModeSvg: bool('Adapt black strokes/white backdrops for matte #000 board (default true).'), stripText: bool('Remove baked-in textbook <text> labels from Wikimedia SVGs so you can draw crisp Grademaxx labels yourself (default false).') }, ['url', 'saveAs']),
        async run(a) {
          const msg = await fetchMedia(dir, a);
          const cleanName = String(a.saveAs || '').replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '');
          if (cleanName.toLowerCase().endsWith('.svg')) {
            const boxes = await inspector.measureSvgLayers(`assets/${cleanName}`);
            if (boxes?.length) return `${msg}\nMeasured SVG layer boxes (in viewBox coords): ${boxes.join('; ')}`;
          }
          return msg;
        },
      },
    ] : []),
    {
      name: 'submit_script',
      description: 'MANDATORY STAGE 1 GATE: Submit the full scene-by-scene teaching script and visual plan for Beginner-Student Pedagogy Critic review BEFORE recording audio or writing scenes.',
      parameters: obj({
        title: str('Lesson title (sentence case).'),
        goal: str('One-sentence student learning goal.'),
        scenes: {
          type: 'array',
          items: obj({
            id: str('Scene id, e.g. "01-intuition".'),
            title: str('Quiet sentence-case chapter title.'),
            visualIdea: str('What the student sees evolving on the pure-black board.'),
            lines: {
              type: 'array',
              items: obj({ id: str('Line id.'), text: str('Spoken text using [[shown|spoken words]] for math.'), pauseAfter: num('Pause after line (s).') }, ['id', 'text']),
            },
          }, ['id', 'title', 'visualIdea', 'lines']),
        },
      }, ['title', 'goal', 'scenes']),
      async run({ title, goal: g, scenes }) {
        if (!Array.isArray(scenes) || scenes.length < 4) throw Object.assign(new Error('Plan at least 4 cohesive scenes so concepts unfold gently.'), { status: 400 });
        const syntaxErrors = [];
        let totalWords = 0;
        for (const sc of scenes) {
          if (!/^[a-z0-9_-]+$/i.test(sc.id)) syntaxErrors.push(`Invalid scene id "${sc.id}"`);
          for (const l of sc.lines || []) {
            const err = checkSpokenText(l.text);
            if (err) syntaxErrors.push(`${sc.id}/${l.id}: ${err}`);
            totalWords += String(l.text || '').split(/\s+/).filter(Boolean).length;
          }
        }
        if (syntaxErrors.length) return `Script formatting issues (${syntaxErrors.length}):\n- ${syntaxErrors.slice(0, 10).join('\n- ')}\nFix and call submit_script again.`;

        const estMin = (totalWords / 155).toFixed(1);
        const formatted = scenes.map((sc, i) => `### Scene ${i + 1}: ${sc.id} — ${sc.title}\nVisual plan: ${sc.visualIdea}\n${sc.lines.map((l) => `  [${l.id}] (pause ${l.pauseAfter ?? 0.5}s): ${l.text}`).join('\n')}`).join('\n\n');
        emit('stage', { label: 'Checking the teaching plan' });
        log(`pedagogy-critic: pass #${pedagogyCount + 1} (${scenes.length} scenes, ~${totalWords} words ≈ ${estMin} min)...`);
        const cr = await stream(model, {
          stage: 'open-pedagogy-critic', system: PEDAGOGY_CRITIC_PROMPT,
          messages: [{ role: 'user', content: `Topic: ${topic} (${subject})\nTitle: ${title}\nGoal: ${g}\nEstimated duration: ~${estMin} min\n\n${formatted}` }],
          maxTokens: 16384, effort: 'low', log,
        });
        pedagogyCount++;
        addUsage(usage, cr.usage); recordCost('pedagogy-critic', model, cr.usage, cr.ms);
        const critique = (cr.text || '').trim();
        log(`pedagogy-critic #${pedagogyCount}: ${critique.split('\n')[0]}`);
        if (!/^VERDICT:\s*APPROVED\b/i.test(critique) && pedagogyCount <= pedagogyRounds) {
          return `Pedagogy Critic requested revision (pass ${pedagogyCount}/${pedagogyRounds}):\n\n${critique}\n\nStrengthen the script and call submit_script again.`;
        }
        scriptApproved = true;
        writeFileSync(join(dir, 'script-approved.json'), JSON.stringify({ title, goal: g, scenes }, null, 2));
        emit('stage', { label: 'Building the scenes' });
        const finalNote = pedagogyCount > pedagogyRounds ? '\nDo NOT call submit_script again; fold any minor suggestions directly into tts_scene as you record.' : '';
        return `SCRIPT APPROVED (~${estMin} min, ${scenes.length} scenes)!\nCritic notes:\n${critique}${finalNote}\n\nNow synthesize audio per scene with tts_scene, build each pure-black Grademaxx scene module, and inspect every scene with render_inspect.`;
      },
    },
    ...(includeFsTools ? [
      { name: 'list_files', description: 'List files in the lesson directory.', parameters: obj({}), run: () => listTree(dir).sort().join('\n') || '(empty)' },
      {
        name: 'read_file', description: 'Read a file in the lesson directory.', parameters: obj({ path: str('Relative path.') }, ['path']),
        run({ path }) { const full = safePath(dir, path); if (!existsSync(full)) throw Object.assign(new Error(`Not found: ${path}`), { status: 400 }); return readFileSync(full, 'utf8').slice(0, 40000); },
      },
      {
        name: 'write_file', exact: true,
        description: 'Create or overwrite a file (e.g. scenes/01-hook.js, scenes/lib.js). Runs instant node --check on .js files.',
        parameters: obj({ path: str('Relative path.'), content: str('Full file contents.') }, ['path', 'content']),
        run({ path, content }) {
          if (['index.html', 'runtime.js', 'runtime.css', 'stage.html'].includes(path)) throw Object.assign(new Error(`Do not overwrite shell file "${path}"`), { status: 400 });
          const full = safePath(dir, path);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, String(content));
          return `Wrote ${path} (${Buffer.byteLength(String(content))} B).${checkJsSyntax(full, path)}`;
        },
      },
      {
        name: 'edit_file', exact: true,
        description: 'Make one or several batched search-and-replace edits in an existing file. Pass either { path, old_text, new_text } or { path, edits: [{ old_text, new_text }] }. Runs instant node --check on .js files.',
        parameters: obj({
          path: str('Relative path.'),
          old_text: str('Single edit: exact existing text.'),
          new_text: str('Single edit: replacement text.'),
          edits: { type: 'array', items: obj({ old_text: str('Existing text.'), new_text: str('Replacement text.') }, ['old_text', 'new_text']) },
        }, ['path']),
        run({ path, old_text, new_text, edits }) {
          const full = safePath(dir, path);
          if (!existsSync(full)) throw Object.assign(new Error(`Not found: ${path}`), { status: 400 });
          const list = Array.isArray(edits) && edits.length ? edits : (old_text != null ? [{ old_text, new_text: new_text ?? '' }] : []);
          if (!list.length) throw Object.assign(new Error('Provide old_text/new_text or edits[]'), { status: 400 });
          const next = applyEdits(readFileSync(full, 'utf8'), list, path);
          writeFileSync(full, next);
          return `Updated ${path} (${list.length} edit${list.length > 1 ? 's' : ''}).${checkJsSyntax(full, path)}`;
        },
      },
      {
        name: 'run_bash', exact: true,
        description: 'Run a quick shell command confined to the lesson directory (clean env, no secrets).',
        parameters: obj({ command: str('Bash command.') }, ['command']),
        run({ command }) {
          const res = spawnSync('bash', ['-lc', String(command || '')], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', NODE_NO_WARNINGS: '1' }, timeout: 20_000, encoding: 'utf8', maxBuffer: 256 * 1024 });
          const out = `${res.stdout || ''}${res.stderr ? `\nSTDERR:\n${res.stderr}` : ''}`.trim();
          return res.status !== 0 ? `Exit ${res.status}:\n${out.slice(0, 4000)}` : (out.slice(0, 6000) || '(ok)');
        },
      },
    ] : []),
    {
      name: 'tts_scene',
      description: 'Synthesize real spoken audio for one approved scene (cached per sentence) and return exact word timestamps.',
      parameters: obj({
        scene: str('Scene id.'), leadIn: num('Intro pause (s).'), tailOut: num('Outro pause (s).'),
        lines: { type: 'array', items: obj({ id: str('Line id.'), text: str('Spoken text with [[shown|spoken]].'), pauseAfter: num('Pause after line (s).') }, ['id', 'text']) },
      }, ['scene', 'lines']),
      async run({ scene, leadIn, tailOut, lines }) {
        if (!scriptApproved) throw Object.assign(new Error('Call submit_script and get Pedagogy Critic approval BEFORE calling tts_scene.'), { status: 400 });
        emit('stage', { label: `Recording ${scene}` });
        return (await synthSceneAudio(dir, { scene, leadIn, tailOut, lines, voice, log, onUse: onVoiceUse })).report;
      },
    },
    {
      name: 'render_inspect',
      description: 'Render your scene in headless Chromium (1920x1080), run 4-layer DOM+Canvas overlap/error/stagnation checks, and return real screenshots.',
      parameters: obj({
        scene: str('Scene id (omit for full lesson).'),
        mode: str('"filmstrip" (default), "frame" (full-res at times[0]), or "motion" (3-frame burst around times[0]).'),
        times: { type: 'array', items: { type: 'number' } },
        panelCount: num('Panels for filmstrip (3-9, default 6).'),
      }),
      async run({ scene, mode = 'filmstrip', times, panelCount = 6 }) {
        const res = await inspector.inspect({ scene: scene || null, mode, times, panelCount });
        if (!res.imageBase64) return res.report;
        return { content: [{ type: 'text', text: res.report }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${res.imageBase64}` } }], imageBase64: res.imageBase64, report: res.report };
      },
    },
    {
      name: 'finalize_lesson',
      description: 'Assemble the finished Grademaxx lesson: stitch -16 LUFS voice.m4a, bundle self-contained sandbox-safe stage.html, capture cover.jpg & part stills, write lesson.json/about.json/lesson.md, and run fresh Visual+Theme Critic.',
      parameters: obj({
        title: str('Lesson title.'), goal: str('One-sentence learning goal.'),
        summary: str('2-3 sentence summary.'), takeaway: str('One crisp takeaway sentence.'),
        formulas: { type: 'array', items: str('Key formula or rule.'), description: '0-6 key formulas/rules for the study sheet.' },
        needs: { type: 'array', items: str('Prerequisite idea name.'), description: '0-3 prerequisite ideas.' },
        scenes: { type: 'array', items: obj({ id: str('Scene id.'), title: str('Chapter title.') }, ['id', 'title']) },
        quiz: {
          type: 'array', description: 'Optional 4-6 check-yourself multiple-choice questions.',
          items: obj({ question: str('Question text.'), options: { type: 'array', items: str('Option.') }, answer: num('0-based correct index.'), why: str('1-2 sentence explanation.'), part: num('1-based scene number.') }, ['question', 'options', 'answer', 'why', 'part']),
        },
      }, ['title', 'goal', 'summary', 'takeaway', 'scenes']),
      async run({ title, goal: g, summary, takeaway, formulas = [], needs = [], scenes, quiz = [] }) {
        if (!Array.isArray(scenes) || scenes.length < 3) throw Object.assign(new Error('Include at least 3 scenes.'), { status: 400 });
        for (const s of scenes) {
          if (!existsSync(join(dir, 'scenes', `${s.id}.js`))) throw Object.assign(new Error(`Missing scenes/${s.id}.js`), { status: 400 });
          if (!existsSync(join(dir, 'audio', `${s.id}.json`))) throw Object.assign(new Error(`Missing audio/${s.id}.json`), { status: 400 });
        }
        if (Array.isArray(quiz) && quiz.length) {
          const fault = quizFault(JSON.stringify(quiz), scenes.length);
          if (fault) throw Object.assign(new Error(`Quiz invalid: ${fault}`), { status: 400 });
        }

        emit('stage', { label: 'Putting the lesson together' });
        const stitched = await stitchLessonAudio(dir, scenes, voice, { log, onUse: onVoiceUse });
        const manifest = { title, goal: g, summary, takeaway, dur: stitched.dur, audio: './voice.m4a', scenes: stitched.scenes };
        writeManifest(dir, manifest);

        const criticParts = [];
        let hardErrors = 0;
        const sceneResults = await inspector.inspectMany(stitched.scenes.map((sc) => sc.id), { mode: 'filmstrip', panelCount: 6, concurrency: 3 });
        for (let i = 0; i < stitched.scenes.length; i++) {
          const sc = stitched.scenes[i], res = sceneResults[i];
          if (!res.ok) hardErrors++;
          if (res.imageBase64) {
            criticParts.push({ type: 'text', text: `\n--- Scene "${sc.id}": ${sc.title} (${sc.dur.toFixed(1)}s) ---\n${res.report}` });
            criticParts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${res.imageBase64}` } });
          }
        }
        const fullCheck = await inspector.inspect({ scene: null, mode: 'filmstrip', panelCount: 6 });
        if (!fullCheck.ok) hardErrors++;

        const transcriptMd = stitched.scenes.map((sc, idx) => {
          const lines = stitched.says.filter((x) => x.scene === sc.id).map((x) => `- [${x.t0.toFixed(1)}s] ${x.text}`).join('\n');
          return `## ${idx + 1}. ${sc.title} (${sc.t0.toFixed(1)}s – ${sc.t1.toFixed(1)}s)\n${lines}`;
        }).join('\n\n');

        if (criticCount < criticRounds) {
          emit('stage', { label: 'Reviewing the visuals' });
          log(`visual-critic: pass #${criticCount + 1} across ${stitched.scenes.length} scenes...`);
          const cr = await stream(model, {
            stage: 'open-visual-critic', system: VISUAL_CRITIC_PROMPT,
            messages: [{ role: 'user', content: [{ type: 'text', text: `Topic: ${topic} (${subject})\nTitle: ${title}\nDuration: ${stitched.dur.toFixed(1)}s\n\nTranscript:\n${transcriptMd}\n\nFull Audit:\n${fullCheck.report}` }, ...criticParts] }],
            maxTokens: 16384, effort: 'low', log,
          });
          criticCount++;
          addUsage(usage, cr.usage); recordCost('visual-critic', model, cr.usage, cr.ms);
          const critique = (cr.text || '').trim();
          log(`visual-critic #${criticCount}: ${critique.split('\n')[0]}`);
          if (hardErrors > 0 || !/^VERDICT:\s*PASS\b/i.test(critique)) {
            return `Finalize paused for polish (Critic #${criticCount}/${criticRounds}, hardErrors=${hardErrors}):\n\n${critique}\n\nFix every MUST_FIX item, verify with render_inspect, then call finalize_lesson again.`;
          }
        }

        // Bundle self-contained sandbox-safe stage.html + verify under real CSP + capture cover.jpg & part stills
        bundleStageHtml(dir, manifest);
        const verified = await inspector.verifyBundleAndStills(manifest);
        if (!verified.ok) {
          return `Bundled stage.html sandbox verification failed:\n- ${verified.errors.join('\n- ')}\nFix the scene code so it runs cleanly without external fetches or syntax issues, then call finalize_lesson again.`;
        }

        const parts = stitched.scenes.map((s, i) => ({ t: s.t0, title: s.title, ...(verified.stills[i] && { still: verified.stills[i] }) }));
        writeAtomicSync(join(dir, 'lesson.md'), `# ${title}\n\n${g}\n\n${transcriptMd}\n`);
        writeAtomicSync(join(dir, 'about.json'), JSON.stringify({
          title, goal: g, summary, takeaway, formulas, needs, quiz,
          dur: stitched.dur,
          parts: stitched.scenes.map((s) => ({ t: s.t0, title: s.title })),
          format: 'open-stage',
          voice: `${voice.model}:${voice.name}`,
        }, null, 1));
        // Write lesson.json last: marks the lesson directory complete and carries metadata/stills for lesson.js & sheet.js
        writeAtomicSync(join(dir, 'lesson.json'), JSON.stringify({
          format: 'open-stage', title, dur: stitched.dur, parts,
          says: stitched.says.map(({ t0, t1, text }) => ({ t0, t1, text })),
        }));

        const doneVal = { title, dur: stitched.dur, scenes: stitched.scenes, format: 'open-stage' };
        return { content: `Lesson finalized & sandbox-verified! Duration: ${stitched.dur.toFixed(1)}s across ${stitched.scenes.length} scenes.`, done: doneVal };
      },
    },
  ];

  return {
    tools, usage, inspector, recordCost,
    counts: () => ({ pedagogyCount, criticCount }),
    close: () => inspector.close(),
  };
}

export async function makeOpenLesson({
  dir, topic, subject = '', goal = '', request = '',
  model = 'deepseek:deepseek-flash',
  voice = { model: 'elevenlabs', name: 'lauren' },
  maxSteps = 200, pedagogyRounds = 2, criticRounds = 2,
  allowMedia = true,
  log = console.log,
}) {
  const session = await createLessonSession({ dir, topic, subject, model, voice, pedagogyRounds, criticRounds, allowMedia, includeFsTools: true, log });
  const { tools, usage, recordCost } = session;
  const t0 = Date.now();
  const specs = toolSpecs(tools);
  const messages = [{ role: 'user', content: buildUserPrompt({ dir, topic, subject, goal, request }) }];

  try {
    let decide = false, cuts = 0, idle = 0, same = 0, prevSig = '';
    for (let step = 1; step <= maxSteps; step++) {
      pruneImages(messages, 12);
      let r;
      for (let tries = 1; ; tries++) {
        try {
          r = await stream(model, { stage: 'open-make', system: SYSTEM_PROMPT, messages, tools: specs, maxTokens: 32768, effort: decide ? 'none' : 'high', log });
          break;
        } catch (e) {
          if (capHit(e.finish)) { r = { usage: e.usage, ms: e.ms, cut: cutShort(e.reasoning) }; break; }
          if (e.status || tries >= 6 || /HTTP 4(?!29|08)/.test(e.message)) throw e;
          log(`open-make retry ${tries}: ${e.message.slice(0, 140)}`);
          await new Promise((ok) => setTimeout(ok, 4000 * tries));
        }
      }
      addUsage(usage, r.usage); recordCost('make', model, r.usage, r.ms);
      decide = Boolean(r.cut);
      if (r.cut) {
        if (++cuts > 3) throw new Error('Thinking cap hit repeatedly');
        messages.push(...r.cut);
        continue;
      }

      messages.push(answerOf(r));
      const calls = r.toolCalls || [];
      const cachePct = r.usage?.input ? Math.round(((r.usage.cached || 0) / r.usage.input) * 100) : 0;
      log(`step ${step}: [${calls.map((c) => c.function?.name).join(', ') || 'text'}] ${(r.ms / 1000).toFixed(1)}s | in=${r.usage?.input || 0} (${cachePct}% cached) out=${r.usage?.output || 0} | llm=$${(usage.cost || 0).toFixed(4)} tts=$${(usage.voiceCost || 0).toFixed(4)}`);

      if (!calls.length) {
        if (++idle > 4) throw new Error('Agent stopped calling tools before finalize_lesson');
        messages.push({ role: 'user', content: 'Continue building and inspecting scenes until finalize_lesson succeeds.' });
        continue;
      }
      idle = 0;

      const results = [];
      let doneVal = null;
      for (const tc of calls) {
        const name = tc.function?.name, tool = tools.find((t) => t.name === name);
        const msg = { role: 'tool', tool_call_id: tc.id, name, content: '' };
        results.push(msg);
        if (!tool) { msg.content = `Error: unknown tool "${name}"`; continue; }
        let args;
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
          if (!tool.exact && tool.parameters) args = fitTo(args, tool.parameters);
        } catch (e) { msg.content = `Error: invalid JSON arguments: ${e.message}`; continue; }
        const fault = tool.parameters && faultOf(args, tool.parameters);
        if (fault) { msg.content = `Error: ${fault}`; continue; }
        try {
          const out = await tool.run(args);
          if (typeof out === 'string') msg.content = out;
          else { msg.content = out?.content ?? ''; if (out?.done) doneVal = out.done; }
        } catch (e) { msg.content = `Error: ${e.message || e}`; }
      }

      messages.push(...results);
      writeFileSync(join(dir, 'run-meta.json'), JSON.stringify({ step, usage, elapsedSec: Math.round((Date.now() - t0) / 1000), ...session.counts() }, null, 2));

      if (doneVal) {
        const totalUsd = (usage.cost || 0) + (usage.voiceCost || 0);
        log(`DONE in ${((Date.now() - t0) / 1000).toFixed(1)}s | ${doneVal.dur.toFixed(1)}s lesson | llm=$${(usage.cost || 0).toFixed(4)} tts=$${(usage.voiceCost || 0).toFixed(4)}`);
        emit('done', { seconds: doneVal.dur, usd: totalUsd, took: (Date.now() - t0) / 1000 });
        return { ...doneVal, usage, steps: step, ms: Date.now() - t0 };
      }

      const sig = JSON.stringify([calls.map((c) => c.function?.name), results.map((m) => (typeof m.content === 'string' ? m.content.slice(0, 120) : 'img'))]);
      same = sig === prevSig && results.some((m) => typeof m.content === 'string' && m.content.startsWith('Error:')) ? same + 1 : 0;
      prevSig = sig;
      if (same >= 4) throw new Error(`Agent stuck repeating failing call: ${results.at(-1)?.content}`);
    }
    throw new Error(`Exceeded maxSteps (${maxSteps}) before finalize_lesson`);
  } catch (e) {
    emit('failed', { error: e.message || String(e) });
    throw e;
  } finally {
    await session.close();
  }
}
