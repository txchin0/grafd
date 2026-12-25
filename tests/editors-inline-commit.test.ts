// The inline title editors commit when focus is lost to a canvas click: main.ts wires
// canvasClicked to editors.closeAll(), which runs during pointerdown — before the browser
// fires the input's blur — so the close itself must commit or the typed name is silently
// dropped and the canvas redraws the old one.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseFlow, setProp, type ContextBlock, type ContextItem, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { nodesIn, type ModelEdge } from '../src/client/flow-doc.js';
import type { CanvasView, RegionTarget } from '../src/client/canvas/canvas-view.js';
import { createEditors, type EditorContext, type Editors } from '../src/client/editors.js';

const FLOW = `---
name: Demo
---

context: Zone
  pos: 0, 0, 800, 600
  nodes:
    - A

A
  id: a-1
  pos: 100, 100, 200, 88
  -> B : "next"
`;

const PLACEMENT = { rect: { x: 0, y: 0, w: 100, h: 20 }, fontPx: 13, align: 'center', color: '#000', screenScale: 1 };

interface ElementHarness {
  element: Record<string, any>;
  // Every handler of a type, run in the order they were added.
  listeners: Record<string, (event: any) => void>;
}

// Stands in for the browser's own class, which `instanceof` checks on a text field ask for.
class StubTextInput {
  type = 'text';
}

function createElementHarness(prototype: object = Object.prototype): ElementHarness {
  const listeners: Record<string, (event: any) => void> = {};
  return {
    listeners,
    element: Object.assign(Object.create(prototype), {
      type: 'text',
      value: '',
      checked: false,
      textContent: '',
      style: { setProperty: vi.fn() },
      dataset: {},
      setAttribute: vi.fn(),
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
      addEventListener: vi.fn((type: string, handler: (event: any) => void) => {
        const earlier = listeners[type];
        listeners[type] = (event) => {
          earlier?.(event);
          handler(event);
        };
      }),
      blur: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
      append: vi.fn(),
      replaceChildren: vi.fn(),
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
      appendChild: vi.fn(),
      getBoundingClientRect: () => ({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      }),
      offsetWidth: 200,
      offsetHeight: 100,
      scrollHeight: 40,
    }),
  };
}

const ELEMENT_IDS = [
  'canvas-container',
  'inspector',
  'inspector-title',
  'inspector-close',
  'node-editor',
  'ne-title',
  'ne-description',
  'ne-description-note',
  'ne-expand',
  'ne-on-error',
  'ne-updates',
  'ne-entrypoint',
  'ne-expand-options',
  'ne-reference-rows',
  'ne-add-reference',
  'ne-open-expand',
  'ne-inline-expand',
  'ne-delete',
  'ne-updates-options',
  'ne-updates-error',
  'ne-contexts',
  'region-editor',
  're-name',
  're-name-error',
  're-description',
  're-reference-rows',
  're-add-reference',
  're-member-list',
  're-delete',
  're-color',
  're-fill-color',
  're-fill',
  'edge-editor',
  'ee-label',
  'ee-inner-source',
  'ee-inner-target',
  'ee-data',
  'ee-data-rows',
  'ee-add-field',
  'ee-delete',
  'ne-shape',
  'ne-text-size',
  'ee-color',
  'ee-line',
  'ee-start-head',
  'ee-end-head',
  'ee-straighten',
  'ee-reset-ends',
  'title-editor',
  'description-editor',
  'text-drawing-editor',
  'region-name-editor',
  'region-name-input',
  'region-name-error',
];

let harnesses: Map<string, ElementHarness>;
let editors: Editors;
let context: ReturnType<typeof createContextStub>;
let node: FlowNode;
let region: RegionTarget;
let edge: ModelEdge;

function createContextStub() {
  const view = {
    hiddenTitles: { nodeId: null, descriptionNodeId: null, regionName: null, drawingId: null },
    titlePlacementOf: vi.fn(() => PLACEMENT),
    descriptionPlacementOf: vi.fn(() => ({ ...PLACEMENT, lineHeight: 16 })),
    regionTitlePlacementOfTarget: vi.fn(() => PLACEMENT),
    worldRectToScreen: vi.fn((rect: Rect) => ({ ...rect })),
    requestRender: vi.fn(),
    rect: vi.fn((shown: FlowNode) => shown.pos),
    edgeBounds: vi.fn((edge: ModelEdge) => edge.from.pos),
    regionRectOfBlock: vi.fn((block: ContextBlock) => block.pos),
    viewportSize: vi.fn(() => ({ width: 1280, height: 800 })),
    pointerOrViewportCenter: vi.fn(() => ({ x: 640, y: 400 })),
    worldToScreen: vi.fn((point: { x: number; y: number }) => point),
  };
  return {
    view,
    findNode: vi.fn((nodeId: string) => (nodeId === node?.id ? node : null)),
    findEdge: vi.fn((reference: ModelEdge) => reference),
    applyEdgeLabelEdit: vi.fn(),
    renameNode: vi.fn((_node: FlowNode, requestedName: string) => requestedName),
    renameRegion: vi.fn(() => null),
    applyEdit: vi.fn(),
    applyEditNow: vi.fn(),
    applyExpandEdit: vi.fn((_node: FlowNode, value: string) => value),
    expandOptions: vi.fn(() => []),
    descriptionOf: vi.fn(() => ''),
    applyDescriptionEdit: vi.fn(),
    previewDescription: vi.fn(),
    applyDescriptionEditInPlace: vi.fn(),
    describedFileOf: vi.fn(() => null),
    referencesOf: vi.fn(() => []),
    applyReferencesEdit: vi.fn(),
    linkContext: vi.fn(() => ({ projectRoot: null, editorLinkScheme: 'none' })),
    ensureExpandTarget: vi.fn(async () => {}),
    ensureInnerTargets: vi.fn(async () => {}),
    ensureInnerSources: vi.fn(async () => {}),
    openExpand: vi.fn(),
    toggleExpand: vi.fn(),
    deleteNodes: vi.fn(),
    innerTargetOptions: vi.fn(() => []),
    innerSourceOptions: vi.fn(() => []),
    readableContexts: vi.fn(() => []),
    selectMember: vi.fn(),
    deleteRegion: vi.fn(),
    regionDescriptionOf: vi.fn(() => ''),
    applyRegionDescriptionEdit: vi.fn(),
    regionReferencesOf: vi.fn(() => []),
    applyRegionReferencesEdit: vi.fn(),
    shapeOf: vi.fn(() => 'rectangle'),
    applyShapeEdit: vi.fn(),
    textSizeOf: vi.fn(() => 'medium'),
    applyTextSizeEdit: vi.fn(),
    edgeStyleOf: vi.fn(() => ({ color: null, line: null, startHead: 'none', endHead: 'arrow', bend: null })),
    applyEdgeStyleEdit: vi.fn(),
    regionStyleOf: vi.fn(() => ({ color: null, fillColor: null, fill: 'hachure' })),
    applyRegionStyleEdit: vi.fn(),
    commitText: vi.fn(),
  } as unknown as EditorContext;
}

beforeEach(() => {
  harnesses = new Map(ELEMENT_IDS.map((id) => [id, createElementHarness(StubTextInput.prototype)]));
  vi.stubGlobal('HTMLInputElement', StubTextInput);
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('document', {
    getElementById: (id: string) => harnesses.get(id)?.element ?? null,
    createElement: () => createElementHarness().element,
    createElementNS: () => createElementHarness().element,
  });
  context = createContextStub();
  editors = createEditors(context);

  const doc = parseFlow(FLOW);
  node = nodesIn(doc.items)[0];
  const block = (doc.items.find((item) => item.kind === 'context') as ContextItem).block;
  region = { block, doc, path: null };
  edge = { from: node, spec: node.edges[0], kind: 'flow' };
});

function harness(id: string): ElementHarness {
  return harnesses.get(id)!;
}

describe('inline title editor commit on canvas click', () => {
  it('commits a typed node title when the canvas click closes the editor', () => {
    editors.openTitleEditor(node);
    harness('title-editor').element.value = 'Renamed Node';
    editors.closeAll();
    expect(context.renameNode).toHaveBeenCalledWith(node, 'Renamed Node');
  });

  it('commits a typed region name when the canvas click closes the editor', () => {
    editors.openRegionNameEditor(region);
    harness('region-name-input').element.value = 'Renamed Zone';
    editors.closeAll();
    expect(context.renameRegion).toHaveBeenCalledWith(region, 'Renamed Zone');
  });

  it('commits exactly once when the input blur lands after the close', () => {
    editors.openTitleEditor(node);
    const input = harness('title-editor');
    input.element.value = 'Renamed Node';
    editors.closeAll();
    input.listeners.blur({});
    expect(context.renameNode).toHaveBeenCalledTimes(1);
    expect(context.renameNode).toHaveBeenCalledWith(node, 'Renamed Node');
  });

  it('commits on a plain blur when no canvas click closed the editor', () => {
    editors.openTitleEditor(node);
    const input = harness('title-editor');
    input.element.value = 'Renamed Node';
    input.listeners.blur({});
    expect(context.renameNode).toHaveBeenCalledWith(node, 'Renamed Node');
  });

  it('still reverts on Escape instead of committing', () => {
    editors.openTitleEditor(node);
    const input = harness('title-editor');
    input.element.value = 'Renamed Node';
    input.listeners.keydown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(context.renameNode).not.toHaveBeenCalled();
  });

  it('dismisses a refused region name without reopening it under the stray click', () => {
    const renameRegion = vi.fn(() => ({ rejected: 'taken' }));
    editors.openRegionNameEditor(region, renameRegion);
    harness('region-name-input').element.value = 'Taken Zone';
    editors.closeAll();
    expect(renameRegion).toHaveBeenCalledTimes(1);
    const panel = harness('region-name-editor').element;
    expect(panel.classList.add).toHaveBeenCalledWith('hidden');
    expect(panel.classList.remove).toHaveBeenCalledTimes(1);
  });
});

describe('inline text editor', () => {
  const REQUEST = { kind: 'new' as const, frameHost: null, topLeft: { x: 0, y: 0 }, fontPx: 20, color: null };
  let graphIsShown: boolean;

  beforeEach(() => {
    graphIsShown = true;
    Object.assign(context.view, {
      view: { x: 0, y: 0, scale: 1 },
      graphTransformUnder: () => (graphIsShown ? { scale: 1, tx: 0, ty: 0 } : null),
      lineMeasurer: () => (line: string) => line.length * 10,
    });
    editors.openTextEditor(REQUEST);
    harness('text-drawing-editor').element.value = 'typed';
  });

  // Whatever takes the text's place on the canvas away — a frame folding, a file changing on disk —
  // closes the editor, and closing it any way at all writes what was typed.
  const waysToClose: [string, () => void][] = [
    ['a canvas click', () => editors.closeAll()],
    ['losing focus', () => harness('text-drawing-editor').listeners.blur({})],
    ['Escape', () => harness('text-drawing-editor').listeners.keydown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })],
    ['a repaint that no longer shows its graph', () => { graphIsShown = false; editors.reposition(); }],
    ['a rebuilt document that no longer shows its graph', () => { graphIsShown = false; editors.refreshFromDoc(); }],
    ['more typing after its graph went', () => { graphIsShown = false; harness('text-drawing-editor').listeners.input({}); }],
  ];
  for (const [way, close] of waysToClose) {
    it(`writes what was typed when it is closed by ${way}`, () => {
      close();
      editors.closeAll();
      expect(context.commitText).toHaveBeenCalledTimes(1);
      expect(context.commitText).toHaveBeenCalledWith(REQUEST, 'typed');
    });
  }
});

describe('inline description editor', () => {
  const ctrlEnter = { key: 'Enter', ctrlKey: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const plainEnter = { key: 'Enter', ctrlKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };

  function openWith(typed: string): ElementHarness {
    editors.openDescriptionEditor(node);
    const textarea = harness('description-editor');
    textarea.element.value = typed;
    return textarea;
  }

  it('commits the typed description when the canvas click closes the editor', () => {
    openWith('Charges the card');
    editors.closeAll();
    expect(context.applyDescriptionEditInPlace).toHaveBeenCalledWith(node, 'Charges the card');
  });

  it('commits exactly once when the blur lands after the close', () => {
    const textarea = openWith('Charges the card');
    editors.closeAll();
    textarea.listeners.blur({});
    expect(context.applyDescriptionEditInPlace).toHaveBeenCalledTimes(1);
  });

  it('keeps line breaks, tidying the whitespace around them', () => {
    openWith('\n  Charges   the card \n\nRetries twice\n\n');
    editors.closeAll();
    expect(context.applyDescriptionEditInPlace).toHaveBeenCalledWith(node, 'Charges the card\n\nRetries twice');
  });

  it('leaves a plain Enter to the textarea as a new line', () => {
    const textarea = openWith('First line');
    textarea.listeners.keydown(plainEnter);
    expect(context.applyDescriptionEditInPlace).not.toHaveBeenCalled();
    expect(plainEnter.preventDefault).not.toHaveBeenCalled();
  });

  it('commits on Ctrl+Enter', () => {
    const textarea = openWith('Charges the card');
    textarea.listeners.keydown(ctrlEnter);
    expect(context.applyDescriptionEditInPlace).toHaveBeenCalledWith(node, 'Charges the card');
  });

  it('commits on Escape, as free text does', () => {
    const textarea = openWith('Charges the card');
    textarea.listeners.keydown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(context.applyDescriptionEditInPlace).toHaveBeenCalledWith(node, 'Charges the card');
  });

  it('writes nothing when the description is left as it was', () => {
    context.descriptionOf = vi.fn(() => 'Charges the card');
    openWith('Charges the card ');
    editors.closeAll();
    expect(context.applyDescriptionEditInPlace).not.toHaveBeenCalled();
  });

  it('hides the painted description only while it is open', () => {
    openWith('Charges the card');
    expect(context.view.hiddenTitles.descriptionNodeId).toBe(node.id);
    editors.closeAll();
    expect(context.view.hiddenTitles.descriptionNodeId).toBeNull();
  });
});

describe('the docked inspector', () => {
  function pressIn(id: string, key: string, modifiers: object = {}): void {
    const event = { key, target: harness(id).element, stopPropagation: vi.fn(), preventDefault: vi.fn(), ...modifiers };
    harness('inspector').listeners.keydown(event);
  }

  function type(id: string, value: string): void {
    harness('inspector').listeners.focusin({ target: harness(id).element });
    harness(id).element.value = value;
  }

  const dockedSide = () => harness('canvas-container').element.dataset.inspector;

  it('opens on a node, region or edge and closes with its button', () => {
    for (const [open, title] of [
      [() => editors.openNodeEditor(node), 'Node'],
      [() => editors.openRegionEditor(region), 'Region'],
      [() => editors.openEdgeEditor(edge), 'Edge'],
    ] as const) {
      open();
      expect(harness('inspector-title').element.textContent).toBe(title);
      expect(dockedSide()).toBeDefined();
      harness('inspector-close').listeners.click({});
      expect(dockedSide()).toBeUndefined();
    }
  });

  it('puts the caret in an edge label only when asked to', () => {
    editors.openEdgeEditor(edge);
    expect(harness('ee-label').element.value).toBe('next');
    expect(harness('ee-label').element.focus).not.toHaveBeenCalled();
    editors.openEdgeEditor(edge, { focusLabel: true });
    expect(harness('ee-label').element.focus).toHaveBeenCalledTimes(1);
    expect(harness('ee-label').element.select).toHaveBeenCalledTimes(1);
  });

  it('drops a title typed into it on Escape and saves one on closing', () => {
    editors.openNodeEditor(node);
    type('ne-title', 'Half typed');
    pressIn('ne-title', 'Escape');
    expect(context.renameNode).not.toHaveBeenCalled();
    expect(dockedSide()).toBeUndefined();

    editors.openNodeEditor(node);
    type('ne-title', 'Renamed Node');
    editors.closeAll();
    expect(context.renameNode).toHaveBeenCalledWith(node, 'Renamed Node');
  });

  it('drops an edge label typed into it on Escape', () => {
    editors.openEdgeEditor(edge, { focusLabel: true });
    type('ee-label', 'Half typed');
    pressIn('ee-label', 'Escape');
    expect(context.applyEdgeLabelEdit).not.toHaveBeenCalled();
  });

  it('shows a label changed behind it, so closing never writes the old one back', () => {
    editors.openEdgeEditor(edge);
    edge.spec.label = 'relabelled elsewhere';
    editors.refreshFromDoc();
    editors.closeAll();
    expect(context.applyEdgeLabelEdit).not.toHaveBeenCalled();
  });

  it('renames a region, or says why not and keeps what was typed', () => {
    editors.openRegionEditor(region);
    const name = harness('re-name');
    expect(name.element.value).toBe('Zone');
    name.element.value = 'Payments';
    name.listeners.change({});
    expect(context.renameRegion).toHaveBeenCalledWith(region, 'Payments');

    context.renameRegion = vi.fn(() => ({ rejected: 'taken' }));
    name.element.value = 'Taken';
    name.listeners.change({});
    expect(harness('re-name-error').element.textContent).toBe('taken');
    editors.refreshFromDoc();
    expect(name.element.value).toBe('Taken');
    name.listeners.input({});
    expect(harness('re-name-error').element.textContent).toBe('');
  });

  it('says whose description it is when a file is described rather than the node', () => {
    editors.openNodeEditor(node);
    expect(harness('ne-description-note').element.textContent).toBe('');
    context.describedFileOf = vi.fn(() => 'login.flow');
    editors.refreshFromDoc();
    expect(harness('ne-description-note').element.textContent).toMatch(/^This is login\.flow's own description\./);
  });

  it('writes a bare node name typed as an error handler as an edge to it', () => {
    context.applyEdit = vi.fn((_node: FlowNode, mutation: () => void) => mutation());
    editors.openNodeEditor(node);
    harness('ne-on-error').element.value = 'Show Error';
    editors.closeAll();
    expect(node.props).toContainEqual({ key: 'on_error', value: '-> Show Error' });
  });

  it('leaves an error handler nobody touched as the file spells it', () => {
    setProp(node, 'on_error', 'Show Error');
    editors.openNodeEditor(node);
    editors.closeAll();
    expect(context.applyEdit).not.toHaveBeenCalled();
  });
});
