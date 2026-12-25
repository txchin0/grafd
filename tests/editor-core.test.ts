// End to end through the editor core: a gesture goes in on the canvas, and what comes out is
// judged on the files the workspace holds afterwards — the move, the membership it implied, the
// canvas layer, and the one undo step that puts all of it back.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseFlow, type FlowNode } from '../src/shared/flow-format.js';
import { allNodes, contextBlockNamed } from '../src/client/flow-doc.js';
import type { Point } from '../src/client/geometry.js';
import { canvasLayerPathOf, type NodeTextSize } from '../src/shared/canvas-layer.js';
import type { RegionStylePatch } from '../src/shared/canvas-region-style.js';
import type { RegionTarget } from '../src/client/canvas/canvas-view.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const FLOW_PATH = 'main.flow';

// One region drawn around A alone, with B far enough away to be dragged in.
const REGIONED_FLOW = `---
name: Regions
---

context: Auth
  nodes:
    - A

A
  id: a-1
  pos: 200, 200, 200, 88

B
  id: b-1
  pos: 800, 200, 200, 88
`;

// A host node expanding into a local graph block that declares a region of its own.
const NESTED_REGION_FLOW = `---
name: Shop
---

Checkout
  id: checkout-1
  pos: 200, 200, 200, 88
  expand: Checkout

graph: Checkout
  context: Session
    nodes:
      - Pay

  Pay
    id: pay-1
    pos: 0, 0, 200, 88
`;

afterEach(() => disposeHeadlessEditor());

function openRegionedFlow(): Promise<HeadlessEditor> {
  return createHeadlessEditor({ [FLOW_PATH]: REGIONED_FLOW }, { open: FLOW_PATH });
}

function nodeOnDisk(editor: HeadlessEditor, name: string): FlowNode | undefined {
  return allNodes(parseFlow(editor.workspace.file(FLOW_PATH)!)).find((node) => node.name === name);
}

function membersOnDisk(editor: HeadlessEditor, regionName: string): string[] {
  const region = contextBlockNamed(parseFlow(editor.workspace.file(FLOW_PATH)!), regionName);
  if (!region) throw new Error(`No region named ${regionName} on disk`);
  return region.members;
}

function centerOf(node: FlowNode): Point {
  return { x: node.pos!.x + node.pos!.w / 2, y: node.pos!.y + node.pos!.h / 2 };
}

describe('the headless editor', () => {
  it('opens the flow it was asked for', async () => {
    const editor = await openRegionedFlow();
    expect(editor.core.openFlow()?.path).toBe(FLOW_PATH);
    expect(editor.core.view.model.nodes.map((node) => node.name)).toEqual(['A', 'B']);
  });
});

describe('dragging a node into a region', () => {
  it('writes the move and the membership to the file', async () => {
    const editor = await openRegionedFlow();
    const a = nodeOnDisk(editor, 'A')!;
    const b = nodeOnDisk(editor, 'B')!;

    await editor.drag([centerOf(b), { x: centerOf(a).x, y: centerOf(a).y + 4 }]);

    expect(membersOnDisk(editor, 'Auth')).toEqual(['A', 'B']);
    expect(nodeOnDisk(editor, 'B')!.pos!.x).not.toBe(b.pos!.x);
  });

  it('puts both back in one undo step', async () => {
    const editor = await openRegionedFlow();
    const before = editor.workspace.file(FLOW_PATH);
    const a = nodeOnDisk(editor, 'A')!;
    const b = nodeOnDisk(editor, 'B')!;

    await editor.drag([centerOf(b), { x: centerOf(a).x, y: centerOf(a).y + 4 }]);
    editor.core.undo();
    await editor.settle();

    expect(editor.workspace.file(FLOW_PATH)).toBe(before);
  });
});

describe('deleting a node from its context menu', () => {
  it('removes it from the file and from the region that listed it', async () => {
    const editor = await openRegionedFlow();
    const a = nodeOnDisk(editor, 'A')!;

    await editor.rightClick(centerOf(a));
    await editor.chooseMenuItem('Delete node');

    expect(nodeOnDisk(editor, 'A')).toBeUndefined();
    expect(membersOnDisk(editor, 'Auth')).toEqual([]);
  });
});

// The region's one member declares that it updates it, which deleting the region strips (R33).
const UPDATED_REGION_FLOW = `---
name: Regions
---

context: Auth
  nodes:
    - A

A
  id: a-1
  pos: 200, 200, 200, 88
  updates: [Auth]

B
  id: b-1
  pos: 800, 200, 200, 88
`;

describe('deleting a region that a node updates', () => {
  async function openWithAuthSelected(): Promise<HeadlessEditor> {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: UPDATED_REGION_FLOW }, { open: FLOW_PATH });
    editor.core.view.selectRegion('Auth');
    return editor;
  }

  function regionsOnDiskNamed(editor: HeadlessEditor): string[] {
    return parseFlow(editor.workspace.file(FLOW_PATH)!).items.flatMap((item) => (item.kind === 'context' ? [item.block.name] : []));
  }

  function lastMenuLabels(editor: HeadlessEditor): string[] {
    return (editor.menus[editor.menus.length - 1] ?? []).flatMap((item) => ('label' in item ? [item.label] : []));
  }

  it('warns before the Delete key takes it, and takes it and the update in one undo step once told to', async () => {
    const editor = await openWithAuthSelected();
    const before = editor.workspace.file(FLOW_PATH);

    editor.core.runCommand('delete');
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toBe(before);
    const [warning] = lastMenuLabels(editor);
    expect(warning).toContain('A updates Auth');

    await editor.chooseMenuItem(warning);
    expect(regionsOnDiskNamed(editor)).toEqual([]);
    expect(nodeOnDisk(editor, 'A')!.props.some((prop) => prop.key === 'updates')).toBe(false);

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toBe(before);
  });

  it('deletes nothing when the warning is turned down', async () => {
    const editor = await openWithAuthSelected();
    const before = editor.workspace.file(FLOW_PATH);

    editor.core.runCommand('delete');
    await editor.settle();
    await editor.chooseMenuItem('Cancel');

    expect(editor.workspace.file(FLOW_PATH)).toBe(before);
    expect(editor.core.session.undoDepth).toBe(0);
  });

  it('warns alike from the region editor\'s delete button, a cut and the region\'s own menu', async () => {
    const deletesAskedFor: [string, (editor: HeadlessEditor) => Promise<void>][] = [
      ['the region editor', async (editor) => editor.core.deleteRegionsAction([regionTarget(editor, 'Auth')])],
      ['a cut', async (editor) => { editor.core.runCommand('cut'); }],
      ['its menu', async (editor) => {
        await editor.rightClick({ x: 200 + 60, y: 200 - 24 });
        await editor.chooseMenuItem('Delete region (keeps its nodes)');
      }],
    ];
    for (const [asker, askToDelete] of deletesAskedFor) {
      const editor = await openWithAuthSelected();
      const menusBefore = editor.menus.length;
      await askToDelete(editor);
      await editor.settle();
      expect(regionsOnDiskNamed(editor), asker).toEqual(['Auth']);
      expect(editor.menus.length, asker).toBeGreaterThan(menusBefore);
      expect(lastMenuLabels(editor)[0], asker).toContain('A updates Auth');
      disposeHeadlessEditor();
    }
  });

  it('does not stop to warn when no node updates what goes', async () => {
    const editor = await openRegionedFlow();
    editor.core.view.selectRegion('Auth');
    const menusBefore = editor.menus.length;

    editor.core.runCommand('delete');
    await editor.settle();

    expect(editor.menus.length).toBe(menusBefore);
    expect(parseFlow(editor.workspace.file(FLOW_PATH)!).items.some((item) => item.kind === 'context')).toBe(false);
  });
});

function regionTarget(editor: HeadlessEditor, name: string): RegionTarget {
  const flow = editor.core.openFlow()!;
  return { block: contextBlockNamed(flow.doc, name)!, doc: flow.doc, path: flow.path };
}

function styleRegion(editor: HeadlessEditor, name: string, patch: RegionStylePatch): void {
  editor.core.applyRegionStyleEdit(regionTarget(editor, name), patch);
}

function regionsOnDisk(editor: HeadlessEditor, flowPath = FLOW_PATH): Record<string, unknown> | undefined {
  const text = editor.workspace.file(canvasLayerPathOf(flowPath));
  return text == null ? undefined : JSON.parse(text).regions;
}

describe('styling a region', () => {
  it('writes only the canvas layer, as one undo step', async () => {
    const editor = await openRegionedFlow();
    const flowBefore = editor.workspace.file(FLOW_PATH);

    styleRegion(editor, 'Auth', { color: 'blue', fill: 'cross-hatch' });
    await editor.settle();
    expect(regionsOnDisk(editor)).toEqual({ Auth: { color: 'blue', fill: 'cross-hatch' } });
    expect(editor.workspace.file(FLOW_PATH)).toBe(flowBefore);

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();
  });

  it('keeps its look through a rename, and undo puts the look back under the old name', async () => {
    const editor = await openRegionedFlow();
    styleRegion(editor, 'Auth', { fillColor: 'yellow' });
    await editor.settle();

    expect(editor.core.contextOps.renameRegion(regionTarget(editor, 'Auth'), 'Login')).toBeNull();
    await editor.settle();
    expect(regionsOnDisk(editor)).toEqual({ Login: { fillColor: 'yellow' } });

    editor.core.undo();
    await editor.settle();
    expect(regionsOnDisk(editor)).toEqual({ Auth: { fillColor: 'yellow' } });
  });

  it('takes the looks of a graph block\'s regions along when the block is extracted into a file', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: NESTED_REGION_FLOW }, { open: FLOW_PATH });
    const host = nodeOnDisk(editor, 'Checkout')!;
    styleRegion(editor, 'Session', { color: 'green' });
    await editor.settle();

    await editor.rightClick(centerOf(host));
    await editor.chooseMenuItem('Extract into file');
    await editor.settle();

    const extractedLayers = [...editor.workspace.snapshot().keys()]
      .filter((path) => path.endsWith('.canvas.json') && path !== canvasLayerPathOf(FLOW_PATH));
    expect(extractedLayers).toHaveLength(1);
    expect(JSON.parse(editor.workspace.file(extractedLayers[0])!).regions).toEqual({ Session: { color: 'green' } });
  });
});

describe('sizing a node\'s text', () => {
  function sizeText(editor: HeadlessEditor, name: string, textSize: NodeTextSize): void {
    const node = allNodes(editor.core.openFlow()!.doc).find((candidate) => candidate.name === name)!;
    editor.core.applyTextSizeEdit(node, textSize);
  }

  function titleFontPxOf(editor: HeadlessEditor, name: string): number {
    const node = allNodes(editor.core.openFlow()!.doc).find((candidate) => candidate.name === name)!;
    return editor.core.view.titlePlacementOf(node)!.fontPx;
  }

  it('writes only the canvas layer, as one undo step', async () => {
    const editor = await openRegionedFlow();
    const flowBefore = editor.workspace.file(FLOW_PATH);

    sizeText(editor, 'A', 'large');
    await editor.settle();
    expect(JSON.parse(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))!).nodes).toEqual({ 'a-1': { textSize: 'large' } });
    expect(editor.workspace.file(FLOW_PATH)).toBe(flowBefore);

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();
  });

  it('gives the inline title editor the font the title is drawn at', async () => {
    const editor = await openRegionedFlow();
    const mediumPx = titleFontPxOf(editor, 'A');

    sizeText(editor, 'A', 'x-large');
    await editor.settle();
    expect(titleFontPxOf(editor, 'A')).toBeGreaterThan(mediumPx);
    expect(titleFontPxOf(editor, 'B')).toBe(mediumPx);
  });
});

describe('drawing with the pen', () => {
  it('writes the stroke to the flow\'s canvas layer, and undo removes the layer again', async () => {
    const editor = await openRegionedFlow();
    const layerPath = canvasLayerPathOf(FLOW_PATH);
    expect(editor.workspace.file(layerPath)).toBeNull();

    editor.setTool('draw');
    await editor.drag([{ x: 500, y: 600 }, { x: 540, y: 620 }, { x: 580, y: 650 }, { x: 620, y: 660 }]);

    const layer = JSON.parse(editor.workspace.file(layerPath)!);
    expect(layer.drawings).toHaveLength(1);

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(layerPath)).toBeNull();
  });
});

describe('writing with the text tool', () => {
  const PLACED_AT = { x: 520, y: 600 };

  function textsOnDisk(editor: HeadlessEditor): Record<string, unknown>[] {
    const layerText = editor.workspace.file(canvasLayerPathOf(FLOW_PATH));
    return layerText ? JSON.parse(layerText).drawings : [];
  }

  async function writeText(editor: HeadlessEditor, typed: string): Promise<void> {
    editor.setTool('text');
    await editor.click(PLACED_AT);
    await editor.finishText(typed);
  }

  it('writes nothing until the text is typed, then one undoable text where the click was', async () => {
    const editor = await openRegionedFlow();
    editor.setTool('text');
    await editor.click(PLACED_AT);
    expect(editor.openText()).toMatchObject({ kind: 'new', topLeft: PLACED_AT });
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();

    await editor.finishText('Hello\nworld\n\n');
    const [text] = textsOnDisk(editor);
    expect(text).toMatchObject({ kind: 'text', text: 'Hello\nworld' });
    expect((text.box as number[]).slice(0, 2)).toEqual([PLACED_AT.x, PLACED_AT.y]);
    expect(editor.core.view.selected.drawings().map((drawing) => drawing.id)).toEqual([text.id]);

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();
  });

  it('makes nothing of a text left blank', async () => {
    const editor = await openRegionedFlow();
    await writeText(editor, '  \n ');
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();
    expect(editor.core.session.undoDepth).toBe(0);
  });

  it('edits a text in place on a double-click, and deletes one emptied out', async () => {
    const editor = await openRegionedFlow();
    await writeText(editor, 'First');
    const [{ id, box }] = textsOnDisk(editor) as { id: string; box: number[] }[];
    const middle = { x: box[0] + box[2] / 2, y: box[1] + box[3] / 2 };

    editor.setTool('select');
    await editor.doubleClick(middle);
    expect(editor.openText()).toMatchObject({ kind: 'existing', drawing: { id } });
    await editor.finishText('Second line\nand third');
    const [edited] = textsOnDisk(editor) as { text: string; box: number[] }[];
    expect(edited.text).toBe('Second line\nand third');
    expect(edited.box.slice(0, 2)).toEqual(box.slice(0, 2));
    expect(edited.box[3]).toBeCloseTo(box[3] * 2, 1);

    await editor.doubleClick(middle);
    await editor.finishText('');
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBeNull();
  });

  it('keeps a text whose editor a click elsewhere closed untouched', async () => {
    const editor = await openRegionedFlow();
    await writeText(editor, 'Stays');
    const before = editor.workspace.file(canvasLayerPathOf(FLOW_PATH));
    const [{ box }] = textsOnDisk(editor) as { box: number[] }[];
    await editor.doubleClick({ x: box[0] + box[2] / 2, y: box[1] + box[3] / 2 });
    await editor.click({ x: -400, y: -400 });
    expect(editor.workspace.file(canvasLayerPathOf(FLOW_PATH))).toBe(before);
  });
});

describe('a ghost', () => {
  const FLOW_WITH_GHOST = `---
name: Ghosts
---

A
  id: a-1
  pos: 200, 200, 200, 88
  -> Missing
`;

  async function openWithGhost(): Promise<{ editor: HeadlessEditor; ghostCenter: Point }> {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW_WITH_GHOST }, { open: FLOW_PATH });
    const { pos } = editor.core.view.model.ghosts[0];
    return { editor, ghostCenter: { x: pos.x + pos.w / 2, y: pos.y + pos.h / 2 } };
  }

  it('becomes a node when clicked', async () => {
    const { editor, ghostCenter } = await openWithGhost();
    await editor.click(ghostCenter);
    expect(nodeOnDisk(editor, 'Missing')).toBeDefined();
  });

  it('stays a ghost when the press is dragged away', async () => {
    const { editor, ghostCenter } = await openWithGhost();
    await editor.drag([ghostCenter, { x: ghostCenter.x + 40, y: ghostCenter.y + 30 }]);
    expect(nodeOnDisk(editor, 'Missing')).toBeUndefined();
  });
});

describe('a description with line breaks', () => {
  it('is written to the .flow on one line, and one undo step takes it back', async () => {
    const editor = await openRegionedFlow();
    const before = editor.workspace.file(FLOW_PATH);
    editor.core.applyDescriptionEdit(editor.core.findNode('a-1')!, 'Charges the card\nRetries twice');
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toContain('  description: "Charges the card\\nRetries twice"\n');
    expect(editor.core.descriptionOf(editor.core.findNode('a-1')!)).toBe('Charges the card\nRetries twice');

    editor.core.undo();
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toBe(before);
  });

  it('lands in the preamble of the file a node expands into', async () => {
    const editor = await createHeadlessEditor({
      [FLOW_PATH]: 'Checkout\n  id: checkout-1\n  pos: 200, 200, 200, 88\n  expand: [Checkout](checkout.flow)\n',
      'checkout.flow': '---\nname: Checkout\n---\n\nPay\n  id: pay-1\n  pos: 0, 0, 200, 88\n',
    }, { open: FLOW_PATH });
    const checkout = editor.core.findNode('checkout-1')!;
    await editor.core.ensureExpandTarget(checkout);
    editor.core.applyDescriptionEdit(checkout, 'Cart\nPayment');
    await editor.settle();
    expect(editor.workspace.file('checkout.flow')).toContain('description: "Cart\\nPayment"');
    expect(editor.workspace.file(FLOW_PATH)).not.toContain('description');
  });
});

// Two nodes joined by an edge, the first of them standing for another file with words of its own.
const LINKED_FLOW = `---
name: Linked
---

Login
  id: login-1
  pos: 200, 200, 200, 88
  expand: [Login](login.flow)
  -> Home

Home
  id: home-1
  pos: 800, 200, 200, 88
`;

const LOGIN_FLOW = `---
name: Login
description: "Email and password"
---
`;

function openLinkedFlow(): Promise<HeadlessEditor> {
  return createHeadlessEditor({ [FLOW_PATH]: LINKED_FLOW, 'login.flow': LOGIN_FLOW }, { open: FLOW_PATH });
}

describe('opening an editor on an edge', () => {
  const lineOf = (editor: HeadlessEditor): Point => {
    const { view } = editor.core;
    const { path } = view.edgeGeometryOf(view.model.edges[0])!;
    return path[Math.floor(path.length * 0.3)];
  };

  it('takes one click, on its line, its grip or an end dot, and leaves the caret alone', async () => {
    const editor = await openLinkedFlow();
    const { view } = editor.core;
    await editor.click(lineOf(editor));
    await editor.click(view.edgeAnchor(view.model.edges[0]));
    const endDot = view.affordances().find(({ kind }) => kind === 'edge-end-handle')!;
    await editor.click(endDot.point);
    expect(editor.inspected).toEqual(Array.from({ length: 3 }, () => ({ kind: 'edge', focusLabel: false })));
  });

  it('is ready for the label after a double-click', async () => {
    const editor = await openLinkedFlow();
    await editor.doubleClick(lineOf(editor));
    expect(editor.inspected.at(-1)).toEqual({ kind: 'edge', focusLabel: true });
  });

  it('never follows a drag, wherever on the edge it began', async () => {
    const editor = await openLinkedFlow();
    const from = lineOf(editor);
    await editor.drag([from, { x: from.x, y: from.y + 60 }]);
    const grip = editor.core.view.edgeAnchor(editor.core.view.model.edges[0]);
    await editor.drag([grip, { x: grip.x, y: grip.y + 60 }]);
    expect(editor.inspected).toEqual([]);
  });
});

describe('the description of a node that stands for another file', () => {
  it('is that file\'s own, which an edit made on the node says', async () => {
    const editor = await openLinkedFlow();
    const { core, workspace } = editor;
    const node = core.findNode('login-1')!;
    await core.ensureExpandTarget(node);
    expect(core.describedFileOf(node)).toBe('login.flow');
    expect(core.describedFileOf(core.findNode('home-1')!)).toBeNull();

    const notice = vi.spyOn(core.view, 'flashNotice');
    core.applyDescriptionEditInPlace(node, 'Single sign-on');
    await editor.settle();
    expect(workspace.file('login.flow')).toContain('description: "Single sign-on"');
    expect(workspace.file(FLOW_PATH)).not.toContain('Single sign-on');
    expect(notice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('login.flow'));
  });

  it('goes unremarked when it is the node\'s own', async () => {
    const editor = await openLinkedFlow();
    const notice = vi.spyOn(editor.core.view, 'flashNotice');
    editor.core.applyDescriptionEditInPlace(editor.core.findNode('home-1')!, 'Where a visit starts');
    await editor.settle();
    expect(editor.workspace.file(FLOW_PATH)).toContain('Where a visit starts');
    expect(notice).not.toHaveBeenCalled();
  });
});

describe('an empty graph', () => {
  it('is empty until it holds a node, a region or a drawing', async () => {
    const steps: [act: (editor: HeadlessEditor) => unknown, stillEmpty: boolean][] = [
      [(editor) => editor.core.view.stepZoom(1), true],
      [(editor) => editor.doubleClick({ x: 0, y: 0 }), false],
      [(editor) => {
        editor.setTool('context');
        return editor.drag([{ x: 0, y: 0 }, { x: 300, y: 200 }]);
      }, false],
      [(editor) => {
        editor.setTool('draw');
        return editor.drag([{ x: 0, y: 0 }, { x: 60, y: 20 }]);
      }, false],
    ];
    for (const [act, stillEmpty] of steps) {
      const editor = await createHeadlessEditor({ [FLOW_PATH]: '---\nname: Blank\n---\n' }, { open: FLOW_PATH });
      expect(editor.core.graphOnScreenIsEmpty()).toBe(true);
      await act(editor);
      await editor.settle();
      expect(editor.core.graphOnScreenIsEmpty()).toBe(stillEmpty);
      disposeHeadlessEditor();
    }
  });

  it('can be a subgraph as well as a file', async () => {
    const editor = await openLinkedFlow();
    expect(editor.core.graphOnScreenIsEmpty()).toBe(false);
    const dive = editor.core.openExpand(editor.core.findNode('login-1')!);
    await editor.settle();
    await dive;
    expect(editor.core.openFlow()?.path).toBe('login.flow');
    expect(editor.core.graphOnScreenIsEmpty()).toBe(true);
  });
});

describe('renaming a region', () => {
  const targetNamed = (editor: HeadlessEditor, name: string): RegionTarget => {
    const { doc, path } = editor.core.openFlow()!;
    return { block: contextBlockNamed(doc, name)!, doc, path };
  };

  it('keeps it selected when it was, and otherwise leaves the selection alone', async () => {
    const editor = await openRegionedFlow();
    const { view, contextOps } = editor.core;
    view.selectRegion('Auth');
    contextOps.renameRegion(targetNamed(editor, 'Auth'), 'Session');
    await editor.settle();
    expect(view.selected.regions().map((context) => context.block.name)).toEqual(['Session']);

    view.select(editor.core.findNode('b-1')!);
    contextOps.renameRegion(targetNamed(editor, 'Session'), 'Account');
    await editor.settle();
    expect(view.selected.all().map((item) => item.kind)).toEqual(['node']);
  });
});
