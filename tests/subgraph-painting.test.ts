// An unfolded frame paints whatever its graph holds. A graph with no nodes yet can still hold
// drawings and regions — the pen and the region tool both work inside an empty frame — so only a
// graph with nothing in it at all shows the empty-subgraph hint in their place.

import { beforeAll, describe, expect, it, type Mock } from 'vitest';
import { parseFlow } from '../src/shared/flow-format.js';
import { buildModel } from '../src/client/flow-doc.js';
import { dressModel } from '../src/client/model-visuals.js';
import { ExpansionLayer } from '../src/client/canvas/expansion.js';
import { addTextDrawing } from '../src/shared/canvas-drawings.js';
import { TEXT_KIND } from '../src/shared/canvas-text.js';
import { emptyCanvasLayer, type CanvasLayer } from '../src/shared/canvas-layer.js';
import { createCanvasMock, stubCanvasGlobals } from './canvas-mock.js';

const FLOW_PATH = 'main.flow';
const EMPTY_SUBGRAPH_HINT = 'empty subgraph';

const HOST_OF_EMPTY_GRAPH = `---
name: Host
---

Host
  id: host-1
  pos: 0, 0, 200, 88
  expand: Empty
`;

let CanvasView: typeof import('../src/client/canvas/canvas-view.js').CanvasView;

beforeAll(async () => {
  stubCanvasGlobals();
  ({ CanvasView } = await import('../src/client/canvas/canvas-view.js'));
});

function textsPaintedWithHostUnfolded(layer: CanvasLayer): string[] {
  const canvas = createCanvasMock();
  const context = canvas.getContext('2d') as unknown as Record<string, Mock>;
  const painted: string[] = [];
  context.fillText.mockImplementation((text: string) => painted.push(text));
  const expansions = new ExpansionLayer({
    onNeedsRender: () => {},
    readExternalFile: async () => null,
    layerFor: (path) => (path === FLOW_PATH ? layer : null),
  });
  expansions.restoreOpen(['host-1']);
  const view = new CanvasView(canvas, {} as unknown as ConstructorParameters<typeof CanvasView>[1], expansions);
  const model = buildModel(parseFlow(HOST_OF_EMPTY_GRAPH), null);
  model.sourcePath = FLOW_PATH;
  view.setModel(dressModel(model, layer));
  view.requestRender();
  return painted;
}

describe('painting an unfolded subgraph without nodes', () => {
  it('paints the drawings made inside it instead of the empty-subgraph hint', () => {
    const layer = emptyCanvasLayer();
    addTextDrawing(layer, {
      kind: TEXT_KIND, id: 'note', graph: 'Empty', color: null, text: 'Inside', box: { x: 0, y: 0, w: 60, h: 25 }, size: 20, wrap: false,
    });

    const painted = textsPaintedWithHostUnfolded(layer);

    expect(painted).toContain('Inside');
    expect(painted).not.toContain(EMPTY_SUBGRAPH_HINT);
  });

  it('shows the empty-subgraph hint when nothing at all is in it', () => {
    expect(textsPaintedWithHostUnfolded(emptyCanvasLayer())).toContain(EMPTY_SUBGRAPH_HINT);
  });
});
