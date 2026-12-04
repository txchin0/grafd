// Free drawings on a graph's canvas layer. Each drawing is filed under the graph scope it was
// drawn in — `graph` names the `graph:` block, and is absent for the file body — and its geometry
// is in that scope's own `pos` coordinates, so it is drawn wherever the scope is: dived into, or
// unfolded inside a frame. `followIdentityChanges` (canvas-layer.ts) keeps `graph` in step with
// block renames and removals.
//
// This editor draws four kinds: a freehand stroke (its geometry is `points`), free text (its
// geometry is a `box`, canvas-text.ts), an image (also a `box`, canvas-image.ts) and a free arrow
// (two `points`, canvas-arrow.ts). Drawings of
// other kinds, and fields this editor does not know, are kept verbatim and simply not drawn.
//
// Whatever depends on the kind switches over every kind and ends in `unknownDrawingKind`, so a
// kind added to `CanvasDrawing` fails to compile wherever it has not been given its own answer.

import { colorField, type CanvasLayer, type Drawing } from './canvas-layer.js';
import { groupsForCopies, pruneGroups, type Group } from './canvas-groups.js';
import {
  choiceField,
  readStyle,
  refusedStyleFields,
  storedStyle,
  styleFieldsOf,
  withStylePatched,
  type PartialStyleSchema,
  type RefusedStyleField,
  type StyleSchema,
} from './style-schema.js';
import {
  DEFAULT_TEXT_STYLE,
  TEXT_KIND,
  TEXT_STYLE,
  storedTextLayout,
  textDrawingOf,
  textDrawingRecord,
  type TextDrawing,
} from './canvas-text.js';
import { IMAGE_KIND, imageDrawingOf, imageDrawingRecord, type ImageDrawing } from './canvas-image.js';
import {
  ARROWHEAD_REACH,
  ARROW_KIND,
  ARROW_STYLE,
  DEFAULT_ARROW_END_HEAD,
  DEFAULT_ARROW_LINE,
  DEFAULT_ARROW_START_HEAD,
  DEFAULT_ARROW_STYLE,
  arrowDrawingOf,
  arrowDrawingRecord,
  arrowPointsOf,
  storedArrowPoints,
  withArrowEnd,
  type ArrowDrawing,
} from './canvas-arrow.js';
import type { Arrowhead, EdgeEnd, LineStyle } from './canvas-edge-style.js';
import {
  applyDrawingTransform,
  isFiniteNumber,
  storedDrawingBox,
  isStretch,
  roundCoordinate,
  transformedRect,
  translationBy,
  type DrawingPoint,
  type DrawingTransform,
} from './drawing-geometry.js';
import { newUuid, type Rect } from './flow-format.js';

export const STROKE_KIND = 'stroke';
export const STROKE_WIDTHS = ['thin', 'medium', 'thick'] as const;
export type StrokeWidth = (typeof STROKE_WIDTHS)[number];
export const DEFAULT_STROKE_WIDTH: StrokeWidth = 'medium';

// In the scope's own units, so a stroke inside a scaled-down frame thins with everything else.
export const STROKE_LINE_WIDTHS: Record<StrokeWidth, number> = { thin: 1.5, medium: 3, thick: 6 };

export interface StrokeStyle {
  // A colour slot or `#rrggbb`; null draws in the theme's ink.
  color: string | null;
  width: StrokeWidth;
}

export interface Stroke extends StrokeStyle {
  kind: typeof STROKE_KIND;
  id: string;
  graph: string | null;
  points: DrawingPoint[];
}

export const DEFAULT_STROKE_STYLE: StrokeStyle = { color: null, width: DEFAULT_STROKE_WIDTH };

export const STROKE_STYLE: StyleSchema<StrokeStyle> = {
  color: colorField({ code: 'invalid-stroke-color', called: 'colour', drawnInstead: 'the stroke is drawn in the default ink' }),
  width: choiceField(STROKE_WIDTHS, {
    code: 'unknown-stroke-width',
    called: 'width',
    drawnInstead: 'the stroke is drawn medium',
    choicesCalled: 'Widths',
  }),
};

// Every drawing this editor can draw, read from the layer.
export type CanvasDrawing = Stroke | TextDrawing | ImageDrawing | ArrowDrawing;

export function unknownDrawingKind(drawing: never): never {
  throw new Error(`No drawing kind ${(drawing as { kind: unknown }).kind}`);
}

export function isStrokeWidth(value: unknown): value is StrokeWidth {
  return (STROKE_WIDTHS as readonly unknown[]).includes(value);
}

export function drawingOf(drawing: Drawing): CanvasDrawing | null {
  return strokeOf(drawing) ?? textDrawingOf(drawing) ?? imageDrawingOf(drawing) ?? arrowDrawingOf(drawing);
}

// Null for anything that is not a drawable stroke. A bad colour or width only costs the stroke
// its styling, as a bad shape costs a node its; bad points or a bad `graph` leave nothing to draw.
export function strokeOf(drawing: Drawing): Stroke | null {
  if (drawing.kind !== STROKE_KIND || typeof drawing.id !== 'string' || drawing.id === '') return null;
  if (drawing.graph !== undefined && typeof drawing.graph !== 'string') return null;
  const points = strokePointsOf(drawing.points);
  if (!points) return null;
  return {
    kind: STROKE_KIND,
    id: drawing.id,
    graph: drawing.graph ?? null,
    ...readStyle(STROKE_STYLE, drawing, DEFAULT_STROKE_STYLE),
    points,
  };
}

export function strokePointsOf(raw: unknown): DrawingPoint[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const points: DrawingPoint[] = [];
  for (const pair of raw) {
    if (!isCoordinatePair(pair)) return null;
    points.push({ x: pair[0], y: pair[1] });
  }
  return points;
}

function isCoordinatePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
}

export function drawingsInScope(layer: CanvasLayer | null, scope: string | null): CanvasDrawing[] {
  if (!layer) return [];
  return layer.drawings
    .map(drawingOf)
    .filter((drawing): drawing is CanvasDrawing => drawing != null && drawing.graph === scope);
}

export function strokeDrawing(stroke: Stroke): Drawing {
  const drawing: Drawing = { id: stroke.id, kind: STROKE_KIND };
  if (stroke.graph != null) drawing.graph = stroke.graph;
  return { ...drawing, ...storedStyle(STROKE_STYLE, stroke, DEFAULT_STROKE_STYLE), points: stroke.points.map(storedCoordinatePair) };
}

function storedCoordinatePair(point: DrawingPoint): [number, number] {
  return [roundCoordinate(point.x), roundCoordinate(point.y)];
}

// Where a drawing's ink reaches: what selection outlines, marquees and frames measure.
export function drawingBounds(drawing: CanvasDrawing): Rect {
  switch (drawing.kind) {
    case STROKE_KIND: return strokeBounds(drawing);
    case TEXT_KIND:
    case IMAGE_KIND: return drawing.box;
    case ARROW_KIND: return arrowBounds(drawing);
    default: return unknownDrawingKind(drawing);
  }
}

// The box a resize stretches: a stroke's or an arrow's points (its line width is style and stays),
// a text's or an image's box.
export function drawingGeometryBox(drawing: CanvasDrawing): Rect {
  switch (drawing.kind) {
    case STROKE_KIND:
    case ARROW_KIND: return strokePointBounds(drawing);
    case TEXT_KIND:
    case IMAGE_KIND: return drawing.box;
    default: return unknownDrawingKind(drawing);
  }
}

export function transformedDrawing<Shown extends CanvasDrawing>(drawing: Shown, transform: DrawingTransform): Shown;
export function transformedDrawing(drawing: CanvasDrawing, transform: DrawingTransform): CanvasDrawing {
  switch (drawing.kind) {
    case STROKE_KIND: return { ...drawing, points: drawing.points.map((point) => applyDrawingTransform(point, transform)) };
    case TEXT_KIND: return { ...drawing, ...transformedTextLayout(drawing, transform) };
    case IMAGE_KIND: return { ...drawing, box: transformedRect(drawing.box, transform) };
    case ARROW_KIND: return { ...drawing, points: transformedArrowPoints(drawing.points, transform) };
    default: return unknownDrawingKind(drawing);
  }
}

function transformedArrowPoints(points: ArrowDrawing['points'], transform: DrawingTransform): ArrowDrawing['points'] {
  return [applyDrawingTransform(points[0], transform), applyDrawingTransform(points[1], transform)];
}

// A text scaled evenly scales its size with its box. Stretched sideways, it keeps its size and
// takes the stretched width as the width it wraps to — its height then follows from the wrapped
// lines, which only a measurement can say, so the editor lays it out again afterwards.
function transformedTextLayout(text: Pick<TextDrawing, 'box' | 'size' | 'wrap'>, transform: DrawingTransform): Pick<TextDrawing, 'box' | 'size' | 'wrap'> {
  return {
    box: transformedRect(text.box, transform),
    size: text.size * transform.scaleY,
    wrap: text.wrap || isStretch(transform),
  };
}

// Where the ink reaches: the points' bounds grown by half the line on every side.
export function strokeBounds(stroke: Stroke): Rect {
  const points = strokePointBounds(stroke);
  const halfLine = STROKE_LINE_WIDTHS[stroke.width] / 2;
  return { x: points.x - halfLine, y: points.y - halfLine, w: points.w + 2 * halfLine, h: points.h + 2 * halfLine };
}

// A head can reach past an end in any direction it points, so the points are grown by whichever
// is further: half the line, or a head.
function arrowBounds(arrow: ArrowDrawing): Rect {
  const points = strokePointBounds(arrow);
  const reach = Math.max(STROKE_LINE_WIDTHS[arrow.width] / 2, ARROWHEAD_REACH);
  return { x: points.x - reach, y: points.y - reach, w: points.w + 2 * reach, h: points.h + 2 * reach };
}

// The box the points themselves span. Folded rather than spread into Math.min, which runs out of
// stack on a long enough hand-written stroke.
export function strokePointBounds(stroke: Pick<Stroke, 'points'>): Rect {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of stroke.points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// The points a stored drawing's geometry passes through, whatever its kind — what a paste
// anchors on. Empty for a drawing with no geometry this editor reads.
export function drawingAnchorPoints(drawing: Drawing): DrawingPoint[] {
  const readable = drawingOf(drawing);
  if (!readable) return [];
  if (readable.kind === STROKE_KIND || readable.kind === ARROW_KIND) return readable.points;
  const box = drawingGeometryBox(readable);
  return [{ x: box.x, y: box.y }, { x: box.x + box.w, y: box.y + box.h }];
}

export function addStroke(layer: CanvasLayer, stroke: Stroke): void {
  layer.drawings = [...layer.drawings, strokeDrawing(stroke)];
}

export function addTextDrawing(layer: CanvasLayer, text: TextDrawing): void {
  layer.drawings = [...layer.drawings, textDrawingRecord(text)];
}

export function addImageDrawing(layer: CanvasLayer, image: ImageDrawing): void {
  layer.drawings = [...layer.drawings, imageDrawingRecord(image)];
}

export function addArrowDrawing(layer: CanvasLayer, arrow: ArrowDrawing): void {
  layer.drawings = [...layer.drawings, arrowDrawingRecord(arrow)];
}

// Moves one end of the arrow with this id, keeping every other field it was read with.
export function setArrowEnd(layer: CanvasLayer, id: string, end: EdgeEnd, point: DrawingPoint): void {
  layer.drawings = layer.drawings.map((drawing) => {
    if (drawing.id !== id) return drawing;
    const points = arrowPointsOf(drawing.points);
    return points ? { ...drawing, points: storedArrowPoints(withArrowEnd(points, end, point)) } : drawing;
  });
}

export function removeDrawings(layer: CanvasLayer, ids: ReadonlySet<string>): void {
  layer.drawings = layer.drawings.filter((drawing) => !hasIdIn(drawing, ids));
  pruneGroups(layer);
}

export function transformDrawings(layer: CanvasLayer, transforms: ReadonlyMap<string, DrawingTransform>): void {
  layer.drawings = layer.drawings.map((drawing) => {
    const transform = typeof drawing.id === 'string' ? transforms.get(drawing.id) : undefined;
    return transform ? withTransformedGeometry(drawing, transform) : drawing;
  });
}

// The stored drawing with whichever geometry it has carried by the transform. A drawing whose
// geometry this editor cannot read is left exactly as it is.
function withTransformedGeometry(drawing: Drawing, transform: DrawingTransform): Drawing {
  const readable = drawingOf(drawing);
  if (!readable) return drawing;
  switch (readable.kind) {
    case STROKE_KIND: return { ...drawing, points: readable.points.map((point) => storedCoordinatePair(applyDrawingTransform(point, transform))) };
    case TEXT_KIND: return { ...drawing, ...storedTextLayout(transformedTextLayout(readable, transform)) };
    case IMAGE_KIND: return { ...drawing, box: storedDrawingBox(transformedRect(readable.box, transform)) };
    case ARROW_KIND: return { ...drawing, points: storedArrowPoints(transformedArrowPoints(readable.points, transform)) };
    default: return unknownDrawingKind(readable);
  }
}

// Everything of a drawing's look that can be chosen: the pen a drawing is made with, and what a
// pick changes on one already made. Which of it a kind of drawing has is `DRAWING_LOOKS`.
export interface DrawingStyle {
  // A colour slot or `#rrggbb`; null draws in the theme's own colour for the kind.
  color: string | null;
  width: StrokeWidth;
  line: LineStyle;
  startHead: Arrowhead;
  endHead: Arrowhead;
}

export type DrawingStyleField = keyof DrawingStyle;
export type DrawingStylePatch = Partial<DrawingStyle>;

export const DRAWING_STYLE_FIELDS = ['color', 'width', 'line', 'startHead', 'endHead'] as const satisfies readonly DrawingStyleField[];

export const DEFAULT_DRAWING_STYLE: DrawingStyle = {
  color: null,
  width: DEFAULT_STROKE_WIDTH,
  line: DEFAULT_ARROW_LINE,
  startHead: DEFAULT_ARROW_START_HEAD,
  endHead: DEFAULT_ARROW_END_HEAD,
};

// What of the look each kind of drawing has: its fields, and the value each is drawn with when
// the layer says nothing. A stroke has no heads, a text no line at all, and an image, drawn in its
// own pixels, nothing to choose. A kind added to `CanvasDrawing` does not compile until it has a
// row.
interface DrawingLook {
  schema: PartialStyleSchema<DrawingStyle>;
  defaults: DrawingStylePatch;
}

const DRAWING_LOOKS: { [Kind in CanvasDrawing['kind']]: DrawingLook } = {
  [STROKE_KIND]: { schema: STROKE_STYLE, defaults: DEFAULT_STROKE_STYLE },
  [TEXT_KIND]: { schema: TEXT_STYLE, defaults: DEFAULT_TEXT_STYLE },
  [IMAGE_KIND]: { schema: {}, defaults: {} },
  [ARROW_KIND]: { schema: ARROW_STYLE, defaults: DEFAULT_ARROW_STYLE },
};

export function drawingStyleFieldsOf(kind: CanvasDrawing['kind']): DrawingStyleField[] {
  return styleFieldsOf(DRAWING_LOOKS[kind].schema);
}

// What a stored drawing of this kind says of its look that its fields cannot be.
export function refusedDrawingStyleFields(kind: CanvasDrawing['kind'], drawing: Drawing): RefusedStyleField[] {
  return refusedStyleFields(DRAWING_LOOKS[kind].schema, drawing);
}

export function hasDrawingColor(drawing: CanvasDrawing): boolean {
  return drawingStyleFieldsOf(drawing.kind).includes('color');
}

// Changes the look of the drawings with these ids: each takes the fields of the patch its kind
// has and is untouched by the rest, so one pick restyles a mixed selection as far as it applies.
// A drawing this editor cannot read is left exactly as it is.
export function setDrawingStyle(layer: CanvasLayer, ids: ReadonlySet<string>, patch: DrawingStylePatch): void {
  layer.drawings = layer.drawings.map((drawing) => {
    const readable = hasIdIn(drawing, ids) ? drawingOf(drawing) : null;
    if (!readable) return drawing;
    const { schema, defaults } = DRAWING_LOOKS[readable.kind];
    return withStylePatched(schema, drawing, patch, defaults);
  });
}

// Rewrites a text's words and layout in place, keeping every other field it was read with.
export function setTextDrawing(layer: CanvasLayer, text: Pick<TextDrawing, 'id' | 'text' | 'box' | 'size' | 'wrap'>): void {
  layer.drawings = layer.drawings.map((drawing) => {
    if (drawing.id !== text.id) return drawing;
    const rewritten: Drawing = { ...drawing, text: text.text, ...storedTextLayout(text) };
    if (!text.wrap) delete rewritten.wrap;
    return rewritten;
  });
}

function hasIdIn(drawing: Drawing, ids: ReadonlySet<string>): boolean {
  return typeof drawing.id === 'string' && ids.has(drawing.id);
}

export interface CarriedDrawings {
  drawings: Drawing[];
  groups: Group[];
}

// The drawings a `graph:` block extracted into its own file takes along, with the groups they
// formed: those drawn in the block itself become the new file's body drawings, and those in
// blocks that move with it keep their block. Every copy gets a fresh id — the parent keeps its
// own drawings when it keeps the block.
export function drawingsForExtractedDocument(
  layer: Pick<CanvasLayer, 'drawings' | 'groups'>,
  blockName: string,
  carriedBlockNames: ReadonlySet<string>,
): CarriedDrawings {
  const copyIds = new Map<string, string>();
  const drawings = layer.drawings.flatMap((drawing) => {
    const carried = drawing.graph === blockName
      ? withoutGraph(drawing)
      : typeof drawing.graph === 'string' && carriedBlockNames.has(drawing.graph) ? drawing : null;
    if (!carried) return [];
    const copyId = newUuid();
    if (typeof drawing.id === 'string') copyIds.set(drawing.id, copyId);
    return [{ ...carried, id: copyId }];
  });
  return { drawings, groups: groupsForCopies(layer.groups, copyIds) };
}

// The drawings with these ids and the groups they form among themselves, detached from the
// layer so later edits to the originals never reach a copy.
export function drawingsToCopy(layer: Pick<CanvasLayer, 'drawings' | 'groups'>, ids: ReadonlySet<string>): CarriedDrawings {
  const drawings = layer.drawings.filter((drawing) => hasIdIn(drawing, ids)).map((drawing) => structuredClone(drawing));
  const sameIds = new Map([...ids].map((id) => [id, id]));
  return { drawings, groups: groupsForCopies(layer.groups, sameIds) };
}

// Places copies of carried drawings in `scope`, shifted by `offset`, each under a fresh id and
// with fresh groups. Returns the copies' ids.
export function pasteDrawings(layer: CanvasLayer, carried: CarriedDrawings, scope: string | null, offset: DrawingPoint): string[] {
  const copyIds = new Map<string, string>();
  const pastedIds: string[] = [];
  const shift = translationBy(offset);
  const copies = carried.drawings.map((drawing) => {
    const id = newUuid();
    const copy: Drawing = { ...withTransformedGeometry(withoutGraph(drawing), shift), id };
    if (scope != null) copy.graph = scope;
    if (typeof drawing.id === 'string') copyIds.set(drawing.id, id);
    pastedIds.push(id);
    return copy;
  });
  layer.drawings = [...layer.drawings, ...copies];
  layer.groups = [...layer.groups, ...groupsForCopies(carried.groups, copyIds)];
  return pastedIds;
}

function withoutGraph(drawing: Drawing): Drawing {
  const copy = { ...drawing };
  delete copy.graph;
  return copy;
}
