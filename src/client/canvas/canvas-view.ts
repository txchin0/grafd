// The canvas as an interactive surface: the pan/zoom transform, the active tool, hover and
// selection state, in-flight pointer gestures, hit-testing, and the camera animations for
// subgraph navigation. Every document mutation is delegated to the `actions` callbacks
// supplied by main.ts.
//
// Drawing the scene itself belongs to ScenePainter, which this builds fresh for each render
// pass; what stays here is the editing chrome the painter must not know about — selection
// outlines, ports, the marquee, the in-flight edge and the stroke under the pen.
//
// The ExpansionLayer decorates each model with per-frame display geometry (`model.display`).
// Read a node's rect through `displayRectOf`, never its authored `pos`, or an unfolded frame
// measures at its collapsed size and warp offsets are ignored.

// Resolved by the import map in index.html to the served copy of rough.esm.js.
import rough from 'roughjs';
import type { ContextBlock, FlowDocument, FlowNode, Rect } from '../../shared/flow-format.js';
import { DEFAULT_ROUGHNESS } from '../../shared/manifest.js';
import {
  DEFAULT_STROKE_WIDTH,
  STROKE_LINE_WIDTHS,
  drawingBounds,
  drawingGeometryBox,
  transformedDrawing,
  type CanvasDrawing,
  type StrokeWidth,
} from '../../shared/canvas-drawings.js';
import {
  IDENTITY_TRANSFORM,
  isIdentityTransform,
  translationBy,
  type DrawingTransform,
} from '../../shared/drawing-geometry.js';
import { TEXT_KIND, type TextDrawing } from '../../shared/canvas-text.js';
import { IMAGE_KIND } from '../../shared/canvas-image.js';
import { canvasLineMeasurer, drawingAsCarried, type LineMeasurer } from './text-drawing-layout.js';
import {
  displayRectOf,
  displayRects,
  findNodeById,
  isSameEdge,
  framesOfUndrawnRegions,
  keepEmptiedRegionsInPlace,
  layoutRegionRectOf,
  membersAfterChanges,
  membershipChangesForCombinedMove,
  membershipChangesForResize,
  regionRectOf,
  type FlowModel,
  type GhostNode,
  type MembershipChange,
  type ModelContext,
  type ModelEdge,
} from '../flow-doc.js';
import {
  distanceBetween,
  easeInOutCubic,
  lerp,
  normalizedRect,
  rectCenter,
  rectContains,
  rectsIntersect,
  type Point,
} from '../geometry.js';
import { boundsOfRects, padRect, rectContainsRect, snapToCanvasGrid } from '../../shared/rect-math.js';
import { distanceToEdgePath, type EdgeGeometry } from './edge-path.js';
import { drawnShapeOf, edgeEndpointsOf, edgePathBounds, type EdgeRouteOverrides, type EdgeGeometryMap } from './edge-layout.js';
import {
  EDGE_END_HIT_RADIUS_PX,
  beginEdgeEnd,
  detachedArrowPoints,
  detachedArrowStyle,
  edgeEndOverridesOf,
  extendEdgeEnd,
  type EdgeEndGesture,
} from './edge-end-gesture.js';
import {
  beginArrowEnd,
  beginArrowGesture,
  extendArrowEnd,
  extendArrowGesture,
  type ArrowEndGesture,
  type ArrowGesture,
} from './arrow-gesture.js';
import { ARROW_KIND, DEFAULT_ARROW_END_HEAD, DEFAULT_ARROW_LINE, DEFAULT_ARROW_START_HEAD, withArrowEnd, type ArrowDrawing } from '../../shared/canvas-arrow.js';
import {
  beginEdgeBend,
  bendOverridesOf,
  extendEdgeBend,
  gripContains,
  type EdgeBendGesture,
} from './edge-bend-gesture.js';
import { canBendAlong } from './edge-bend.js';
import type { EdgeBend, EdgeEnd } from '../../shared/canvas-edge-style.js';
import { shapeBorderPointToward, shapeTextBox } from './node-shapes.js';
import { BADGE_HIT_RADIUS, nodeBadges, type BadgeHit } from './node-badges.js';
import { ScenePainter } from './scene-painter.js';
import {
  FRAME_TITLE_FONT_PX,
  descriptionBandOf,
  frameTitleBand,
  layOutNodeText,
  nodeTypography,
  regionLabelBand,
  titleBandOf,
  type NodeTextLayout,
} from './node-metrics.js';
import { edgeStyleIn, nodeTextSizeIn } from '../model-visuals.js';
import {
  applyCombinedMove,
  applyRegionResize,
  movingRegionGroupFor,
  regionRectDuringResize,
  regionRectsWithDrawnMove,
  regionRectsWithDrawnResize,
  rollbackCombinedMove,
  rollbackRegionResize,
  type CombinedMoveSnapshot,
  type MoveReference,
  type RegionResizeSnapshot,
} from './region-gestures.js';
import { hitRegionAt } from './region-hit-test.js';
import { hitDrawingAt, drawingsInsideRect, worldBoundsOf, type DrawingSurface } from './drawing-hit-test.js';
import {
  storedDrawingKey,
  type DrawingMove,
  type DrawingSelection,
  type StoredDrawing,
} from './drawing-selection.js';
import {
  CanvasSelection,
  selectedDrawing,
  selectedEdge,
  selectedNode,
  selectedRegion,
  type Selected,
  type SelectedOf,
  type SelectionResolvers,
} from './canvas-selection.js';
import {
  beginStrokeGesture,
  extendStrokeGesture,
  finishedStrokePoints,
  resizedDrawingTransform,
  type StrokeGesture,
} from './stroke-gesture.js';
import { drawingInkColor, inkStroke } from './stroke-painter.js';
import {
  HANDLE_HIT_RADIUS_PX,
  axesOf,
  handleFrameAround,
  hitResizeHandle,
  resizeHandlePointsOf,
  selectionHandleOrigins,
  type HandleFrame,
  type ResizeHandle,
} from './resize-handles.js';
// A live object refilled in place on every theme change, never reassigned.
import { canvasPalette } from '../theme.js';
import {
  cameraLinkFittingModelIntoRect,
  cameraLinkFromInlineModel,
  childViewLinkedTo,
  interpolateView,
  modelContentBounds,
  parentViewLinkedTo,
  type CameraLink,
  type View,
  type ViewportSize,
} from './camera-transition.js';
import {
  pinchCenter,
  pinchDistance,
  viewForPinch,
  type PinchAnchor,
} from './pinch-gesture.js';
import { WheelIntentReader, ZOOM_STEP_FACTOR } from './wheel-intent.js';
import { GridPainter } from './grid-painter.js';
import { createImageCache, decodeImageInBrowser, type ImageCache, type ImageDecoder } from './image-cache.js';
import {
  inverseTransformPoint,
  modelsOnScreen,
  inverseTransformRect,
  transformPoint,
  transformRect,
  type ExpansionLayer,
  type FrameExpansion,
  type FrameTransform,
} from './expansion.js';

export type { CameraLink, View, ViewportSize } from './camera-transition.js';
export { childViewLinkedTo, interpolateView, parentViewLinkedTo } from './camera-transition.js';

export type Tool = 'select' | 'node' | 'context' | 'draw' | 'text' | 'arrow';

// What the pen draws with: a colour slot or `#rrggbb` (null for the theme's ink) and a width.
export interface DrawStyle {
  color: string | null;
  width: StrokeWidth;
}

// The drawings on screen as the view lays them out: a model, where it sits in the world, and the
// frame host it is unfolded under (null for the top-level graph).
interface ViewDrawingSurface extends DrawingSurface {
  host: FlowNode | null;
}

// A text as the view has laid it out: in its graph's units, with the transform to world units.
export interface LaidOutText {
  text: TextDrawing;
  transform: FrameTransform;
  selection: DrawingSelection;
}

// The selection when it is exactly one thing (soleSelection): one node, region or edge, or the
// drawings a handle resizes as one.
type SoleSelection =
  | SelectedOf<'node' | 'region' | 'edge'>
  | { kind: 'drawings'; resizable: ResizableDrawings };

// What a drag carries when it starts on one: everything selectable but an edge, which is bent by
// its grip instead.
type Movable = SelectedOf<'node' | 'region' | 'drawing'>;

// What a drawing's handles resize: a lone drawing, or exactly one whole group.
interface ResizableDrawings {
  surface: ViewDrawingSurface;
  drawings: DrawingSelection[];
  members: CanvasDrawing[];
}

// A drawing a move gesture carries, once per stored drawing however many frames show it.
interface MovingDrawing {
  drawing: DrawingSelection;
  storedKey: string;
  scale: number;
}

// Every gesture that drags something starts out as a press, and becomes a drag only once the
// pointer has travelled DRAG_THRESHOLD_PX (`hasBecomeDrag`). Until then nothing moves, resizes or
// is written, and letting go is a click on whatever was pressed.
interface DragStart {
  startScreen: Point;
  moved: boolean;
}

type MoveGesture = CombinedMoveSnapshot & DragStart & {
  type: 'move';
  pressed: Movable;
  pressedBadge: BadgeHit | null;
  // Shift added the pressed thing to the selection, so a click that ends here keeps the rest.
  additive: boolean;
  // The explicitly selected nodes — what membership measures as "free" nodes — as distinct
  // from the members a moving region carries along.
  selectedNodes: FlowNode[];
  regionRects: Map<ContextBlock, Rect>;
  // The frame each region without a drawn area had in the file's layout, which it keeps if the
  // move takes away its last member (R18a). `regionRects` are frames as painted, warp included.
  undrawnRegionFrames: Map<ContextBlock, Rect>;
  movingDrawings: MovingDrawing[];
  // How far each carried drawing has travelled so far, in its own model's units, keyed by its
  // stored key. Painted as an offset; the layer is written only when the drag lands.
  drawingOffsets: Map<string, Point>;
  startWorld: Point;
};

type Gesture =
  | { type: 'pan'; startView: View; startScreen: Point }
  | ({ type: 'edge'; from: FlowNode; toWorld: Point; hoverTarget: FlowNode | null; additive: boolean } & DragStart)
  | ({ type: 'resize'; node: FlowNode; handle: ResizeHandle; startRect: Rect; startWorld: Point; scale: number } & DragStart)
  | MoveGesture
  | (RegionResizeSnapshot & DragStart & {
      type: 'region-resize';
      frozenRegionRects: Map<ContextBlock, Rect>;
    })
  | { type: 'create'; tool: Tool; startWorld: Point; startScreen: Point; rect: Rect | null }
  | { type: 'marquee'; startWorld: Point; rect: Rect | null }
  | StrokeGesture
  | (DragStart & {
      type: 'drawing-resize';
      // A lone drawing, or every member of one group — all on one surface, all stretched alike.
      drawings: DrawingSelection[];
      storedKeys: string[];
      handle: ResizeHandle;
      // The drawings' combined geometry when the drag began, in their own model's units.
      startBox: Rect;
      // Any text among them keeps its proportions, and so does everything resized with it.
      keepAspect: boolean;
      // How far a sideways stretch may narrow them: no text among them narrower than one letter.
      smallestScaleX: number;
      startWorld: Point;
      scale: number;
      transform: DrawingTransform;
    })
  | EdgeBendGesture
  | EdgeEndGesture
  | ArrowGesture
  | ArrowEndGesture
  // A ghost is made real by a click, so a press that is dragged away, or abandoned, makes nothing.
  | ({ type: 'ghost-press'; ghost: GhostNode } & DragStart)
  | { type: 'pinch'; pointers: [number, number]; start: PinchAnchor };

// What a press at a point lands on, in the order a press settles it: the affordances of what is
// already selected, then what is drawn on the canvas, then the canvas itself. The press, the hover
// cursor and the context menu all read this one answer (`pressTargetAt`), so the cursor cannot
// promise what a press would not do, and a kind of thing added here reaches every reader at once.
type PressTarget =
  | { kind: 'edge-end-handle'; edge: ModelEdge; end: EdgeEnd }
  | { kind: 'arrow-end-handle'; drawing: DrawingSelection; end: EdgeEnd }
  | { kind: 'port'; node: FlowNode; port: Point }
  | { kind: 'drawing-handle'; resizable: ResizableDrawings; handle: ResizeHandle }
  | { kind: 'selected-edge-grip'; edge: ModelEdge }
  | { kind: 'node-handle'; node: FlowNode; handle: ResizeHandle }
  | { kind: 'region-handle'; context: ModelContext; handle: ResizeHandle }
  | { kind: 'node'; node: FlowNode; badge: BadgeHit | null }
  | { kind: 'ghost'; ghost: GhostNode }
  | { kind: 'edge'; edge: ModelEdge; atGrip: boolean }
  | { kind: 'region'; context: ModelContext }
  | { kind: 'drawing'; drawing: DrawingSelection }
  | { kind: 'canvas' };

export type PressTargetKind = PressTarget['kind'];

// The handles a sole selection resizes by (R52) — its corners, and the whole length of each side —
// and the outline they sit on, which is the one its selection is drawn with. Drawing them,
// pressing them and listing them (`affordances`) all ask `cornerHandles`.
type CornerHandles =
  | { kind: 'node-handle'; node: FlowNode; frame: HandleFrame }
  | { kind: 'region-handle'; context: ModelContext; frame: HandleFrame }
  | { kind: 'drawing-handle'; resizable: ResizableDrawings; frame: HandleFrame };

// Something the selection, or the node under the pointer, offers a press beyond the object
// itself: a port, a corner or side handle, a bend grip.
export interface Affordance {
  kind: Extract<PressTargetKind, 'port' | CornerHandles['kind'] | 'selected-edge-grip' | 'edge-end-handle' | 'arrow-end-handle'>;
  point: Point;
  // Which corner or side, for a resize handle.
  handle?: ResizeHandle;
}

export type CanvasCursor =
  | 'default'
  | 'crosshair'
  | 'pointer'
  | 'move'
  | 'nwse-resize'
  | 'nesw-resize'
  | 'ew-resize'
  | 'ns-resize'
  | 'grab'
  | 'text';

// Whether a cursor promises that a drag starting under it carries what is there — moves,
// resizes or bends it — rather than clicking, creating, sweeping a marquee or panning. The session
// tests hold every cursor to this, so a cursor added above has to say which it is.
export const CURSOR_GRABS: Record<CanvasCursor, boolean> = {
  default: false,
  crosshair: false,
  pointer: false,
  move: true,
  'nwse-resize': true,
  'nesw-resize': true,
  'ew-resize': true,
  'ns-resize': true,
  grab: false,
  text: false,
};

// A move is measured on what was pressed, so that is what lands on the grid.
function moveReferenceOf(pressed: MoveGesture['pressed']): MoveReference {
  if (pressed.kind === 'node') return { node: pressed.node };
  if (pressed.kind === 'region') return { block: pressed.context.block };
  return null;
}

// What pressing the target does, shown before the press: a grab cursor drags what is under it, a
// pointer is a click with a meaning of its own, and bare canvas shows the tool. Exhaustive, so a
// new kind of target does not compile until it has a cursor.
function cursorFor(target: PressTarget, canvasCursor: CanvasCursor): CanvasCursor {
  switch (target.kind) {
    case 'port':
      return 'crosshair';
    case 'drawing-handle':
    case 'node-handle':
    case 'region-handle':
      return resizeCursorOf(target.handle);
    case 'selected-edge-grip':
    case 'edge-end-handle':
    case 'arrow-end-handle':
    case 'region':
    case 'drawing':
      return 'move';
    case 'node':
      return target.badge ? 'pointer' : 'move';
    case 'ghost':
      return 'pointer';
    case 'edge':
      return target.atGrip ? 'move' : 'default';
    case 'canvas':
      return canvasCursor;
  }
}

// Ends a switch over every kind of target, so a new kind does not compile until it is answered.
function unknownPressTarget(target: never): never {
  throw new Error(`No press target ${(target as PressTarget).kind}`);
}

// Ends a switch over every kind of gesture the same way.
function unknownGesture(gesture: never): never {
  throw new Error(`No gesture ${(gesture as Gesture).type}`);
}

// The cursor that shows which way a handle resizes.
function resizeCursorOf(handle: ResizeHandle): CanvasCursor {
  const axes = axesOf(handle);
  if (axes.y === 0) return 'ew-resize';
  if (axes.x === 0) return 'ns-resize';
  return axes.x === axes.y ? 'nwse-resize' : 'nesw-resize';
}

interface HeldScene {
  model: FlowModel;
  view: View;
  diveDepth: number;
}

interface DrawnNodeText {
  model: FlowModel;
  expansion: FrameExpansion | null;
  textBox: Rect;
  toWorld(rect: Rect): Rect;
}

type SceneTransition =
  | { phase: 'hold'; outgoing: HeldScene }
  | {
      phase: 'run';
      mode: 'in' | 'out';
      outgoing: HeldScene;
      incoming: { model: FlowModel };
      parentFrom: View;
      parentTo: View;
      incomingEnd: View;
      nodeRect: Rect;
      link: CameraLink;
      inlineAnchor: FrameTransform | null;
      childDrawnByParent: boolean;
      bounds: ViewportSize;
      duration: number;
      startTime: number;
      resolve: () => void;
    };

// What a released port-drag meant. The view classifies the release; main.ts turns the
// classification into document edits. Several members describe an edge that is not the one the
// pointer drew: a drag between a frame and the graph around it resolves to a single-level
// subgraph refinement declared on the frame's host.
//
// Points travel in the coordinate space of the graph that will own the new node — world space
// at the top level, frame-local whenever a host comes with them.
export type EdgeDrop =
  // Released back on the node the drag started from.
  | { kind: 'source' }
  // No single-level edge can express this release, so it creates nothing.
  | { kind: 'rejected' }
  // Both ends share a graph: an ordinary edge.
  | { kind: 'node'; target: FlowNode }
  // §5.7 target-side: declared on `target`, the frame's host, naming a node inside it.
  | { kind: 'into-frame'; target: FlowNode; innerName: string }
  // §5.8 source-side: declared on `host`, which owns the frame the drag left, naming the inner
  // node it started from. The edge lives in the parent graph, not inside the subgraph.
  | { kind: 'out-of-frame'; target: FlowNode; host: FlowNode; innerName: string }
  // Released on an unresolved edge target: materialize that ghost and join it.
  | { kind: 'ghost'; ghost: GhostNode }
  // Empty canvas at the top level: create a node where it landed and join it.
  | { kind: 'empty'; point: Point }
  // Empty canvas inside the frame the drag left: a sibling in that subgraph.
  | { kind: 'empty-inner'; host: FlowNode; point: Point }
  // Empty canvas one level out, in the graph that owns the frame (§5.8).
  | { kind: 'empty-outer'; host: FlowNode; innerName: string; point: Point };

// The three releases that attach to a node already on the canvas, and so light it up under the
// cursor while the drag is live.
function dropAttachesToNode(drop: EdgeDrop): boolean {
  return drop.kind === 'node' || drop.kind === 'into-frame' || drop.kind === 'out-of-frame';
}

// Rects and points reaching these callbacks are expressed in the coordinate space of the
// graph that will own the new node — world space at the top level, frame-local space
// whenever a frame host comes with them.
export interface CanvasActions {
  createNode(rect: Rect, frameHost: FlowNode | null): void;
  quickCreateNode(point: Point, frameHost: FlowNode | null): void;
  nodeClicked(node: FlowNode): void;
  canvasClicked(): void;
  // Membership changes and the drawings dragged along travel with the move so the whole drag
  // lands as one undo step (R19). A resize reports neither: it changes a node's size, never which
  // region it was dropped into. A drag of drawings alone reports no nodes.
  moveCommitted(nodes: FlowNode[], membershipChanges?: MembershipChange[], drawingMoves?: DrawingMove[]): void;
  // A region gesture writes the blocks' own rectangles in place, the positions of the members
  // they carried, the drawings dragged along and whatever membership they swept up — one action,
  // so one undo step. A mixed selection move reports every moved region, not only the one that
  // was pressed.
  regionMoved(
    regions: RegionTarget[],
    movedNodes: FlowNode[],
    membershipChanges: MembershipChange[],
    drawingMoves: DrawingMove[],
  ): void;
  // Points are in the coordinate space of the graph that will own the stroke.
  createStroke(points: Point[], frameHost: FlowNode | null, style: DrawStyle): void;
  // One transform for every drawing, in their own model's units.
  resizeDrawings(drawings: DrawingSelection[], transform: DrawingTransform): void;
  regionResized(region: RegionTarget, membershipChanges: MembershipChange[]): void;
  createRegion(rect: Rect, frameHost: FlowNode | null, memberNames: string[]): void;
  regionClicked(region: RegionTarget): void;
  completeEdge(fromNode: FlowNode, drop: EdgeDrop): void;
  editEdge(edge: ModelEdge): void;
  // Null takes the bend away, returning the edge to its automatic route.
  bendEdge(edge: ModelEdge, bend: EdgeBend | null): void;
  // Pins the angle one end of the edge meets its node at.
  pinEdgeEnd(edge: ModelEdge, end: EdgeEnd, angle: number): void;
  // Takes the edge out of the .flow and leaves a free arrow running from `points[0]` to
  // `points[1]` in its place, in the coordinate space of the graph the edge is drawn in.
  detachEdge(edge: ModelEdge, points: [Point, Point], frameHost: FlowNode | null): void;
  // Points are in the coordinate space of the graph that will own the arrow.
  createArrow(points: [Point, Point], frameHost: FlowNode | null, style: DrawStyle): void;
  // `point` is in the arrow's own model's units.
  moveArrowEnd(drawing: DrawingSelection, end: EdgeEnd, point: Point): void;
  editNodeTitle(node: FlowNode): void;
  editNodeDescription(node: FlowNode): void;
  // The text tool pressed bare canvas here, in the coordinate space of the graph that will own
  // the text. Nothing is written until the text is typed.
  placeText(point: Point, frameHost: FlowNode | null): void;
  editText(drawing: DrawingSelection): void;
  editRegionTitle(region: RegionTarget): void;
  openExpand(node: FlowNode): void;
  toggleExpand(node: FlowNode): void;
  materializeGhost(ghost: GhostNode): void;
  contextMenu(target: ContextTarget, screenPoint: Point): void;
  viewChanged?(): void;
  afterRender?(): void;
}


export interface TitlePlacement {
  rect: Rect;
  fontPx: number;
  align: 'center' | 'left';
  color: string;
  screenScale: number;
}

// A description is placed and coloured as a title is, and is drawn wrapping across lines of its
// own height (world units).
export interface DescriptionPlacement extends TitlePlacement {
  lineHeight: number;
}

export interface HiddenCanvasTitles {
  nodeId: string | null;
  // A node whose description is open in the inline description editor.
  descriptionNodeId: string | null;
  regionName: string | null;
  // A text drawing open in the inline text editor.
  drawingId: string | null;
}

export const NO_HIDDEN_TITLES: HiddenCanvasTitles = { nodeId: null, descriptionNodeId: null, regionName: null, drawingId: null };

export type ContextTarget =
  // `frameInterior` is where the press landed when it was on an unfolded frame's empty interior,
  // which answers as its host but is also the subgraph's own surface.
  | { kind: 'node'; node: FlowNode; frameInterior: Point | null }
  | { kind: 'edge'; edge: ModelEdge }
  | { kind: 'region'; region: RegionTarget }
  | { kind: 'drawing' }
  | { kind: 'canvas'; world: Point };

// A region names the document it lives in rather than a node, because it has no id and nothing
// else identifies it: a provider is addressed by name within the file that declares it.
export interface RegionTarget {
  block: ContextBlock;
  doc: FlowDocument;
  path: string | null;
}


const MIN_SCALE = 0.12;
const MAX_SCALE = 5;
const MAX_FIT_SCALE = 1.4;
const MIN_NODE_WIDTH = 120;
const MIN_NODE_HEIGHT = 64;
const DRAG_THRESHOLD_PX = 4;
// Below this the drawn rectangle reads as a stray click rather than a deliberate node.
const CREATE_MIN_SCREEN_WIDTH = 14;
const CREATE_MIN_SCREEN_HEIGHT = 10;
const PORT_RADIUS = 5;
const PORT_HIT_RADIUS = 14;
// Wider than the drawn stroke because rough.js jitters the ink a few pixels off the ideal curve.
const EDGE_HIT_DISTANCE = 10;
// Screen pixels: how large the grip is drawn on a selected, unlabelled edge.
const EDGE_GRIP_DRAWN_RADIUS_PX = 4.5;
const END_HANDLE_DRAWN_RADIUS_PX = 5;
// The arrow being drawn has no id yet; this only seeds its sketchiness.
const ARROW_PREVIEW_ID = 'arrow-in-progress';
// Screen pixels: the width of the selection outlines and the grip's ring.
const SELECTION_LINE_WIDTH_PX = 1.4;
const FIT_PADDING = 80;
// Where the origin sits relative to the viewport centre when there is nothing to frame.
const EMPTY_CANVAS_ORIGIN = { x: 200, y: 150 };
const EMPTY_SNAPSHOT_SIZE = { w: 400, h: 300 };
// Screen pixels: how far the selection outline sits outside a node or drawing.
const SELECTION_OUTLINE_INFLATE_PX = 5;
const RESIZE_HANDLE_SIZE_PX = 8;
// Screen pixels: how far the outline around an edge's prospective target sits outside it.
const EDGE_TARGET_OUTLINE_INFLATE_PX = 3;
// World units: how far a group's outline sits outside its members' combined ink. Its handles sit on
// this outline, and resizing the group scales this padded rectangle.
const GROUP_OUTLINE_INFLATE = 10;
const NOTICE_MS = 2400;
const NOTICE_FONT = '13px system-ui, sans-serif';
const NOTICE_PADDING_PX = 8;
const NOTICE_OFFSET_PX = 14;
const TOP_LEVEL_TRANSFORM: FrameTransform = { scale: 1, tx: 0, ty: 0 };
const DIVE_IN_MS = 650;
const BACK_OUT_MS = 560;
export const SNAPSHOT_PADDING = 48;


// A surface the scene can be drawn onto. The live canvas is one; an export renders the same
// scene onto a detached canvas at an arbitrary resolution by swapping the target for the
// duration of one synchronous draw.
export interface RenderTarget {
  ctx: CanvasRenderingContext2D;
  rough: ReturnType<typeof rough.canvas>;
  viewport: ViewportSize;
  pixelRatio: number;
}

export interface SnapshotRequest {
  canvas: HTMLCanvasElement;
  viewport: ViewportSize;
  pixelRatio: number;
  background: string | null;
  grid: boolean;
}

function targetForCanvas(canvas: HTMLCanvasElement, viewport: ViewportSize, pixelRatio: number): RenderTarget {
  return { ctx: canvas.getContext('2d')!, rough: rough.canvas(canvas), viewport, pixelRatio };
}

function centerBoundsAt(bounds: Rect, viewport: ViewportSize, scale: number): View {
  return {
    scale,
    x: (viewport.width - bounds.w * scale) / 2 - bounds.x * scale,
    y: (viewport.height - bounds.h * scale) / 2 - bounds.y * scale,
  };
}

function fitScaleFor(bounds: Rect, viewport: ViewportSize): number {
  return Math.min(viewport.width / bounds.w, viewport.height / bounds.h);
}

export class CanvasView {
  private readonly canvas: HTMLCanvasElement;
  private readonly liveTarget: RenderTarget;
  private readonly actions: CanvasActions;

  // Every draw method reaches its surface through `target`, so a snapshot can retarget the
  // whole scene by swapping this field for the duration of one synchronous render.
  private target: RenderTarget;

  private get ctx(): CanvasRenderingContext2D {
    return this.target.ctx;
  }

  private get rough(): ReturnType<typeof rough.canvas> {
    return this.target.rough;
  }

  private get devicePixelRatio(): number {
    return this.target.pixelRatio;
  }

  private get viewport(): ViewportSize {
    return this.target.viewport;
  }

  view: View = { x: 0, y: 0, scale: 1 };
  model: FlowModel;
  // Everything selected, whatever its kind: nodes, edges, regions and drawings share one selection,
  // so a mixed one moves, deletes and copies as one gesture. What only a lone thing can have —
  // corner handles, an edge's bend grip and end dots — is asked of `soleSelection`.
  readonly selected = new CanvasSelection();
  // Drawings to select once laid out: written by an edit whose models are rebuilt before the next
  // render. Tried once, at that render.
  private drawingsToHold: StoredDrawing[] = [];
  drawStyle: DrawStyle = { color: null, width: DEFAULT_STROKE_WIDTH };
  readonly expansionLayer: ExpansionLayer;
  gridIsVisible = true;
  // How many levels the open graph sits below the top of the dive trail; the grid resolves
  // one step finer per level (grid-painter.ts).
  diveDepth = 0;
  doubleClickOpensSubgraph = true;
  baseRoughness = DEFAULT_ROUGHNESS;
  readonly hiddenTitles: HiddenCanvasTitles = { ...NO_HIDDEN_TITLES };

  private hoverNode: FlowNode | null = null;
  private hoverPoint: Point | null = null;
  private gesture: Gesture | null = null;
  private tool: Tool = 'select';
  private sceneTransition: SceneTransition | null = null;
  private spaceDown = false;
  private renderQueued = false;
  private readonly wheelIntents = new WheelIntentReader();
  // The tile the grid repeats is drawn on a canvas of its own, made by the canvas's own document.
  private readonly gridPainter = new GridPainter(() => this.canvas.ownerDocument.createElement('canvas'));
  private notice: { text: string; world: Point; until: number } | null = null;

  // Every pointer currently down, at its latest position on the canvas. A second entry turns
  // whatever one finger had started into a pinch, so this is kept for mouse pointers too.
  private activePointers = new Map<number, Point>();
  // Fingers still resting on the glass after a pinch ended. They must not become a fresh drag
  // or read as a tap, so they are ignored until the last one lifts.
  private awaitingPointerRelease = false;

  // Where each edge currently sits on screen. Accumulated across a whole render — drawScene
  // recurses into every unfolded subgraph, and each level contributes its own edges — so this
  // is cleared once per pass rather than once per model.
  private edgeGeometry: EdgeGeometryMap = new Map();

  private readonly images: ImageCache;

  constructor(
    canvasElement: HTMLCanvasElement,
    actions: CanvasActions,
    expansionLayer: ExpansionLayer,
    decodeImage: ImageDecoder = decodeImageInBrowser,
  ) {
    this.canvas = canvasElement;
    this.images = createImageCache({ decode: decodeImage, onDecoded: () => this.requestRender() });
    this.liveTarget = targetForCanvas(canvasElement, { width: 0, height: 0 }, window.devicePixelRatio || 1);
    this.target = this.liveTarget;
    this.actions = actions;
    this.expansionLayer = expansionLayer;
    this.model = {
      nodes: [],
      edges: [],
      ghosts: [],
      contexts: [],
      nodesByName: new Map(),
      traits: new Map(),
      sourceDoc: { leading: [], preamble: null, items: [] },
      sourcePath: null,
      sourceScope: null,
    };

    this.bindEvents();
    this.syncCanvasSize();
  }

  private bindEvents(): void {
    const resizeObserver = new ResizeObserver(() => this.syncCanvasSize());
    resizeObserver.observe(this.canvas.parentElement!);

    this.canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.canvas.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.canvas.addEventListener('pointerup', (event) => this.onPointerUp(event));
    this.canvas.addEventListener('pointercancel', (event) => this.onPointerCancel(event));
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverNode = null;
      this.hoverPoint = null;
      this.requestRender();
    });
    this.canvas.addEventListener('dblclick', (event) => this.onDoubleClick(event));
    this.canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.canvas.addEventListener('contextmenu', (event) => this.onContextMenu(event));

    window.addEventListener('keydown', (event) => {
      if (event.code === 'Space' && !isTypingTarget(event.target)) {
        this.spaceDown = true;
        this.updateCursor();
        event.preventDefault();
      }
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space') {
        this.spaceDown = false;
        this.updateCursor();
      }
    });
    window.addEventListener('blur', () => {
      this.spaceDown = false;
      this.abandonGesture();
      this.activePointers.clear();
      this.awaitingPointerRelease = false;
      this.requestRender();
    });
  }

  private syncCanvasSize(): void {
    const bounds = this.canvas.getBoundingClientRect();
    const pixelRatio = window.devicePixelRatio || 1;
    this.liveTarget.viewport = { width: bounds.width, height: bounds.height };
    this.liveTarget.pixelRatio = pixelRatio;
    this.canvas.width = Math.max(1, Math.round(bounds.width * pixelRatio));
    this.canvas.height = Math.max(1, Math.round(bounds.height * pixelRatio));
    this.requestRender();
  }

  setModel(model: FlowModel): void {
    this.model = model;
    this.selected.resolve(this.resolversForNewModel());
    if (this.hoverNode) {
      const previousHoverId = this.hoverNode.id;
      this.hoverNode = model.nodes.find((node) => node.id === previousHoverId) ?? this.embeddedNodeNow(model, this.hoverNode);
    }
    this.requestRender();
  }

  // How each selected thing is found in a model just set, so nothing an edit, an undo or a file
  // change has removed or replaced lingers in the selection.
  private resolversForNewModel(): SelectionResolvers {
    return {
      // By id: a top-level node in the new model, one inside an unfolded frame in whichever loaded
      // document holds it.
      node: (item) => {
        const node = this.model.nodes.find((candidate) => candidate.id === item.node.id) ?? this.embeddedNodeNow(this.model, item.node);
        return node ? sameOrNew(item, item.node, node, selectedNode) : null;
      },
      // An embedded edge's frame may not be laid out against the new model yet; the next render
      // resolves it to its rebuilt counterpart, or drops it.
      edge: (item) => {
        const edge = this.currentEdgeMatching(item.edge) ?? (this.expansionLayer.isEmbedded(item.edge.from) ? item.edge : null);
        return edge ? sameOrNew(item, item.edge, edge, selectedEdge) : null;
      },
      // By name, not by identity: a region has no id, and rebuilding the model makes a fresh
      // ModelContext for the same block.
      region: (item) => {
        const context = this.model.contexts.find((candidate) => candidate.block.name === item.context.block.name);
        return context ? sameOrNew(item, item.context, context, selectedRegion) : null;
      },
      // A drawing is found again once the frames it may be shown in are laid out, at the next render.
      drawing: stillSelected,
    };
  }

  // How each selected thing is found once a render has laid out every frame. An edit to a frame's
  // file rebuilds only that frame's subgraph, lazily, during layout; nothing tells the view, so an
  // edge or a drawing shown there is carried over to its rebuilt counterpart here.
  private resolversOnceLaidOut(): SelectionResolvers {
    const surfaces = this.drawingSurfaces();
    return {
      node: stillSelected,
      region: stillSelected,
      edge: (item) => {
        const edge = this.currentEdgeMatching(item.edge);
        return edge ? sameOrNew(item, item.edge, edge, selectedEdge) : null;
      },
      drawing: (item) => this.drawingAsLaidOut(item, surfaces),
    };
  }

  // A node shown inside an unfolded frame lives in one of the open document's own `graph:` blocks
  // or in an external file the expansion layer holds; either way its id finds what it is now.
  private embeddedNodeNow(model: FlowModel, node: FlowNode): FlowNode | null {
    if (!node.id || !this.expansionLayer.isEmbedded(node)) return null;
    return findNodeById(model.sourceDoc, node.id) ?? this.expansionLayer.findNodeById(node.id);
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.updateCursor(this.hoverPoint ?? undefined);
  }

  private layoutDisplayGeometry(model: FlowModel): void {
    this.expansionLayer.layout(model, performance.now());
    this.expansionLayer.collectLoci(model);
  }

  // Brings frame geometry and loci up to date without waiting for the next animation frame,
  // so a node just added inside a frame can be measured and edited immediately.
  refreshDisplayGeometry(): void {
    this.layoutDisplayGeometry(this.model);
  }

  // Where the user is looking, in world coordinates: the pointer while it is over the canvas, the
  // middle of the viewport otherwise.
  pointerOrViewportCenter(): Point {
    const viewportCenter = { x: this.viewport.width / 2, y: this.viewport.height / 2 };
    return this.hoverPoint ?? this.screenToWorld(viewportCenter);
  }

  // Which graph a point on the canvas belongs to, the point in that graph's own coordinates, and
  // how many screen pixels one of its units spans: the innermost unfolded frame containing it, or
  // the top-level graph.
  creationTargetAt(world: Point): { frameHost: FlowNode | null; point: Point; screenPixelsPerUnit: number } {
    const frame = this.expansionLayer.frameAt(world);
    if (!frame) return { frameHost: null, point: world, screenPixelsPerUnit: this.view.scale };
    return {
      frameHost: frame.host,
      point: inverseTransformPoint(world, frame.transform),
      screenPixelsPerUnit: this.view.scale * frame.transform.scale,
    };
  }

  viewportSize(): ViewportSize {
    return { ...this.viewport };
  }

  // World-space rect of any visible node, including nodes inside unfolded frames: the
  // node's local display rect pushed through its locus transform.
  rect(node: FlowNode): Rect {
    const locus = this.expansionLayer.locusOf(node);
    if (!locus) return displayRectOf(this.model, node);
    return transformRect(displayRectOf(locus.model, node), locus.transform);
  }

  private isNodeVisible(node: FlowNode): boolean {
    return !this.expansionLayer.hasLoci() || this.expansionLayer.locusOf(node) != null;
  }

  // Where an edge currently is on screen, or null when it has not been drawn — an unresolved
  // target, or no render yet. Keyed by edge here rather than stored on it because it describes
  // how the scene is drawn, which is the view's business and not the document's.
  edgeGeometryOf(edge: ModelEdge): EdgeGeometry | null {
    return this.edgeGeometry.get(edge) ?? null;
  }

  edgeAnchor(edge: ModelEdge): Point {
    const geometry = this.edgeGeometryOf(edge);
    const mid = geometry ? geometry.grip : rectCenter(this.rect(edge.from));
    const locus = this.expansionLayer.locusOf(edge.from);
    if (!locus) return mid;
    return transformPoint(mid, locus.transform);
  }

  // What a press at `world` would land on, by kind: the one answer the press, the hover cursor
  // and the context menu share.
  pressTargetKindAt(world: Point, shiftKey = false): PressTargetKind {
    return this.pressTargetAt(world, { creating: this.createsOnPress(shiftKey) }).kind;
  }

  // Where every affordance on screen sits, from the geometry its press is tested against: the
  // end dots of a lone edge or arrow, the corner and side handles of a sole selection, a lone
  // edge's bend grip, then the ports of the selected and hovered nodes.
  affordances(): Affordance[] {
    const edgeEnds = this.edgeEndHandles().map(({ point }) => ({ kind: 'edge-end-handle' as const, point }));
    const arrowEnds = this.arrowEndHandles().map(({ point }) => ({ kind: 'arrow-end-handle' as const, point }));
    const handles = this.cornerHandles();
    const corners = handles
      ? resizeHandlePointsOf(handles.frame, this.handleReach()).map(({ handle, x, y }) => ({ kind: handles.kind, point: { x, y }, handle }))
      : [];
    const loneEdge = this.edgeSelectedAlone();
    const grip = loneEdge ? this.edgeAnchor(loneEdge) : null;
    const grips = loneEdge && grip && this.edgeGripContains(loneEdge, grip) ? [{ kind: 'selected-edge-grip' as const, point: grip }] : [];
    const ports = [...this.nodesShowingPorts()].flatMap((node) => this.portPositions(node).map((point) => ({ kind: 'port' as const, point })));
    return [...edgeEnds, ...arrowEnds, ...corners, ...grips, ...ports];
  }

  select(node: FlowNode): void {
    this.selectOnly(selectedNode(node));
  }

  /** Makes an edge the selection — one just drawn, about to be labelled. */
  selectEdge(edge: ModelEdge): void {
    this.selectOnly(selectedEdge(edge));
  }

  setSelection(nodes: FlowNode[], regions: ModelContext[] = [], drawings: StoredDrawing[] = []): void {
    this.selected.replaceWith([...nodes.map((node) => selectedNode(node)), ...regions.map((context) => selectedRegion(context))]);
    this.drawingsToHold = drawings;
    this.requestRender();
  }

  clearSelection(): void {
    this.selected.clear();
    this.requestRender();
  }

  /** Selects a region of the open graph by name — the only handle a region has. */
  selectRegion(name: string): void {
    const context = this.model.contexts.find((candidate) => candidate.block.name === name);
    this.selected.replaceWith(context ? [selectedRegion(context)] : []);
    this.requestRender();
  }

  // What selecting a thing brings with it. A grouped drawing is never selected alone: its whole
  // group comes with it, which is what makes the group move, recolour and delete as one.
  private selectedWith(item: Selected): Selected[] {
    if (item.kind !== 'drawing') return [item];
    return this.groupOfDrawing(item.drawing).map((id) => selectedDrawing({ model: item.drawing.model, id }, item.surfaceKey));
  }

  private addToSelection(item: Selected): void {
    for (const brought of this.selectedWith(item)) this.selected.add(brought);
  }

  private removeFromSelection(item: Selected): void {
    for (const brought of this.selectedWith(item)) this.selected.remove(brought);
  }

  private isSelected(item: Selected): boolean {
    return this.selected.has(item);
  }

  private selectOnly(item: Selected): void {
    this.selected.clear();
    this.addToSelection(item);
    this.requestRender();
  }

  // A drawing as the selection holds it, or null when the model it was picked in is no longer shown.
  private selectedDrawingOn(drawing: DrawingSelection): SelectedOf<'drawing'> | null {
    const surface = this.surfaceOfModel(drawing.model);
    return surface ? selectedDrawing(drawing, surfaceKeyOf(surface)) : null;
  }

  regionRectOfBlock(block: ContextBlock): Rect | null {
    const context = this.model.contexts.find((candidate) => candidate.block === block);
    return context ? this.regionRectOfContext(context) : null;
  }

  /** The selected regions as the document addresses a mutation needs. */
  selectedRegionTargets(): RegionTarget[] {
    return this.selected.regions().map((context) => this.regionTargetOf(context));
  }

  private regionTargetOf(context: ModelContext): RegionTarget {
    return { block: context.block, doc: this.model.sourceDoc, path: this.model.sourcePath };
  }

  worldToScreen(point: Point): Point {
    return { x: point.x * this.view.scale + this.view.x, y: point.y * this.view.scale + this.view.y };
  }

  screenToWorld(point: Point): Point {
    return { x: (point.x - this.view.x) / this.view.scale, y: (point.y - this.view.y) / this.view.scale };
  }

  worldRectToScreen(rect: Rect): Rect {
    const topLeft = this.worldToScreen(rect);
    return { x: topLeft.x, y: topLeft.y, w: rect.w * this.view.scale, h: rect.h * this.view.scale };
  }

  private eventPoint(event: MouseEvent): Point {
    const bounds = this.canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  // Where a point of the canvas is on the page, for showing something over the canvas beside it.
  clientPointOf(world: Point): Point {
    const bounds = this.canvas.getBoundingClientRect();
    const screen = this.worldToScreen(world);
    return { x: screen.x + bounds.left, y: screen.y + bounds.top };
  }

  private zoomAt(screenPoint: Point, factor: number): void {
    const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.view.scale * factor));
    const appliedFactor = newScale / this.view.scale;
    this.view.x = screenPoint.x - (screenPoint.x - this.view.x) * appliedFactor;
    this.view.y = screenPoint.y - (screenPoint.y - this.view.y) * appliedFactor;
    this.view.scale = newScale;
    this.requestRender();
    this.actions.viewChanged?.();
  }

  // View offsets are already in screen pixels, so a wheel pan is a straight subtraction.
  private panBy(dx: number, dy: number): void {
    this.view.x -= dx;
    this.view.y -= dy;
    this.requestRender();
    this.actions.viewChanged?.();
  }

  setZoom(scale: number): void {
    const { width, height } = this.viewport;
    this.zoomAt({ x: width / 2, y: height / 2 }, scale / this.view.scale);
  }

  stepZoom(direction: 1 | -1, screenPoint?: Point): void {
    const { width, height } = this.viewport;
    const anchor = screenPoint ?? { x: width / 2, y: height / 2 };
    this.zoomAt(anchor, direction > 0 ? ZOOM_STEP_FACTOR : 1 / ZOOM_STEP_FACTOR);
  }

  setViewNow(view: View): void {
    this.view = { ...view };
    this.requestRender();
    this.actions.viewChanged?.();
  }

  // Only the top-level edges are measured: an edge inside an unfolded frame is clipped to it.
  private contentBounds(): Rect | null {
    return boundsOfRects([...displayRects(this.model), ...edgePathBounds(this.model)]);
  }

  private clampedFitView(bounds: Rect, viewport: ViewportSize): View {
    const scale = Math.max(MIN_SCALE, Math.min(fitScaleFor(bounds, viewport), MAX_FIT_SCALE));
    return centerBoundsAt(bounds, viewport, scale);
  }

  // An empty canvas has no content to frame, so it parks at unit scale instead of fitting.
  private emptyCanvasView(viewport: ViewportSize): View {
    return {
      x: viewport.width / 2 - EMPTY_CANVAS_ORIGIN.x,
      y: viewport.height / 2 - EMPTY_CANVAS_ORIGIN.y,
      scale: 1,
    };
  }

  private computeFitView(padding = FIT_PADDING, viewport: ViewportSize = this.viewport): View {
    // Fit runs synchronously right after a model/scope swap, before the render loop's
    // next layout pass; without eager display layout, unfolded frames measure at their
    // collapsed pos and expanded subgraphs get clipped — the same reason a manual
    // zoom-to-fit a moment later frames them correctly.
    this.layoutDisplayGeometry(this.model);
    const bounds = this.contentBounds();
    return bounds ? this.clampedFitView(padRect(bounds, padding), viewport) : this.emptyCanvasView(viewport);
  }

  // The camera zoom-to-fit would give a model that is not the active one, in that model's own
  // coordinates. Used to reconstruct the camera a skipped navigation level would have had.
  fitViewForModel(model: FlowModel, padding = FIT_PADDING): View {
    return this.clampedFitView(padRect(modelContentBounds(model), padding), this.viewport);
  }

  fitToContent(padding = FIT_PADDING): void {
    this.setViewNow(this.computeFitView(padding));
  }

  // World-space rect a snapshot frames: the same padded content bounds zoom-to-fit uses,
  // with display geometry laid out first so unfolded frames measure at their frame rect.
  snapshotBounds(padding = SNAPSHOT_PADDING): Rect {
    this.layoutDisplayGeometry(this.model);
    const bounds = this.contentBounds();
    // The empty fallback is deliberately unpadded — it is already a whole notional page
    // rather than content that needs room around it.
    return bounds ? padRect(bounds, padding) : { x: 0, y: 0, ...EMPTY_SNAPSHOT_SIZE };
  }

  // Draws the scene onto a caller-owned canvas at an arbitrary resolution, framed exactly
  // like zoom-to-fit. Editing chrome (selection, ports, gesture overlay) is deliberately
  // omitted, and the draw is synchronous rather than rAF-queued so the caller can read the
  // pixels back the moment this returns.
  renderSnapshot({ canvas, viewport, pixelRatio, background, grid }: SnapshotRequest): void {
    const previousTarget = this.target;
    const previousEdgeGeometry = this.edgeGeometry;
    this.target = targetForCanvas(canvas, viewport, pixelRatio);
    this.edgeGeometry = new Map();
    try {
      const { ctx } = this;
      const view = this.computeFitView(SNAPSHOT_PADDING, viewport);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (background) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      if (grid) {
        ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        this.drawGrid(view, this.diveDepth);
      }
      ctx.setTransform(
        pixelRatio * view.scale, 0, 0, pixelRatio * view.scale,
        pixelRatio * view.x, pixelRatio * view.y,
      );
      this.scenePainter(NO_HIDDEN_TITLES).drawScene(this.model);
    } finally {
      this.target = previousTarget;
      this.edgeGeometry = previousEdgeGeometry;
    }
  }

  // --- Seamless subgraph navigation ------------------------------------------------------
  //
  // A zoom transition renders TWO scenes at once with mathematically linked cameras: the
  // "parent" scene (where the expandable node lives) and the "child" scene (its subgraph).
  // The child camera is always derived from the parent camera so that the child's content
  // bounds track the node's rectangle — scaled down by `growth` and pinned to the node's
  // center. Interpolating only the parent camera therefore makes the subgraph ride inside
  // the node while it inflates past the viewport, and a crossfade swaps which scene is
  // solid. Diving in ends exactly on the child's fitted view; backing out ends exactly on
  // the stored parent view.
  //
  // beginSceneHold freezes rendering on a captured copy of the outgoing scene so the app
  // can swap its state (async file loads included) without a single frame of the new graph
  // flashing at the old camera.

  beginSceneHold(model: FlowModel, view: View): void {
    this.sceneTransition = { phase: 'hold', outgoing: { model, view: { ...view }, diveDepth: this.diveDepth } };
    this.requestRender();
  }

  releaseSceneHold(): void {
    if (this.sceneTransition?.phase === 'hold') this.sceneTransition = null;
    this.requestRender();
  }

  zoomDiveIn(
    { nodeRect, inlineAnchor = null, duration = DIVE_IN_MS }:
      { nodeRect: Rect; inlineAnchor?: FrameTransform | null; duration?: number },
  ): Promise<void> {
    // A dive is only ever anchored to a frame that is unfolded on screen, so an anchor here
    // always means the subgraph is already drawn inside the node it grows out of.
    return this.startZoomTransition({
      mode: 'in',
      nodeRect,
      inlineAnchor,
      childDrawnByParent: inlineAnchor !== null,
      duration,
    });
  }

  zoomBackOut(
    { nodeRect, targetView, inlineAnchor = null, childDrawnByParent = false, duration = BACK_OUT_MS }:
      {
        nodeRect: Rect;
        targetView: View;
        inlineAnchor?: FrameTransform | null;
        childDrawnByParent?: boolean;
        duration?: number;
      },
  ): Promise<void> {
    return this.startZoomTransition({ mode: 'out', nodeRect, targetView, inlineAnchor, childDrawnByParent, duration });
  }

  private startZoomTransition(
    { mode, nodeRect, targetView, inlineAnchor, childDrawnByParent, duration }:
      {
        mode: 'in' | 'out';
        nodeRect: Rect;
        targetView?: View;
        inlineAnchor: FrameTransform | null;
        childDrawnByParent: boolean;
        duration: number;
      },
  ): Promise<void> {
    const held = this.sceneTransition?.phase === 'hold' ? this.sceneTransition.outgoing : null;
    if (!held) {
      this.sceneTransition = null;
      this.setViewNow(mode === 'in' ? this.computeFitView() : targetView!);
      return Promise.resolve();
    }
    const bounds = this.viewport;
    const childModel = mode === 'in' ? this.model : held.model;
    this.layoutDisplayGeometry(childModel);
    const link = inlineAnchor
      ? cameraLinkFromInlineModel(childModel, inlineAnchor)
      : cameraLinkFittingModelIntoRect(childModel, nodeRect);

    let parentFrom: View;
    let parentTo: View;
    let incomingEnd: View;
    if (mode === 'in') {
      const fit = this.computeFitView();
      parentFrom = held.view;
      parentTo = parentViewLinkedTo(fit, link);
      incomingEnd = fit;
    } else {
      parentFrom = parentViewLinkedTo(held.view, link);
      parentTo = targetView!;
      incomingEnd = targetView!;
    }

    return new Promise((resolve) => {
      this.sceneTransition = {
        phase: 'run',
        mode,
        outgoing: held,
        incoming: { model: this.model },
        parentFrom,
        parentTo,
        incomingEnd,
        nodeRect,
        link,
        inlineAnchor,
        childDrawnByParent,
        bounds,
        duration,
        startTime: performance.now(),
        resolve,
      };
      this.requestRender();
    });
  }

  private finishSceneTransition(): void {
    const transition = this.sceneTransition;
    if (!transition) return;
    this.sceneTransition = null;
    if (transition.phase === 'run') {
      this.view = { ...transition.incomingEnd };
      transition.resolve();
      this.actions.viewChanged?.();
    }
    this.requestRender();
  }

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    if (this.sceneTransition) {
      this.finishSceneTransition();
      return;
    }
    if (event.deltaX === 0 && event.deltaY === 0) return;
    const intent = this.wheelIntents.read(event, event.timeStamp);
    if (intent.kind === 'pan') this.panBy(intent.dx, intent.dy);
    else this.zoomAt(this.eventPoint(event), intent.factor);
  }

  private onPointerDown(event: PointerEvent): void {
    if (this.sceneTransition) {
      this.finishSceneTransition();
      return;
    }
    const screen = this.eventPoint(event);
    const world = this.screenToWorld(screen);
    this.canvas.setPointerCapture(event.pointerId);
    this.activePointers.set(event.pointerId, screen);
    if (this.activePointers.size > 1) {
      this.beginPinch();
      return;
    }

    const wantsPan = event.button === 1 || (event.button === 0 && this.spaceDown);
    if (wantsPan) {
      this.gesture = { type: 'pan', startView: { ...this.view }, startScreen: screen };
      this.updateCursor();
      return;
    }
    if (event.button !== 0) return;

    if (this.tool === 'draw') {
      this.actions.canvasClicked();
      this.gesture = beginStrokeGesture(this.expansionLayer.frameAt(world), world, screen);
      this.requestRender();
      return;
    }
    if (this.tool === 'arrow') {
      this.actions.canvasClicked();
      const fromNode = this.nodeAnsweringPress(this.hitNode(world), world, true);
      this.gesture = beginArrowGesture(this.expansionLayer.frameAt(world), fromNode, world, screen);
      this.requestRender();
      return;
    }

    const creating = this.createsOnPress(event.shiftKey);
    const target = this.pressTargetAt(world, { creating });
    if (event.shiftKey && this.shiftPressedOwnerOf(target, world, screen)) return;
    switch (target.kind) {
      case 'edge-end-handle':
        this.gesture = this.beginEdgeEndDrag(target.edge, target.end, screen);
        return;
      case 'arrow-end-handle':
        this.gesture = this.beginArrowEndDrag(target.drawing, target.end, world, screen);
        return;
      case 'port':
        this.gesture = { type: 'edge', from: target.node, toWorld: world, hoverTarget: null, startScreen: screen, moved: false, additive: event.shiftKey };
        return;
      case 'drawing-handle':
        this.gesture = this.beginDrawingResize(target.resizable, target.handle, world, screen);
        return;
      case 'selected-edge-grip':
        this.gesture = this.edgeBendGrabbedAt(target.edge, world, screen);
        return;
      case 'node-handle':
        this.gesture = {
          type: 'resize',
          node: target.node,
          handle: target.handle,
          startRect: { ...target.node.pos! },
          startWorld: world,
          scale: this.expansionLayer.scaleOf(target.node),
          startScreen: screen,
          moved: false,
        };
        return;
      case 'region-handle':
        this.gesture = this.beginRegionResize(target.context, target.handle, world, screen);
        return;
      case 'node':
        this.pressNode(target.node, target.badge, world, screen, event.shiftKey);
        return;
      case 'ghost':
        this.gesture = { type: 'ghost-press', ghost: target.ghost, startScreen: screen, moved: false };
        return;
      case 'edge':
        this.pressEdge(target.edge, world, screen, event.shiftKey);
        return;
      case 'region':
        this.pressRegion(target.context, world, screen, event.shiftKey);
        return;
      case 'drawing':
        this.pressDrawing(target.drawing, world, screen, event.shiftKey);
        return;
      case 'canvas':
        this.pressCanvas(world, screen, event.shiftKey, creating);
        return;
      default:
        unknownPressTarget(target);
    }
  }

  // Shift on a handle, grip or end dot means what shift on the thing it belongs to means: adding it
  // to the selection or taking it out. A port keeps shift for itself — drawing an edge from it with
  // shift keeps the selection. Whether the press was answered here.
  private shiftPressedOwnerOf(target: PressTarget, world: Point, screen: Point): boolean {
    switch (target.kind) {
      case 'node-handle':
        this.pressNode(target.node, null, world, screen, true);
        return true;
      case 'region-handle':
        this.pressRegion(target.context, world, screen, true);
        return true;
      case 'selected-edge-grip':
      case 'edge-end-handle':
        this.pressEdge(target.edge, world, screen, true);
        return true;
      case 'drawing-handle':
        this.pressDrawing(target.resizable.drawings[0], world, screen, true);
        return true;
      case 'arrow-end-handle':
        this.pressDrawing(target.drawing, world, screen, true);
        return true;
      default:
        return false;
    }
  }

  // The node, region and text tools make something on a press, unless shift turns it back into
  // selecting.
  private createsOnPress(shiftKey: boolean): boolean {
    return (this.tool === 'node' || this.tool === 'context' || this.tool === 'text') && !shiftKey;
  }

  // What a press at `world` lands on (PressTarget). `creating` hands an unfolded frame's empty
  // interior to the subgraph being drawn into rather than to the frame's host; it never hides
  // anything already drawn there, so every tool can grab whatever the select tool can.
  private pressTargetAt(world: Point, { creating }: { creating: boolean }): PressTarget {
    const endHandle = this.hitEndHandle(world);
    if (endHandle) return endHandle;
    const port = this.hitPort(world);
    if (port) return { kind: 'port', ...port };
    const cornerHandle = this.hitCornerHandle(world);
    if (cornerHandle) return cornerHandle;
    // A label is drawn over the nodes, so the selected edge's grip answers before they do.
    const loneEdge = this.edgeSelectedAlone();
    if (loneEdge && this.edgeGripContains(loneEdge, world)) {
      return { kind: 'selected-edge-grip', edge: loneEdge };
    }
    const node = this.hitNode(world);
    const drawing = this.hitDrawingAbove(node, world);
    const pressedNode = drawing ? null : this.nodeAnsweringPress(node, world, creating);
    if (pressedNode) return { kind: 'node', node: pressedNode, badge: this.hitBadge(world) };
    const ghost = this.hitGhost(world);
    if (ghost) return { kind: 'ghost', ghost };
    const edge = this.hitEdge(world);
    if (edge) return { kind: 'edge', edge, atGrip: this.edgeGripContains(edge, world) };
    const region = this.hitRegion(world);
    if (region) return { kind: 'region', context: region };
    return drawing ? { kind: 'drawing', drawing } : { kind: 'canvas' };
  }

  // While creating, an unfolded frame's empty interior is the subgraph's drawing surface rather
  // than a press on the frame's host (isFrameBackground).
  private nodeAnsweringPress(node: FlowNode | null, world: Point, creating: boolean): FlowNode | null {
    if (!node || (creating && this.isFrameBackground(node, world))) return null;
    return node;
  }

  private beginDrawingResize(resizable: ResizableDrawings, handle: ResizeHandle, world: Point, screen: Point): Gesture {
    const texts = resizable.members.filter((drawing): drawing is TextDrawing => drawing.kind === TEXT_KIND);
    return {
      type: 'drawing-resize',
      drawings: resizable.drawings,
      storedKeys: resizable.drawings.map((drawing) => storedDrawingKey(drawing.model, drawing.id)),
      handle,
      startBox: boundsOfRects(resizable.members.map(drawingGeometryBox))!,
      keepAspect: keepsAspectWhenResized(resizable.members, handle),
      smallestScaleX: Math.min(1, Math.max(0, ...texts.map((text) => text.size / text.box.w))),
      startWorld: world,
      scale: resizable.surface.transform.scale,
      transform: IDENTITY_TRANSFORM,
      startScreen: screen,
      moved: false,
    };
  }

  private beginRegionResize(context: ModelContext, handle: ResizeHandle, world: Point, screen: Point): Gesture {
    // Copied: the frame of a region with no members is its `pos` object itself, which the resize
    // writes into.
    const displayStartRect = { ...this.regionRectOfContext(context)! };
    return {
      type: 'region-resize',
      context,
      handle,
      startRect: { ...layoutRegionRectOf(context)! },
      displayStartRect,
      displayRect: { ...displayStartRect },
      startWorld: world,
      hadDrawnArea: context.block.pos !== null,
      frozenRegionRects: this.freezeRegionRects(),
      startScreen: screen,
      moved: false,
    };
  }

  private pressNode(node: FlowNode, badge: BadgeHit | null, world: Point, screen: Point, shiftKey: boolean): void {
    this.pressToSelectAndMove(selectedNode(node), world, screen, shiftKey, badge);
  }

  // A press on something a drag can carry. Shift on a selected thing takes it out of the selection.
  // Any other press makes sure it is selected — alone, unless shift adds it or it already was, when
  // the press may be the start of dragging everything selected — and begins that drag.
  private pressToSelectAndMove(pressed: Movable, world: Point, screen: Point, shiftKey: boolean, badge: BadgeHit | null = null): void {
    const wasSelected = this.isSelected(pressed);
    if (shiftKey && wasSelected) {
      this.removeFromSelection(pressed);
      this.requestRender();
      return;
    }
    if (!wasSelected) {
      if (!shiftKey) this.selected.clear();
      this.addToSelection(pressed);
    }
    this.gesture = this.beginMoveGesture(world, screen, pressed, badge, shiftKey);
    this.requestRender();
  }

  // An edge is not carried by a drag: shift toggles it, and a plain press makes it the selection
  // and, on its grip, begins bending it.
  private pressEdge(edge: ModelEdge, world: Point, screen: Point, shiftKey: boolean): void {
    // Closing an editor can commit its edit, which rebuilds the model under the edge just hit.
    this.actions.canvasClicked();
    const pressed = this.currentEdgeMatching(edge) ?? edge;
    const item = selectedEdge(pressed);
    if (shiftKey) {
      if (this.isSelected(item)) this.removeFromSelection(item);
      else this.addToSelection(item);
      this.requestRender();
      return;
    }
    this.selectOnly(item);
    this.gesture = this.edgeBendGrabbedAt(pressed, world, screen);
  }

  // The bend grip, like a node's or a region's corner handles (R52), belongs to an edge that is the
  // whole selection: in a mixed one, a press there is a press on the edge like any other.
  private edgeSelectedAlone(): ModelEdge | null {
    const sole = this.soleSelection();
    return sole?.kind === 'edge' ? sole.edge : null;
  }

  // The selection when it is exactly one thing — one node, one region, one edge, or one drawing or
  // group — which is all that ever gets corner handles or a bend grip (R52). Drawing those
  // affordances and answering a press on them both ask here, so a handle is never drawn that a
  // press would not answer, and a kind added to the selection is counted by every one of them.
  private soleSelection(): SoleSelection | null {
    const sole = this.selected.sole();
    if (sole && sole.kind !== 'drawing') return sole;
    if (!this.selected.isOnly('drawing')) return null;
    const resizable = this.resizableDrawingSelection();
    return resizable ? { kind: 'drawings', resizable } : null;
  }

  private pressRegion(region: ModelContext, world: Point, screen: Point, shiftKey: boolean): void {
    // A press on a region closes open editors at press time, whether or not it becomes a drag
    // — the same contract a node press has.
    this.actions.canvasClicked();
    this.pressToSelectAndMove(selectedRegion(region), world, screen, shiftKey);
  }

  private pressCanvas(world: Point, screen: Point, shiftKey: boolean, creating: boolean): void {
    if (!shiftKey) {
      this.selected.clear();
      this.actions.canvasClicked();
    }
    this.gesture = creating
      ? { type: 'create', tool: this.tool, startWorld: world, startScreen: screen, rect: null }
      : { type: 'marquee', startWorld: world, rect: null };
    this.requestRender();
  }

  // The one snapshot a move in either domain takes. Moving regions are the selected ones plus
  // the R28a group: every region whose whole frame lay inside a selected frame at gesture start
  // is carried with it, its members travelling too. Moving nodes are the selection plus every
  // member a moving region carries, deduped — a node both selected and carried moves once.
  // Region rects freeze at gesture start so the frame the user drops into is the one they
  // aimed at (R13, R18).
  private beginMoveGesture(
    world: Point,
    screen: Point,
    pressed: MoveGesture['pressed'],
    pressedBadge: BadgeHit | null,
    additive: boolean,
  ): MoveGesture {
    const movingRegions = movingRegionGroupFor(this.model, this.selected.regions());
    const selectedNodes = this.selected.nodes();
    const carriedNodes = [...new Set(movingRegions.flatMap((context) => context.members))];
    const nodes = [...new Set([...selectedNodes, ...carriedNodes])];
    const startRects = new Map<ContextBlock, Rect>();
    for (const context of movingRegions) {
      if (context.block.pos) startRects.set(context.block, { ...context.block.pos });
    }
    return {
      type: 'move',
      pressed,
      pressedBadge,
      additive,
      movingDrawings: this.movingDrawingsFor(nodes, movingRegions),
      drawingOffsets: new Map(),
      selectedNodes,
      startPositions: new Map(nodes.map((entry) => [entry, { x: entry.pos!.x, y: entry.pos!.y }])),
      // World-space drag deltas are divided by each node's locus scale so nodes inside
      // scaled-down frames track the cursor instead of racing ahead of it.
      scales: new Map(nodes.map((entry) => [entry, this.expansionLayer.scaleOf(entry)])),
      movingRegions,
      startRects,
      regionRects: this.freezeRegionRects(),
      undrawnRegionFrames: new Map(modelsOnScreen(this.model).flatMap((model) => [...framesOfUndrawnRegions(model)])),
      startWorld: world,
      startScreen: screen,
      moved: false,
    };
  }

  // The selected drawings a move carries, once per stored drawing. A drawing inside a frame whose
  // host is itself moving already travels with the frame, as a node inside it does.
  private movingDrawingsFor(movingNodes: readonly FlowNode[], movingRegions: readonly ModelContext[]): MovingDrawing[] {
    const moving = new Set(movingNodes);
    const surfaces = this.drawingSurfaces();
    const carried: MovingDrawing[] = [];
    const seen = new Set<string>();
    for (const drawing of [...this.selected.drawings(), ...this.drawingsInsideRegions(movingRegions)]) {
      const surface = surfaces.find((candidate) => candidate.model === drawing.model);
      const storedKey = storedDrawingKey(drawing.model, drawing.id);
      if (!surface || seen.has(storedKey) || this.isInsideMovingFrame(surface.host, moving)) continue;
      seen.add(storedKey);
      carried.push({ drawing: { model: drawing.model, id: drawing.id }, storedKey, scale: surface.transform.scale });
    }
    return carried;
  }

  // R28b: a moving region carries the drawings lying wholly inside its frame when the drag
  // begins, as it carries its members — an annotation travels with the box it annotates. A group
  // moves as one, so it goes only when every drawing in it is inside.
  private drawingsInsideRegions(regions: readonly ModelContext[]): DrawingSelection[] {
    const frames = regions
      .map((context) => regionRectOf(this.model, context))
      .filter((frame): frame is Rect => frame != null);
    if (frames.length === 0) return [];
    const drawings = this.model.visuals?.drawings() ?? [];
    const enclosedIds = new Set(drawings
      .filter((drawing) => frames.some((frame) => rectContainsRect(frame, drawingBounds(drawing))))
      .map((drawing) => drawing.id));
    return [...enclosedIds]
      .map((id) => ({ model: this.model, id }))
      .filter((drawing) => this.groupOfDrawing(drawing).every((member) => enclosedIds.has(member)));
  }

  private isInsideMovingFrame(host: FlowNode | null, moving: ReadonlySet<FlowNode>): boolean {
    for (let frameHost = host; frameHost; frameHost = this.expansionLayer.hostOf(frameHost)) {
      if (moving.has(frameHost)) return true;
    }
    return false;
  }

  // Drawings travel the distance everything else did, so they stay with what they annotate.
  private moveCarriedDrawings(gesture: MoveGesture, delta: Point): void {
    for (const carried of gesture.movingDrawings) {
      gesture.drawingOffsets.set(carried.storedKey, { x: delta.x / carried.scale, y: delta.y / carried.scale });
    }
  }

  private drawingMovesOf(gesture: MoveGesture): DrawingMove[] {
    return gesture.movingDrawings
      .map((carried) => ({ ...carried.drawing, offset: gesture.drawingOffsets.get(carried.storedKey) ?? { x: 0, y: 0 } }))
      .filter((move) => move.offset.x !== 0 || move.offset.y !== 0);
  }

  // A second pointer replaces the single-pointer gesture with a pinch. Nothing the abandoned
  // gesture had begun may survive it: a move that already nudged its nodes is rolled back to
  // the positions it recorded, and no gesture reaches its commit callbacks.
  private beginPinch(): void {
    this.abandonGesture();
    const [first, second] = [...this.activePointers.keys()].slice(0, 2) as [number, number];
    const firstPoint = this.activePointers.get(first)!;
    const secondPoint = this.activePointers.get(second)!;
    this.gesture = {
      type: 'pinch',
      pointers: [first, second],
      start: {
        view: { ...this.view },
        center: pinchCenter(firstPoint, secondPoint),
        distance: pinchDistance(firstPoint, secondPoint),
      },
    };
    this.awaitingPointerRelease = false;
    this.updateCursor();
    this.requestRender();
  }

  private applyPinch(gesture: Extract<Gesture, { type: 'pinch' }>): void {
    const [first, second] = gesture.pointers;
    const firstPoint = this.activePointers.get(first);
    const secondPoint = this.activePointers.get(second);
    if (!firstPoint || !secondPoint) return;
    this.setViewNow(viewForPinch(
      gesture.start,
      { center: pinchCenter(firstPoint, secondPoint), distance: pinchDistance(firstPoint, secondPoint) },
      { min: MIN_SCALE, max: MAX_SCALE },
    ));
  }

  // Regions in an unfolded external frame belong to that file's model and are measured in its
  // coordinates, the same ones its nodes are dragged in, so every model on screen contributes.
  private freezeRegionRects(): Map<ContextBlock, Rect> {
    const frozen = new Map<ContextBlock, Rect>();
    for (const model of modelsOnScreen(this.model)) {
      for (const context of model.contexts) {
        const rect = regionRectOf(model, context);
        if (rect) frozen.set(context.block, rect);
      }
    }
    return frozen;
  }

  private regionRectsForPainting(): ReadonlyMap<ContextBlock, Rect> | undefined {
    const gesture = this.gesture;
    if (gesture?.type === 'move') {
      // Stationary frames stay frozen, since they are what every moved node is measured against
      // (R13, R18); moving frames paint live, so a pos-free one follows the members it carries.
      if (gesture.movingRegions.length === 0) return gesture.regionRects;
      return regionRectsWithDrawnMove(gesture.movingRegions, this.model, gesture.regionRects);
    }
    if (gesture?.type === 'region-resize') {
      return regionRectsWithDrawnResize(gesture, gesture.frozenRegionRects);
    }
    return undefined;
  }

  private membershipChangesFor(gesture: MoveGesture): MembershipChange[] {
    return modelsOnScreen(this.model).flatMap((model) =>
      membershipChangesForCombinedMove(model, gesture.movingRegions, gesture.selectedNodes, gesture.regionRects),
    );
  }

  // Escape while a gesture is under way abandons it: a move or resize goes back to where it
  // started, anything else ends without writing, and the pointer is ignored until it is let go.
  // A pan is only a view change, so it is not something to cancel. True when one was abandoned.
  cancelGesture(): boolean {
    if (!this.gesture || this.gesture.type === 'pan' || this.gesture.type === 'pinch') return false;
    this.abandonGesture();
    this.awaitingPointerRelease = this.activePointers.size > 0;
    this.updateCursor();
    this.requestRender();
    return true;
  }

  // Puts back whatever a gesture changed while it was under way. Only a move and the two resizes
  // edit positions as they go; every other gesture paints a preview and writes on release, so
  // letting go of it is all that undoing it takes.
  private abandonGesture(): void {
    const gesture = this.gesture;
    this.gesture = null;
    if (!gesture) return;
    switch (gesture.type) {
      case 'move':
        rollbackCombinedMove(gesture);
        return;
      case 'resize':
        Object.assign(gesture.node.pos!, gesture.startRect);
        return;
      case 'region-resize':
        rollbackRegionResize(gesture);
        return;
      case 'pan':
      case 'pinch':
      case 'edge':
      case 'create':
      case 'marquee':
      case 'draw':
      case 'drawing-resize':
      case 'edge-bend':
      case 'edge-end':
      case 'arrow':
      case 'arrow-end':
      case 'ghost-press':
        return;
      default:
        unknownGesture(gesture);
    }
  }

  // Whether this pointer belonged to a multi-touch interaction rather than to a gesture the
  // single-pointer path started — the pinch itself, and every finger left over from it.
  private releaseMultiTouch(): boolean {
    const wasPinching = this.gesture?.type === 'pinch';
    if (wasPinching) this.gesture = null;
    if (!wasPinching && !this.awaitingPointerRelease) return false;
    this.awaitingPointerRelease = this.activePointers.size > 0;
    this.updateCursor();
    this.requestRender();
    return true;
  }

  private onPointerMove(event: PointerEvent): void {
    const screen = this.eventPoint(event);
    if (this.activePointers.has(event.pointerId)) this.activePointers.set(event.pointerId, screen);
    if (this.gesture?.type === 'pinch') {
      this.applyPinch(this.gesture);
      return;
    }
    if (this.awaitingPointerRelease) return;

    const world = this.screenToWorld(screen);
    this.hoverPoint = world;

    if (!this.gesture) {
      const previousHover = this.hoverNode;
      this.hoverNode = this.hoverNodeAt(world);
      if (previousHover !== this.hoverNode) this.requestRender();
      this.updateCursor(world, event.shiftKey);
      return;
    }

    this.extendGesture(this.gesture, world, screen);
  }

  // Carries a gesture on to where the pointer now is. One answer per kind of gesture, so a kind
  // added to `Gesture` does not compile until it says what a pointer move does to it.
  private extendGesture(gesture: Gesture, world: Point, screen: Point): void {
    switch (gesture.type) {
      case 'pan':
        this.view.x = gesture.startView.x + (screen.x - gesture.startScreen.x);
        this.view.y = gesture.startView.y + (screen.y - gesture.startScreen.y);
        this.requestRender();
        this.actions.viewChanged?.();
        return;
      case 'move':
        if (!hasBecomeDrag(gesture, screen)) return;
        this.moveCarriedDrawings(gesture, applyCombinedMove(gesture, world, snapToCanvasGrid, moveReferenceOf(gesture.pressed)));
        this.requestRender();
        this.actions.viewChanged?.();
        return;
      case 'resize':
        if (!hasBecomeDrag(gesture, screen)) return;
        this.applyResize(gesture, world);
        this.requestRender();
        this.actions.viewChanged?.();
        return;
      case 'region-resize':
        if (!hasBecomeDrag(gesture, screen)) return;
        applyRegionResize(gesture, world, snapToCanvasGrid);
        this.requestRender();
        this.actions.viewChanged?.();
        return;
      case 'edge': {
        if (!hasBecomeDrag(gesture, screen)) return;
        gesture.toWorld = world;
        const rawTarget = this.hitNode(world);
        const drop = this.resolveEdgeDrop(gesture.from, rawTarget, world);
        gesture.hoverTarget = dropAttachesToNode(drop) ? rawTarget : null;
        this.requestRender();
        return;
      }
      case 'create':
        // Text is placed where the press was, so a drag with the text tool sweeps nothing out.
        if (gesture.tool === 'text') return;
        gesture.rect = normalizedRect(gesture.startWorld, world);
        this.requestRender();
        return;
      case 'marquee':
        gesture.rect = normalizedRect(gesture.startWorld, world);
        this.requestRender();
        return;
      case 'draw':
        if (extendStrokeGesture(gesture, world, screen)) this.requestRender();
        return;
      case 'edge-bend': {
        const local = this.pointInEdgeModel(gesture.edge, world);
        if (extendEdgeBend(gesture, local, this.screenScaleOf(gesture.edge.from), screen, DRAG_THRESHOLD_PX)) this.requestRender();
        return;
      }
      case 'edge-end': {
        const local = this.pointInEdgeModel(gesture.edge, world);
        const overOtherNode = this.isOverNodeOtherThan(gesture.edge, gesture.end, world);
        if (extendEdgeEnd(gesture, local, this.screenScaleOf(gesture.edge.from), screen, DRAG_THRESHOLD_PX, overOtherNode)) this.requestRender();
        return;
      }
      case 'arrow':
        if (!hasBecomeDrag(gesture, screen)) return;
        extendArrowGesture(gesture, world);
        gesture.edgeTarget = this.arrowEdgeTargetAt(gesture, world);
        this.requestRender();
        return;
      case 'arrow-end':
        if (!hasBecomeDrag(gesture, screen)) return;
        extendArrowEnd(gesture, world);
        this.requestRender();
        return;
      case 'ghost-press':
        hasBecomeDrag(gesture, screen);
        return;
      case 'drawing-resize': {
        if (!hasBecomeDrag(gesture, screen)) return;
        const localDelta = {
          x: (world.x - gesture.startWorld.x) / gesture.scale,
          y: (world.y - gesture.startWorld.y) / gesture.scale,
        };
        gesture.transform = resizedDrawingTransform(gesture.startBox, gesture.handle, localDelta, gesture);
        this.requestRender();
        return;
      }
      // A pinch follows both of its pointers, which the pointer handler does before it gets here.
      case 'pinch':
        return;
      default:
        unknownGesture(gesture);
    }
  }

  private applyResize(gesture: Extract<Gesture, { type: 'resize' }>, world: Point): void {
    const dx = (world.x - gesture.startWorld.x) / (gesture.scale ?? 1);
    const dy = (world.y - gesture.startWorld.y) / (gesture.scale ?? 1);
    const start = gesture.startRect;
    const rect = gesture.node.pos!;
    const axes = axesOf(gesture.handle);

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

  private onPointerCancel(event: PointerEvent): void {
    this.activePointers.delete(event.pointerId);
    if (this.releaseMultiTouch()) return;
    this.abandonGesture();
    this.updateCursor();
    this.requestRender();
  }

  private onPointerUp(event: PointerEvent): void {
    this.activePointers.delete(event.pointerId);
    if (this.releaseMultiTouch()) return;

    const gesture = this.gesture;
    this.gesture = null;
    this.updateCursor();
    if (!gesture) return;

    const screen = this.eventPoint(event);
    const world = this.screenToWorld(screen);

    this.finishGesture(gesture, world, event.detail);
    this.requestRender();
  }

  // What letting go of a gesture does: a drag that got under way is written, and a press that
  // never became one is a click on what was pressed. One answer per kind of gesture, so a kind
  // added to `Gesture` does not compile until it says what its release means.
  private finishGesture(gesture: Gesture, world: Point, clickCount: number): void {
    switch (gesture.type) {
      case 'move':
        if (gesture.moved) this.commitMove(gesture);
        else {
          if (!gesture.additive) this.narrowSelectionTo(gesture.pressed);
          this.dispatchPress(gesture, world, clickCount);
        }
        return;
      case 'resize':
        if (gesture.moved) this.actions.moveCommitted([gesture.node]);
        else this.clickPressed({ kind: 'node', node: gesture.node }, clickCount);
        return;
      case 'region-resize':
        if (gesture.moved) this.commitRegionResize(gesture);
        else this.clickPressed({ kind: 'region', context: gesture.context }, clickCount);
        return;
      case 'edge':
        if (gesture.moved) this.actions.completeEdge(gesture.from, this.resolveEdgeDrop(gesture.from, this.hitNode(world), world));
        else this.clickNodeOfPort(gesture.from, gesture.additive);
        return;
      case 'create':
        this.completeCreateGesture(gesture, world);
        return;
      case 'marquee':
        if (gesture.rect) this.selectInMarquee(gesture.rect);
        return;
      case 'draw':
        this.actions.createStroke(finishedStrokePoints(gesture, this.view.scale), gesture.frameHost, { ...this.drawStyle });
        return;
      case 'drawing-resize':
        if (gesture.moved && !isIdentityTransform(gesture.transform)) this.actions.resizeDrawings(gesture.drawings, gesture.transform);
        return;
      case 'edge-bend':
        if (gesture.moved) this.actions.bendEdge(gesture.edge, gesture.bend);
        return;
      case 'edge-end':
        this.releaseEdgeEnd(gesture);
        return;
      case 'arrow':
        if (gesture.moved) this.releaseArrow(gesture, world);
        return;
      case 'arrow-end':
        if (gesture.moved) this.actions.moveArrowEnd(gesture.drawing, gesture.end, gesture.point);
        return;
      case 'ghost-press':
        if (!gesture.moved) this.actions.materializeGhost(gesture.ghost);
        return;
      // The camera moved as the gesture went; letting go of it writes nothing.
      case 'pan':
      case 'pinch':
        return;
      default:
        unknownGesture(gesture);
    }
  }

  private commitMove(gesture: MoveGesture): void {
    const movedNodes = [...gesture.startPositions.keys()];
    const membershipChanges = this.membershipChangesFor(gesture);
    // Written with the move, which writes the block's file in the same step (R18a).
    keepEmptiedRegionsInPlace(gesture.undrawnRegionFrames, (block) => membersAfterChanges(block, membershipChanges));
    if (gesture.movingRegions.length > 0) {
      this.actions.regionMoved(
        gesture.movingRegions.map((context) => this.regionTargetOf(context)),
        movedNodes,
        membershipChanges,
        this.drawingMovesOf(gesture),
      );
    } else {
      this.actions.moveCommitted(movedNodes, membershipChanges, this.drawingMovesOf(gesture));
    }
  }

  // A port is part of its node, so a port pressed and let go without dragging is a click on the
  // node: shift toggles it, a plain click makes it the selection and opens its editor.
  private clickNodeOfPort(node: FlowNode, additive: boolean): void {
    if (!additive) {
      this.select(node);
      this.actions.nodeClicked(node);
      return;
    }
    const item = selectedNode(node);
    if (this.isSelected(item)) this.removeFromSelection(item);
    else this.addToSelection(item);
    this.requestRender();
  }

  // A plain click on one item of a multi-selection makes that item the selection. The press
  // could not narrow it — it might have been the start of a drag of everything selected — so the
  // release does, once it is clear there was no drag.
  private narrowSelectionTo(pressed: Movable): void {
    // By name: closing an editor on the press may have rebuilt the model under the region pressed.
    if (pressed.kind === 'region') this.selectRegion(pressed.context.block.name);
    else this.selectOnly(pressed);
  }

  // A press that selected something without dragging it has nothing to write; it was a click,
  // and a click opens the editor of whatever it landed on.
  private dispatchPress(gesture: MoveGesture, world: Point, clickCount: number): void {
    if (this.releasedOnPressedBadge(gesture, world)) return;
    this.clickPressed(gesture.pressed, clickCount);
  }

  // A badge answers a press and release on the same badge — the expand or collapse it shows.
  private releasedOnPressedBadge(gesture: MoveGesture, world: Point): boolean {
    const pressedBadge = gesture.pressedBadge;
    const badge = pressedBadge ? this.hitBadge(world) : null;
    if (!pressedBadge || badge?.node !== pressedBadge.node || badge.kind !== pressedBadge.kind) return false;
    if (badge.kind === 'open') this.actions.openExpand(badge.node);
    else this.actions.toggleExpand(badge.node);
    return true;
  }

  // Also what a handle let go without dragging is: a handle is part of what it resizes, so the
  // click is on its owner. The second click of a double-click is the double-click's own.
  private clickPressed(pressed: MoveGesture['pressed'], clickCount: number): void {
    if (clickCount >= 2 || pressed.kind === 'drawing') return;
    if (pressed.kind === 'region') this.actions.regionClicked(this.regionTargetOf(pressed.context));
    else this.actions.nodeClicked(pressed.node);
  }

  private commitRegionResize(gesture: Extract<Gesture, { type: 'region-resize' }>): void {
    // Measured against the rectangle the user dragged rather than the drawn union, so shrinking
    // past a member is what shuts it out even though the region still encloses it.
    const changes = membershipChangesForResize(this.model, gesture.context);
    this.actions.regionResized(this.regionTargetOf(gesture.context), changes);
  }

  // An unfolded frame answers hit-tests over its whole interior, so its empty space reads as
  // a press on the host. With the node tool that space is the subgraph's drawing surface
  // instead — otherwise a frame could never be drawn into, only dragged around.
  private isFrameBackground(node: FlowNode, world: Point): boolean {
    return this.expansionLayer.frameAt(world)?.host === node;
  }

  // A drawn rectangle belongs to the graph its drag started in. Crossing a frame boundary
  // makes the intended graph ambiguous — and would silently create a node whose drawn size
  // means something else in the graph it lands in — so such a drag creates nothing.
  private completeCreateGesture(gesture: Extract<Gesture, { type: 'create' }>, world: Point): void {
    if (gesture.tool === 'text') {
      this.placeTextAt(gesture.startWorld);
      return;
    }
    if (!gesture.rect || !this.isBigEnoughToCreate(gesture.rect)) return;
    const startFrame = this.expansionLayer.frameAt(gesture.startWorld);
    const endFrame = this.expansionLayer.frameAt(world);
    if ((startFrame?.host ?? null) !== (endFrame?.host ?? null)) return;
    const rect = this.snapCreateRect(startFrame ? inverseTransformRect(gesture.rect, startFrame.transform) : gesture.rect);
    if (gesture.tool !== 'context') {
      this.actions.createNode(rect, startFrame?.host ?? null);
      return;
    }
    // Membership is what the drawing meant: every node the rectangle encloses joins, measured in
    // the coordinates of the graph that will own the block (R9).
    const model = startFrame?.model ?? this.model;
    const enclosed = model.nodes.filter((node) => rectContainsRect(rect, displayRectOf(model, node)));
    this.actions.createRegion(rect, startFrame?.host ?? null, enclosed.map((node) => node.name));
  }

  private isBigEnoughToCreate(rect: Rect): boolean {
    return rect.w * this.view.scale > CREATE_MIN_SCREEN_WIDTH && rect.h * this.view.scale > CREATE_MIN_SCREEN_HEIGHT;
  }

  private inSameModel(nodeA: FlowNode | null, nodeB: FlowNode | null): boolean {
    if (!nodeA || !nodeB) return false;
    return (this.expansionLayer.modelOf(nodeA) ?? this.model) === (this.expansionLayer.modelOf(nodeB) ?? this.model);
  }

  // Port-drag between an expanded frame and the surrounding graph resolves to a single-level
  // subgraph refinement (§5.7 target-side entering a frame, §5.8 source-side leaving one).
  private resolveEdgeDrop(from: FlowNode, rawTarget: FlowNode | null, world: Point): EdgeDrop {
    if (rawTarget === from) return { kind: 'source' };
    const ontoNode = rawTarget ? this.dropOntoNode(from, rawTarget) : null;
    return ontoNode ?? this.dropOntoEmptyCanvas(from, rawTarget, world);
  }

  // Null when the two nodes are in different graphs and no single-level form joins them.
  private dropOntoNode(from: FlowNode, rawTarget: FlowNode): EdgeDrop | null {
    if (this.inSameModel(from, rawTarget)) return { kind: 'node', target: rawTarget };
    if (this.expansionLayer.isEmbedded(from)) {
      // §5.8: an edge dragged out of a frame lands on a sibling of the frame's host.
      // Single-level: the host must share a graph with the drop target.
      const host = this.expansionLayer.hostOf(from);
      if (!host || host === rawTarget || !this.inSameModel(host, rawTarget)) return null;
      return { kind: 'out-of-frame', target: rawTarget, host, innerName: from.name };
    }
    const host = this.expansionLayer.hostOf(rawTarget);
    // Dropping from a host onto a node inside its own frame would be a self-edge; reject it.
    if (!host || host === from || !this.inSameModel(from, host)) return null;
    return { kind: 'into-frame', target: host, innerName: rawTarget.name };
  }

  // A frame's empty interior hit-tests as its host, so "released on empty canvas" means no node
  // under the cursor *or* only the frame the cursor is drawing inside.
  //
  // A drag that started at the top level always creates something where it landed. One that
  // left a frame can only express two single-level forms — a sibling in the frame it left, or a
  // node one level out joined by an `{Inner Source}` edge on the host (§5.8) — and releasing it
  // anywhere else, including on a node it cannot legally reach, creates nothing.
  private dropOntoEmptyCanvas(from: FlowNode, rawTarget: FlowNode | null, world: Point): EdgeDrop {
    const host = this.expansionLayer.hostOf(from);
    if (!host) {
      const ghost = this.hitGhost(world);
      return ghost ? { kind: 'ghost', ghost } : { kind: 'empty', point: world };
    }
    if (rawTarget && !this.isFrameBackground(rawTarget, world)) return { kind: 'rejected' };

    const dropFrame = this.expansionLayer.frameAt(world);
    const dropHost = dropFrame?.host ?? null;
    const point = dropFrame ? inverseTransformPoint(world, dropFrame.transform) : world;
    if (dropHost === host) return { kind: 'empty-inner', host, point };
    if (dropHost === this.expansionLayer.hostOf(host)) {
      return { kind: 'empty-outer', host, innerName: from.name, point };
    }
    return { kind: 'rejected' };
  }

  // Marquee reaches into unfolded frames, but a node is skipped when one of its host
  // frames is also caught — dragging a frame already carries its contents. Regions join only
  // when the marquee encloses their whole frame: a region is a large mostly-empty area, and a
  // grazing drag must not claim it (R50).
  private selectInMarquee(rect: Rect): void {
    const candidates = this.expansionLayer.locus ? [...this.expansionLayer.locus.keys()] : this.model.nodes;
    for (const node of candidates) {
      if (rectsIntersect(rect, this.rect(node))) this.addToSelection(selectedNode(node));
    }
    for (const node of this.selected.nodes()) {
      if (this.hasSelectedAncestorFrame(node)) this.removeFromSelection(selectedNode(node));
    }
    for (const context of this.model.contexts) {
      const frame = regionRectOf(this.model, context);
      if (frame && rectContainsRect(rect, frame)) this.addToSelection(selectedRegion(context));
    }
    const surfaces = this.drawingSurfaces();
    const selectedNodes = new Set(this.selected.nodes());
    for (const drawing of drawingsInsideRect(surfaces, rect)) {
      const surface = surfaces.find((candidate) => candidate.model === drawing.model)!;
      if (this.isInsideMovingFrame(surface.host, selectedNodes)) continue;
      this.addToSelection(selectedDrawing(drawing, surfaceKeyOf(surface)));
    }
  }

  private hasSelectedAncestorFrame(node: FlowNode): boolean {
    let host = this.expansionLayer.hostOf(node);
    while (host) {
      if (this.isSelected(selectedNode(host))) return true;
      host = this.expansionLayer.hostOf(host);
    }
    return false;
  }

  private snapCreateRect(rect: Rect): Rect {
    return {
      x: snapToCanvasGrid(rect.x),
      y: snapToCanvasGrid(rect.y),
      w: Math.max(MIN_NODE_WIDTH, snapToCanvasGrid(rect.w)),
      h: Math.max(MIN_NODE_HEIGHT, snapToCanvasGrid(rect.h)),
    };
  }

  private onDoubleClick(event: MouseEvent): void {
    // A pen or arrow tapped twice is drawing, not asking for a node or an editor.
    if (this.sceneTransition || this.drawsOverEverything()) return;
    const world = this.screenToWorld(this.eventPoint(event));
    // Edges win over nodes so edges inside unfolded frames stay editable — a frame always
    // contains its subgraph's edges.
    const edge = this.hitEdge(world);
    if (edge) {
      this.selectEdge(edge);
      this.actions.editEdge(edge);
      return;
    }
    const text = this.hitTextAbove(world);
    if (text) {
      this.selectOnlyDrawing(text);
      this.actions.editText(text);
      return;
    }
    const titledNode = this.hitNodeTitle(world);
    if (titledNode) {
      this.select(titledNode);
      this.actions.editNodeTitle(titledNode);
      return;
    }
    const titledRegion = this.hitRegionTitle(world);
    if (titledRegion) {
      this.selectRegion(titledRegion.block.name);
      this.actions.editRegionTitle(this.regionTargetOf(titledRegion));
      return;
    }
    const describedNode = this.hitNodeDescription(world);
    if (describedNode) {
      this.select(describedNode);
      this.actions.editNodeDescription(describedNode);
      return;
    }
    const subgraph = this.subgraphToOpenAt(world);
    if (subgraph) {
      this.select(subgraph);
      this.actions.openExpand(subgraph);
      return;
    }
    if (this.hitNode(world) || this.hitGhost(world) || this.hitDrawingAbove(null, world)) return;
    const target = this.creationTargetAt(world);
    this.actions.quickCreateNode(target.point, target.frameHost);
  }

  // Right-click reads the same target a press would land on and hands it to the app to build a
  // menu; an affordance stands for the thing it belongs to, a port or handle for its node. It never
  // creates, so it reads the target as the select tool does. Whatever it lands on — a node, an edge,
  // a region or a drawing — is selected the same way first (`selectForMenu`).
  private onContextMenu(event: MouseEvent): void {
    event.preventDefault();
    const world = this.screenToWorld(this.eventPoint(event));
    const screenPoint = { x: event.clientX, y: event.clientY };
    const target = this.pressTargetAt(world, { creating: false });
    switch (target.kind) {
      case 'port':
      case 'node-handle':
        this.openNodeMenu(target.node, screenPoint, null);
        return;
      case 'node':
        this.openNodeMenu(target.node, screenPoint, this.isFrameBackground(target.node, world) ? world : null);
        return;
      case 'selected-edge-grip':
      case 'edge-end-handle':
      case 'edge':
        this.openEdgeMenu(target.edge, screenPoint);
        return;
      case 'region-handle':
      case 'region':
        this.openRegionMenu(target.context, screenPoint);
        return;
      case 'drawing':
      case 'arrow-end-handle':
        this.openDrawingMenu(target.drawing, screenPoint);
        return;
      case 'drawing-handle':
        this.actions.contextMenu({ kind: 'drawing' }, screenPoint);
        return;
      case 'ghost':
      case 'canvas':
        this.actions.contextMenu({ kind: 'canvas', world }, screenPoint);
        return;
      default:
        unknownPressTarget(target);
    }
  }

  // What a right-click lands on becomes the selection, so its menu acts on it — unless it is
  // already part of the selection, which is then left as it is for the menu to act on whole.
  private selectForMenu(item: Selected): void {
    if (!this.isSelected(item)) this.selectOnly(item);
  }

  private openNodeMenu(node: FlowNode, screenPoint: Point, frameInterior: Point | null): void {
    this.selectForMenu(selectedNode(node));
    this.actions.contextMenu({ kind: 'node', node, frameInterior }, screenPoint);
  }

  private openEdgeMenu(edge: ModelEdge, screenPoint: Point): void {
    this.selectForMenu(selectedEdge(edge));
    this.actions.contextMenu({ kind: 'edge', edge }, screenPoint);
  }

  private openRegionMenu(region: ModelContext, screenPoint: Point): void {
    this.selectForMenu(selectedRegion(region));
    this.actions.contextMenu({ kind: 'region', region: this.regionTargetOf(region) }, screenPoint);
  }

  private openDrawingMenu(drawing: DrawingSelection, screenPoint: Point): void {
    const item = this.selectedDrawingOn(drawing);
    if (item) this.selectForMenu(item);
    this.actions.contextMenu({ kind: 'drawing' }, screenPoint);
  }

  // The scale a node is actually drawn at: the camera's, times the frame nesting it sits in.
  // Hit tolerances divide by this so a target stays equally easy to hit however deeply it is
  // nested — and it has to be the product, because the clamps applied to it are not linear.
  private screenScaleOf(node: FlowNode): number {
    return this.view.scale * this.expansionLayer.scaleOf(node);
  }

  // Descending into an unfolded frame: the point in the subgraph's own coordinates, or null
  // when it falls outside the frame's interior. The one place the frame transform is inverted.
  private pointInsideFrame(expansion: FrameExpansion, local: Point): Point | null {
    if (!rectContains(expansion.inner, local)) return null;
    return inverseTransformPoint(local, expansion.transform);
  }

  private hitNode(world: Point): FlowNode | null {
    return this.hitNodeIn(this.model, world);
  }

  private hitNodeIn(model: FlowModel, world: Point): FlowNode | null {
    for (let index = model.nodes.length - 1; index >= 0; index -= 1) {
      const node = model.nodes[index];
      const expansion = model.display?.expansions.get(node);
      const inside = expansion ? this.pointInsideFrame(expansion, world) : null;
      // A frame answers for its whole interior, so a miss inside it is a hit on the host.
      if (expansion && inside) return this.hitNodeIn(expansion.subModel, inside) ?? node;
      if (rectContains(displayRectOf(model, node), world)) return node;
    }
    return null;
  }

  // Narrows a node hit to the node's title text, so double-clicking the title renames the node
  // while the rest of it edits the description. Ghosts are a separate list and so are never
  // titled.
  private hitNodeTitle(world: Point): FlowNode | null {
    const node = this.hitNode(world);
    if (!node) return null;
    const placement = this.titlePlacementOf(node);
    return placement && rectContains(placement.rect, world) ? node : null;
  }

  // The node whose description a double-click here edits. A node that dives on a double-click
  // shares its body with the dive, so only its description band edits; an unfolded frame draws no
  // description, so its interior never does.
  hitNodeDescription(world: Point): FlowNode | null {
    const node = this.hitNode(world);
    const placement = node && this.descriptionPlacementOf(node);
    if (!node || !placement) return null;
    if (!this.opensSubgraphOnDoubleClick(node)) return node;
    return rectContains(placement.rect, world) ? node : null;
  }

  // The node a double-click should dive into.
  subgraphToOpenAt(world: Point): FlowNode | null {
    const node = this.hitNode(world);
    return node && this.opensSubgraphOnDoubleClick(node) ? node : null;
  }

  // The `expand` trait is read from the model that owns the node rather than the top-level one,
  // so a node sitting inside an unfolded frame opens just as a top-level one does.
  private opensSubgraphOnDoubleClick(node: FlowNode): boolean {
    if (!this.doubleClickOpensSubgraph) return false;
    const owningModel = this.expansionLayer.modelOf(node) ?? this.model;
    return Boolean(owningModel.traits.get(node)?.expand);
  }

  private hitGhost(world: Point): GhostNode | null {
    return this.model.ghosts.find((ghost) => rectContains(ghost.pos, world)) ?? null;
  }

  // Ports sit where the node's outline crosses the lines from its centre to the midpoints of
  // its sides, so on a slanted or pointed shape they stay on the ink. Their hit radius is the
  // same as on a rectangle; only where they are drawn moves.
  private portPositions(node: FlowNode): Point[] {
    const { x, y, w, h } = this.rect(node);
    const sideMidpoints = [
      { x: x + w / 2, y },
      { x: x + w, y: y + h / 2 },
      { x: x + w / 2, y: y + h },
      { x, y: y + h / 2 },
    ];
    return sideMidpoints.map((midpoint) => this.outlinePointToward(node, midpoint));
  }

  private outlinePointToward(node: FlowNode, toward: Point): Point {
    return shapeBorderPointToward(this.drawnShapeOf(node), this.rect(node), toward);
  }

  private drawnShapeOf(node: FlowNode): ReturnType<typeof drawnShapeOf> {
    return drawnShapeOf(this.expansionLayer.modelOf(node) ?? this.model, node);
  }

  private portOfNodeNear(node: FlowNode, world: Point): Point | null {
    const hitRadius = PORT_HIT_RADIUS / this.view.scale;
    for (const port of this.portPositions(node)) {
      if (Math.hypot(world.x - port.x, world.y - port.y) <= hitRadius) return port;
    }
    return null;
  }

  private nodesShowingPorts(): Set<FlowNode> {
    const nodes = new Set(this.selected.nodes());
    if (this.hoverNode) nodes.add(this.hoverNode);
    return nodes;
  }

  private hitPort(world: Point): { node: FlowNode; port: Point } | null {
    for (const node of this.nodesShowingPorts()) {
      const port = this.portOfNodeNear(node, world);
      if (port) return { node, port };
    }
    return null;
  }

  // Ports straddle the node's border, so aiming at one takes the cursor outside the node's
  // rectangle. Hover has to outlive that crossing or the port disappears as it is reached for.
  private hoverNodeAt(world: Point): FlowNode | null {
    const hit = this.hitNode(world);
    if (hit) return hit;
    const held = this.hoverNode;
    return held && this.portOfNodeNear(held, world) ? held : null;
  }

  private cornerHandles(): CornerHandles | null {
    const sole = this.soleSelection();
    if (sole?.kind === 'node') return { kind: 'node-handle', node: sole.node, frame: this.selectionOutlineAround(this.rect(sole.node)) };
    if (sole?.kind === 'drawings' && !loneArrowOf(sole.resizable)) {
      return { kind: 'drawing-handle', resizable: sole.resizable, frame: this.drawingHandleFrame(sole.resizable) };
    }
    if (sole?.kind !== 'region') return null;
    const rect = this.selectedRegionDisplayRectOf(sole.context);
    return rect ? { kind: 'region-handle', context: sole.context, frame: handleFrameAround(rect, 0) } : null;
  }

  private hitCornerHandle(world: Point): PressTarget | null {
    const handles = this.cornerHandles();
    const handle = handles && hitResizeHandle(handles.frame, world, this.handleReach());
    if (!handles || !handle) return null;
    switch (handles.kind) {
      case 'node-handle':
        return { kind: 'node-handle', node: handles.node, handle };
      case 'region-handle':
        return { kind: 'region-handle', context: handles.context, handle };
      case 'drawing-handle':
        return { kind: 'drawing-handle', resizable: handles.resizable, handle };
    }
  }

  // How far a handle reaches, in world units: the same on screen at every zoom.
  private handleReach(): number {
    return HANDLE_HIT_RADIUS_PX / this.view.scale;
  }

  // Regions answer gestures only in the graph the canvas is showing: one inside an unfolded
  // frame belongs to that file's own picture, and is edited by opening it.
  private regionRectOfContext(context: ModelContext): Rect | null {
    return regionRectOf(this.model, context);
  }

  private selectedRegionDisplayRectOf(context: ModelContext): Rect | null {
    const resizing = this.gesture?.type === 'region-resize' ? this.gesture : null;
    return (
      regionRectDuringResize(context, resizing)
      ?? this.regionRectOfContext(context)
    );
  }

  // The frame and the name label, never the interior: a region encloses nodes it does not own, so
  // a press inside it has to fall through to the marquee (R27). Topmost first, so the region drawn
  // last wins where two frames overlap.
  private hitRegion(world: Point): ModelContext | null {
    return hitRegionAt(
      this.model,
      world,
      this.view.scale,
      (name, rect) => regionLabelBand(this.ctx, name, rect),
    );
  }

  // Narrows a region hit to its name label, so double-clicking the border keeps its existing
  // meaning and only the painted title opens inline rename.
  private hitRegionTitle(world: Point): ModelContext | null {
    const region = this.hitRegion(world);
    if (!region) return null;
    const placement = this.regionTitlePlacementOf(region);
    return placement && rectContains(placement.rect, world) ? region : null;
  }

  private hitBadge(world: Point): BadgeHit | null {
    return this.hitBadgeIn(this.model, world);
  }

  private hitBadgeIn(model: FlowModel, world: Point): BadgeHit | null {
    for (let index = model.nodes.length - 1; index >= 0; index -= 1) {
      const node = model.nodes[index];
      const hitRadius = BADGE_HIT_RADIUS / Math.min(this.screenScaleOf(node), 1);
      for (const badge of nodeBadges(model, node, this.expansionLayer.isOpen(node.id))) {
        if (Math.hypot(world.x - badge.x, world.y - badge.y) <= hitRadius) {
          return { kind: badge.kind, node };
        }
      }
      const expansion = model.display?.expansions.get(node);
      const inside = expansion ? this.pointInsideFrame(expansion, world) : null;
      if (expansion && inside) {
        const hit = this.hitBadgeIn(expansion.subModel, inside);
        if (hit) return hit;
      }
    }
    return null;
  }

  private hitEdge(world: Point): ModelEdge | null {
    return this.hitEdgeIn(this.model, world);
  }

  // Unlike nodes and badges, every containing frame is searched before this model's own edges:
  // an edge inside a frame is drawn over the frame's fill, so it wins wherever they overlap.
  private hitEdgeIn(model: FlowModel, world: Point): ModelEdge | null {
    for (const expansion of model.display?.expansions.values() ?? []) {
      const inside = this.pointInsideFrame(expansion, world);
      if (!inside) continue;
      const hit = this.hitEdgeIn(expansion.subModel, inside);
      if (hit) return hit;
    }
    for (const edge of model.edges) {
      const geometry = this.edgeGeometryOf(edge);
      if (!geometry) continue;
      if (geometry.labelRect && rectContains(geometry.labelRect, world)) return edge;
      if (distanceToEdgePath(world, geometry.path) <= EDGE_HIT_DISTANCE / this.screenScaleOf(edge.from)) return edge;
    }
    return null;
  }

  // A model rebuild makes fresh ModelEdge objects: the open flow's on every setModel, a frame's
  // subgraph whenever its file is edited. Null once the edge is gone or no longer drawn.
  private currentEdgeMatching(edge: ModelEdge): ModelEdge | null {
    const matches = (candidate: ModelEdge): boolean => isSameEdge(candidate, edge);
    return this.model.edges.find(matches) ?? this.expansionLayer.findEdgeWhere(matches);
  }

  // The bend drag a press at `world` would start on `edge`, or null when it misses the edge's grip.
  private edgeBendGrabbedAt(edge: ModelEdge, world: Point, screen: Point): EdgeBendGesture | null {
    const geometry = this.edgeGeometryOf(edge);
    const local = this.pointInEdgeModel(edge, world);
    if (!geometry || !gripContains(geometry, local, this.screenScaleOf(edge.from))) return null;
    return beginEdgeBend(edge, geometry, local, screen);
  }

  private edgeGripContains(edge: ModelEdge, world: Point): boolean {
    const geometry = this.edgeGeometryOf(edge);
    return geometry != null && gripContains(geometry, this.pointInEdgeModel(edge, world), this.screenScaleOf(edge.from));
  }

  // An edge's geometry is in the coordinates of the model that draws it, which for an edge inside
  // an unfolded frame is the frame's subgraph. That model's locus already composes every frame
  // above it, so the point is mapped in one step rather than descended into frame by frame.
  private pointInEdgeModel(edge: ModelEdge, world: Point): Point {
    const locus = this.expansionLayer.locusOf(edge.from);
    return locus ? inverseTransformPoint(world, locus.transform) : world;
  }

  private edgeRoutesInFlight(): EdgeRouteOverrides | null {
    if (this.gesture?.type === 'edge-bend') return bendOverridesOf(this.gesture);
    if (this.gesture?.type === 'edge-end') return edgeEndOverridesOf(this.gesture);
    return null;
  }

  // What bare canvas shows under each tool: where a press will make something, and what.
  private canvasCursorOfTool(): CanvasCursor {
    if (this.tool === 'node' || this.tool === 'draw' || this.tool === 'arrow') return 'crosshair';
    return this.tool === 'text' ? 'text' : 'default';
  }

  private updateCursor(world?: Point, shiftKey = false): void {
    this.canvas.style.cursor = this.cursorAt(world, shiftKey);
  }

  private cursorAt(world: Point | undefined, shiftKey: boolean): CanvasCursor {
    if (this.spaceDown || this.gesture?.type === 'pan') return 'grab';
    const canvasCursor = this.canvasCursorOfTool();
    if (!world || this.drawsOverEverything()) return canvasCursor;
    return cursorFor(this.pressTargetAt(world, { creating: this.createsOnPress(shiftKey) }), canvasCursor);
  }

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private scenePainter(hiddenTitles: HiddenCanvasTitles): ScenePainter {
    return new ScenePainter({
      regionRects: this.regionRectsForPainting(),
      drawingTransforms: this.drawingTransformsInFlight(),
      edgeRoutes: this.edgeRoutesInFlight(),
      drawingReplacements: this.drawingReplacementsInFlight(),
      ctx: this.ctx,
      rough: this.rough,
      baseRoughness: this.baseRoughness,
      selectedEdges: this.selected.edges(),
      hiddenTitles,
      edgeGeometry: this.edgeGeometry,
      expansions: this.expansionLayer,
      images: (src) => this.images.imageFor(src),
    });
  }

  // Resolves once every image a paint has asked for is decoded (or known undecodable), to whether
  // any still had to be. A snapshot drawn before then shows placeholders where the pictures will be.
  imagesSettled(): Promise<boolean> {
    return this.images.whenSettled();
  }

  private render(): void {
    const { ctx } = this;
    this.edgeGeometry.clear();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (this.sceneTransition) {
      this.renderSceneTransition(this.sceneTransition, this.scenePainter(this.hiddenTitles));
      return;
    }

    const expansionState = this.expansionLayer.layout(this.model, performance.now());
    this.expansionLayer.collectLoci(this.model);
    this.holdLaidOutDrawings();
    this.selected.resolve(this.resolversOnceLaidOut());
    const painter = this.scenePainter(this.hiddenTitles);
    const dpr = this.devicePixelRatio;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawGridIfVisible(this.view, this.diveDepth);

    const { x, y, scale } = this.view;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * x, dpr * y);

    painter.drawScene(this.model);
    this.drawSelectionDecorations();
    this.drawPorts();
    this.drawGestureOverlay(painter);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawNotice();

    this.actions.afterRender?.();
    if (expansionState.animating) this.requestRender();
  }

  private renderSceneTransition(transition: SceneTransition, painter: ScenePainter): void {
    const { ctx } = this;
    const dpr = this.devicePixelRatio;
    const now = performance.now();

    if (transition.phase === 'hold') {
      this.expansionLayer.layout(transition.outgoing.model, now);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.drawGridIfVisible(transition.outgoing.view, transition.outgoing.diveDepth);
      this.drawWorldScene(painter, transition.outgoing.model, transition.outgoing.view, 1);
      return;
    }

    const t = Math.min(1, (now - transition.startTime) / transition.duration);
    const eased = easeInOutCubic(t);
    const parentView = interpolateView(transition.parentFrom, transition.parentTo, eased, transition.bounds);
    const childView = childViewLinkedTo(parentView, transition.link);
    const parentIsIncoming = transition.mode === 'out';

    const parentModel = parentIsIncoming ? transition.incoming.model : transition.outgoing.model;
    const childModel = parentIsIncoming ? transition.outgoing.model : transition.incoming.model;
    if (!transition.inlineAnchor) this.expansionLayer.layout(parentModel, now);
    this.expansionLayer.layout(childModel, now);

    this.view = { ...(parentIsIncoming ? parentView : childView) };
    const parentAlpha = parentIsIncoming ? eased : 1 - eased;
    const childAlpha = transition.childDrawnByParent ? 1 : (parentIsIncoming ? 1 - eased : eased);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Each scene's grid rides with its own camera and the two crossfade, so the grid being left
    // magnifies away while the destination's grows in, both resolving towards the new depth.
    const outgoingView = parentIsIncoming ? childView : parentView;
    const depth = lerp(transition.outgoing.diveDepth, this.diveDepth, eased);
    this.drawGridIfVisible(outgoingView, depth, 1 - eased);
    this.drawGridIfVisible(this.view, depth, eased);
    this.drawWorldScene(painter, parentModel, parentView, parentAlpha);

    // The child scene is clipped to the node's on-screen rectangle so the subgraph reads
    // as living inside the node; by the end of the dive that rectangle exceeds the
    // viewport and the clip becomes a no-op.
    const nodeScreen = {
      x: transition.nodeRect.x * parentView.scale + parentView.x,
      y: transition.nodeRect.y * parentView.scale + parentView.y,
      w: transition.nodeRect.w * parentView.scale,
      h: transition.nodeRect.h * parentView.scale,
    };
    this.drawWorldScene(painter, childModel, childView, childAlpha, nodeScreen);

    this.actions.viewChanged?.();
    this.actions.afterRender?.();
    if (t >= 1) this.finishSceneTransition();
    else this.requestRender();
  }

  private drawWorldScene(
    painter: ScenePainter,
    model: FlowModel,
    view: View,
    alpha: number,
    clipScreenRect: Rect | null = null,
  ): void {
    if (alpha <= 0.01) return;
    const { ctx } = this;
    const dpr = this.devicePixelRatio;
    ctx.save();
    if (clipScreenRect) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(clipScreenRect.x, clipScreenRect.y, clipScreenRect.w, clipScreenRect.h);
      ctx.clip();
    }
    ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.x, dpr * view.y);
    ctx.globalAlpha = alpha;
    painter.drawScene(model);
    ctx.restore();
  }

  // Only the live canvas honours the preference; an export draws whatever its own grid
  // checkbox asked for, so renderSnapshot calls drawGrid directly.
  private drawGridIfVisible(view: View, depth: number, opacity = 1): void {
    if (this.gridIsVisible) this.drawGrid(view, depth, opacity);
  }

  private drawGrid(view: View, depth: number, opacity = 1): void {
    this.gridPainter.paint(this.ctx, {
      view,
      viewport: this.viewport,
      pixelRatio: this.devicePixelRatio,
      depth,
      color: canvasPalette.grid,
      opacity,
    });
  }

  private layOutNodeText(model: FlowModel, node: FlowNode, rect: Rect): NodeTextLayout {
    const typography = nodeTypography(nodeTextSizeIn(model, node));
    return layOutNodeText(this.ctx, node, rect, this.expansionLayer.descriptionFor(node, model.sourcePath), typography);
  }

  // World-space rect and typography of a node's title as drawn, or null when the node is
  // not currently visible. Unfolded frames title their host differently from a plain node,
  // so callers get the variant's font, alignment and colour alongside the band.
  titlePlacementOf(node: FlowNode): TitlePlacement | null {
    const drawn = this.drawnNodeTextOf(node);
    if (!drawn) return null;
    const { model, expansion, textBox } = drawn;
    if (expansion) {
      return {
        rect: drawn.toWorld(frameTitleBand(this.ctx, node, expansion.frame)),
        fontPx: FRAME_TITLE_FONT_PX,
        align: 'left',
        color: canvasPalette.expandStroke,
        screenScale: this.screenScaleOf(node),
      };
    }
    return {
      rect: drawn.toWorld(titleBandOf(textBox, this.layOutNodeText(model, node, textBox))),
      fontPx: nodeTypography(nodeTextSizeIn(model, node)).titleFontPx,
      align: 'center',
      color: canvasPalette.ink,
      screenScale: this.screenScaleOf(node),
    };
  }

  // World-space rect and typography of a node's description as drawn — a single line's band under
  // the title when it has none — or null when the node is not visible or is an unfolded frame,
  // which draws no description.
  descriptionPlacementOf(node: FlowNode): DescriptionPlacement | null {
    const drawn = this.drawnNodeTextOf(node);
    if (!drawn || drawn.expansion) return null;
    const { model, textBox } = drawn;
    const layout = this.layOutNodeText(model, node, textBox);
    return {
      rect: drawn.toWorld(descriptionBandOf(textBox, layout)),
      fontPx: layout.typography.descriptionFontPx,
      lineHeight: layout.typography.descriptionLineHeight,
      align: 'center',
      color: canvasPalette.muted,
      screenScale: this.screenScaleOf(node),
    };
  }

  // Where a node's text is drawn: the model laying it out, its frame if it is unfolded, the box
  // the painter lays its text out in (the shape's, which every overlay has to use too), and the
  // way back from that model's coordinates to the world's.
  private drawnNodeTextOf(node: FlowNode): DrawnNodeText | null {
    const locus = this.expansionLayer.locusOf(node);
    if (this.expansionLayer.hasLoci() && !locus) return null;
    const model = locus?.model ?? this.model;
    return {
      model,
      expansion: model.display?.expansions.get(node) ?? null,
      textBox: shapeTextBox(drawnShapeOf(model, node), displayRectOf(model, node)),
      toWorld: (rect) => (locus ? transformRect(rect, locus.transform) : rect),
    };
  }

  // World-space rect and typography of a region's name label as drawn, or null when the region
  // has no geometry on the canvas.
  regionTitlePlacementOf(context: ModelContext): TitlePlacement | null {
    const rect = this.regionRectOfContext(context);
    if (!rect) return null;
    return {
      rect: regionLabelBand(this.ctx, context.block.name, rect),
      fontPx: FRAME_TITLE_FONT_PX,
      align: 'left',
      color: canvasPalette.regionStroke,
      screenScale: this.view.scale,
    };
  }

  regionTitlePlacementOfTarget(region: RegionTarget): TitlePlacement | null {
    const context = this.model.contexts.find((candidate) => candidate.block === region.block);
    return context ? this.regionTitlePlacementOf(context) : null;
  }

  private drawSelectionDecorations(): void {
    this.drawSelectedRegionOutlines();
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = canvasPalette.select;
    ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
    ctx.setLineDash([6 / this.view.scale, 4 / this.view.scale]);
    const visibleNodeRects = this.selected.nodes().filter((node) => this.isNodeVisible(node)).map((node) => this.rect(node));
    for (const rect of [...visibleNodeRects, ...this.selectedDrawingOutlines()]) {
      const { x, y, w, h } = this.selectionOutlineAround(rect).outline;
      ctx.strokeRect(x, y, w, h);
    }
    ctx.setLineDash([]);
    for (const { x, y, w, h } of this.selectedGroupOutlines().map((union) => padRect(union, GROUP_OUTLINE_INFLATE))) {
      ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();

    this.drawSelectedEdgeGrip();
    this.drawEndHandles();
    this.drawResizeHandles();
  }

  // The outline drawn around a selected node or drawing, which a lone one's handles sit on.
  private selectionOutlineAround(rect: Rect): HandleFrame {
    return handleFrameAround(rect, SELECTION_OUTLINE_INFLATE_PX / this.view.scale);
  }

  private drawResizeHandles(): void {
    const frame = this.drawnHandleFrame();
    if (!frame) return;
    const handleSize = RESIZE_HANDLE_SIZE_PX / this.view.scale;
    this.ctx.fillStyle = canvasPalette.select;
    for (const origin of selectionHandleOrigins(frame.outline, handleSize)) {
      this.ctx.fillRect(origin.x, origin.y, handleSize, handleSize);
    }
  }

  // A labelled edge is grabbed by its label, so only an unlabelled one gets a drawn grip; a
  // self-loop, which cannot be bent, gets none.
  private drawSelectedEdgeGrip(): void {
    const edge = this.edgeSelectedAlone();
    const geometry = edge ? this.edgeGeometryOf(edge) : null;
    if (!edge || !geometry?.chord || !canBendAlong(geometry.chord) || geometry.labelRect) return;
    const center = this.edgeAnchor(edge);
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.arc(center.x, center.y, EDGE_GRIP_DRAWN_RADIUS_PX / this.view.scale, 0, Math.PI * 2);
    ctx.fillStyle = canvasPalette.portFill;
    ctx.fill();
    ctx.strokeStyle = canvasPalette.select;
    ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
    ctx.stroke();
    ctx.restore();
  }

  // Handles belong to a selection of exactly one node, one region, one drawing or one group; any
  // other selection is not resizable, and handles it would not answer would lie about what a press
  // does.
  private drawnHandleFrame(): HandleFrame | null {
    const handles = this.cornerHandles();
    if (handles?.kind === 'node-handle' && !this.isNodeVisible(handles.node)) return null;
    return handles?.frame ?? null;
  }

  // Every selected region gets the same dashed outline a node does, drawn on its frame rather
  // than inside it, so the thing under the pointer is the thing that will move.
  private drawSelectedRegionOutlines(): void {
    const { ctx } = this;
    for (const context of this.selected.regions()) {
      const rect = this.selectedRegionDisplayRectOf(context);
      if (!rect) continue;
      ctx.save();
      ctx.strokeStyle = canvasPalette.select;
      ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
      ctx.setLineDash([6 / this.view.scale, 4 / this.view.scale]);
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }
  }

  private drawPorts(): void {
    if (this.drawsOverEverything() || (this.gesture && this.gesture.type !== 'edge')) return;
    const { ctx } = this;
    const nodesWithPorts = this.nodesShowingPorts();
    const radius = PORT_RADIUS / Math.min(this.view.scale, 1.2);
    for (const node of nodesWithPorts) {
      if (!this.isNodeVisible(node)) continue;
      for (const port of this.portPositions(node)) {
        ctx.beginPath();
        ctx.arc(port.x, port.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = canvasPalette.portFill;
        ctx.fill();
        ctx.strokeStyle = canvasPalette.select;
        ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
        ctx.stroke();
      }
    }
  }

  private drawGestureOverlay(painter: ScenePainter): void {
    const gesture = this.gesture;
    if (!gesture) return;
    const { ctx } = this;

    if (gesture.type === 'create' && gesture.rect) {
      ctx.save();
      ctx.strokeStyle = canvasPalette.select;
      ctx.setLineDash([7 / this.view.scale, 5 / this.view.scale]);
      ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
      ctx.strokeRect(gesture.rect.x, gesture.rect.y, gesture.rect.w, gesture.rect.h);
      ctx.restore();
    } else if (gesture.type === 'marquee' && gesture.rect) {
      ctx.fillStyle = canvasPalette.marqueeFill;
      ctx.fillRect(gesture.rect.x, gesture.rect.y, gesture.rect.w, gesture.rect.h);
      ctx.strokeStyle = canvasPalette.select;
      ctx.lineWidth = 1 / this.view.scale;
      ctx.strokeRect(gesture.rect.x, gesture.rect.y, gesture.rect.w, gesture.rect.h);
    } else if (gesture.type === 'edge') {
      this.drawEdgeInFlight(gesture.from, gesture.toWorld, gesture.hoverTarget, painter);
    } else if (gesture.type === 'draw') {
      const { scale, tx, ty } = gesture.transform;
      ctx.save();
      ctx.transform(scale, 0, 0, scale, tx, ty);
      inkStroke(ctx, gesture.points, drawingInkColor(this.drawStyle.color), STROKE_LINE_WIDTHS[this.drawStyle.width]);
      ctx.restore();
    } else if (gesture.type === 'arrow' && gesture.moved) {
      this.drawArrowGestureOverlay(gesture, painter);
    } else if (gesture.type === 'edge-end' && gesture.moved && gesture.drop.kind === 'detach') {
      this.drawDetachingEdgeOverlay(gesture, gesture.drop.point, painter);
    }
  }

  // The dashed edge a port drag (or an arrow-tool drag from a node) is drawing, with the node it
  // would join lit up.
  private drawEdgeInFlight(from: FlowNode, toWorld: Point, hoverTarget: FlowNode | null, painter: ScenePainter): void {
    const { ctx } = this;
    const start = this.outlinePointToward(from, toWorld);
    const end = hoverTarget ? this.outlinePointToward(hoverTarget, rectCenter(this.rect(from))) : toWorld;
    ctx.save();
    ctx.strokeStyle = canvasPalette.select;
    ctx.setLineDash([7 / this.view.scale, 5 / this.view.scale]);
    ctx.lineWidth = 1.6 / this.view.scale;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.restore();
    painter.drawArrowhead('arrow', start, end, canvasPalette.select);
    if (!hoverTarget) return;
    const { x, y, w, h } = this.rect(hoverTarget);
    const inflate = EDGE_TARGET_OUTLINE_INFLATE_PX / this.view.scale;
    ctx.save();
    ctx.strokeStyle = canvasPalette.select;
    ctx.lineWidth = 2 / this.view.scale;
    ctx.strokeRect(x - inflate, y - inflate, w + inflate * 2, h + inflate * 2);
    ctx.restore();
  }

  // Joining two nodes, the drag shows the edge it would write; anywhere else, the arrow.
  private drawArrowGestureOverlay(gesture: ArrowGesture, painter: ScenePainter): void {
    if (gesture.fromNode && gesture.edgeTarget) {
      this.drawEdgeInFlight(gesture.fromNode, transformPoint(gesture.end, gesture.transform), gesture.edgeTarget, painter);
      return;
    }
    this.drawArrowPreview(painter, gesture.transform, {
      color: this.drawStyle.color,
      width: this.drawStyle.width,
      line: DEFAULT_ARROW_LINE,
      startHead: DEFAULT_ARROW_START_HEAD,
      endHead: DEFAULT_ARROW_END_HEAD,
      points: [gesture.start, gesture.end],
    });
  }

  // The free arrow an edge pulled off its node would become, drawn where the edge was.
  private drawDetachingEdgeOverlay(gesture: EdgeEndGesture, dropped: Point, painter: ScenePainter): void {
    const style = edgeStyleIn(this.modelOfEdge(gesture.edge), gesture.edge);
    this.drawArrowPreview(painter, this.edgeModelTransform(gesture.edge), {
      ...detachedArrowStyle(gesture.edge, style),
      points: detachedArrowPoints(gesture, dropped),
    });
  }

  private drawArrowPreview(painter: ScenePainter, transform: FrameTransform, arrow: Omit<ArrowDrawing, 'kind' | 'id' | 'graph'>): void {
    const { scale, tx, ty } = transform;
    this.ctx.save();
    this.ctx.transform(scale, 0, 0, scale, tx, ty);
    painter.drawFreeArrow({ ...arrow, id: ARROW_PREVIEW_ID });
    this.ctx.restore();
  }

  // A short message beside the pointer — for an edit the canvas could not make, shown where the
  // user is looking rather than somewhere they are not.
  flashNotice(text: string): void {
    this.notice = { text, world: this.pointerOrViewportCenter(), until: performance.now() + NOTICE_MS };
    this.requestRender();
    setTimeout(() => this.requestRender(), NOTICE_MS);
  }

  // Drawn in screen pixels, so it reads the same at every zoom.
  private drawNotice(): void {
    if (this.notice && performance.now() >= this.notice.until) this.notice = null;
    if (!this.notice) return;
    const { ctx } = this;
    const anchor = this.worldToScreen(this.notice.world);
    ctx.save();
    ctx.font = NOTICE_FONT;
    const width = ctx.measureText(this.notice.text).width + NOTICE_PADDING_PX * 2;
    const height = 13 + NOTICE_PADDING_PX * 2;
    const left = Math.max(0, Math.min(anchor.x + NOTICE_OFFSET_PX, this.viewport.width - width));
    const top = Math.max(0, Math.min(anchor.y + NOTICE_OFFSET_PX, this.viewport.height - height));
    ctx.fillStyle = canvasPalette.edgeLabelBg;
    ctx.strokeStyle = canvasPalette.error;
    ctx.lineWidth = 1;
    ctx.fillRect(left, top, width, height);
    ctx.strokeRect(left, top, width, height);
    ctx.fillStyle = canvasPalette.ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.notice.text, left + NOTICE_PADDING_PX, top + height / 2);
    ctx.restore();
  }

  // Every model on screen that drawings can be made in, outermost first.
  private drawingSurfaces(): ViewDrawingSurface[] {
    return [
      { model: this.model, transform: TOP_LEVEL_TRANSFORM, clip: null, host: null },
      ...this.expansionLayer.openFrames().map((frame) => ({
        model: frame.model,
        transform: frame.transform,
        clip: frame.interior,
        host: frame.host,
      })),
    ];
  }

  // A drawing under the point, unless something of the graph is there: drawings are painted over
  // everything but never stand in the way of a node. An unfolded frame's empty interior counts as
  // nothing, so the drawings made inside a frame can be picked up.
  // A text under the point, as a press would find it — the one thing a double-click edits in place
  // among the drawings.
  private hitTextAbove(world: Point): DrawingSelection | null {
    const hit = this.hitDrawingAbove(this.hitNode(world), world);
    const drawing = hit && hit.model.visuals?.drawings().find((candidate) => candidate.id === hit.id);
    return drawing?.kind === TEXT_KIND ? hit : null;
  }

  // Text goes where the press was: the top-left of its first line, in the graph under the point.
  private placeTextAt(world: Point): void {
    const target = this.creationTargetAt(world);
    this.actions.placeText(target.point, target.frameHost);
  }

  // A stored text as laid out now — found by where it is stored, since every edit rebuilds the
  // models — with the transform from its graph's units to the world's. Null when it is not text
  // or no longer shown.
  laidOutText(stored: StoredDrawing): LaidOutText | null {
    const surface = this.drawingSurfaces().find((candidate) => isSurfaceStoring(candidate, stored));
    const drawing = surface?.model.visuals?.drawings().find((candidate) => candidate.id === stored.id);
    if (!surface || drawing?.kind !== TEXT_KIND) return null;
    return { text: drawing, transform: surface.transform, selection: { model: surface.model, id: stored.id } };
  }

  // Where the graph under `frameHost` sits in the world, or null when its frame is not unfolded.
  graphTransformUnder(frameHost: FlowNode | null): FrameTransform | null {
    return this.drawingSurfaces().find((surface) => surface.host === frameHost)?.transform ?? null;
  }

  // Measures text in the canvas's own font machinery, so a box measured here is the box the
  // painter fills.
  lineMeasurer(): LineMeasurer {
    return canvasLineMeasurer(this.ctx);
  }

  private hitDrawingAbove(node: FlowNode | null, world: Point): DrawingSelection | null {
    if (node && !this.isFrameBackground(node, world)) return null;
    return hitDrawingAt(this.drawingSurfaces(), world, EDGE_HIT_DISTANCE / this.view.scale);
  }

  private pressDrawing(pressed: DrawingSelection, world: Point, screen: Point, shiftKey: boolean): void {
    this.actions.canvasClicked();
    const item = this.selectedDrawingOn(pressed);
    if (item) this.pressToSelectAndMove(item, world, screen, shiftKey);
  }

  private selectOnlyDrawing(drawing: DrawingSelection): void {
    const item = this.selectedDrawingOn(drawing);
    if (item) this.selectOnly(item);
  }

  private groupOfDrawing(drawing: DrawingSelection): string[] {
    return drawing.model.visuals?.drawingGroupOf(drawing.id) ?? [drawing.id];
  }

  // Everything a selection can hold in the graph on screen: its nodes (an unfolded frame brings
  // what is inside it along), its regions, and every drawing not already riding in a selected
  // frame. Edges are left to the nodes they belong to, which every edit of a selection follows.
  selectAll(): void {
    this.selected.replaceWith([
      ...this.model.nodes.map((node) => selectedNode(node)),
      ...this.model.contexts.map((context) => selectedRegion(context)),
    ]);
    const selectedNodes = new Set(this.model.nodes);
    for (const surface of this.drawingSurfaces()) {
      if (this.isInsideMovingFrame(surface.host, selectedNodes)) continue;
      for (const drawing of surface.model.visuals?.drawings() ?? []) {
        this.addToSelection(selectedDrawing({ model: surface.model, id: drawing.id }, surfaceKeyOf(surface)));
      }
    }
    this.requestRender();
  }

  // Selects every drawing grouped with one already selected — after a grouping changes what
  // belongs together, the selection follows it.
  holdWholeGroups(): void {
    for (const drawing of this.selected.drawings()) {
      const item = this.selectedDrawingOn(drawing);
      if (item) this.addToSelection(item);
    }
    this.requestRender();
  }

  private surfaceOfModel(model: FlowModel): ViewDrawingSurface | null {
    return this.drawingSurfaces().find((surface) => surface.model === model) ?? null;
  }

  // Edits rebuild models, so a selected drawing is found again on the surface it was selected on —
  // the same model when it survived, otherwise the one now laid out in its place. A drawing that is
  // gone, or whose frame closed, leaves the selection.
  private drawingAsLaidOut(item: SelectedOf<'drawing'>, surfaces: readonly ViewDrawingSurface[]): SelectedOf<'drawing'> | null {
    const surface = surfaces.find((candidate) => candidate.model === item.drawing.model)
      ?? surfaces.find((candidate) => surfaceKeyOf(candidate) === item.surfaceKey);
    const laidOut = surface?.model.visuals?.drawings().find((candidate) => candidate.id === item.drawing.id);
    if (!surface || !laidOut) return null;
    return sameOrNew(item, item.drawing.model, surface.model, (model) => selectedDrawing({ model, id: item.drawing.id }, item.surfaceKey));
  }

  // Each drawing is selected where it is first laid out: the open graph before any frame showing it.
  private holdLaidOutDrawings(): void {
    if (this.drawingsToHold.length === 0) return;
    const surfaces = this.drawingSurfaces();
    for (const stored of this.drawingsToHold) {
      const surface = surfaces.find((candidate) => isSurfaceStoring(candidate, stored));
      if (surface) this.addToSelection(selectedDrawing({ model: surface.model, id: stored.id }, surfaceKeyOf(surface)));
    }
    this.drawingsToHold = [];
  }

  // World rects of the selected drawings that are not grouped, following any drag in progress. A
  // grouped drawing is outlined only by its group's outline.
  private selectedDrawingOutlines(): Rect[] {
    const surfaces = this.drawingSurfaces();
    return this.selected.drawings().flatMap((held) => {
      if (this.groupOfDrawing(held).length > 1) return [];
      const surface = surfaces.find((candidate) => candidate.model === held.model);
      const laidOut = surface?.model.visuals?.drawings().find((candidate) => candidate.id === held.id);
      return surface && laidOut ? [worldBoundsOf(this.drawingAsShown(held, laidOut), surface)] : [];
    });
  }

  // One solid outline around each selected group, standing in for its members' own.
  private selectedGroupOutlines(): Rect[] {
    const surfaces = this.drawingSurfaces();
    const outlined = new Set<string>();
    return this.selected.drawings().flatMap((held) => {
      const group = this.groupOfDrawing(held);
      const groupKey = storedDrawingKey(held.model, [...group].sort().join(' '));
      const surface = surfaces.find((candidate) => candidate.model === held.model);
      if (group.length < 2 || !surface || outlined.has(groupKey)) return [];
      outlined.add(groupKey);
      const members = new Set(group);
      const memberBounds = (surface.model.visuals?.drawings() ?? [])
        .filter((drawing) => members.has(drawing.id))
        .map((drawing) => worldBoundsOf(this.drawingAsShown(held, drawing), surface));
      const union = boundsOfRects(memberBounds);
      return union ? [union] : [];
    });
  }

  // How far each drawing a gesture is carrying has been moved or stretched so far, keyed by its
  // stored key. Painted over the stored drawing; the layer is written only when the drag lands.
  private drawingTransformsInFlight(): ReadonlyMap<string, DrawingTransform> | null {
    const gesture = this.gesture;
    if (gesture?.type === 'drawing-resize') return new Map(gesture.storedKeys.map((key) => [key, gesture.transform]));
    if (gesture?.type !== 'move') return null;
    return new Map([...gesture.drawingOffsets].map(([key, offset]) => [key, translationBy(offset)]));
  }

  private drawingAsShown(selection: DrawingSelection, drawing: CanvasDrawing): CanvasDrawing {
    const transform = this.drawingTransformsInFlight()?.get(storedDrawingKey(selection.model, selection.id));
    return transform ? drawingAsCarried(drawing, transform, this.lineMeasurer()) : drawing;
  }

  // The selection is a lone drawing, or exactly the members of one group (a grouped drawing is never
  // held alone, so a single group selected means every held drawing shares the first one's group)
  // — the drawings a corner can resize.
  private resizableDrawingSelection(): ResizableDrawings | null {
    const drawings = this.selected.drawings();
    const [first] = drawings;
    if (!first) return null;
    const group = new Set(this.groupOfDrawing(first));
    const isOneWholeGroup = drawings.length === group.size
      && drawings.every((held) => held.model === first.model && group.has(held.id));
    if (!isOneWholeGroup) return null;
    const surface = this.surfaceOfModel(first.model);
    const members = (surface?.model.visuals?.drawings() ?? []).filter((drawing) => group.has(drawing.id));
    if (!surface || members.length !== group.size) return null;
    return { surface, drawings: members.map((drawing) => ({ model: first.model, id: drawing.id })), members };
  }

  // On the outline the selection is drawn with: a lone drawing's own, or its group's.
  private drawingHandleFrame(resizable: ResizableDrawings): HandleFrame {
    const shownBounds = resizable.members.map((drawing) =>
      worldBoundsOf(this.drawingAsShown({ model: resizable.surface.model, id: drawing.id }, drawing), resizable.surface));
    const bounds = boundsOfRects(shownBounds)!;
    return resizable.members.length > 1 ? handleFrameAround(bounds, GROUP_OUTLINE_INFLATE) : this.selectionOutlineAround(bounds);
  }
  // The pen and the arrow tool lay ink over whatever is under them, so neither grabs anything.
  private drawsOverEverything(): boolean {
    return this.tool === 'draw' || this.tool === 'arrow';
  }

  // The model an edge is drawn in — an unfolded frame's subgraph, or the open graph — and the
  // transform from its units to the world's.
  private modelOfEdge(edge: ModelEdge): FlowModel {
    return this.expansionLayer.modelOf(edge.from) ?? this.model;
  }

  private edgeModelTransform(edge: ModelEdge): FrameTransform {
    return this.expansionLayer.locusOf(edge.from)?.transform ?? TOP_LEVEL_TRANSFORM;
  }

  // The dots at a lone selected edge's ends, in world units: where it leaves and meets its nodes. A
  // self-loop has no chord, and no end it could be pulled off by.
  private edgeEndHandles(): { edge: ModelEdge; end: EdgeEnd; point: Point }[] {
    const edge = this.edgeSelectedAlone();
    const geometry = edge ? this.edgeGeometryOf(edge) : null;
    if (!edge || !geometry?.chord || geometry.path.length < 2) return [];
    const transform = this.edgeModelTransform(edge);
    const { path } = geometry;
    return [
      { edge, end: 'start' as const, point: transformPoint(path[0], transform) },
      { edge, end: 'end' as const, point: transformPoint(path[path.length - 1], transform) },
    ];
  }

  // The dots at a lone selected arrow's ends, in world units, following any drag in progress.
  private arrowEndHandles(): { drawing: DrawingSelection; end: EdgeEnd; point: Point }[] {
    const sole = this.soleSelection();
    const arrow = sole?.kind === 'drawings' ? loneArrowOf(sole.resizable) : null;
    if (sole?.kind !== 'drawings' || !arrow) return [];
    const [selection] = sole.resizable.drawings;
    const shown = this.drawingReplacementsInFlight()?.get(storedDrawingKey(selection.model, selection.id))
      ?? this.drawingAsShown(selection, arrow);
    if (shown.kind !== ARROW_KIND) return [];
    const { transform } = sole.resizable.surface;
    return [
      { drawing: selection, end: 'start' as const, point: transformPoint(shown.points[0], transform) },
      { drawing: selection, end: 'end' as const, point: transformPoint(shown.points[1], transform) },
    ];
  }

  private hitEndHandle(world: Point): PressTarget | null {
    const isNear = (point: Point) => distanceBetween(world, point) * this.view.scale <= EDGE_END_HIT_RADIUS_PX;
    const edgeEnd = this.edgeEndHandles().find(({ point }) => isNear(point));
    if (edgeEnd) return { kind: 'edge-end-handle', edge: edgeEnd.edge, end: edgeEnd.end };
    const arrowEnd = this.arrowEndHandles().find(({ point }) => isNear(point));
    return arrowEnd ? { kind: 'arrow-end-handle', drawing: arrowEnd.drawing, end: arrowEnd.end } : null;
  }

  private drawEndHandles(): void {
    const { ctx } = this;
    const points = [...this.edgeEndHandles(), ...this.arrowEndHandles()].map(({ point }) => point);
    ctx.save();
    ctx.fillStyle = canvasPalette.portFill;
    ctx.strokeStyle = canvasPalette.select;
    ctx.lineWidth = SELECTION_LINE_WIDTH_PX / this.view.scale;
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, END_HANDLE_DRAWN_RADIUS_PX / this.view.scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Everything is measured before the press closes the editors, which can rebuild the model; the
  // gesture then holds the edge as it stands afterwards.
  private beginEdgeEndDrag(edge: ModelEdge, end: EdgeEnd, screen: Point): EdgeEndGesture | null {
    const endpoints = edgeEndpointsOf(this.modelOfEdge(edge), edge);
    const geometry = this.edgeGeometryOf(edge);
    this.actions.canvasClicked();
    if (!endpoints || !geometry) return null;
    const current = this.currentEdgeMatching(edge) ?? edge;
    const { path } = geometry;
    const keptPoint = end === 'start' ? path[path.length - 1] : path[0];
    return beginEdgeEnd(current, end, { endpoint: end === 'start' ? endpoints.from : endpoints.to, keptPoint }, screen);
  }

  private beginArrowEndDrag(drawing: DrawingSelection, end: EdgeEnd, world: Point, screen: Point): ArrowEndGesture {
    this.actions.canvasClicked();
    const transform = this.surfaceOfModel(drawing.model)?.transform ?? TOP_LEVEL_TRANSFORM;
    return beginArrowEnd(drawing, end, transform, world, screen);
  }

  // A node other than the one this end meets, under the pointer: an unfolded frame's empty interior
  // is canvas, as it is to every other drop.
  private isOverNodeOtherThan(edge: ModelEdge, end: EdgeEnd, world: Point): boolean {
    const hit = this.hitNode(world);
    if (!hit || this.isFrameBackground(hit, world)) return false;
    return hit !== (end === 'start' ? edge.from : edge.to);
  }

  private releaseEdgeEnd(gesture: EdgeEndGesture): void {
    const { edge, end, drop } = gesture;
    if (!gesture.moved) return;
    if (drop.kind === 'pin') this.actions.pinEdgeEnd(edge, end, drop.angle);
    else if (drop.kind === 'detach') {
      this.actions.detachEdge(edge, detachedArrowPoints(gesture, drop.point), this.expansionLayer.hostOf(edge.from));
    }
  }

  // The node an arrow-tool drag from a node would join it to, released here — a release a port drag
  // would turn into an edge onto a node already on the canvas.
  private arrowEdgeTargetAt(gesture: ArrowGesture, world: Point): FlowNode | null {
    if (!gesture.fromNode) return null;
    const rawTarget = this.hitNode(world);
    return dropAttachesToNode(this.resolveEdgeDrop(gesture.fromNode, rawTarget, world)) ? rawTarget : null;
  }

  // A drag that came back to where it started draws no arrow: there would be nothing to point with.
  private releaseArrow(gesture: ArrowGesture, world: Point): void {
    extendArrowGesture(gesture, world);
    if (gesture.fromNode && this.arrowEdgeTargetAt(gesture, world)) {
      this.actions.completeEdge(gesture.fromNode, this.resolveEdgeDrop(gesture.fromNode, this.hitNode(world), world));
      return;
    }
    const screenLength = distanceBetween(gesture.start, gesture.end) * gesture.transform.scale * this.view.scale;
    if (screenLength < DRAG_THRESHOLD_PX) return;
    this.actions.createArrow([gesture.start, gesture.end], gesture.frameHost, { ...this.drawStyle });
  }

  // The arrow whose end is being dragged, as it would be let go now — painted in place of the
  // stored one, which is written only when the drag lands.
  private drawingReplacementsInFlight(): ReadonlyMap<string, CanvasDrawing> | null {
    const gesture = this.gesture;
    if (gesture?.type !== 'arrow-end' || !gesture.moved) return null;
    const { model, id } = gesture.drawing;
    const arrow = model.visuals?.drawings().find((drawing) => drawing.id === id);
    if (arrow?.kind !== ARROW_KIND) return null;
    return new Map([[storedDrawingKey(model, id), { ...arrow, points: withArrowEnd(arrow.points, gesture.end, gesture.point) }]]);
  }
}

// A lone, ungrouped arrow is reshaped by its end dots rather than by a box's handles.
function loneArrowOf(resizable: ResizableDrawings): ArrowDrawing | null {
  const [only] = resizable.members;
  return resizable.members.length === 1 && only.kind === ARROW_KIND ? only : null;
}

function hasBecomeDrag(gesture: DragStart, screen: Point): boolean {
  if (!gesture.moved && distanceBetween(screen, gesture.startScreen) < DRAG_THRESHOLD_PX) return false;
  gesture.moved = true;
  return true;
}

// An image never distorts, so whatever it is resized with scales evenly by every handle. Text
// scales evenly by a corner, its top or its bottom; a side gives it a width to wrap to instead,
// and strokes resized with it stretch.
function keepsAspectWhenResized(members: readonly CanvasDrawing[], handle: ResizeHandle): boolean {
  if (members.some((drawing) => drawing.kind === IMAGE_KIND)) return true;
  return members.some((drawing) => drawing.kind === TEXT_KIND) && axesOf(handle).y !== 0;
}

function isSurfaceStoring(surface: ViewDrawingSurface, stored: StoredDrawing): boolean {
  const { model } = surface;
  return model.sourcePath === stored.path
    && model.sourceScope === stored.scope
    && (model.visuals?.drawings().some((drawing) => drawing.id === stored.id) ?? false);
}

// A resolver's answer for a selected thing that is to stay exactly as it is.
function stillSelected<Item extends Selected>(item: Item): Item {
  return item;
}

// A resolver's answer once it has found what `was` is now: the selected item itself when that is
// the very same object, so a selection nothing has changed under compares as untouched.
function sameOrNew<Item extends Selected, Held>(item: Item, was: Held, now: Held, selectedAs: (found: Held) => Item): Item {
  return was === now ? item : selectedAs(now);
}

function surfaceKeyOf(surface: ViewDrawingSurface): string {
  return [surface.host?.id ?? '', surface.model.sourcePath ?? '', surface.model.sourceScope ?? ''].join('\n');
}

function isTypingTarget(element: EventTarget | null): boolean {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

