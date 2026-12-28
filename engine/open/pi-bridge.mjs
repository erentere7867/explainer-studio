// Lightweight Pi extension that proxies Grademaxx lesson tools to the parent orchestrator's localhost RPC server.
// Because the parent owns the single Playwright Chromium pool, every Pi worker stays tiny and exits immediately.
export default async function grademaxxPiBridge(pi) {
  const rpcUrl = process.env.OPEN_RPC_URL;
  const token = process.env.OPEN_RPC_TOKEN || '';
  if (!rpcUrl) return;

  const allowed = new Set((process.env.OPEN_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean));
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
}
