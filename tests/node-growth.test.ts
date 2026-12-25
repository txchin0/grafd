// An edit that leaves a node too small for its text grows the node with it, as one undo step —
// whichever control made the edit, and whether the node is in the open graph or an unfolded frame.
// Nothing else ever changes a node's size by itself.

import { afterEach, describe, expect, it } from 'vitest';
import { getProp, parseFlow, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { parseCanvasLayer, serializeCanvasLayer } from '../src/shared/canvas-layer.js';
import { allNodes } from '../src/client/flow-doc.js';
import { CANVAS_SNAP, rectContainsRect } from '../src/shared/rect-math.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const FLOW = `---
name: Growing
---

context: Bank
  nodes:
    - Decide

Decide
  id: decide
  pos: 400, 400, 200, 88
  -> Ship

Ship
  id: ship
  pos: 720, 400, 200, 88
  expand: [Shipping](shipping.flow)

Pack
  id: pack
  pos: 400, 720, 200, 88
  expand: Packing

Weigh and label the whole order
  id: long
  pos: 1200, 720, 200, 88

graph: Packing
  Wrap
    id: wrap
    pos: 0, 0, 200, 88
`;
const SHIPPING = `---
name: Shipping
---

Carrier
  id: carrier
  pos: 0, 0, 200, 88
`;
const LAYER = serializeCanvasLayer(parseCanvasLayer(JSON.stringify({ format: 'grafd-canvas/1', nodes: { decide: { shape: 'diamond' } } })))!;
const LONG = 'Asks the bank to confirm the card, waits for its answer, and retries twice before giving up on the order';

let editor: HeadlessEditor;

async function open(flow = FLOW): Promise<void> {
  editor = await createHeadlessEditor({ 'main.flow': flow, 'main.flow.canvas.json': LAYER, 'shipping.flow': SHIPPING }, { open: 'main.flow' });
}

afterEach(() => disposeHeadlessEditor());

function nodeIn(path: string, id: string): FlowNode {
  return allNodes(parseFlow(editor.workspace.file(path)!)).find((node) => node.id === id)!;
}

function live(id: string): FlowNode {
  return editor.core.findNode(id)!;
}

function centre(rect: Rect) {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

function expectGrownFrom(before: Rect, after: Rect): void {
  expect(rectContainsRect(after, before)).toBe(true);
  expect(after.w * after.h).toBeGreaterThan(before.w * before.h);
  expect(Math.abs(centre(after).x - centre(before).x)).toBeLessThanOrEqual(CANVAS_SNAP / 2);
  expect(Math.abs(centre(after).y - centre(before).y)).toBeLessThanOrEqual(CANVAS_SNAP / 2);
  for (const side of [after.x, after.y, after.w, after.h]) expect(Math.abs(side) % CANVAS_SNAP).toBe(0);
}

async function expectOneStepBack(before: Map<string, string>, depth: number): Promise<void> {
  expect(editor.core.session.undoDepth).toBe(depth + 1);
  const after = editor.workspace.snapshot();
  editor.core.undo();
  await editor.settle();
  for (const path of ['main.flow', 'main.flow.canvas.json', 'shipping.flow']) expect(editor.workspace.file(path)).toBe(before.get(path) ?? null);
  editor.core.redo();
  await editor.settle();
  expect(editor.workspace.file('main.flow')).toBe(after.get('main.flow'));
}

describe('a node grows with an edit that needs it to', () => {
  const edits: [string, string, (node: FlowNode) => void][] = [
    ['a longer title', 'decide', (node) => editor.core.renameNodeAction(node, 'Is the payment already authenticated by the bank')],
    ['a description', 'decide', (node) => editor.core.applyDescriptionEdit(node, LONG)],
    ['larger text', 'long', (node) => editor.core.applyTextSizeEdit(node, 'x-large')],
    ['a shape with less room for text', 'long', (node) => editor.core.applyShapeEdit(node, 'diamond')],
    ['a description kept in the file it expands into', 'ship', (node) => editor.core.applyDescriptionEdit(node, LONG)],
  ];

  it.each(edits)('%s', async (_name, id, edit) => {
    await open();
    const before = editor.workspace.snapshot();
    const start = { ...live(id).pos! };
    const depth = editor.core.session.undoDepth;
    edit(live(id));
    await editor.settle();
    expectGrownFrom(start, nodeIn('main.flow', id).pos!);
    expect(editor.core.nodeShowsAllItsText(live(id))).toBe(true);
    await expectOneStepBack(before, depth);
  });

  it('inside an unfolded frame, in the file that owns it', async () => {
    await open();
    editor.core.toggleInlineExpansion(live('ship'));
    await editor.settle();
    const depth = editor.core.session.undoDepth;
    editor.core.applyDescriptionEdit(live('carrier'), LONG);
    await editor.settle();
    expectGrownFrom({ x: 0, y: 0, w: 200, h: 88 }, nodeIn('shipping.flow', 'carrier').pos!);
    expect(editor.core.session.undoDepth).toBe(depth + 1);
  });

  it('typed a letter at a time into the file it expands into, without parting the text from the size', async () => {
    await open();
    const before = editor.workspace.snapshot();
    const words = LONG.split(' ');
    for (let count = 1; count <= words.length; count += 1) editor.core.applyDescriptionEdit(live('ship'), words.slice(0, count).join(' '));
    await editor.settle();
    while (nodeIn('main.flow', 'ship').pos!.h > 88 || nodeIn('main.flow', 'ship').pos!.w > 200) {
      const shown = editor.core.descriptionOf(live('ship'));
      editor.core.undo();
      await editor.settle();
      expect(editor.core.descriptionOf(live('ship')).length).toBeLessThan(shown.length);
      expect(editor.core.nodeShowsAllItsText(live('ship'))).toBe(true);
    }
    expect(nodeIn('main.flow', 'ship').pos).toEqual(nodeInText(before.get('main.flow')!, 'ship').pos);
  });

  it('written in place to the file it expands into, in one step with the text', async () => {
    await open();
    const before = editor.workspace.snapshot();
    const depth = editor.core.session.undoDepth;
    editor.core.applyDescriptionEditInPlace(live('ship'), LONG);
    await editor.settle();
    expect(editor.workspace.file('shipping.flow')).toContain('waits for its answer');
    expectGrownFrom({ x: 720, y: 400, w: 200, h: 88 }, nodeIn('main.flow', 'ship').pos!);
    await expectOneStepBack(before, depth);
  });

  it('but typing the node has room for stays one run of typing, in one step', async () => {
    await open();
    const depth = editor.core.session.undoDepth;
    for (const typed of ['S', 'Se', 'Sen', 'Send']) editor.core.applyDescriptionEdit(live('ship'), typed);
    await editor.settle();
    expect(editor.core.session.undoDepth).toBe(depth + 1);
    expect(nodeIn('main.flow', 'ship').pos).toEqual({ x: 720, y: 400, w: 200, h: 88 });
  });

  it('and stays in the regions it was in, and out of the ones it was not', async () => {
    await open();
    editor.core.applyDescriptionEdit(live('decide'), LONG);
    editor.core.applyDescriptionEdit(live('pack'), LONG);
    await editor.settle();
    expect(editor.workspace.file('main.flow')).toContain('context: Bank\n  nodes:\n    - Decide\n');
    expect(editor.core.view.model.contexts[0].members.map((node) => node.name)).toEqual(['Decide']);
  });
});

describe('arranging', () => {
  it.each(['small', 'large', 'x-large'] as const)('sizes every node for %s text, so arranging never hides what growing showed', async (textSize) => {
    await open();
    for (const id of ['decide', 'ship', 'pack', 'long']) editor.core.applyTextSizeEdit(live(id), textSize);
    editor.core.applyDescriptionEdit(live('pack'), 'Wrapped, labelled and weighed');
    editor.core.runCommand('arrange');
    await editor.settle();
    for (const id of ['decide', 'ship', 'pack', 'long']) expect(editor.core.nodeShowsAllItsText(live(id))).toBe(true);
  });
});

function nodeInText(text: string, id: string): FlowNode {
  return allNodes(parseFlow(text)).find((node) => node.id === id)!;
}

describe('a node keeps its size', () => {
  it('when its text already fits', async () => {
    await open();
    editor.core.renameNodeAction(live('ship'), 'Send');
    editor.core.applyTextSizeEdit(live('ship'), 'small');
    await editor.settle();
    expect(nodeIn('main.flow', 'ship').pos).toEqual({ x: 720, y: 400, w: 200, h: 88 });
  });

  it('on opening a file, on an outside edit, and when something else about it changes', async () => {
    const cramped = FLOW.replace('  pos: 400, 400, 200, 88\n', `  pos: 400, 400, 120, 64\n  description: "${LONG}"\n`);
    await open(cramped);
    const small = { x: 400, y: 400, w: 120, h: 64 };
    expect(live('decide').pos).toEqual(small);
    editor.core.applyShapeEdit(live('pack'), 'ellipse');
    editor.core.applyEdit(live('decide'), () => live('decide').edges.pop());
    await editor.settle();
    expect(nodeIn('main.flow', 'decide').pos).toEqual(small);
    editor.workspace.writeExternally('main.flow', cramped.replace('Decide\n  id', 'Decide\n  id').replace('retries twice', 'retries three times'));
    await editor.settle();
    expect(live('decide').pos).toEqual(small);
    expect(getProp(live('decide'), 'description')).toContain('three times');
  });

  it('when shrunk by hand past what its text needs', async () => {
    await open();
    editor.core.applyDescriptionEdit(live('pack'), LONG);
    await editor.settle();
    const { x, y, w, h } = live('pack').pos!;
    await editor.click({ x: x + 40, y: y + h - 10 });
    const corner = editor.core.view.affordances().find(({ kind, point }) => kind === 'node-handle' && point.x > x + w / 2 && point.y > y + h / 2)!.point;
    await editor.drag([corner, { x: corner.x - 40, y: corner.y - 40 }, { x: x + 130, y: y + 70 }]);
    const shrunk = nodeIn('main.flow', 'pack').pos!;
    expect(shrunk.h).toBeLessThan(h);
    expect(editor.core.nodeShowsAllItsText(live('pack'))).toBe(false);
  });
});

describe('typing a description in place', () => {
  it('shows the node grown to hold what is typed, and writes nothing until it is saved', async () => {
    await open();
    const before = editor.workspace.snapshot();
    editor.core.previewDescription(live('decide'), LONG);
    const shown = editor.core.view.rect(live('decide'));
    expectGrownFrom({ x: 400, y: 400, w: 200, h: 88 }, shown);
    await editor.settle();
    expect(editor.workspace.file('main.flow')).toBe(before.get('main.flow'));

    editor.core.previewDescription(live('decide'), null);
    expect(editor.core.view.rect(live('decide'))).toEqual({ x: 400, y: 400, w: 200, h: 88 });
    editor.core.applyDescriptionEdit(live('decide'), LONG);
    await editor.settle();
    expect(nodeIn('main.flow', 'decide').pos).toEqual(shown);
  });
});
