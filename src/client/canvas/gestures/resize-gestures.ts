// Dragging a corner or a side of the one thing selected: a node, a region, or a drawing or group.
// A handle is part of what it resizes, so one let go without dragging is a click on its owner.

import { drawingGeometryBox, type CanvasDrawing } from '../../../shared/canvas-drawings.js';
import { IMAGE_KIND } from '../../../shared/canvas-image.js';
import { TEXT_KIND, type TextDrawing } from '../../../shared/canvas-text.js';
import { IDENTITY_TRANSFORM, isIdentityTransform, type DrawingTransform } from '../../../shared/drawing-geometry.js';
import type { ContextBlock, FlowNode, Rect } from '../../../shared/flow-format.js';
import { boundsOfRects, snapToCanvasGrid } from '../../../shared/rect-math.js';
import { layoutRegionRectOf, membershipChangesForResize, regionRectOf, type ModelContext } from '../../flow-doc.js';
import type { Point } from '../../geometry.js';
import { selectedNode, selectedRegion } from '../canvas-selection.js';
import { storedDrawingKey, type DrawingSelection } from '../drawing-selection.js';
import {
  applyRegionResize,
  regionRectsWithDrawnResize,
  rollbackRegionResize,
  type RegionResizeSnapshot,
} from '../region-gestures.js';
import { axesOf, type AxisSide, type ResizeHandle } from '../resize-handles.js';
import type { SpaceWarp } from '../space-warp.js';
import { resizedDrawingTransform } from '../stroke-gesture.js';
import type { ViewDrawingSurface } from '../view-drawing-surface.js';
import { clickPressed, hasBecomeDrag, type CanvasGesture, type DragStart, type GestureHost } from './gesture.js';
import { frozenRegionRects } from './move-gesture.js';

export const MIN_NODE_WIDTH = 120;
export const MIN_NODE_HEIGHT = 64;

export class NodeResizeGesture implements CanvasGesture {
  private readonly drag: DragStart;
  private readonly startRect: Rect;
  private readonly scale: number;

  constructor(
    private readonly host: GestureHost,
    private readonly node: FlowNode,
    private readonly handle: ResizeHandle,
    private readonly startWorld: Point,
    screen: Point,
  ) {
    this.drag = { startScreen: screen, moved: false };
    this.startRect = { ...node.pos! };
    this.scale = host.expansionLayer.scaleOf(node);
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.drag, screen)) return;
    this.resizeTo(world);
    this.host.requestRender();
    this.host.actions.viewChanged?.();
  }

  finish(_world: Point, clickCount: number): void {
    if (this.drag.moved) this.host.actions.moveCommitted([this.node]);
    else clickPressed(this.host, selectedNode(this.node), { clickCount, additive: false });
  }

  abandon(): void {
    Object.assign(this.node.pos!, this.startRect);
  }

  private resizeTo(world: Point): void {
    const dx = (world.x - this.startWorld.x) / this.scale;
    const dy = (world.y - this.startWorld.y) / this.scale;
    const start = this.startRect;
    const rect = this.node.pos!;
    const axes = axesOf(this.handle);

    if (axes.x === 1) rect.w = Math.max(MIN_NODE_WIDTH, snapToCanvasGrid(start.w + dx));
    if (axes.y === 1) rect.h = Math.max(MIN_NODE_HEIGHT, snapToCanvasGrid(start.h + dy));
    if (axes.x === -1) {
      const width = Math.max(MIN_NODE_WIDTH, snapToCanvasGrid(start.w - dx));
      rect.x = start.x + start.w - width;
      rect.w = width;
    }
    if (axes.y === -1) {
      const height = Math.max(MIN_NODE_HEIGHT, snapToCanvasGrid(start.h - dy));
      rect.y = start.y + start.h - height;
      rect.h = height;
    }
  }
}

export class RegionResizeGesture implements CanvasGesture {
  private readonly snapshot: RegionResizeSnapshot & DragStart;
  private readonly regionRectsAtStart: Map<ContextBlock, Rect>;
  private readonly warp: SpaceWarp | null;

  constructor(private readonly host: GestureHost, context: ModelContext, handle: ResizeHandle, world: Point, screen: Point) {
    // Copied: the frame of a region with no members is its `pos` object itself, which the resize
    // writes into.
    const displayStartRect = { ...regionRectOf(host.model, context)! };
    this.snapshot = {
      context,
      handle,
      startRect: { ...layoutRegionRectOf(context)! },
      displayStartRect,
      displayRect: { ...displayStartRect },
      startWorld: world,
      hadDrawnArea: context.block.pos !== null,
      startScreen: screen,
      moved: false,
    };
    this.regionRectsAtStart = frozenRegionRects(host.model);
    this.warp = host.model.display?.warp ?? null;
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.snapshot, screen)) return;
    applyRegionResize(this.snapshot, this.layoutPointerAt(world), snapToCanvasGrid);
    // Painted where the warp shows the rectangle now written, so it neither jumps when the drag
    // lands nor parts from the pointer on the way.
    if (this.warp) this.snapshot.displayRect = this.warp.areaToDisplay(this.snapshot.context.block.pos!);
    this.host.requestRender();
    this.host.actions.viewChanged?.();
  }

  finish(_world: Point, clickCount: number): void {
    const { context } = this.snapshot;
    if (!this.snapshot.moved) {
      clickPressed(this.host, selectedRegion(context), { clickCount, additive: false });
      return;
    }
    // Measured against the rectangle the user dragged rather than the drawn union, so shrinking
    // past a member is what shuts it out even though the region still encloses it.
    const changes = membershipChangesForResize(this.host.model, context);
    this.host.actions.regionResized(this.host.regionTargetOf(context), changes);
  }

  abandon(): void {
    rollbackRegionResize(this.snapshot);
  }

  // While a subgraph is unfolded the dragged sides cross a stretched picture: the point given back
  // is as far from the press as those sides have to travel in the file to stay under the pointer.
  private layoutPointerAt(world: Point): Point {
    const { warp } = this;
    if (!warp) return world;
    const { handle, startRect, displayStartRect, startWorld } = this.snapshot;
    const axes = axesOf(handle);
    const resting = draggedCornerOf(startRect, axes);
    const shown = draggedCornerOf(displayStartRect, axes);
    const reached = warp.toLayout({ x: shown.x + world.x - startWorld.x, y: shown.y + world.y - startWorld.y });
    return { x: startWorld.x + reached.x - resting.x, y: startWorld.y + reached.y - resting.y };
  }

  regionRects(): ReadonlyMap<ContextBlock, Rect> {
    return regionRectsWithDrawnResize(this.snapshot, this.regionRectsAtStart);
  }

  regionBeingResized(): RegionResizeSnapshot {
    return this.snapshot;
  }
}

// The corner where the sides a handle drags meet; along an axis it leaves alone, either will do.
function draggedCornerOf(rect: Rect, axes: { x: AxisSide; y: AxisSide }): Point {
  return { x: axes.x === 1 ? rect.x + rect.w : rect.x, y: axes.y === 1 ? rect.y + rect.h : rect.y };
}

// What a drawing's handles resize: a lone drawing, or exactly one whole group.
export interface ResizableDrawings {
  surface: ViewDrawingSurface;
  drawings: DrawingSelection[];
  members: CanvasDrawing[];
}

// An image never distorts, so whatever it is resized with scales evenly by every handle. Text
// scales evenly by a corner, its top or its bottom; a side gives it a width to wrap to instead,
// and strokes resized with it stretch.
function keepsAspectWhenResized(members: readonly CanvasDrawing[], handle: ResizeHandle): boolean {
  if (members.some((drawing) => drawing.kind === IMAGE_KIND)) return true;
  return members.some((drawing) => drawing.kind === TEXT_KIND) && axesOf(handle).y !== 0;
}

// A lone drawing, or every member of one group — all on one surface, all stretched alike. Nothing
// is written until the drag lands, so abandoning it only stops the preview.
export class DrawingResizeGesture implements CanvasGesture {
  private readonly drag: DragStart;
  private readonly drawings: DrawingSelection[];
  private readonly storedKeys: string[];
  // The drawings' combined geometry when the drag began, in their own model's units.
  private readonly startBox: Rect;
  // Any text among them keeps its proportions, and so does everything resized with it.
  private readonly keepAspect: boolean;
  // How far a sideways stretch may narrow them: no text among them narrower than one letter.
  private readonly smallestScaleX: number;
  private readonly scale: number;
  private transform: DrawingTransform = IDENTITY_TRANSFORM;

  constructor(
    private readonly host: GestureHost,
    resizable: ResizableDrawings,
    private readonly handle: ResizeHandle,
    private readonly startWorld: Point,
    screen: Point,
  ) {
    const texts = resizable.members.filter((drawing): drawing is TextDrawing => drawing.kind === TEXT_KIND);
    this.drag = { startScreen: screen, moved: false };
    this.drawings = resizable.drawings;
    this.storedKeys = resizable.drawings.map((drawing) => storedDrawingKey(drawing.model, drawing.id));
    this.startBox = boundsOfRects(resizable.members.map(drawingGeometryBox))!;
    this.keepAspect = keepsAspectWhenResized(resizable.members, handle);
    this.smallestScaleX = Math.min(1, Math.max(0, ...texts.map((text) => text.size / text.box.w)));
    this.scale = resizable.surface.transform.scale;
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.drag, screen)) return;
    const localDelta = {
      x: (world.x - this.startWorld.x) / this.scale,
      y: (world.y - this.startWorld.y) / this.scale,
    };
    this.transform = resizedDrawingTransform(this.startBox, this.handle, localDelta, {
      keepAspect: this.keepAspect,
      smallestScaleX: this.smallestScaleX,
    });
    this.host.requestRender();
  }

  finish(): void {
    if (this.drag.moved && !isIdentityTransform(this.transform)) this.host.actions.resizeDrawings(this.drawings, this.transform);
  }

  abandon(): void {}

  drawingTransforms(): ReadonlyMap<string, DrawingTransform> {
    return new Map(this.storedKeys.map((key) => [key, this.transform]));
  }
}
