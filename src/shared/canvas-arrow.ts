// A free arrow on a graph's canvas layer: a drawing of kind `arrow`, filed under a graph scope like
// a stroke, running straight from its first point to its second in the scope's own units. It joins
// nothing — an arrow between two nodes that means something is an edge in the .flow — so moving a
// node never moves it. It is drawn with the line and heads an edge can have.

import {
  arrowheadField,
  lineStyleField,
  type Arrowhead,
  type EdgeEnd,
  type LineStyle,
  type LineWording,
} from './canvas-edge-style.js';
import { colorField, type Drawing } from './canvas-layer.js';
import { roundCoordinate, isFiniteNumber, type DrawingPoint } from './drawing-geometry.js';
import { choiceField, readStyle, storedStyle, type StyleSchema } from './style-schema.js';

export const ARROW_KIND = 'arrow';

// The same names as a stroke's widths, drawn as wide (STROKE_LINE_WIDTHS); declared here because
// canvas-drawings.ts imports this module.
export const ARROW_WIDTHS = ['thin', 'medium', 'thick'] as const;
export type ArrowWidth = (typeof ARROW_WIDTHS)[number];

export const DEFAULT_ARROW_WIDTH: ArrowWidth = 'medium';
export const DEFAULT_ARROW_LINE: LineStyle = 'solid';
export const DEFAULT_ARROW_START_HEAD: Arrowhead = 'none';
export const DEFAULT_ARROW_END_HEAD: Arrowhead = 'arrow';
// An edge turned into an arrow keeps the weight it was drawn with: an edge's line is a thin stroke's.
export const EDGE_ARROW_WIDTH: ArrowWidth = 'thin';

// How far past its end a head can reach, in the scope's own units: the longest head an edge is
// drawn with (client/canvas/arrowheads.ts), which a test holds to this.
export const ARROWHEAD_REACH = 14;

export interface ArrowStyle {
  // A colour slot or `#rrggbb`; null draws in the theme's edge colour, as an edge with none is.
  color: string | null;
  width: ArrowWidth;
  line: LineStyle;
  startHead: Arrowhead;
  endHead: Arrowhead;
}

export interface ArrowDrawing extends ArrowStyle {
  kind: typeof ARROW_KIND;
  id: string;
  graph: string | null;
  // Where it starts, then where it points.
  points: [DrawingPoint, DrawingPoint];
}

export const DEFAULT_ARROW_STYLE: ArrowStyle = {
  color: null,
  width: DEFAULT_ARROW_WIDTH,
  line: DEFAULT_ARROW_LINE,
  startHead: DEFAULT_ARROW_START_HEAD,
  endHead: DEFAULT_ARROW_END_HEAD,
};

const ARROW_LINE_WORDING: LineWording = {
  drawn: 'arrow',
  lineCode: 'unknown-arrow-line',
  lineDrawnInstead: 'the arrow is drawn solid',
};

export const ARROW_STYLE: StyleSchema<ArrowStyle> = {
  color: colorField({ code: 'invalid-arrow-color', called: 'colour', drawnInstead: 'the arrow is drawn in the default ink' }),
  width: choiceField(ARROW_WIDTHS, {
    code: 'unknown-arrow-width',
    called: 'width',
    drawnInstead: 'the arrow is drawn medium',
    choicesCalled: 'Widths',
  }),
  line: lineStyleField(ARROW_LINE_WORDING),
  startHead: arrowheadField('start', DEFAULT_ARROW_START_HEAD, ARROW_LINE_WORDING),
  endHead: arrowheadField('end', DEFAULT_ARROW_END_HEAD, ARROW_LINE_WORDING),
};

// Null for anything that is not a drawable arrow. A bad colour, width, line or head only costs the
// arrow that styling; without exactly two points there is nothing to draw.
export function arrowDrawingOf(drawing: Drawing): ArrowDrawing | null {
  if (drawing.kind !== ARROW_KIND || typeof drawing.id !== 'string' || drawing.id === '') return null;
  if (drawing.graph !== undefined && typeof drawing.graph !== 'string') return null;
  const points = arrowPointsOf(drawing.points);
  if (!points) return null;
  return {
    kind: ARROW_KIND,
    id: drawing.id,
    graph: drawing.graph ?? null,
    ...readStyle(ARROW_STYLE, drawing, DEFAULT_ARROW_STYLE),
    points,
  };
}

export function arrowPointsOf(raw: unknown): [DrawingPoint, DrawingPoint] | null {
  if (!Array.isArray(raw) || raw.length !== 2 || !raw.every(isCoordinatePair)) return null;
  const [start, end] = raw as [number, number][];
  return [{ x: start[0], y: start[1] }, { x: end[0], y: end[1] }];
}

function isCoordinatePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
}

export function arrowDrawingRecord(arrow: ArrowDrawing): Drawing {
  const drawing: Drawing = { id: arrow.id, kind: ARROW_KIND };
  if (arrow.graph != null) drawing.graph = arrow.graph;
  return { ...drawing, ...storedStyle(ARROW_STYLE, arrow, DEFAULT_ARROW_STYLE), points: storedArrowPoints(arrow.points) };
}

export function storedArrowPoints(points: readonly DrawingPoint[]): [number, number][] {
  return points.map((point) => [roundCoordinate(point.x), roundCoordinate(point.y)]);
}

export function arrowEndIndex(end: EdgeEnd): 0 | 1 {
  return end === 'start' ? 0 : 1;
}

// The arrow with one end moved to `point`, the other where it was.
export function withArrowEnd(points: readonly [DrawingPoint, DrawingPoint], end: EdgeEnd, point: DrawingPoint): [DrawingPoint, DrawingPoint] {
  return end === 'start' ? [point, points[1]] : [points[0], point];
}
