// The size the layout gives a node it places, from the text the node has to show. The layout runs
// in the linter and on the command line as well as in the editor, and all three must place a node
// identically, so its text is estimated from a fixed width per character rather than measured with
// a canvas only the editor has. Widths come in steps, which keeps an estimate a few pixels off from
// ever changing a size.

import {
  DESCRIPTION_LINE_HEIGHT,
  DESCRIPTION_MAX_LINES,
  EDGE_LABEL_PADDING_X,
  NODE_TEXT_SCALES,
  NODE_TEXT_SIDE_PADDING,
  TITLE_DESCRIPTION_GAP,
  TITLE_LINE_HEIGHT,
  TITLE_MAX_LINES,
  wrapTextLines,
} from './node-text-metrics.js';
import { DEFAULT_NODE_SHAPE, DEFAULT_NODE_TEXT_SIZE, type NodeShape, type NodeTextSize } from './canvas-layer.js';
import { snapToCanvasGrid } from './rect-math.js';
import { shapeTextBox } from './shape-text-box.js';

export const DEFAULT_NODE_SIZE = { w: 200, h: 88 };

export interface NodeSize {
  w: number;
  h: number;
}

// Measured on both canvas faces (Segoe Print and Playpen Sans) over typical node titles and
// descriptions, then rounded up: a title the estimate expects on one line must not wrap.
const TITLE_CHARACTER_WIDTH = 8.5;
const DESCRIPTION_CHARACTER_WIDTH = 7;
const EDGE_LABEL_CHARACTER_WIDTH = 7;

export const NODE_WIDTH_STEPS = [160, 200, 240, 280] as const;
const SHAPED_WIDTH_STEPS = [160, 200, 240, 280, 320, 360, 400] as const;
const MAX_NODE_HEIGHT = 320;
const COMFORTABLE_DESCRIPTION_LINES = 3;
// The painter keeps a title line's height of the node clear of text (node-metrics.ts
// layOutNodeText); this is the air added on top of that so text never touches the outline.
const VERTICAL_BREATHING_ROOM = 16;
const HEIGHT_STEP = 8;

interface TextLines {
  title: number;
  description: number;
}

// The smallest width step, and the smallest height on the snap lattice at it, whose text box — the
// part of the rectangle the shape leaves for text — holds the text comfortably; failing that, at
// all; failing that, the widest. A node is never shorter than the default.
export function estimateNodeSize(
  title: string,
  description: string | null,
  shape: NodeShape = DEFAULT_NODE_SHAPE,
  textSize: NodeTextSize = DEFAULT_NODE_TEXT_SIZE,
): NodeSize {
  const scale = NODE_TEXT_SCALES[textSize];
  const widths = widthStepsFor(shape, scale);
  for (const fits of [fitsComfortably, fitsAtAll]) {
    for (const width of widths) {
      const height = smallestHeightFitting(width, title, description, shape, scale, fits);
      if (height !== null) return { w: width, h: height };
    }
  }
  const widest = widths[widths.length - 1];
  return { w: widest, h: smallestHeightFitting(widest, title, description, shape, scale, () => true) ?? tallestAt(scale) };
}

// Whether a node of this size and shape cuts its text short: a title past the lines a node shows,
// or more of its description than it has room for, by the painter's own budget (node-metrics.ts
// layOutNodeText) in the shape's text box. Lines past what the layout sizes a node for are
// left out of it: a long description is cut in any node the layout makes.
export function textCutOff(
  title: string,
  description: string | null,
  size: NodeSize,
  shape: NodeShape = DEFAULT_NODE_SHAPE,
  textSize: NodeTextSize = DEFAULT_NODE_TEXT_SIZE,
): boolean {
  const scale = NODE_TEXT_SCALES[textSize];
  const box = shapeTextBox(shape, { x: 0, y: 0, w: size.w, h: size.h });
  const lines = linesAt(box.w, title, description, scale);
  if (lines.title > TITLE_MAX_LINES) return true;
  const descriptionBudget = Math.floor((box.h - (lines.title + 1) * TITLE_LINE_HEIGHT * scale) / (DESCRIPTION_LINE_HEIGHT * scale));
  return Math.min(lines.description, DESCRIPTION_MAX_LINES) > descriptionBudget;
}

// A shape that gives text its whole width keeps to the usual steps; one that narrows it — a
// diamond keeps barely more than half — can grow wider before its text has to wrap.
// Larger text needs its line wider in proportion before it reads as well.
function widthStepsFor(shape: NodeShape, scale: number): readonly number[] {
  const textBoxWidth = shapeTextBox(shape, { x: 0, y: 0, w: NODE_WIDTH_STEPS[0], h: DEFAULT_NODE_SIZE.h }).w;
  const steps = textBoxWidth === NODE_WIDTH_STEPS[0] ? NODE_WIDTH_STEPS : SHAPED_WIDTH_STEPS;
  return scale <= 1 ? steps : steps.map((width) => snapToCanvasGrid(width * scale));
}

function smallestHeightFitting(
  width: number,
  title: string,
  description: string | null,
  shape: NodeShape,
  scale: number,
  fits: (lines: TextLines) => boolean,
): number | null {
  for (let height = DEFAULT_NODE_SIZE.h; height <= tallestAt(scale); height += HEIGHT_STEP) {
    const box = shapeTextBox(shape, { x: 0, y: 0, w: width, h: height });
    const lines = linesAt(box.w, title, description, scale);
    if (fits(lines) && box.h >= textBlockHeight(lines, scale)) return height;
  }
  return null;
}

// The width of the pill an edge's label is drawn in.
export function estimateEdgeLabelWidth(text: string): number {
  return text.length * EDGE_LABEL_CHARACTER_WIDTH + 2 * EDGE_LABEL_PADDING_X;
}

function fitsComfortably(lines: TextLines): boolean {
  return lines.title === 1 && lines.description <= COMFORTABLE_DESCRIPTION_LINES;
}

function fitsAtAll(lines: TextLines): boolean {
  return lines.title <= TITLE_MAX_LINES && lines.description <= DESCRIPTION_MAX_LINES;
}

function linesAt(width: number, title: string, description: string | null, scale: number): TextLines {
  const textWidth = width - 2 * NODE_TEXT_SIDE_PADDING;
  return {
    title: wrappedLineCount(title, textWidth, TITLE_CHARACTER_WIDTH * scale),
    description: description ? wrappedLineCount(description, textWidth, DESCRIPTION_CHARACTER_WIDTH * scale) : 0,
  };
}

function wrappedLineCount(text: string, textWidth: number, characterWidth: number): number {
  return wrapTextLines(text, textWidth, Infinity, (run) => run.length * characterWidth).length;
}

function tallestAt(scale: number): number {
  return MAX_NODE_HEIGHT * Math.max(1, scale);
}

// The height a text box needs for these lines, with room to breathe.
function textBlockHeight(lines: TextLines, scale: number): number {
  const titleLines = Math.min(lines.title, TITLE_MAX_LINES);
  const descriptionLines = Math.min(lines.description, DESCRIPTION_MAX_LINES);
  const descriptionBlock = descriptionLines > 0
    ? TITLE_DESCRIPTION_GAP + descriptionLines * DESCRIPTION_LINE_HEIGHT
    : 0;
  return ((titleLines + 1) * TITLE_LINE_HEIGHT + descriptionBlock) * scale + VERTICAL_BREATHING_ROOM;
}
