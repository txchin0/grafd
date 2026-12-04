// An edge as the canvas draws it, for judging a layout by where its lines run: the part of the
// edge outside both of its nodes, and the point its label sits on. The score runs where there is
// no model to lay out, so this routes one edge between two outlines on its own — the same way the
// canvas routes a lone edge (client/canvas/edge-layout.ts), through the same spline
// (edge-spline.ts): an end pinned to an angle leaves its node where that angle crosses the
// outline, an end left free faces whatever comes next along the edge, and the curve passes through
// the bend. A test holds this to the canvas's route. Two things it does not draw are the canvas's
// own: the lanes that fan edges sharing both nodes apart, and self-loops, which the score leaves
// out for that reason.

import { anchorDirectionOf, bendPointOn, type EdgeBend } from './canvas-edge-style.js';
import { DEFAULT_NODE_SHAPE, type NodeShape } from './canvas-layer.js';
import { flattenEdgePath } from './edge-spline.js';
import type { Rect } from './flow-format.js';
import { rectCenter, type Point } from './rect-math.js';
import { shapeContainsPoint } from './shape-text-box.js';

// How many points the sketched line is given along its length. Whether it runs through a node is
// judged point by point, so they are spaced evenly and closely enough that no node slips between.
const SKETCH_STEPS = 64;
// Halvings of the ray from a node's centre to its rectangle's corner distance: far finer than a
// pixel on any node.
const BORDER_SEARCH_STEPS = 24;

// The angles an edge's ends are pinned to, null for an end left to its route.
export interface PinnedEnds {
  startAngle: number | null;
  endAngle: number | null;
}

const NO_PINNED_ENDS: PinnedEnds = { startAngle: null, endAngle: null };

export interface EdgeSketch {
  // The part of the edge outside both of its nodes, as a polyline; empty when the nodes overlap
  // so much that nothing of it shows.
  points: Point[];
  // The same line with no more points than its shape needs — a straight edge's two ends — for
  // testing it segment by segment against other edges, which is most of what scoring costs.
  polyline: Point[];
  // The box around `points`, null when there are none: what the score tests first, since most pairs
  // of edges and most nodes are nowhere near each other.
  bounds: Rect | null;
  // Where its label is drawn.
  grip: Point;
}

// The outline an end of the edge meets.
interface Outline {
  rect: Rect;
  shape: NodeShape;
}

export function sketchEdge(
  fromRect: Rect,
  toRect: Rect,
  bend: EdgeBend | null,
  fromShape: NodeShape = DEFAULT_NODE_SHAPE,
  toShape: NodeShape = DEFAULT_NODE_SHAPE,
  pinned: PinnedEnds = NO_PINNED_ENDS,
): EdgeSketch {
  const from: Outline = { rect: fromRect, shape: fromShape };
  const to: Outline = { rect: toRect, shape: toShape };
  const bendPoint = bend ? bendPointOn(bend, rectCenter(fromRect), rectCenter(toRect)) : null;
  const [start, middle, end] = routeThrough(from, to, bendPoint, pinned);
  const drawn = evenlySpaced(flattenEdgePath([start, middle, end]), SKETCH_STEPS);
  const points = drawn.filter((point) => !isInside(from, point) && !isInside(to, point));
  return { points, polyline: bendPoint ? points : endsOf(points), bounds: boundsOfPoints(points), grip: middle };
}

// Where the edge starts, the point it passes through and where it ends. The middle point is the
// bend when there is one, and otherwise halfway between the ends, which is also where the label
// sits either way.
function routeThrough(from: Outline, to: Outline, bendPoint: Point | null, pinned: PinnedEnds): [Point, Point, Point] {
  const fromCenter = rectCenter(from.rect);
  const toCenter = rectCenter(to.rect);
  const pinnedStart = pinned.startAngle != null ? borderPointAlong(from, anchorDirectionOf(pinned.startAngle)) : null;
  const pinnedEnd = pinned.endAngle != null ? borderPointAlong(to, anchorDirectionOf(pinned.endAngle)) : null;
  const start = pinnedStart ?? freeEndPoint(from, bendPoint ?? pinnedEnd, toCenter);
  const end = pinnedEnd ?? freeEndPoint(to, bendPoint ?? pinnedStart, fromCenter);
  return [start, bendPoint ?? midpointBetween(start, end), end];
}

// An end left free leaves its node facing what comes next along the edge — the bend, or the other
// end's pinned point — unless that lies inside this node, where facing it would point the end back
// into the node; it faces the other node instead, as it does when nothing comes next.
function freeEndPoint(outline: Outline, nextPoint: Point | null, otherCenter: Point): Point {
  const facing = nextPoint && !rectContains(outline.rect, nextPoint) ? nextPoint : otherCenter;
  const center = rectCenter(outline.rect);
  const distance = Math.hypot(facing.x - center.x, facing.y - center.y);
  if (distance === 0) return center;
  return borderPointAlong(outline, { x: (facing.x - center.x) / distance, y: (facing.y - center.y) / distance });
}

// Where the ray from the node's centre along `direction` leaves its outline, found by halving the
// ray: the outline is convex, so the ray crosses it once.
function borderPointAlong(outline: Outline, direction: Point): Point {
  const center = rectCenter(outline.rect);
  const pointAt = (distance: number): Point => ({ x: center.x + direction.x * distance, y: center.y + direction.y * distance });
  let inside = 0;
  let outside = Math.hypot(outline.rect.w, outline.rect.h);
  for (let step = 0; step < BORDER_SEARCH_STEPS; step += 1) {
    const middle = (inside + outside) / 2;
    if (isInside(outline, pointAt(middle))) inside = middle;
    else outside = middle;
  }
  return pointAt(outside);
}

function isInside(outline: Outline, point: Point): boolean {
  return shapeContainsPoint(outline.shape, outline.rect, point);
}

function rectContains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

function midpointBetween(first: Point, second: Point): Point {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

// The polyline again as `steps` equal strides along its length, ends included.
function evenlySpaced(path: Point[], steps: number): Point[] {
  const lengths = path.slice(1).map((point, index) => Math.hypot(point.x - path[index].x, point.y - path[index].y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total === 0) return path.slice(0, 1);
  const spaced: Point[] = [];
  let segment = 0;
  let travelledBeforeSegment = 0;
  for (let step = 0; step <= steps; step += 1) {
    const target = (total * step) / steps;
    while (segment < lengths.length - 1 && travelledBeforeSegment + lengths[segment] < target) {
      travelledBeforeSegment += lengths[segment];
      segment += 1;
    }
    const along = lengths[segment] === 0 ? 0 : Math.min(1, (target - travelledBeforeSegment) / lengths[segment]);
    spaced.push({
      x: path[segment].x + (path[segment + 1].x - path[segment].x) * along,
      y: path[segment].y + (path[segment + 1].y - path[segment].y) * along,
    });
  }
  return spaced;
}

// A straight edge's part outside both nodes is one unbroken run (every outline is convex), so its
// two ends draw it whole.
function endsOf(points: Point[]): Point[] {
  return points.length < 2 ? points : [points[0], points[points.length - 1]];
}

function boundsOfPoints(points: Point[]): Rect | null {
  if (points.length === 0) return null;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top };
}
