// A gesture is what one press of the pointer becomes: a drag that moves, resizes, draws or sweeps
// something, or the camera following the pointer. Each kind is one object answering the same few
// questions — what a pointer move does to it, what letting go of it means, what abandoning it has
// to put back, and what of the scene is painted differently while it is under way. The view holds
// at most one, starts it from what a press landed on, and asks it those questions without knowing
// which kind it holds; so a new gesture is one class here, and nothing in the view names it but the
// press that starts it.
//
// A gesture reaches the canvas only through `GestureHost`, which is everything a gesture may ask of
// the view.

import type { CanvasDrawing } from '../../../shared/canvas-drawings.js';
import type { DrawingTransform } from '../../../shared/drawing-geometry.js';
import type { ContextBlock, FlowNode, Rect } from '../../../shared/flow-format.js';
import type { FlowModel, GhostNode, ModelContext, ModelEdge } from '../../flow-doc.js';
import { distanceBetween, type Point } from '../../geometry.js';
import type { View } from '../camera-transition.js';
import type { CanvasSelection, Selected, SelectedOf } from '../canvas-selection.js';
import type { CanvasActions, CanvasCursor, DrawStyle, RegionTarget } from '../canvas-view.js';
import type { DrawingSelection } from '../drawing-selection.js';
import type { EdgeRouteOverrides } from '../edge-layout.js';
import type { ExpansionLayer, FrameTransform } from '../expansion.js';
import type { BadgeHit } from '../node-badges.js';
import type { ScaleLimits } from '../pinch-gesture.js';
import type { RegionResizeSnapshot } from '../region-gestures.js';
import type { ScenePainter } from '../scene-painter.js';
import type { RestingRegion } from '../stretched-layout.js';
import type { ViewDrawingSurface } from '../view-drawing-surface.js';

export interface CanvasGesture {
  // Carries the gesture on to where the pointer now is.
  extend(world: Point, screen: Point): void;
  // Letting go: a drag that got under way is written, and a press that never became one is a click
  // on what was pressed.
  finish(world: Point, clickCount: number): void;
  // Puts back whatever the gesture changed while it was under way. A gesture that only paints a
  // preview and writes on release has nothing to put back.
  abandon(): void;

  // The camera is all it moves, so Escape has nothing of it to cancel.
  readonly movesOnlyTheCamera?: boolean;
  // The cursor shown while it is under way, where that is not the tool's.
  readonly cursor?: CanvasCursor;
  // Ports stay drawn while it is under way: the nodes an edge could be drawn to show theirs.
  readonly keepsPortsShown?: boolean;

  // What of the scene is painted differently while the gesture is under way; each is left out by a
  // gesture that leaves it alone.
  regionRects?(): ReadonlyMap<ContextBlock, Rect>;
  regionBeingResized?(): RegionResizeSnapshot;
  // A graph's regions as letting go now would leave them. Around an unfolded subgraph, where a node
  // is shown depends on which regions it is in, so what is dragged is laid out by these.
  regionsIfLetGo?(model: FlowModel): RestingRegion[];
  // How far each drawing it carries has been moved or stretched so far, by stored key.
  drawingTransforms?(): ReadonlyMap<string, DrawingTransform>;
  // Drawings painted in place of the stored ones, by stored key.
  drawingReplacements?(): ReadonlyMap<string, CanvasDrawing> | null;
  edgeRoutes?(): EdgeRouteOverrides | null;
  // Chrome of its own, drawn over the scene in world units.
  paintOverlay?(ctx: CanvasRenderingContext2D, painter: ScenePainter): void;
}

export interface GestureHost {
  readonly actions: CanvasActions;
  readonly model: FlowModel;
  // The live camera: a gesture that moves it writes into it.
  readonly view: View;
  readonly zoomLimits: ScaleLimits;
  readonly expansionLayer: ExpansionLayer;
  readonly selected: CanvasSelection;
  readonly drawStyle: DrawStyle;
  requestRender(): void;
  // A short message beside the pointer, for a drag that could not do what it was let go to do.
  flashNotice(text: string): void;
  setViewNow(view: View): void;
  // Every pointer currently down, at its latest position on the canvas.
  pointerPositions(): ReadonlyMap<number, Point>;

  hitNode(world: Point): FlowNode | null;
  hitGhost(world: Point): GhostNode | null;
  hitBadge(world: Point): BadgeHit | null;
  isFrameBackground(node: FlowNode, world: Point): boolean;
  rect(node: FlowNode): Rect;
  outlinePointToward(node: FlowNode, toward: Point): Point;
  screenScaleOf(node: FlowNode): number;
  creationTargetAt(world: Point): { frameHost: FlowNode | null; point: Point; screenPixelsPerUnit: number };

  select(node: FlowNode): void;
  selectRegion(name: string): void;
  selectOnly(item: Selected): void;
  addToSelection(item: Selected): void;
  removeFromSelection(item: Selected): void;
  isSelected(item: Selected): boolean;

  drawingSurfaces(): ViewDrawingSurface[];
  groupOfDrawing(drawing: DrawingSelection): string[];
  isInsideMovingFrame(host: FlowNode | null, moving: ReadonlySet<FlowNode>): boolean;
  regionTargetOf(context: ModelContext): RegionTarget;
  pointInEdgeModel(edge: ModelEdge, world: Point): Point;
  modelOfEdge(edge: ModelEdge): FlowModel;
  edgeModelTransform(edge: ModelEdge): FrameTransform;
}

// What a drag carries when it starts on one: everything selectable but an edge, which is bent by
// its grip instead.
export type Movable = SelectedOf<'node' | 'region' | 'drawing'>;

export const DRAG_THRESHOLD_PX = 4;

// Every gesture that drags something starts out as a press, and becomes a drag only once the
// pointer has travelled DRAG_THRESHOLD_PX (`hasBecomeDrag`). Until then nothing moves, resizes or
// is written, and letting go is a click on whatever was pressed.
export interface DragStart {
  startScreen: Point;
  moved: boolean;
}

export function hasBecomeDrag(gesture: DragStart, screen: Point): boolean {
  if (!gesture.moved && distanceBetween(screen, gesture.startScreen) < DRAG_THRESHOLD_PX) return false;
  gesture.moved = true;
  return true;
}

// A click on something selectable — also what a handle or grip let go without dragging is: it is
// part of what it reshapes, so the click is on its owner. The second click of a double-click is the
// double-click's own, and a shift-click only gathers a selection: an editor opened by one would
// cover what is to be added next.
export function clickPressed(host: GestureHost, pressed: Selected, { clickCount, additive }: { clickCount: number; additive: boolean }): void {
  if (clickCount >= 2 || additive || pressed.kind === 'drawing') return;
  if (pressed.kind === 'region') host.actions.regionClicked(host.regionTargetOf(pressed.context));
  else if (pressed.kind === 'edge') host.actions.edgeClicked(pressed.edge);
  else host.actions.nodeClicked(pressed.node);
}
