// The gestures that start on bare canvas, or on something that is not there yet: sweeping out a new
// node or region, placing text, sweeping a marquee, and pressing a ghost.

import type { Rect } from '../../../shared/flow-format.js';
import { rectContainsRect, snapToCanvasGrid } from '../../../shared/rect-math.js';
import { displayRectOf, regionRectOf, type GhostNode } from '../../flow-doc.js';
import { normalizedRect, rectsIntersect, type Point } from '../../geometry.js';
import { selectedDrawing, selectedNode, selectedRegion } from '../canvas-selection.js';
import { drawingsInsideRect } from '../drawing-hit-test.js';
import { inverseTransformRect } from '../expansion.js';
import { surfaceKeyOf } from '../view-drawing-surface.js';
import { hasBecomeDrag, type CanvasGesture, type DragStart, type GestureHost } from './gesture.js';
import { drawDashedRect, drawMarquee } from './gesture-overlays.js';
import { MIN_NODE_HEIGHT, MIN_NODE_WIDTH } from './resize-gestures.js';

// Below this the drawn rectangle reads as a stray click rather than a deliberate node.
const CREATE_MIN_SCREEN_WIDTH = 14;
const CREATE_MIN_SCREEN_HEIGHT = 10;

// What a press with a creating tool makes. Text is placed where the press was, so a drag with the
// text tool sweeps nothing out.
export type CreatingTool = 'node' | 'context' | 'text';

export class CreateGesture implements CanvasGesture {
  private rect: Rect | null = null;

  // `finishesNaming`: the press closed a name being typed on the canvas. Clicking away is how that is
  // finished, so such a click makes nothing of its own; a drag still means what it draws.
  constructor(
    private readonly host: GestureHost,
    private readonly tool: CreatingTool,
    private readonly startWorld: Point,
    private readonly finishesNaming: boolean,
  ) {}

  extend(world: Point): void {
    if (this.tool === 'text') return;
    this.rect = normalizedRect(this.startWorld, world);
    this.host.requestRender();
  }

  // A drawn rectangle belongs to the graph its drag started in. Crossing a frame boundary
  // makes the intended graph ambiguous — and would silently create a node whose drawn size
  // means something else in the graph it lands in — so such a drag creates nothing.
  finish(world: Point): void {
    const { host } = this;
    if (this.tool === 'text') {
      // Text goes where the press was: the top-left of its first line, in the graph under the point.
      const target = host.creationTargetAt(this.startWorld);
      host.actions.placeText(target.point, target.frameHost);
      return;
    }
    if (!this.rect || !this.isBigEnoughToCreate(this.rect)) {
      if (this.tool === 'node' && !this.finishesNaming) this.quickCreateNodeAtPress();
      return;
    }
    const startFrame = host.expansionLayer.frameAt(this.startWorld);
    const endFrame = host.expansionLayer.frameAt(world);
    if ((startFrame?.host ?? null) !== (endFrame?.host ?? null)) return;
    const rect = snappedCreateRect(startFrame ? inverseTransformRect(this.rect, startFrame.transform) : this.rect);
    if (this.tool !== 'context') {
      host.actions.createNode(rect, startFrame?.host ?? null);
      return;
    }
    // Membership is what the drawing meant: every node the rectangle encloses joins, measured in
    // the coordinates of the graph that will own the block (R9).
    const model = startFrame?.model ?? host.model;
    const enclosed = model.nodes.filter((node) => rectContainsRect(rect, displayRectOf(model, node)));
    host.actions.createRegion(rect, startFrame?.host ?? null, enclosed.map((node) => node.name));
  }

  // A click, or a drag too small to have drawn a node, asks for one all the same: of the usual
  // size, around where the press was — what a double-click makes.
  private quickCreateNodeAtPress(): void {
    const target = this.host.creationTargetAt(this.startWorld);
    this.host.actions.quickCreateNode(target.point, target.frameHost);
  }

  abandon(): void {}

  paintOverlay(ctx: CanvasRenderingContext2D): void {
    if (this.rect) drawDashedRect(ctx, this.rect, this.host.view.scale);
  }

  private isBigEnoughToCreate(rect: Rect): boolean {
    const { scale } = this.host.view;
    return rect.w * scale > CREATE_MIN_SCREEN_WIDTH && rect.h * scale > CREATE_MIN_SCREEN_HEIGHT;
  }
}

function snappedCreateRect(rect: Rect): Rect {
  return {
    x: snapToCanvasGrid(rect.x),
    y: snapToCanvasGrid(rect.y),
    w: Math.max(MIN_NODE_WIDTH, snapToCanvasGrid(rect.w)),
    h: Math.max(MIN_NODE_HEIGHT, snapToCanvasGrid(rect.h)),
  };
}

export class MarqueeGesture implements CanvasGesture {
  private rect: Rect | null = null;

  constructor(private readonly host: GestureHost, private readonly startWorld: Point) {}

  extend(world: Point): void {
    this.rect = normalizedRect(this.startWorld, world);
    this.host.requestRender();
  }

  finish(): void {
    if (this.rect) this.selectInside(this.rect);
  }

  abandon(): void {}

  paintOverlay(ctx: CanvasRenderingContext2D): void {
    if (this.rect) drawMarquee(ctx, this.rect, this.host.view.scale);
  }

  // Marquee reaches into unfolded frames, but a node is skipped when one of its host
  // frames is also caught — dragging a frame already carries its contents. Regions join only
  // when the marquee encloses their whole frame: a region is a large mostly-empty area, and a
  // grazing drag must not claim it (R50).
  private selectInside(rect: Rect): void {
    const { host } = this;
    const { model, expansionLayer } = host;
    const candidates = expansionLayer.locus ? [...expansionLayer.locus.keys()] : model.nodes;
    for (const node of candidates) {
      if (rectsIntersect(rect, host.rect(node))) host.addToSelection(selectedNode(node));
    }
    const caughtNodes = new Set(host.selected.nodes());
    for (const node of caughtNodes) {
      if (host.isInsideMovingFrame(expansionLayer.hostOf(node), caughtNodes)) host.removeFromSelection(selectedNode(node));
    }
    for (const context of model.contexts) {
      const frame = regionRectOf(model, context);
      if (frame && rectContainsRect(rect, frame)) host.addToSelection(selectedRegion(context));
    }
    const surfaces = host.drawingSurfaces();
    const selectedNodes = new Set(host.selected.nodes());
    for (const drawing of drawingsInsideRect(surfaces, rect)) {
      const surface = surfaces.find((candidate) => candidate.model === drawing.model)!;
      if (host.isInsideMovingFrame(surface.host, selectedNodes)) continue;
      host.addToSelection(selectedDrawing(drawing, surfaceKeyOf(surface)));
    }
  }
}

// A ghost is made real by a click, so a press that is dragged away, or abandoned, makes nothing.
export class GhostPressGesture implements CanvasGesture {
  private readonly drag: DragStart;

  constructor(private readonly host: GestureHost, private readonly ghost: GhostNode, screen: Point) {
    this.drag = { startScreen: screen, moved: false };
  }

  extend(_world: Point, screen: Point): void {
    hasBecomeDrag(this.drag, screen);
  }

  finish(): void {
    if (!this.drag.moved) this.host.actions.materializeGhost(this.ghost);
  }

  abandon(): void {}
}
