import { describe, expect, it } from 'vitest';
import { adoptOrphanedEdgeLooks, followOutsideEdit } from '../src/shared/canvas-layer-reconcile.js';
import { parseCanvasLayer, type CanvasLayer } from '../src/shared/canvas-layer.js';
import { lintCanvasLayer } from '../src/shared/canvas-layer-lint.js';
import { parseFlow } from '../src/shared/flow-format.js';

const FLOW = `---
name: demo
---

context: Auth
  pos: 0, 0, 500, 300
  nodes:
    - Start
    - Check

Start
  id: start
  pos: 20, 20, 180, 80
  expand: Steps
  on_error: -> Done
  -> Check : "go"
  -> Done

Check
  id: check
  pos: 280, 20, 180, 80
  -> Done : "ok"

Done
  id: done
  pos: 600, 20, 180, 80

graph: Steps
  First
    id: first
    pos: 0, 0, 160, 72
`;

function layerOf(content: object): CanvasLayer {
  return parseCanvasLayer(JSON.stringify({ format: 'grafd-canvas/1', ...content }));
}

function staleEntriesOf(layer: CanvasLayer, flow: string): string[] {
  const text = JSON.stringify({ format: 'grafd-canvas/1', edges: layer.edges, regions: layer.regions, drawings: layer.drawings });
  return lintCanvasLayer(text, flow).filter((diagnostic) => diagnostic.severity === 'info').map((diagnostic) => diagnostic.rule);
}

describe('an edge relabelled outside the editor', () => {
  it('keeps its look, from the layer and the edited file alone', () => {
    const layer = layerOf({ edges: { 'start -> #check : "go"': { color: 'red', bend: [0.5, 0.2] } } });
    const edited = FLOW.replace('-> Check : "go"', '-> Check : "proceed"');

    expect(adoptOrphanedEdgeLooks(layer, parseFlow(edited))).toBe(true);
    expect(layer.edges).toEqual({ 'start -> #check : "proceed"': { color: 'red', bend: [0.5, 0.2] } });
    expect(staleEntriesOf(layer, edited)).toEqual([]);
  });

  it('keeps it when its label is taken away, or given for the first time', () => {
    const unlabelled = layerOf({ edges: { 'start -> #check : "go"': { color: 'red' } } });
    adoptOrphanedEdgeLooks(unlabelled, parseFlow(FLOW.replace('-> Check : "go"', '-> Check')));
    expect(Object.keys(unlabelled.edges)).toEqual(['start -> #check']);

    const labelled = layerOf({ edges: { 'start -> #done': { line: 'dotted' } } });
    adoptOrphanedEdgeLooks(labelled, parseFlow(FLOW.replace('  -> Done\n', '  -> Done : "finish"\n')));
    expect(Object.keys(labelled.edges)).toEqual(['start -> #done : "finish"']);
  });

  it('is left alone when another edge already has the look it would take', () => {
    const layer = layerOf({ edges: { 'start -> #check : "go"': { color: 'red' }, 'start -> #check : "proceed"': { color: 'blue' } } });
    const edited = FLOW.replace('-> Check : "go"', '-> Check : "proceed"');

    expect(adoptOrphanedEdgeLooks(layer, parseFlow(edited))).toBe(false);
    expect(layer.edges['start -> #check : "proceed"']).toEqual({ color: 'blue' });
  });

  it('is left alone when two unstyled edges between the same nodes could each be it', () => {
    const layer = layerOf({ edges: { 'start -> #check : "go"': { color: 'red' } } });
    const edited = FLOW.replace('-> Check : "go"', '-> Check : "one"\n  -> Check : "two"');

    expect(adoptOrphanedEdgeLooks(layer, parseFlow(edited))).toBe(false);
    expect(Object.keys(layer.edges)).toEqual(['start -> #check : "go"']);
  });

  it('does not pass its look to an edge that goes somewhere else', () => {
    const layer = layerOf({ edges: { 'check -> #done : "ok"': { color: 'red' } } });
    const edited = FLOW.replace('-> Done : "ok"', '-> Start : "ok"');

    expect(adoptOrphanedEdgeLooks(layer, parseFlow(edited))).toBe(false);
  });

  it('changes nothing in a layer with no look left behind', () => {
    const layer = layerOf({ edges: { 'start -> #check : "go"': { color: 'red' }, 'start on_error': { color: 'blue' } } });
    const edges = layer.edges;

    expect(adoptOrphanedEdgeLooks(layer, parseFlow(FLOW))).toBe(false);
    expect(layer.edges).toBe(edges);
  });
});

describe('a file edited outside the editor while it is open', () => {
  it('takes a renamed region\'s look to its new name, known by the nodes it still lists', () => {
    const layer = layerOf({ regions: { Auth: { color: 'blue', fill: 'dots' } } });
    const edited = FLOW.replace('context: Auth', 'context: Login');

    expect(followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited))).toBe(true);
    expect(layer.regions).toEqual({ Login: { color: 'blue', fill: 'dots' } });
  });

  it('knows a renamed region by its area when its members changed too', () => {
    const layer = layerOf({ regions: { Auth: { color: 'blue' } } });
    const edited = FLOW.replace('context: Auth', 'context: Login').replace('    - Check\n', '');

    followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited));
    expect(Object.keys(layer.regions)).toEqual(['Login']);
  });

  it('re-files a renamed graph block\'s drawings, known by the nodes it still holds', () => {
    const layer = layerOf({ drawings: [{ id: 'note', kind: 'text', graph: 'Steps', text: 'Inside', box: [0, 100, 60, 25] }] });
    const edited = FLOW.replace('expand: Steps', 'expand: Stages').replace('graph: Steps', 'graph: Stages');

    expect(followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited))).toBe(true);
    expect(layer.drawings[0].graph).toBe('Stages');
    expect(staleEntriesOf(layer, edited)).toEqual([]);
  });

  it('follows a relabel in the same edit', () => {
    const layer = layerOf({ edges: { 'check -> #done : "ok"': { color: 'green' } }, regions: { Auth: { color: 'blue' } } });
    const edited = FLOW.replace('context: Auth', 'context: Login').replace('-> Done : "ok"', '-> Done : "fine"');

    followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited));
    expect(layer.edges).toEqual({ 'check -> #done : "fine"': { color: 'green' } });
    expect(layer.regions).toEqual({ Login: { color: 'blue' } });
  });

  it('tells a relabelled edge from one that ran unstyled between the same nodes all along', () => {
    const twoBetween = FLOW.replace('  -> Check : "go"\n', '  -> Check : "go"\n  -> Check : "also"\n');
    const layer = layerOf({ edges: { 'start -> #check : "go"': { color: 'red' } } });
    const edited = twoBetween.replace('-> Check : "go"', '-> Check : "proceed"');

    expect(followOutsideEdit(layer, parseFlow(twoBetween), parseFlow(edited))).toBe(true);
    expect(layer.edges).toEqual({ 'start -> #check : "proceed"': { color: 'red' } });
  });

  it('leaves a look where it is when what it was given to was deleted, not renamed', () => {
    const layer = layerOf({ regions: { Auth: { color: 'blue' } } });
    const edited = FLOW.replace(/context: Auth\n  pos: 0, 0, 500, 300\n  nodes:\n    - Start\n    - Check\n\n/, '');

    expect(followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited))).toBe(false);
    expect(layer.regions).toEqual({ Auth: { color: 'blue' } });
  });

  it('leaves both looks where they are when two renamed regions cannot be told apart', () => {
    const twoAlike = FLOW.replace('Start\n  id: start', 'context: Other\n  nodes:\n    - Start\n    - Check\n\nStart\n  id: start');
    const layer = layerOf({ regions: { Auth: { color: 'blue' }, Other: { color: 'red' } } });
    const edited = twoAlike.replace('context: Auth\n  pos: 0, 0, 500, 300', 'context: One').replace('context: Other', 'context: Two');

    expect(followOutsideEdit(layer, parseFlow(twoAlike), parseFlow(edited))).toBe(false);
    expect(Object.keys(layer.regions).sort()).toEqual(['Auth', 'Other']);
  });

  it('changes nothing when the edit renamed nothing', () => {
    const layer = layerOf({ regions: { Auth: { color: 'blue' } }, edges: { 'start -> #check : "go"': { color: 'red' } } });
    const edited = FLOW.replace('pos: 600, 20, 180, 80', 'pos: 640, 60, 180, 80');

    expect(followOutsideEdit(layer, parseFlow(FLOW), parseFlow(edited))).toBe(false);
  });
});
