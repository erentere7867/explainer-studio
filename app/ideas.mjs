// The one list of what can be taught. Lessons, questions, mastery, plans and mistakes all point to an idea by its id.
// A wording is looked up first; one never seen before goes to one small model call, with every other new wording of the
// request, and is remembered for every student. So the cost follows how many wordings exist, not how many students.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { complete, parseJsonAnswer } from '../engine/ai/provider.mjs';
import { clip, openSqlite } from './sqlite.mjs';

const SEED = new URL('./ideas.txt', import.meta.url), TURN_MS = 3000;

/** A wording without what does not change its meaning: case, accents, punctuation, plurals, "the". */
export const wording = (name) => String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’‘]s?\b/g, '').replace(/ı/g, 'i').replace(/[^\p{L}\p{N}=+]+/gu, ' ').replace(/\s*([=+])\s*/g, '$1').trim()
  .split(' ').filter((w) => !['the', 'a', 'an', 'of', 'for', 'in', 'and'].includes(w)).map((w) => (w.length > 3 && !/(ss|us|is|ics)$/.test(w) ? w.replace(/s$/, '') : w)).join(' ').slice(0, 80);
const idOf = (name) => createHash('sha256').update(wording(name)).digest('hex').slice(0, 10);

const FILE_SYSTEM = `You keep the list of ideas a study app teaches, in any subject. An idea is what one short lesson teaches ("Chain rule", "Gauss's law", "Epithelial tissue"), never a whole field ("Calculus", "Histology").
For each numbered name reply with the idea in the list it is about, copied exactly: the one a student would have to learn to handle it. A part, special case, translation or everyday description of an idea is that idea; two ideas named together count as the first. A related but different idea is not it (magnetic flux is not electric flux), nor is one from another subject.
When none is clearly it, make a new one, as narrow as the name: {"idea": its usual English name in 1–5 words, "subject": …, "needs": [up to 3 ideas in the list it builds on]}. Two names of one request share an idea only when they mean the same thing. When it is not something to study, 0.
Reply with one JSON object: {"1": "an idea in the list" or {…} or 0, "2": …}.`;

export function openIdeas(dbArg, { llm = null, onUsage = () => {}, log = console.log } = {}) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec(`CREATE TABLE IF NOT EXISTS ideas (id TEXT PRIMARY KEY, name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', pos INTEGER);
    CREATE TABLE IF NOT EXISTS idea_names (name TEXT PRIMARY KEY, idea TEXT NOT NULL, said TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT 'seed', at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS idea_needs (idea TEXT NOT NULL, needs TEXT NOT NULL, PRIMARY KEY (idea, needs));`);
  const st = {
    // (a subject is spelled the way it already is here: a lesson is found by its topic and subject)
    add: q('INSERT OR IGNORE INTO ideas (id, name, subject, pos) SELECT ?, ?, COALESCE((SELECT subject FROM ideas WHERE subject = ?3 COLLATE NOCASE LIMIT 1), ?3), (SELECT COALESCE(MAX(pos), 0) + 1 FROM ideas)'),
    // (by 'student': no model has filed it yet, so whoever files it later wins)
    name: q("INSERT INTO idea_names (name, idea, said, by, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET idea = excluded.idea, by = excluded.by WHERE by = 'student'"),
    need: q('INSERT OR IGNORE INTO idea_needs (idea, needs) VALUES (?, ?)'),
    find: q('SELECT idea, by FROM idea_names WHERE name = ?'), get: q('SELECT id, name, subject FROM ideas WHERE id = ?'),
    all: q('SELECT id, name, subject FROM ideas ORDER BY pos'), needs: q('SELECT idea, needs FROM idea_needs'),
    // (not the steps of a path, ideas only that path teaches, nor a name no model has filed: no other name is ever filed under one)
    filed: q("SELECT name FROM ideas WHERE id IN (SELECT idea FROM idea_names WHERE by IN ('seed', 'model')) ORDER BY pos"),
    isStep: q("SELECT 1 FROM idea_names WHERE idea = ? AND by = 'path'"),
    steps: q("SELECT id, subject FROM ideas WHERE id IN (SELECT idea FROM idea_names WHERE by = 'path') ORDER BY pos"),
  };
  const isFiled = (row) => Boolean(row) && row.by !== 'student';
  const inSubject = (subject, name) => `${wording(subject)}: ${wording(name)}`;
  const add = (name, { subject = '', needs = [], by = 'seed' } = {}) => {
    const known = st.find.get(wording(name)), id = known?.idea || idOf(name);
    if (!isFiled(known)) { st.add.run(id, clip(name, 60), clip(subject, 40)); st.name.run(wording(name), id, clip(name, 80), by, Date.now()); }
    for (const n of needs) if (n !== id) st.need.run(id, n);
    return id;
  };
  // Read at every start, so an idea added to the list reaches a database that is already in use.
  tx(() => {
    let subject = '';
    const later = [];
    for (const line of readFileSync(SEED, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
      if (line.startsWith('[')) { subject = line.slice(1, -1); continue; }
      const [left, also = ''] = line.split(/ = /), [name, needs = ''] = left.split(' < '), id = add(name, { subject });
      for (const other of also.split(',').map((x) => x.trim()).filter(Boolean)) st.name.run(wording(other), id, other, 'seed', 0);
      later.push([id, needs.split(',').map((x) => x.trim()).filter(Boolean)]);
    }
    for (const [id, needs] of later) for (const n of needs) st.need.run(id, st.find.get(wording(n)).idea);
  });

  let graph = null;
  const needsOf = (id) => { if (!graph) { graph = new Map(); for (const r of st.needs.all()) graph.set(r.idea, [...(graph.get(r.idea) || []), r.needs]); } return graph.get(id) || []; };
  const rows = new Map(); // an idea never changes once it is there
  const get = (id) => { const k = String(id ?? ''), had = rows.get(k) || st.get.get(k); if (had) rows.set(k, had); return had || null; };
  /** What a name stands for. A short name can mean one thing in one subject and another elsewhere ("Functions" in Python, in
   *  mathematics), so a name a model filed under an idea called otherwise counts for that idea's subject only; for any other it is
   *  asked about once more, and kept with its subject. Ideas named together ("Line integrals and circulation") are the first of them. */
  function lookUp(name, subject = '') {
    const own = subject && st.find.get(inSubject(subject, name)), row = own || anywhere(name), idea = row && get(row.idea);
    return !own && subject && row?.by === 'model' && wording(idea.name) !== wording(name) && wording(idea.subject) !== wording(subject) ? { ...row, by: 'student' } : row;
  }
  const anywhere = (name) => st.find.get(wording(name)) || st.find.get(wording(String(name ?? '').split(/\s+(?:and|&|vs\.?|versus)\s+|[,;:/]\s*/i)[0]));
  const find = (name, subject = '') => lookUp(name, subject)?.idea || null;

  /** "Gradient, divergence and curl" as its three ideas; a name that is one idea, or not known in parts, stays whole. */
  const apart = (name) => { const parts = String(name).split(/\s+(?:and|&)\s+|[,;/]\s*/i).filter((x) => find(x)); return st.find.get(wording(name)) || parts.length < 2 ? [name] : parts; };

  let last = Promise.resolve();
  /** The ideas behind these names, in order (null: nothing to study). Never fails: without a model, a new name is an idea of its own until one files it. */
  async function resolve(names, about = {}) {
    const list = names.map((n) => clip(n, 160));
    if (!llm || !unfiled(list, about.subject).length) return kept(list, about);
    // One call after another, so each sees the ideas the one before it made. A slow or dead call holds the next one up for TURN_MS at most.
    const mine = Promise.race([last, sleep(TURN_MS, null, { ref: false })]).then(() => file(list, about));
    last = mine.catch(() => {});
    return mine;
  }
  const unfiled = (list, subject) => [...new Set(list.filter((n) => wording(n) && !isFiled(lookUp(n, subject))))];
  const kept = (list, { subject = '' }) => list.map((n) => find(n, subject) || (wording(n) ? add(n, { subject, by: 'student' }) : null));

  async function file(list, { userId = 'owner', subject = '' }) {
    const fresh = unfiled(list, subject), found = () => list.map((n) => find(n, subject));
    if (!fresh.length) return found();
    try {
      // The list is sent whole and only ever grows at its end, so all but the names is read from the provider's prompt cache.
      // shortcut: 10,000 ideas are about 45k tokens, $0.007 a call when nothing is cached; past that, or if the model misses ideas in it, send a part.
      const known = st.filed.all().map((x) => x.name).join('\n');
      const r = await complete(llm, { stage: 'ideas', system: `${FILE_SYSTEM}\n\nIDEAS\n${known}`, json: true, maxTokens: 200 + 80 * fresh.length, effort: 'none',
        messages: [{ role: 'user', content: `${subject ? `SUBJECT: ${clip(subject, 60)}\n` : ''}NAMES\n${fresh.map((n, i) => `${i + 1}. ${n}`).join('\n')}` }] });
      onUsage({ userId, kind: 'ideas', model: llm, usage: r.usage, ms: r.ms });
      const out = parseJsonAnswer(r.text);
      tx(() => fresh.forEach((name, i) => {
        const a = out[i + 1], said = typeof a === 'string' ? a : a?.idea, had = anywhere(said), other = anywhere(name)?.by === 'model'; // filed before, for another subject
        const id = isFiled(had) ? had.idea : wording(said) ? add(said, { subject: a.subject || subject, needs: [a.needs ?? []].flat().map((n) => find(n)).filter(Boolean), by: 'model' }) : null;
        if (id) st.name.run(other ? inSubject(subject, name) : wording(name), id, name, 'model', Date.now());
      }));
      graph = null;
      return found();
    } catch (e) { log(`ideas: the names could not be filed (${e.message.slice(0, 120)}); kept as they are until the next time they come up`); }
    return kept(list, { subject });
  }

  // A path (app/curriculum.mjs) is the ideas of a subject of its own, in order: "Computer science from zero".
  const path = (name) => st.steps.all().filter((x) => x.subject === name).map((x) => x.id);
  function addPath(name, titles) {
    const subject = `${clip(name, 30)} from zero`;
    if (!path(subject).length) tx(() => { for (const title of titles.map((x) => clip(x, 60)).filter(Boolean)) { const own = `${subject} ${title}`; st.add.run(idOf(own), title, subject); st.name.run(wording(own), idOf(own), title, 'path', Date.now()); } });
    return subject;
  }

  return {
    /** Another name this idea is found by. */
    alias: (id, name) => { if (wording(name)) st.name.run(wording(name), id, clip(name, 80), 'name', Date.now()); },
    isFiled: (name) => isFiled(lookUp(name)),
    isStep: (id) => Boolean(st.isStep.get(id)),
    resolve, find, apart, needsOf, path, addPath, paths: () => [...new Set(st.steps.all().map((x) => x.subject))], get,
    nameOf: (id) => get(id)?.name || '', all: () => st.all.all(),
  };
}
