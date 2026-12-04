// The chrome gestures draw over the scene while they are under way, in world units: lines are
// given in screen pixels and divided by the camera's scale, so they look the same at every zoom.

import type { ArrowDrawing } from '../../../shared/canvas-arrow.js';
import type { FlowNode, Rect } from '../../../shared/flow-format.js';
import { rectCenter, type Point } from '../../geometry.js';
import { canvasPalette } from '../../theme.js';
import type { FrameTransform } from '../expansion.js';
import type { ScenePainter } from '../scene-painter.js';
import type { GestureHost } from './gesture.js';

// Screen pixels: the width of the selection outlines and the grip's ring.
export const SELECTION_LINE_WIDTH_PX = 1.4;
const DASH_PX = 7;
const DASH_GAP_PX = 5;
const EDGE_IN_FLIGHT_LINE_WIDTH_PX = 1.6;
const EDGE_TARGET_LINE_WIDTH_PX = 2;
// Screen pixels: how far the outline around an edge's prospective target sits outside it.
const EDGE_TARGET_OUTLINE_INFLATE_PX = 3;
// The arrow being drawn has no id yet; this only seeds its sketchiness.
const ARROW_PREVIEW_ID = 'arrow-in-progress';

type OverlayHost = Pick<GestureHost, 'view' | 'rect' | 'outlinePointToward'>;

// The rectangle a drag is sweeping out for something about to be made.
export function drawDashedRect(ctx: CanvasRenderingContext2D, rect: Rect, viewScale: number): void {
  ctx.save();
  ctx.strokeStyle = canvasPalette.select;
  ctx.setLineDash([DASH_PX / viewScale, DASH_GAP_PX / viewScale]);
  ctx.lineWidth = SELECTION_LINE_WIDTH_PX / viewScale;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

export function drawMarquee(ctx: CanvasRenderingContext2D, rect: Rect, viewScale: number): void {
  ctx.fillStyle = canvasPalette.marqueeFill;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeStyle = canvasPalette.select;
  ctx.lineWidth = 1 / viewScale;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
}

// The dashed edge a port drag (or an arrow-tool drag from a node) is drawing, with the node it
// would join lit up.
export function drawEdgeInFlight(
  host: OverlayHost,
  ctx: CanvasRenderingContext2D,
  painter: ScenePainter,
  from: FlowNode,
  toWorld: Point,
  hoverTarget: FlowNode | null,
): void {
  const viewScale = host.view.scale;
  const start = host.outlinePointToward(from, toWorld);
  const end = hoverTarget ? host.outlinePointToward(hoverTarget, rectCenter(host.rect(from))) : toWorld;
  ctx.save();
  ctx.strokeStyle = canvasPalette.select;
  ctx.setLineDash([DASH_PX / viewScale, DASH_GAP_PX / viewScale]);
  ctx.lineWidth = EDGE_IN_FLIGHT_LINE_WIDTH_PX / viewScale;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  ctx.restore();
  painter.drawArrowhead('arrow', start, end, canvasPalette.select);
  if (!hoverTarget) return;
  const { x, y, w, h } = host.rect(hoverTarget);
  const inflate = EDGE_TARGET_OUTLINE_INFLATE_PX / viewScale;
  ctx.save();
  ctx.strokeStyle = canvasPalette.select;
  ctx.lineWidth = EDGE_TARGET_LINE_WIDTH_PX / viewScale;
  ctx.strokeRect(x - inflate, y - inflate, w + inflate * 2, h + inflate * 2);
  ctx.restore();
}

// A free arrow that is not stored yet, drawn in the graph it would be filed under.
export function drawArrowPreview(
  ctx: CanvasRenderingContext2D,
  painter: ScenePainter,
  transform: FrameTransform,
  arrow: Omit<ArrowDrawing, 'kind' | 'id' | 'graph'>,
): void {
  const { scale, tx, ty } = transform;
  ctx.save();
  ctx.transform(scale, 0, 0, scale, tx, ty);
  painter.drawFreeArrow({ ...arrow, id: ARROW_PREVIEW_ID });
  ctx.restore();
}
