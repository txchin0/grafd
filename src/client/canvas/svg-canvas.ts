// A stand-in canvas that writes SVG. The scene painter, rough.js and the grid draw on it exactly as
// they draw on a real one, so an SVG export is the same picture by the same code, never a second
// drawing of it that could drift. It implements what those painters use and nothing more: any other
// call, property or value throws, because a call quietly ignored would be something missing from
// the user's picture.

type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
// The canvas default; SVG's own is 4, which would cut corners the canvas draws sharp.
const CANVAS_MITER_LIMIT = 10;
// Where a middle baseline sits above the alphabetic one, for a context that cannot say.
const MIDDLE_BASELINE_EM = 0.35;
const FULL_TURN = Math.PI * 2;

// The part of the canvas state that `save` keeps.
interface DrawingState {
  matrix: Matrix;
  clipId: string | null;
  fillStyle: string | SvgPattern;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  lineDash: number[];
  lineDashOffset: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
}

const INITIAL_STATE: DrawingState = {
  matrix: IDENTITY,
  clipId: null,
  fillStyle: '#000000',
  strokeStyle: '#000000',
  globalAlpha: 1,
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  lineDash: [],
  lineDashOffset: 0,
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
};

// A picture as an SVG holds it: whole, inside the file.
export class InlineSvgImage {
  constructor(readonly dataUrl: string) {}
}

// What repeats, and how large one repeat is. Where it is placed is settled per use, as on a canvas.
class SvgPattern {
  private placement: Matrix = IDENTITY;

  constructor(private readonly tile: SvgCanvas) {}

  setTransform({ a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 }: DOMMatrix2DInit): void {
    this.placement = [a, b, c, d, e, f];
  }

  definitionWithId(id: string): string {
    const { width, height } = this.tile;
    return element('pattern', {
      id,
      patternUnits: 'userSpaceOnUse',
      width,
      height,
      patternTransform: transformValue(this.placement),
    }, this.tile.content());
  }
}

// Definitions are shared by a picture and the tiles drawn for it, so every id is used once.
class Definitions {
  private readonly written: string[] = [];

  add(write: (id: string) => string): string {
    const id = `grafd-${this.written.length + 1}`;
    this.written.push(write(id));
    return id;
  }

  toString(): string {
    return this.written.join('\n');
  }
}

export class SvgCanvas {
  width: number;
  height: number;
  private readonly context: SvgContext;
  private readonly checked: CanvasRenderingContext2D;
  // A tile drawn for a pattern is made by the document of the canvas it is for.
  readonly ownerDocument: { createElement(tag: 'canvas'): HTMLCanvasElement };

  // Text is measured by a real context, since only one knows the fonts.
  constructor(
    width: number,
    height: number,
    measuring: CanvasRenderingContext2D,
    private readonly definitions = new Definitions(),
  ) {
    this.width = width;
    this.height = height;
    this.context = new SvgContext(measuring, definitions);
    this.checked = refusingTheUnknown(this.context) as unknown as CanvasRenderingContext2D;
    this.ownerDocument = { createElement: () => new SvgCanvas(0, 0, measuring, definitions).asCanvas() };
  }

  getContext(kind: string): CanvasRenderingContext2D {
    if (kind !== '2d') throw new Error(`An SVG canvas has no ${kind} context`);
    return this.checked;
  }

  // For the painters, which take a canvas element and use no more of it than is here.
  asCanvas(): HTMLCanvasElement {
    return this as unknown as HTMLCanvasElement;
  }

  content(): string {
    return this.context.content();
  }

  toSvg(): string {
    const { width, height } = this;
    const content = this.content();
    const definitions = this.definitions.toString();
    return `<?xml version="1.0" encoding="UTF-8"?>\n${element('svg', {
      xmlns: 'http://www.w3.org/2000/svg',
      'xmlns:xlink': 'http://www.w3.org/1999/xlink',
      width,
      height,
      viewBox: `0 0 ${numberText(width)} ${numberText(height)}`,
    }, `${definitions ? `<defs>\n${definitions}\n</defs>\n` : ''}${content}`)}\n`;
  }
}

class SvgContext {
  private state: DrawingState = { ...INITIAL_STATE };
  private readonly saved: DrawingState[] = [];
  private readonly elements: { clipId: string | null; matrix: Matrix; markup: string }[] = [];
  // Built in the coordinates in force when it was begun; the painters never change them midway.
  private path: string[] = [];
  private pathMatrix: Matrix = IDENTITY;

  constructor(private readonly measuring: CanvasRenderingContext2D, private readonly definitions: Definitions) {}

  // --- State -------------------------------------------------------------------------------

  save(): void {
    this.saved.push({ ...this.state });
  }

  restore(): void {
    this.state = this.saved.pop() ?? this.state;
  }

  get fillStyle(): string | SvgPattern { return this.state.fillStyle; }
  set fillStyle(style: string | SvgPattern) { this.state.fillStyle = style; }
  get strokeStyle(): string { return this.state.strokeStyle; }
  set strokeStyle(style: string) {
    if (typeof style !== 'string') throw new Error('An SVG canvas strokes in plain colours only');
    this.state.strokeStyle = style;
  }
  get globalAlpha(): number { return this.state.globalAlpha; }
  set globalAlpha(alpha: number) { this.state.globalAlpha = alpha; }
  get lineWidth(): number { return this.state.lineWidth; }
  set lineWidth(width: number) { this.state.lineWidth = width; }
  get lineCap(): CanvasLineCap { return this.state.lineCap; }
  set lineCap(cap: CanvasLineCap) { this.state.lineCap = cap; }
  get lineJoin(): CanvasLineJoin { return this.state.lineJoin; }
  set lineJoin(join: CanvasLineJoin) { this.state.lineJoin = join; }
  get lineDashOffset(): number { return this.state.lineDashOffset; }
  set lineDashOffset(offset: number) { this.state.lineDashOffset = offset; }
  get font(): string { return this.state.font; }
  set font(font: string) { this.state.font = font; }
  get textAlign(): CanvasTextAlign { return this.state.textAlign; }
  set textAlign(align: CanvasTextAlign) { this.state.textAlign = align; }
  get textBaseline(): CanvasTextBaseline { return this.state.textBaseline; }
  set textBaseline(baseline: CanvasTextBaseline) { this.state.textBaseline = baseline; }

  // An odd list is repeated once, as both the canvas and SVG do with one.
  setLineDash(segments: number[]): void {
    this.state.lineDash = [...segments];
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.matrix = [a, b, c, d, e, f];
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.matrix = multiplied(this.state.matrix, [a, b, c, d, e, f]);
  }

  translate(x: number, y: number): void {
    this.transform(1, 0, 0, 1, x, y);
  }

  scale(x: number, y: number): void {
    this.transform(x, 0, 0, y, 0, 0);
  }

  // --- Paths -------------------------------------------------------------------------------

  beginPath(): void {
    this.path = [];
    this.pathMatrix = this.state.matrix;
  }

  moveTo(x: number, y: number): void {
    this.path.push(`M${pointText(x, y)}`);
  }

  lineTo(x: number, y: number): void {
    this.path.push(`${this.path.length === 0 ? 'M' : 'L'}${pointText(x, y)}`);
  }

  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    this.path.push(`C${pointText(x1, y1)} ${pointText(x2, y2)} ${pointText(x, y)}`);
  }

  quadraticCurveTo(x1: number, y1: number, x: number, y: number): void {
    this.path.push(`Q${pointText(x1, y1)} ${pointText(x, y)}`);
  }

  closePath(): void {
    if (this.path.length > 0) this.path.push('Z');
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.path.push(rectPath(x, y, w, h));
  }

  roundRect(x: number, y: number, w: number, h: number, radius: number): void {
    if (typeof radius !== 'number') throw new Error('An SVG canvas rounds every corner of a rectangle alike');
    const r = Math.min(radius, w / 2, h / 2);
    const corner = (toX: number, toY: number) => `A${numberText(r)} ${numberText(r)} 0 0 1 ${pointText(toX, toY)}`;
    this.path.push(
      `M${pointText(x + r, y)}`, `L${pointText(x + w - r, y)}`, corner(x + w, y + r),
      `L${pointText(x + w, y + h - r)}`, corner(x + w - r, y + h),
      `L${pointText(x + r, y + h)}`, corner(x, y + h - r),
      `L${pointText(x, y + r)}`, corner(x + r, y), 'Z',
    );
  }

  // Only whole circles are drawn. SVG has no arc from a point back to itself, so it takes two.
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void {
    if (Math.abs(endAngle - startAngle) < FULL_TURN) throw new Error('An SVG canvas draws whole circles only');
    const near = { x: x + radius * Math.cos(startAngle), y: y + radius * Math.sin(startAngle) };
    const far = { x: 2 * x - near.x, y: 2 * y - near.y };
    const r = numberText(radius);
    this.path.push(
      `${this.path.length === 0 ? 'M' : 'L'}${pointText(near.x, near.y)}`,
      `A${r} ${r} 0 1 1 ${pointText(far.x, far.y)}`,
      `A${r} ${r} 0 1 1 ${pointText(near.x, near.y)}`,
    );
  }

  clip(): void {
    const { clipId, matrix } = this.state;
    const shape = element('path', { d: this.pathData(), transform: transformValue(matrix) });
    this.state.clipId = this.definitions.add((id) => element('clipPath', { id, 'clip-path': clipValue(clipId) }, shape));
  }

  fill(rule: CanvasFillRule = 'nonzero'): void {
    if (typeof rule !== 'string') throw new Error('An SVG canvas fills the current path only');
    this.emitPath(this.pathData(), { ...this.fillAttributes(), 'fill-rule': rule === 'evenodd' ? rule : null });
  }

  stroke(...path: unknown[]): void {
    if (path.length > 0) throw new Error('An SVG canvas strokes the current path only');
    this.emitPath(this.pathData(), this.strokeAttributes());
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.emit(element('rect', { x, y, width: w, height: h, ...this.fillAttributes() }));
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    this.emitPath(rectPath(x, y, w, h), this.strokeAttributes());
  }

  // Clearing is how a drawing begins; there is no taking back what an SVG already holds.
  clearRect(): void {
    if (this.elements.length > 0) throw new Error('An SVG canvas cannot clear what is drawn on it');
  }

  // --- Text and pictures ---------------------------------------------------------------------

  measureText(text: string): TextMetrics {
    this.measuring.font = this.state.font;
    return this.measuring.measureText(text);
  }

  fillText(text: string, x: number, y: number, maxWidth = Infinity): void {
    if (text === '') return;
    const { font, textAlign } = this.state;
    const { weight, sizePx, family } = parsedFont(font);
    const squeezed = this.measureText(text).width > maxWidth;
    this.emit(element('text', {
      x,
      y: y + this.alphabeticBaselineBelow(text, sizePx),
      'font-family': family,
      'font-size': sizePx,
      'font-weight': weight,
      'text-anchor': anchorOf(textAlign),
      textLength: squeezed ? maxWidth : null,
      lengthAdjust: squeezed ? 'spacingAndGlyphs' : null,
      'xml:space': 'preserve',
      ...this.fillAttributes(),
    }, escaped(text)));
  }

  // Few programs besides browsers place SVG text by its middle, so every text is placed by its
  // alphabetic baseline, found by asking the measuring context where the same ink sits from each.
  private alphabeticBaselineBelow(text: string, sizePx: number): number {
    const { textBaseline } = this.state;
    if (textBaseline === 'alphabetic') return 0;
    if (textBaseline !== 'middle') throw new Error(`An SVG canvas has no ${textBaseline} baseline`);
    const { measuring } = this;
    const kept = measuring.textBaseline;
    measuring.font = this.state.font;
    measuring.textBaseline = 'alphabetic';
    const fromAlphabetic = measuring.measureText(text).actualBoundingBoxAscent;
    measuring.textBaseline = 'middle';
    const fromMiddle = measuring.measureText(text).actualBoundingBoxAscent;
    measuring.textBaseline = kept;
    const below = fromAlphabetic - fromMiddle;
    return Number.isFinite(below) ? below : sizePx * MIDDLE_BASELINE_EM;
  }

  drawImage(image: unknown, x: number, y: number, w: number, h: number): void {
    if (!(image instanceof InlineSvgImage) || w === undefined || h === undefined) {
      throw new Error('An SVG canvas draws a whole inline image into a box');
    }
    const { globalAlpha } = this.state;
    this.emit(element('image', {
      // The older spelling, which every program that reads SVG knows.
      'xlink:href': image.dataUrl,
      x,
      y,
      width: w,
      height: h,
      preserveAspectRatio: 'none',
      opacity: opacityText(globalAlpha),
    }));
  }

  createPattern(tile: unknown, repetition: string | null): SvgPattern {
    if (!(tile instanceof SvgCanvas) || repetition !== 'repeat') throw new Error('An SVG canvas repeats a tile of its own making, both ways');
    return new SvgPattern(tile);
  }

  // --- Writing -------------------------------------------------------------------------------

  // Neighbours drawn under the same transform and clip share the group that carries them.
  content(): string {
    const groups: string[] = [];
    let index = 0;
    while (index < this.elements.length) {
      const { clipId, matrix } = this.elements[index];
      const together: string[] = [];
      while (index < this.elements.length && this.elements[index].clipId === clipId && sameMatrix(this.elements[index].matrix, matrix)) {
        together.push(this.elements[index].markup);
        index += 1;
      }
      const placed = isIdentity(matrix) ? together.join('\n') : element('g', { transform: transformValue(matrix) }, `\n${together.join('\n')}\n`);
      // Outside the transform, which would otherwise carry the clip a second time.
      groups.push(clipId ? element('g', { 'clip-path': clipValue(clipId) }, placed) : placed);
    }
    return groups.join('\n');
  }

  private pathData(): string {
    if (this.path.length > 0 && !sameMatrix(this.pathMatrix, this.state.matrix)) {
      throw new Error('An SVG canvas cannot change its transform between building a path and drawing it');
    }
    return this.path.join('');
  }

  private emitPath(data: string, paint: Attributes): void {
    if (data !== '') this.emit(element('path', { d: data, ...paint }));
  }

  private emit(markup: string): void {
    this.elements.push({ clipId: this.state.clipId, matrix: this.state.matrix, markup });
  }

  private fillAttributes(): Attributes {
    const { fillStyle, globalAlpha } = this.state;
    if (fillStyle instanceof SvgPattern) {
      const id = this.definitions.add((patternId) => fillStyle.definitionWithId(patternId));
      return { fill: `url(#${id})`, 'fill-opacity': opacityText(globalAlpha) };
    }
    if (typeof fillStyle !== 'string') throw new Error('An SVG canvas fills with a colour or a pattern of its own');
    const { color, alpha } = paintOf(fillStyle);
    return { fill: color, 'fill-opacity': opacityText(alpha * globalAlpha) };
  }

  private strokeAttributes(): Attributes {
    const { strokeStyle, globalAlpha, lineWidth, lineCap, lineJoin, lineDash, lineDashOffset } = this.state;
    const { color, alpha } = paintOf(strokeStyle);
    const isDashed = lineDash.length > 0;
    return {
      fill: 'none',
      stroke: color,
      'stroke-opacity': opacityText(alpha * globalAlpha),
      'stroke-width': lineWidth,
      'stroke-linecap': lineCap === 'butt' ? null : lineCap,
      'stroke-linejoin': lineJoin === 'miter' ? null : lineJoin,
      'stroke-miterlimit': lineJoin === 'miter' ? CANVAS_MITER_LIMIT : null,
      'stroke-dasharray': isDashed ? lineDash.map(numberText).join(' ') : null,
      'stroke-dashoffset': isDashed && lineDashOffset !== 0 ? lineDashOffset : null,
    };
  }
}

// Reading or setting anything the context does not have throws, where a plain object would answer
// `undefined` or quietly take the value.
function refusingTheUnknown(context: SvgContext): SvgContext {
  return new Proxy(context, {
    get(target, property) {
      if (!(property in target)) throw new Error(`An SVG canvas has no ${String(property)}`);
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, property, value) {
      if (!(property in target)) throw new Error(`An SVG canvas has no ${String(property)}`);
      return Reflect.set(target, property, value, target);
    },
  });
}

type Attributes = Record<string, string | number | null>;

function element(name: string, attributes: Attributes, content?: string): string {
  const written = Object.entries(attributes)
    .filter((entry): entry is [string, string | number] => entry[1] !== null)
    .map(([key, value]) => ` ${key}="${typeof value === 'number' ? numberText(value) : escaped(value)}"`)
    .join('');
  return content === undefined ? `<${name}${written}/>` : `<${name}${written}>${content}</${name}>`;
}

// A hundredth of a unit is finer than any screen shows.
function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`An SVG canvas cannot draw at ${value}`);
  return String(Math.round(value * 100) / 100 + 0);
}

function pointText(x: number, y: number): string {
  return `${numberText(x)} ${numberText(y)}`;
}

function rectPath(x: number, y: number, w: number, h: number): string {
  return `M${pointText(x, y)}H${numberText(x + w)}V${numberText(y + h)}H${numberText(x)}Z`;
}

function transformValue(matrix: Matrix): string | null {
  if (isIdentity(matrix)) return null;
  return `matrix(${matrix.map((value) => String(Number(value.toFixed(5)) + 0)).join(' ')})`;
}

function clipValue(clipId: string | null): string | null {
  return clipId === null ? null : `url(#${clipId})`;
}

function opacityText(opacity: number): string | null {
  return opacity >= 1 ? null : String(Number(opacity.toFixed(4)));
}

function multiplied([a, b, c, d, e, f]: Matrix, [a2, b2, c2, d2, e2, f2]: Matrix): Matrix {
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

function isIdentity(matrix: Matrix): boolean {
  return sameMatrix(matrix, IDENTITY);
}

function sameMatrix(first: Matrix, second: Matrix): boolean {
  return first.every((value, index) => value === second[index]);
}

// Programs other than browsers often read no colour with an alpha of its own, so it is split off.
function paintOf(style: string): { color: string; alpha: number } {
  if (style === '' || style === 'transparent' || style === 'none') return { color: 'none', alpha: 1 };
  const parts = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(style);
  if (!parts) return { color: style, alpha: 1 };
  const [, red, green, blue, alpha] = parts;
  return { color: `rgb(${red},${green},${blue})`, alpha: alpha === undefined ? 1 : Number(alpha) };
}

function parsedFont(font: string): { weight: string | null; sizePx: number; family: string } {
  const parts = /^(?:(\S+)\s+)?([\d.]+)px\s+(.+)$/.exec(font);
  if (!parts) throw new Error(`An SVG canvas cannot read the font ${font}`);
  return { weight: parts[1] ?? null, sizePx: Number(parts[2]), family: parts[3] };
}

function anchorOf(align: CanvasTextAlign): string | null {
  switch (align) {
    case 'left':
    case 'start':
      return null;
    case 'center':
      return 'middle';
    case 'right':
    case 'end':
      return 'end';
  }
}

// XML 1.0 has no way to write most control characters, escaped or not.
function escaped(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
