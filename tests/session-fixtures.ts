// The workspace the random sessions start from. It holds one of every kind of thing a press can
// land on — nodes inside and outside regions, a drawn region whose member updates it, one sized by
// its members and one nested inside another that lists its member too, edges,
// a subgraph host, an edge to a node that does not exist yet (drawn as a ghost), loose strokes and
// a group of them, text loose, wrapped, inside a region, inside a subgraph and grouped with a
// stroke, images placed the same ways, a free arrow loose and one inside a subgraph, an edge
// with a pinned end, and a look of their own on a node, on every region and on edges with and
// without a label, to a ghost and inside a subgraph — so that a sequence of gestures has every
// pairing of kind and destination within reach, and every edit that re-keys a look has one to
// carry. One node expands into a second file, with a region and drawings of its own, so that what is
// done inside its frame is an edit to a document nobody opened. A kind added to the canvas belongs here too, or no session ever touches it; the coverage
// test in editor-sessions.test.ts fails until one is.

import { parseFlow, serializeFlow } from '../src/shared/flow-format.js';
import { canvasLayerPathOf, parseCanvasLayer, serializeCanvasLayer } from '../src/shared/canvas-layer.js';

export const SESSION_FLOW_PATH = 'main.flow';
export const SESSION_SUBFLOW_PATH = 'sub.flow';

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const SESSION_FLOW = `---
name: Session
---

context: Drawn
  pos: 0, 0, 700, 360
  nodes:
    - Alpha
    - Beta

context: Nested
  pos: 384, 88, 256, 152
  nodes:
    - Beta

context: Loose
  nodes:
    - Gamma

Alpha
  id: alpha-1
  pos: 80, 120, 180, 80
  updates: [Drawn]
  -> Beta : "next"
  -> Gamma

Beta
  id: beta-1
  pos: 420, 120, 180, 80
  -> Delta

Gamma
  id: gamma-1
  pos: 80, 600, 180, 80

Delta
  id: delta-1
  pos: 900, 300, 180, 80
  expand: Delta
  -> Gamma : "back"
  -> Missing

External
  id: external-1
  pos: 80, 900, 180, 80
  expand: [Sub](sub.flow)

graph: Delta
  Inner
    id: inner-1
    pos: 0, 0, 160, 72
    -> Second

  Second
    id: second-1
    pos: 260, 0, 160, 72
`;

const SESSION_SUBFLOW = `---
name: Sub
---

context: Outer
  pos: 0, 0, 300, 180
  nodes:
    - Kept

Kept
  id: kept-1
  pos: 60, 50, 160, 72
  -> Free : "out"

Free
  id: free-1
  pos: 400, 50, 160, 72
`;

const SESSION_SUBFLOW_LAYER = {
  format: 'grafd-canvas/1',
  nodes: { 'free-1': { shape: 'rounded' } },
  edges: { 'kept-1 -> #free-1 : "out"': { color: 'red' } },
  regions: { Outer: { color: 'green' } },
  drawings: [
    { id: 'sub-stroke', kind: 'stroke', width: 'medium', points: [[360, 160], [420, 200], [500, 190]] },
  ],
};

const SESSION_LAYER = {
  format: 'grafd-canvas/1',
  nodes: { 'beta-1': { shape: 'diamond' } },
  edges: {
    'beta-1 -> #delta-1': { startAngle: 180 },
    'alpha-1 -> #beta-1 : "next"': { color: 'red' },
    'delta-1 -> #gamma-1 : "back"': { line: 'dotted', endHead: 'triangle' },
    'delta-1 -> Missing': { color: 'blue' },
    'inner-1 -> #second-1': { color: 'green' },
  },
  regions: { Drawn: { color: 'blue' }, Nested: { fill: 'dots' }, Loose: { color: 'green', fillColor: 'yellow', fill: 'solid' } },
  drawings: [
    { id: 'loose-stroke', kind: 'stroke', width: 'medium', points: [[460, 560], [520, 600], [600, 620], [680, 610]] },
    { id: 'grouped-a', kind: 'stroke', width: 'thin', points: [[1300, 100], [1360, 140], [1420, 120]] },
    { id: 'grouped-b', kind: 'stroke', width: 'thick', points: [[1300, 220], [1380, 260], [1440, 240]] },
    { id: 'inside-region', kind: 'stroke', width: 'medium', points: [[300, 260], [360, 300], [420, 280]] },
    { id: 'loose-text', kind: 'text', text: 'A note', box: [760, 640, 70, 25] },
    { id: 'region-text', kind: 'text', color: 'blue', text: 'Two\nlines', box: [280, 30, 60, 50] },
    { id: 'inner-text', kind: 'text', graph: 'Delta', text: 'Inside', box: [0, 120, 60, 25] },
    { id: 'captioned', kind: 'text', text: 'Caption', box: [1300, 420, 80, 25] },
    { id: 'wrapped-text', kind: 'text', text: 'Several words wrapped', box: [760, 720, 90, 75], size: 20, wrap: true },
    { id: 'underline', kind: 'stroke', width: 'thin', points: [[1300, 455], [1380, 455]] },
    { id: 'loose-image', kind: 'image', box: [960, 560, 80, 60], src: ONE_PIXEL_PNG },
    { id: 'region-image', kind: 'image', box: [560, 260, 70, 50], src: ONE_PIXEL_PNG },
    { id: 'inner-image', kind: 'image', graph: 'Delta', box: [80, 120, 60, 40], src: ONE_PIXEL_PNG },
    { id: 'pictured', kind: 'image', box: [1500, 100, 80, 60], src: ONE_PIXEL_PNG },
    { id: 'picture-frame', kind: 'stroke', width: 'thin', points: [[1500, 175], [1580, 175]] },
    { id: 'loose-arrow', kind: 'arrow', points: [[1100, 640], [1240, 560]] },
    { id: 'inner-arrow', kind: 'arrow', graph: 'Delta', width: 'thin', endHead: 'triangle', points: [[180, 120], [260, 160]] },
  ],
  groups: [
    { id: 'pair', members: [{ kind: 'drawing', id: 'grouped-a' }, { kind: 'drawing', id: 'grouped-b' }] },
    { id: 'mixed', members: [{ kind: 'drawing', id: 'captioned' }, { kind: 'drawing', id: 'underline' }] },
    { id: 'framed', members: [{ kind: 'drawing', id: 'pictured' }, { kind: 'drawing', id: 'picture-frame' }] },
  ],
};

// Canonical text, as the editor itself would write it, so that a file the session never touched
// and one it rewrote are compared on equal terms.
export function sessionWorkspaceFiles(): Record<string, string> {
  return {
    ...canonicalFiles(SESSION_FLOW_PATH, SESSION_FLOW, SESSION_LAYER),
    ...canonicalFiles(SESSION_SUBFLOW_PATH, SESSION_SUBFLOW, SESSION_SUBFLOW_LAYER),
  };
}

function canonicalFiles(path: string, flow: string, layer: object): Record<string, string> {
  return {
    [path]: serializeFlow(parseFlow(flow)),
    [canvasLayerPathOf(path)]: serializeCanvasLayer(parseCanvasLayer(JSON.stringify(layer)))!,
  };
}
