// The gestures that draw or reshape an edge: dragging from a port to draw one, dragging its grip to
// bend it, and dragging one of its ends to pin it or join it to another node. What each drag means
// is settled by the modules beside these (edge-bend-gesture.ts, edge-end-gesture.ts, edge-drop.ts,
// edge-reconnection.ts); these hand them the pointer and write what they settle.

import type { EdgeBend } from '../../../shared/canvas-edge-style.js';
import type { FlowNode } from '../../../shared/flow-format.js';
import type { GhostNode, ModelEdge } from '../../flow-doc.js';
import { rectCenter, type Point } from '../../geometry.js';
import { edgeStyleIn } from '../../model-visuals.js';
import { selectedEdge, selectedNode } from '../canvas-selection.js';
import { bendOverridesOf, extendEdgeBend, type EdgeBendGesture } from '../edge-bend-gesture.js';
import {
  bendKeptInPlace,
  edgeEndOverridesOf,
  hasEdgeEndMoved,
  pinnedAngleAt,
  type EdgeEndDrop,
  type EdgeEndGesture,
} from '../edge-end-gesture.js';
import { edgeEndpointsOf, type EdgeRouteOverrides } from '../edge-layout.js';
import { inverseTransformRect, transformPoint } from '../expansion.js';
import type { ScenePainter } from '../scene-painter.js';
import { dropAttachesToNode, isAwayFrom, resolveEdgeDrop, type EdgeDrop } from './edge-drop.js';
import { drawnNodeAt, isGhost, reconnectionOnto } from './edge-reconnection.js';
import { DRAG_THRESHOLD_PX, clickPressed, hasBecomeDrag, type CanvasGesture, type DragStart, type GestureHost } from './gesture.js';
import { drawEdgeInFlight, drawReconnectionInFlight } from './gesture-overlays.js';

// A drag from a node's port, drawing an edge to wherever it is let go.
export class PortDragGesture implements CanvasGesture {
  readonly keepsPortsShown = true;
  private readonly drag: DragStart;
  private toWorld: Point;
  // The node a release here would join, lit up while the pointer is over it.
  private hoverTarget: FlowNode | null = null;
  private leftSource = false;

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
    this.hoverTarget = dropAttachesToNode(this.dropAt(world)) ? this.host.hitNode(world) : null;
    this.host.requestRender();
  }

  finish(world: Point): void {
    if (this.drag.moved) {
      this.host.actions.completeEdge(this.from, this.dropAt(world));
    } else {
      this.clickNodeOfPort();
    }
  }

  abandon(): void {}

  paintOverlay(ctx: CanvasRenderingContext2D, painter: ScenePainter): void {
    drawEdgeInFlight(this.host, ctx, painter, this.from, this.toWorld, this.hoverTarget);
  }

  private dropAt(world: Point): EdgeDrop {
    this.leftSource ||= isAwayFrom(this.host, this.from, world);
    return resolveEdgeDrop(this.host, this.from, this.host.hitNode(world), world, this.leftSource);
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

// A press on an edge away from its grip. An edge is not carried by a drag, so this only tells a
// click on it from a drag that began there and does nothing.
export class EdgePress implements CanvasGesture {
  private readonly drag: DragStart;

  constructor(private readonly host: GestureHost, private readonly edge: ModelEdge, screen: Point) {
    this.drag = { startScreen: screen, moved: false };
  }

  extend(_world: Point, screen: Point): void {
    hasBecomeDrag(this.drag, screen);
  }

  finish(_world: Point, clickCount: number): void {
    if (!this.drag.moved) clickPressed(this.host, selectedEdge(this.edge), { clickCount, additive: false });
  }

  abandon(): void {}
}

// A drag of an edge's grip. The bend is painted as an override and written once, on release.
export class EdgeBendDrag implements CanvasGesture {
  constructor(private readonly host: GestureHost, private readonly bending: EdgeBendGesture) {}

  extend(world: Point, screen: Point): void {
    const { edge } = this.bending;
    const local = this.host.pointInEdgeModel(edge, world);
    if (extendEdgeBend(this.bending, local, this.host.screenScaleOf(edge.from), screen, DRAG_THRESHOLD_PX)) this.host.requestRender();
  }

  finish(_world: Point, clickCount: number): void {
    const { edge, bend, moved } = this.bending;
    if (moved) this.host.actions.bendEdge(edge, bend);
    else clickPressed(this.host, selectedEdge(edge), { clickCount, additive: false });
  }

  abandon(): void {}

  edgeRoutes(): EdgeRouteOverrides | null {
    return bendOverridesOf(this.bending);
  }
}

// A drag of the dot at one end of an edge: let go on another node it joins that end to it, let go
// around its own node it pins the end, and let go on empty canvas it changes nothing.
export class EdgeEndDrag implements CanvasGesture {
  // Where the pointer last had the end, in world coordinates.
  private looseEnd: Point = { x: 0, y: 0 };

  constructor(private readonly host: GestureHost, private readonly pulling: EdgeEndGesture) {}

  extend(world: Point, screen: Point): void {
    if (!hasEdgeEndMoved(this.pulling, screen, DRAG_THRESHOLD_PX)) return;
    this.pulling.drop = this.dropAt(world);
    this.host.requestRender();
  }

  finish(world: Point, clickCount: number): void {
    const { edge, end, moved } = this.pulling;
    if (!moved) {
      clickPressed(this.host, selectedEdge(edge), { clickCount, additive: false });
      return;
    }
    const drop = this.dropAt(world);
    if (drop.kind === 'pin') this.host.actions.pinEdgeEnd(edge, end, drop.angle);
    else if (drop.kind === 'reconnect') this.host.actions.reconnectEdge(edge, end, drop.declaration, drop.bend);
    else if (drop.kind === 'refused') this.host.flashNotice(drop.reason);
  }

  abandon(): void {}

  edgeRoutes(): EdgeRouteOverrides | null {
    return edgeEndOverridesOf(this.pulling);
  }

  // The edge while its end is in the air, ending at the node it would join or at the pointer.
  paintOverlay(ctx: CanvasRenderingContext2D, painter: ScenePainter): void {
    const { edge, end, keptPoint, drop, moved } = this.pulling;
    if (!moved || drop.kind === 'pin') return;
    drawReconnectionInFlight(this.host, ctx, painter, {
      kept: transformPoint(keptPoint, this.host.edgeModelTransform(edge)),
      loose: this.looseEnd,
      looseEnd: end,
      onto: drop.kind === 'reconnect' ? drop.onto : null,
      isLoop: drop.kind === 'reconnect' && drop.onto === this.keptNode(),
    });
  }

  // Something solid under the pointer is what the end would join, ahead of its own node's margin; a
  // frame's empty interior stands for the frame, but only once the pointer is clear of the end's own
  // node, and where nothing can be joined to it, it is canvas.
  private dropAt(world: Point): EdgeEndDrop {
    const { host, pulling: { edge, end, endpoint } } = this;
    this.looseEnd = world;
    const own = drawnNodeAt(host.modelOfEdge(edge), edge, end);
    const node = host.hitNode(world);
    const isBackground = node != null && host.isFrameBackground(node, world);
    if (node && node !== own && !isBackground) return this.dropOnto(node);
    const angle = pinnedAngleAt(endpoint, host.pointInEdgeModel(edge, world), host.screenScaleOf(edge.from));
    if (angle != null) return { kind: 'pin', angle };
    if (node && node !== own) {
      const drop = this.dropOnto(node);
      return drop.kind === 'refused' ? { kind: 'none' } : drop;
    }
    const ghost = host.hitGhost(world);
    return ghost && ghost !== own ? this.dropOnto(ghost) : { kind: 'none' };
  }

  private dropOnto(onto: FlowNode | GhostNode): EdgeEndDrop {
    const { host, pulling: { edge, end } } = this;
    const reconnection = reconnectionOnto(host, host.modelOfEdge(edge), edge, end, onto);
    if (reconnection.kind === 'refused') return reconnection;
    if (reconnection.kind === 'unchanged') return { kind: 'none' };
    return { kind: 'reconnect', onto, declaration: reconnection.declaration, bend: this.bendOnto(onto) };
  }

  private bendOnto(onto: FlowNode | GhostNode): EdgeBend | null {
    const { host, pulling: { edge, end } } = this;
    const model = host.modelOfEdge(edge);
    const endpoints = edgeEndpointsOf(model, edge);
    if (!endpoints || onto === this.keptNode()) return null;
    const movedTo = inverseTransformRect(isGhost(onto) ? onto.pos : host.rect(onto), host.edgeModelTransform(edge));
    const before = { from: rectCenter(endpoints.from.rect), to: rectCenter(endpoints.to.rect) };
    const after = end === 'start' ? { ...before, from: rectCenter(movedTo) } : { ...before, to: rectCenter(movedTo) };
    return bendKeptInPlace(edgeStyleIn(model, edge).bend, before, after, movedTo);
  }

  private keptNode(): FlowNode | GhostNode {
    const { edge, end } = this.pulling;
    return drawnNodeAt(this.host.modelOfEdge(edge), edge, end === 'start' ? 'end' : 'start');
  }
}
