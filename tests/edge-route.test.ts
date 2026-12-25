// An end pinned to the side of its node facing away from where the edge comes from: the edge goes
// round the outside of the node and arrives at the pinned point from outside it, so its head shows —
// whatever the node's shape, at either end, bent or not — and an end pinned to a side the edge can
// reach directly runs exactly as straight as it always did. Judged on the route the canvas draws.

import { afterEach, describe, expect, it } from 'vitest';
import { buildModel } from '../src/client/flow-doc.js';
import { layOutModelEdges, type EdgeGeometryMap } from '../src/client/canvas/edge-layout.js';
import { edgePathApproach, edgePathDeparture, type EdgeGeometry } from '../src/client/canvas/edge-path.js';
import { dressModel } from '../src/client/model-visuals.js';
import { bendPointOn } from '../src/shared/canvas-edge-style.js';
import { NODE_SHAPES, parseCanvasLayer, type NodeShape } from '../src/shared/canvas-layer.js';
import { parseFlow, type Rect } from '../src/shared/flow-format.js';
import { padRect, rectCenter, type Point } from '../src/shared/rect-math.js';
import { shapeContainsPoint } from '../src/shared/shape-text-box.js';
import { createHeadlessEditor, disposeHeadlessEditor } from './editor-harness.js';

interface Pins {
  bend?: [number, number];
  startAngle?: number;
  endAngle?: number;
}

const FROM: Rect = { x: 0, y: 0, w: 200, h: 88 };
const PLACES: Record<string, Rect> = {
  'to the right': { x: 480, y: 0, w: 200, h: 88 },
  'below': { x: 0, y: 360, w: 200, h: 88 },
  'up and to the left': { x: -520, y: -300, w: 160, h: 64 },
  'down and to the right': { x: 380, y: 240, w: 240, h: 120 },
};
const ANGLES = Array.from({ length: 24 }, (_, step) => step * 15);
// The longest head and the distance along the line its direction is taken from.
const HEAD_LENGTH = 14;
// A drawn line and its node's border are both a couple of pixels thick.
const BORDER_THICKNESS = 2;
const BENDS: Record<string, [number, number] | undefined> = { 'unbent': undefined, 'bent': [0.5, 0.3] };

function drawnEdge(to: Rect, shape: NodeShape, pins: Pins): EdgeGeometry {
  const posOf = ({ x, y, w, h }: Rect) => `${x}, ${y}, ${w}, ${h}`;
  const model = buildModel(parseFlow(`---\nname: route\n---\n\nFrom\n  id: from\n  pos: ${posOf(FROM)}\n  -> To\n\nTo\n  id: to\n  pos: ${posOf(to)}\n`), null);
  dressModel(model, parseCanvasLayer(JSON.stringify({ nodes: { from: { shape }, to: { shape } }, edges: { 'from -> #to': pins } })));
  const geometry: EdgeGeometryMap = new Map();
  layOutModelEdges(model, geometry);
  return geometry.get(model.edges[0])!;
}

function isUnder(shape: NodeShape, rect: Rect, point: Point): boolean {
  return shapeContainsPoint(shape, padRect(rect, -BORDER_THICKNESS), point);
}

function lengthOf(path: Point[]): number {
  return path.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - path[index].x, point.y - path[index].y), 0);
}

afterEach(() => disposeHeadlessEditor());

describe('an edge with a pinned end', () => {
  for (const [place, to] of Object.entries(PLACES)) {
    for (const [bentness, bend] of Object.entries(BENDS)) {
      it(`never runs under the node it is pinned to, to a node ${place}, ${bentness}`, () => {
        for (const shape of NODE_SHAPES) {
          for (const angle of ANGLES) {
            const atStart = drawnEdge(to, shape, { bend, startAngle: angle });
            const atEnd = drawnEdge(to, shape, { bend, endAngle: angle });
            const about = `${shape} pinned at ${angle}`;
            expect(atStart.path.filter((point) => isUnder(shape, FROM, point)), `${about}, start`).toEqual([]);
            expect(atEnd.path.filter((point) => isUnder(shape, to, point)), `${about}, end`).toEqual([]);
            expect(isUnder(shape, FROM, edgePathDeparture(atStart.path, HEAD_LENGTH)), `${about}, start head`).toBe(false);
            expect(isUnder(shape, to, edgePathApproach(atEnd.path, HEAD_LENGTH)), `${about}, end head`).toBe(false);
          }
        }
      });
    }

    it(`keeps clear of both nodes when both ends are pinned, to a node ${place}`, () => {
      for (const startAngle of ANGLES) {
        for (const endAngle of ANGLES) {
          const { path } = drawnEdge(to, 'rectangle', { startAngle, endAngle });
          const under = path.filter((point) => isUnder('rectangle', FROM, point) || isUnder('rectangle', to, point));
          expect(under, `pinned at ${startAngle} and ${endAngle}`).toEqual([]);
        }
      }
    });
  }

  it('goes round without doubling back: never much longer than the way round has to be', () => {
    for (const to of Object.values(PLACES)) {
      for (const angle of ANGLES) {
        const { path } = drawnEdge(to, 'rectangle', { endAngle: angle });
        const straight = Math.hypot(path[path.length - 1].x - path[0].x, path[path.length - 1].y - path[0].y);
        expect(lengthOf(path), `pinned at ${angle}`).toBeLessThan(straight + to.w + 2 * to.h + 120);
      }
    }
  });

  it('runs straight, through the same three points as ever, to a side it can reach directly', () => {
    const { through } = drawnEdge(PLACES['to the right'], 'rectangle', { startAngle: 90, endAngle: 270 });
    expect(through).toHaveLength(3);
    expect(through[0].x).toBeCloseTo(200, 6);
    expect(through[1].x).toBeCloseTo(340, 6);
    expect(through[2].x).toBeCloseTo(480, 6);
  });

  it('still passes through its bend, where its label sits', () => {
    const to = PLACES['to the right'];
    const { grip, path } = drawnEdge(to, 'rectangle', { bend: [0.5, 0.3], endAngle: 90 });
    const bendPoint = bendPointOn({ along: 0.5, across: 0.3 }, rectCenter(FROM), rectCenter(to))!;
    expect(grip).toEqual(bendPoint);
    expect(Math.min(...path.map((point) => Math.hypot(point.x - bendPoint.x, point.y - bendPoint.y)))).toBeLessThan(0.001);
  });

  it('goes round a node inside an unfolded frame rather than over its title', async () => {
    const flow = '---\nname: framed\n---\n\nOutside\n  id: outside\n  pos: 0, 0, 200, 88\n  -> Host {Inner}\n\n'
      + 'Host\n  id: host\n  pos: 600, 0, 200, 88\n  expand: Block\n\n'
      + 'graph: Block\n  Inner\n    id: inner\n    pos: 0, 0, 160, 72\n\n  Other\n    id: other\n    pos: 400, 0, 160, 72\n';
    const layer = JSON.stringify({ format: 'grafd-canvas/1', edges: { 'outside -> #host {Inner}': { endAngle: 90 } } });
    const editor = await createHeadlessEditor({ 'main.flow': flow, 'main.flow.canvas.json': layer }, { open: 'main.flow' });
    const { core } = editor;
    core.toggleInlineExpansion(core.findNode('host')!);
    await editor.settle();
    const inner = core.view.rect(core.findNode('inner')!);
    const { path } = core.view.edgeGeometryOf(core.view.model.edges[0])!;
    expect(path[path.length - 1].x).toBeCloseTo(inner.x + inner.w, 3);
    expect(path.filter((point) => isUnder('rectangle', inner, point))).toEqual([]);
  });

  it('has its label on the line where it goes round', () => {
    const { grip, path } = drawnEdge(PLACES['to the right'], 'rectangle', { endAngle: 90 });
    const nearest = Math.min(...path.map((point) => Math.hypot(point.x - grip.x, point.y - grip.y)));
    expect(nearest).toBeLessThan(30);
  });
});
