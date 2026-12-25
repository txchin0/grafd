// Turning an edge into a free arrow: how the arrow left in its place is drawn, and what the edge
// says that an arrow cannot. An arrow joins nothing, so whatever the edge meant goes with it.

import { EDGE_ARROW_WIDTH, type ArrowDrawing } from '../shared/canvas-arrow.js';
import { ERROR_EDGE_COLOR, type EdgeStyle } from '../shared/canvas-edge-style.js';
import { edgeEnd, edgeStart, type EdgeGeometry } from './canvas/edge-path.js';
import type { ModelEdge } from './flow-doc.js';
import type { Point } from './geometry.js';

// Drawn as the edge was. An error edge left in its default colour is drawn in the theme's error
// colour, which an arrow left in its own default is not, so it is written in the error slot.
export function arrowStyleOf(edge: ModelEdge, style: EdgeStyle): Omit<ArrowDrawing, 'kind' | 'id' | 'graph' | 'points'> {
  const color = style.color ?? (edge.kind === 'error' ? ERROR_EDGE_COLOR : null);
  return { color, width: EDGE_ARROW_WIDTH, line: style.line, startHead: style.startHead, endHead: style.endHead };
}

export function arrowPointsOf(geometry: EdgeGeometry): [Point, Point] {
  return [edgeStart(geometry), edgeEnd(geometry)];
}

export function turnIntoArrowLabel({ spec }: ModelEdge): string {
  const lost = [...(spec.label ? ['label'] : []), ...(spec.data?.length ? ['data fields'] : [])];
  return lost.length === 0 ? 'Turn into a free arrow' : `Turn into a free arrow (loses its ${lost.join(' and ')})`;
}
