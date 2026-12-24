// Arguments as a schema wants them, wherever what the model meant is plain: a number in quotes, one thing where a list goes.
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function fit(v, s) {
  if (v === null) return undefined;
  if (s.type === 'array') {
    let list = v;
    if (typeof v === 'string') { try { list = JSON.parse(v); } catch {} }
    return (Array.isArray(list) ? list : [v]).map((x) => (s.items ? fit(x, s.items) : x)).filter((x) => x !== undefined);
  }
  if (s.type === 'object') return isObject(v) ? fitTo(v, s) : undefined;
  if (s.type === 'number' || s.type === 'integer') { const n = typeof v === 'boolean' || v === '' ? NaN : Number(v); return Number.isFinite(n) ? (s.type === 'integer' ? Math.round(n) : n) : undefined; }
  if (s.type === 'boolean') return /^(?:true|yes|1)$/i.test(String(v));
  if (s.type === 'string') return Array.isArray(v) ? v.join('\n') : isObject(v) ? undefined : s.enum?.find((x) => x.toLowerCase() === String(v).toLowerCase()) ?? String(v);
  return v;
}
/** Fits an object to a schema, in place: what cannot be read as the schema wants it is left out. */
export function fitTo(o, schema) {
  for (const [k, s] of Object.entries(schema.properties || {})) {
    if (o[k] === undefined && k.endsWith('_id') && o[k.slice(0, -3)] !== undefined) o[k] = o[k.slice(0, -3)];
    if (o[k] === undefined) continue;
    const v = fit(o[k], s); if (v === undefined) delete o[k]; else o[k] = v;
  }
  return o;
}
/** What the caller still has to put right, or ''. */
export function faultOf(o, { properties = {}, required = [] }) {
  const missing = required.find((k) => o[k] === undefined), odd = Object.keys(properties).find((k) => properties[k].enum && o[k] !== undefined && !properties[k].enum.includes(o[k]));
  return missing ? `"${missing}" is missing` : odd ? `"${odd}" is one of ${properties[odd].enum.join(', ')}, not "${o[odd]}"` : '';
}
