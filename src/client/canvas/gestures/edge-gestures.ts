// The gestures that draw or reshape an edge: dragging from a port to draw one, dragging its grip to
// bend it, and dragging one of its ends to pin it or pull it off its node. What each drag means is
// settled by the pure modules beside the view (edge-bend-gesture.ts, edge-end-gesture.ts); these
// hand them the pointer and write what they settle.

import type { EdgeEnd } from '../../../shared/canvas-edge-style.js';
import type { FlowNode } from '../../../shared/flow-format.js';
import type { ModelEdge } from '../../flow-doc.js';
import type { Point } from '../../geometry.js';
import { edgeStyleIn } from '../../model-visuals.js';
import { selectedNode } from '../canvas-selection.js';
import { bendOverridesOf, extendEdgeBend, type EdgeBendGesture } from '../edge-bend-gesture.js';
import {
  detachedArrowPoints,
  detachedArrowStyle,
  edgeEndOverridesOf,
  extendEdgeEnd,
  type EdgeEndGesture,
} from '../edge-end-gesture.js';
import type { EdgeRouteOverrides } from '../edge-layout.js';
import type { ScenePainter } from '../scene-painter.js';
import { dropAttachesToNode, resolveEdgeDrop } from './edge-drop.js';
import { DRAG_THRESHOLD_PX, hasBecomeDrag, type CanvasGesture, type DragStart, type GestureHost } from './gesture.js';
import { drawArrowPreview, drawEdgeInFlight } from './gesture-overlays.js';

// A drag from a node's port, drawing an edge to wherever it is let go.
export class PortDragGesture implements CanvasGesture {
  readonly keepsPortsShown = true;
  private readonly drag: DragStart;
  private toWorld: Point;
  // The node a release here would join, lit up while the pointer is over it.
  private hoverTarget: FlowNode | null = null;

  constructor(
    private readonly host: GestureHost,
    private readonly from: FlowNode,
    world: Point,
    screen: Point,
    // Shift keeps the selection, so a port let go without dragging toggles its node.
    private readonly additive: boolean,
  ) {
    this.drag = { startScreen: screen, moved: false };
    this.toWorld = world;
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.drag, screen)) return;
    this.toWorld = world;
    const rawTarget = this.host.hitNode(world);
    const drop = resolveEdgeDrop(this.host, this.from, rawTarget, world);
    this.hoverTarget = dropAttachesToNode(drop) ? rawTarget : null;
    this.host.requestRender();
  }

  finish(world: Point): void {
    if (this.drag.moved) {
      this.host.actions.completeEdge(this.from, resolveEdgeDrop(this.host, this.from, this.host.hitNode(world), world));
    } else {
      this.clickNodeOfPort();
    }
  }

  abandon(): void {}

  paintOverlay(ctx: CanvasRenderingContext2D, painter: ScenePainter): void {
    drawEdgeInFlight(this.host, ctx, painter, this.from, this.toWorld, this.hoverTarget);
  }

  // A port is part of its node, so a port pressed and let go without dragging is a click on the
  // node: shift toggles it, a plain click makes it the selection and opens its editor.
  private clickNodeOfPort(): void {
    const { host, from } = this;
    if (!this.additive) {
      host.select(from);
      host.actions.nodeClicked(from);
      return;
    }
    const item = selectedNode(from);
    if (host.isSelected(item)) host.removeFromSelection(item);
    else host.addToSelection(item);
    host.requestRender();
  }
}

// A drag of an edge's grip. The bend is painted as an override and written once, on release.
export class EdgeBendDrag implements CanvasGesture {
  constructor(private readonly host: GestureHost, private readonly bending: EdgeBendGesture) {}

  extend(world: Point, screen: Point): void {
    const { edge } = this.bending;
    const local = this.host.pointInEdgeModel(edge, world);
    if (extendEdgeBend(this.bending, local, this.host.screenScaleOf(edge.from), screen, DRAG_THRESHOLD_PX)) this.host.requestRender();
  }

  finish(): void {
    if (this.bending.moved) this.host.actions.bendEdge(this.bending.edge, this.bending.bend);
  }

  abandon(): void {}

  edgeRoutes(): EdgeRouteOverrides | null {
    return bendOverridesOf(this.bending);
  }
}

// A drag of the dot at one end of an edge: let go around its own node it pins that end, let go on
// empty canvas the edge becomes a free arrow, and let go on another node nothing happens.
export class EdgeEndDrag implements CanvasGesture {
  constructor(private readonly host: GestureHost, private readonly pulling: EdgeEndGesture) {}

  extend(world: Point, screen: Point): void {
    const { edge, end } = this.pulling;
    const local = this.host.pointInEdgeModel(edge, world);
    const overOtherNode = this.isOverNodeOtherThan(edge, end, world);
    if (extendEdgeEnd(this.pulling, local, this.host.screenScaleOf(edge.from), screen, DRAG_THRESHOLD_PX, overOtherNode)) {
      this.host.requestRender();
    }
  }

  finish(): void {
    const { edge, end, drop, moved } = this.pulling;
    if (!moved) return;
    if (drop.kind === 'pin') this.host.actions.pinEdgeEnd(edge, end, drop.angle);
    else if (drop.kind === 'detach') {
      this.host.actions.detachEdge(edge, detachedArrowPoints(this.pulling, drop.point), this.host.expansionLayer.hostOf(edge.from));
    }
  }

  abandon(): void {}

  edgeRoutes(): EdgeRouteOverrides | null {
    return edgeEndOverridesOf(this.pulling);
  }

  // The free arrow an edge pulled off its node would become, drawn where the edge was.
  paintOverlay(ctx: CanvasRenderingContext2D, painter: ScenePainter): void {
    const { edge, drop, moved } = this.pulling;
    if (!moved || drop.kind !== 'detach') return;
    const style = edgeStyleIn(this.host.modelOfEdge(edge), edge);
    drawArrowPreview(ctx, painter, this.host.edgeModelTransform(edge), {
      ...detachedArrowStyle(edge, style),
      points: detachedArrowPoints(this.pulling, drop.point),
    });
  }

  // A node other than the one this end meets, under the pointer: an unfolded frame's empty interior
  // is canvas, as it is to every other drop.
  private isOverNodeOtherThan(edge: ModelEdge, end: EdgeEnd, world: Point): boolean {
    const hit = this.host.hitNode(world);
    if (!hit || this.host.isFrameBackground(hit, world)) return false;
    return hit !== (end === 'start' ? edge.from : edge.to);
  }
}
