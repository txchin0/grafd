// An SVG export is drawn by the canvas's own painters on a context that writes SVG
// (svg-canvas.ts). It has to hold everything the PNG shows, look the same, and never leave
// anything out in silence.

import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseFlow } from '../src/shared/flow-format.js';
import { parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { buildModel } from '../src/client/flow-doc.js';
import { dressModel } from '../src/client/model-visuals.js';
import { ExpansionLayer } from '../src/client/canvas/expansion.js';
import { InlineSvgImage, SvgCanvas } from '../src/client/canvas/svg-canvas.js';
import { snapshotSvg } from '../src/client/screenshot.js';
import { canvasPalette } from '../src/client/theme.js';
import { stubCanvasGlobals } from './canvas-mock.js';

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// One of everything a picture can show.
const FLOW = `---
name: Everything
---

context: Bank & Co
  nodes:
    - Decide
    - Ship

Decide
  id: decide
  pos: 0, 0, 240, 120
  description: "Is it paid & settled?"
  updates: [Bank & Co]
  on_error: -> Failed
  -> Ship : "yes"
  -> Missing

Ship
  id: ship
  pos: 420, 0, 200, 88
  expand: Shipping
  -> Decide : "again"

Pack
  id: pack
  pos: 420, 300, 200, 88
  expand: Packing
  -> Pack

Failed
  id: failed
  pos: 0, 300, 200, 88

graph: Shipping
  Carrier
    id: carrier
    pos: 0, 0, 200, 88
    -> Truck

  Truck
    id: truck
    pos: 280, 0, 200, 88

graph: Packing
  Wrap
    id: wrap
    pos: 0, 0, 200, 88
`;

const LAYER = JSON.stringify({
  format: 'grafd-canvas/1',
  nodes: { decide: { shape: 'diamond' }, failed: { shape: 'cylinder' }, truck: { shape: 'ellipse' }, carrier: { shape: 'rounded' } },
  edges: { 'decide -> #ship : "yes"': { color: 'red', line: 'dotted', startHead: 'circle', endHead: 'triangle' } },
  regions: { 'Bank & Co': { color: 'yellow', fill: 'dots' } },
  drawings: [
    { id: 'line', kind: 'stroke', width: 'thick', color: 'green', points: [[0, 200], [60, 230], [140, 190]] },
    { id: 'dot', kind: 'stroke', width: 'thick', points: [[200, 200]] },
    { id: 'words', kind: 'text', text: 'Two  spaced\nlines', box: [0, 440, 120, 50] },
    { id: 'picture', kind: 'image', box: [240, 440, 80, 60], src: ONE_PIXEL_PNG },
    { id: 'arrow', kind: 'arrow', points: [[360, 460], [460, 500]] },
  ],
});

let CanvasView: typeof import('../src/client/canvas/canvas-view.js').CanvasView;
type View = InstanceType<typeof CanvasView>;

beforeAll(async () => {
  stubCanvasGlobals();
  ({ CanvasView } = await import('../src/client/canvas/canvas-view.js'));
  vi.spyOn(CanvasView.prototype, 'requestRender').mockImplementation(() => {});
});

// A canvas element as the view expects one, drawing for real.
function realCanvas(width: number, height: number): HTMLCanvasElement & Canvas {
  return Object.assign(createCanvas(width, height), {
    style: {},
    parentElement: {},
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    ownerDocument: { createElement: () => createCanvas(1, 1) },
  }) as unknown as HTMLCanvasElement & Canvas;
}

async function viewOf(flow = FLOW, unfolded = ['ship']): Promise<View> {
  const doc = parseFlow(flow);
  const layer = parseCanvasLayer(LAYER);
  const model = dressModel(buildModel(doc, null), layer);
  model.sourceDoc = doc;
  const expansions = new ExpansionLayer({ onNeedsRender: () => {}, readExternalFile: async () => null, layerFor: () => layer });
  expansions.restoreOpen(unfolded);
  const picture = (await loadImage(ONE_PIXEL_PNG)) as unknown as CanvasImageSource;
  const view = new CanvasView(realCanvas(800, 600), {} as ConstructorParameters<typeof CanvasView>[1], expansions, async () => picture);
  view.setModel(model);
  view.refreshDisplayGeometry();
  return view;
}

const BACKGROUND = '#17191d';

async function svgOf(view: View, { grid = false } = {}): Promise<string> {
  const { w, h } = view.snapshotBounds();
  return snapshotSvg(view, { viewport: { width: w, height: h }, background: BACKGROUND, grid }, async (src) => src);
}

async function pngOf(view: View, { grid = false } = {}): Promise<Canvas> {
  const { w, h } = view.snapshotBounds();
  const canvas = realCanvas(Math.round(w), Math.round(h));
  const request = { canvas, viewport: { width: w, height: h }, pixelRatio: 1, background: BACKGROUND, grid };
  view.renderSnapshot(request);
  if (await view.imagesSettled()) view.renderSnapshot(request);
  return canvas;
}

// The share of blocks whose average colour differs, so a line a fraction of a pixel aside, or
// smoothed differently, counts as the same.
function unlikeness(first: Canvas, second: Canvas): number {
  const block = 8;
  const columns = Math.floor(first.width / block);
  const rows = Math.floor(first.height / block);
  const averages = (canvas: Canvas) => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return Array.from({ length: columns * rows }, (_, index) => {
      const sums = [0, 0, 0];
      for (let y = 0; y < block; y += 1) {
        for (let x = 0; x < block; x += 1) {
          const at = ((Math.floor(index / columns) * block + y) * canvas.width + (index % columns) * block + x) * 4;
          for (let channel = 0; channel < 3; channel += 1) sums[channel] += data[at + channel];
        }
      }
      return sums.map((sum) => sum / block ** 2);
    });
  };
  const [a, b] = [averages(first), averages(second)];
  return a.filter((color, index) => color.some((value, channel) => Math.abs(value - b[index][channel]) > 24)).length / a.length;
}

async function rasterized(svg: string, size: { width: number; height: number }): Promise<Canvas> {
  const canvas = createCanvas(size.width, size.height);
  canvas.getContext('2d').drawImage(await loadImage(Buffer.from(svg)), 0, 0, size.width, size.height);
  return canvas;
}

function textsIn(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

describe('an SVG of a graph', () => {
  it('draws what the PNG draws, where the PNG draws it', async () => {
    const view = await viewOf();
    for (const grid of [false, true]) {
      const png = await pngOf(view, { grid });
      expect(unlikeness(png, await rasterized(await svgOf(view, { grid }), png))).toBeLessThan(0.03);
    }
  }, 30_000);

  it('writes every title, label and note as text', async () => {
    const texts = textsIn(await svgOf(await viewOf()));
    for (const text of ['Decide', 'yes', 'again', 'Carrier', 'Truck', 'Missing', 'Bank &amp; Co', 'Two  spaced', 'lines']) {
      expect(texts).toContain(text);
    }
  });

  it('names the canvas fonts with their fallbacks', async () => {
    expect(await svgOf(await viewOf())).toMatch(/font-family="&quot;Segoe Print&quot;, &quot;Comic Sans MS&quot;, [^"]*cursive"/);
  });

  it('holds its pictures whole, and an outline for one that cannot be read', async () => {
    const view = await viewOf();
    const { w, h } = view.snapshotBounds();
    const look = { viewport: { width: w, height: h }, background: null, grid: false };
    expect(await snapshotSvg(view, look, async (src) => src)).toContain(`xlink:href="${ONE_PIXEL_PNG}"`);
    const unread = await snapshotSvg(view, look, async () => null);
    expect(unread).not.toContain('<image');
    expect(unread).toContain('stroke-dasharray="6 4"');
  });

  it('gives every definition its own id and refers only to those', async () => {
    const svg = await svgOf(await viewOf(), { grid: true });
    const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, reference] of svg.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(reference);
  });
});

describe('an exported picture', () => {
  it('leaves out the buttons, and marks a node that holds a subgraph', async () => {
    const texts = textsIn(await svgOf(await viewOf()));
    for (const symbol of ['⤢', '⊞', '⊟', 'click to create']) expect(texts).not.toContain(symbol);
    const rectsIn = (svg: string) => svg.split('<rect').length;
    const hosting = rectsIn(await svgOf(await viewOf(FLOW, [])));
    const plain = rectsIn(await svgOf(await viewOf(FLOW.replace(/ {2}expand: .*\n/g, ''), [])));
    expect(hosting - plain).toBe(4);
  });

  it('shows nothing of a broken link: it holds no subgraph, and the warning is for its author', async () => {
    const broken = await svgOf(await viewOf(FLOW.replace('expand: Packing', 'expand: Nowhere'), []));
    const plain = await svgOf(await viewOf(FLOW.replace('  expand: Packing\n', ''), []));
    expect(broken.split('<rect').length).toBe(plain.split('<rect').length);
    expect(textsIn(broken).filter((text) => text === '⚠')).toHaveLength(1);
  });

  it('leaves out the selection', async () => {
    const view = await viewOf();
    view.selectEdge(view.model.edges[0]);
    expect(await svgOf(view)).not.toContain(`stroke="${canvasPalette.select}"`);
  });
});

describe('the SVG canvas', () => {
  const measuring = () => createCanvas(1, 1).getContext('2d') as unknown as CanvasRenderingContext2D;
  const context = () => new SvgCanvas(100, 100, measuring()).getContext('2d');

  it('throws at anything it does not implement rather than leaving it out', () => {
    const ctx = context();
    expect(() => ctx.strokeText('x', 0, 0)).toThrow('no strokeText');
    expect(() => { ctx.shadowBlur = 3; }).toThrow('no shadowBlur');
    expect(() => ctx.arc(0, 0, 5, 0, 1)).toThrow('whole circles');
    expect(() => ctx.drawImage({} as CanvasImageSource, 0, 0, 1, 1)).toThrow('inline image');
    expect(() => ctx.fillRect(0, 0, Number.NaN, 1)).toThrow('NaN');
    expect(() => new SvgCanvas(1, 1, measuring()).getContext('webgl')).toThrow('webgl');
  });

  it('keeps transforms, clips and opacity apart by save and restore', () => {
    const canvas = new SvgCanvas(100, 100, measuring());
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.translate(10, 20);
    ctx.scale(2, 2);
    ctx.beginPath();
    ctx.rect(0, 0, 5, 5);
    ctx.clip();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = 'rgba(1, 2, 3, 0.5)';
    ctx.fillRect(0, 0, 9, 9);
    ctx.drawImage(new InlineSvgImage(ONE_PIXEL_PNG) as unknown as CanvasImageSource, 0, 0, 1, 1);
    ctx.restore();
    ctx.fillRect(1, 1, 1, 1);
    const svg = canvas.toSvg();
    expect(svg).toContain('<clipPath id="grafd-1"><path d="M0 0H5V5H0Z" transform="matrix(2 0 0 2 10 20)"/></clipPath>');
    expect(svg).toContain('fill="rgb(1,2,3)" fill-opacity="0.25"');
    expect(svg).toMatch(/<\/g><\/g>\n<rect x="1" y="1" width="1" height="1" fill="#000000"\/>/);
  });

  it('leaves out characters XML cannot hold', () => {
    const canvas = new SvgCanvas(100, 100, measuring());
    canvas.getContext('2d').fillText('a\u0001b<c', 0, 0);
    expect(textsIn(canvas.toSvg())).toEqual(['ab&lt;c']);
  });
});
