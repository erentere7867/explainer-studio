import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openInspector } from './inspect.mjs';
import { adaptSvgForDarkBoard, pubchem2dToSvg } from './media.mjs';
import { bundleStageHtml, initStage, transpileSceneEsm, writeManifest } from './stage.mjs';
import { checkSpokenText, stitchLessonAudio, synthSceneAudio } from './tts.mjs';

test('transpileSceneEsm rewrites ESM imports and exports for inline CSP-safe bundling', () => {
  const src = [
    "import { drawGrid, vec as arrow } from './lib.js';",
    "import helper from './helper.js';",
    'export const SCALE = 2;',
    'export let count = 0;',
    'export function norm(x) { return x * SCALE; }',
    'export default { id: "01", mount() { return () => [drawGrid, arrow, helper]; } };',
  ].join('\n');
  const out = transpileSceneEsm(src);
  assert.match(out, /const \{ drawGrid, vec : arrow \} = __require\("\.\/lib\.js"\);/);
  assert.match(out, /const helper = __require\("\.\/helper\.js"\)\.default;/);
  assert.match(out, /const SCALE = __exports\.SCALE = 2;/);
  assert.match(out, /let count = __exports\.count = 0;/);
  assert.match(out, /function norm\(x\) \{ return x \* SCALE; \}/);
  assert.match(out, /__exports\.norm = norm;/);
  assert.match(out, /__exports\.default = \{/);
});

test('checkSpokenText enforces ElevenLabs plain speech and clean display captions', () => {
  assert.equal(checkSpokenText('Watch [[A v = λ v|A v equals lambda v]] stretch smoothly.'), '');
  assert.equal(checkSpokenText('Take [[(2, 1)|two, one]] and double it.'), '');
  assert.notEqual(checkSpokenText('So λ = 2 here.'), '');
  assert.notEqual(checkSpokenText('Row one is 2 comma 1.'), '');
  assert.notEqual(checkSpokenText('This [laughing] is not allowed.'), '');
  assert.notEqual(checkSpokenText('Spin by [[e^{-i2πft}|e to the minus i two pi f t]].'), '');
});

test('adaptSvgForDarkBoard strips white backdrops and converts black ink to Grademaxx chalk white', () => {
  const raw = '<svg viewBox="0 0 100 100"><rect width="100%" height="100%" fill="#ffffff"/><path d="M0 0L10 10" stroke="#000000" fill="none"/><text fill="black">C</text></svg>';
  const dark = adaptSvgForDarkBoard(raw);
  assert.ok(!dark.includes('#ffffff'), 'white full-canvas backdrop removed');
  assert.match(dark, /stroke="#f4f4f1"/);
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
    await synthSceneAudio(dir, { scene: '01-demo', lines: [{ id: 'l1', text: 'Watch [[(2, 1)|two, one]] stretch smoothly.', pauseAfter: 0.5 }], voice });
    writeFileSync(join(dir, 'scenes', 'lib.js'), 'export const ACCENT = "#4cb4ff"; export function drawBox(ctx, x, y) { ctx.fillStyle = ACCENT; ctx.fillRect(x, y, 80, 80); }');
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

      const stitched = await stitchLessonAudio(dir, [{ id: '01-demo', title: 'Demo scene' }], voice);
      const manifest = { title: 'Sandbox Proof', dur: stitched.dur, audio: './voice.m4a', scenes: stitched.scenes };
      writeManifest(dir, manifest);
      const htmlPath = bundleStageHtml(dir, manifest);
      assert.ok(existsSync(htmlPath));

      const verified = await ins.verifyBundleAndStills(manifest);
      assert.equal(verified.ok, true, verified.errors.join('; '));
      assert.ok(existsSync(join(dir, 'cover.jpg')), 'cover.jpg captured');
      assert.equal(verified.stills.length, 1);
      assert.ok(verified.stills[0].startsWith('data:image/jpeg;base64,'));
    } finally {
      await ins.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
