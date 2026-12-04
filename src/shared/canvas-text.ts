// Free text on a graph's canvas layer: a drawing of kind `text`, filed under a graph scope like a
// stroke. It is written at a font `size` in its box, both in the scope's own units. The box is
// stored rather than measured, so bounds, hit-testing and moves never measure text: the editor
// re-measures it only when the words or the wrap width change.
//
// A text either sizes its box to its lines, or — once given a width (`wrap`) — wraps its words to
// that width and grows downward. Scaling a text evenly scales its size with its box; stretching it
// sideways gives it a width to wrap to and keeps its size.

import { colorField, type Drawing } from './canvas-layer.js';
import { drawingBoxOf, isFiniteNumber, storedDrawingBox } from './drawing-geometry.js';
import type { Rect } from './flow-format.js';
import { readStyle, storedStyle, type StyleSchema } from './style-schema.js';

export const TEXT_KIND = 'text';
// In the scope's own units, as stroke widths are, so text written inside a scaled-down frame
// shrinks with everything else in it.
export const DEFAULT_TEXT_FONT_SIZE = 20;
// A line's height as a multiple of the font size.
export const TEXT_LINE_HEIGHT_RATIO = 1.25;
// A size multiplies into the height of every line, so it is stored finer than a coordinate: to a
// hundredth, which keeps even a text shrunk to almost nothing in proportion with its box.
const SIZE_PRECISION = 100;

// What of a text is a look, to be picked: its size and wrap are layout, settled by resizing it.
export interface TextStyle {
  // A colour slot or `#rrggbb`; null draws in the theme's ink.
  color: string | null;
}

export const DEFAULT_TEXT_STYLE: TextStyle = { color: null };

export const TEXT_STYLE: StyleSchema<TextStyle> = {
  color: colorField({ code: 'invalid-text-color', called: 'colour', drawnInstead: 'the text is drawn in the default ink' }),
};

export interface TextDrawing extends TextStyle {
  kind: typeof TEXT_KIND;
  id: string;
  graph: string | null;
  text: string;
  box: Rect;
  size: number;
  // Wraps its words to the box's width; otherwise its lines are its own and the box fits them.
  wrap: boolean;
}

// Null for anything that is not drawable text. A bad colour only costs the text its colour; an
// empty text or a bad box leaves nothing to draw. A text written without a size — as the first
// editor wrote them — is as large as its box holds its lines.
export function textDrawingOf(drawing: Drawing): TextDrawing | null {
  if (drawing.kind !== TEXT_KIND || typeof drawing.id !== 'string' || drawing.id === '') return null;
  if (drawing.graph !== undefined && typeof drawing.graph !== 'string') return null;
  if (!isDrawableText(drawing.text)) return null;
  const box = drawingBoxOf(drawing.box);
  if (!box) return null;
  return {
    kind: TEXT_KIND,
    id: drawing.id,
    graph: drawing.graph ?? null,
    ...readStyle(TEXT_STYLE, drawing, DEFAULT_TEXT_STYLE),
    text: drawing.text,
    box,
    size: isTextSize(drawing.size) ? drawing.size : box.h / (textLinesOf(drawing.text).length * TEXT_LINE_HEIGHT_RATIO),
    wrap: drawing.wrap === true,
  };
}

export function isDrawableText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function isTextSize(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

// What a text's layout is stored as. `wrap` is written only when set, as other defaults are not.
export function storedTextLayout(text: Pick<TextDrawing, 'box' | 'size' | 'wrap'>): Record<string, unknown> {
  const stored: Record<string, unknown> = { box: storedDrawingBox(text.box), size: Math.round(text.size * SIZE_PRECISION) / SIZE_PRECISION };
  if (text.wrap) stored.wrap = true;
  return stored;
}

export function textDrawingRecord(text: TextDrawing): Drawing {
  const drawing: Drawing = { id: text.id, kind: TEXT_KIND };
  if (text.graph != null) drawing.graph = text.graph;
  return { ...drawing, ...storedStyle(TEXT_STYLE, text, DEFAULT_TEXT_STYLE), text: text.text, ...storedTextLayout(text) };
}

export function textLinesOf(text: string): string[] {
  return text.split('\n');
}
