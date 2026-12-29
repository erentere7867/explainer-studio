import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openInspector } from './inspect.mjs';
import { adaptSvgForDarkBoard, pubchem2dToSvg } from './media.mjs';
import { bundleStageHtml, initStage, transpileSceneEsm, writeManifest } from './stage.mjs';
import { checkSpokenText, stitchLessonAudio, synthSceneAudio } from './tts.mjs';

test('transpileSceneEsm rewrites ESM imports and exports cleanly without touching strings/comments', () => {
  const src = [
    "import './side.js';",
    "import { drawGrid, vec as arrow } from './lib.js';",
    "import helper from './helper.js';",
    "export * from './re.js';",
    'export const SCALE = 2, OFFSET = 5;',
    'export const { alpha, beta: gamma } = { alpha: 10, beta: 20 };',
    'export let count = 0;',
    'export function norm(x) { return x * SCALE + OFFSET; }',
    'const literal = `line1\nexport const fake = 999;\nimport bad from "x";`;',
    '// export const commented = 1;',
    'export default { id: "01", literal, mount() { return () => [drawGrid, arrow, helper]; } };',
  ].join('\n');
  const out = transpileSceneEsm(src);
  const loaded = [];
  const stubs = {
    './side.js': {},
    './lib.js': { drawGrid: 'G', vec: 'V' },
    './helper.js': { default: 'H' },
    './re.js': { RE_EXPORTED: 42 },
  };
  const exp = {};
  new Function('__require', '__exports', out)((s) => { loaded.push(s); return stubs[s]; }, exp);
  assert.deepEqual(loaded, ['./side.js', './lib.js', './helper.js', './re.js']);
  assert.equal(exp.RE_EXPORTED, 42);
  assert.equal(exp.SCALE, 2);
  assert.equal(exp.OFFSET, 5);
  assert.equal(exp.alpha, 10);
  assert.equal(exp.gamma, 20);
  assert.equal(exp.count, 0);
  assert.equal(exp.norm(3), 11);
  assert.equal(exp.fake, undefined);
  assert.equal(exp.commented, undefined);
  assert.match(exp.default.literal, /export const fake = 999;/);
  assert.deepEqual(exp.default.mount()(), ['G', 'V', 'H']);
});

test('checkSpokenText enforces ElevenLabs plain speech and clean display captions', () => {
  assert.equal(checkSpokenText('Watch [[A v = λ v|A v equals lambda v]] stretch smoothly.'), '');
  assert.equal(checkSpokenText('Take [[(2, 1)|two, one]] and double it.'), '');
  assert.notEqual(checkSpokenText('So λ = 2 here.'), '');
  assert.notEqual(checkSpokenText('Row one is 2 comma 1.'), '');
  assert.notEqual(checkSpokenText('This [laughing] is not allowed.'), '');
  assert.notEqual(checkSpokenText('Spin by [[e^{-i2πft}|e to the minus i two pi f t]].'), '');
});

test('adaptSvgForDarkBoard strips white backdrops and lifts black/dark-gray ink to Grademaxx chalk white', () => {
  const raw = '<svg viewBox="0 0 100 100"><rect width="100%" height="100%" style="fill:#ffffff"/><path d="M0 0L10 10" stroke="#222" fill="none"/><path d="M1 1L9 9" style="stroke:rgba(15,15,15,0.6);fill:#4cb4ff"/><text fill="black">C</text></svg>';
  const dark = adaptSvgForDarkBoard(raw);
  assert.ok(!dark.includes('#ffffff'), 'white style backdrop removed');
  assert.match(dark, /stroke="#f4f4f1"/);
  assert.match(dark, /stroke:rgba\(244,244,241,0\.6\)/);
  assert.match(dark, /fill:#4cb4ff/);
  assert.match(dark, /fill="#f4f4f1"/);
});

test('pubchem2dToSvg turns verified 2D atom coordinates into Grademaxx chalk SVG', () => {
  const svg = pubchem2dToSvg({
    atoms: { aid: [1, 2, 3], element: [6, 8, 1] },
    bonds: { aid1: [1, 2], aid2: [2, 3], order: [1, 1] },
    coords: [{ conformers: [{ x: [0, 1, 1.5], y: [0, 0, 0.5] }] }],
  });
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="/);
  assert.match(svg, /id="bond-1"/);
  assert.match(svg, /id="atom-o-2"/);
  assert.match(svg, />OH</);
  assert.match(svg, /fill="#ff6b98"/);
});

test('open-stage bundle boots inside sandboxed iframe under strict CSP and catches canvas overlaps', async () => {
  const dir = join(tmpdir(), `grademaxx-open-test-${Date.now()}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    initStage(dir, { title: 'Sandbox Proof' });
    const voice = { model: 'fake', name: 'fake' };
    const synth = await synthSceneAudio(dir, { scene: '01-demo', lines: [{ id: 'l1', text: 'Watch [[(2, 1)|two, one]] stretch smoothly.', pauseAfter: 0.5 }], voice });
    writeFileSync(join(dir, 'scenes', 'lib.js'), 'export const ACCENT = "#4cb4ff", SIZE = 80; export function drawBox(ctx, x, y) { ctx.fillStyle = ACCENT; ctx.fillRect(x, y, SIZE, SIZE); }');
    writeFileSync(join(dir, 'scenes', '01-demo.js'), `import { drawBox } from './lib.js';
export default {
  id: '01-demo', title: 'Demo scene',
  mount(root, env) {
    const { ctx, clear } = env.canvas(root);
    const eq = env.equation(root, 'A\\\\mathbf{v} = \\\\lambda\\\\mathbf{v}', { x: 360, y: 120, size: 42, id: 'eq1' });
    return (t) => {
      clear();
      const k = env.p(t, env.at('l1', 'stretch'), 0.8);
      ctx.save();
      env.camera(ctx, { x: 960, y: 540, zoom: 1 + 0.05 * k });
      const pt = env.project3d(120 * k, -40, 60, { yaw: 0.2 * k, pitch: 0.1 });
      drawBox(ctx, pt.sx, pt.sy);
      env.draw.arrow(ctx, 400, 620, 760, 620, { color: env.palette.orange, progress: Math.max(0.2, k) });
      env.draw.label(ctx, 'eigenvector', 480, 360, { color: env.palette.blue, size: 28, weight: 600 });
      ctx.restore();
      eq.set({ opacity: 1 });
      env.registerTarget('box1', 'moving box', 400, 420, 380, 80);
    };
  },
};`);

    const ins = await openInspector(dir);
    try {
      const check = await ins.inspect({ scene: '01-demo', mode: 'filmstrip', panelCount: 3 });
      assert.equal(check.ok, true, check.report);
      // Follow-up frame inspect reuses loaded page without reloading
      const closeUp = await ins.inspect({ scene: '01-demo', mode: 'frame', times: [1.0] });
      assert.equal(closeUp.ok, true, closeUp.report);

      const stitched = await stitchLessonAudio(dir, [{ id: '01-demo', title: 'Demo scene' }], voice, { speechByScene: new Map([['01-demo', synth.speech]]) });
      const manifest = { title: 'Sandbox Proof', dur: stitched.dur, audio: './voice.m4a', scenes: stitched.scenes };
      writeManifest(dir, manifest);
      const htmlPath = bundleStageHtml(dir, manifest);
      assert.ok(existsSync(htmlPath));

      const verified = await ins.verifyBundleAndStills(manifest);
      assert.equal(verified.ok, true, verified.errors.join('; '));
      assert.ok(existsSync(join(dir, 'cover.jpg')), 'cover.jpg captured');
      assert.equal(verified.stills.length, 1);
      assert.ok(verified.stills[0].startsWith('data:image/jpeg;base64,'));

      // Full-timeline 0.5s sweep in verifyBundleAndStills must catch mid-scene crashes outside the still timestamp
      writeFileSync(join(dir, 'scenes', '01-demo.js'), `export default { id: '01-demo', title: 'Crash test', mount(root, env) { const { clear } = env.canvas(root); return (t) => { clear(); if (t >= 0.4 && t <= 0.7) return undeclaredCrashVar; }; } };`);
      bundleStageHtml(dir, manifest);
      const crashed = await ins.verifyBundleAndStills(manifest);
      assert.equal(crashed.ok, false, 'full-timeline bundle sweep catches mid-scene ReferenceError');
      assert.match(crashed.errors.join('\n'), /undeclaredCrashVar/);
    } finally {
      await ins.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
