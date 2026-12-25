// Restyling drawings already on the canvas, and what the pen's style rows offer and show.

import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DRAWING_STYLE,
  DRAWING_STYLE_FIELDS,
  drawingOf,
  drawingStyleFieldsOf,
  setDrawingStyle,
  type CanvasDrawing,
} from '../src/shared/canvas-drawings.js';
import { canvasLayerPathOf, parseCanvasLayer, type CanvasLayer } from '../src/shared/canvas-layer.js';
import { lintCanvasLayer } from '../src/shared/canvas-layer-lint.js';
import { defaultColorShown, drawingsAPickRestyles, styleFieldsOffered, styleShown } from '../src/client/draw-style-panel.js';
import { createHeadlessEditor, disposeHeadlessEditor } from './editor-harness.js';

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const DRAWINGS = [
  { id: 'stroke', kind: 'stroke', points: [[0, 0], [40, 10]] },
  { id: 'text', kind: 'text', text: 'Note', box: [0, 40, 60, 25] },
  { id: 'image', kind: 'image', box: [0, 80, 40, 30], src: ONE_PIXEL_PNG },
  { id: 'arrow', kind: 'arrow', points: [[0, 140], [80, 140]] },
  { id: 'later', kind: 'a kind of the future', color: 'red', anything: [1, 2] },
];
const EVERY_ID = new Set(DRAWINGS.map((drawing) => drawing.id));

function layerOfDrawings(): CanvasLayer {
  return parseCanvasLayer(JSON.stringify({ format: 'grafd-canvas/1', drawings: DRAWINGS }));
}

function stored(layer: CanvasLayer, id: string): Record<string, unknown> {
  return layer.drawings.find((drawing) => drawing.id === id)!;
}

function drawn(layer: CanvasLayer, id: string): CanvasDrawing {
  return drawingOf(stored(layer, id))!;
}

afterEach(() => disposeHeadlessEditor());

describe('the look each kind of drawing has', () => {
  it('is a colour and a width for a stroke, a colour for text, nothing for an image, all of it for an arrow', () => {
    expect(drawingStyleFieldsOf('stroke')).toEqual(['color', 'width']);
    expect(drawingStyleFieldsOf('text')).toEqual(['color']);
    expect(drawingStyleFieldsOf('image')).toEqual([]);
    expect(drawingStyleFieldsOf('arrow')).toEqual([...DRAWING_STYLE_FIELDS]);
  });
});

describe('restyling drawings', () => {
  it('gives each drawing the fields of a pick its kind has, and leaves it the rest', () => {
    const layer = layerOfDrawings();
    setDrawingStyle(layer, EVERY_ID, { color: 'blue', width: 'thick', line: 'dashed', startHead: 'dot', endHead: 'triangle' });

    expect(stored(layer, 'stroke')).toMatchObject({ color: 'blue', width: 'thick' });
    expect(stored(layer, 'stroke')).not.toHaveProperty('line');
    expect(stored(layer, 'text')).toMatchObject({ color: 'blue' });
    expect(stored(layer, 'text')).not.toHaveProperty('width');
    expect(stored(layer, 'image')).toEqual(DRAWINGS[2]);
    expect(drawn(layer, 'arrow')).toMatchObject({ color: 'blue', width: 'thick', line: 'dashed', startHead: 'dot', endHead: 'triangle' });
  });

  it('never writes a default, so a drawing put back as it was reads as it did', () => {
    const layer = layerOfDrawings();
    setDrawingStyle(layer, EVERY_ID, { color: 'blue', width: 'thick', line: 'dotted', endHead: 'none' });
    setDrawingStyle(layer, EVERY_ID, { ...DEFAULT_DRAWING_STYLE });

    expect(layer.drawings).toEqual(DRAWINGS);
  });

  it('leaves a drawing of a kind it does not know exactly as written', () => {
    const layer = layerOfDrawings();
    setDrawingStyle(layer, EVERY_ID, { color: 'blue' });
    expect(stored(layer, 'later')).toEqual(DRAWINGS[4]);
  });

  it('writes only what the layer linter accepts', () => {
    const layer = layerOfDrawings();
    setDrawingStyle(layer, EVERY_ID, { color: 'green', width: 'thin', line: 'dashed', startHead: 'bar', endHead: 'diamond' });
    const text = JSON.stringify({ format: 'grafd-canvas/1', drawings: layer.drawings });
    expect(lintCanvasLayer(text, '---\nname: demo\n---\n')).toEqual([]);
  });
});

describe("the pen's style rows", () => {
  const layer = layerOfDrawings();
  const [stroke, text, image, arrow] = ['stroke', 'text', 'image', 'arrow'].map((id) => drawn(layer, id));

  it('offer what the tool in hand draws', () => {
    expect([...styleFieldsOffered('draw', [])]).toEqual(['color', 'width']);
    expect([...styleFieldsOffered('text', [])]).toEqual(['color']);
    expect([...styleFieldsOffered('arrow', [])]).toEqual([...DRAWING_STYLE_FIELDS]);
    expect(styleFieldsOffered('select', []).size).toBe(0);
    expect(styleFieldsOffered('node', []).size).toBe(0);
  });

  it('offer what the selected drawings have, and nothing for images alone', () => {
    expect([...styleFieldsOffered('select', [text])]).toEqual(['color']);
    expect([...styleFieldsOffered('select', [stroke, text])]).toEqual(['color', 'width']);
    expect(styleFieldsOffered('select', [arrow, image]).has('endHead')).toBe(true);
    expect(styleFieldsOffered('select', [image]).size).toBe(0);
  });

  it('stand for the colour that will be drawn when none is picked', () => {
    expect(defaultColorShown('draw', [])).toBe('ink');
    expect(defaultColorShown('text', [])).toBe('ink');
    expect(defaultColorShown('arrow', [])).toBe('edge');
    expect(defaultColorShown('select', [arrow])).toBe('edge');
    expect(defaultColorShown('select', [image, stroke, arrow])).toBe('ink');
    expect(defaultColorShown('draw', [arrow])).toBe('ink');
    expect(defaultColorShown('text', [arrow])).toBe('edge');
  });

  it('leave the selection out while the pen or the arrow tool is in hand', () => {
    expect(drawingsAPickRestyles('draw', [arrow])).toEqual([]);
    expect([...styleFieldsOffered('draw', [arrow])]).toEqual(['color', 'width']);
    expect(drawingsAPickRestyles('text', [arrow])).toEqual([arrow]);
  });

  it('show how the first selected drawing with each field is drawn, and the pen for the rest', () => {
    const pen = { ...DEFAULT_DRAWING_STYLE, color: 'red', width: 'thick' as const, endHead: 'dot' as const };
    const blueStroke = { ...stroke, color: 'blue', width: 'thin' as const };

    expect(styleShown(pen, 'select', [image, blueStroke])).toEqual({ ...pen, color: 'blue', width: 'thin' });
    expect(styleShown(pen, 'draw', [blueStroke])).toEqual(pen);
    expect(styleShown(pen, 'select', [])).toEqual(pen);
  });
});

describe('a pick from the pen\'s style rows', () => {
  const FLOW_PATH = 'main.flow';
  const LAYER_PATH = canvasLayerPathOf(FLOW_PATH);
  const FILES = {
    [FLOW_PATH]: '---\nname: demo\n---\n\nStart\n  id: start\n  pos: 400, 400, 180, 80\n',
    [LAYER_PATH]: JSON.stringify({ format: 'grafd-canvas/1', drawings: DRAWINGS.slice(0, 4) }),
  };

  async function openWithArrowSelected() {
    const editor = await createHeadlessEditor(FILES, { open: FLOW_PATH });
    await editor.click({ x: 40, y: 140 });
    return editor;
  }

  function arrowOnDisk(editor: Awaited<ReturnType<typeof openWithArrowSelected>>): Record<string, unknown> {
    return JSON.parse(editor.workspace.file(LAYER_PATH)!).drawings.find((drawing: { id: string }) => drawing.id === 'arrow');
  }

  it('restyles the selected arrow, sets the pen, and is one undo step that touches no .flow', async () => {
    const editor = await openWithArrowSelected();
    const flowBefore = editor.workspace.file(FLOW_PATH);
    const layerBefore = editor.workspace.file(LAYER_PATH);

    editor.core.pickDrawingStyle({ line: 'dashed' });
    editor.core.pickDrawingStyle({ endHead: 'triangle' });
    await editor.settle();

    expect(arrowOnDisk(editor)).toMatchObject({ line: 'dashed', endHead: 'triangle' });
    expect(editor.core.view.drawStyle).toMatchObject({ line: 'dashed', endHead: 'triangle' });
    expect(editor.workspace.file(FLOW_PATH)).toBe(flowBefore);
    expect(editor.core.session.undoDepth).toBe(2);

    editor.core.undo();
    editor.core.undo();
    await editor.settle();
    expect(JSON.parse(editor.workspace.file(LAYER_PATH)!)).toEqual(JSON.parse(layerBefore!));
  });

  it('only sets the pen while the arrow tool is in hand', async () => {
    const editor = await openWithArrowSelected();
    const layerBefore = editor.workspace.file(LAYER_PATH);

    editor.setTool('arrow');
    editor.core.pickDrawingStyle({ width: 'thick' });
    await editor.settle();

    expect(editor.workspace.file(LAYER_PATH)).toBe(layerBefore);
    expect(editor.core.view.drawStyle.width).toBe('thick');
  });

  it('draws the next arrow with the pen as picked', async () => {
    const editor = await createHeadlessEditor(FILES, { open: FLOW_PATH });
    editor.setTool('arrow');
    editor.core.pickDrawingStyle({ line: 'dotted' });
    editor.core.pickDrawingStyle({ startHead: 'dot' });
    await editor.drag([{ x: 900, y: 900 }, { x: 940, y: 930 }, { x: 1000, y: 960 }]);

    const arrows = JSON.parse(editor.workspace.file(LAYER_PATH)!).drawings.filter((drawing: { kind: string }) => drawing.kind === 'arrow');
    expect(arrows).toHaveLength(2);
    expect(arrows[1]).toMatchObject({ line: 'dotted', startHead: 'dot' });
  });
});
