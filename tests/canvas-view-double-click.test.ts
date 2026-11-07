// Double-clicking a subgraph node dives into it, so the hit test that decides which node
// counts as one has to agree with the badges: any node carrying `expand`, including nodes
// that only exist inside an unfolded frame. Off its title, a double-click on a node edits its
// description instead — on a node that dives, only from where the description is drawn.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseFlow } from '../src/shared/flow-format.js';
import { buildModel } from '../src/client/flow-doc.js';
import { ExpansionLayer } from '../src/client/canvas/expansion.js';
import type { CanvasActions } from '../src/client/canvas/canvas-view.js';
import { createCanvasMock, createExpansionLayer, stubCanvasGlobals } from './canvas-mock.js';

const DASHBOARD_FLOW = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../.grafd/dashboard.flow'),
  'utf8',
);

const NESTED_FLOW = `Host
  id: host-1
  pos: 0, 0, 400, 300
  expand: Middle

graph: Middle
  Inner Subgraph
    id: inner-1
    pos: 100, 100, 200, 88
    expand: Deep

graph: Deep
  Leaf
    pos: 0, 0, 120, 60
`;

let CanvasView: typeof import('../src/client/canvas/canvas-view.js').CanvasView;

beforeAll(async () => {
  stubCanvasGlobals();
  ({ CanvasView } = await import('../src/client/canvas/canvas-view.js'));
  vi.spyOn(CanvasView.prototype, 'requestRender').mockImplementation(() => {});
});

function createView(layer: ExpansionLayer = createExpansionLayer()) {
  return new CanvasView(createCanvasMock(), {} as unknown as ConstructorParameters<typeof CanvasView>[1], layer);
}

function modelOf(text: string) {
  const doc = parseFlow(text);
  const model = buildModel(doc, null);
  model.sourceDoc = doc;
  model.sourcePath = 'dashboard.flow';
  return model;
}

function centerOf({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return { x: x + w / 2, y: y + h / 2 };
}

describe('CanvasView subgraphToOpenAt', () => {
  it('reports the node under the point when it expands a subgraph', () => {
    const model = modelOf(DASHBOARD_FLOW);
    const view = createView();
    view.setModel(model);

    const host = model.nodes.find((candidate) => candidate.name === 'Handle Logout Button')!;
    expect(view.subgraphToOpenAt(centerOf(host.pos!))).toBe(host);
  });

  it('reports nothing for a plain node or for empty canvas', () => {
    const model = modelOf(DASHBOARD_FLOW);
    const view = createView();
    view.setModel(model);

    const plain = model.nodes.find((candidate) => candidate.name === 'Fetch User Profile')!;
    expect(view.subgraphToOpenAt(centerOf(plain.pos!))).toBeNull();
    expect(view.subgraphToOpenAt({ x: -500, y: -500 })).toBeNull();
  });

  it('reports nothing while the preference is off', () => {
    const model = modelOf(DASHBOARD_FLOW);
    const view = createView();
    view.doubleClickOpensSubgraph = false;
    view.setModel(model);

    const host = model.nodes.find((candidate) => candidate.name === 'Handle Logout Button')!;
    expect(view.subgraphToOpenAt(centerOf(host.pos!))).toBeNull();
  });

  it('reaches a subgraph node nested inside an unfolded frame', () => {
    const model = modelOf(NESTED_FLOW);
    const expansions = createExpansionLayer();
    const view = createView(expansions);
    view.setModel(model);

    const host = model.nodes.find((candidate) => candidate.name === 'Host')!;
    expansions.restoreOpen([host.id!]);
    expansions.layout(model, performance.now());
    expansions.collectLoci(model);

    const expansion = model.display!.expansions.get(host)!;
    const inner = expansion.subModel.nodes.find((candidate) => candidate.name === 'Inner Subgraph')!;
    const innerCenter = centerOf(inner.pos!);
    const { scale, tx, ty } = expansion.transform;

    expect(view.subgraphToOpenAt({ x: innerCenter.x * scale + tx, y: innerCenter.y * scale + ty })).toBe(inner);
  });
});

// A plain node and one that dives, both tall enough that their bodies reach well below the
// description band.
const DESCRIBED_FLOW = `Charge Card
  id: charge-1
  pos: 0, 0, 240, 200
  description: "Calls the gateway"

Checkout
  id: checkout-1
  pos: 400, 0, 240, 200
  description: "The whole checkout"
  expand: Checkout

graph: Checkout
  Pay
    pos: 0, 0, 120, 60
`;

function stubActions(): CanvasActions {
  const handlers = ['editNodeTitle', 'editNodeDescription', 'editRegionTitle', 'editEdge', 'editText', 'openExpand', 'quickCreateNode'];
  return Object.fromEntries(handlers.map((name) => [name, vi.fn()])) as unknown as CanvasActions;
}

function doubleClickAt(canvas: HTMLCanvasElement, point: { x: number; y: number }): void {
  const calls = (canvas.addEventListener as unknown as {
    mock: { calls: [string, (event: unknown) => void][] };
  }).mock.calls;
  const listener = calls.find(([name]) => name === 'dblclick')![1];
  listener({ button: 0, clientX: point.x, clientY: point.y, shiftKey: false, detail: 2 });
}

// The identity camera makes screen and world coordinates the same.
function describedCanvas(text = DESCRIBED_FLOW, layer: ExpansionLayer = createExpansionLayer()) {
  const model = modelOf(text);
  const actions = stubActions();
  const canvas = createCanvasMock();
  const view = new CanvasView(canvas, actions, layer);
  view.setModel(model);
  const nodeNamed = (name: string) => model.nodes.find((candidate) => candidate.name === name)!;
  return { model, actions, canvas, view, nodeNamed };
}

function bottomOf({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return { x: x + w / 2, y: y + h - 8 };
}

describe('double-clicking a node off its title', () => {
  it('edits the description from anywhere on a plain node', () => {
    const { actions, canvas, nodeNamed } = describedCanvas();
    const charge = nodeNamed('Charge Card');
    doubleClickAt(canvas, bottomOf(charge.pos!));
    expect(actions.editNodeDescription).toHaveBeenCalledWith(charge);
    expect(actions.editNodeTitle).not.toHaveBeenCalled();
  });

  it('still renames from the title', () => {
    const { actions, canvas, view, nodeNamed } = describedCanvas();
    const charge = nodeNamed('Charge Card');
    doubleClickAt(canvas, centerOf(view.titlePlacementOf(charge)!.rect));
    expect(actions.editNodeTitle).toHaveBeenCalledWith(charge);
    expect(actions.editNodeDescription).not.toHaveBeenCalled();
  });

  it('edits the description of a node that dives only from its description band', () => {
    const { actions, canvas, view, nodeNamed } = describedCanvas();
    const checkout = nodeNamed('Checkout');
    doubleClickAt(canvas, centerOf(view.descriptionPlacementOf(checkout)!.rect));
    expect(actions.editNodeDescription).toHaveBeenCalledWith(checkout);
    expect(actions.openExpand).not.toHaveBeenCalled();
  });

  it('dives from the rest of the body of a node that dives', () => {
    const { actions, canvas, nodeNamed } = describedCanvas();
    const checkout = nodeNamed('Checkout');
    doubleClickAt(canvas, bottomOf(checkout.pos!));
    expect(actions.openExpand).toHaveBeenCalledWith(checkout);
    expect(actions.editNodeDescription).not.toHaveBeenCalled();
  });

  it('edits the description from anywhere on it once double-click no longer dives', () => {
    const { actions, canvas, view, nodeNamed } = describedCanvas();
    view.doubleClickOpensSubgraph = false;
    const checkout = nodeNamed('Checkout');
    doubleClickAt(canvas, bottomOf(checkout.pos!));
    expect(actions.editNodeDescription).toHaveBeenCalledWith(checkout);
  });

  it('offers a one-line band under the title of a node with no description', () => {
    const { view, nodeNamed } = describedCanvas('Bare\n  id: bare-1\n  pos: 0, 0, 240, 120\n');
    const bare = nodeNamed('Bare');
    const title = view.titlePlacementOf(bare)!.rect;
    const description = view.descriptionPlacementOf(bare)!;
    expect(description.rect.y).toBeGreaterThanOrEqual(title.y + title.h);
    expect(description.rect.h).toBe(description.lineHeight);
  });

  it('never edits a description from an unfolded frame, which draws none', () => {
    const expansions = createExpansionLayer();
    const { model, actions, canvas, view, nodeNamed } = describedCanvas(NESTED_FLOW, expansions);
    const host = nodeNamed('Host');
    expansions.restoreOpen([host.id!]);
    expansions.layout(model, performance.now());
    expansions.collectLoci(model);

    const { inner } = model.display!.expansions.get(host)!;
    const emptyInterior = { x: inner.x + inner.w - 2, y: inner.y + inner.h - 2 };
    expect(view.hitNodeDescription(emptyInterior)).toBeNull();
    doubleClickAt(canvas, emptyInterior);
    expect(actions.editNodeDescription).not.toHaveBeenCalled();
  });
});
