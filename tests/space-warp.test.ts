// While subgraphs are unfolded the canvas tells the truth about the file: nothing that was apart
// comes to overlap, nothing leaves or enters a region, and everything on screen answers to exactly
// one place in the file — at every moment of an unfolding, however the graph is laid out.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { getProp, parseFlow, resolvedExpandPath, serializeFlow, type Rect } from '../src/shared/flow-format.js';
import { emptyCanvasLayer } from '../src/shared/canvas-layer.js';
import { drawingBounds } from '../src/shared/canvas-drawings.js';
import { rectContainsRect } from '../src/shared/rect-math.js';
import { buildModel, displayGhostRectOf, displayRectOf, layoutRegionRectOf, regionRectOf, type FlowModel } from '../src/client/flow-doc.js';
import { dressModel } from '../src/client/model-visuals.js';
import { rectCenter, rectsIntersect } from '../src/client/geometry.js';
import { ExpansionLayer, TOGGLE_DURATION_MS } from '../src/client/canvas/expansion.js';
import { offsetOfDrawingShownAt, shownDrawingsOf } from '../src/client/canvas/drawing-displacement.js';
import { SpaceWarp } from '../src/client/canvas/space-warp.js';

const ROUNDING = 1e-6;

interface Layout {
  // Where each node stands, and how many nodes its subgraph holds: none, and it does not unfold.
  nodes: { rect: Rect; inside: number }[];
  regions: { area: Rect | null; members: number[] }[];
  notes: Rect[];
  // How far into the unfolding the picture is taken, 1 being fully open.
  progress: number;
}

const COLUMN = 90;
const ROW = 60;
const area = (max: { w: number; h: number }) => fc.record({
  x: fc.integer({ min: 0, max: 10 }).map((column) => column * COLUMN),
  y: fc.integer({ min: 0, max: 10 }).map((row) => row * ROW),
  w: fc.integer({ min: 120, max: max.w }),
  h: fc.integer({ min: 64, max: max.h }),
});

const layout: fc.Arbitrary<Layout> = fc.record({
  nodes: fc.array(fc.record({ rect: area({ w: 260, h: 140 }), inside: fc.constantFrom(0, 0, 1, 4) }), { minLength: 2, maxLength: 9 }),
  regions: fc.array(fc.record({
    area: fc.option(area({ w: 700, h: 500 }), { nil: null }),
    members: fc.uniqueArray(fc.nat(8), { maxLength: 4 }),
  }), { maxLength: 3 }),
  notes: fc.array(area({ w: 160, h: 80 }), { maxLength: 4 }),
  progress: fc.constantFrom(0.1, 0.45, 0.8, 1),
});

function posLine({ x, y, w, h }: Rect): string {
  return `  pos: ${x}, ${y}, ${w}, ${h}`;
}

function flowTextOf({ nodes, regions }: Layout): string {
  return [
    ...regions.flatMap(({ area: drawn, members }, index) => [
      `context: Region ${index}`,
      ...(drawn ? [posLine(drawn)] : []),
      '  nodes:',
      ...members.filter((member) => member < nodes.length).map((member) => `    - Node ${member}`),
      '',
    ]),
    ...nodes.flatMap(({ rect, inside }, index) => [
      `Node ${index}`,
      `  id: node-${index}`,
      posLine(rect),
      ...(inside > 0 ? [`  expand: Inside ${index}`] : []),
      ...(index === 0 ? ['  -> Not there yet'] : []),
      '',
    ]),
    ...nodes.flatMap(({ inside }, index) => (inside === 0 ? [] : [
      `graph: Inside ${index}`,
      ...Array.from({ length: inside }, (_, inner) => [
        `  Inner ${index} ${inner}`,
        `    id: inner-${index}-${inner}`,
        `    pos: ${inner * 240}, 0, 200, 88`,
      ]).flat(),
      '',
    ])),
  ].join('\n');
}

interface Unfolded {
  model: FlowModel;
  layer: ExpansionLayer;
  at: number;
}

function unfolded(described: Layout): Unfolded {
  const doc = parseFlow(flowTextOf(described));
  const canvasLayer = emptyCanvasLayer();
  canvasLayer.drawings = described.notes.map((box, index) => ({ id: `note-${index}`, kind: 'text', text: 'note', box: [box.x, box.y, box.w, box.h] }));
  const model = dressModel(buildModel(doc, null), canvasLayer);
  model.sourceDoc = doc;
  const layer = new ExpansionLayer({ onNeedsRender: () => {}, readExternalFile: async () => null });
  for (const node of model.nodes) if (model.traits.get(node)?.expand) layer.toggle(node);
  const at = performance.now() + TOGGLE_DURATION_MS * described.progress;
  layer.layout(model, at);
  return { model, layer, at };
}

// Apart by more than the rounding of the numbers they are carried by.
function overlap(a: Rect, b: Rect): boolean {
  return rectsIntersect({ x: a.x + ROUNDING, y: a.y + ROUNDING, w: a.w - 2 * ROUNDING, h: a.h - 2 * ROUNDING }, b);
}

function contains(outer: Rect, inner: Rect): boolean {
  return rectContainsRect({ x: outer.x - ROUNDING, y: outer.y - ROUNDING, w: outer.w + 2 * ROUNDING, h: outer.h + 2 * ROUNDING }, inner);
}

function forEachLayout(check: (shown: Unfolded, described: Layout) => void, numRuns = 500): void {
  fc.assert(fc.property(layout, (described) => check(unfolded(described), described)), { numRuns });
}

describe('a graph with subgraphs unfolded in it', () => {
  it('shows nothing overlapping that is apart in the file', () => {
    forEachLayout(({ model }) => {
      const things = [
        ...model.nodes.map((node) => ({ rests: node.pos!, shown: displayRectOf(model, node) })),
        ...model.ghosts.map((ghost) => ({ rests: ghost.pos, shown: displayGhostRectOf(model, ghost) })),
      ];
      for (const [index, one] of things.entries()) {
        for (const other of things.slice(index + 1)) {
          if (!rectsIntersect(one.rests, other.rests)) expect(overlap(one.shown, other.shown)).toBe(false);
        }
      }
    });
  });

  it('shows every member inside its region and every node outside it outside', () => {
    forEachLayout(({ model }) => {
      for (const context of model.contexts) {
        const rests = layoutRegionRectOf(context);
        if (!rests) continue;
        const shown = regionRectOf(model, context)!;
        for (const node of model.nodes) {
          const rect = displayRectOf(model, node);
          if (context.members.includes(node)) expect(contains(shown, rect)).toBe(true);
          else if (!rectsIntersect(rests, node.pos!)) expect(overlap(shown, rect)).toBe(false);
        }
      }
    });
  });

  it('leaves a node lying across a border across it, when it crosses no other', () => {
    forEachLayout(({ model }) => {
      if (model.contexts.length !== 1) return;
      const [context] = model.contexts;
      const rests = layoutRegionRectOf(context);
      for (const node of model.nodes) {
        if (!rests || context.members.includes(node) || rectContainsRect(rests, node.pos!)) continue;
        expect(rectContainsRect(regionRectOf(model, context)!, displayRectOf(model, node))).toBe(false);
      }
    });
  });

  it('keeps regions nested as they are nested, and apart as they are apart', () => {
    forEachLayout(({ model }) => {
      const frames = model.contexts.flatMap((context) => {
        const rests = layoutRegionRectOf(context);
        return rests ? [{ rests, shown: regionRectOf(model, context)! }] : [];
      });
      for (const one of frames) {
        for (const other of frames) {
          if (rectContainsRect(one.rests, other.rests)) expect(contains(one.shown, other.shown)).toBe(true);
          if (!rectsIntersect(one.rests, other.rests)) expect(overlap(one.shown, other.shown)).toBe(false);
        }
      }
    });
  });

  it('gives every node its own size, and every frame the room it takes', () => {
    forEachLayout(({ model }) => {
      for (const node of model.nodes) {
        const { w, h } = displayRectOf(model, node);
        const expansion = model.display!.expansions.get(node);
        expect({ w, h }).toEqual(expansion ? { w: expansion.frame.w, h: expansion.frame.h } : { w: node.pos!.w, h: node.pos!.h });
        if (expansion) expect(contains(expansion.frame, expansion.inner)).toBe(true);
      }
    });
  });

  it('answers every point on screen with the point of the file shown there', () => {
    fc.assert(fc.property(layout, fc.integer({ min: -400, max: 1600 }), fc.integer({ min: -400, max: 1600 }), (described, x, y) => {
      const warp = unfolded(described).model.display!.warp;
      if (!warp) return;
      const back = warp.toLayout(warp.toDisplay({ x, y }));
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.y).toBeCloseTo(y, 6);
      const there = warp.toDisplay(warp.toLayout({ x, y }));
      expect(there.x).toBeCloseTo(x, 6);
      expect(there.y).toBeCloseTo(y, 6);
    }), { numRuns: 1000 });
  });

  it('is drawn alike however often it is laid out, and never writes to the file', () => {
    forEachLayout(({ model, layer, at }) => {
      const text = serializeFlow(model.sourceDoc);
      const rects = () => JSON.stringify([
        ...model.nodes.map((node) => displayRectOf(model, node)),
        ...model.contexts.map((context) => regionRectOf(model, context)),
        ...shownDrawingsOf(model).map(drawingBounds),
      ]);
      const first = rects();
      layer.layout(model, at);
      expect(rects()).toBe(first);
      expect(serializeFlow(model.sourceDoc)).toBe(text);
    }, 300);
  });
});

describe('the sample workspace', () => {
  const read = (path: string) => readFileSync(new URL(`../.grafd/${path}`, import.meta.url), 'utf8');

  // Unfolding both once drew Open App and Refresh Token, which are in no region, inside Auth.
  it('keeps Open App and Refresh Token out of Auth with two of its members unfolded', async () => {
    const doc = parseFlow(read('main.flow'));
    const model = buildModel(doc, null);
    model.sourceDoc = doc;
    model.sourcePath = 'main.flow';
    const layer = new ExpansionLayer({ onNeedsRender: () => {}, readExternalFile: async (path) => read(path) });
    const nodeNamed = (name: string) => model.nodes.find((node) => node.name === name)!;
    layer.restoreOpen(['Load Dashboard', 'Submit Credentials'].map((name) => nodeNamed(name).id!));
    layer.layout(model, performance.now());
    await Promise.all(['Load Dashboard', 'Submit Credentials'].map((name) => {
      const path = resolvedExpandPath(getProp(nodeNamed(name), 'expand'), 'main.flow');
      return path ? layer.ensureDocument(path) : null;
    }));
    layer.layout(model, performance.now());
    expect(model.display!.expansions.size).toBe(2);
    const auth = regionRectOf(model, model.contexts.find((context) => context.block.name === 'Auth')!)!;
    for (const name of ['Open App', 'Refresh Token']) expect(rectsIntersect(auth, displayRectOf(model, nodeNamed(name)))).toBe(false);
  });
});

describe('a drawing beside something unfolded', () => {
  it('is stored where it will be shown again', () => {
    fc.assert(fc.property(layout, area({ w: 160, h: 80 }), (described, dropped) => {
      const { model } = unfolded(described);
      const { warp } = model.display!;
      if (!warp) return;
      const offset = offsetOfDrawingShownAt(model, dropped);
      const layer = emptyCanvasLayer();
      layer.drawings = [{ id: 'dropped', kind: 'text', text: 'note', box: [dropped.x - offset.x, dropped.y - offset.y, dropped.w, dropped.h] }];
      const redrawn = unfoldedAgain(described, layer);
      const [shown] = shownDrawingsOf(redrawn).map(drawingBounds);
      expect(Math.hypot(shown.x - dropped.x, shown.y - dropped.y)).toBeLessThan(1);
    }), { numRuns: 500, examples: [[PULLED_SEVERAL_WAYS, { x: 90, y: 300, w: 149, h: 76 }]] });
  });

  const HOST = { x: 400, y: 300, w: 200, h: 88 };

  function noted(note: Rect, neighbour: Rect): { shown: Rect; neighbour: Rect; model: FlowModel } {
    const { model } = unfolded({ nodes: [{ rect: HOST, inside: 3 }, { rect: neighbour, inside: 0 }], regions: [], notes: [note], progress: 1 });
    return { shown: drawingBounds(shownDrawingsOf(model)[0]), neighbour: displayRectOf(model, model.nodes[1]), model };
  }

  it('keeps its place beside the node it annotates, even in the stretch of the frame', () => {
    const neighbour = { x: 420, y: 500, w: 160, h: 88 };
    const note = { x: 590, y: 520, w: 60, h: 30 };
    const { shown, neighbour: carried } = noted(note, neighbour);
    expect(carried.y).toBeGreaterThan(neighbour.y);
    expect(shown.x - carried.x).toBeCloseTo(note.x - neighbour.x, 6);
    expect(shown.y - carried.y).toBeCloseTo(note.y - neighbour.y, 6);
  });

  it('gives way to the frame when it sits beside the node that unfolds', () => {
    const note = { x: 610, y: 320, w: 60, h: 30 };
    const { shown, model } = noted(note, { x: 420, y: 900, w: 160, h: 88 });
    expect(rectsIntersect(shown, displayRectOf(model, model.nodes[0]))).toBe(false);
  });
});

// Dropped here a drawing once landed two units off: pulled by several nodes at once, the search for
// where to store it circled the place without meeting it.
const PULLED_SEVERAL_WAYS: Layout = {
  nodes: [
    { rect: { x: 450, y: 360, w: 124, h: 129 }, inside: 4 },
    { rect: { x: 90, y: 0, w: 248, h: 119 }, inside: 4 },
    { rect: { x: 450, y: 240, w: 127, h: 119 }, inside: 1 },
    { rect: { x: 630, y: 0, w: 211, h: 80 }, inside: 0 },
    { rect: { x: 0, y: 540, w: 177, h: 71 }, inside: 1 },
    { rect: { x: 360, y: 180, w: 170, h: 93 }, inside: 0 },
  ],
  regions: [{ area: null, members: [3, 5, 1, 6] }, { area: null, members: [6] }],
  notes: [],
  progress: 0.45,
};

function unfoldedAgain(described: Layout, layer: ReturnType<typeof emptyCanvasLayer>): FlowModel {
  const { model, layer: expansions, at } = unfolded({ ...described, notes: [] });
  dressModel(model, layer);
  expansions.layout(model, at);
  return model;
}

describe('SpaceWarp', () => {
  it('keeps a lone unfolded node where it is and shares its growth between the two sides', () => {
    const warp = new SpaceWarp([{ resting: { x: 100, y: 100, w: 200, h: 100 }, size: { w: 600, h: 300 } }]);
    expect(warp.toDisplay({ x: 200, y: 150 })).toEqual({ x: 200, y: 150 });
    expect(warp.toDisplay({ x: 0, y: 0 })).toEqual({ x: -200, y: -100 });
    expect(warp.toDisplay({ x: 400, y: 400 })).toEqual({ x: 600, y: 500 });
  });

  it('lets a frame above another share the width it makes room for', () => {
    const above = { resting: { x: 0, y: 0, w: 200, h: 100 }, size: { w: 600, h: 100 } };
    const below = { resting: { x: 0, y: 300, w: 200, h: 100 }, size: { w: 600, h: 100 } };
    expect(new SpaceWarp([above, below]).toDisplay({ x: 300, y: 0 })).toEqual(new SpaceWarp([above]).toDisplay({ x: 300, y: 0 }));
  });

  it('carries a node by its centre', () => {
    const warp = new SpaceWarp([{ resting: { x: 0, y: 0, w: 200, h: 100 }, size: { w: 400, h: 100 } }]);
    const rect = { x: 150, y: 300, w: 200, h: 88 };
    expect(rectCenter(warp.carried(rect))).toEqual(warp.toDisplay(rectCenter(rect)));
    expect(warp.restingPlaceOf(warp.carried(rect))).toEqual(rect);
  });
});
