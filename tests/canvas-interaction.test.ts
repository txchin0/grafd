// How the canvas answers the hand and the keyboard, end to end through the editor core: which step
// an undo takes back when the edit was inside a frame, what the arrow keys carry, what a shift-click,
// a node-tool click and Escape each do, and that words typed on the canvas are never lost.

import { nodeBadges } from '../src/client/canvas/node-badges.js';
import { afterEach, describe, expect, it } from 'vitest';
import { parseFlow, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { allNodes, contextBlockNamed } from '../src/client/flow-doc.js';
import { canvasLayerPathOf } from '../src/shared/canvas-layer.js';
import { DEFAULT_NODE_SIZE } from '../src/shared/auto-layout.js';
import { commandForKey, type EditorCommand } from '../src/client/editor-commands.js';
import type { Point } from '../src/client/geometry.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const MAIN = 'main.flow';
const SUB = 'sub.flow';

const MAIN_FLOW = `---
name: Main
---

context: Zone
  pos: 0, 0, 400, 300
  nodes:
    - Open App

Open App
  id: open-1
  pos: 100, 100, 200, 88

Loner
  id: loner-1
  pos: 600, 100, 200, 88

Host
  id: host-1
  pos: 1000, 500, 200, 88
  expand: [Sub](sub.flow)

Local
  id: local-1
  pos: 100, 1200, 200, 88
  expand: Steps

graph: Steps
  First
    id: first-1
    pos: 0, 0, 160, 72
`;

const SUB_FLOW = `---
name: Sub
---

context: Inside
  pos: 0, 0, 240, 160
  nodes:
    - Inner

Inner
  id: inner-1
  pos: 40, 40, 160, 72

Other
  id: other-1
  pos: 700, 40, 160, 72
`;

afterEach(() => disposeHeadlessEditor());

async function openMain(files: Record<string, string> = {}): Promise<HeadlessEditor> {
  return createHeadlessEditor({ [MAIN]: MAIN_FLOW, [SUB]: SUB_FLOW, ...files }, { open: MAIN });
}

async function unfold(editor: HeadlessEditor, id: string): Promise<void> {
  editor.core.toggleInlineExpansion(liveNode(editor, id));
  await editor.settle();
}

function liveNode(editor: HeadlessEditor, id: string): FlowNode {
  const node = editor.core.findNode(id);
  if (!node) throw new Error(`No node ${id}`);
  return node;
}

function posOnDisk(editor: HeadlessEditor, path: string, id: string): Rect {
  return allNodes(parseFlow(editor.workspace.file(path)!)).find((node) => node.id === id)!.pos!;
}

function membersOnDisk(editor: HeadlessEditor, path: string, region: string): string[] {
  return contextBlockNamed(parseFlow(editor.workspace.file(path)!), region)!.members;
}

function centerOnScreen(editor: HeadlessEditor, id: string): Point {
  const { x, y, w, h } = editor.core.view.rect(liveNode(editor, id));
  return { x: x + w / 2, y: y + h / 2 };
}

async function dragNode(editor: HeadlessEditor, id: string, by: Point): Promise<void> {
  const from = centerOnScreen(editor, id);
  await editor.drag([from, { x: from.x + by.x / 2, y: from.y + by.y / 2 }, { x: from.x + by.x, y: from.y + by.y }]);
}

async function undo(editor: HeadlessEditor): Promise<void> {
  editor.core.runCommand('undo');
  await editor.settle();
}

async function press(editor: HeadlessEditor, ...commands: EditorCommand[]): Promise<void> {
  for (const command of commands) editor.core.runCommand(command);
  await editor.settle();
}

function textsOnDisk(editor: HeadlessEditor, path: string): { text: string; graph?: string }[] {
  const layer = editor.workspace.file(canvasLayerPathOf(path));
  return layer ? JSON.parse(layer).drawings.filter((drawing: { kind: string }) => drawing.kind === 'text') : [];
}

describe('undoing an edit made inside an unfolded frame', () => {
  for (const [frame, host, inner, path] of [['external', 'host-1', 'inner-1', SUB], ['local', 'local-1', 'first-1', MAIN]] as const) {
    it(`takes back the first drag in an ${frame} frame, not the edit before it`, async () => {
      const editor = await openMain();
      await dragNode(editor, 'open-1', { x: 40, y: 0 });
      const openApp = posOnDisk(editor, MAIN, 'open-1');
      await unfold(editor, host);
      const before = editor.workspace.file(path);

      await dragNode(editor, inner, { x: 48, y: 32 });
      expect(editor.workspace.file(path)).not.toBe(before);

      await undo(editor);
      expect(editor.workspace.file(path)).toBe(before);
      expect(posOnDisk(editor, MAIN, 'open-1')).toEqual(openApp);
    });
  }

  it('takes back a first resize', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    await editor.click(centerOnScreen(editor, 'other-1'));
    const corner = editor.core.view.affordances().find(({ handle }) => handle === 'se')!.point;
    await editor.drag([corner, { x: corner.x + 40, y: corner.y + 40 }]);
    expect(posOnDisk(editor, SUB, 'other-1').w).toBeGreaterThan(160);

    await undo(editor);
    expect(posOnDisk(editor, SUB, 'other-1')).toEqual({ x: 700, y: 40, w: 160, h: 72 });
  });

  it('puts back the region a node was dragged out of', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    await dragNode(editor, 'inner-1', { x: 0, y: 400 });
    expect(membersOnDisk(editor, SUB, 'Inside')).toEqual([]);

    await undo(editor);
    expect(membersOnDisk(editor, SUB, 'Inside')).toEqual(['Inner']);
  });

  it('writes nothing to a file that was only looked into', async () => {
    const unplaced = '---\nname: Sub\n---\n\nInner\n  -> Other\n\nOther\n';
    const editor = await openMain({ [SUB]: unplaced });
    await unfold(editor, 'host-1');
    await dragNode(editor, 'open-1', { x: 40, y: 0 });
    await undo(editor);
    expect(editor.workspace.file(SUB)).toBe(unplaced);
  });

  it('works again after another flow has been opened and left', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    for (const path of [SUB, MAIN]) {
      editor.core.openFlowFromSidebar(path);
      await editor.settle();
    }
    const before = editor.workspace.file(SUB);
    await dragNode(editor, 'inner-1', { x: 48, y: 32 });
    await undo(editor);
    expect(editor.workspace.file(SUB)).toBe(before);
  });
});

describe('an edit made while typing is still waiting to be written', () => {
  it('is a step apart from the typing', async () => {
    const editor = await openMain();
    editor.core.applyDescriptionEdit(liveNode(editor, 'loner-1'), 'typed');
    await dragNode(editor, 'open-1', { x: 40, y: 0 });
    expect(editor.core.session.undoDepth).toBe(2);

    await undo(editor);
    expect(posOnDisk(editor, MAIN, 'open-1').x).toBe(100);
    expect(editor.workspace.file(MAIN)).toContain('typed');
  });

  it('is undone first even when it went to the canvas layer', async () => {
    const editor = await openMain();
    editor.core.applyDescriptionEdit(liveNode(editor, 'loner-1'), 'typed');
    editor.core.applyShapeEdit(liveNode(editor, 'loner-1'), 'diamond');
    await editor.settle();

    await undo(editor);
    expect(editor.workspace.file(canvasLayerPathOf(MAIN))).toBeNull();
    expect(editor.workspace.file(MAIN)).toContain('typed');
  });
});

describe('the arrow keys', () => {
  it('are bound alone and with Shift, and left to the browser and the system otherwise', () => {
    const key = { key: 'ArrowLeft', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(commandForKey(key)).toBe('nudge-left');
    expect(commandForKey({ ...key, shiftKey: true })).toBe('nudge-far-left');
    expect(commandForKey({ ...key, altKey: true })).toBeNull();
    expect(commandForKey({ ...key, ctrlKey: true })).toBeNull();
  });

  it('move the selection a grid step a press, and further with Shift', async () => {
    const editor = await openMain();
    await editor.click(centerOnScreen(editor, 'loner-1'));
    await press(editor, 'nudge-right');
    expect(posOnDisk(editor, MAIN, 'loner-1')).toMatchObject({ x: 608, y: 100 });
    await press(editor, 'nudge-far-down');
    expect(posOnDisk(editor, MAIN, 'loner-1')).toMatchObject({ x: 608, y: 140 });
  });

  it('make a run of presses one step and one write, finished early by whatever comes next', async () => {
    const editor = await openMain();
    const writes: string[] = [];
    const writeFile = editor.workspace.writeFile.bind(editor.workspace);
    editor.workspace.writeFile = (path, text) => {
      if (path === MAIN) writes.push(text);
      writeFile(path, text);
    };
    await editor.click(centerOnScreen(editor, 'loner-1'));
    await press(editor, 'nudge-right', 'nudge-right', 'nudge-right');
    expect(posOnDisk(editor, MAIN, 'loner-1').x).toBe(624);
    expect(writes).toHaveLength(1);

    editor.core.runCommand('nudge-right');
    await undo(editor);
    expect(posOnDisk(editor, MAIN, 'loner-1').x).toBe(624);
    await undo(editor);
    expect(posOnDisk(editor, MAIN, 'loner-1').x).toBe(600);
  });

  it('write nothing when the run ends where it began', async () => {
    const editor = await openMain();
    await editor.click(centerOnScreen(editor, 'loner-1'));
    await press(editor, 'nudge-right', 'nudge-left');
    expect(editor.core.session.undoDepth).toBe(0);
  });

  it('take a node out of a region as a drag does, in the same step', async () => {
    const editor = await openMain();
    await editor.click(centerOnScreen(editor, 'open-1'));
    await press(editor, ...Array.from({ length: 6 }, (): EditorCommand => 'nudge-far-right'));
    expect(membersOnDisk(editor, MAIN, 'Zone')).toEqual([]);

    await undo(editor);
    expect(membersOnDisk(editor, MAIN, 'Zone')).toEqual(['Open App']);
    expect(posOnDisk(editor, MAIN, 'open-1').x).toBe(100);
  });

  it('carry a region with its members', async () => {
    const editor = await openMain();
    await editor.click({ x: 200, y: 0 });
    expect(editor.core.view.selected.countOf('region')).toBe(1);
    await press(editor, 'nudge-down');
    expect(contextBlockNamed(parseFlow(editor.workspace.file(MAIN)!), 'Zone')!.pos).toMatchObject({ x: 0, y: 8 });
    expect(posOnDisk(editor, MAIN, 'open-1')).toMatchObject({ x: 100, y: 108 });
    expect(membersOnDisk(editor, MAIN, 'Zone')).toEqual(['Open App']);
  });

  it('move a node inside a frame by a step of its own graph, however small the frame draws it', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    expect(editor.core.expansions.scaleOf(liveNode(editor, 'other-1'))).toBeLessThan(1);
    await editor.click(centerOnScreen(editor, 'other-1'));
    await press(editor, 'nudge-left', 'nudge-left');
    expect(posOnDisk(editor, SUB, 'other-1')).toMatchObject({ x: 684, y: 40 });
    await undo(editor);
    expect(posOnDisk(editor, SUB, 'other-1')).toMatchObject({ x: 700, y: 40 });
  });

  it('are left to the page when nothing selected can move', async () => {
    const editor = await openMain();
    expect(editor.core.runCommand('nudge-left')).toBe(false);
  });

  it('are not mistaken for a drag by a mouse passing over', async () => {
    const editor = await openMain();
    await editor.click(centerOnScreen(editor, 'loner-1'));
    editor.core.runCommand('nudge-right');
    editor.hover({ x: -300, y: -300 });
    await editor.settle();
    expect(posOnDisk(editor, MAIN, 'loner-1')).toMatchObject({ x: 608, y: 100 });
  });
});

describe('gathering a selection with shift', () => {
  it('closes the editor of the one thing selected before, and opens none', async () => {
    const editor = await openMain();
    await editor.click(centerOnScreen(editor, 'open-1'));
    expect(editor.objectEditor()).toBe('node');
    const opened = editor.editorsOpened();
    await editor.click(centerOnScreen(editor, 'loner-1'), { shiftKey: true });
    await editor.click({ x: 200, y: 0 }, { shiftKey: true });
    expect(editor.core.view.selected.size).toBe(3);
    expect(editor.objectEditor()).toBeNull();
    expect(editor.editorsOpened()).toBe(opened);
  });

  it('opens none from a port either', async () => {
    const editor = await openMain();
    const rect = editor.core.view.rect(liveNode(editor, 'loner-1'));
    const port = { x: rect.x + rect.w, y: rect.y + rect.h / 2 };
    editor.hover(centerOnScreen(editor, 'loner-1'));
    await editor.click(port, { shiftKey: true });
    expect(editor.core.view.selected.nodes().map((node) => node.id)).toEqual(['loner-1']);
    expect(editor.editorsOpened()).toBe(0);
  });
});

describe('a click with the node tool', () => {
  it('makes a node of the usual size around it, ready to be named', async () => {
    const editor = await openMain();
    editor.setTool('node');
    await editor.click({ x: 600, y: -400 });
    const [made] = editor.core.view.selected.nodes();
    const { w, h } = DEFAULT_NODE_SIZE;
    expect(posOnDisk(editor, MAIN, made.id!)).toEqual({ x: 600 - w / 2, y: -400 - h / 2, w, h });
    expect(editor.editorsOpened()).toBe(1);
  });

  it('makes one in the subgraph when it lands in a frame', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    editor.setTool('node');
    const frame = editor.core.expansions.frameFor(liveNode(editor, 'host-1'))!;
    const inner = editor.core.view.rect(liveNode(editor, 'inner-1'));
    await editor.click({ x: frame.interior.x + frame.interior.w / 2, y: inner.y + inner.h / 2 });
    expect(allNodes(parseFlow(editor.workspace.file(SUB)!))).toHaveLength(3);
  });

  it('makes nothing when Escape comes before letting go', async () => {
    const editor = await openMain();
    const before = editor.workspace.file(MAIN);
    editor.setTool('node');
    editor.press({ x: 600, y: -400 });
    editor.core.runCommand('escape');
    editor.release({ x: 600, y: -400 });
    await editor.settle();
    expect(editor.workspace.file(MAIN)).toBe(before);
    expect(editor.tool()).toBe('node');
  });

  it('only finishes a name being typed when it is the click away from it', async () => {
    const editor = await openMain();
    editor.setTool('node');
    await editor.click({ x: 600, y: -400 });
    const written = editor.workspace.file(MAIN);
    editor.core.view.hiddenTitles.nodeId = editor.core.view.selected.nodes()[0]!.id!;
    await editor.click({ x: 1000, y: -400 });
    expect(editor.workspace.file(MAIN)).toBe(written);
    editor.core.view.hiddenTitles.nodeId = null;
    await editor.click({ x: 1000, y: -400 });
    expect(editor.workspace.file(MAIN)).not.toBe(written);
  });
});

describe('the badges of a subgraph node', () => {
  it('each answer a click on themselves when zoomed out, though their reach overlaps', async () => {
    const editor = await openMain();
    for (let step = 0; step < 8; step += 1) editor.core.runCommand('zoom-out');
    expect(editor.core.view.view.scale).toBeLessThan(0.5);
    const { model } = editor.core.openFlow()!;
    const host = liveNode(editor, 'host-1');
    const inline = nodeBadges(model, host, false).find((badge) => badge.kind === 'inline')!;
    await editor.click(inline);
    expect(editor.core.expansions.isOpen('host-1')).toBe(true);
    expect(editor.core.openFlow()!.path).toBe(MAIN);
  });
});

describe('Escape', () => {
  it('puts down the tool, then drops the selection with its editor, then steps out of a dive', async () => {
    const editor = await openMain();
    void editor.core.openExpand(liveNode(editor, 'local-1'));
    await editor.settle();
    expect(editor.core.trail()).toHaveLength(1);
    await editor.click(centerOnScreen(editor, 'first-1'));
    editor.setTool('draw');

    await press(editor, 'escape');
    expect(editor.tool()).toBe('select');
    expect(editor.core.view.selected.size).toBe(1);

    await press(editor, 'escape');
    expect(editor.core.view.selected.isEmpty).toBe(true);
    expect(editor.objectEditor()).toBeNull();
    expect(editor.core.trail()).toHaveLength(1);

    await press(editor, 'escape');
    expect(editor.core.trail()).toHaveLength(0);
  });
});

describe('words being typed on the canvas', () => {
  const TEXT_LAYER = JSON.stringify({
    format: 'grafd-canvas/1',
    drawings: [{ id: 'note', kind: 'text', text: 'Note', box: [600, 300, 80, 25], size: 20 }],
  });

  async function openTextIn(editor: HeadlessEditor, at: Point): Promise<void> {
    editor.setTool('text');
    await editor.click(at);
    expect(editor.openText()).not.toBeNull();
  }

  function insideSubgraph(editor: HeadlessEditor): Point {
    const frame = editor.core.expansions.frameFor(liveNode(editor, 'host-1'))!;
    const inner = editor.core.view.rect(liveNode(editor, 'inner-1'));
    return { x: frame.interior.x + frame.interior.w / 2, y: inner.y + inner.h / 2 };
  }

  it('are written though their frame was folded while they were typed', async () => {
    const editor = await openMain();
    await unfold(editor, 'host-1');
    await openTextIn(editor, insideSubgraph(editor));
    await unfold(editor, 'host-1');
    await editor.finishText('still here');
    expect(textsOnDisk(editor, SUB).map(({ text }) => text)).toEqual(['still here']);
  });

  it('land in the flow they were typed in when another is opened', async () => {
    const editor = await openMain();
    await openTextIn(editor, { x: 600, y: -300 });
    editor.typeText('for main');
    editor.core.openFlowFromSidebar(SUB);
    await editor.settle();
    expect(textsOnDisk(editor, MAIN).map(({ text }) => text)).toEqual(['for main']);
    expect(textsOnDisk(editor, SUB)).toEqual([]);
  });

  it('are put back when another tool deleted the text they were typed into', async () => {
    const layerPath = canvasLayerPathOf(MAIN);
    const editor = await openMain({ [layerPath]: TEXT_LAYER });
    await editor.doubleClick({ x: 640, y: 312 });
    expect(editor.openText()).toMatchObject({ kind: 'existing' });
    editor.workspace.writeExternally(layerPath, JSON.stringify({ format: 'grafd-canvas/1' }));
    await editor.finishText('Note, rewritten');
    expect(textsOnDisk(editor, MAIN)).toMatchObject([{ id: 'note', text: 'Note, rewritten' }]);
  });

  it('leave another tool\'s change alone when nothing was typed', async () => {
    const layerPath = canvasLayerPathOf(MAIN);
    const editor = await openMain({ [layerPath]: TEXT_LAYER });
    await editor.doubleClick({ x: 640, y: 312 });
    editor.workspace.writeExternally(layerPath, TEXT_LAYER.replace('Note', 'Theirs'));
    await editor.finishText('Note');
    expect(textsOnDisk(editor, MAIN)).toMatchObject([{ text: 'Theirs' }]);
  });

  it('are not asked for where they could not be written', async () => {
    const editor = await openMain({ [canvasLayerPathOf(MAIN)]: '{ broken' });
    editor.setTool('text');
    await editor.click({ x: 600, y: -300 });
    expect(editor.openText()).toBeNull();
  });

  it('are written in a brand-new flow whose first stroke is still on its way to disk', async () => {
    const editor = await openMain();
    editor.core.createFlowFile('fresh.flow');
    await editor.settle();
    editor.setTool('draw');
    editor.press({ x: 0, y: 0 });
    for (const x of [20, 40, 60]) editor.moveTo({ x, y: x });
    editor.release({ x: 60, y: 60 });
    editor.setTool('text');
    editor.press({ x: 200, y: 200 });
    editor.release({ x: 200, y: 200 });
    await editor.finishText('forty-two characters typed without a pause');
    expect(textsOnDisk(editor, 'fresh.flow').map(({ text }) => text)).toEqual(['forty-two characters typed without a pause']);
  });
});
