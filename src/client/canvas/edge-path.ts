// The shape of a drawn edge, and the single flattened polyline every consumer measures against.
//
// Edges are drawn by rough.js as a spline through a list of points. Hit-testing, label placement,
// the edit popup anchor and the arrowhead tangent all need to know where that spline actually goes.
// Deriving each of them from the control points independently is how the clickable region drifts
// away from the ink, so they all read `EdgeGeometry.path` instead. The flattening itself is
// shared/edge-spline.ts, which the layout score sketches edges with too.

import type { Rect } from '../../shared/flow-format.js';
import { flattenEdgePath } from '../../shared/edge-spline.js';
import { distanceToPolyline, type Point } from '../geometry.js';

// The segment between an edge's endpoint centres, which a bend is measured against.
export interface EdgeChord {
  from: Point;
  to: Point;
}

export interface EdgeGeometry {
  /** The points the drawn spline passes through, start to end. At least two. */
  through: Point[];
  /** `through` flattened to the polyline that defines where this edge visually is. */
  path: Point[];
  /** Where the label sits and a bend is grabbed: the bend point itself once bent, so both follow the pointer. */
  grip: Point;
  /** The endpoint centres a bend is measured against; null where the edge cannot be bent (a self-loop). */
  chord: EdgeChord | null;
  labelRect: Rect | null;
}

export function createEdgeGeometry(
  through: Point[],
  { grip, chord }: { grip?: Point; chord: EdgeChord | null },
): EdgeGeometry {
  const path = flattenEdgePath(through);
  return { through, path, grip: grip ?? edgePathMidpoint(path), chord, labelRect: null };
}

export function edgeStart(geometry: EdgeGeometry): Point {
  return geometry.through[0];
}

export function edgeEnd(geometry: EdgeGeometry): Point {
  return geometry.through[geometry.through.length - 1];
}

export function distanceToEdgePath(point: Point, path: Point[]): number {
  return distanceToPolyline(point, path);
}

function segmentLengths(path: Point[]): number[] {
  const lengths: number[] = [];
  for (let index = 1; index < path.length; index += 1) {
    lengths.push(Math.hypot(path[index].x - path[index - 1].x, path[index].y - path[index - 1].y));
  }
  return lengths;
}

function pointAtArcLength(path: Point[], target: number): Point {
  const lengths = segmentLengths(path);
  let travelled = 0;
  for (let index = 0; index < lengths.length; index += 1) {
    if (travelled + lengths[index] >= target) {
      const withinSegment = lengths[index] === 0 ? 0 : (target - travelled) / lengths[index];
      const from = path[index];
      const to = path[index + 1];
      return {
        x: from.x + (to.x - from.x) * withinSegment,
        y: from.y + (to.y - from.y) * withinSegment,
      };
    }
    travelled += lengths[index];
  }
  return path[path.length - 1];
}

function totalPathLength(path: Point[]): number {
  return segmentLengths(path).reduce((sum, length) => sum + length, 0);
}

/** Where a label or an editor popup sits: half way along the edge as drawn, not along its chord. */
export function edgePathMidpoint(path: Point[]): Point {
  if (path.length < 2) return path[0];
  return pointAtArcLength(path, totalPathLength(path) / 2);
}

/**
 * A point `backoff` along the path behind its end, giving the arrowhead a tangent that follows the
 * curve into the tip rather than pointing at it from a distant control point.
 */
export function edgePathApproach(path: Point[], backoff: number): Point {
  if (path.length < 2) return path[0];
  return pointAtArcLength(path, Math.max(0, totalPathLength(path) - backoff));
}

/** The start's counterpart of `edgePathApproach`: a point `backoff` along the path from its start. */
export function edgePathDeparture(path: Point[], backoff: number): Point {
  if (path.length < 2) return path[0];
  return pointAtArcLength(path, Math.min(backoff, totalPathLength(path)));
}
