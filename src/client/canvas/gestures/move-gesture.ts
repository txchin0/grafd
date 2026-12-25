// Dragging what is selected: nodes, regions and drawings travel one distance as one gesture. A
// press that never becomes a drag is a click on what was pressed.

import { drawingBounds } from '../../../shared/canvas-drawings.js';
import { translationBy, type DrawingTransform } from '../../../shared/drawing-geometry.js';
import type { ContextBlock, FlowNode, Rect } from '../../../shared/flow-format.js';
import { rectContainsRect, regionRectFrom, snapToCanvasGrid } from '../../../shared/rect-math.js';
import {
  displayRectOf,
  framesOfUndrawnRegions,
  keepEmptiedRegionsInPlace,
  membersAfterChanges,
  layoutRegionRectOf,
  membershipChangesForCombinedMove,
  regionRectOf,
  type FlowModel,
  type MembershipChange,
  type ModelContext,
} from '../../flow-doc.js';
import { rectCenter, type Point } from '../../geometry.js';
import { storedDrawingKey, type DrawingMove, type DrawingSelection } from '../drawing-selection.js';
import { shownDrawingsOf, shownTravelOfDrawing } from '../drawing-displacement.js';
import { inverseTransformPoint, modelsOnScreen } from '../expansion.js';
import type { BadgeHit } from '../node-badges.js';
import { placeShownNearest } from '../resting-place.js';
import { layoutTravelTo, type GrownRect } from '../space-warp.js';
import { layOutStretched, type RestingRegion } from '../stretched-layout.js';
import {
  applyCombinedMove,
  movingRegionGroupFor,
  regionRectsWithDrawnMove,
  rollbackCombinedMove,
  type CombinedMoveSnapshot,
  type MoveReference,
  type SnapCoord,
} from '../region-gestures.js';
import { clickPressed, hasBecomeDrag, type CanvasGesture, type DragStart, type GestureHost, type Movable } from './gesture.js';

// A drawing a move carries, once per stored drawing however many frames show it.
interface MovingDrawing {
  drawing: DrawingSelection;
  storedKey: string;
  scale: number;
}

export interface MovePress {
  pressed: Movable;
  pressedBadge: BadgeHit | null;
  // Shift added the pressed thing to the selection, so a click that ends here keeps the rest.
  additive: boolean;
}

// Every region frame on screen as it is when a gesture begins, which goes on being painted: the
// frame the user drops into is the one they aimed at (R13, R18). Regions in an unfolded external
// frame belong to that file's model and are measured in its coordinates, the same ones its nodes
// are dragged in, so every model on screen contributes.
export function frozenRegionRects(model: FlowModel): Map<ContextBlock, Rect> {
  return regionRectsOnScreen(model, regionRectOf);
}

// The same frames where the file lays them out, which is where membership is measured.
function frozenLayoutFrames(model: FlowModel): Map<ContextBlock, Rect> {
  return regionRectsOnScreen(model, (_shown, context) => layoutRegionRectOf(context));
}

function regionRectsOnScreen(
  model: FlowModel,
  rectOf: (shown: FlowModel, context: ModelContext) => Rect | null,
): Map<ContextBlock, Rect> {
  const frozen = new Map<ContextBlock, Rect>();
  for (const shown of modelsOnScreen(model)) {
    for (const context of shown.contexts) {
      const rect = rectOf(shown, context);
      if (rect) frozen.set(context.block, rect);
    }
  }
  return frozen;
}

// What a move holds on to while a subgraph is unfolded beside it, in the graph it is in. The picture
// is stretched there, so the same distance on screen is a different one in the file depending on
// where it is crossed.
interface StretchedGrip {
  graph: FlowModel;
  scale: number;
  // The point held, where the file has it and where the canvas showed it, when the move began.
  restedAt: Point;
  shownAt: Point;
  // The node pressed, whose own place on screen is what has to follow the pointer.
  node: FlowNode | null;
  staying: GrownRect[];
  moving: GrownRect[];
}

// A move is measured on what was pressed, so that is what lands on the grid.
function moveReferenceOf(pressed: Movable): MoveReference {
  if (pressed.kind === 'node') return { node: pressed.node };
  if (pressed.kind === 'region') return { block: pressed.context.block };
  return null;
}

const exactly: SnapCoord = (value) => value;
export class MoveGesture implements CanvasGesture {
  // The one snapshot a move in either domain takes. Moving regions are the selected ones plus the
  // R28a group: every region whose whole frame lay inside a selected frame at gesture start is
  // carried with it, its members travelling too. Moving nodes are the selection plus every member
  // a moving region carries, deduped — a node both selected and carried moves once.
  private readonly snapshot: CombinedMoveSnapshot & DragStart;
  // The explicitly selected nodes — what membership measures as "free" nodes — as distinct from
  // the members a moving region carries along.
  private readonly selectedNodes: FlowNode[];
  private readonly regionRectsAtStart: Map<ContextBlock, Rect>;
  private readonly layoutFramesAtStart: Map<ContextBlock, Rect>;
  private readonly grip: StretchedGrip | null;
  // The frame each region without a drawn area had in the file's layout, which it keeps if the
  // move takes away its last member (R18a). `regionRectsAtStart` are frames as painted, warp included.
  private readonly undrawnRegionFrames: Map<ContextBlock, Rect>;
  private readonly movingDrawings: MovingDrawing[];
  // Carried by the pointer rather than by the keys.
  private wasDragged = false;
  // How far everything has moved in the file's layout, in world units.
  private layoutDelta: Point = { x: 0, y: 0 };

  constructor(private readonly host: GestureHost, private readonly press: MovePress, world: Point, screen: Point) {
    const movingRegions = movingRegionGroupFor(host.model, host.selected.regions());
    this.selectedNodes = host.selected.nodes();
    const carriedNodes = movingRegions.flatMap((context) => context.members);
    const nodes = [...new Set([...this.selectedNodes, ...carriedNodes])];
    const startRects = new Map<ContextBlock, Rect>();
    for (const context of movingRegions) {
      if (context.block.pos) startRects.set(context.block, { ...context.block.pos });
    }
    this.snapshot = {
      startPositions: new Map(nodes.map((node) => [node, { x: node.pos!.x, y: node.pos!.y }])),
      // World-space drag deltas are divided by each node's locus scale so nodes inside
      // scaled-down frames track the cursor instead of racing ahead of it.
      scales: new Map(nodes.map((node) => [node, host.expansionLayer.scaleOf(node)])),
      movingRegions,
      startRects,
      startWorld: world,
      startScreen: screen,
      moved: false,
    };
    this.movingDrawings = this.drawingsCarriedWith(nodes, movingRegions);
    this.regionRectsAtStart = frozenRegionRects(host.model);
    this.layoutFramesAtStart = frozenLayoutFrames(host.model);
    this.grip = nodes.length > 0 || movingRegions.length > 0 ? this.gripOn(world, nodes) : null;
    this.undrawnRegionFrames = new Map(modelsOnScreen(host.model).flatMap((model) => [...framesOfUndrawnRegions(model)]));
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.snapshot, screen)) return;
    this.wasDragged = true;
    this.carryTo(this.layoutPointerFor(world), snapToCanvasGrid);
  }

  // Carries everything exactly `distance` from where it started, in the units of the graph the
  // pressed thing is drawn in — onto no grid, so nothing shifts along an axis it was not sent on. A
  // step is a step of the file, however far that is on a picture stretched by an unfolded subgraph.
  carryBy(distance: Point): void {
    const { startWorld } = this.snapshot;
    const scale = this.scaleOfPressed();
    this.carryTo({ x: startWorld.x + distance.x * scale, y: startWorld.y + distance.y * scale }, exactly);
  }

  // Where the pointer would be if the picture were not stretched by an unfolded subgraph.
  private layoutPointerFor(world: Point): Point {
    const { grip } = this;
    const { startWorld } = this.snapshot;
    if (!grip) return world;
    const shown = { x: (world.x - startWorld.x) / grip.scale, y: (world.y - startWorld.y) / grip.scale };
    const mark = { x: grip.shownAt.x + shown.x, y: grip.shownAt.y + shown.y };
    const travel = layoutTravelTo(mark, grip.restedAt, grip.staying, grip.moving);
    const pointerAfter = ({ x, y }: Point) => ({ x: startWorld.x + x * grip.scale, y: startWorld.y + y * grip.scale });
    return pointerAfter(grip.node ? this.travelShownNearest(grip, grip.node, mark, travel) : travel);
  }

  // The travel, among those that set the pressed node down on the grid, that shows it nearest the
  // pointer. A node held to a region's border moves on screen exactly as far as in the file, which
  // is tried first: one brought back to where it was picked up is then left as it was, though
  // another place in the file may show it there too.
  private travelShownNearest(grip: StretchedGrip, node: FlowNode, mark: Point, exact: Point): Point {
    const start = this.snapshot.startPositions.get(node)!;
    const alongBorder = { x: mark.x - grip.shownAt.x, y: mark.y - grip.shownAt.y };
    const travelTo = (place: Point) => ({ x: place.x - start.x, y: place.y - start.y });
    return travelTo(placeShownNearest(mark, {
      guesses: [alongBorder, exact].map(({ x, y }) => ({ x: start.x + x, y: start.y + y })),
      size: node.pos!,
      borders: grip.graph.contexts.flatMap(({ block }) => this.layoutFramesAtStart.get(block) ?? []),
      shownCentreAt: (place) => this.shownCentreIfLetGoAfter(grip, node, travelTo(place)),
    }));
  }

  // Asked by trying it: the regions a node would be in there decide where it is shown.
  private shownCentreIfLetGoAfter({ graph, scale }: StretchedGrip, node: FlowNode, travel: Point): Point {
    const { startWorld } = this.snapshot;
    applyCombinedMove(this.snapshot, { x: startWorld.x + travel.x * scale, y: startWorld.y + travel.y * scale }, exactly, { node });
    const { rects } = layOutStretched({
      nodes: new Map(graph.nodes.map((other) => [other, other.pos!])),
      frames: new Map([...graph.display?.expansions ?? []].map(([host, { frame }]) => [host, { w: frame.w, h: frame.h }])),
      regions: this.regionsIfLetGo(graph),
    });
    return rectCenter(rects.get(node)!);
  }

  // Judged as `commit` will write it: the regions joined and left, and the frame an emptied one keeps.
  regionsIfLetGo(model: FlowModel): RestingRegion[] {
    const changes = membershipChangesForCombinedMove(model, this.snapshot.movingRegions, this.selectedNodes, this.layoutFramesAtStart);
    return model.contexts.flatMap(({ block }) => {
      const names = membersAfterChanges(block, changes);
      const members = model.nodes.filter((node) => names.includes(node.name));
      const kept = names.length === 0 ? this.undrawnRegionFrames.get(block) ?? null : null;
      const frame = regionRectFrom(block.pos ?? kept, members.map((member) => member.pos!));
      return frame ? [{ block, members, frame }] : [];
    });
  }

  private carryTo(layoutPointer: Point, snap: SnapCoord): void {
    this.layoutDelta = applyCombinedMove(this.snapshot, layoutPointer, snap, moveReferenceOf(this.press.pressed));
    this.host.requestRender();
    this.host.actions.viewChanged?.();
  }

  private scaleOfPressed(): number {
    const { pressed } = this.press;
    if (pressed.kind === 'node') return this.snapshot.scales.get(pressed.node) ?? 1;
    if (pressed.kind === 'region') return 1;
    const storedKey = storedDrawingKey(pressed.drawing.model, pressed.drawing.id);
    return this.movingDrawings.find((carried) => carried.storedKey === storedKey)?.scale ?? 1;
  }

  finish(world: Point, clickCount: number): void {
    if (this.snapshot.moved) {
      this.commit();
      return;
    }
    if (!this.press.additive) this.narrowSelectionToPressed();
    if (this.releasedOnPressedBadge(world)) return;
    clickPressed(this.host, this.press.pressed, { clickCount, additive: this.press.additive });
  }

  abandon(): void {
    rollbackCombinedMove(this.snapshot);
  }

  // Stationary frames stay frozen, since they are what every moved node is measured against
  // (R13, R18); moving frames paint live, so a pos-free one follows the members it carries.
  regionRects(): ReadonlyMap<ContextBlock, Rect> {
    const { movingRegions } = this.snapshot;
    if (movingRegions.length === 0) return this.regionRectsAtStart;
    return regionRectsWithDrawnMove(movingRegions, this.host.model, this.regionRectsAtStart);
  }

  drawingTransforms(): ReadonlyMap<string, DrawingTransform> {
    if (this.layoutDelta.x === 0 && this.layoutDelta.y === 0) return new Map();
    const followsThePointer = this.isDraggingDrawingsAlone();
    return new Map(this.movingDrawings.map(({ drawing, storedKey, scale }) => {
      const travel = { x: this.layoutDelta.x / scale, y: this.layoutDelta.y / scale };
      return [storedKey, translationBy(followsThePointer ? travel : shownTravelOfDrawing(drawing.model, drawing.id, travel))];
    }));
  }

  // Null in a graph with nothing unfolded, where screen and file move as one.
  private gripOn(world: Point, movingNodes: readonly FlowNode[]): StretchedGrip | null {
    const { pressed } = this.press;
    const { expansionLayer, model } = this.host;
    const locus = pressed.kind === 'node' ? expansionLayer.locusOf(pressed.node) : null;
    const graph = locus?.model ?? model;
    const transform = locus?.transform ?? { scale: 1, tx: 0, ty: 0 };
    const { display } = graph;
    if (!display?.warp) return null;
    const grownOnes = (areMoving: boolean) => [...display.expansions]
      .filter(([host]) => movingNodes.includes(host) === areMoving)
      .map(([host, { frame }]) => ({ resting: { ...host.pos! }, size: { w: frame.w, h: frame.h } }));
    const node = pressed.kind === 'node' ? pressed.node : null;
    const shownAt = node ? rectCenter(displayRectOf(graph, node)) : inverseTransformPoint(world, transform);
    const restedAt = node ? rectCenter(node.pos!) : display.warp.toLayout(shownAt);
    return { graph, scale: transform.scale, restedAt, shownAt, node, staying: grownOnes(false), moving: grownOnes(true) };
  }

  // The selected drawings a move carries, once per stored drawing. A drawing inside a frame whose
  // host is itself moving already travels with the frame, as a node inside it does.
  private drawingsCarriedWith(movingNodes: readonly FlowNode[], movingRegions: readonly ModelContext[]): MovingDrawing[] {
    const moving = new Set(movingNodes);
    const surfaces = this.host.drawingSurfaces();
    const carried: MovingDrawing[] = [];
    const seen = new Set<string>();
    for (const drawing of [...this.host.selected.drawings(), ...this.drawingsInsideRegions(movingRegions)]) {
      const surface = surfaces.find((candidate) => candidate.model === drawing.model);
      const storedKey = storedDrawingKey(drawing.model, drawing.id);
      if (!surface || seen.has(storedKey) || this.host.isInsideMovingFrame(surface.host, moving)) continue;
      seen.add(storedKey);
      carried.push({ drawing: { model: drawing.model, id: drawing.id }, storedKey, scale: surface.transform.scale });
    }
    return carried;
  }

  // R28b: a moving region carries the drawings lying wholly inside its frame when the drag
  // begins, as it carries its members — an annotation travels with the box it annotates. A group
  // moves as one, so it goes only when every drawing in it is inside.
  private drawingsInsideRegions(regions: readonly ModelContext[]): DrawingSelection[] {
    const { model } = this.host;
    const frames = regions
      .map((context) => regionRectOf(model, context))
      .filter((frame): frame is Rect => frame != null);
    if (frames.length === 0) return [];
    const drawings = shownDrawingsOf(model);
    const enclosedIds = new Set(drawings
      .filter((drawing) => frames.some((frame) => rectContainsRect(frame, drawingBounds(drawing))))
      .map((drawing) => drawing.id));
    return [...enclosedIds]
      .map((id) => ({ model, id }))
      .filter((drawing) => this.host.groupOfDrawing(drawing).every((member) => enclosedIds.has(member)));
  }

  private isDraggingDrawingsAlone(): boolean {
    const { startPositions, movingRegions } = this.snapshot;
    return this.wasDragged && startPositions.size === 0 && movingRegions.length === 0;
  }

  // Drawings carried with nodes or regions are written moved exactly as far as those are, and ones
  // sent by the keys exactly the steps asked. Dragged alone they have only the pointer to follow.
  private drawingMoves(): DrawingMove[] {
    const onScreen = this.isDraggingDrawingsAlone();
    return this.movingDrawings
      .map(({ drawing, scale }) => ({ ...drawing, offset: { x: this.layoutDelta.x / scale, y: this.layoutDelta.y / scale }, onScreen }))
      .filter((move) => move.offset.x !== 0 || move.offset.y !== 0);
  }

  private membershipChanges(): MembershipChange[] {
    return modelsOnScreen(this.host.model).flatMap((model) =>
      membershipChangesForCombinedMove(model, this.snapshot.movingRegions, this.selectedNodes, this.layoutFramesAtStart),
    );
  }

  // Writes the move as it stands: the positions, and the regions joined and left.
  commit(): void {
    const { actions } = this.host;
    const { movingRegions } = this.snapshot;
    const movedNodes = [...this.snapshot.startPositions.keys()];
    const membershipChanges = this.membershipChanges();
    // Written with the move, which writes the block's file in the same step (R18a).
    keepEmptiedRegionsInPlace(this.undrawnRegionFrames, (block) => membersAfterChanges(block, membershipChanges));
    if (movingRegions.length > 0) {
      actions.regionMoved(
        movingRegions.map((context) => this.host.regionTargetOf(context)),
        movedNodes,
        membershipChanges,
        this.drawingMoves(),
      );
    } else {
      actions.moveCommitted(movedNodes, membershipChanges, this.drawingMoves());
    }
  }

  // A plain click on one item of a multi-selection makes that item the selection. The press
  // could not narrow it — it might have been the start of a drag of everything selected — so the
  // release does, once it is clear there was no drag.
  private narrowSelectionToPressed(): void {
    const { pressed } = this.press;
    // By name: closing an editor on the press may have rebuilt the model under the region pressed.
    if (pressed.kind === 'region') this.host.selectRegion(pressed.context.block.name);
    else this.host.selectOnly(pressed);
  }

  // A badge answers a press and release on the same badge — the expand or collapse it shows.
  private releasedOnPressedBadge(world: Point): boolean {
    const { pressedBadge } = this.press;
    const badge = pressedBadge ? this.host.hitBadge(world) : null;
    if (!pressedBadge || badge?.node !== pressedBadge.node || badge.kind !== pressedBadge.kind) return false;
    if (badge.kind === 'open') this.host.actions.openExpand(badge.node);
    else this.host.actions.toggleExpand(badge.node);
    return true;
  }
}
