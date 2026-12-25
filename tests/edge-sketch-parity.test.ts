// The layout score judges an edge by a sketch of it (shared/edge-sketch.ts), not by the route the
// canvas draws (client/canvas/edge-layout.ts): the score runs where there is no model to lay out.
// The two are separate code, so this holds the sketch to the drawn route — for a lone edge, the
// only kind the sketch claims: the score leaves edges that share both nodes to the canvas's lanes,
// and self-loops out altogether. If the canvas's routing changes and the sketch does not follow,
// the score starts judging lines nobody sees, and this fails.

import { describe, expect, it } from 'vitest';
import { sketchEdge } from '../src/shared/edge-sketch.js';
import { NODE_SHAPES, parseCanvasLayer, type NodeShape } from '../src/shared/canvas-layer.js';
import type { EdgeBend } from '../src/shared/canvas-edge-style.js';
import { parseFlow, type Rect } from '../src/shared/flow-format.js';
import { buildModel } from '../src/client/flow-doc.js';
import { dressModel } from '../src/client/model-visuals.js';
import { layOutModelEdges, type EdgeGeometryMap } from '../src/client/canvas/edge-layout.js';
import type { Point } from '../src/client/geometry.js';

// The sketch routes through the same three points and the same spline as the canvas. What is left
// between them is how each finds an outline — the sketch by halving a ray, the canvas by solving
// for it — and where along the curve each takes its points.
const ROUTE_TOLERANCE = 2;
const GRIP_TOLERANCE = 2;

const FROM: Rect = { x: 0, y: 0, w: 180, h: 80 };
const PLACES_OF_THE_OTHER_NODE: Record<string, Rect> = {
  beside: { x: 420, y: 0, w: 180, h: 80 },
  below: { x: 0, y: 320, w: 180, h: 80 },
  'down and across': { x: 380, y: 260, w: 200, h: 120 },
  'up and back': { x: -460, y: -240, w: 140, h: 64 },
};

interface Route {
  bend: EdgeBend | null;
  startAngle: number | null;
  endAngle: number | null;
}

const ROUTES: Record<string, Route> = {
  'straight': { bend: null, startAngle: null, endAngle: null },
  'bent to one side': { bend: { along: 0.5, across: 0.2 }, startAngle: null, endAngle: null },
  'bent to the other, off centre': { bend: { along: 0.3, across: -0.35 }, startAngle: null, endAngle: null },
  'pinned at its start': { bend: null, startAngle: 180, endAngle: null },
  'pinned at its end': { bend: null, startAngle: null, endAngle: 0 },
  'pinned at both ends': { bend: null, startAngle: 90, endAngle: 270 },
  'bent and pinned': { bend: { along: 0.5, across: 0.25 }, startAngle: 180, endAngle: null },
  'pinned to the top at its start and the bottom at its end': { bend: null, startAngle: 0, endAngle: 180 },
  'pinned to the right at its end': { bend: null, startAngle: null, endAngle: 90 },
  'pinned to the left at its start': { bend: null, startAngle: 270, endAngle: null },
  'bent, its ends pinned to outer sides': { bend: { along: 0.4, across: -0.3 }, startAngle: 300, endAngle: 120 },
};

function posOf({ x, y, w, h }: Rect): string {
  return `${x}, ${y}, ${w}, ${h}`;
}

// The route the canvas draws for one edge between two nodes of the given shapes.
function drawnRoute(to: Rect, shape: NodeShape, route: Route): { path: Point[]; grip: Point } {
  const model = buildModel(parseFlow(`---\nname: parity\n---\n\nFrom\n  id: from\n  pos: ${posOf(FROM)}\n  -> To\n\nTo\n  id: to\n  pos: ${posOf(to)}\n`), null);
  const edgeLook = {
    ...(route.bend ? { bend: [route.bend.along, route.bend.across] } : {}),
    ...(route.startAngle != null ? { startAngle: route.startAngle } : {}),
    ...(route.endAngle != null ? { endAngle: route.endAngle } : {}),
  };
  const layer = parseCanvasLayer(JSON.stringify({
    nodes: shape === 'rectangle' ? {} : { from: { shape }, to: { shape } },
    edges: Object.keys(edgeLook).length > 0 ? { 'from -> #to': edgeLook } : {},
  }));
  dressModel(model, layer);
  const geometry: EdgeGeometryMap = new Map();
  layOutModelEdges(model, geometry);
  const drawn = geometry.get(model.edges[0])!;
  return { path: drawn.path, grip: drawn.grip };
}

function distanceToPolyline(point: Point, polyline: readonly Point[]): number {
  let nearest = Infinity;
  for (let index = 1; index < polyline.length; index++) {
    nearest = Math.min(nearest, distanceToSegment(point, polyline[index - 1], polyline[index]));
  }
  return nearest;
}

function distanceToSegment(point: Point, from: Point, to: Point): number {
  const along = { x: to.x - from.x, y: to.y - from.y };
  const lengthSquared = along.x * along.x + along.y * along.y;
  const reach = lengthSquared === 0 ? 0 : ((point.x - from.x) * along.x + (point.y - from.y) * along.y) / lengthSquared;
  const fraction = Math.min(1, Math.max(0, reach));
  return Math.hypot(point.x - (from.x + along.x * fraction), point.y - (from.y + along.y * fraction));
}

// How far the furthest point of one line lies from the other line.
function furthestApart(line: readonly Point[], other: readonly Point[]): number {
  return Math.max(...line.map((point) => distanceToPolyline(point, other)));
}

describe("the score's sketch of an edge", () => {
  for (const [place, to] of Object.entries(PLACES_OF_THE_OTHER_NODE)) {
    for (const [routeName, route] of Object.entries(ROUTES)) {
      it(`runs where the canvas draws a ${routeName} edge to a node ${place}, whatever the nodes' shape`, () => {
        for (const shape of NODE_SHAPES) {
          const drawn = drawnRoute(to, shape, route);
          const sketch = sketchEdge(FROM, to, route.bend, shape, shape, { startAngle: route.startAngle, endAngle: route.endAngle });
          const about = `${shape} nodes`;

          expect(sketch.points.length, about).toBeGreaterThan(1);
          expect(furthestApart(sketch.points, drawn.path), `${about}: sketch off the drawn route`).toBeLessThan(ROUTE_TOLERANCE);
          expect(furthestApart(drawn.path, sketch.points), `${about}: drawn route off the sketch`).toBeLessThan(ROUTE_TOLERANCE);
          expect(Math.hypot(sketch.grip.x - drawn.grip.x, sketch.grip.y - drawn.grip.y), `${about}: label`).toBeLessThan(GRIP_TOLERANCE);
        }
      });
    }
  }
});
