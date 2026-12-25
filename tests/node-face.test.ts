// A node's title, description, badges and marks never collide, whatever its shape, its size, how
// large its text is and how much it has to say.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseFlow, quoteDescription, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { emptyCanvasLayer, NODE_SHAPES, NODE_TEXT_SIZES, setNodeShape, setNodeTextSize, type NodeShape, type NodeTextSize } from '../src/shared/canvas-layer.js';
import { setRegionStyle } from '../src/shared/canvas-region-style.js';
import { shapeContainsPoint } from '../src/shared/shape-text-box.js';
import { buildModel, displayRectOf, type FlowModel } from '../src/client/flow-doc.js';
import { dressModel } from '../src/client/model-visuals.js';
import { badgeRect, layOutNodeFace, textInkRects, type NodeFace } from '../src/client/canvas/node-face.js';
import { proportionalContext } from './proportional-context.js';
import { createExpansionLayer } from './canvas-mock.js';

interface Subject {
  title: string;
  description: string;
  shape: NodeShape;
  textSize: NodeTextSize;
  size: { w: number; h: number };
  regions: string[];
  expands: boolean;
  isEntry: boolean;
  handlesErrors: boolean;
  updatesRegions: boolean;
  linkIsBroken: boolean;
}

const words = fc.array(fc.constantFrom('Is', 'the', 'payment', 'authenticated', 'or', 'pending', 'review?'), { minLength: 1, maxLength: 12 })
  .map((list) => list.join(' '));

const subject: fc.Arbitrary<Subject> = fc.record({
  title: words,
  description: fc.oneof(fc.constant(''), words),
  shape: fc.constantFrom(...NODE_SHAPES),
  textSize: fc.constantFrom(...NODE_TEXT_SIZES),
  size: fc.record({ w: fc.integer({ min: 120, max: 420 }), h: fc.integer({ min: 64, max: 320 }) }),
  regions: fc.uniqueArray(fc.constantFrom('Auth', 'Payments', 'A very long region name'), { maxLength: 3 }),
  expands: fc.boolean(),
  isEntry: fc.boolean(),
  handlesErrors: fc.boolean(),
  updatesRegions: fc.boolean(),
  linkIsBroken: fc.boolean(),
});

function modelOf(described: Subject): { model: FlowModel; node: FlowNode } {
  const { size, regions } = described;
  const lines = [
    ...regions.flatMap((name) => [`context: ${name}`, '  nodes:', `    - ${described.title}`, '']),
    described.title,
    '  id: subject',
    `  pos: 40, 60, ${size.w}, ${size.h}`,
    ...(described.description ? [`  description: ${quoteDescription(described.description)}`] : []),
    ...(described.expands ? ['  expand: Inside'] : []),
    ...(described.handlesErrors ? ['  on_error: -> Failed'] : []),
    ...(described.updatesRegions && regions.length > 0 ? [`  updates: [${regions.join(', ')}]`] : []),
    '',
    'Other',
    '  id: other',
    '  pos: 900, 900, 200, 88',
    ...(described.isEntry ? [] : [`  -> ${described.title}`]),
    '',
  ];
  const layer = emptyCanvasLayer();
  setNodeShape(layer, 'subject', described.shape);
  setNodeTextSize(layer, 'subject', described.textSize);
  const model = dressModel(buildModel(parseFlow(lines.join('\n')), null), layer);
  return { model, node: model.nodes.find((candidate) => candidate.id === 'subject')! };
}

function faceOf(described: Subject): { face: NodeFace; rect: Rect; pieces: { name: string; rect: Rect }[] } {
  const { model, node } = modelOf(described);
  const ctx = proportionalContext();
  const expansions = createExpansionLayer();
  const face = layOutNodeFace(ctx, model, node, {
    descriptionFor: (...asked) => expansions.descriptionFor(...asked),
    isOpen: () => false,
    linkIsBroken: () => described.linkIsBroken,
  });
  const pieces = [
    ...textInkRects(ctx, face.textBox, face.text).map((rect, index) => ({ name: `text line ${index}`, rect })),
    ...face.badges.map((badge) => ({ name: `${badge.kind} badge`, rect: badgeRect(badge) })),
    ...face.marks.map((mark) => ({ name: `${mark.kind} mark`, rect: mark.rect })),
  ];
  return { face, rect: displayRectOf(model, node), pieces };
}

// Two pieces may touch, to within what floating point leaves.
const TOUCHING = 0.01;

function overlap(a: Rect, b: Rect): boolean {
  return a.x + TOUCHING < b.x + b.w && b.x + TOUCHING < a.x + a.w && a.y + TOUCHING < b.y + b.h && b.y + TOUCHING < a.y + a.h;
}

const PLAIN: Subject = {
  title: 'Check', description: '', shape: 'rectangle', textSize: 'medium', size: { w: 200, h: 88 },
  regions: [], expands: false, isEntry: false, handlesErrors: false, updatesRegions: false, linkIsBroken: false,
};

describe('what is drawn on a node', () => {
  it('never collides, whatever the shape, the size and the text', () => {
    fc.assert(fc.property(subject, (described) => {
      const { pieces } = faceOf(described);
      const lines = pieces.filter((piece) => piece.name.startsWith('text'));
      const others = pieces.filter((piece) => !piece.name.startsWith('text'));
      for (const [index, piece] of others.entries()) {
        for (const other of [...lines, ...others.slice(index + 1)]) {
          if (overlap(piece.rect, other.rect)) throw new Error(`${piece.name} ${JSON.stringify(piece.rect)} lies over ${other.name} ${JSON.stringify(other.rect)}`);
        }
      }
    }), { numRuns: 3000 });
  });

  it('keeps every mark inside the outline', () => {
    fc.assert(fc.property(subject, (described) => {
      const { face, rect } = faceOf(described);
      for (const mark of face.marks) {
        const { x, y, w, h } = mark.rect;
        for (const corner of [{ x, y }, { x: x + w, y }, { x, y: y + h }, { x: x + w, y: y + h }]) {
          if (!shapeContainsPoint(described.shape, rect, corner)) throw new Error(`the ${mark.kind} mark sticks out of the ${described.shape}`);
        }
      }
    }), { numRuns: 1000 });
  });

  it.each(NODE_SHAPES)('names the region of a %s of the default size', (shape) => {
    const { face } = faceOf({ ...PLAIN, shape, regions: ['Auth'], expands: true, isEntry: true });
    const mark = face.marks.find((candidate) => candidate.kind === 'regions');
    expect(mark?.runs.map((run) => run.text)).toEqual([expect.stringContaining('◇↓')]);
  });

  it('gives each region its own run, so each can be drawn in its own colour', () => {
    const { face } = faceOf({ ...PLAIN, size: { w: 240, h: 96 }, regions: ['Auth', 'Payments'] });
    const mark = face.marks.find((candidate) => candidate.kind === 'regions')!;
    expect(mark.runs.map((run) => [run.text, run.region?.name])).toEqual([['Auth ◇', 'Auth'], ['Payments ◇', 'Payments']]);
  });

  it('falls back to the bare symbol, then to nothing, as room runs out', () => {
    const texts = (size: { w: number; h: number }) => faceOf({ ...PLAIN, title: 'Is the payment authenticated', size, regions: ['A very long region name'], expands: true })
      .face.marks.flatMap((mark) => mark.runs.map((run) => run.text));
    expect(texts({ w: 320, h: 120 })).toEqual(['A very long region name ◇↓']);
    expect(texts({ w: 120, h: 100 })).toEqual(['◇↓']);
  });
});

describe('a node whose link is broken', () => {
  it.each(NODE_SHAPES)('shows the warning in place of the buttons of a %s, clear of its title', (shape) => {
    const { face, pieces } = faceOf({ ...PLAIN, title: 'Is the payment authenticated', shape, regions: ['Auth'], expands: true, linkIsBroken: true });
    expect(face.badges.map((badge) => badge.kind)).toEqual(['broken']);
    const [warning] = pieces.filter((piece) => piece.name === 'broken badge');
    for (const other of pieces) if (other !== warning) expect(overlap(warning.rect, other.rect)).toBe(false);
  });
});

describe('text with no room', () => {
  const cramped = { ...PLAIN, title: 'Is the payment authenticated', description: 'Checked against the ledger' };

  it.each(NODE_SHAPES)('never leaves out the description of a %s without saying so', (shape) => {
    for (const textSize of NODE_TEXT_SIZES) {
      const { text } = faceOf({ ...cramped, shape, textSize, size: { w: 120, h: 64 } }).face;
      expect(text.showsEverything).toBe(false);
      const drawn = [...text.titleLines, ...text.descriptionLines].join(' ');
      expect(text.hiddenDescriptionMiddleY !== null || drawn.includes('…')).toBe(true);
    }
  });

  it('shows as many lines of a description as the node has room for', () => {
    const description = 'one\ntwo\nthree\nfour\nfive\nsix';
    const { text } = faceOf({ ...PLAIN, description, size: { w: 200, h: 200 } }).face;
    expect(text.descriptionLines).toHaveLength(6);
    expect(text.showsEverything).toBe(true);
  });
});

describe('the mark of a region', () => {
  it('is drawn in the colour its region has', async () => {
    const { regionInkOf } = await import('../src/client/canvas/scene-painter.js');
    const { canvasPalette } = await import('../src/client/theme.js');
    const { model } = modelOf({ ...PLAIN, regions: ['Auth', 'Payments'] });
    const layer = emptyCanvasLayer();
    setRegionStyle(layer, 'Auth', { color: 'red' });
    dressModel(model, layer);
    expect(model.contexts.map((context) => regionInkOf(model, context.block))).toEqual([canvasPalette.slots.red, canvasPalette.regionStroke]);
  });
});
