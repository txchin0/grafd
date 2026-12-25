// Dragging an edge's end onto another node joins it there: which edge the .flow then declares, that
// nothing else of the edge changes — its label, data, look and place in the file — that it is one
// undo step, and that what the format cannot say is refused out loud. Self-loops, drawn by dragging
// from a node's port out and back, are here too: both are edges ending where the pointer lets go.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { allNodes, type ModelEdge } from '../src/client/flow-doc.js';
import { rectCenter, type Point } from '../src/client/geometry.js';
import type { EdgeEnd } from '../src/shared/canvas-edge-style.js';
import { canvasLayerPathOf, parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { parseFlow, serializeEdgeExpression, type FlowNode } from '../src/shared/flow-format.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const FLOW_PATH = 'main.flow';
const LAYER_PATH = canvasLayerPathOf(FLOW_PATH);

const FLOW = `---
name: Reconnecting
---

A
  id: a-1
  pos: 0, 0, 200, 88
  -> D
  -> B : "go"
    data:
      order: string
  -> C : "else"
  on_error: -> B : "broken"

B
  id: b-1
  pos: 800, 0, 200, 88

C
  id: c-1
  pos: 800, 400, 200, 88
  on_error: -> D

D
  id: d-1
  pos: 0, 400, 200, 88
  -> Nowhere
`;
const GO_LOOK = { color: 'red', line: 'dotted', startHead: 'dot', startAngle: 0, endAngle: 270 };

// Two subgraph hosts side by side with a plain node between them, each unfolded by the tests that
// look inside; Far expands a file of its own.
const FRAMED_FLOW = `---
name: Framed
---

Host
  id: host-1
  pos: 0, 0, 200, 88
  expand: Inside
  {Two} -> Plain : "out"

Plain
  id: plain-1
  pos: 900, 0, 200, 88
  -> Host : "in"

Far
  id: far-1
  pos: 1800, 0, 200, 88
  expand: [Far](far.flow)

graph: Inside
  One
    id: one-1
    pos: 0, 0, 160, 72
    -> Two : "within"

  Two
    id: two-1
    pos: 320, 0, 160, 72
`;
const FAR_FLOW = `---
name: Far
---

Left
  id: left-1
  pos: 0, 0, 160, 72
  -> Right : "over there"

Right
  id: right-1
  pos: 320, 0, 160, 72
`;

afterEach(() => disposeHeadlessEditor());

function openPlain(edges: Record<string, unknown> = {}): Promise<HeadlessEditor> {
  return createHeadlessEditor({ [FLOW_PATH]: FLOW, [LAYER_PATH]: JSON.stringify({ format: 'grafd-canvas/1', edges }) }, { open: FLOW_PATH });
}

async function openFramed(hostIds: string[], edges: Record<string, unknown> = {}, farEdges: Record<string, unknown> = {}): Promise<HeadlessEditor> {
  const editor = await createHeadlessEditor({
    [FLOW_PATH]: FRAMED_FLOW,
    'far.flow': FAR_FLOW,
    [LAYER_PATH]: JSON.stringify({ format: 'grafd-canvas/1', edges }),
    [canvasLayerPathOf('far.flow')]: JSON.stringify({ format: 'grafd-canvas/1', edges: farEdges }),
  }, { open: FLOW_PATH });
  for (const id of hostIds) {
    editor.core.toggleInlineExpansion(nodeWithId(editor, id));
    await editor.settle();
  }
  return editor;
}

function nodeWithId(editor: HeadlessEditor, id: string): FlowNode {
  return editor.core.findNode(id)!;
}

function edgeSaying(editor: HeadlessEditor, label: string): ModelEdge {
  return editor.core.findEdgeWhere((edge) => edge.spec.label === label)!;
}

function edgesIn(editor: HeadlessEditor, nodeId: string, path = FLOW_PATH): string[] {
  const node = allNodes(parseFlow(editor.workspace.file(path)!)).find((candidate) => candidate.id === nodeId)!;
  return node.edges.map((spec) => serializeEdgeExpression(spec));
}

function propertyIn(editor: HeadlessEditor, nodeId: string, key: string): string | undefined {
  const node = allNodes(parseFlow(editor.workspace.file(FLOW_PATH)!)).find((candidate) => candidate.id === nodeId)!;
  return node.props.find((prop) => prop.key === key)?.value;
}

function layerEdges(editor: HeadlessEditor, path = LAYER_PATH): Record<string, unknown> {
  return parseCanvasLayer(editor.workspace.file(path)).edges;
}

function centerOf(editor: HeadlessEditor, nodeId: string): Point {
  return rectCenter(editor.core.view.rect(nodeWithId(editor, nodeId)));
}

function endDot(editor: HeadlessEditor, edge: ModelEdge, end: EdgeEnd): Point {
  editor.core.view.selectEdge(edge);
  const dots = editor.core.view.affordances().filter((affordance) => affordance.kind === 'edge-end-handle');
  return dots[end === 'start' ? 0 : 1].point;
}

function pathThrough(...stops: Point[]): Point[] {
  const steps = 5;
  return stops.slice(1).flatMap((to, index) => {
    const from = stops[index];
    return Array.from({ length: steps + 1 }, (_, step) => ({
      x: from.x + ((to.x - from.x) * step) / steps,
      y: from.y + ((to.y - from.y) * step) / steps,
    }));
  });
}

async function dragEnd(editor: HeadlessEditor, edge: ModelEdge, end: EdgeEnd, to: Point): Promise<void> {
  await editor.drag(pathThrough(endDot(editor, edge, end), to));
}

describe("an edge's target end dropped on another node", () => {
  it('moves there with its label, data and place among its node\'s edges', async () => {
    const editor = await openPlain();
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', centerOf(editor, 'd-1'));
    expect(edgesIn(editor, 'a-1')).toEqual(['-> D', '-> D : "go"', '-> C : "else"']);
    const moved = allNodes(parseFlow(editor.workspace.file(FLOW_PATH)!))[0].edges[1];
    expect(moved.data).toEqual([{ key: 'order', type: 'string' }]);
  });

  it('keeps its look but for the pin of the end that moved, from the moment it is dropped', async () => {
    const editor = await openPlain({ 'a-1 -> #b-1 : "go"': GO_LOOK });
    const from = endDot(editor, edgeSaying(editor, 'go'), 'end');
    const path = pathThrough(from, centerOf(editor, 'd-1'));
    editor.press(path[0]);
    for (const point of path) editor.moveTo(point);
    editor.release(path[path.length - 1]);
    const { endAngle: _released, ...kept } = GO_LOOK;
    expect(editor.core.edgeStyleOf(edgeSaying(editor, 'go'))).toMatchObject({ ...kept, endAngle: null });
    await editor.settle();
    expect(layerEdges(editor)).toEqual({ 'a-1 -> #d-1 : "go"': kept });
  });

  it('lights up the node it would join while it is over it, and nothing over empty canvas', async () => {
    const editor = await openPlain();
    const outlined = vi.spyOn(editor.canvas.getContext('2d')!, 'strokeRect');
    const isOutlined = (nodeId: string) => {
      const { x, y, w, h } = editor.core.view.rect(nodeWithId(editor, nodeId));
      return outlined.mock.calls.some(([left, top, width, height]) =>
        left < x && left > x - 10 && top < y && top > y - 10 && width > w && height > h && width < w + 20);
    };
    const path = pathThrough(endDot(editor, edgeSaying(editor, 'go'), 'end'), centerOf(editor, 'd-1'));
    editor.press(path[0]);
    for (const point of path) editor.moveTo(point);
    outlined.mockClear();
    await editor.settle();
    expect(isOutlined('d-1')).toBe(true);
    editor.moveTo({ x: 400, y: 700 });
    outlined.mockClear();
    await editor.settle();
    expect(isOutlined('d-1')).toBe(false);
    editor.release({ x: 400, y: 700 });
  });

  it('is one undo step, the edge selected after it', async () => {
    const editor = await openPlain({ 'a-1 -> #b-1 : "go"': GO_LOOK });
    const before = editor.workspace.snapshot();
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', centerOf(editor, 'd-1'));
    expect(editor.core.view.selected.edges().map((edge) => edge.spec.label)).toEqual(['go']);
    expect(editor.core.session.undoDepth).toBe(1);
    editor.core.undo();
    await editor.settle();
    expect(parseFlow(editor.workspace.file(FLOW_PATH)!)).toEqual(parseFlow(before.get(FLOW_PATH)!));
    expect(layerEdges(editor)).toEqual({ 'a-1 -> #b-1 : "go"': GO_LOOK });
  });

  it('points at a name nothing has yet, without making the node', async () => {
    const editor = await openPlain();
    const [ghost] = editor.core.view.model.ghosts;
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', rectCenter(ghost.pos));
    expect(edgesIn(editor, 'a-1')).toContain('-> Nowhere : "go"');
    expect(editor.core.view.model.nodes).toHaveLength(4);
  });

  it('becomes a loop on its own source, keeping no bend or pin a loop would not show', async () => {
    const editor = await openPlain({ 'a-1 -> #b-1 : "go"': { ...GO_LOOK, bend: [0.5, 0.4] } });
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', centerOf(editor, 'a-1'));
    expect(edgesIn(editor, 'a-1')).toContain('-> A : "go"');
    expect(layerEdges(editor)).toEqual({ 'a-1 -> #a-1 : "go"': { color: 'red', line: 'dotted', startHead: 'dot' } });
  });
});

describe("an edge's source end dropped on another node", () => {
  it('moves the edge to that node, look, label and data with it', async () => {
    const editor = await openPlain({ 'a-1 -> #b-1 : "go"': GO_LOOK });
    await dragEnd(editor, edgeSaying(editor, 'go'), 'start', centerOf(editor, 'd-1'));
    expect(edgesIn(editor, 'a-1')).toEqual(['-> D', '-> C : "else"']);
    expect(edgesIn(editor, 'd-1')).toEqual(['-> Nowhere', '-> B : "go"']);
    const { startAngle: _released, ...kept } = GO_LOOK;
    expect(layerEdges(editor)).toEqual({ 'd-1 -> #b-1 : "go"': kept });
  });

  it('is refused on a node that is not in the graph yet, which has nowhere to declare it', async () => {
    const editor = await openPlain();
    const notice = vi.spyOn(editor.core.view, 'flashNotice');
    const before = editor.workspace.snapshot();
    await dragEnd(editor, edgeSaying(editor, 'go'), 'start', rectCenter(editor.core.view.model.ghosts[0].pos));
    expect(editor.workspace.snapshot()).toEqual(before);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('Nowhere is not in the graph yet'));
  });
});

describe('an edge that is already there', () => {
  it('is not drawn a second time: the drop is refused out loud', async () => {
    const twin = FLOW.replace('  -> C : "else"', '  -> C : "go"\n    data:\n      order: string');
    const editor = await createHeadlessEditor({ [FLOW_PATH]: twin }, { open: FLOW_PATH });
    const notice = vi.spyOn(editor.core.view, 'flashNotice');
    const before = editor.workspace.snapshot();
    await dragEnd(editor, editor.core.findEdgeWhere((edge) => edge.spec.target === 'B' && edge.kind === 'flow')!, 'end', centerOf(editor, 'c-1'));
    expect(editor.workspace.snapshot()).toEqual(before);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('already an edge just like this one'));
  });
});

describe("an error edge's end", () => {
  const ERROR_LOOK = { color: 'purple', line: 'solid' };

  it('retargets the on_error it is, keeping its message', async () => {
    const editor = await openPlain({ 'a-1 on_error': ERROR_LOOK });
    await dragEnd(editor, edgeSaying(editor, 'broken'), 'end', centerOf(editor, 'd-1'));
    expect(propertyIn(editor, 'a-1', 'on_error')).toBe('-> D : "broken"');
    expect(layerEdges(editor)).toEqual({ 'a-1 on_error': ERROR_LOOK });
  });

  it('moves to another node with its look', async () => {
    const editor = await openPlain({ 'a-1 on_error': ERROR_LOOK });
    await dragEnd(editor, edgeSaying(editor, 'broken'), 'start', centerOf(editor, 'd-1'));
    expect(propertyIn(editor, 'a-1', 'on_error')).toBeUndefined();
    expect(propertyIn(editor, 'd-1', 'on_error')).toBe('-> B : "broken"');
    expect(layerEdges(editor)).toEqual({ 'd-1 on_error': ERROR_LOOK });
    expect(editor.core.view.selected.edges().map((edge) => edge.from.name)).toEqual(['D']);
  });

  it('is refused on a node that has an error edge of its own', async () => {
    const editor = await openPlain();
    const notice = vi.spyOn(editor.core.view, 'flashNotice');
    await dragEnd(editor, edgeSaying(editor, 'broken'), 'start', centerOf(editor, 'c-1'));
    expect(propertyIn(editor, 'c-1', 'on_error')).toBe('-> D');
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('C already has an error edge'));
  });
});

describe('an end dropped across the edge of an unfolded frame', () => {
  it('refines its target to the inner node it lands on, and back to the whole frame', async () => {
    const editor = await openFramed(['host-1']);
    await dragEnd(editor, edgeSaying(editor, 'in'), 'end', centerOf(editor, 'one-1'));
    expect(edgesIn(editor, 'plain-1')).toEqual(['-> Host {One} : "in"']);

    const frame = editor.core.view.rect(nodeWithId(editor, 'host-1'));
    const inner = editor.core.view.rect(nodeWithId(editor, 'one-1'));
    const clearOfItsNode = { x: inner.x + inner.w / 2, y: (inner.y + inner.h + frame.y + frame.h) / 2 + 10 };
    expect(editor.core.view.creationTargetAt(clearOfItsNode).frameHost?.id).toBe('host-1');
    await dragEnd(editor, edgeSaying(editor, 'in'), 'end', clearOfItsNode);
    expect(edgesIn(editor, 'plain-1')).toEqual(['-> Host : "in"']);
  });

  it('leaves from another inner node, or from the host itself', async () => {
    const editor = await openFramed(['host-1'], { 'host-1 {Two} -> #plain-1 : "out"': { color: 'blue' } });
    await dragEnd(editor, edgeSaying(editor, 'out'), 'start', centerOf(editor, 'one-1'));
    expect(edgesIn(editor, 'host-1')).toEqual(['{One} -> Plain : "out"']);
    expect(layerEdges(editor)).toEqual({ 'host-1 {One} -> #plain-1 : "out"': { color: 'blue' } });
  });

  it('keeps an inner source the folded frame does not show', async () => {
    const editor = await openFramed([]);
    await dragEnd(editor, edgeSaying(editor, 'out'), 'end', centerOf(editor, 'far-1'));
    expect(edgesIn(editor, 'host-1')).toEqual(['{Two} -> Far : "out"']);
  });

  it('joins inner nodes of two frames through both refinements', async () => {
    const editor = await openFramed(['host-1', 'far-1']);
    await dragEnd(editor, edgeSaying(editor, 'out'), 'end', centerOf(editor, 'left-1'));
    expect(edgesIn(editor, 'host-1')).toEqual(['{Two} -> Far {Left} : "out"']);
  });

  it('joins them the same way when the edge is drawn from a port', async () => {
    const editor = await openFramed(['host-1', 'far-1']);
    await editor.click(centerOf(editor, 'one-1'));
    const ports = editor.core.view.affordances().filter((affordance) => affordance.kind === 'port');
    await editor.drag(pathThrough(ports[0].point, centerOf(editor, 'right-1')));
    expect(edgesIn(editor, 'host-1')).toEqual(['{Two} -> Plain : "out"', '{One} -> Far {Right}']);
  });

  it('carries an edge of a subgraph out onto its host, and one of the graph into the subgraph', async () => {
    const editor = await openFramed(['host-1'], { 'one-1 -> #two-1 : "within"': { color: 'green' } });
    const before = editor.workspace.snapshot();
    await dragEnd(editor, edgeSaying(editor, 'within'), 'end', centerOf(editor, 'plain-1'));
    expect(edgesIn(editor, 'one-1')).toEqual([]);
    expect(edgesIn(editor, 'host-1')).toEqual(['{Two} -> Plain : "out"', '{One} -> Plain : "within"']);
    expect(layerEdges(editor)).toEqual({ 'host-1 {One} -> #plain-1 : "within"': { color: 'green' } });

    await dragEnd(editor, edgeSaying(editor, 'within'), 'end', centerOf(editor, 'two-1'));
    expect(edgesIn(editor, 'one-1')).toEqual(['-> Two : "within"']);
    expect(edgesIn(editor, 'host-1')).toEqual(['{Two} -> Plain : "out"']);
    expect(parseFlow(editor.workspace.file(FLOW_PATH)!)).toEqual(parseFlow(before.get(FLOW_PATH)!));
    expect(layerEdges(editor)).toEqual({ 'one-1 -> #two-1 : "within"': { color: 'green' } });
  });

  it('carries an edge out of another file, look and all, as one undo step across both', async () => {
    const editor = await openFramed(['far-1'], {}, { 'left-1 -> #right-1 : "over there"': { color: 'orange', line: 'dashed' } });
    await dragEnd(editor, edgeSaying(editor, 'over there'), 'end', centerOf(editor, 'plain-1'));
    expect(edgesIn(editor, 'left-1', 'far.flow')).toEqual([]);
    expect(edgesIn(editor, 'far-1')).toEqual(['{Left} -> Plain : "over there"']);
    expect(layerEdges(editor)).toEqual({ 'far-1 {Left} -> #plain-1 : "over there"': { color: 'orange', line: 'dashed' } });
    expect(layerEdges(editor, canvasLayerPathOf('far.flow'))).toEqual({});

    expect(editor.core.session.undoDepth).toBe(1);
    editor.core.undo();
    await editor.settle();
    expect(edgesIn(editor, 'left-1', 'far.flow')).toEqual(['-> Right : "over there"']);
    expect(edgesIn(editor, 'far-1')).toEqual([]);
  });

  it('is refused where the edge would join a node to its own subgraph', async () => {
    const editor = await openFramed(['host-1']);
    const notice = vi.spyOn(editor.core.view, 'flashNotice');
    const before = editor.workspace.snapshot();
    await dragEnd(editor, edgeSaying(editor, 'in'), 'start', centerOf(editor, 'one-1'));
    expect(editor.workspace.snapshot()).toEqual(before);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('cannot be joined to One'));
  });
});

describe('the bend of an edge whose end moves', () => {
  const bentBy = (across: number) => ({ 'a-1 -> #b-1 : "go"': { bend: [0.4, across] } });

  it('keeps passing where it did, since only the end was dragged', async () => {
    const editor = await openPlain(bentBy(-0.2));
    const bentAt = editor.core.view.edgeGeometryOf(edgeSaying(editor, 'go'))!.grip;
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', centerOf(editor, 'c-1'));
    const { grip } = editor.core.view.edgeGeometryOf(edgeSaying(editor, 'go'))!;
    expect(Math.hypot(grip.x - bentAt.x, grip.y - bentAt.y)).toBeLessThan(2);
  });

  it('goes when it would leave the edge a hook far off its new line', async () => {
    const editor = await openPlain(bentBy(0.2));
    await dragEnd(editor, edgeSaying(editor, 'go'), 'end', centerOf(editor, 'd-1'));
    expect(layerEdges(editor)).toEqual({});
  });
});

describe('an edge drawn from a port back to its own node', () => {
  function rightPortOf(editor: HeadlessEditor, nodeId: string): Point {
    const { x, y, w, h } = editor.core.view.rect(nodeWithId(editor, nodeId));
    return { x: x + w, y: y + h / 2 };
  }

  it('is a loop, once the pointer has left the node and come back', async () => {
    const editor = await openPlain();
    await editor.click(centerOf(editor, 'b-1'));
    const port = rightPortOf(editor, 'b-1');
    await editor.drag(pathThrough(port, { x: port.x + 120, y: port.y - 80 }, centerOf(editor, 'b-1')));
    expect(edgesIn(editor, 'b-1')).toEqual(['-> B']);
    expect(editor.core.session.undoDepth).toBe(1);
    expect(editor.core.view.edgeGeometryOf(editor.core.view.model.edges.find((edge) => edge.to === edge.from)!)).toBeDefined();
  });

  it('is nothing for a click on the port, a wobble inside the node or a slip just off its border', async () => {
    const editor = await openPlain();
    const before = editor.workspace.snapshot();
    await editor.click(centerOf(editor, 'b-1'));
    const port = rightPortOf(editor, 'b-1');
    await editor.click(port);
    await editor.drag(pathThrough(port, { x: port.x - 60, y: port.y + 10 }));
    await editor.drag(pathThrough(port, { x: port.x + 12, y: port.y + 8 }, { x: port.x - 20, y: port.y }));
    expect(editor.workspace.snapshot().get(FLOW_PATH)).toBe(before.get(FLOW_PATH));
    expect(editor.core.session.undoDepth).toBe(0);
  });

  it('is not drawn twice', async () => {
    const editor = await openPlain();
    for (let time = 0; time < 2; time++) {
      await editor.click(centerOf(editor, 'b-1'));
      const port = rightPortOf(editor, 'b-1');
      await editor.drag(pathThrough(port, { x: port.x + 120, y: port.y + 80 }, centerOf(editor, 'b-1')));
    }
    expect(edgesIn(editor, 'b-1')).toEqual(['-> B']);
  });
});
