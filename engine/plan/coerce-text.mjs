import { fullSchema } from './schema.mjs';

const { definitions, properties } = fullSchema();

export function coerceBoardText(board) {
  const fixes = [];
  function visit(value, schema, path) {
    if (!schema) return value;
    if (value && typeof value === 'object' && value.type === 'code') return value; // code is shown as written
    if (schema.anyOf && value && typeof value === 'object' &&
        typeof value.type === 'string' && Object.hasOwn(definitions, value.type)) {
      schema = definitions[value.type];
    }
    if (schema.type === 'string' && typeof value === 'number' && Number.isFinite(value)) {
      fixes.push(`${path}: converted number to string`);
      return Object.is(value, -0) ? '-0' : String(value);
    }
    if (typeof value === 'string' && /&nbsp;|\u00a0/.test(value)) {
      fixes.push(`${path}: non-breaking spaces made plain`);
      return value.replace(/&nbsp;|\u00a0/g, ' ');
    }
    if (Array.isArray(value) && schema.items) {
      value.forEach((item, i) => {
        value[i] = visit(item, Array.isArray(schema.items) ? schema.items[i] : schema.items, `${path}[${i}]`);
      });
    } else if (value && typeof value === 'object' && schema.properties) {
      for (const key of Object.keys(value)) if (Object.hasOwn(schema.properties, key)) {
        value[key] = visit(value[key], schema.properties[key], `${path}.${key}`);
      }
    }
    return value;
  }
  visit(board, properties.boards.items, 'board');
  return fixes;
}
