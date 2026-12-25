// Where one edge runs between two outlines once something about its route is settled by hand: a
// bend, or an end pinned to an angle. The canvas (client/canvas/edge-layout.ts) and the layout
// score's sketch (edge-sketch.ts) both route through here, so they cannot disagree about it; each
// brings its own way of finding where a ray leaves an outline.
//
// An end pinned to an angle leaves its node where that angle crosses the outline; an end left free
// faces whatever comes next along the edge. An end pinned to the side facing away from where the
// edge comes from would run straight under its own node, hiding its head, so such an end is taken
// round the outside of the node instead: straight out from the pinned point, then past as many of
// the node's corners as it takes to see what comes next, whichever way round is shorter.

import { anchorDirectionOf } from './canvas-edge-style.js';
import type { NodeShape } from './canvas-layer.js';
import type { Rect } from './flow-format.js';
import { padRect, rectCenter, type Point } from './rect-math.js';
import { shapeContainsPoint } from './shape-text-box.js';

// The outline an edge end meets: where it is, and what shape is drawn there.
export interface EdgeOutline {
  rect: Rect;
  shape: NodeShape;
}

export interface EdgeRouteInput {
  from: EdgeOutline;
  to: EdgeOutline;
  // Where a bend takes the edge, or null for an unbent one.
  bendPoint: Point | null;
  // The angle each end is pinned to, or null for an end left free.
  startAngle: number | null;
  endAngle: number | null;
}

export interface RoutedEdge {
  // The points the drawn spline passes through, start to end.
  through: Point[];
  // Where the label sits; null for half way along the line as drawn.
  grip: Point | null;
}

// Where the ray from an outline's centre along a unit vector leaves it.
export type BorderPointAlong = (outline: EdgeOutline, direction: Point) => Point;

// How far outside its node an edge going round it runs: enough to show the longest head whole, and
// less around a small node, whose neighbours are usually near.
const MIN_CLEARANCE = 18;
const MAX_CLEARANCE = 26;
const CLEARANCE_FRACTION = 0.3;
// A line passing a node this close has cleared it, so it is taken past no further corner.
const PASSING_DISTANCE = 6;
// How far along the line from a pinned end it is asked whether the line sets off into the node, and
// how near the outline still counts as into it: a line along the border hides half of its head.
const HEADING_PROBE = 8;
const GRAZING_DISTANCE = 1;
const CORNERS_OF_A_RECT = 4;
// How far from a turn, on either side of it, a point holds the spline to the line.
const TURN_HOLD_DISTANCE = 26;
// The two ways round are often equally long. The second is taken only when it saves this much, so
// that a rounding difference never decides.
const WORTHWHILE_SAVING = 1;
// The spline swings wide where a short stretch meets one more than this many times its length; a
// point is added on the long one, `EVENED_GAP_RATIO` times the short one along, until none does.
const MAX_GAP_RATIO = 4;
const EVENED_GAP_RATIO = 3;

type TurnDirection = 'clockwise' | 'anticlockwise';
const BOTH_WAYS_ROUND: readonly TurnDirection[] = ['clockwise', 'anticlockwise'];

// One end of the edge as the route is worked out: the points from its node outward.
interface RouteEnd {
  outline: EdgeOutline;
  // Where it meets its node; an end left free is settled last, once it is known what it faces.
  point: Point;
  // The unit vector a pinned end leaves along; null for a free end.
  pinnedDirection: Point | null;
}

export function routeEdge(input: EdgeRouteInput, borderPointAlong: BorderPointAlong): RoutedEdge {
  const { from, to, bendPoint } = input;
  const pinnedStart = pinnedPoint(from, input.startAngle, borderPointAlong);
  const pinnedEnd = pinnedPoint(to, input.endAngle, borderPointAlong);
  const start: RouteEnd = {
    outline: from,
    point: pinnedStart ?? freeEndPoint(from, bendPoint ?? pinnedEnd, rectCenter(to.rect), borderPointAlong),
    pinnedDirection: directionOf(input.startAngle),
  };
  const end: RouteEnd = {
    outline: to,
    point: pinnedEnd ?? freeEndPoint(to, bendPoint ?? pinnedStart, rectCenter(from.rect), borderPointAlong),
    pinnedDirection: directionOf(input.endAngle),
  };
  const roundAbout = bendPoint ? routeRoundToBend(start, end, bendPoint) : routeRoundBetween(start, end, borderPointAlong);
  if (roundAbout) return { through: roundAbout, grip: bendPoint };
  const middle = bendPoint ?? midpointBetween(start.point, end.point);
  return { through: [start.point, middle, end.point], grip: middle };
}

function directionOf(angle: number | null): Point | null {
  return angle == null ? null : anchorDirectionOf(angle);
}

function pinnedPoint(outline: EdgeOutline, angle: number | null, borderPointAlong: BorderPointAlong): Point | null {
  return angle == null ? null : borderPointAlong(outline, anchorDirectionOf(angle));
}

// An end left free faces what comes next along the edge — unless that lies inside its own node,
// where facing it would point the end back into the node; it faces the other node instead, as it
// does when nothing comes next.
function freeEndPoint(outline: EdgeOutline, nextPoint: Point | null, otherCenter: Point, borderPointAlong: BorderPointAlong): Point {
  const facing = nextPoint && !isWithin(outline.rect, nextPoint) ? nextPoint : otherCenter;
  const center = rectCenter(outline.rect);
  const distance = distanceBetween(center, facing);
  if (distance === 0) return center;
  return borderPointAlong(outline, { x: (facing.x - center.x) / distance, y: (facing.y - center.y) / distance });
}

// Whether a pinned end, heading straight for `next`, would run under its own node. Every outline is
// convex, so a line that does not set off into the node never enters it further on.
function runsUnderItsNode({ outline, point, pinnedDirection }: RouteEnd, next: Point): boolean {
  if (!pinnedDirection) return false;
  const distance = distanceBetween(point, next);
  if (distance === 0) return false;
  const reach = Math.min(HEADING_PROBE, distance) / distance;
  const probe = { x: point.x + (next.x - point.x) * reach, y: point.y + (next.y - point.y) * reach };
  return shapeContainsPoint(outline.shape, padRect(outline.rect, GRAZING_DISTANCE), probe);
}

// A bent edge goes round its nodes on the way to the bend and on the way from it, each end by
// itself. Null when neither end has to.
function routeRoundToBend(start: RouteEnd, end: RouteEnd, bendPoint: Point): Point[] | null {
  const wayFromStart = runsUnderItsNode(start, bendPoint) ? shortestWayRound(start, bendPoint) : null;
  const wayToEnd = runsUnderItsNode(end, bendPoint) ? shortestWayRound(end, bendPoint) : null;
  if (!wayFromStart && !wayToEnd) return null;
  return pointsForSpline([wayFromStart ?? [start.point], [bendPoint], [...(wayToEnd ?? [end.point])].reverse()]);
}

function shortestWayRound(end: RouteEnd, target: Point): Point[] | null {
  return shortestOf(BOTH_WAYS_ROUND.map((turn) => wayRound(end, target, turn)));
}

function wayRound(end: RouteEnd, target: Point, turn: TurnDirection): Point[] | null {
  const way = wayOutOf(end);
  const corners = cornersFrom(way[1], end.outline, turn);
  while (passesOver(end.outline, lastOf(way), target)) {
    const corner = corners.shift();
    if (!corner) return null;
    way.push(corner);
  }
  return way;
}

// With no bend between them the two ends are worked out together, since each heads for wherever the
// other's way round comes out. Null when the edge can run straight, or when the nodes are so
// entangled that no way round clears them.
function routeRoundBetween(start: RouteEnd, end: RouteEnd, borderPointAlong: BorderPointAlong): Point[] | null {
  let goesRound = { start: runsUnderItsNode(start, end.point), end: runsUnderItsNode(end, start.point) };
  while (goesRound.start || goesRound.end) {
    const ways = shortestWaysBetween(start, end, goesRound);
    if (!ways) return null;
    const settledStart = facingNext(start, ways.end, borderPointAlong);
    const settledEnd = facingNext(end, ways.start, borderPointAlong);
    // An end that could run straight for the other's node may not for where its way round comes out.
    const mustGoRound = {
      start: goesRound.start || runsUnderItsNode(start, lastOf(ways.end)),
      end: goesRound.end || runsUnderItsNode(end, lastOf(ways.start)),
    };
    if (mustGoRound.start === goesRound.start && mustGoRound.end === goesRound.end) {
      const fromStart = goesRound.start ? ways.start : [settledStart];
      const toEnd = goesRound.end ? ways.end : [settledEnd];
      return pointsForSpline([fromStart, [...toEnd].reverse()]);
    }
    goesRound = mustGoRound;
  }
  return null;
}

// A free end turns to face where the other end's way round comes out.
function facingNext(end: RouteEnd, otherWay: Point[], borderPointAlong: BorderPointAlong): Point {
  if (end.pinnedDirection) return end.point;
  const next = lastOf(otherWay);
  return freeEndPoint(end.outline, next, next, borderPointAlong);
}

interface WaysBetween {
  start: Point[];
  end: Point[];
}

function shortestWaysBetween(start: RouteEnd, end: RouteEnd, goesRound: { start: boolean; end: boolean }): WaysBetween | null {
  const candidates = BOTH_WAYS_ROUND.flatMap((startTurn) => BOTH_WAYS_ROUND.flatMap((endTurn) =>
    waysBetween(start, end, goesRound, startTurn, endTurn) ?? []));
  let best: WaysBetween | null = null;
  for (const candidate of candidates) {
    if (!best || lengthOf(joined(candidate)) < lengthOf(joined(best)) - WORTHWHILE_SAVING) best = candidate;
  }
  return best;
}

function joined({ start, end }: WaysBetween): Point[] {
  return [...start, ...[...end].reverse()];
}

function waysBetween(
  start: RouteEnd,
  end: RouteEnd,
  goesRound: { start: boolean; end: boolean },
  startTurn: TurnDirection,
  endTurn: TurnDirection,
): WaysBetween | null {
  const startWay = goesRound.start ? wayOutOf(start) : [anchorOf(start)];
  const endWay = goesRound.end ? wayOutOf(end) : [anchorOf(end)];
  const startCorners = goesRound.start ? cornersFrom(startWay[1], start.outline, startTurn) : [];
  const endCorners = goesRound.end ? cornersFrom(endWay[1], end.outline, endTurn) : [];
  for (;;) {
    const startIsBlocked = goesRound.start && passesOver(start.outline, lastOf(startWay), lastOf(endWay));
    const endIsBlocked = goesRound.end && passesOver(end.outline, lastOf(endWay), lastOf(startWay));
    if (!startIsBlocked && !endIsBlocked) return { start: startWay, end: endWay };
    const corner = startIsBlocked ? startCorners.shift() : endCorners.shift();
    if (!corner) return null;
    (startIsBlocked ? startWay : endWay).push(corner);
  }
}

// What the other end heads for while an end is not going round its node: a free end lies on the
// line to its node's centre, wherever that line comes from.
function anchorOf(end: RouteEnd): Point {
  return end.pinnedDirection ? end.point : rectCenter(end.outline.rect);
}

// Out from the pinned point, straight along the way it is pinned, to the clearance around the node.
function wayOutOf(end: RouteEnd): Point[] {
  const { rect } = end.outline;
  return [end.point, rectExit(padRect(rect, clearanceOf(rect)), end.pinnedDirection!)];
}

function clearanceOf(rect: Rect): number {
  return Math.min(MAX_CLEARANCE, Math.max(MIN_CLEARANCE, Math.min(rect.w, rect.h) * CLEARANCE_FRACTION));
}

function rectExit(rect: Rect, direction: Point): Point {
  const center = rectCenter(rect);
  const reachX = direction.x === 0 ? Infinity : rect.w / 2 / Math.abs(direction.x);
  const reachY = direction.y === 0 ? Infinity : rect.h / 2 / Math.abs(direction.y);
  const reach = Math.min(reachX, reachY);
  return { x: center.x + direction.x * reach, y: center.y + direction.y * reach };
}

// The corners of the clearance around a node in the order an edge going round from `lead`, a point
// on that clearance, meets them.
function cornersFrom(lead: Point, { rect }: EdgeOutline, turn: TurnDirection): Point[] {
  const around = padRect(rect, clearanceOf(rect));
  const clockwise = [
    { x: around.x, y: around.y },
    { x: around.x + around.w, y: around.y },
    { x: around.x + around.w, y: around.y + around.h },
    { x: around.x, y: around.y + around.h },
  ];
  const side = sideOf(lead, around);
  const firstClockwise = (side + 1) % CORNERS_OF_A_RECT;
  const inOrder = clockwise.map((_, step) => clockwise[(firstClockwise + step) % CORNERS_OF_A_RECT]);
  return turn === 'clockwise' ? inOrder : inOrder.reverse();
}

// Which side of the rectangle a point on it lies on: 0 the top, then clockwise, so that each side
// starts at the corner of the same number.
function sideOf(point: Point, rect: Rect): number {
  const distances = [
    Math.abs(point.y - rect.y),
    Math.abs(point.x - (rect.x + rect.w)),
    Math.abs(point.y - (rect.y + rect.h)),
    Math.abs(point.x - rect.x),
  ];
  return distances.indexOf(Math.min(...distances));
}

function passesOver({ rect }: EdgeOutline, from: Point, to: Point): boolean {
  return segmentEntersRect(from, to, padRect(rect, PASSING_DISTANCE));
}

function segmentEntersRect(from: Point, to: Point, rect: Rect): boolean {
  const alongX = spanWithin(from.x, to.x, rect.x, rect.x + rect.w);
  const alongY = spanWithin(from.y, to.y, rect.y, rect.y + rect.h);
  if (!alongX || !alongY) return false;
  return Math.max(alongX.enters, alongY.enters, 0) < Math.min(alongX.leaves, alongY.leaves, 1);
}

// The part of the way from `from` to `to`, as fractions of it, that lies strictly between two bounds.
function spanWithin(from: number, to: number, low: number, high: number): { enters: number; leaves: number } | null {
  if (from === to) return from > low && from < high ? { enters: -Infinity, leaves: Infinity } : null;
  const atLow = (low - from) / (to - from);
  const atHigh = (high - from) / (to - from);
  return { enters: Math.min(atLow, atHigh), leaves: Math.max(atLow, atHigh) };
}

// The parts of a route joined into the points its spline is drawn through. A spline through the
// turns alone would swing far off them, so each turn is held by a point a little way before and
// after it.
function pointsForSpline(parts: Point[][]): Point[] {
  const points = parts.flat().filter((point, index, all) => index === 0 || distanceBetween(point, all[index - 1]) > GRAZING_DISTANCE);
  const held = holdTurns(points);
  return evenGaps(evenGaps(held).reverse()).reverse();
}

function holdTurns(points: Point[]): Point[] {
  const isTurn = (index: number) => index > 0 && index < points.length - 1;
  return points.flatMap((point, index) => {
    const next = points[index + 1];
    if (!next) return [point];
    const length = distanceBetween(point, next);
    if (length <= 2 * TURN_HOLD_DISTANCE) return [point];
    return [
      point,
      ...(isTurn(index) ? [pointToward(point, next, TURN_HOLD_DISTANCE)] : []),
      ...(isTurn(index + 1) ? [pointToward(next, point, TURN_HOLD_DISTANCE)] : []),
    ];
  });
}

function evenGaps(points: Point[]): Point[] {
  const evened = points.slice(0, 2);
  for (const target of points.slice(2)) {
    for (;;) {
      const gapBefore = distanceBetween(evened[evened.length - 2], evened[evened.length - 1]);
      if (distanceBetween(lastOf(evened), target) <= MAX_GAP_RATIO * gapBefore) break;
      evened.push(pointToward(lastOf(evened), target, EVENED_GAP_RATIO * gapBefore));
    }
    evened.push(target);
  }
  return evened;
}

function shortestOf(ways: (Point[] | null)[]): Point[] | null {
  let shortest: Point[] | null = null;
  for (const way of ways) {
    if (way && (!shortest || lengthOf(way) < lengthOf(shortest) - WORTHWHILE_SAVING)) shortest = way;
  }
  return shortest;
}

function lengthOf(points: Point[]): number {
  return points.slice(1).reduce((total, point, index) => total + distanceBetween(points[index], point), 0);
}

function pointToward(from: Point, to: Point, distance: number): Point {
  const fraction = distance / distanceBetween(from, to);
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
}

function distanceBetween(first: Point, second: Point): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

function midpointBetween(first: Point, second: Point): Point {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function isWithin(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

function lastOf(points: Point[]): Point {
  return points[points.length - 1];
}
