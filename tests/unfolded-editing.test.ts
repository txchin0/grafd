// Editing beside an unfolded subgraph. The canvas shows everything around the frame carried aside,
// so each gesture has to turn what the hand did on screen into the place in the file that is shown
// there — while an arrow key, which has no place on screen, moves by exact steps of the file.

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { drawingBounds } from '../src/shared/canvas-drawings.js';
import { parseCanvasLayer, serializeCanvasLayer } from '../src/shared/canvas-layer.js';
import { getProp, parseFlow, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { allContextBlocks, allNodes, declarationOf, displayRectOf, layoutRegionRectOf, reconnectEdge, regionRectOf } from '../src/client/flow-doc.js';
import { distanceBetween, rectCenter, type Point } from '../src/client/geometry.js';
import { rectContainsRect, regionRectFrom } from '../src/shared/rect-math.js';
import { layOutStretched } from '../src/client/canvas/stretched-layout.js';
import type { CanvasGesture } from '../src/client/canvas/gestures/gesture.js';
import { shownDrawingIn } from '../src/client/canvas/drawing-displacement.js';
import { NUDGES } from '../src/client/editor-commands.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const FLOW = `---
name: Beside
---

context: Area
  pos: 0, 560, 200, 200

Host
  id: host
  pos: 400, 300, 200, 88
  expand: Inside

Beside
  id: beside
  pos: 720, 300, 200, 88

Below
  id: below
  pos: 440, 520, 200, 88

graph: Inside
  One
    id: one
    pos: 0, 0, 200, 88

  Two
    id: two
    pos: 280, 0, 200, 88

  Three
    id: three
    pos: 560, 200, 200, 88
`;
const LAYER = serializeCanvasLayer(parseCanvasLayer(JSON.stringify({
  format: 'grafd-canvas/1',
  drawings: [
    { id: 'note', kind: 'text', text: 'note', box: [960, 700, 60, 25] },
    { id: 'inner-note', kind: 'text', graph: 'Inside', text: 'note', box: [0, 200, 60, 25] },
  ],
})))!;
// One step of the grid spans up to this much where the picture is stretched the most.
const STRETCHED_STEP = 24;

let editor: HeadlessEditor;

async function openUnfolded(flow = FLOW): Promise<void> {
  editor = await createHeadlessEditor({ 'main.flow': flow, 'main.flow.canvas.json': LAYER }, { open: 'main.flow' });
  editor.core.toggleInlineExpansion(live('host'));
  await editor.settle();
}

afterEach(() => disposeHeadlessEditor());

function live(id: string): FlowNode {
  return editor.core.findNode(id)!;
}

function onDisk(id: string): Rect {
  return allNodes(parseFlow(editor.workspace.file('main.flow')!)).find((node) => node.id === id)!.pos!;
}

function boxOnDisk(id: string): number[] {
  return parseCanvasLayer(editor.workspace.file('main.flow.canvas.json')).drawings.find((drawing) => drawing.id === id)!.box as number[];
}

function shownNote(): Rect {
  return drawingBounds(shownDrawingIn(editor.core.view.model, 'note')!);
}

function moved(point: Point, by: Point): Point {
  return { x: point.x + by.x, y: point.y + by.y };
}

async function dragBy(from: Point, by: Point): Promise<void> {
  await editor.drag([from, moved(from, { x: by.x / 2, y: by.y / 2 }), moved(from, by)]);
}

describe('beside an unfolded subgraph', () => {
  it.each([{ x: -260, y: 260 }, { x: -480, y: 300 }, { x: 40, y: -30 }])('a node dragged by %o stays under the pointer', async (by) => {
    await openUnfolded();
    const start = rectCenter(editor.core.view.rect(live('beside')));
    await dragBy(start, by);
    const end = rectCenter(editor.core.view.rect(live('beside')));
    expect(Math.abs(end.x - start.x - by.x)).toBeLessThanOrEqual(STRETCHED_STEP);
    expect(Math.abs(end.y - start.y - by.y)).toBeLessThanOrEqual(STRETCHED_STEP);
  });

  it.each([{ x: -500, y: 20 }, { x: -100, y: -300 }, { x: 60, y: 40 }])('a note dragged by %o lands under the pointer', async (by) => {
    await openUnfolded();
    const start = shownNote();
    await dragBy(rectCenter(start), by);
    const end = shownNote();
    expect(end.x - start.x).toBeCloseTo(by.x, 0);
    expect(end.y - start.y).toBeCloseTo(by.y, 0);
  });

  it('a region resized by a corner has that corner under the pointer, and only that corner moved', async () => {
    await openUnfolded();
    const { view } = editor.core;
    const frame = () => regionRectOf(view.model, view.model.contexts[0])!;
    const before = frame();
    await editor.click({ x: before.x + before.w / 2, y: before.y });
    const corner = { x: before.x + before.w, y: before.y + before.h };
    const by = { x: 500, y: 90 };
    await dragBy(corner, by);
    const after = frame();
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    expect(Math.abs(after.x + after.w - corner.x - by.x)).toBeLessThanOrEqual(STRETCHED_STEP);
    expect(Math.abs(after.y + after.h - corner.y - by.y)).toBeLessThanOrEqual(STRETCHED_STEP);
    const [area] = allContextBlocks(parseFlow(editor.workspace.file('main.flow')!));
    expect([area.pos!.x, area.pos!.y]).toEqual([0, 560]);
  });

  it('a new node is made where it was asked for', async () => {
    await openUnfolded();
    const spot = { x: 380, y: 900 };
    await editor.rightClick(spot);
    await editor.chooseMenuItem('Add node here');
    const made = editor.core.view.model.nodes.find((node) => !['host', 'beside', 'below'].includes(node.id!))!;
    const shown = rectCenter(displayRectOf(editor.core.view.model, made));
    expect(Math.abs(shown.x - spot.x)).toBeLessThanOrEqual(STRETCHED_STEP);
    expect(Math.abs(shown.y - spot.y)).toBeLessThanOrEqual(STRETCHED_STEP);
  });
});

// Two frames unfolded, a drawn region whose borders both of them stretch, and one sized by its member.
const CROWDED = `---
name: Crowded
---

context: Drawn
  pos: 80, 80, 480, 400
  nodes:
    - Left

context: Derived
  nodes:
    - Loose

Left
  id: left
  pos: 200, 200, 200, 88
  expand: Inside

Right
  id: right
  pos: 760, 360, 200, 88
  expand: Inside

Loose
  id: loose
  pos: 480, 720, 160, 80

Free
  id: free
  pos: 1200, 120, 180, 64

graph: Inside
  One
    id: one
    pos: 0, 0, 200, 88

  Two
    id: two
    pos: 400, 240, 200, 88
`;

describe('a long drag across several unfolded frames', () => {
  const place = fc.record({ x: fc.integer({ min: -900, max: 1900 }), y: fc.integer({ min: -600, max: 1300 }) });

  // How near the pointer the best place on the whole grid would show the node, trying every one
  // within reach of where it was put.
  function nearestMiss(id: string, mark: Point, miss: number, original: { frames: Map<string, Rect>; drawn: Map<string, Rect | null> }): number {
    const { model } = editor.core.view;
    const dragged = live(id);
    const sizes = new Map([...model.display!.expansions].map(([host, { frame }]) => [host, { w: frame.w, h: frame.h }]));
    const reach = Math.ceil(miss / 8 + 2) * 8;
    let nearest = miss;
    for (let dx = -reach; dx <= reach; dx += 8) {
      for (let dy = -reach; dy <= reach; dy += 8) {
        const nodes = new Map(model.nodes.map((node) => [node, node === dragged ? { ...node.pos!, x: node.pos!.x + dx, y: node.pos!.y + dy } : node.pos!]));
        const regions = model.contexts.flatMap(({ block }) => {
          const frameBefore = original.frames.get(block.name)!;
          const members = model.nodes.filter((node) => (node === dragged ? rectContainsRect(frameBefore, nodes.get(node)!) : block.members.includes(node.name)));
          const drawn = original.drawn.get(block.name) ?? (members.length === 0 ? frameBefore : null);
          return [{ block, members, frame: regionRectFrom(drawn, members.map((member) => nodes.get(member)!))! }];
        });
        nearest = Math.min(nearest, distanceBetween(rectCenter(layOutStretched({ nodes, frames: sizes, regions }).rects.get(dragged)!), mark));
      }
    }
    return nearest;
  }

  it('shows the node as near the pointer as it could be at every point, and leaves it there on release', async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom('left', 'right', 'loose', 'free'), fc.array(place, { minLength: 1, maxLength: 5 }), async (id, stops) => {
      editor = await createHeadlessEditor({ 'main.flow': CROWDED }, { open: 'main.flow' });
      try {
        for (const host of ['left', 'right']) editor.core.toggleInlineExpansion(live(host));
        await editor.settle();
        const { view } = editor.core;
        const original = {
          frames: new Map(view.model.contexts.map((context) => [context.block.name, layoutRegionRectOf(context)!])),
          drawn: new Map(view.model.contexts.map(({ block }) => [block.name, block.pos ? { ...block.pos } : null])),
        };
        const centre = rectCenter(view.rect(live(id)));
        // A frame is taken hold of by its header; what is inside it is a thing of its own.
        const grip = { x: centre.x, y: view.rect(live(id)).y + 8 };
        expect(view.pressTargetKindAt(grip)).toBe('node');
        editor.press(grip);
        for (const stop of stops) {
          editor.moveTo(stop);
          view.refreshDisplayGeometry();
          const mark = moved(centre, { x: stop.x - grip.x, y: stop.y - grip.y });
          const miss = distanceBetween(rectCenter(view.rect(live(id))), mark);
          expect(miss - nearestMiss(id, mark, miss, original)).toBeLessThan(1);
        }
        const held = { ...view.rect(live(id)) };
        editor.release(stops[stops.length - 1]);
        await editor.settle();
        const dropped = view.rect(live(id));
        expect(dropped.x).toBeCloseTo(held.x, 6);
        expect(dropped.y).toBeCloseTo(held.y, 6);
      } finally {
        disposeHeadlessEditor();
      }
    }), { numRuns: 60 });
  }, 60_000);

  it('shows a note carried with a node where it will be once both are let go', async () => {
    for (const by of [{ x: -300, y: 40 }, { x: 160, y: -260 }, { x: -520, y: 330 }]) {
      await openUnfolded();
      const { view } = editor.core;
      view.setSelection([live('below')], [], [{ path: 'main.flow', scope: null, id: 'note' }]);
      await editor.settle();
      const grip = rectCenter(view.rect(live('below')));
      editor.press(grip);
      for (const share of [0.5, 1]) editor.moveTo(moved(grip, { x: by.x * share, y: by.y * share }));
      view.refreshDisplayGeometry();
      const carried = [...(view as unknown as { gesture: CanvasGesture }).gesture.drawingTransforms!().values()][0];
      const held = moved(shownNote(), carried);
      editor.release(moved(grip, by));
      await editor.settle();
      const dropped = shownNote();
      expect(dropped.x).toBeCloseTo(held.x, 1);
      expect(dropped.y).toBeCloseTo(held.y, 1);
      disposeHeadlessEditor();
    }
  });

  it('writes nothing when it comes back to where it began', async () => {
    editor = await createHeadlessEditor({ 'main.flow': CROWDED }, { open: 'main.flow' });
    for (const host of ['left', 'right']) editor.core.toggleInlineExpansion(live(host));
    await editor.settle();
    for (const id of ['left', 'right', 'loose']) {
      const before = editor.workspace.file('main.flow');
      const rect = editor.core.view.rect(live(id));
      const grip = { x: rect.x + rect.w / 2, y: rect.y + 8 };
      await editor.drag([grip, { x: 0, y: 0 }, { x: 1500, y: 900 }, grip]);
      expect(editor.workspace.file('main.flow')).toBe(before);
    }
  });
});

describe('an arrow key beside or inside an unfolded subgraph', () => {
  const step = { x: NUDGES['nudge-right'].x + NUDGES['nudge-far-left'].x, y: NUDGES['nudge-down'].y };

  async function nudge(): Promise<void> {
    for (const command of ['nudge-right', 'nudge-down', 'nudge-far-left'] as const) editor.core.runCommand(command);
    await editor.settle();
  }

  it.each(['below', 'beside', 'host', 'two'])('moves node %s by exact steps of its file', async (id) => {
    await openUnfolded();
    const before = onDisk(id);
    editor.core.view.select(live(id));
    await nudge();
    expect(onDisk(id)).toEqual({ ...before, x: before.x + step.x, y: before.y + step.y });
  });

  it('moves a drawing by exact steps too, alone or with a node', async () => {
    await openUnfolded();
    const { view } = editor.core;
    const note = { path: 'main.flow', scope: null, id: 'note' };
    view.setSelection([], [], [note]);
    await editor.settle();
    await nudge();
    expect(boxOnDisk('note').slice(0, 2)).toEqual([960 + step.x, 700 + step.y]);
    view.setSelection([live('below')], [], [note]);
    await editor.settle();
    await nudge();
    expect(boxOnDisk('note').slice(0, 2)).toEqual([960 + 2 * step.x, 700 + 2 * step.y]);
    expect(onDisk('below')).toMatchObject({ x: 440 + step.x, y: 520 + step.y });
  });
});

describe('an edit that says nothing new on a node', () => {
  const LONG = 'Asks the bank to confirm the card, waits for its answer, and retries twice before giving up';
  const CRAMPED = FLOW
    .replace('  pos: 720, 300, 200, 88\n', `  pos: 720, 300, 120, 64\n  description: "${LONG}"\n  expand: Nowhere\n  -> Below\n`);

  it('leaves the size it was given: moved by a key, reconnected, or its missing subgraph made', async () => {
    await openUnfolded(CRAMPED);
    editor.core.view.select(live('beside'));
    editor.core.runCommand('nudge-right');
    await editor.settle();
    const [edge] = editor.core.view.model.edges.filter((candidate) => candidate.from.id === 'beside');
    editor.core.applyEdit(edge.from, () => reconnectEdge(edge, { ...declarationOf(edge), targetName: 'Host' }), { commit: 'now' });
    await editor.settle();
    await editor.rightClick(rectCenter(editor.core.view.rect(live('beside'))));
    await editor.chooseMenuItem('Create subgraph Nowhere');
    expect(editor.workspace.file('main.flow')).toContain('graph: Nowhere');
    expect(onDisk('beside')).toMatchObject({ w: 120, h: 64 });
    expect(getProp(live('beside'), 'description')).toContain('retries twice');
  });
});
