// Files coming, going and moving under the whole editor: judged, as every core test is, by what the
// workspace holds afterwards.

import { afterEach, describe, expect, it } from 'vitest';
import { getProp, parseFlow, type FlowNode } from '../src/shared/flow-format.js';
import { allNodes, graphBlockNames } from '../src/client/flow-doc.js';
import { nodeBadges } from '../src/client/canvas/node-badges.js';
import type { Point } from '../src/client/geometry.js';
import { usedByLabel } from '../src/client/sidebar-files.js';
import { createHeadlessEditor, disposeHeadlessEditor, type HeadlessEditor } from './editor-harness.js';

const MAIN = `---
name: Main
---

Login
  id: login-1
  pos: 200, 200, 200, 88
  expand: [Login](auth/login.flow)

Other
  id: other-1
  pos: 1200, 200, 200, 88
`;

const LOGIN = `---
name: Login
---

Form
  id: form-1
  pos: 0, 0, 200, 88
  expand: [Out](logout.flow)
`;

const LOGOUT = `---
name: Logout
---

Bye
  id: bye-1
  pos: 0, 0, 200, 88
`;

const LOGIN_LAYER = '{\n  "format": "grafd-canvas/1",\n  "nodes": {\n    "form-1": {\n      "shape": "diamond"\n    }\n  }\n}\n';

afterEach(() => disposeHeadlessEditor());

function openWorkspace(overrides: Record<string, string | null> = {}, open = 'main.flow'): Promise<HeadlessEditor> {
  const files = { 'main.flow': MAIN, 'auth/login.flow': LOGIN, 'auth/login.flow.canvas.json': LOGIN_LAYER, 'auth/logout.flow': LOGOUT, ...overrides };
  const present = Object.entries(files).filter((entry): entry is [string, string] => entry[1] != null);
  return createHeadlessEditor(Object.fromEntries(present), { open });
}

function topNode(editor: HeadlessEditor, name: string): FlowNode {
  return editor.core.view.model.nodes.find((node) => node.name === name)!;
}

function centerOf(rect: { x: number; y: number; w: number; h: number }): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

async function unfoldLogin(editor: HeadlessEditor): Promise<void> {
  editor.core.toggleInlineExpansion(topNode(editor, 'Login'));
  await editor.settle();
}

function framePaths(editor: HeadlessEditor): (string | null)[] {
  return editor.core.expansions.openFrames().map((frame) => frame.model.sourcePath);
}

function flowsIn(editor: HeadlessEditor): string[] {
  return [...editor.workspace.snapshot().keys()].filter((path) => path.endsWith('.flow')).sort();
}

function lastMenuLabels(editor: HeadlessEditor): string[] {
  return (editor.menus[editor.menus.length - 1] ?? []).flatMap((item) => ('label' in item ? [item.label] : []));
}

function badgeKinds(editor: HeadlessEditor, name: string): string[] {
  const { expansions, view } = editor.core;
  const node = topNode(editor, name);
  return nodeBadges(view.model, node, expansions.isOpen(node.id), expansions.linkIsBroken(node, view.model)).map((badge) => badge.kind);
}

function expandOnDisk(editor: HeadlessEditor, path: string, name: string): string | null {
  return getProp(allNodes(parseFlow(editor.workspace.file(path)!)).find((node) => node.name === name)!, 'expand');
}

async function pressLastNoticeAction(editor: HeadlessEditor): Promise<void> {
  editor.notices[editor.notices.length - 1].action!.onSelect();
  await editor.settle();
}

describe('creating a flow', () => {
  it('refuses a name no file may have, saying why, and writes nothing', async () => {
    const editor = await openWorkspace();
    const before = flowsIn(editor);
    for (const name of ['bad:name?*.flow', 'what now?.flow', 'con.flow', '../up.flow', 'dist/x.flow']) {
      expect(editor.core.createFlowFile(name), name).toEqual(expect.any(String));
    }
    await editor.settle();
    expect(flowsIn(editor)).toEqual(before);
    expect(editor.core.openFlow()?.path).toBe('main.flow');
  });
});

describe('a flow another tool deletes', () => {
  it('closes its frame, marks its link broken, and is never written back', async () => {
    const editor = await openWorkspace();
    await unfoldLogin(editor);
    expect(framePaths(editor)).toEqual(['auth/login.flow']);
    const form = editor.core.expansions.documentAt('auth/login.flow')!.items.flatMap((item) => (item.kind === 'node' ? [item.node] : []))[0];
    const formCenter = centerOf(editor.core.view.rect(form));

    // Typed into the frame, its commit still waiting out the debounce when the file goes.
    editor.core.applyEdit(form, () => { form.name = 'Form 2'; });
    editor.workspace.deleteExternally('auth/login.flow');
    await editor.settle();

    expect(framePaths(editor)).toEqual([]);
    expect(badgeKinds(editor, 'Login')).toEqual(['broken']);
    await editor.drag([formCenter, { x: formCenter.x + 80, y: formCenter.y + 40 }]);
    editor.core.undo();
    await editor.settle();
    expect(flowsIn(editor)).toEqual(['auth/logout.flow', 'main.flow']);
    expect(editor.workspace.file('auth/login.flow.canvas.json')).toBeNull();
  });

  it('is let go of when it is the one on screen, without writing back what an editor held', async () => {
    const editor = await openWorkspace({}, 'auth/login.flow');
    editor.core.commitText({ kind: 'new', frameHost: null, topLeft: { x: 0, y: 300 }, fontPx: 20, color: null }, 'Kept');
    editor.workspace.deleteExternally('auth/login.flow');
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('main.flow');
    expect(editor.workspace.file('auth/login.flow')).toBeNull();
    expect(editor.workspace.file('auth/login.flow.canvas.json')).toBeNull();
    expect(editor.notices.at(-1)?.text).toContain('auth/login.flow was deleted');
  });

  it('keeps an edit made while it was only missing from the list', async () => {
    const editor = await openWorkspace();
    await unfoldLogin(editor);
    editor.workspace.listWithout('auth/login.flow');
    const login = editor.core.expansions.documentAt('auth/login.flow')!;
    editor.core.applyToDoc({ doc: login, path: 'auth/login.flow' }, () => { allNodes(login)[0].name = 'Still here'; }, { commit: 'now' });
    await editor.settle();
    expect(editor.workspace.file('auth/login.flow')).toContain('Still here');
    expect(framePaths(editor)).toEqual(['auth/login.flow']);
  });

  it('is drawn again once it is back', async () => {
    const editor = await openWorkspace();
    await unfoldLogin(editor);
    editor.workspace.deleteExternally('auth/login.flow');
    await editor.settle();
    editor.workspace.writeExternally('auth/login.flow', LOGIN);
    await editor.settle();
    expect(framePaths(editor)).toEqual(['auth/login.flow']);
    expect(badgeKinds(editor, 'Login')).toEqual(['open', 'collapse']);
  });
});

describe('deleting a flow from the sidebar', () => {
  it('knows which flows link to it', async () => {
    const editor = await openWorkspace();
    expect(await editor.core.flowsLinkingTo('auth/login.flow')).toEqual(['main.flow']);
    expect(await editor.core.flowsLinkingTo('main.flow')).toEqual([]);
    expect(usedByLabel(['main.flow'])).toBe('Used by main.flow');
    expect(usedByLabel(['a.flow', 'b.flow', 'c.flow', 'd.flow'])).toBe('Used by a.flow, b.flow, c.flow and 1 more');
    expect(usedByLabel([])).toBeNull();
  });

  it('puts the file and its canvas layer back exactly on Undo, and its frame with them', async () => {
    const editor = await openWorkspace();
    await unfoldLogin(editor);
    const before = editor.workspace.snapshot();
    await editor.core.deleteFlowFile('auth/login.flow');
    await editor.settle();
    expect(editor.workspace.file('auth/login.flow')).toBeNull();
    expect(framePaths(editor)).toEqual([]);
    expect(editor.notices.at(-1)?.text).toBe('Deleted auth/login.flow');

    await pressLastNoticeAction(editor);
    expect(editor.workspace.file('auth/login.flow')).toBe(before.get('auth/login.flow'));
    expect(editor.workspace.file('auth/login.flow.canvas.json')).toBe(before.get('auth/login.flow.canvas.json'));
    expect(framePaths(editor)).toEqual(['auth/login.flow']);
    expect(editor.core.workspaceFiles()).toContain('auth/login.flow');
  });

  it('opens the restored flow again when it was the one on screen, with the edit it was holding', async () => {
    const editor = await openWorkspace({}, 'auth/login.flow');
    const form = topNode(editor, 'Form');
    editor.core.renameNodeAction(form, 'Just typed');
    await editor.core.deleteFlowFile('auth/login.flow');
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('main.flow');
    await pressLastNoticeAction(editor);
    expect(editor.core.openFlow()?.path).toBe('auth/login.flow');
    expect(editor.workspace.file('auth/login.flow')).toContain('Just typed');
    expect(editor.core.shapeOf(topNode(editor, 'Just typed'))).toBe('diamond');
  });

  it('does not restore over a file that has taken the name since', async () => {
    const editor = await openWorkspace();
    await editor.core.deleteFlowFile('auth/login.flow');
    const undo = editor.notices.at(-1)!.action!;
    editor.core.createFlowFile('auth/login.flow');
    await editor.settle();
    const created = editor.workspace.file('auth/login.flow');
    undo.onSelect();
    await editor.settle();
    expect(editor.workspace.file('auth/login.flow')).toBe(created);
    expect(editor.notices.at(-1)?.text).toContain('was not restored');
  });
});

describe('a link to a file that is not there', () => {
  it('is marked, and neither opening nor expanding it creates the file', async () => {
    const editor = await openWorkspace({ 'auth/login.flow': null, 'auth/login.flow.canvas.json': null });
    expect(badgeKinds(editor, 'Login')).toEqual(['broken']);
    for (const ask of [editor.core.openExpand, editor.core.toggleInlineExpansion]) {
      void ask(topNode(editor, 'Login'));
      await editor.settle();
      expect(lastMenuLabels(editor)).toEqual(['There is no file auth/login.flow', 'Create auth/login.flow', 'Cancel']);
      await editor.chooseMenuItem('Cancel');
      expect(flowsIn(editor)).toEqual(['auth/logout.flow', 'main.flow']);
      expect(editor.core.openFlow()?.path).toBe('main.flow');
    }
  });

  it('answers a click on its badge with the same offer, and goes on to what was asked once told to', async () => {
    const editor = await openWorkspace({ 'auth/login.flow': null, 'auth/login.flow.canvas.json': null });
    const { view } = editor.core;
    const [badge] = nodeBadges(view.model, topNode(editor, 'Login'), false, true);
    await editor.click(badge);
    await editor.chooseMenuItem('Create auth/login.flow');
    expect(editor.workspace.file('auth/login.flow')).toContain('name: Login');
    expect(framePaths(editor)).toEqual(['auth/login.flow']);
  });

  it('opens the file it was told to create', async () => {
    const editor = await openWorkspace({ 'auth/login.flow': null, 'auth/login.flow.canvas.json': null });
    void editor.core.openExpand(topNode(editor, 'Login'));
    await editor.settle();
    await editor.chooseMenuItem('Create auth/login.flow');
    expect(editor.core.openFlow()?.path).toBe('auth/login.flow');
    expect(editor.core.trail().map((entry) => entry.path)).toEqual(['main.flow']);
  });

  it('stops being broken when a file is created there by hand', async () => {
    const editor = await openWorkspace({ 'auth/login.flow': null, 'auth/login.flow.canvas.json': null });
    editor.core.createFlowFile('auth/login.flow');
    await editor.settle();
    editor.core.openFlowFromSidebar('main.flow');
    await editor.settle();
    expect(badgeKinds(editor, 'Login')).toEqual(['open', 'inline']);
  });

  it('treats a missing graph block the same way, and makes it in one undo step when told to', async () => {
    const editor = await openWorkspace({ 'main.flow': MAIN.replace('[Login](auth/login.flow)', 'Steps') });
    const before = editor.workspace.file('main.flow');
    expect(badgeKinds(editor, 'Login')).toEqual(['broken']);
    void editor.core.openExpand(topNode(editor, 'Login'));
    await editor.settle();
    expect(editor.workspace.file('main.flow')).toBe(before);
    await editor.chooseMenuItem('Create subgraph Steps');
    expect(graphBlockNames(parseFlow(editor.workspace.file('main.flow')!))).toEqual(['Steps']);
    expect(editor.core.openFlow()?.scope).toBe('Steps');
    editor.core.undo();
    await editor.settle();
    expect(graphBlockNames(parseFlow(editor.workspace.file('main.flow')!))).toEqual([]);
  });
});

describe('moving a flow to another folder', () => {
  it('carries its layer, the links to it and the links from it', async () => {
    const editor = await openWorkspace();
    expect(await editor.core.renameFlowFile('auth/login.flow', '/login')).toBeNull();
    await editor.settle();
    expect(flowsIn(editor)).toEqual(['auth/logout.flow', 'login.flow', 'main.flow']);
    expect(editor.workspace.file('login.flow.canvas.json')).toContain('diamond');
    expect(editor.workspace.file('auth/login.flow.canvas.json')).toBeNull();
    expect(expandOnDisk(editor, 'main.flow', 'Login')).toBe('[Login](login.flow)');
    expect(expandOnDisk(editor, 'login.flow', 'Form')).toBe('[Out](auth/logout.flow)');
  });

  it('keeps an unfolded frame unfolded, and the open flow open', async () => {
    const editor = await openWorkspace();
    await unfoldLogin(editor);
    await editor.core.moveFlowFile('auth/login.flow', 'deep/er');
    await editor.settle();
    expect(framePaths(editor)).toEqual(['deep/er/login.flow']);
    await editor.core.moveFlowFile('main.flow', 'auth');
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('auth/main.flow');
    expect(expandOnDisk(editor, 'auth/main.flow', 'Login')).toBe('[Login](../deep/er/login.flow)');
    expect(framePaths(editor)).toEqual(['deep/er/login.flow']);
    expect(editor.core.workspaceFiles()).toEqual(['auth/logout.flow', 'auth/main.flow', 'deep/er/login.flow']);
  });

  it('is put back by Undo, links and all', async () => {
    const editor = await openWorkspace();
    await editor.core.moveFlowFile('auth/login.flow', '');
    await editor.settle();
    await pressLastNoticeAction(editor);
    expect(flowsIn(editor)).toEqual(['auth/login.flow', 'auth/logout.flow', 'main.flow']);
    expect(expandOnDisk(editor, 'main.flow', 'Login')).toBe('[Login](auth/login.flow)');
    expect(expandOnDisk(editor, 'auth/login.flow', 'Form')).toBe('[Out](logout.flow)');
  });

  it('still respells links when another flow is opened straight after', async () => {
    const editor = await openWorkspace();
    await editor.core.renameFlowFile('auth/logout.flow', 'bye');
    editor.core.openFlowFromSidebar('auth/login.flow');
    await editor.settle();
    expect(expandOnDisk(editor, 'auth/login.flow', 'Form')).toBe('[Out](bye.flow)');
  });

  it('writes an edit made while the move is under way to where the file went', async () => {
    const editor = await openWorkspace({}, 'auth/login.flow');
    const moving = editor.core.renameFlowFile('auth/login.flow', '/login');
    editor.core.renameNodeAction(topNode(editor, 'Form'), 'Edited');
    editor.core.session.flush();
    await moving;
    await editor.settle();
    expect(editor.workspace.file('login.flow')).toContain('Edited');
    expect(editor.workspace.file('auth/login.flow')).toBeNull();
  });
});

describe('going back through the browser\'s history', () => {
  it('opens the flow, and steps out of a dive that came through it', async () => {
    const editor = await openWorkspace();
    void editor.core.openExpand(topNode(editor, 'Login'));
    await editor.settle();
    expect(editor.core.trail()).toHaveLength(1);
    void editor.core.openFlowFromAddress('main.flow');
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('main.flow');
    expect(editor.core.trail()).toHaveLength(0);
  });

  it('keeps the flow on screen when the one asked for is gone', async () => {
    const editor = await openWorkspace();
    await editor.core.openFlowFromAddress('nowhere.flow');
    expect(editor.core.openFlow()?.path).toBe('main.flow');
  });

  it('shows only the last of two flows asked for at once', async () => {
    const editor = await openWorkspace();
    void editor.core.openFlowFromAddress('auth/login.flow');
    void editor.core.openFlowFromAddress('auth/logout.flow');
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('auth/logout.flow');
  });
});

describe('a write the workspace refuses', () => {
  it('is said, counts as unsaved, and is written again when asked', async () => {
    const editor = await openWorkspace();
    editor.core.renameNodeAction(topNode(editor, 'Other'), 'Renamed');
    expect(editor.core.hasUnsavedChanges()).toBe(true);
    await editor.settle();
    expect(editor.core.hasUnsavedChanges()).toBe(false);

    editor.workspace.refuseLastWriteOf('main.flow', MAIN, 'The disk is full.');
    expect(editor.core.hasUnsavedChanges()).toBe(true);
    expect(editor.notices.at(-1)?.text).toContain('The disk is full.');
    await pressLastNoticeAction(editor);
    expect(editor.workspace.file('main.flow')).toContain('Renamed');
    expect(editor.core.hasUnsavedChanges()).toBe(false);
  });

  it('does not close a new flow that never reached the disk', async () => {
    const editor = await openWorkspace();
    editor.core.createFlowFile('fresh.flow');
    await editor.settle();
    editor.workspace.refuseLastWriteOf('fresh.flow', null, 'The disk is full.');
    editor.workspace.reportFiles();
    await editor.settle();
    expect(editor.core.openFlow()?.path).toBe('fresh.flow');
  });
});
