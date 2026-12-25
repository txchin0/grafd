// Dragging the dot at one end of a selected edge. Let go on another node, that end joins it; let go
// on (or just around) its own node, the dot pins the angle the end meets the node at; let go
// anywhere else, the edge goes back to how it was. Pure — the view converts the pointer into the
// edge's model coordinates and says what is under it; this decides what the gesture means.

import { angleFieldOf, angleToward, snapAnchorAngle, type EdgeBend, type EdgeEnd } from '../../shared/canvas-edge-style.js';
import type { FlowNode, Rect } from '../../shared/flow-format.js';
import { padRect } from '../../shared/rect-math.js';
import { edgeIdentityOf, type EdgeDeclaration, type GhostNode, type ModelEdge } from '../flow-doc.js';
import { distanceBetween, rectCenter, rectContains, type Point } from '../geometry.js';
import { bendPointOf, bendThrough } from './edge-bend.js';
import type { EdgeRouteOverrides, Endpoint } from './edge-layout.js';
import type { EdgeChord } from './edge-path.js';

// Screen pixels: how near the dot a press must land to grab it, and how far outside its node the
// dot still pins.
export const EDGE_END_HIT_RADIUS_PX = 10;
const PIN_CAPTURE_PX = 12;

// A bend kept while an end moves away can come out as a hook, off to the side by more than this
// fraction of the edge's own length, or as no bend anyone would see; the edge then runs straight.
const MAX_KEPT_BEND_ACROSS = 0.6;
const MIN_KEPT_BEND_DEVIATION = 16;
// How far a bend may be from where it was and still count as kept there: rounding, no more.
const BEND_MOVED_DISTANCE = 1;

export type EdgeEndDrop =
  // Pinned to this angle around the end's own node.
  | { kind: 'pin'; angle: number }
  // Joined to the node or ghost under the pointer.
  | { kind: 'reconnect'; onto: FlowNode | GhostNode; declaration: EdgeDeclaration; bend: EdgeBend | null }
  // Over something this end cannot join; letting go says why.
  | { kind: 'refused'; reason: string }
  // Over empty canvas, or not yet dragged: lets go without a change.
  | { kind: 'none' };

export interface EdgeEndGesture {
  type: 'edge-end';
  edge: ModelEdge;
  end: EdgeEnd;
  // The outline this end meets, measured once at the press: nothing the drag does moves a node.
  endpoint: Endpoint;
  // Where the other end is drawn, which the edge in the air is drawn from. Measured at the press:
  // while its end is in the air the edge is not laid out.
  keptPoint: Point;
  startScreen: Point;
  moved: boolean;
  drop: EdgeEndDrop;
}

export function beginEdgeEnd(
  edge: ModelEdge,
  end: EdgeEnd,
  measured: Pick<EdgeEndGesture, 'endpoint' | 'keptPoint'>,
  screen: Point,
): EdgeEndGesture {
  return { type: 'edge-end', edge, end, ...measured, startScreen: screen, moved: false, drop: { kind: 'none' } };
}

// The angle a dot let go at `local` pins its end to, or null when it is not on or just around its
// own node. `local` is in the edge's model coordinates, drawn at `screenScale`.
export function pinnedAngleAt(endpoint: Endpoint, local: Point, screenScale: number): number | null {
  if (!rectContains(padRect(endpoint.rect, PIN_CAPTURE_PX / screenScale), local)) return null;
  const angle = angleToward(rectCenter(endpoint.rect), local);
  return angle == null ? null : snapAnchorAngle(angle);
}

export function hasEdgeEndMoved(gesture: EdgeEndGesture, screen: Point, dragThresholdPx: number): boolean {
  gesture.moved ||= distanceBetween(screen, gesture.startScreen) >= dragThresholdPx;
  return gesture.moved;
}

// What to paint before anything is written: the edge re-routed through a pinned end, or hidden
// while its end is in the air, when the drag draws the edge itself.
export function edgeEndOverridesOf(gesture: EdgeEndGesture): EdgeRouteOverrides | null {
  if (!gesture.moved) return null;
  const identity = edgeIdentityOf(gesture.edge);
  if (gesture.drop.kind === 'pin') return new Map([[identity, { [angleFieldOf(gesture.end)]: gesture.drop.angle }]]);
  return new Map([[identity, { hidden: true as const }]]);
}

// The bend an edge keeps when one of its ends moves to `movedTo`: the one that still passes where
// it did, since only the end was dragged — unless that now lies past an end, under the node the
// edge moved to, or out in a hook.
export function bendKeptInPlace(bend: EdgeBend | null, before: EdgeChord, after: EdgeChord, movedTo: Rect): EdgeBend | null {
  const point = bend && bendPointOf(bend, before);
  if (!point || rectContains(movedTo, point)) return null;
  const kept = bendThrough(point, after);
  const keptPoint = kept && bendPointOf(kept, after);
  if (!kept || !keptPoint || distanceBetween(point, keptPoint) > BEND_MOVED_DISTANCE) return null;
  const deviation = Math.abs(kept.across) * distanceBetween(after.from, after.to);
  if (Math.abs(kept.across) > MAX_KEPT_BEND_ACROSS || deviation < MIN_KEPT_BEND_DEVIATION) return null;
  return kept;
}
