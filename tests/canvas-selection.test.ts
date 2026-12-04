import { describe, expect, it } from 'vitest';
import {
  CanvasSelection,
  selectedDrawing,
  selectedEdge,
  selectedNode,
  selectedRegion,
  type SelectionResolvers,
} from '../src/client/canvas/canvas-selection.js';
import { buildModel, type FlowModel, type ModelEdge } from '../src/client/flow-doc.js';
import { parseFlow } from '../src/shared/flow-format.js';

const FLOW = `---
name: demo
---

context: Zone
  nodes:
    - Start

Start
  id: start
  pos: 0, 0, 180, 80
  -> Done

Done
  id: done
  pos: 300, 0, 180, 80
`;

function modelOf(text = FLOW): FlowModel {
  return buildModel(parseFlow(text), null);
}

const keepEverything: SelectionResolvers = {
  node: (item) => item,
  edge: (item) => item,
  region: (item) => item,
  drawing: (item) => item,
};

describe('a canvas selection', () => {
  it('holds every kind of thing in the order it was selected, each once', () => {
    const model = modelOf();
    const [start, done] = model.nodes;
    const selection = new CanvasSelection();
    selection.add(selectedNode(done));
    selection.add(selectedRegion(model.contexts[0]));
    selection.add(selectedNode(start));
    selection.add(selectedNode(done));

    expect(selection.size).toBe(3);
    expect(selection.nodes()).toEqual([done, start]);
    expect(selection.regions()).toEqual([model.contexts[0]]);
    expect([...selection.kinds()].sort()).toEqual(['node', 'region']);
    expect(selection.countOf('node')).toBe(2);
    expect(selection.countOf('drawing')).toBe(0);
  });

  it('knows an edge by what identifies it, not by the object a rebuild made for it', () => {
    const model = modelOf();
    const edge = model.edges[0];
    const rebuilt: ModelEdge = { ...edge };
    const selection = new CanvasSelection();
    selection.add(selectedEdge(edge));

    expect(selection.has(selectedEdge(rebuilt))).toBe(true);
    selection.add(selectedEdge(rebuilt));
    expect(selection.size).toBe(1);
    selection.remove(selectedEdge(rebuilt));
    expect(selection.isEmpty).toBe(true);
  });

  it('holds a drawing once per model it is shown in', () => {
    const shownHere = modelOf();
    const shownThere = modelOf();
    const selection = new CanvasSelection();
    selection.add(selectedDrawing({ model: shownHere, id: 'stroke' }, 'here'));
    selection.add(selectedDrawing({ model: shownHere, id: 'stroke' }, 'here'));
    selection.add(selectedDrawing({ model: shownThere, id: 'stroke' }, 'there'));

    expect(selection.drawings()).toEqual([{ model: shownHere, id: 'stroke' }, { model: shownThere, id: 'stroke' }]);
  });

  it('says when it is one thing, and when it is all of one kind', () => {
    const model = modelOf();
    const selection = new CanvasSelection();
    expect(selection.sole()).toBeNull();
    expect(selection.isOnly('node')).toBe(false);

    selection.add(selectedNode(model.nodes[0]));
    expect(selection.sole()).toEqual(selectedNode(model.nodes[0]));
    expect(selection.isOnly('node')).toBe(true);

    selection.add(selectedNode(model.nodes[1]));
    expect(selection.sole()).toBeNull();
    expect(selection.isOnly('node')).toBe(true);

    selection.add(selectedRegion(model.contexts[0]));
    expect(selection.isOnly('node')).toBe(false);
  });

  it('is cleared and replaced whole, whatever kinds it held', () => {
    const model = modelOf();
    const selection = new CanvasSelection();
    selection.add(selectedNode(model.nodes[0]));
    selection.add(selectedEdge(model.edges[0]));
    selection.add(selectedDrawing({ model, id: 'stroke' }, 'here'));

    selection.replaceWith([selectedRegion(model.contexts[0]), selectedRegion(model.contexts[0])]);
    expect(selection.all()).toEqual([selectedRegion(model.contexts[0])]);

    selection.clear();
    expect(selection.isEmpty).toBe(true);
  });
});

describe('resolving a selection against rebuilt models', () => {
  it('replaces each thing with what its resolver finds and drops what is gone', () => {
    const before = modelOf();
    const after = modelOf();
    const selection = new CanvasSelection();
    selection.add(selectedNode(before.nodes[0]));
    selection.add(selectedNode(before.nodes[1]));
    selection.add(selectedRegion(before.contexts[0]));

    selection.resolve({
      ...keepEverything,
      node: (item) => (item.node.name === 'Start' ? selectedNode(after.nodes[0]) : null),
      region: () => selectedRegion(after.contexts[0]),
    });

    expect(selection.nodes()).toEqual([after.nodes[0]]);
    expect(selection.nodes()[0]).toBe(after.nodes[0]);
    expect(selection.regions()[0]).toBe(after.contexts[0]);
  });

  it('keeps two things that resolve to the same one only once', () => {
    const model = modelOf();
    const selection = new CanvasSelection();
    selection.add(selectedNode(model.nodes[0]));
    selection.add(selectedNode(model.nodes[1]));

    selection.resolve({ ...keepEverything, node: () => selectedNode(model.nodes[0]) });

    expect(selection.nodes()).toEqual([model.nodes[0]]);
  });

  it('leaves the selection exactly as it was when every resolver keeps what it is given', () => {
    const model = modelOf();
    const selection = new CanvasSelection();
    selection.add(selectedNode(model.nodes[0]));
    selection.add(selectedEdge(model.edges[0]));
    const held = [...selection.all()];

    selection.resolve(keepEverything);

    expect(selection.all()).toEqual(held);
    selection.all().forEach((item, index) => expect(item).toBe(held[index]));
  });
});
