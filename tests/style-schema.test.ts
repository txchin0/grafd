// Every look on the canvas layer is one schema (shared/style-schema.ts), and the reader, the writer
// and the linter are all derived from it. These hold every schema, field by field, to the rules a
// look promises — so a field added to any of them is held to them without a test of its own.

import { describe, expect, it } from 'vitest';
import { DEFAULT_ARROW_STYLE, ARROW_STYLE } from '../src/shared/canvas-arrow.js';
import { DEFAULT_STROKE_STYLE, STROKE_STYLE } from '../src/shared/canvas-drawings.js';
import { EDGE_STYLE, defaultEdgeStyle } from '../src/shared/canvas-edge-style.js';
import { DEFAULT_NODE_STYLE, NODE_STYLE } from '../src/shared/canvas-layer.js';
import { REGION_STYLE, defaultRegionStyle } from '../src/shared/canvas-region-style.js';
import { DEFAULT_TEXT_STYLE, TEXT_STYLE } from '../src/shared/canvas-text.js';
import {
  readStyle,
  refusedStyleFields,
  storedStyle,
  styleFieldsOf,
  withStylePatched,
  type StoredFields,
  type StyleSchema,
} from '../src/shared/style-schema.js';

interface Look {
  schema: StyleSchema<Record<string, unknown>>;
  defaults: Record<string, unknown>;
  // For each field, a value that is not its default.
  picks: Record<string, unknown>;
}

function look<Style>(schema: StyleSchema<Style>, defaults: Style, picks: { [Field in keyof Style]: NonNullable<Style[Field]> }): Look {
  return { schema: schema as unknown as Look['schema'], defaults: defaults as Look['defaults'], picks };
}

const LOOKS: Record<string, Look> = {
  'a node': look(NODE_STYLE, DEFAULT_NODE_STYLE, { shape: 'diamond', textSize: 'large' }),
  'a flow edge': look(EDGE_STYLE, defaultEdgeStyle('flow'), {
    color: 'blue', line: 'dotted', startHead: 'dot', endHead: 'bar', bend: { along: 0.25, across: -0.5 }, startAngle: 90, endAngle: 270,
  }),
  'an error edge': look(EDGE_STYLE, defaultEdgeStyle('error'), {
    color: '#12ab9f', line: 'solid', startHead: 'triangle', endHead: 'none', bend: { along: 0.5, across: 0.125 }, startAngle: 45, endAngle: 180,
  }),
  'a region': look(REGION_STYLE, defaultRegionStyle(), { color: 'green', fillColor: 'yellow', fill: 'dots' }),
  'a stroke': look(STROKE_STYLE, DEFAULT_STROKE_STYLE, { color: 'orange', width: 'thin' }),
  'a text': look(TEXT_STYLE, DEFAULT_TEXT_STYLE, { color: 'purple' }),
  'an arrow': look(ARROW_STYLE, DEFAULT_ARROW_STYLE, { color: 'red', width: 'thick', line: 'dashed', startHead: 'diamond', endHead: 'triangle' }),
};

// Nothing any field can be: not a name, a colour, a number or a pair.
const NOT_A_VALUE = { nonsense: true };
const UNKNOWN_FIELD = 'writtenByALaterEditor';

describe.each(Object.entries(LOOKS))('the look of %s', (_name, { schema, defaults, picks }) => {
  const fields = styleFieldsOf(schema);

  it('has a default, and a pick that differs from it, for every field', () => {
    expect(Object.keys(defaults).sort()).toEqual([...fields].sort());
    expect(Object.keys(picks).sort()).toEqual([...fields].sort());
    for (const field of fields) expect(picks[field], field).not.toEqual(defaults[field]);
  });

  it('reads as its defaults where nothing is stored', () => {
    expect(readStyle(schema, undefined, defaults)).toEqual(defaults);
    expect(readStyle(schema, {}, defaults)).toEqual(defaults);
  });

  it('never writes a default', () => {
    expect(storedStyle(schema, defaults, defaults)).toEqual({});
  });

  it.each(fields)('reads %s back as it was picked', (field) => {
    const stored = withStylePatched(schema, {}, { [field]: picks[field] }, defaults);
    expect(Object.keys(stored)).toEqual([field]);
    expect(readStyle(schema, stored, defaults)).toEqual({ ...defaults, [field]: picks[field] });
    expect(refusedStyleFields(schema, stored)).toEqual([]);
  });

  it.each(fields)('drops %s when it is set back to its default, by value or by null', (field) => {
    const stored = withStylePatched(schema, {}, { [field]: picks[field] }, defaults);
    expect(withStylePatched(schema, stored, { [field]: defaults[field] }, defaults)).toEqual({});
    expect(withStylePatched(schema, stored, { [field]: null }, defaults)).toEqual({});
  });

  it.each(fields)('draws %s as its default, and says so, when what is stored is not one', (field) => {
    const stored: StoredFields = { [field]: NOT_A_VALUE };
    expect(readStyle(schema, stored, defaults)).toEqual(defaults);
    const refused = refusedStyleFields(schema, stored);
    expect(refused.map((refusal) => refusal.field)).toEqual([field]);
    expect(refused[0].code).not.toBe('');
    expect(refused[0].message).toContain(JSON.stringify(NOT_A_VALUE));
  });

  it('keeps a field it does not know through a pick, and says nothing of it', () => {
    const [field] = fields;
    const stored = withStylePatched(schema, { [UNKNOWN_FIELD]: 7 }, { [field]: picks[field] }, defaults);
    expect(stored[UNKNOWN_FIELD]).toBe(7);
    expect(refusedStyleFields(schema, stored)).toEqual([]);
    expect(withStylePatched(schema, stored, { [field]: null }, defaults)).toEqual({ [UNKNOWN_FIELD]: 7 });
  });
});
