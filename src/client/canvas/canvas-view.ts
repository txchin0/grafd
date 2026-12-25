// The canvas as an interactive surface: the pan/zoom transform, the active tool, hover and
// selection state, hit-testing, and the camera animations for subgraph navigation. Every document
// mutation is delegated to the `actions` callbacks supplied by main.ts.
//
// A press is settled here — what it landed on, and what that selects — and whatever drag it starts
// is handed to a gesture object (gestures/), which the view then only carries the pointer to: it
// asks the gesture what a move does, what letting go means and what to paint, and never which kind
// of gesture it holds.
//
// Drawing the scene itself belongs to ScenePainter, which this builds fresh for each render
// pass; what stays here is the editing chrome the painter must not know about — selection
// outlines, handles and ports. A gesture under way draws its own.
//
// The ExpansionLayer decorates each model with per-frame display geometry (`model.display`).
// Read a node's rect through `displayRectOf`, never its authored `pos`, or an unfolded frame
// measures at its collapsed size and warp offsets are ignored.

// Resolved by the import map in index.html to the served copy of rough.esm.js.
import rough from 'roughjs';
import type { ContextBlock, FlowDocument, FlowNode, Rect } from '../../shared/flow-format.js';
import { DEFAULT_ROUGHNESS } from '../../shared/manifest.js';
import { DEFAULT_DRAWING_STYLE, type CanvasDrawing, type DrawingStyle } from '../../shared/canvas-drawings.js';
import type { DrawingTransform } from '../../shared/drawing-geometry.js';
import { IMAGE_KIND } from '../../shared/canvas-image.js';
import { TEXT_KIND, type TextDrawing } from '../../shared/canvas-text.js';
import { canvasLineMeasurer, drawingAsCarried, type LineMeasurer } from './text-drawing-layout.js';
import {
  displayGhostRectOf,
  displayRectOf,
  displayRects,
  findNodeById,
  isSameEdge,
  regionRectOf,
  type EdgeDeclaration,
  type FlowModel,
  type GhostNode,
  type MembershipChange,
  type ModelContext,
  type ModelEdge,
} from '../flow-doc.js';
import { boundsOfPoints, distanceBetween, easeInOutCubic, lerp, rectCenter, rectContains, type Point } from '../geometry.js';
import { boundsOfRects, padRect } from '../../shared/rect-math.js';
import { distanceToEdgePath, type EdgeGeometry } from './edge-path.js';
import { drawnShapeOf, edgeEndpointsOf, edgePathBounds, type EdgeGeometryMap } from './edge-layout.js';
import { EDGE_END_HIT_RADIUS_PX, beginEdgeEnd } from './edge-end-gesture.js';
import { beginArrowEnd, beginArrowGesture } from './arrow-gesture.js';
import { ARROW_KIND, type ArrowDrawing } from '../../shared/canvas-arrow.js';
import { beginEdgeBend, gripContains } from './edge-bend-gesture.js';
import { canBendAlong } from './edge-bend.js';
import type { EdgeBend, EdgeEnd } from '../../shared/canvas-edge-style.js';
import { layOutNodeFace } from './node-face.js';
import { shapeBorderPointToward } from './node-shapes.js';
import { BADGE_HIT_RADIUS, nearestBadgeWithin, nodeBadges, type BadgeHit } from './node-badges.js';
import { regionInkOf, ScenePainter, type ScenePainterOptions } from './scene-painter.js';
import {
  FRAME_TITLE_FONT_PX,
  descriptionBandOf,
  frameTitleBand,
  regionLabelBand,
  titleBandOf,
} from './node-metrics.js';
import { regionRectDuringResize } from './region-gestures.js';
import { hitRegionAt } from './region-hit-test.js';
import { hitDrawingAt, worldBoundsOf } from './drawing-hit-test.js';
import { shownDrawingIn, shownDrawingsOf } from './drawing-displacement.js';
import { storedDrawingKey, type DrawingMove, type DrawingSelection, type StoredDrawing } from './drawing-selection.js';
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
import { beginStrokeGesture } from './stroke-gesture.js';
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
import { WheelIntentReader, ZOOM_STEP_FACTOR } from './wheel-intent.js';
import { GridPainter } from './grid-painter.js';
import { createImageCache, decodeImageInBrowser, type ImageCache, type ImageDecoder } from './image-cache.js';
import {
  inverseTransformPoint,
  modelsOnScreen,
  transformPoint,
  transformRect,
  type ExpansionLayer,
  type FrameExpansion,
  type FrameTransform,
  type LayoutOptions,
} from './expansion.js';

import { PanGesture, PinchGesture } from './gestures/camera-gestures.js';
import { CreateGesture, GhostPressGesture, MarqueeGesture, type CreatingTool } from './gestures/canvas-gestures.js';
import type { EdgeDrop } from './gestures/edge-drop.js';
import { EdgeBendDrag, EdgeEndDrag, EdgePress, PortDragGesture } from './gestures/edge-gestures.js';
import type { CanvasGesture, GestureHost, Movable } from './gestures/gesture.js';
import { SELECTION_LINE_WIDTH_PX } from './gestures/gesture-overlays.js';
import { ArrowDrag, ArrowEndDrag, StrokeDrag } from './gestures/ink-gestures.js';
import { MoveGesture } from './gestures/move-gesture.js';
import { NudgeGesture } from './gestures/nudge-gesture.js';
import {
  DrawingResizeGesture,
  NodeResizeGesture,
  RegionResizeGesture,
  type ResizableDrawings,
} from './gestures/resize-gestures.js';
import { isSurfaceStoring, surfaceKeyOf, type ViewDrawingSurface } from './view-drawing-surface.js';

export type { EdgeDrop } from './gestures/edge-drop.js';
export type { ViewDrawingSurface } from './view-drawing-surface.js';
export type { CameraLink, View, ViewportSize } from './camera-transition.js';
export { childViewLinkedTo, interpolateView, parentViewLinkedTo } from './camera-transition.js';

export type Tool = 'select' | 'node' | 'context' | 'draw' | 'text' | 'arrow';

// What the pen draws with. A stroke takes its colour and width; an arrow takes all of it.
export type DrawStyle = DrawingStyle;

// A text as the view has laid it out: in its graph's units, with the transform to world units.
export interface LaidOutText {
  text: TextDrawing;
  transform: FrameTransform;
}

// The selection when it is exactly one thing (soleSelection): one node, region or edge, or the
// drawings a handle resizes as one.
type SoleSelection =
  | SelectedOf<'node' | 'region' | 'edge'>
  | { kind: 'drawings'; resizable: ResizableDrawings };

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

// Rects and points reaching these callbacks are expressed in the coordinate space of the
// graph that will own the new node — world space at the top level, frame-local space
// whenever a frame host comes with them.
export interface CanvasActions {
  // A press is about to change things in place: whatever edit is still pending is to be finished.
  settleEdits?(): void;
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
  edgeClicked(edge: ModelEdge): void;
  // Double-clicked: opened as a click opens it, ready for its label to be typed.
  editEdge(edge: ModelEdge): void;
  // Null takes the bend away, returning the edge to its automatic route.
  bendEdge(edge: ModelEdge, bend: EdgeBend | null): void;
  // Pins the angle one end of the edge meets its node at.
  pinEdgeEnd(edge: ModelEdge, end: EdgeEnd, angle: number): void;
  // Moves one end of the edge to where `declaration` says the edge now runs, with the bend it keeps.
  reconnectEdge(edge: ModelEdge, end: EdgeEnd, declaration: EdgeDeclaration, bend: EdgeBend | null): void;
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
const PORT_RADIUS = 5;
const PORT_HIT_RADIUS = 14;
// Wider than the drawn stroke because rough.js jitters the ink a few pixels off the ideal curve.
const EDGE_HIT_DISTANCE = 10;
// Screen pixels: how large the grip is drawn on a selected, unlabelled edge.
const EDGE_GRIP_DRAWN_RADIUS_PX = 4.5;
const END_HANDLE_DRAWN_RADIUS_PX = 5;
const FIT_PADDING = 80;
// Where the origin sits relative to the viewport centre when there is nothing to frame.
const EMPTY_CANVAS_ORIGIN = { x: 200, y: 150 };
const EMPTY_SNAPSHOT_SIZE = { w: 400, h: 300 };
// Screen pixels: how far the selection outline sits outside a node or drawing.
const SELECTION_OUTLINE_INFLATE_PX = 5;
const RESIZE_HANDLE_SIZE_PX = 8;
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
  // Where the pictures drawn come from, for a canvas that cannot take decoded pixels.
  images?(src: string): CanvasImageSource | null;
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
  drawStyle: DrawStyle = { ...DEFAULT_DRAWING_STYLE };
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
  private gesture: CanvasGesture | null = null;
  private readonly gestureHost: GestureHost = this.asGestureHost();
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
      this.actions.settleEdits?.();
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

  private layoutUnderGesture(): LayoutOptions {
    const { gesture } = this;
    if (!gesture) return {};
    return { holdDrawings: true, ...(gesture.regionsIfLetGo ? { restingRegions: (model) => gesture.regionsIfLetGo!(model) } : {}) };
  }

  private layoutDisplayGeometry(model: FlowModel): void {
    this.expansionLayer.layout(model, performance.now(), this.layoutUnderGesture());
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

  // The graph shown under `frameHost`, or the one on screen, laid out as the canvas shows it.
  graphShownUnder(frameHost: FlowNode | null): FlowModel {
    if (!this.model.display) this.refreshDisplayGeometry();
    return frameHost ? this.expansionLayer.frameFor(frameHost)?.model ?? this.model : this.model;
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

  // The world rect an edge is drawn within, or the one around the nodes it joins until it has been.
  edgeBounds(edge: ModelEdge): Rect {
    const path = this.edgeGeometryOf(edge)?.path;
    const drawn = path && boundsOfPoints(path);
    if (drawn) return transformRect(drawn, this.edgeModelTransform(edge));
    const source = this.rect(edge.from);
    if (!edge.to) return source;
    return boundsOfRects([source, 'ghost' in edge.to ? edge.to.pos : this.rect(edge.to)])!;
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

  // Whether a press at `world` would land on one of a node's badges, which answer a click themselves.
  pressesBadgeAt(world: Point): boolean {
    const target = this.pressTargetAt(world, { creating: false });
    return target.kind === 'node' && target.badge != null;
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
  // omitted, buttons included, and the draw is synchronous rather than rAF-queued so the caller can
  // read the pixels back the moment this returns.
  renderSnapshot({ canvas, viewport, pixelRatio, background, grid, images }: SnapshotRequest): void {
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
        this.drawGrid(view, this.diveDepth, 1, new GridPainter(() => canvas.ownerDocument.createElement('canvas')));
      }
      ctx.setTransform(
        pixelRatio * view.scale, 0, 0, pixelRatio * view.scale,
        pixelRatio * view.x, pixelRatio * view.y,
      );
      this.scenePainter(NO_HIDDEN_TITLES, {
        drawsButtons: false,
        selectedEdges: [],
        ...(images ? { images } : {}),
      }).drawScene(this.model);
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
    this.actions.settleEdits?.();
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
      this.gesture = new PanGesture(this.gestureHost, screen);
      this.updateCursor();
      return;
    }
    if (event.button !== 0) return;

    if (this.tool === 'draw') {
      this.actions.canvasClicked();
      this.gesture = new StrokeDrag(this.gestureHost, beginStrokeGesture(this.expansionLayer.frameAt(world), world, screen));
      this.requestRender();
      return;
    }
    if (this.tool === 'arrow') {
      this.actions.canvasClicked();
      const fromNode = this.nodeAnsweringPress(this.hitNode(world), world, true);
      this.gesture = new ArrowDrag(this.gestureHost, beginArrowGesture(this.expansionLayer.frameAt(world), fromNode, world, screen));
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
        this.gesture = new PortDragGesture(this.gestureHost, target.node, world, screen, event.shiftKey);
        return;
      case 'drawing-handle':
        this.gesture = new DrawingResizeGesture(this.gestureHost, target.resizable, target.handle, world, screen);
        return;
      case 'selected-edge-grip':
        this.gesture = this.edgeBendGrabbedAt(target.edge, world, screen);
        return;
      case 'node-handle':
        this.gesture = new NodeResizeGesture(this.gestureHost, target.node, target.handle, world, screen);
        return;
      case 'region-handle':
        this.gesture = new RegionResizeGesture(this.gestureHost, target.context, target.handle, world, screen);
        return;
      case 'node':
        this.pressNode(target.node, target.badge, world, screen, event.shiftKey);
        return;
      case 'ghost':
        this.gesture = new GhostPressGesture(this.gestureHost, target.ghost, screen);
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

  // Moves everything selected that a drag can carry by `distance`, in the units of the graph it is
  // drawn in, as one drag of it would. Presses in a row carry on one run, written as one move once
  // `finishNudge` ends it. False when there is nothing to move, or something else is under way.
  nudgeSelection(distance: Point): boolean {
    if (this.sceneTransition) return false;
    if (this.gesture instanceof NudgeGesture && !this.gesture.carriesTheSelection()) this.finishNudge();
    if (!this.gesture) {
      this.layOutNow();
      this.gesture = NudgeGesture.ofSelection(this.gestureHost);
    }
    if (!(this.gesture instanceof NudgeGesture)) return false;
    this.gesture.nudge(distance);
    return true;
  }

  isNudging(): boolean {
    return this.gesture instanceof NudgeGesture;
  }

  finishNudge(): void {
    if (!(this.gesture instanceof NudgeGesture)) return;
    const nudge = this.gesture;
    this.gesture = null;
    nudge.finish();
    this.requestRender();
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
      // There is nothing yet to add to a selection, and shift never makes anything, so a ghost is
      // canvas to it.
      case 'ghost':
        this.pressCanvas(world, screen, true, false);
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
    this.gesture = new MoveGesture(this.gestureHost, { pressed, pressedBadge: badge, additive: shiftKey }, world, screen);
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
    this.gesture = this.edgeBendGrabbedAt(pressed, world, screen) ?? new EdgePress(this.gestureHost, pressed, screen);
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
    // — the same contract a node press has. Closing one can commit a new name, which rebuilds the
    // model under the region just hit.
    this.actions.canvasClicked();
    const pressed = this.model.contexts.find((context) => context.block === region.block) ?? region;
    this.pressToSelectAndMove(selectedRegion(pressed), world, screen, shiftKey);
  }

  private pressCanvas(world: Point, screen: Point, shiftKey: boolean, creating: boolean): void {
    const finishesNaming = this.isNamingInPlace();
    if (!shiftKey) {
      this.selected.clear();
      this.actions.canvasClicked();
    }
    this.gesture = creating
      ? new CreateGesture(this.gestureHost, this.tool as CreatingTool, world, finishesNaming)
      : new MarqueeGesture(this.gestureHost, world);
    this.requestRender();
  }

  private isNamingInPlace(): boolean {
    const { nodeId, descriptionNodeId, regionName } = this.hiddenTitles;
    return nodeId != null || descriptionNodeId != null || regionName != null;
  }

  private isInsideMovingFrame(host: FlowNode | null, moving: ReadonlySet<FlowNode>): boolean {
    for (let frameHost = host; frameHost; frameHost = this.expansionLayer.hostOf(frameHost)) {
      if (moving.has(frameHost)) return true;
    }
    return false;
  }

  // A second pointer replaces the single-pointer gesture with a pinch. Nothing the abandoned
  // gesture had begun may survive it: a move that already nudged its nodes is rolled back to
  // the positions it recorded, and no gesture reaches its commit callbacks.
  private beginPinch(): void {
    this.abandonGesture();
    this.gesture = new PinchGesture(this.gestureHost);
    this.awaitingPointerRelease = false;
    this.updateCursor();
    this.requestRender();
  }

  // Escape while a gesture is under way abandons it: a move or resize goes back to where it
  // started, anything else ends without writing, and the pointer is ignored until it is let go.
  // A pan is only a view change, so it is not something to cancel. True when one was abandoned.
  cancelGesture(): boolean {
    if (!this.gesture || this.gesture.movesOnlyTheCamera) return false;
    this.abandonGesture();
    this.awaitingPointerRelease = this.activePointers.size > 0;
    this.updateCursor();
    this.requestRender();
    return true;
  }

  // Drops the gesture under way, which puts back whatever it changed while it went.
  private abandonGesture(): void {
    const gesture = this.gesture;
    this.gesture = null;
    gesture?.abandon();
  }

  // Whether this pointer belonged to a multi-touch interaction rather than to a gesture the
  // single-pointer path started — the pinch itself, and every finger left over from it.
  private releaseMultiTouch(): boolean {
    const wasPinching = this.gesture instanceof PinchGesture;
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
    // A pinch follows its two pointers whichever of them moved, before anything else is asked.
    if (this.gesture instanceof PinchGesture) {
      this.gesture.extend();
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

    this.gesture.extend(world, screen);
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

    gesture.finish(world, event.detail);
    this.requestRender();
  }

  // An unfolded frame answers hit-tests over its whole interior, so its empty space reads as
  // a press on the host. With the node tool that space is the subgraph's drawing surface
  // instead — otherwise a frame could never be drawn into, only dragged around.
  private isFrameBackground(node: FlowNode, world: Point): boolean {
    return this.expansionLayer.frameAt(world)?.host === node;
  }

  private onDoubleClick(event: MouseEvent): void {
    // A pen or arrow tapped twice is drawing, not asking for a node or an editor, and two quick
    // shift-clicks are both about the selection.
    if (this.sceneTransition || this.drawsOverEverything() || event.shiftKey) return;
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
    return this.model.ghosts.find((ghost) => rectContains(displayGhostRectOf(this.model, ghost), world)) ?? null;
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
    const resizing = this.gesture?.regionBeingResized?.() ?? null;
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
      const isBroken = this.expansionLayer.linkIsBroken(node, model);
      const badge = nearestBadgeWithin(nodeBadges(model, node, this.expansionLayer.isOpen(node.id), isBroken), world, hitRadius);
      if (badge) return { kind: badge.kind, node };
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
  private edgeBendGrabbedAt(edge: ModelEdge, world: Point, screen: Point): CanvasGesture | null {
    const geometry = this.edgeGeometryOf(edge);
    const local = this.pointInEdgeModel(edge, world);
    if (!geometry || !gripContains(geometry, local, this.screenScaleOf(edge.from))) return null;
    const bending = beginEdgeBend(edge, geometry, local, screen);
    return bending && new EdgeBendDrag(this.gestureHost, bending);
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

  // What bare canvas shows under each tool: where a press will make something, and what.
  private canvasCursorOfTool(): CanvasCursor {
    if (this.tool === 'node' || this.tool === 'draw' || this.tool === 'arrow') return 'crosshair';
    return this.tool === 'text' ? 'text' : 'default';
  }

  private updateCursor(world?: Point, shiftKey = false): void {
    this.canvas.style.cursor = this.cursorAt(world, shiftKey);
  }

  private cursorAt(world: Point | undefined, shiftKey: boolean): CanvasCursor {
    if (this.spaceDown) return 'grab';
    if (this.gesture?.cursor) return this.gesture.cursor;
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

  private scenePainter(hiddenTitles: HiddenCanvasTitles, overrides: Partial<ScenePainterOptions> = {}): ScenePainter {
    return new ScenePainter({
      regionRects: this.gesture?.regionRects?.(),
      drawingTransforms: this.drawingTransformsInFlight(),
      edgeRoutes: this.gesture?.edgeRoutes?.() ?? null,
      drawingReplacements: this.drawingReplacementsInFlight(),
      ctx: this.ctx,
      rough: this.rough,
      baseRoughness: this.baseRoughness,
      selectedEdges: this.selected.edges(),
      hiddenTitles,
      edgeGeometry: this.edgeGeometry,
      expansions: this.expansionLayer,
      images: (src) => this.images.imageFor(src),
      ...overrides,
    });
  }

  // Resolves once every image a paint has asked for is decoded (or known undecodable), to whether
  // any still had to be. A snapshot drawn before then shows placeholders where the pictures will be.
  imagesSettled(): Promise<boolean> {
    return this.images.whenSettled();
  }

  // Every picture drawn in the graph on screen and the subgraphs unfolded in it, by its source.
  imageSourcesShown(): string[] {
    const drawings = modelsOnScreen(this.model).flatMap((model) => model.visuals?.drawings() ?? []);
    return [...new Set(drawings.flatMap((drawing) => (drawing.kind === IMAGE_KIND ? [drawing.src] : [])))];
  }

  // For when the workspace changes under the canvas: what a source draws depends on the workspace
  // it is read from.
  forgetImages(): void {
    this.images.forget();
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

    const expansionState = this.layOutNow();
    const painter = this.scenePainter(this.hiddenTitles);
    const dpr = this.devicePixelRatio;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawGridIfVisible(this.view, this.diveDepth);

    const { x, y, scale } = this.view;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * x, dpr * y);

    painter.drawScene(this.model);
    this.drawSelectionDecorations();
    this.drawPorts();
    this.gesture?.paintOverlay?.(ctx, painter);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawNotice();

    this.actions.afterRender?.();
    if (expansionState.animating) this.requestRender();
  }

  // Lays out every frame as it is now and finds the selection in them: what a paint draws, and
  // what anything measuring the canvas between two paints has to measure.
  private layOutNow(): { animating: boolean } {
    const expansionState = this.expansionLayer.layout(this.model, performance.now(), this.layoutUnderGesture());
    this.expansionLayer.collectLoci(this.model);
    this.holdLaidOutDrawings();
    this.selected.resolve(this.resolversOnceLaidOut());
    return expansionState;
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

  private drawGrid(view: View, depth: number, opacity = 1, painter = this.gridPainter): void {
    painter.paint(this.ctx, {
      view,
      viewport: this.viewport,
      pixelRatio: this.devicePixelRatio,
      depth,
      color: canvasPalette.grid,
      opacity,
    });
  }


  // World-space rect and typography of a node's title as drawn, or null when the node is
  // not currently visible. Unfolded frames title their host differently from a plain node,
  // so callers get the variant's font, alignment and colour alongside the band.
  titlePlacementOf(node: FlowNode): TitlePlacement | null {
    const drawn = this.drawnNodeTextOf(node);
    if (!drawn) return null;
    const { model, expansion } = drawn;
    if (expansion) {
      return {
        rect: drawn.toWorld(frameTitleBand(this.ctx, node, expansion.frame)),
        fontPx: FRAME_TITLE_FONT_PX,
        align: 'left',
        color: canvasPalette.expandStroke,
        screenScale: this.screenScaleOf(node),
      };
    }
    const { textBox, text } = layOutNodeFace(this.ctx, model, node, this.expansionLayer);
    return {
      rect: drawn.toWorld(titleBandOf(textBox, text)),
      fontPx: text.typography.titleFontPx,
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
    const { textBox, text: layout } = layOutNodeFace(this.ctx, drawn.model, node, this.expansionLayer);
    return {
      rect: drawn.toWorld(descriptionBandOf(textBox, layout)),
      fontPx: layout.typography.descriptionFontPx,
      lineHeight: layout.typography.descriptionLineHeight,
      align: 'center',
      color: canvasPalette.muted,
      screenScale: this.screenScaleOf(node),
    };
  }

  // Where a node's text is drawn: the model laying it out, its frame if it is unfolded, and the
  // way back from that model's coordinates to the world's.
  private drawnNodeTextOf(node: FlowNode): DrawnNodeText | null {
    const locus = this.expansionLayer.locusOf(node);
    if (this.expansionLayer.hasLoci() && !locus) return null;
    const model = locus?.model ?? this.model;
    return {
      model,
      expansion: model.display?.expansions.get(node) ?? null,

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
      color: regionInkOf(this.model, context.block),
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
    if (this.drawsOverEverything() || (this.gesture && !this.gesture.keepsPortsShown)) return;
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

  // For measuring a node's text exactly as it will be painted. Whoever measures sets the font.
  textMeasuringContext(): CanvasRenderingContext2D {
    return this.ctx;
  }

  // A drawing under the point, unless something of the graph is there: drawings are painted over
  // everything but never stand in the way of a node. An unfolded frame's empty interior counts as
  // nothing, so the drawings made inside a frame can be picked up.
  // A text under the point, as a press would find it — the one thing a double-click edits in place
  // among the drawings.
  private hitTextAbove(world: Point): DrawingSelection | null {
    const hit = this.hitDrawingAbove(this.hitNode(world), world);
    const drawing = hit && shownDrawingIn(hit.model, hit.id);
    return drawing?.kind === TEXT_KIND ? hit : null;
  }

  // A stored text as laid out now — found by where it is stored, since every edit rebuilds the
  // models — with the transform from its graph's units to the world's. Null when it is not text
  // or no longer shown.
  laidOutText(stored: StoredDrawing): LaidOutText | null {
    const surface = this.drawingSurfaces().find((candidate) => isSurfaceStoring(candidate, stored));
    const drawing = surface && shownDrawingIn(surface.model, stored.id);
    if (!surface || drawing?.kind !== TEXT_KIND) return null;
    return { text: drawing, transform: surface.transform };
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
      for (const drawing of shownDrawingsOf(surface.model)) {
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
    const laidOut = surface && shownDrawingIn(surface.model, item.drawing.id);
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
      const laidOut = surface && shownDrawingIn(surface.model, held.id);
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
      const memberBounds = shownDrawingsOf(surface.model)
        .filter((drawing) => members.has(drawing.id))
        .map((drawing) => worldBoundsOf(this.drawingAsShown(held, drawing), surface));
      const union = boundsOfRects(memberBounds);
      return union ? [union] : [];
    });
  }

  // How far each drawing a gesture is carrying has been moved or stretched so far, keyed by its
  // stored key. Painted over the stored drawing; the layer is written only when the drag lands.
  private drawingTransformsInFlight(): ReadonlyMap<string, DrawingTransform> | null {
    return this.gesture?.drawingTransforms?.() ?? null;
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
    const members = (surface ? shownDrawingsOf(surface.model) : []).filter((drawing) => group.has(drawing.id));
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
  drawsOverEverything(): boolean {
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
  private beginEdgeEndDrag(edge: ModelEdge, end: EdgeEnd, screen: Point): CanvasGesture | null {
    const endpoints = edgeEndpointsOf(this.modelOfEdge(edge), edge);
    const geometry = this.edgeGeometryOf(edge);
    this.actions.canvasClicked();
    if (!endpoints || !geometry) return null;
    const current = this.currentEdgeMatching(edge) ?? edge;
    const { path } = geometry;
    const keptPoint = end === 'start' ? path[path.length - 1] : path[0];
    const pulling = beginEdgeEnd(current, end, { endpoint: end === 'start' ? endpoints.from : endpoints.to, keptPoint }, screen);
    return new EdgeEndDrag(this.gestureHost, pulling);
  }

  private beginArrowEndDrag(drawing: DrawingSelection, end: EdgeEnd, world: Point, screen: Point): CanvasGesture {
    this.actions.canvasClicked();
    const transform = this.surfaceOfModel(drawing.model)?.transform ?? TOP_LEVEL_TRANSFORM;
    return new ArrowEndDrag(this.gestureHost, beginArrowEnd(drawing, end, transform, world, screen));
  }

  private drawingReplacementsInFlight(): ReadonlyMap<string, CanvasDrawing> | null {
    return this.gesture?.drawingReplacements?.() ?? null;
  }

  // Everything a gesture may ask of the view (gestures/gesture.ts). Read through getters where the
  // view replaces what it holds — the model on every edit, the pen's style on every pick.
  private asGestureHost(): GestureHost {
    const view = this;
    return {
      get actions() { return view.actions; },
      get model() { return view.model; },
      get view() { return view.view; },
      get expansionLayer() { return view.expansionLayer; },
      get selected() { return view.selected; },
      get drawStyle() { return view.drawStyle; },
      zoomLimits: { min: MIN_SCALE, max: MAX_SCALE },
      requestRender: () => view.requestRender(),
      flashNotice: (text) => view.flashNotice(text),
      setViewNow: (camera) => view.setViewNow(camera),
      pointerPositions: () => view.activePointers,
      hitNode: (world) => view.hitNode(world),
      hitGhost: (world) => view.hitGhost(world),
      hitBadge: (world) => view.hitBadge(world),
      isFrameBackground: (node, world) => view.isFrameBackground(node, world),
      rect: (node) => view.rect(node),
      outlinePointToward: (node, toward) => view.outlinePointToward(node, toward),
      screenScaleOf: (node) => view.screenScaleOf(node),
      creationTargetAt: (world) => view.creationTargetAt(world),
      select: (node) => view.select(node),
      selectRegion: (name) => view.selectRegion(name),
      selectOnly: (item) => view.selectOnly(item),
      addToSelection: (item) => view.addToSelection(item),
      removeFromSelection: (item) => view.removeFromSelection(item),
      isSelected: (item) => view.isSelected(item),
      drawingSurfaces: () => view.drawingSurfaces(),
      groupOfDrawing: (drawing) => view.groupOfDrawing(drawing),
      isInsideMovingFrame: (host, moving) => view.isInsideMovingFrame(host, moving),
      regionTargetOf: (context) => view.regionTargetOf(context),
      pointInEdgeModel: (edge, world) => view.pointInEdgeModel(edge, world),
      modelOfEdge: (edge) => view.modelOfEdge(edge),
      edgeModelTransform: (edge) => view.edgeModelTransform(edge),
    };
  }
}

// A lone, ungrouped arrow is reshaped by its end dots rather than by a box's handles.
function loneArrowOf(resizable: ResizableDrawings): ArrowDrawing | null {
  const [only] = resizable.members;
  return resizable.members.length === 1 && only.kind === ARROW_KIND ? only : null;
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

function isTypingTarget(element: EventTarget | null): boolean {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

