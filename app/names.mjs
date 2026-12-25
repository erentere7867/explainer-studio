// What courses, degrees and topics are called in the student's language, and what they mean when they type one. Everything is
// filed under its English name; a name is translated once, the way textbooks in that language have it, and kept for everybody.
import { wording } from './ideas.mjs';
import { LANGUAGES } from './memory.mjs';
import { clip, openSqlite } from './sqlite.mjs';

const TRANSLATE = (language) => `You translate the names of school and university courses, degrees, fields and their topics into ${language}, for a study app.
Give the term that ${language} textbooks, universities and teachers really use for it, which is often not the literal translation; where they use the English word or a proper name, keep that. Sentence case, as short as the original. The same English word always gets the same translation.
A title that is a sentence ("Make it remember: variables") is translated as a teacher would say it to a beginner.
Reply with one JSON object: {"1": "…", "2": "…"}.`;

const SEARCH = `A student types into the search box of a study app. They may write in any language, shorten it, misspell it or stop half way. What do they mean?
Reply with one JSON object: {"names": [up to 5 of what is asked for, the likeliest first]}. Each is a real one, by its standard English name in sentence case ("lineer ceb" → "Linear algebra", "comp sci" → "Computer science"); the abbreviation where everybody uses that ("YKS", "SAT"). When it can mean nothing of the kind, {"names": []}.`;
const KINDS = { course: 'a course at a school or university', major: 'a degree', field: 'something one can learn', target: 'an exam people prepare for on their own' };

/** "Electrical Engineering" as names are written here: "Electrical engineering"; AI, IB and Turkish literature stay as they are. */
export const sentenceCase = (name) => String(name ?? '').split(' ').map((w, i) => (i && /^[A-Z][a-z]+$/.test(w) && !/^(Turkish|English|German|French|Spanish|Latin|Roman|American|European|Chinese|Japanese|Arabic|Islamic|Fourier|Laplace|Euler|Newton)/.test(w) ? w.toLowerCase() : w)).join(' ');

export function openNames(dbArg, { kept, ideas }) {
  const { db, q, tx } = openSqlite(dbArg);
  db.exec('CREATE TABLE IF NOT EXISTS names (lang TEXT NOT NULL, en TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, PRIMARY KEY (lang, en));');
  const st = { get: q('SELECT name FROM names WHERE lang = ? AND en = ?'), put: q('INSERT OR REPLACE INTO names (lang, en, name) VALUES (?, ?, ?)') };
  const has = (en, lang) => (lang && lang !== 'en' ? st.get.get(lang, en)?.name : null);
  /** The name in this language; the English one while there is no translation. */
  const shown = (en, lang) => has(en, lang) || en;
  /** Has these names translated, as far as they are not yet, and returns { english: shown }. `ideaOf`: their ideas, which are then found by the new name too. */
  async function learn(uid, list, lang, { about = '', ideaOf = null } = {}) {
    const all = [...new Set(list.filter(Boolean))], fresh = lang === 'en' || !Object.hasOwn(LANGUAGES, lang) ? [] : all.filter((en) => !has(en, lang));
    await Promise.all(Array.from({ length: Math.ceil(fresh.length / 50) }, (_, i) => fresh.slice(i * 50, (i + 1) * 50)).map(async (part) => {
      const out = await kept.ask(uid, 'translate', TRANSLATE(LANGUAGES[lang]), `${about ? `THEY BELONG TO: ${about}\n` : ''}${part.map((x, i) => `${i + 1}. ${x}`).join('\n')}`).catch(() => ({}));
      tx(() => part.forEach((en, i) => { const name = clip(out[i + 1], 90, true); if (!name) return; st.put.run(lang, en, name); if (ideaOf?.has(en)) ideas.alias(ideaOf.get(en), name); }));
    }));
    return Object.fromEntries(all.map((en) => [en, shown(en, lang)]));
  }
  return {
    shown, learn,
    /** What a student means who typed this: English names, the likeliest first. */
    search: (uid, kind, text) => kept.once(`search|${kind}|${wording(text)}`, async () => ({ names: [...new Set((await kept.ask(uid, 'search', SEARCH, `WHAT IS ASKED FOR: ${KINDS[kind]}\nTHEY TYPED: ${text}`)).names?.map?.((x) => sentenceCase(clip(x, 60, true)).replace(/ (?:I{1,3}|IV|[1-4])$/, '')).filter(Boolean) || [])].slice(0, 5) })).then((r) => r?.names || []),
  };
}
