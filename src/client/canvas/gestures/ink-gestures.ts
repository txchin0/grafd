// The gestures that lay ink: a pen stroke, an arrow-tool drag, and a drag of one end of a free
// arrow already drawn. Each paints a preview and writes once, on release, so abandoning one only
// stops the preview.

import { STROKE_LINE_WIDTHS, type CanvasDrawing } from '../../../shared/canvas-drawings.js';
import { ARROW_KIND, withArrowEnd } from '../../../shared/canvas-arrow.js';
import type { FlowNode } from '../../../shared/flow-format.js';
import { distanceBetween, type Point } from '../../geometry.js';
import { extendArrowEnd, extendArrowGesture, type ArrowEndGesture, type ArrowGesture } from '../arrow-gesture.js';
import { shownDrawingIn } from '../drawing-displacement.js';
import { storedDrawingKey } from '../drawing-selection.js';
import { transformPoint } from '../expansion.js';
import type { ScenePainter } from '../scene-painter.js';
import { extendStrokeGesture, finishedStrokePoints, type StrokeGesture } from '../stroke-gesture.js';
import { drawingInkColor, inkStroke } from '../stroke-painter.js';
import { dropAttachesToNode, isAwayFrom, resolveEdgeDrop, type EdgeDrop } from './edge-drop.js';
import { DRAG_THRESHOLD_PX, hasBecomeDrag, type CanvasGesture, type GestureHost } from './gesture.js';
import { drawArrowPreview, drawEdgeInFlight } from './gesture-overlays.js';

// The pen: a stroke owned by the graph the pen landed in, kept in that graph's coordinates.
export class StrokeDrag implements CanvasGesture {
  constructor(private readonly host: GestureHost, private readonly stroke: StrokeGesture) {}

  extend(world: Point, screen: Point): void {
    if (extendStrokeGesture(this.stroke, world, screen)) this.host.requestRender();
  }

  finish(): void {
    const { host, stroke } = this;
    host.actions.createStroke(finishedStrokePoints(stroke, host.view.scale), stroke.frameHost, { ...host.drawStyle });
  }

  abandon(): void {}

  paintOverlay(ctx: CanvasRenderingContext2D): void {
    const { drawStyle } = this.host;
    const { scale, tx, ty } = this.stroke.transform;
    ctx.save();
    ctx.transform(scale, 0, 0, scale, tx, ty);
    inkStroke(ctx, this.stroke.points, drawingInkColor(drawStyle.color), STROKE_LINE_WIDTHS[drawStyle.width]);
    ctx.restore();
  }
}

// The arrow tool: a drag a port drag would turn into an edge onto a node already there writes that
// edge to the .flow, and anything else draws a free arrow in the graph the press landed in.
export class ArrowDrag implements CanvasGesture {
  private leftSource = false;

  constructor(private readonly host: GestureHost, private readonly arrow: ArrowGesture) {}

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.arrow, screen)) return;
    extendArrowGesture(this.arrow, world);
    this.arrow.edgeTarget = this.edgeTargetAt(world);
    this.host.requestRender();
  }

  // A drag that came back to where it started draws no arrow: there would be nothing to point with.
  finish(world: Point): void {
    const { host, arrow } = this;
    if (!arrow.moved) return;
    extendArrowGesture(arrow, world);
    const drop = this.edgeDropAt(world);
    if (arrow.fromNode && drop && dropAttachesToNode(drop)) {
      host.actions.completeEdge(arrow.fromNode, drop);
      return;
    }
    const screenLength = distanceBetween(arrow.start, arrow.end) * arrow.transform.scale * host.view.scale;
    if (screenLength < DRAG_THRESHOLD_PX) return;
    host.actions.createArrow([arrow.start, arrow.end], arrow.frameHost, { ...host.drawStyle });
  }

  abandon(): void {}

  // Joining two nodes, the drag shows the edge it would write; anywhere else, the arrow.
  paintOverlay(ctx: CanvasRenderingContext2D, painter: ScenePainter): void {
    const { host, arrow } = this;
    if (!arrow.moved) return;
    if (arrow.fromNode && arrow.edgeTarget) {
      drawEdgeInFlight(host, ctx, painter, arrow.fromNode, transformPoint(arrow.end, arrow.transform), arrow.edgeTarget);
      return;
    }
    drawArrowPreview(ctx, painter, arrow.transform, { ...host.drawStyle, points: [arrow.start, arrow.end] });
  }

  // The node a drag from a node would join it to, released here — a release a port drag would turn
  // into an edge onto a node already on the canvas.
  private edgeTargetAt(world: Point): FlowNode | null {
    const drop = this.edgeDropAt(world);
    return drop && dropAttachesToNode(drop) ? this.host.hitNode(world) : null;
  }

  private edgeDropAt(world: Point): EdgeDrop | null {
    const { fromNode } = this.arrow;
    if (!fromNode) return null;
    this.leftSource ||= isAwayFrom(this.host, fromNode, world);
    return resolveEdgeDrop(this.host, fromNode, this.host.hitNode(world), world, this.leftSource);
  }
}

// A drag of the dot at one end of a free arrow, which moves that end anywhere.
export class ArrowEndDrag implements CanvasGesture {
  constructor(private readonly host: GestureHost, private readonly reshaping: ArrowEndGesture) {}

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.reshaping, screen)) return;
    extendArrowEnd(this.reshaping, world);
    this.host.requestRender();
  }

  finish(): void {
    const { drawing, end, point, moved } = this.reshaping;
    if (moved) this.host.actions.moveArrowEnd(drawing, end, point);
  }

  abandon(): void {}

  // The arrow as it would be let go now — painted in place of the stored one, which is written
  // only when the drag lands.
  drawingReplacements(): ReadonlyMap<string, CanvasDrawing> | null {
    const { drawing: { model, id }, end, point, moved } = this.reshaping;
    if (!moved) return null;
    const arrow = shownDrawingIn(model, id);
    if (arrow?.kind !== ARROW_KIND) return null;
    return new Map([[storedDrawingKey(model, id), { ...arrow, points: withArrowEnd(arrow.points, end, point) }]]);
  }
}
