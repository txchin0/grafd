// What the pen's style rows offer and show, worked out apart from the page so it can be tested:
// which fields of a drawing's look there is anything to choose for, and what each row shows as
// chosen. The rows set the pen every time. They also restyle the selected drawings, unless the
// pen or the arrow tool is in hand — then the drawings still selected from before are not what a
// pick is for, and they are left out of both answers.

import {
  DRAWING_STYLE_FIELDS,
  STROKE_KIND,
  drawingStyleFieldsOf,
  type CanvasDrawing,
  type DrawingStyle,
  type DrawingStyleField,
} from '../shared/canvas-drawings.js';
import { ARROW_KIND } from '../shared/canvas-arrow.js';
import { TEXT_KIND } from '../shared/canvas-text.js';
import type { Tool } from './canvas/canvas-view.js';
import { DEFAULT_DRAWING_COLORS } from './canvas/default-colors.js';
import type { CanvasColorField } from './theme.js';

// The kind of drawing each tool makes, whose look the rows then choose; null for a tool that
// makes no drawing. A tool added to the canvas does not compile until it says which.
const DRAWN_WITH: Record<Tool, CanvasDrawing['kind'] | null> = {
  select: null,
  node: null,
  context: null,
  draw: STROKE_KIND,
  text: TEXT_KIND,
  arrow: ARROW_KIND,
};

// The pen and the arrow tool lay ink over whatever is under them, so they pick nothing up.
export function isInkingTool(tool: Tool): boolean {
  return tool === 'draw' || tool === 'arrow';
}

// The selected drawings a pick restyles as well as setting the pen.
export function drawingsAPickRestyles(tool: Tool, selected: readonly CanvasDrawing[]): readonly CanvasDrawing[] {
  return isInkingTool(tool) ? [] : selected;
}

// Every field there is something to choose for: those of what the tool in hand draws, and those
// of the drawings a pick would restyle. A row for anything else would do nothing.
export function styleFieldsOffered(tool: Tool, selected: readonly CanvasDrawing[]): Set<DrawingStyleField> {
  const drawnWithTool = DRAWN_WITH[tool];
  const kinds = [...(drawnWithTool ? [drawnWithTool] : []), ...drawingsAPickRestyles(tool, selected).map((drawing) => drawing.kind)];
  return new Set(kinds.flatMap(drawingStyleFieldsOf));
}

// The theme's colour the default swatch stands for: that of the first drawing a pick would restyle,
// as the rows show how that one is drawn, and otherwise that of what the tool in hand draws.
export function defaultColorShown(tool: Tool, selected: readonly CanvasDrawing[]): CanvasColorField {
  const restyled = drawingsAPickRestyles(tool, selected).find((drawing) => drawingStyleFieldsOf(drawing.kind).includes('color'));
  return DEFAULT_DRAWING_COLORS[restyled?.kind ?? DRAWN_WITH[tool] ?? STROKE_KIND];
}

// What each row shows as chosen: how the first drawing a pick would restyle is drawn, for each
// field one has, so the rows describe what is selected — and the pen's own style for the rest.
export function styleShown(pen: DrawingStyle, tool: Tool, selected: readonly CanvasDrawing[]): DrawingStyle {
  const restyled = drawingsAPickRestyles(tool, selected);
  const shown: DrawingStyle = { ...pen };
  for (const field of DRAWING_STYLE_FIELDS) {
    const first = restyled.find((drawing) => drawingStyleFieldsOf(drawing.kind).includes(field));
    if (first) Object.assign(shown, { [field]: (first as Partial<DrawingStyle>)[field] });
  }
  return shown;
}
