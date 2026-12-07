import Ajv from 'ajv';
import { fullSchema } from './schema.mjs';
import { objectAt } from './normalize.mjs';
import { validateBoard } from './validate.mjs';

const ajv = new Ajv({ strict: false });
const { definitions, properties } = fullSchema();
const boardSchema = properties.boards.items;
const beatSchema = boardSchema.properties.beats.items;
const cueSchema = beatSchema.properties.cues.items;
const checkers = new WeakMap();
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(value, schema) {
  if (!checkers.has(schema)) checkers.set(schema, ajv.compile(schema));
  const validate = checkers.get(schema);
  return validate(value) ? null : validate.errors[0];
}

function cleanFields(value, schema, path, warn) {
  if (!schema) return value;
  if (schema.type === 'string' && typeof value === 'number' && Number.isFinite(value)) {
    warn(path, 'converted number to string');
    return String(value);
  }
  if (Array.isArray(value) && schema.items) {
    const tuple = Array.isArray(schema.items);
    value.forEach((item, i) => {
      value[i] = cleanFields(item, tuple ? schema.items[i] : schema.items, `${path}[${i}]`, warn);
    });
  } else if (object(value) && schema.properties) {
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(schema.properties, key)) value[key] = cleanFields(value[key], schema.properties[key], `${path}.${key}`, warn);
      else if (schema.additionalProperties === false) {
        delete value[key];
        warn(`${path}.${key}`, 'removed unknown field');
      }
    }
  }
  return value;
}

function cleanRecord(value, schema, path, warn, separate = {}) {
  if (!object(value)) { warn(path, 'removed non-object'); return false; }
  for (const key of Object.keys(value)) {
    const at = `${path}.${key}`;
    if (!Object.hasOwn(schema.properties, key)) {
      delete value[key];
      warn(at, 'removed unknown field');
    } else if (Object.hasOwn(separate, key)) {
      if (!Array.isArray(value[key])) {
        delete value[key];
        warn(at, 'removed non-array field');
      } else value[key] = value[key].filter((item, i) => separate[key](item, `${at}[${i}]`));
    } else {
      value[key] = cleanFields(value[key], schema.properties[key], at, warn);
      const error = check(value[key], schema.properties[key]);
      if (!error) continue;
      if (schema.required?.includes(key)) { warn(at, `invalid required field: ${error.message}`); return false; }
      delete value[key];
      warn(at, `removed invalid field: ${error.message}`);
    }
  }
  const missing = schema.required?.find((key) => !Object.hasOwn(value, key));
  if (missing) { warn(path, `missing required field "${missing}"`); return false; }
  return true;
}

function cleanBlock(block, path, warn) {
  const schema = object(block) && Object.hasOwn(definitions, block.type) && definitions[block.type];
  if (!schema) { warn(path, 'removed invalid display block'); return false; }
  if (block.type === 'figure' && Array.isArray(block.items)) {
    block.items = block.items.filter((item, i) => {
      const at = `${path}.items[${i}]`;
      if (!object(item) || !schema.properties.items.items.anyOf.some(s => s.properties.type.const === item.type)) {
        warn(at, 'removed invalid figure component');
        return false;
      }
      for (const key of ['side', 'at']) if (Object.hasOwn(item, key)) {
        delete item[key];
        warn(`${at}.${key}`, 'removed timing or placement from figure component');
      }
      return cleanBlock(item, at, warn);
    });
  }
  cleanFields(block, schema, path, warn);
  const error = check(block, schema);
  if (error) warn(path, `removed ${block.type} block: ${error.instancePath} ${error.message}`.replace(':  ', ': '));
  return !error;
}

/** Keep only renderable parts of a writer board; never substitute one authored value for another. */
export function sanitizeBoard(plan, bi, ctx, { warn = () => {}, reportBoard = validateBoard } = {}) {
  const path = `boards[${bi}]`;
  const board = plan.boards[bi];
  const record = (schema) => (value, at) => cleanRecord(value, schema, at, warn);
  const cleanCue = (cue, at) => {
    if (!cleanRecord(cue, cueSchema, at, warn)) return false;
    if (/^[\w-]+(?:\.[\w-]+)?$/.test(cue.target)) return true;
    warn(at, 'removed cue with an invalid target path');
    return false;
  };
  const cleanBeat = (beat, at) => cleanRecord(beat, beatSchema, at, warn, {
    show: (block, p) => cleanBlock(block, p, warn),
    cues: cleanCue,
  });
  const shaped = cleanRecord(board, boardSchema, path, warn, {
    beats: cleanBeat,
    derived: record(boardSchema.properties.derived.items),
  });
  const hasContent = () => board.beats?.some((beat) => beat.say.trim()) && board.beats.some((beat) => beat.show?.length);
  if (!shaped || !hasContent()) return { errors: [{ path, message: 'no renderable board remains' }], warnings: [] };
  for (;;) {
    const report = reportBoard(plan, bi, ctx);
    if (!report.errors.length) return report;
    const error = report.errors[0];
    const field = error.path.replace(/ \([^)]*\)/g, '').replace(/ (show\[|narration$)/, '.$1');
    const item = /^(.*\.(?:show|items|cues|derived|beats))\[(\d+)\]/;
    const location = [...field.matchAll(/\.(?:show|items|cues|derived|beats)\[\d+\]/g)].at(-1);
    const at = location ? field.slice(0, location.index + location[0].length) : '';
    const match = item.exec(at);
    const owner = match && objectAt(plan, match[1]);
    const index = match && Number(match[2]);
    if (!Array.isArray(owner) || index >= owner.length) return report;
    if (error.code === 'AT_NOT_IN_SAY' && Object.hasOwn(owner[index], 'at')) {
      delete owner[index].at;
      warn(`${at}.at`, 'removed timing that does not match the narration');
      continue;
    }
    owner.splice(index, 1);
    warn(at, `removed invalid entry: ${error.message}`);
    for (const [ki, beat] of board.beats.entries()) {
      beat.show = beat.show?.filter((block, si) => {
        if (block.type !== 'figure' || block.items.length >= 2) return true;
        warn(`${path}.beats[${ki}].show[${si}]`, 'removed figure with fewer than two valid components');
        return false;
      });
      if (beat.show === undefined) delete beat.show;
    }
    if (!hasContent()) return { ...report, errors: [{ path, message: 'no renderable board remains' }] };
  }
}
