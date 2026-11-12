// Dragging what is selected: nodes, regions and drawings travel one distance as one gesture. A
// press that never becomes a drag is a click on what was pressed.

import { drawingBounds } from '../../../shared/canvas-drawings.js';
import { translationBy, type DrawingTransform } from '../../../shared/drawing-geometry.js';
import type { ContextBlock, FlowNode, Rect } from '../../../shared/flow-format.js';
import { rectContainsRect, snapToCanvasGrid } from '../../../shared/rect-math.js';
import {
  framesOfUndrawnRegions,
  keepEmptiedRegionsInPlace,
  membersAfterChanges,
  membershipChangesForCombinedMove,
  regionRectOf,
  type FlowModel,
  type MembershipChange,
  type ModelContext,
} from '../../flow-doc.js';
import type { Point } from '../../geometry.js';
import { storedDrawingKey, type DrawingMove, type DrawingSelection } from '../drawing-selection.js';
import { modelsOnScreen } from '../expansion.js';
import type { BadgeHit } from '../node-badges.js';
import {
  applyCombinedMove,
  movingRegionGroupFor,
  regionRectsWithDrawnMove,
  rollbackCombinedMove,
  type CombinedMoveSnapshot,
  type MoveReference,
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

// Every region frame on screen as it is when a gesture begins, which the gesture then measures
// against: the frame the user drops into is the one they aimed at (R13, R18). Regions in an
// unfolded external frame belong to that file's model and are measured in its coordinates, the same
// ones its nodes are dragged in, so every model on screen contributes.
export function frozenRegionRects(model: FlowModel): Map<ContextBlock, Rect> {
  const frozen = new Map<ContextBlock, Rect>();
  for (const shown of modelsOnScreen(model)) {
    for (const context of shown.contexts) {
      const rect = regionRectOf(shown, context);
      if (rect) frozen.set(context.block, rect);
    }
  }
  return frozen;
}

// A move is measured on what was pressed, so that is what lands on the grid.
function moveReferenceOf(pressed: Movable): MoveReference {
  if (pressed.kind === 'node') return { node: pressed.node };
  if (pressed.kind === 'region') return { block: pressed.context.block };
  return null;
}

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
  // The frame each region without a drawn area had in the file's layout, which it keeps if the
  // move takes away its last member (R18a). `regionRectsAtStart` are frames as painted, warp included.
  private readonly undrawnRegionFrames: Map<ContextBlock, Rect>;
  private readonly movingDrawings: MovingDrawing[];
  // How far each carried drawing has travelled so far, in its own model's units, keyed by its
  // stored key. Painted as an offset; the layer is written only when the drag lands.
  private readonly drawingOffsets = new Map<string, Point>();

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
    this.undrawnRegionFrames = new Map(modelsOnScreen(host.model).flatMap((model) => [...framesOfUndrawnRegions(model)]));
  }

  extend(world: Point, screen: Point): void {
    if (!hasBecomeDrag(this.snapshot, screen)) return;
    const delta = applyCombinedMove(this.snapshot, world, snapToCanvasGrid, moveReferenceOf(this.press.pressed));
    this.carryDrawingsBy(delta);
    this.host.requestRender();
    this.host.actions.viewChanged?.();
  }

  finish(world: Point, clickCount: number): void {
    if (this.snapshot.moved) {
      this.commit();
      return;
    }
    if (!this.press.additive) this.narrowSelectionToPressed();
    if (this.releasedOnPressedBadge(world)) return;
    clickPressed(this.host, this.press.pressed, clickCount);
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
    return new Map([...this.drawingOffsets].map(([key, offset]) => [key, translationBy(offset)]));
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
    const drawings = model.visuals?.drawings() ?? [];
    const enclosedIds = new Set(drawings
      .filter((drawing) => frames.some((frame) => rectContainsRect(frame, drawingBounds(drawing))))
      .map((drawing) => drawing.id));
    return [...enclosedIds]
      .map((id) => ({ model, id }))
      .filter((drawing) => this.host.groupOfDrawing(drawing).every((member) => enclosedIds.has(member)));
  }

  // Drawings travel the distance everything else did, so they stay with what they annotate.
  private carryDrawingsBy(delta: Point): void {
    for (const carried of this.movingDrawings) {
      this.drawingOffsets.set(carried.storedKey, { x: delta.x / carried.scale, y: delta.y / carried.scale });
    }
  }

  private drawingMoves(): DrawingMove[] {
    return this.movingDrawings
      .map((carried) => ({ ...carried.drawing, offset: this.drawingOffsets.get(carried.storedKey) ?? { x: 0, y: 0 } }))
      .filter((move) => move.offset.x !== 0 || move.offset.y !== 0);
  }

  private membershipChanges(): MembershipChange[] {
    return modelsOnScreen(this.host.model).flatMap((model) =>
      membershipChangesForCombinedMove(model, this.snapshot.movingRegions, this.selectedNodes, this.regionRectsAtStart),
    );
  }

  private commit(): void {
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
