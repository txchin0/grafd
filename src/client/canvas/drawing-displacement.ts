// How far each drawing is carried while something is unfolded. A drawing annotates what it sits
// beside, so it travels with the node it is close to; one beside nothing — or beside the unfolded
// node itself, whose frame grows over the place it had — is carried as any point of the plane is.
// A group travels as the one thing it is.

import { drawingBounds, transformedDrawing, type CanvasDrawing } from '../../shared/canvas-drawings.js';
import { translationBy } from '../../shared/drawing-geometry.js';
import type { FlowNode, Rect } from '../../shared/flow-format.js';
import { boundsOfRects } from '../../shared/rect-math.js';
import type { FlowModel } from '../flow-doc.js';
import { rectCenter, type Point } from '../geometry.js';
import type { DisplayGeometry } from './expansion.js';

// By drawing id.
export type DrawingOffsets = ReadonlyMap<string, Point>;

// A drawing this close to a node is about it, and goes exactly where it goes; one further off is
// drawn along less and less, until past the pull's reach it goes with the plane.
const FIRM_REACH = 24;
const PULL_REACH = 120;
// Keeps the pull of the closest node finite, while far outweighing any other's.
const CLOSEST_AWAY = 0.1;
// Two offsets this alike are one: a drawing is stored to a tenth of a unit.
const SAME_OFFSET = 0.05;
const SETTLING_STEPS = 300;
const SETTLING_SHARE = 0.05;
const NO_OFFSET: Point = { x: 0, y: 0 };
const LOOKS_AROUND: readonly Point[] = Array.from({ length: 16 }, (_, index) => ({
  x: Math.cos((index * Math.PI) / 8),
  y: Math.sin((index * Math.PI) / 8),
}));

// What a drawing could sit beside: a node where the file has it, and how far it has been carried —
// null for an unfolded one.
interface Neighbour {
  resting: Rect;
  shown: Rect;
  offset: Point | null;
}

export function drawingOffsetsUnder(model: FlowModel, resting: ReadonlyMap<FlowNode, Rect>, display: DisplayGeometry): DrawingOffsets {
  const drawings = model.visuals?.drawings() ?? [];
  if (drawings.length === 0) return new Map();
  const neighbours = neighboursIn(resting, display);
  const boundsById = new Map(drawings.map((drawing) => [drawing.id, drawingBounds(drawing)]));
  const offsets = new Map<string, Point>();
  for (const { id } of drawings) {
    if (offsets.has(id)) continue;
    const together = (model.visuals?.drawingGroupOf(id) ?? [id]).filter((member) => boundsById.has(member));
    const offset = offsetAt(boundsOfRects(together.map((member) => boundsById.get(member)!))!, neighbours, display);
    for (const member of together) offsets.set(member, offset);
  }
  return offsets;
}

// Asked for on every hover, so each list is displaced once per layout pass.
const displacedLists = new WeakMap<DrawingOffsets, { stored: CanvasDrawing[]; shown: CanvasDrawing[] }>();

// A model's drawings where the canvas shows them. The layer's own list, which an edit writes back
// to, stays as it is.
export function shownDrawingsOf(model: FlowModel): CanvasDrawing[] {
  const stored = model.visuals?.drawings() ?? [];
  const offsets = model.display?.drawingOffsets;
  if (!offsets) return stored;
  const kept = displacedLists.get(offsets);
  if (kept?.stored === stored) return kept.shown;
  const shown = stored.map((drawing) => displacedDrawing(drawing, offsets.get(drawing.id)));
  displacedLists.set(offsets, { stored, shown });
  return shown;
}

export function shownDrawingIn(model: FlowModel, drawingId: string): CanvasDrawing | undefined {
  return shownDrawingsOf(model).find((drawing) => drawing.id === drawingId);
}

function displacedDrawing(drawing: CanvasDrawing, offset: Point | undefined): CanvasDrawing {
  return offset && !isNoOffset(offset) ? transformedDrawing(drawing, translationBy(offset)) : drawing;
}

export function drawingOffsetOf(model: FlowModel, drawingId: string): Point {
  return model.display?.drawingOffsets?.get(drawingId) ?? NO_OFFSET;
}

// How far a drawing let go at `shown` will be carried once it is stored — so what is stored is
// `shown` less this, and the drawing stays under the hand. How far a drawing is carried changes
// without a break from place to place, so there is always such an offset; it is felt for from each
// likely one in turn, in steps short enough to settle where the pull changes fastest.
export function offsetOfDrawingShownAt(model: FlowModel, shown: Rect): Point {
  const { display } = model;
  if (!display?.warp) return NO_OFFSET;
  const neighbours = neighboursIn(new Map(model.nodes.map((node) => [node, node.pos!])), display);
  const center = rectCenter(shown);
  const nearby = neighbours
    .filter((neighbour) => neighbour.offset && gapBetween(neighbour.shown, shown) <= PULL_REACH)
    .sort((a, b) => gapBetween(a.shown, shown) - gapBetween(b.shown, shown))
    .map((neighbour) => neighbour.offset!);
  const settled = (offset: Point): Settling => {
    const carried = offsetAt(movedBack(shown, offset), neighbours, display);
    return { offset, carried, miss: Math.hypot(carried.x - offset.x, carried.y - offset.y) };
  };
  let best = settled(NO_OFFSET);
  for (const start of [...nearby, difference(center, display.warp.toLayout(center))]) {
    let now = settled(start);
    for (let step = 0; step < SETTLING_STEPS && now.miss >= SAME_OFFSET; step += 1) {
      if (now.miss < best.miss) best = now;
      const { offset, carried } = now;
      now = settled({ x: offset.x + (carried.x - offset.x) * SETTLING_SHARE, y: offset.y + (carried.y - offset.y) * SETTLING_SHARE });
    }
    if (now.miss < best.miss) best = now;
    if (best.miss < SAME_OFFSET) return best.offset;
  }
  return closedInOn(best, settled).offset;
}

interface Settling {
  offset: Point;
  carried: Point;
  miss: number;
}

// Between crowded nodes, pulled several ways at once, the steps above can circle the offset without
// meeting it. What is left is found by looking all around the best so far, ever closer.
function closedInOn(best: Settling, settled: (offset: Point) => Settling): Settling {
  let nearest = best;
  for (let reach = best.miss; reach >= SAME_OFFSET / 4 && nearest.miss >= SAME_OFFSET;) {
    const around = LOOKS_AROUND.map(({ x, y }) => settled({ x: nearest.offset.x + x * reach, y: nearest.offset.y + y * reach }));
    const closest = around.reduce((a, b) => (b.miss < a.miss ? b : a));
    if (closest.miss < nearest.miss) nearest = closest;
    else reach /= 2;
  }
  return nearest;
}

// How far a drawing goes on screen for its `travel` in the file: where it comes to rest it is
// carried by other neighbours than where it was.
export function shownTravelOfDrawing(model: FlowModel, drawingId: string, travel: Point): Point {
  const { display } = model;
  const together = model.visuals?.drawingGroupOf(drawingId) ?? [drawingId];
  const resting = boundsOfRects((model.visuals?.drawings() ?? []).filter(({ id }) => together.includes(id)).map(drawingBounds));
  if (!display?.warp || !resting) return travel;
  const neighbours = neighboursIn(new Map(model.nodes.map((node) => [node, node.pos!])), display);
  const willBe = offsetAt(movedBack(resting, { x: -travel.x, y: -travel.y }), neighbours, display);
  const was = drawingOffsetOf(model, drawingId);
  return { x: travel.x + willBe.x - was.x, y: travel.y + willBe.y - was.y };
}

export function movedBack(rect: Rect, offset: Point): Rect {
  return { ...rect, x: rect.x - offset.x, y: rect.y - offset.y };
}

function neighboursIn(resting: ReadonlyMap<FlowNode, Rect>, display: DisplayGeometry): Neighbour[] {
  return [...resting].map(([node, rect]) => {
    const shown = display.rects.get(node) ?? rect;
    return { resting: rect, shown, offset: display.expansions.has(node) ? null : difference(shown, rect) };
  });
}

function offsetAt(bounds: Rect, neighbours: readonly Neighbour[], display: DisplayGeometry): Point {
  const center = rectCenter(bounds);
  const withThePlane = display.warp ? difference(display.warp.toDisplay(center), center) : NO_OFFSET;
  let closestAway = 1;
  let pulled = { x: 0, y: 0, weight: 0 };
  for (const { resting, offset } of neighbours) {
    const away = Math.min(1, Math.max(0, gapBetween(resting, bounds) - FIRM_REACH) / (PULL_REACH - FIRM_REACH));
    if (away === 1) continue;
    closestAway = Math.min(closestAway, away);
    const weight = (1 - away) / (away + CLOSEST_AWAY);
    const { x, y } = offset ?? withThePlane;
    pulled = { x: pulled.x + weight * x, y: pulled.y + weight * y, weight: pulled.weight + weight };
  }
  const total = pulled.weight + closestAway;
  return {
    x: (pulled.x + closestAway * withThePlane.x) / total,
    y: (pulled.y + closestAway * withThePlane.y) / total,
  };
}

function gapBetween(a: Rect, b: Rect): number {
  const across = Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w);
  const down = Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h);
  return Math.hypot(across, down);
}

function difference(to: Point, from: Point): Point {
  return { x: to.x - from.x, y: to.y - from.y };
}

function isNoOffset({ x, y }: Point): boolean {
  return x === 0 && y === 0;
}
