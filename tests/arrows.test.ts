// Arrows end to end through the editor core: the arrow tool, a free arrow's end dots, and an edge's
// end dots — pinning the side an edge meets its node at. Moving an edge's end to another node is in
// edge-reconnection.test.ts. Judged on the files the workspace holds afterwards, and on the one undo step that
// puts each back.

import { afterEach, describe, expect, it } from 'vitest';
import { allNodes } from '../src/client/flow-doc.js';
import type { MenuItem } from '../src/client/context-menu.js';
import type { Point } from '../src/client/geometry.js';
import { arrowDrawingOf, type ArrowDrawing } from '../src/shared/canvas-arrow.js';
import { canvasLayerPathOf, parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { textDrawingOf } from '../src/shared/canvas-text.js';
import { parseFlow } from '../src/shared/flow-format.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const FLOW_PATH = 'main.flow';
const LAYER_PATH = canvasLayerPathOf(FLOW_PATH);
const EDGE_KEY = 'a-1 -> #b-1 : "go"';

// A and B side by side, joined by a labelled edge; C below them, joined to nothing.
const FLOW = `---
name: Arrows
---

A
  id: a-1
  pos: 0, 0, 200, 88
  -> B : "go"

B
  id: b-1
  pos: 800, 0, 200, 88

C
  id: c-1
  pos: 400, 400, 200, 88
`;

const A_CENTER = { x: 100, y: 44 };
const C_CENTER = { x: 500, y: 444 };
const ON_THE_EDGE = { x: 300, y: 44 };
const EMPTY = { x: 300, y: 700 };

afterEach(() => disposeHeadlessEditor());

async function openEditor(): Promise<HeadlessEditor> {
  return createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
}

function edgesOfA(editor: HeadlessEditor): string[] {
  const nodeA = allNodes(parseFlow(editor.workspace.file(FLOW_PATH)!)).find((node) => node.name === 'A')!;
  return nodeA.edges.map((spec) => spec.target);
}

function arrowsIn(editor: HeadlessEditor): ArrowDrawing[] {
  return parseCanvasLayer(editor.workspace.file(LAYER_PATH)).drawings.flatMap((drawing) => arrowDrawingOf(drawing) ?? []);
}

function endDots(editor: HeadlessEditor, kind: 'edge-end-handle' | 'arrow-end-handle'): Point[] {
  return editor.core.view.affordances().filter((affordance) => affordance.kind === kind).map((affordance) => affordance.point);
}

function pathBetween(from: Point, to: Point): Point[] {
  const steps = 6;
  return Array.from({ length: steps + 1 }, (_, step) => ({
    x: from.x + ((to.x - from.x) * step) / steps,
    y: from.y + ((to.y - from.y) * step) / steps,
  }));
}

async function undo(editor: HeadlessEditor): Promise<void> {
  editor.core.runCommand('undo');
  await editor.settle();
}

async function selectTheEdge(editor: HeadlessEditor): Promise<[Point, Point]> {
  await editor.click(ON_THE_EDGE);
  const [start, end] = endDots(editor, 'edge-end-handle');
  return [start, end];
}

describe("an edge's end dots", () => {
  it('show at both ends of a lone selected edge, where it leaves and meets its nodes', async () => {
    const editor = await openEditor();
    const [start, end] = await selectTheEdge(editor);
    expect(start.x).toBeCloseTo(200, 6);
    expect(start.y).toBeCloseTo(44, 6);
    expect(end.x).toBeCloseTo(800, 6);
    expect(editor.core.view.pressTargetKindAt(start)).toBe('edge-end-handle');
  });

  it('pin the angle an end meets its node at, writing only the layer, in one undo step', async () => {
    const editor = await openEditor();
    const flowBefore = editor.workspace.file(FLOW_PATH);
    const [start] = await selectTheEdge(editor);
    await editor.drag(pathBetween(start, { x: 102, y: 80 }));
    expect(parseCanvasLayer(editor.workspace.file(LAYER_PATH)).edges[EDGE_KEY]).toEqual({ startAngle: 180 });
    expect(editor.workspace.file(FLOW_PATH)).toBe(flowBefore);
    const [pinnedStart] = endDots(editor, 'edge-end-handle');
    expect(pinnedStart.x).toBeCloseTo(100, 6);
    expect(pinnedStart.y).toBeCloseTo(88, 6);

    await undo(editor);
    expect(editor.workspace.file(LAYER_PATH)).toBeNull();
  });

  it('change nothing when dropped on empty canvas: the edge snaps back, label and all', async () => {
    const editor = await openEditor();
    const before = editor.workspace.snapshot();
    const [, end] = await selectTheEdge(editor);
    await editor.drag(pathBetween(end, EMPTY));
    expect(editor.workspace.snapshot()).toEqual(before);
    expect(editor.core.session.undoDepth).toBe(0);
    expect(editor.core.view.edgeGeometryOf(editor.core.view.model.edges[0])).toBeDefined();
    expect(endDots(editor, 'edge-end-handle')).toHaveLength(2);
  });

  it('write nothing when the edge was removed on disk mid-drag', async () => {
    const editor = await openEditor();
    const [, end] = await selectTheEdge(editor);
    const [first, ...rest] = pathBetween(end, C_CENTER);
    editor.press(first);
    editor.moveTo(rest[0]);
    const withoutTheEdge = FLOW.replace('  -> B : "go"\n', '');
    editor.workspace.writeExternally(FLOW_PATH, withoutTheEdge);
    for (const point of rest.slice(1)) editor.moveTo(point);
    editor.release(C_CENTER);
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toBe(withoutTheEdge);
    expect(arrowsIn(editor)).toEqual([]);
  });
});

describe("the edge menu's free arrow entry", () => {
  function arrowEntryOf(menu: MenuItem[]): { label: string; onSelect: () => void } {
    const entry = menu.find((item) => 'label' in item && item.label.startsWith('Turn into a free arrow'));
    return entry as { label: string; onSelect: () => void };
  }

  async function arrowEntryIn(editor: HeadlessEditor): Promise<{ label: string; onSelect: () => void }> {
    await editor.rightClick(ON_THE_EDGE);
    return arrowEntryOf(editor.menus[editor.menus.length - 1]);
  }

  it('leaves an arrow where the edge ran, in one undo step, and says the label goes', async () => {
    const editor = await openEditor();
    const entry = await arrowEntryIn(editor);
    expect(entry.label).toBe('Turn into a free arrow (loses its label)');
    entry.onSelect();
    await editor.settle();

    expect(edgesOfA(editor)).toEqual([]);
    const [arrow] = arrowsIn(editor);
    expect(arrow.points).toEqual([{ x: 200, y: 44 }, { x: 800, y: 44 }]);
    expect(arrow.endHead).toBe('arrow');
    const layer = parseCanvasLayer(editor.workspace.file(LAYER_PATH));
    expect(layer.drawings.flatMap((drawing) => textDrawingOf(drawing) ?? [])).toEqual([]);
    expect(editor.core.view.selected.drawings().map((drawing) => drawing.id)).toEqual([arrow.id]);
    expect(endDots(editor, 'arrow-end-handle')).toHaveLength(2);
    expect(editor.core.session.undoDepth).toBe(1);

    await undo(editor);
    expect(edgesOfA(editor)).toEqual(['B']);
    expect(arrowsIn(editor)).toEqual([]);
  });

  it('keeps an error edge red, and promises no loss where there is none', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW.replace('  -> B : "go"', '  on_error: -> B') }, { open: FLOW_PATH });
    const entry = await arrowEntryIn(editor);
    expect(entry.label).toBe('Turn into a free arrow');
    entry.onSelect();
    await editor.settle();
    expect(arrowsIn(editor).map((arrow) => [arrow.color, arrow.line])).toEqual([['red', 'dashed']]);
  });

  it('names the data fields among what is lost', async () => {
    const withData = FLOW.replace('  -> B : "go"', '  -> B : "go"\n    data:\n      id: string');
    const editor = await createHeadlessEditor({ [FLOW_PATH]: withData }, { open: FLOW_PATH });
    expect((await arrowEntryIn(editor)).label).toBe('Turn into a free arrow (loses its label and data fields)');
  });
});

describe('the arrow tool', () => {
  it('draws a free arrow between two points of empty canvas, leaving the .flow alone', async () => {
    const editor = await openEditor();
    const flowBefore = editor.workspace.file(FLOW_PATH);
    editor.setTool('arrow');
    await editor.drag(pathBetween({ x: 300, y: 600 }, { x: 600, y: 700 }));
    const [arrow] = arrowsIn(editor);
    expect(arrow.points).toEqual([{ x: 300, y: 600 }, { x: 600, y: 700 }]);
    expect(editor.workspace.file(FLOW_PATH)).toBe(flowBefore);
  });

  it('adds an edge to the .flow when dragged from one node onto another', async () => {
    const editor = await openEditor();
    editor.setTool('arrow');
    await editor.drag(pathBetween(A_CENTER, C_CENTER));
    expect(edgesOfA(editor)).toEqual(['B', 'C']);
    expect(arrowsIn(editor)).toEqual([]);
  });

  it('draws a free arrow from a node let go on empty canvas', async () => {
    const editor = await openEditor();
    editor.setTool('arrow');
    await editor.drag(pathBetween(A_CENTER, EMPTY));
    expect(edgesOfA(editor)).toEqual(['B']);
    expect(arrowsIn(editor).map((arrow) => arrow.points)).toEqual([[A_CENTER, EMPTY]]);
  });

  it('adds an edge from a node to itself once the drag has left it and come back', async () => {
    const editor = await openEditor();
    editor.setTool('arrow');
    await editor.drag([...pathBetween(A_CENTER, { x: 100, y: 300 }), ...pathBetween({ x: 100, y: 300 }, { x: 140, y: 44 })]);
    expect(edgesOfA(editor)).toEqual(['B', 'A']);
    expect(arrowsIn(editor)).toEqual([]);
  });

  it('draws a free arrow for a drag that never left its node', async () => {
    const editor = await openEditor();
    editor.setTool('arrow');
    await editor.drag(pathBetween(A_CENTER, { x: 160, y: 60 }));
    expect(edgesOfA(editor)).toEqual(['B']);
    expect(arrowsIn(editor)).toHaveLength(1);
  });

  it('makes no node and opens no editor on a double-click', async () => {
    const editor = await openEditor();
    const before = editor.workspace.snapshot();
    editor.setTool('arrow');
    await editor.doubleClick(EMPTY);
    await editor.doubleClick(ON_THE_EDGE);
    expect(editor.workspace.snapshot()).toEqual(before);
    expect(editor.core.view.selected.edges()).toEqual([]);
  });

  it('draws nothing for a drag that comes back to where it began', async () => {
    const editor = await openEditor();
    const before = editor.workspace.snapshot();
    editor.setTool('arrow');
    await editor.drag([...pathBetween(EMPTY, { x: 400, y: 700 }), ...pathBetween({ x: 400, y: 700 }, EMPTY)]);
    expect(editor.workspace.snapshot()).toEqual(before);
  });
});

describe("a free arrow's end dots", () => {
  it('move the dragged end anywhere and leave the other where it was', async () => {
    const editor = await openEditor();
    editor.setTool('arrow');
    await editor.drag(pathBetween({ x: 300, y: 600 }, { x: 600, y: 700 }));
    editor.setTool('select');
    await editor.click({ x: 450, y: 650 });
    const [, end] = endDots(editor, 'arrow-end-handle');
    expect(end).toEqual({ x: 600, y: 700 });
    await editor.drag(pathBetween(end, { x: 640, y: 520 }));
    expect(arrowsIn(editor)[0].points).toEqual([{ x: 300, y: 600 }, { x: 640, y: 520 }]);
  });
});
