// How a look is described: one row per field of it, and from the rows everything that handles the
// field — reading it out of a canvas layer, writing a pick back, and what the linter says of a
// value it cannot be. A field added to a kind of thing's look is one row in that kind's schema; the
// reader, the writer and the linter take it from there, so none of them names a field itself.
//
// Two rules hold for every look, and live here rather than in each schema. A default is never
// written: an entry holds only what differs from how the thing would be drawn anyway. And a stored
// value the field cannot be costs only that field, which is drawn as its default.

export interface StyleFieldRefusal {
  code: string;
  // `written` is the refused value as the layer's JSON spells it.
  message(written: string): string;
}

export interface StyleField<Value> {
  // The value a stored field says, or null when what is stored is not one this field can be.
  read(raw: unknown): Value | null;
  // How a value is written, where that is not the value as it is.
  stored?(value: Value): unknown;
  // What the linter tells whoever wrote a value `read` refuses.
  refusal: StyleFieldRefusal;
}

// A whole look's fields. `Style` holds every field resolved, null where a field's default is the
// theme's own choice.
export type StyleSchema<Style> = { readonly [Field in keyof Style]-?: StyleField<NonNullable<Style[Field]>> };

// Some of a look's fields: what a kind of thing has of a look it shares with other kinds.
export type PartialStyleSchema<Style> = { readonly [Field in keyof Style]?: StyleField<NonNullable<Style[Field]>> };

// A field set to null returns it to its default; a field left out is untouched.
export type StylePatch<Style> = { [Field in keyof Style]?: Style[Field] | null };

// The fields of one layer entry, or of one drawing: known or not, they are kept as read.
export type StoredFields = Record<string, unknown>;

export interface RefusedStyleField {
  field: string;
  code: string;
  message: string;
}

export function styleFieldsOf<Style>(schema: PartialStyleSchema<Style>): (keyof Style & string)[] {
  return Object.keys(schema) as (keyof Style & string)[];
}

// Every field resolved: what is stored where that is something the field can be, the default
// everywhere else.
export function readStyle<Style>(schema: StyleSchema<Style>, stored: StoredFields | undefined, defaults: Style): Style {
  const style = { ...defaults };
  if (!stored) return style;
  for (const field of styleFieldsOf(schema)) {
    const said = schema[field].read(stored[field]);
    if (said != null) style[field] = said as Style[typeof field];
  }
  return style;
}

// The stored fields with a patch applied to those of them the schema has; a patched field the
// schema lacks is not this kind of thing's to take, and is left out.
export function withStylePatched<Style>(
  schema: PartialStyleSchema<Style>,
  stored: StoredFields,
  patch: StylePatch<Style>,
  defaults: Partial<Style>,
): StoredFields {
  const patched = { ...stored };
  for (const field of styleFieldsOf(schema)) {
    const picked = patch[field];
    if (picked === undefined) continue;
    if (picked === null || picked === defaults[field]) delete patched[field];
    else patched[field] = storedValueOf(schema[field]!, picked as NonNullable<Style[typeof field]>);
  }
  return patched;
}

// A whole style as it is stored: the fields that differ from their defaults, in the schema's order.
export function storedStyle<Style>(schema: StyleSchema<Style>, style: Style, defaults: Style): StoredFields {
  return withStylePatched(schema, {}, style, defaults);
}

function storedValueOf<Value>(field: StyleField<Value>, value: Value): unknown {
  return field.stored ? field.stored(value) : value;
}

// The fields stored as something they cannot be, each with what the linter says of it.
export function refusedStyleFields<Style>(schema: PartialStyleSchema<Style>, stored: StoredFields): RefusedStyleField[] {
  return styleFieldsOf(schema).flatMap((field) => {
    const raw = stored[field];
    const { read, refusal } = schema[field]!;
    if (raw === undefined || read(raw) != null) return [];
    return [{ field, code: refusal.code, message: refusal.message(JSON.stringify(raw)) }];
  });
}

export interface ChoiceWording {
  code: string;
  // What the field is called in a sentence: "shape", "start head".
  called: string;
  // What is drawn in place of an unknown choice: "the node is drawn as a rectangle".
  drawnInstead: string;
  // What the list of choices is headed: "Shapes".
  choicesCalled: string;
}

// A field that is one of a fixed list of names.
export function choiceField<Choice extends string>(choices: readonly Choice[], wording: ChoiceWording): StyleField<Choice> {
  return {
    read: (raw) => ((choices as readonly unknown[]).includes(raw) ? (raw as Choice) : null),
    refusal: {
      code: wording.code,
      message: (written) => `Unknown ${wording.called} ${written}; ${wording.drawnInstead}. ${wording.choicesCalled}: ${choices.join(', ')}.`,
    },
  };
}
