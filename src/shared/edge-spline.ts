// The curve an edge is drawn as, flattened to a polyline. The canvas measures every edge against
// this (client/canvas/edge-path.ts), and the layout score sketches edges with it
// (edge-sketch.ts), so both judge the line rough.js actually inks.

import type { Point } from './rect-math.js';

// rough.js renders `curve` as a cardinal spline: it pads the point list by repeating the first and
// last entry, then chains one cubic Bézier per interior pair. Flattening mirrors that construction
// exactly — these constants are rough.js's, not ours, and must not be tuned independently of it.
const CURVE_TIGHTNESS = 0;
const CARDINAL_TANGENT_DIVISOR = 6;
const SAMPLES_PER_SEGMENT = 12;

function cubicPointAt(start: Point, controlA: Point, controlB: Point, end: Point, t: number): Point {
  const inverse = 1 - t;
  const startWeight = inverse * inverse * inverse;
  const controlAWeight = 3 * inverse * inverse * t;
  const controlBWeight = 3 * inverse * t * t;
  const endWeight = t * t * t;
  return {
    x: start.x * startWeight + controlA.x * controlAWeight + controlB.x * controlBWeight + end.x * endWeight,
    y: start.y * startWeight + controlA.y * controlAWeight + controlB.y * controlBWeight + end.y * endWeight,
  };
}

// Repeating the endpoints is what makes the spline start and end exactly on them instead of
// treating them as mere tangent hints.
function withRepeatedEndpoints(through: Point[]): Point[] {
  return [through[0], ...through, through[through.length - 1]];
}

export function flattenEdgePath(through: Point[]): Point[] {
  if (through.length < 2) return [...through];
  const points = withRepeatedEndpoints(through);
  const tension = 1 - CURVE_TIGHTNESS;
  const path: Point[] = [points[1]];
  for (let index = 1; index + 2 < points.length; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    const controlA = {
      x: start.x + tension * (end.x - points[index - 1].x) / CARDINAL_TANGENT_DIVISOR,
      y: start.y + tension * (end.y - points[index - 1].y) / CARDINAL_TANGENT_DIVISOR,
    };
    const controlB = {
      x: end.x + tension * (start.x - points[index + 2].x) / CARDINAL_TANGENT_DIVISOR,
      y: end.y + tension * (start.y - points[index + 2].y) / CARDINAL_TANGENT_DIVISOR,
    };
    for (let step = 1; step <= SAMPLES_PER_SEGMENT; step += 1) {
      path.push(cubicPointAt(start, controlA, controlB, end, step / SAMPLES_PER_SEGMENT));
    }
  }
  return path;
}
