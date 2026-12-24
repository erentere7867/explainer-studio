// Incremental reader for model output that should be JSON Lines (one object per line).
//
// It survives what models actually write: a garbled but complete line is repaired; a line cut short is dropped and
// never swallows the records after it; the known "list left open before the next key" slip is closed; an object
// pretty-printed over several lines is read whole; and a whole answer written as one {"…","boards":[…]} object still
// streams its items one by one. Every newline resets the character scanner, so one bad record cannot desynchronise
// the rest of the stream.
import { jsonrepair } from 'jsonrepair';

/** A list left open before the next key, closed; null when that is not what is wrong. */
function closeLists(s) {
  const stack = [];
  let out = '', changed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
      if (stack.at(-1) === '[' && /^\s*:/.test(s.slice(j + 1))) {
        const k = out.search(/,\s*$/);
        if (k < 0) return null;
        out = `${out.slice(0, k)}]${out.slice(k)}`; stack.pop(); changed = true;
      }
      out += s.slice(i, j + 1); i = j; continue;
    }
    if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') { stack.pop(); if (!stack.length && changed && /^[\s\]}]*$/.test(s.slice(i + 1))) return out + c; }
    out += c;
  }
  return changed ? out : null;
}

/** Net bracket depth of `text` outside strings (> 0: it opens more than it closes). */
function depthOf(text) {
  let d = 0, str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; } else if (c === '"') str = true;
    else if (c === '{' || c === '[') d++; else if (c === '}' || c === ']') d--;
  }
  return d;
}

/** Parses one complete record. Garbled-but-balanced text is repaired; text that was cut short is not completed. */
function parseRecord(text) {
  try { return JSON.parse(text); } catch {}
  const closed = closeLists(text);
  if (closed) try { return JSON.parse(closed); } catch {}
  if (depthOf(text) !== 0) return undefined;
  try { return JSON.parse(jsonrepair(text)); } catch { return undefined; }
}

/**
 * @param {object} o
 * @param {(value: object, info: {streamed?: boolean}) => any[]} o.onObject  called for every record; returns events
 * @param {(why: string) => void} [o.onSkip]
 * @param {string} [o.arrayKey]  the key whose array items stream one by one inside a one-line object ("a|b": either)
 */
export function jsonLines({ onObject, onSkip = () => {}, arrayKey = 'boards' }) {
  const arrayOpen = new RegExp(`,?\\s*"(?:${arrayKey})"\\s*:\\s*\\[$`), isArrayKey = new RegExp(`^(?:${arrayKey})$`);
  let line = '', held = null, sc = fresh(), received = 0, safeEnd = 0;
  // A broken record given up because a new one began. It is kept, repaired, unless the next record turns out to be
  // the model writing the same thing again (same role and title).
  let salvaged = null;

  function fresh() { return { depth: 0, str: false, esc: false, start: -1, inArray: false, streamed: false }; }

  const deliver = (value, info) => (value && typeof value === 'object' && !Array.isArray(value) ? onObject(value, info) || [] : []);
  const emit = (value, info = {}) => {
    const before = salvaged ? flushSalvaged(value) : [];
    return [...before, ...deliver(value, info)];
  };
  function flushSalvaged(next) {
    const s = salvaged;
    salvaged = null;
    if (next && s.role && next.role === s.role && next.title === s.title) { onSkip(`a broken record written again was replaced: ${s.role} "${s.title}"`); return []; }
    onSkip(`a broken record was repaired: ${s.role || 'header'}${s.title ? ` "${s.title}"` : ''}`);
    return deliver(s, { salvaged: true });
  }
  function giveUp(text) {
    const t = text.trimEnd();
    let value;
    if (/[}\]]$/.test(t)) try { value = JSON.parse(jsonrepair(t)); } catch {}
    if (value && typeof value === 'object' && !Array.isArray(value) && (value.role ? Array.isArray(value.beats) && value.beats.length : false)) {
      const before = salvaged ? flushSalvaged(null) : [];
      salvaged = value;
      return before;
    }
    onSkip(`an incomplete record was skipped: ${t.slice(0, 80)}`);
    return [];
  }
  const unpack = (value) => {
    if (Array.isArray(value)) return value.flatMap((x) => emit(x, { whole: true }));
    const key = value && typeof value === 'object' && Object.keys(value).find((k) => isArrayKey.test(k) && Array.isArray(value[k]));
    if (!key) return emit(value);
    const { [key]: items, ...head } = value;
    return [...emit(head, { whole: true }), ...items.flatMap((x) => emit(x, { whole: true }))];
  };
  const record = (text) => {
    const value = parseRecord(text);
    if (value === undefined) { onSkip(`a record that is not JSON was skipped: ${text.slice(0, 80)}`); return []; }
    return unpack(value);
  };

  // One character of the current line: tracks depth and streams the items of a one-line {"…","boards":[…]} object.
  function step(ch) {
    if (sc.str) { if (sc.esc) sc.esc = false; else if (ch === '\\') sc.esc = true; else if (ch === '"') sc.str = false; return []; }
    if (ch === '"') { sc.str = true; return []; }
    if (ch === '{' || ch === '[') {
      sc.depth++;
      if (sc.inArray && sc.depth === 3 && ch === '{') sc.start = line.length - 1;
      if (ch === '[' && sc.depth === 2 && !sc.streamed && held === null && /^\s*\{/.test(line) && arrayOpen.test(line)) {
        const head = parseRecord(`${line.replace(arrayOpen, '')}}`);
        if (head && typeof head === 'object' && !head.role) { sc.inArray = sc.streamed = true; return emit(head, { streamed: true }); }
      }
    } else if (ch === '}' || ch === ']') {
      sc.depth--;
      if (sc.inArray && ch === '}' && sc.depth === 2 && sc.start >= 0) { const text = line.slice(sc.start); sc.start = -1; return record(text); }
      if (sc.inArray && ch === ']' && sc.depth === 1) sc.inArray = false;
    }
    return [];
  }

  // A whole physical line.
  function push(raw) {
    const text = raw.replace(/\r$/, ''), t = text.trim();
    if (!t || /^```/.test(t)) return [];
    const before = [];
    if (held !== null) {
      // A new record starts here when this line opens an object that the held text cannot continue into.
      if (t.startsWith('{') && !/[[:,]$/.test(held.trimEnd())) { before.push(...giveUp(held)); held = null; }
      else {
        held += `\n${text}`;
        if (depthOf(held) > 0) return [];
        const whole = held; held = null;
        return record(whole);
      }
    }
    if (depthOf(t) > 0) {
      const closed = closeLists(t);
      if (closed) { try { return [...before, ...unpack(JSON.parse(closed))]; } catch {} }
      held = text;
      return before;
    }
    return [...before, ...record(t)];
  }

  let open = false;
  function endLine() {
    const text = line, streamed = sc.streamed;
    open = streamed && sc.depth > 0;
    line = ''; sc = fresh();
    const events = streamed ? [] : push(text);
    if (held === null && !open) safeEnd = received;
    return events;
  }

  return {
    push,
    pushDelta(chunk) {
      const events = [];
      for (const ch of chunk) {
        received++;
        if (ch === '\n') { events.push(...endLine()); continue; }
        line += ch;
        events.push(...step(ch));
      }
      return events;
    },
    /** Flushes the last line. `cut` is true when the text ended inside a record that could not be read. */
    end() {
      const events = line.trim() ? endLine() : [];
      let cut = open;
      if (open) onSkip('the answer ended inside its list of records');
      if (held !== null) {
        const closed = closeLists(held);
        let value;
        if (closed) try { value = JSON.parse(closed); } catch {}
        if (value) events.push(...unpack(value));
        else { onSkip('the answer ended inside a record'); cut = true; }
        held = null;
      }
      if (salvaged) events.push(...flushSalvaged(null));
      if (cut) received = safeEnd; // a continuation resumes at safeEnd, so offsets stay those of prefix + continuation
      else safeEnd = received;
      open = false;
      return { events, cut };
    },
    /** Characters of the streamed text that ended in complete lines: a continuation can resume exactly here. */
    get safeEnd() { return safeEnd; },
  };
}
