// Lightweight Pi extension proxying Grademaxx lesson tools over localhost RPC,
// with automatic JS syntax checks on write/edit, stale screenshot pruning, and soft turn nudges.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

export default async function grademaxxPiBridge(pi) {
  const rpcUrl = process.env.OPEN_RPC_URL;
  const token = process.env.OPEN_RPC_TOKEN || '';
  if (!rpcUrl) return;

  const allowed = new Set((process.env.OPEN_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean));
  const nudgeTurn = Number(process.env.OPEN_NUDGE_TURN || 0);
  const maxImages = Math.max(1, Number(process.env.OPEN_MAX_IMAGES || 4));
  const res = await fetch(`${rpcUrl}/tools`, { headers: { 'x-open-token': token } });
  if (!res.ok) throw new Error(`RPC /tools failed: HTTP ${res.status}`);
  const { tools } = await res.json();

  for (const spec of tools) {
    if (allowed.size && !allowed.has(spec.name)) continue;
    pi.registerTool({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      executionMode: spec.parallel ? 'parallel' : 'sequential',
      async execute(_id, params) {
        const r = await fetch(`${rpcUrl}/call`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-open-token': token },
          body: JSON.stringify({ name: spec.name, args: params || {} }),
        });
        const data = await r.json();
        if (!r.ok || data.error) {
          return { content: [{ type: 'text', text: `Error: ${data.error || `HTTP ${r.status}`}` }], isError: true };
        }
        const content = [{ type: 'text', text: String(data.text ?? '') }];
        if (data.imageBase64) content.push({ type: 'image', data: data.imageBase64, mimeType: 'image/jpeg' });
        return { content };
      },
    });
  }

  // What a student typed reaches these prompts, and Pi's own file tools take any path on the machine: only scene files are theirs.
  pi.on?.('tool_call', (ev) => {
    if (!['read', 'write', 'edit'].includes(ev.toolName)) return;
    const path = relative('.', resolve(String(ev.input?.path ?? '')));
    if (!/^scenes[/\\][\w-]+\.js$/.test(path)) return { block: true, reason: `"${ev.toolName}" works on scenes/<name>.js only.` };
  });

  let turns = 0;
  pi.on?.('message_end', (ev) => {
    if (ev?.message?.role === 'assistant') turns++;
  });

  // Auto-run `node --check` after write/edit on .js files so workers never burn bash turns checking syntax.
  pi.on?.('tool_result', (ev) => {
    const extra = [];
    if ((ev.toolName === 'write' || ev.toolName === 'edit') && !ev.isError) {
      const p = ev.input?.path || ev.input?.file_path;
      if (typeof p === 'string' && /\.m?js$/i.test(p)) {
        const full = resolve(process.cwd(), p);
        if (existsSync(full)) {
          const chk = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8', timeout: 5000 });
          extra.push(chk.status === 0 ? '[syntax ok]' : `SYNTAX ERROR in ${p}:\n${(chk.stderr || chk.stdout || '').trim().slice(0, 600)}`);
          // Zero-token advisory lint for matte-black Grademaxx craft, audio sync, and iPad targets
          if (chk.status === 0) {
            const src = readFileSync(full, 'utf8');
            const notes = [];
            if (/create(?:Linear|Radial)Gradient|shadowBlur/.test(src)) notes.push('avoid gradients/shadowBlur (matte #000 board)');
            const isScene = /(?:^|\/)scenes\/(?!motifs\.js$|lib\.js$)[^/]+\.js$/i.test(p.replace(/\\/g, '/'));
            if (isScene) {
              const fillCalls = [...src.matchAll(/\.fillText\(\s*(['"`])([^'"`]*)\1/g)];
              const rawFillCount = (src.match(/\.fillText\s*\(/g) || []).length;
              if (rawFillCount >= 6 || fillCalls.some((m) => m[2].length > 38)) {
                notes.push('use env.equation() for math and crisp 1-5 word labels via env.draw.label() instead of heavy raw fillText');
              }
              const hardcoded = [...src.matchAll(/(?:env\.p\(\s*t\s*,\s*(\d+(?:\.\d+)?)|\bt\s*(?:>=?|<=?)\s*(\d+(?:\.\d+)?))/g)]
                .map((m) => Number(m[1] ?? m[2])).filter((n) => n >= 3);
              if (hardcoded.length >= 3) {
                notes.push(`found ${hardcoded.length} hardcoded numeric timestamps (${hardcoded.slice(0, 3).join(', ')}s) — use env.at(lineId, 'word') so visuals stay audio-synced`);
              }
              const targetCalls = [...src.matchAll(/registerTarget\s*\([^)]*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/g)];
              if (!src.includes('registerTarget')) {
                notes.push('call env.registerTarget(id, label, x, y, w, h) on 2-4 visible hero parts for Apple Pencil');
              } else if (targetCalls.length === 1 && Number(targetCalls[0][1]) >= 1200 && Number(targetCalls[0][2]) >= 600) {
                notes.push('replace the single full-screen registerTarget box with 2-4 compact hero-part targets');
              }
            }
            if (notes.length) extra.push(`[craft note: ${notes.join('; ')}]`);
          }
        }
      }
    }
    if (nudgeTurn > 0 && turns >= nudgeTurn && ev.toolName === 'render_inspect') {
      extra.push(`[Wrap-up note: turn ${turns} reached — if the screenshot looks clean and readable, finish now so Stage 4's Visual Critic can review the whole lesson.]`);
    }
    if (!extra.length) return;
    return { content: [...(ev.content || []), { type: 'text', text: '\n' + extra.join('\n') }] };
  });

  // Keep only the latest `maxImages` screenshots in context so multi-inspect runs stay fast and cheap.
  pi.on?.('context', (ev) => {
    const msgs = ev?.messages;
    if (!Array.isArray(msgs)) return;
    const refs = [];
    msgs.forEach((m, i) => {
      if (Array.isArray(m?.content)) m.content.forEach((part, j) => { if (part?.type === 'image') refs.push({ i, j }); });
    });
    if (refs.length <= maxImages) return;
    const drop = new Set(refs.slice(0, refs.length - maxImages).map((r) => `${r.i}:${r.j}`));
    return {
      messages: msgs.map((m, i) => (Array.isArray(m?.content) && m.content.some((_, j) => drop.has(`${i}:${j}`))
        ? { ...m, content: m.content.map((p, j) => (drop.has(`${i}:${j}`) ? { type: 'text', text: '[earlier screenshot pruned]' } : p)) }
        : m)),
    };
  });
}
