import { CUES } from './schema.mjs';
import { cueTargetIndex, shownText } from './validate.mjs';

const optionActions = new Set(['answer', 'pick', 'strike']);
const key = (s) => s.toLowerCase().replace(/[-_\s]+/g, '');
const digits = (s) => s.replace(/\D/g, '');

function oneTypo(a, b) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1 || digits(a) !== digits(b)) return false;
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function validTarget(info, part, action) {
  if (!info) return false;
  if (optionActions.has(action)) return info.kind === 'options' && info.letters.includes(part);
  if (action === 'reveal') return info.kind === 'component' && info.parts.includes(part);
  return part === undefined ? info.bare !== false : (info.parts ?? info.letters ?? []).includes(part);
}

function recoverTarget(ids, target, action) {
  const raw = target.trim();
  const [head, part, ...extra] = raw.split('.').map((s) => s.trim());
  const exact = ids.get(head);
  if (exact?.kind === 'broken') return target;
  if (!extra.length && target === [head, part].filter((s) => s !== undefined).join('.') && validTarget(exact, part, action)) return target;
  const option = optionActions.has(action);
  const candidates = new Set();
  const match = (id, info, suffix) => {
    if (info.kind === 'broken') return;
    if ((option || info.kind === 'options') && suffix !== undefined && !/^[a-h]$/i.test(suffix)) {
      if (!option) candidates.add(id);
      return;
    }
    if (suffix !== undefined) {
      const choices = info.parts ?? info.letters ?? [];
      const norm = key(suffix);
      if (norm) for (const p of choices) {
        if ((key(p) === norm || (info.kind === 'component' && key(p) === `el${norm}`)) && validTarget(info, p, action)) {
          candidates.add(`${id}.${p}`);
        }
      }
    }
    if (!candidates.size && validTarget(info, undefined, action)) candidates.add(id);
  };
  if (exact) {
    match(head, exact, extra.length ? undefined : part);
    return candidates.size === 1 ? [...candidates][0] : null;
  }
  if (!raw || extra.length || (option && !/^[a-h]$/i.test(part ?? ''))) return null;
  const preferred = [...ids].filter(([id]) => key(id) === key(head));
  const aliases = preferred.length ? preferred : [...ids].filter(([id]) => oneTypo(key(id), key(head)));
  if (aliases.length === 1) {
    match(...aliases[0], part);
    return candidates.size === 1 ? [...candidates][0] : null;
  }
  if (aliases.length || part !== undefined) return null;
  for (const [id, info] of ids) {
    if (info.kind === 'component' && info.parts.includes(head)) candidates.add(`${id}.${head}`);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

const words = (s) => [...s.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];

function recoverTiming(at, say, shown) {
  const want = words(at).map(([word]) => word.toLowerCase());
  if (!want.length) return null;
  const visible = [], spoken = [];
  let offset = 0;
  for (const text of say.split(/(\[\[[^\]]*\]\])/)) {
    const pair = /^\[\[([^|\]]*)\|([^\]]*)\]\]$/.exec(text);
    const display = pair ? pair[1] : text;
    for (const [sequence, source] of [[visible, display], [spoken, pair ? pair[2] : text]]) {
      for (const token of words(source)) {
        const start = offset + (pair ? 0 : token.index);
        sequence.push({ word: token[0].toLowerCase(), start, end: pair ? offset + display.length : start + token[0].length });
      }
    }
    offset += display.length;
  }
  const matches = new Map();
  const normalized = new Map();
  const narration = shown.toLowerCase();
  let longest = 0;
  for (const sequence of [visible, spoken]) {
    for (let i = 0; i < sequence.length; i++) {
      for (let j = 0; j < want.length; j++) {
        let len = 0;
        while (len + j < want.length && sequence[i + len]?.word === want[j + len]) len++;
        if (len < 2 && len !== want.length) continue;
        const { start } = sequence[i], { end } = sequence[i + len - 1];
        if (start === end) continue;
        const span = `${start}:${end}`, key = want.slice(j, j + len).join(' ');
        if (!normalized.has(key)) normalized.set(key, new Set());
        normalized.get(key).add(span);
        if (len < longest) continue;
        const phrase = shown.slice(start, end), needle = phrase.toLowerCase();
        const first = narration.indexOf(needle);
        if (first < 0 || narration.indexOf(needle, first + 1) >= 0) continue;
        if (len > longest) { matches.clear(); longest = len; }
        if (!matches.has(span)) matches.set(span, { phrase, keys: new Set() });
        matches.get(span).keys.add(key);
      }
    }
  }
  if (matches.size !== 1) return null;
  const [{ phrase, keys }] = matches.values();
  return [...keys].every((key) => normalized.get(key).size === 1) ? phrase : null;
}

export function recoverBoardCues(board, bi, { invalidTargetsOnly = false } = {}) {
  const changes = [];
  if (!Array.isArray(board?.beats) || !board.beats.some((beat) => Array.isArray(beat?.cues) && beat.cues.length)) return changes;
  const ids = invalidTargetsOnly ? null : cueTargetIndex(board);
  for (const [ki, beat] of board.beats.entries()) {
    if (typeof beat?.say !== 'string' || !Array.isArray(beat.cues)) continue;
    const shown = shownText(beat.say);
    const removed = new Set();
    for (const [ci, cue] of beat.cues.entries()) {
      if (!cue || !Object.hasOwn(CUES, cue.do) || (invalidTargetsOnly && typeof cue.target === 'string')) continue;
      const path = `boards[${bi}].beats[${ki}].cues[${ci}] (${cue.do} ${cue.target ?? ''})`;
      const record = (action, from, to) => changes.push({ action, path, from, ...(to !== undefined && { to }) });
      const target = typeof cue.target === 'string' ? recoverTarget(ids, cue.target, cue.do) : null;
      if (target === null) {
        if (board.role === 'answer' && cue.do === 'answer') continue;
        record('removed', cue.target);
        removed.add(ci);
        continue;
      }
      if (target !== cue.target) { record('retargeted', cue.target, target); cue.target = target; }
      if (typeof cue.at === 'string' && cue.at && !shown.toLowerCase().includes(cue.at.toLowerCase())) {
        const at = recoverTiming(cue.at, beat.say, shown);
        if (at) { record('retimed', cue.at, at); cue.at = at; }
        else { record('cleared', cue.at); delete cue.at; }
      }
    }
    if (removed.size) beat.cues = beat.cues.filter((_, i) => !removed.has(i));
  }
  return changes;
}
