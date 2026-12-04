// When a .flow's commit carries its canvas layer along. A layer is serialized whole to be
// committed, pasted images and all, so a commit that has nothing of the layer to carry must not
// touch it — and one that has must, in the same undo step.

import { describe, expect, it, vi } from 'vitest';
import { CanvasLayerStore } from '../src/client/canvas-layer-store.js';
import { createCanvasLayerSync } from '../src/client/canvas-layer-sync.js';
import { EditSession } from '../src/client/edit-session.js';
import * as FlowDoc from '../src/client/flow-doc.js';
import { canvasLayerPathOf } from '../src/shared/canvas-layer.js';

const PATH = 'main.flow';
const LAYER_PATH = canvasLayerPathOf(PATH);
const FLOW = `---
name: demo
---

Start
  id: start
  pos: 0, 0, 180, 80
  -> Done : "go"

Done
  id: done
  pos: 300, 0, 180, 80
`;
const STYLED_EDGE = 'start -> #done : "go"';
const LAYER = JSON.stringify({ format: 'grafd-canvas/1', nodes: { start: { shape: 'diamond' } }, edges: { [STYLED_EDGE]: { color: 'red' } } });

function createSyncHarness() {
  const files = new Map<string, string>();
  const store = new CanvasLayerStore({ readFile: async () => null, onLoaded: () => {} });
  let session: EditSession;
  const sync = createCanvasLayerSync(() => session, store);
  session = new EditSession({
    writeFile: (path, text) => files.set(path, text),
    deleteFile: (path) => files.delete(path),
    adoptDocument: () => {},
    adoptLayer: (flowPath, layer) => store.adopt(flowPath, layer),
    retargetDocument: () => {},
    observer: sync.observer,
  });
  const doc = session.adoptText(PATH, FLOW);
  session.adoptLayerText(PATH, LAYER);
  const layerCommits = vi.spyOn(session, 'commit').mockName('commit');
  const committedLayer = () => layerCommits.mock.calls.some(([path]) => path === LAYER_PATH);
  const nodeNamed = (name: string) => FlowDoc.allNodes(doc).find((node) => node.name === name)!;
  return { session, sync, files, doc, nodeNamed, committedLayer, owner: { doc, path: PATH } };
}

describe('a .flow commit and its canvas layer', () => {
  it('leaves the layer alone when the edit re-keyed nothing it holds', () => {
    const { session, nodeNamed, committedLayer, files } = createSyncHarness();
    nodeNamed('Done').pos!.x = 640;
    session.commit(PATH);

    expect(files.has(PATH)).toBe(true);
    expect(committedLayer()).toBe(false);
    expect(files.has(LAYER_PATH)).toBe(false);
  });

  it('writes the layer with the edit that re-keys a look, as one undo step', () => {
    const { session, nodeNamed, files } = createSyncHarness();
    nodeNamed('Start').edges[0].label = 'proceed';
    session.commit(PATH);

    expect(Object.keys(JSON.parse(files.get(LAYER_PATH)!).edges)).toEqual(['start -> #done : "proceed"']);
    expect(session.undoDepth).toBe(1);
    session.undo();
    expect(Object.keys(JSON.parse(files.get(LAYER_PATH)!).edges)).toEqual([STYLED_EDGE]);
  });

  it('writes the layer when a copy made in the same edit put its look there', () => {
    const { session, sync, owner, doc, nodeNamed, files } = createSyncHarness();
    const captured = sync.captureVisuals(owner, [nodeNamed('Start')]);
    const [copy] = FlowDoc.duplicateNodes(doc.items, [nodeNamed('Start')], { x: 24, y: 24 });
    sync.applyCapturedVisuals(owner, [copy], captured);
    session.commit(PATH);

    expect(JSON.parse(files.get(LAYER_PATH)!).nodes[copy.id!]).toEqual({ shape: 'diamond' });
    expect(session.undoDepth).toBe(1);
  });

  it('does not write the layer again for the next edit, once that copy is committed', () => {
    const { session, sync, owner, doc, nodeNamed, committedLayer } = createSyncHarness();
    const captured = sync.captureVisuals(owner, [nodeNamed('Start')]);
    const [copy] = FlowDoc.duplicateNodes(doc.items, [nodeNamed('Start')], { x: 24, y: 24 });
    sync.applyCapturedVisuals(owner, [copy], captured);
    session.commit(PATH);
    expect(committedLayer()).toBe(true);

    vi.mocked(session.commit).mockClear();
    nodeNamed('Done').pos!.y = 200;
    session.commit(PATH);
    expect(committedLayer()).toBe(false);
  });
});
