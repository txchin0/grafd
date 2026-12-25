// An edge as the canvas draws it, for judging a layout by where its lines run: the part of the
// edge outside both of its nodes, and the point its label sits on. The score runs where there is
// no model to lay out, so this routes one edge between two outlines on its own — the same way the
// canvas routes a lone edge (client/canvas/edge-layout.ts), through the same route (edge-route.ts)
// and the same spline (edge-spline.ts). A test holds this to the canvas's route. Two things it does not draw are the canvas's
// own: the lanes that fan edges sharing both nodes apart, and self-loops, which the score leaves
// out for that reason.

import { bendPointOn, type EdgeBend } from './canvas-edge-style.js';
import { DEFAULT_NODE_SHAPE, type NodeShape } from './canvas-layer.js';
import { routeEdge, type EdgeOutline } from './edge-route.js';
import { flattenEdgePath } from './edge-spline.js';
import type { Rect } from './flow-format.js';
import { rectCenter, type Point } from './rect-math.js';
import { shapeContainsPoint } from './shape-text-box.js';

// How many points the sketched line is given along its length. Whether it runs through a node is
// judged point by point, so they are spaced evenly and closely enough that no node slips between.
const SKETCH_STEPS = 64;
// An edge taken round its node is longer and turns corners, which strides that long would cut.
const SKETCH_STEPS_ROUND_A_NODE = 192;
// Halvings of the ray from a node's centre to its rectangle's corner distance: far finer than a
// pixel on any node.
const BORDER_SEARCH_STEPS = 24;
// An edge that goes round neither of its nodes is routed through its two ends and one point between.
const DIRECT_ROUTE_LENGTH = 3;

// The angles an edge's ends are pinned to, null for an end left to its route.
export interface PinnedEnds {
  startAngle: number | null;
  endAngle: number | null;
}

export const UNPINNED_ENDS: PinnedEnds = { startAngle: null, endAngle: null };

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

export function sketchEdge(
  fromRect: Rect,
  toRect: Rect,
  bend: EdgeBend | null,
  fromShape: NodeShape = DEFAULT_NODE_SHAPE,
  toShape: NodeShape = DEFAULT_NODE_SHAPE,
  pinned: PinnedEnds = UNPINNED_ENDS,
): EdgeSketch {
  const from: EdgeOutline = { rect: fromRect, shape: fromShape };
  const to: EdgeOutline = { rect: toRect, shape: toShape };
  const bendPoint = bend ? bendPointOn(bend, rectCenter(fromRect), rectCenter(toRect)) : null;
  const { through, grip } = routeEdge({ from, to, bendPoint, ...pinned }, borderPointAlong);
  const goesRoundANode = through.length > DIRECT_ROUTE_LENGTH;
  const drawn = evenlySpaced(flattenEdgePath(through), goesRoundANode ? SKETCH_STEPS_ROUND_A_NODE : SKETCH_STEPS);
  const points = drawn.filter((point) => !isInside(from, point) && !isInside(to, point));
  const isStraight = !bendPoint && !goesRoundANode;
  return {
    points,
    polyline: isStraight ? endsOf(points) : points,
    bounds: boundsOfPoints(points),
    grip: grip ?? drawn[Math.floor(drawn.length / 2)],
  };
}

// Where the ray from the node's centre along `direction` leaves its outline, found by halving the
// ray: the outline is convex, so the ray crosses it once.
function borderPointAlong(outline: EdgeOutline, direction: Point): Point {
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

function isInside(outline: EdgeOutline, point: Point): boolean {
  return shapeContainsPoint(outline.shape, outline.rect, point);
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
