// Which of the theme's colours a mark takes when it is given none of its own. The painters draw by
// this and the colour rows' default swatch shows it, so the swatch is the colour that is drawn.

import type { EdgeKind } from '../../shared/canvas-edge-style.js';
import type { CanvasDrawing } from '../../shared/canvas-drawings.js';
import type { CanvasColorField } from '../theme.js';

// Ink reads in every theme. A free arrow takes the edges' colour instead, so it reads as the same
// kind of mark as the edges beside it.
export const DEFAULT_DRAWING_COLORS: Record<CanvasDrawing['kind'], CanvasColorField> = {
  stroke: 'ink',
  text: 'ink',
  image: 'ink',
  arrow: 'edge',
};

export const DEFAULT_EDGE_COLORS: Record<EdgeKind, CanvasColorField> = {
  flow: 'edge',
  error: 'error',
};
