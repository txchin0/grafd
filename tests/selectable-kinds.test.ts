import { describe, expect, it } from 'vitest';
import {
  CanvasSelection,
  selectedDrawing,
  selectedEdge,
  selectedNode,
  selectedRegion,
  type SelectedKind,
} from '../src/client/canvas/canvas-selection.js';
import {
  copiedCountsOf,
  deleteLabelFor,
  duplicateLabelFor,
  kindCountsOf,
  selectionIsCopyable,
} from '../src/client/selectable-kinds.js';
import { buildModel } from '../src/client/flow-doc.js';
import { parseFlow } from '../src/shared/flow-format.js';

const MODEL = buildModel(parseFlow(`---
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
`), null);

function counts(entries: [SelectedKind, number][]): Map<SelectedKind, number> {
  return new Map(entries);
}

function selectionOf(...kinds: SelectedKind[]): CanvasSelection {
  const selection = new CanvasSelection();
  kinds.forEach((kind, index) => {
    if (kind === 'node') selection.add(selectedNode(MODEL.nodes[index % MODEL.nodes.length]));
    else if (kind === 'edge') selection.add(selectedEdge(MODEL.edges[0]));
    else if (kind === 'region') selection.add(selectedRegion(MODEL.contexts[0]));
    else selection.add(selectedDrawing({ model: MODEL, id: `drawing-${index}` }, 'top'));
  });
  return selection;
}

describe('what a Delete entry says', () => {
  it('names the one kind of thing it takes, counted', () => {
    expect(deleteLabelFor(counts([['node', 1]]))).toBe('Delete node');
    expect(deleteLabelFor(counts([['edge', 3]]))).toBe('Delete 3 edges');
    expect(deleteLabelFor(counts([['drawing', 2]]))).toBe('Delete 2 drawings');
  });

  it('says what deleting regions leaves in place', () => {
    expect(deleteLabelFor(counts([['region', 1]]))).toBe('Delete region (keeps its nodes)');
    expect(deleteLabelFor(counts([['region', 2]]))).toBe('Delete 2 regions (keeps their nodes)');
  });

  it('counts items when it takes more than one kind of thing, and promises to keep nothing', () => {
    expect(deleteLabelFor(counts([['node', 2], ['region', 1], ['drawing', 2]]))).toBe('Delete 5 items');
  });
});

describe('what a Duplicate entry says', () => {
  it('is plain for one thing and counted for more', () => {
    expect(duplicateLabelFor(counts([['region', 1]]))).toBe('Duplicate');
    expect(duplicateLabelFor(counts([['node', 3]]))).toBe('Duplicate 3 nodes');
    expect(duplicateLabelFor(counts([['node', 1], ['drawing', 1]]))).toBe('Duplicate 2 items');
  });
});

describe('what of a selection a copy carries', () => {
  it('counts each kind selected', () => {
    expect(kindCountsOf(selectionOf('node', 'node', 'edge', 'drawing'))).toEqual(counts([['node', 2], ['edge', 1], ['drawing', 1]]));
  });

  it('leaves an edge to the nodes it joins', () => {
    expect(copiedCountsOf(selectionOf('node', 'edge'))).toEqual(counts([['node', 1]]));
    expect(selectionIsCopyable(selectionOf('node', 'edge'))).toBe(true);
    expect(selectionIsCopyable(selectionOf('edge'))).toBe(false);
    expect(selectionIsCopyable(selectionOf())).toBe(false);
  });

  it('carries nodes, regions and drawings on their own', () => {
    for (const kind of ['node', 'region', 'drawing'] as const) expect(selectionIsCopyable(selectionOf(kind))).toBe(true);
  });
});
