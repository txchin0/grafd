// Everything drawn on the face of a folded node, laid out together so that no two pieces ever
// collide: its title and description, the badges a subgraph's host carries, and its marks — entry,
// error handler, `updates:` and the regions it belongs to. The painter draws what is laid out here
// and the view overlays its inline editors on the same layout, so neither works a place out itself.
//
// What gives way to what: the badges have fixed places, because they are pressed. Text keeps clear
// of them. Each mark then takes the first free place inside the outline, trying a shorter form of
// itself before giving up, and is left out where a node has no room for it.

import type { ContextBlock, FlowNode, Rect } from '../../shared/flow-format.js';
import type { NodeShape, NodeTextSize } from '../../shared/canvas-layer.js';
import { NODE_TEXT_SIDE_PADDING } from '../../shared/node-text-metrics.js';
import { displayRectOf, type FlowModel } from '../flow-doc.js';
import { rectsIntersect } from '../geometry.js';
import { nodeTextSizeIn } from '../model-visuals.js';
import { drawnShapeOf } from './edge-layout.js';
import type { ExpansionLayer } from './expansion.js';
import { BADGE_DIAMETER, nodeBadges, type Badge } from './node-badges.js';
import {
  descriptionBandOf,
  descriptionFont,
  handFontAt,
  HIDDEN_TEXT_MARK,
  layOutNodeText,
  nodeTypography,
  titleFont,
  type NodeTextLayout,
} from './node-metrics.js';
import { outlineSpanAt, shapeTextBox } from './node-shapes.js';

export type NodeMarkKind = 'entry' | 'error-handler' | 'updates' | 'regions';

// One stretch of a mark's text. A region's name is drawn in its region's colour, so it says whose
// it is.
export interface MarkRun {
  text: string;
  x: number;
  region: ContextBlock | null;
}

export interface NodeMark {
  kind: NodeMarkKind;
  rect: Rect;
  fontPx: number;
  runs: MarkRun[];
}

export interface NodeFace {
  textBox: Rect;
  text: NodeTextLayout;
  badges: Badge[];
  marks: NodeMark[];
}

// What a node's face shows, whether as the file has it or as an edit under way would leave it.
export interface NodeFaceContent {
  title: string;
  description: string | null;
  shape: NodeShape;
  textSize: NodeTextSize;
}

const ENTRY_SYMBOL = '▶';
const ERROR_SYMBOL = '⚠';
const UPDATES_SYMBOL = '↺';
const REGION_SYMBOL = '◇';
// Follows a region's symbol where the node hands its membership on to the subgraph it expands into.
const PASSED_DOWN_SYMBOL = '↓';

const ENTRY_FONT_PX = 11;
const ERROR_FONT_PX = 12;
const MARK_FONT_PX = 10.5;
const MARK_HEIGHT_PER_FONT_PX = 1.2;
const RUN_GAP = 6;
const MARK_OUTLINE_INSET = 8;
const MARK_CLEARANCE = 3;
const BADGE_CLEARANCE = 2;
// How far a line's ink reaches above and below its middle, per pixel of font size.
const INK_REACH_PER_FONT_PX = 0.6;
// How far a mark's middle sits from the edge it hangs on: the usual place first, then tighter to
// the edge, then further in, where a pointed or curved outline is wide enough to hold it.
const PREFERRED_TOP_OFFSET = 14;
const PREFERRED_BOTTOM_OFFSET = 12;
const TIGHTER_OFFSET = 9;
const ROW_STEP = 4;

type Side = 'left' | 'right';
type Edge = 'top' | 'bottom';

interface UnplacedRun {
  text: string;
  region: ContextBlock | null;
}

interface MarkRequest {
  kind: NodeMarkKind;
  fontPx: number;
  side: Side;
  edges: readonly Edge[];
  // The mark in full, then each shorter form to fall back on.
  forms: UnplacedRun[][];
}

export function layOutNodeFace(
  ctx: CanvasRenderingContext2D,
  model: FlowModel,
  node: FlowNode,
  expansions: Pick<ExpansionLayer, 'descriptionFor' | 'isOpen' | 'linkIsBroken'>,
): NodeFace {
  return layOutFace(ctx, model, node, displayRectOf(model, node), {
    title: node.name,
    description: expansions.descriptionFor(node, model.sourcePath),
    shape: drawnShapeOf(model, node),
    textSize: nodeTextSizeIn(model, node),
  }, nodeBadges(model, node, expansions.isOpen(node.id), expansions.linkIsBroken(node, model)));
}

function layOutFace(
  ctx: CanvasRenderingContext2D,
  model: FlowModel,
  node: FlowNode,
  rect: Rect,
  content: NodeFaceContent,
  badges: Badge[],
): NodeFace {
  const { textBox, text } = layOutFaceText(ctx, rect, content, badges.map(badgeRect));
  const taken = [...badges.map(badgeRect), ...textInkRects(ctx, textBox, text)];
  const marks: NodeMark[] = [];
  for (const request of markRequests(model, node)) {
    const mark = placedMark(ctx, request, content.shape, rect, taken);
    if (!mark) continue;
    marks.push(mark);
    taken.push(mark.rect);
  }
  return { textBox, text, badges, marks };
}

// The text alone, for judging whether a node of some size would show all of it.
export function layOutFaceText(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  content: NodeFaceContent,
  badgeRects: readonly Rect[],
): { textBox: Rect; text: NodeTextLayout } {
  const textBox = shapeTextBox(content.shape, rect);
  const spill = (rect.h - textBox.h) / 2;
  const text = layOutNodeText(ctx, { name: content.title }, textBox, content.description, nodeTypography(content.textSize), {
    startsBelow: textStartUnderBadges(textBox, spill, badgeRects),
    spill,
  });
  return { textBox, text };
}

export function badgeRect(badge: { x: number; y: number }): Rect {
  return { x: badge.x - BADGE_DIAMETER / 2, y: badge.y - BADGE_DIAMETER / 2, w: BADGE_DIAMETER, h: BADGE_DIAMETER };
}

function textStartUnderBadges(textBox: Rect, spill: number, badgeRects: readonly Rect[]): number | null {
  const column: Rect = {
    x: textBox.x + NODE_TEXT_SIDE_PADDING,
    y: textBox.y - spill,
    w: textBox.w - 2 * NODE_TEXT_SIDE_PADDING,
    h: textBox.h + 2 * spill,
  };
  const starts = badgeRects
    .filter((badge) => rectsIntersect(badge, column))
    .map((badge) => badge.y + badge.h + BADGE_CLEARANCE - textBox.y);
  return starts.length > 0 ? Math.max(...starts) : null;
}

// Where each drawn line of text actually has ink, which leaves the ends of a short line's row free.
export function textInkRects(ctx: CanvasRenderingContext2D, textBox: Rect, text: NodeTextLayout): Rect[] {
  const { typography } = text;
  const centerX = textBox.x + textBox.w / 2;
  const inkOf = (line: string, middleY: number, fontPx: number): Rect => {
    const width = Math.min(text.maxWidth, ctx.measureText(line).width);
    const reach = fontPx * INK_REACH_PER_FONT_PX;
    return { x: centerX - width / 2, y: middleY - reach, w: width, h: 2 * reach };
  };
  ctx.font = titleFont(typography);
  const titles = text.titleLines.map((line, index) =>
    inkOf(line, text.firstLineMiddleY + index * typography.titleLineHeight, typography.titleFontPx));
  ctx.font = descriptionFont(typography);
  const firstMiddleY = descriptionBandOf(textBox, text).y + typography.descriptionLineHeight / 2;
  const descriptions = text.descriptionLines.map((line, index) =>
    inkOf(line, firstMiddleY + index * typography.descriptionLineHeight, typography.descriptionFontPx));
  const hidden = text.hiddenDescriptionMiddleY;
  return [...titles, ...descriptions, ...(hidden === null ? [] : [inkOf(HIDDEN_TEXT_MARK, hidden, typography.descriptionFontPx)])];
}

function markRequests(model: FlowModel, node: FlowNode): MarkRequest[] {
  const traits = model.traits.get(node);
  if (!traits) return [];
  const requests: MarkRequest[] = [];
  if (traits.entry) {
    requests.push({ kind: 'entry', fontPx: ENTRY_FONT_PX, side: 'left', edges: ['top'], forms: [[plainRun(ENTRY_SYMBOL)]] });
  }
  if (traits.hasErrorHandler) {
    requests.push({ kind: 'error-handler', fontPx: ERROR_FONT_PX, side: 'right', edges: ['bottom'], forms: [[plainRun(ERROR_SYMBOL)]] });
  }
  if (traits.updates.length > 0) {
    const forms = [[plainRun(`${UPDATES_SYMBOL} ${traits.updates.join(', ')}`)], [plainRun(UPDATES_SYMBOL)]];
    requests.push({ kind: 'updates', fontPx: MARK_FONT_PX, side: 'left', edges: ['bottom'], forms });
  }
  const regions = model.contexts.filter((context) => context.members.includes(node)).map((context) => context.block);
  if (regions.length > 0) {
    // Membership is carried by the node itself, because containment cannot say it: a non-member may
    // overlap a region and a member of two regions can only sit inside one of them (R21, R24). The
    // suffix marks a member whose expansion inherits what it reads, which is otherwise invisible (R39).
    const symbol = traits.expand != null ? `${REGION_SYMBOL}${PASSED_DOWN_SYMBOL}` : REGION_SYMBOL;
    const named = regions.map((region) => ({ text: `${region.name} ${symbol}`, region }));
    const symbolsOnly = regions.map((region) => ({ text: symbol, region }));
    requests.push({ kind: 'regions', fontPx: MARK_FONT_PX, side: 'right', edges: ['top', 'bottom'], forms: [named, symbolsOnly] });
  }
  return requests;
}

function plainRun(text: string): UnplacedRun {
  return { text, region: null };
}

function placedMark(
  ctx: CanvasRenderingContext2D,
  request: MarkRequest,
  shape: NodeShape,
  rect: Rect,
  taken: readonly Rect[],
): NodeMark | null {
  ctx.font = handFontAt(request.fontPx);
  for (const form of request.forms) {
    const widths = form.map((run) => ctx.measureText(run.text).width);
    const width = widths.reduce((sum, runWidth) => sum + runWidth, (form.length - 1) * RUN_GAP);
    const room = freeRoomFor(width, request, shape, rect, taken);
    if (!room) continue;
    let x = room.x;
    const runs = form.map((run, index) => {
      const placed = { ...run, x };
      x += widths[index] + RUN_GAP;
      return placed;
    });
    return { kind: request.kind, rect: room, fontPx: request.fontPx, runs };
  }
  return null;
}

function freeRoomFor(width: number, request: MarkRequest, shape: NodeShape, rect: Rect, taken: readonly Rect[]): Rect | null {
  const height = request.fontPx * MARK_HEIGHT_PER_FONT_PX;
  for (const edge of request.edges) {
    for (const offset of rowOffsets(edge, rect.h)) {
      const middleY = edge === 'top' ? rect.y + offset : rect.y + rect.h - offset;
      const row = { top: middleY - height / 2, bottom: middleY + height / 2 };
      const x = freeXIn(row, width, request.side, shape, rect, taken);
      if (x !== null) return { x, y: row.top, w: width, h: height };
    }
  }
  return null;
}

// Down to the node's middle: past it a mark would hang on the wrong edge.
function rowOffsets(edge: Edge, nodeHeight: number): number[] {
  const preferred = edge === 'top' ? PREFERRED_TOP_OFFSET : PREFERRED_BOTTOM_OFFSET;
  const offsets = [preferred, TIGHTER_OFFSET];
  for (let offset = preferred + ROW_STEP; offset <= nodeHeight / 2; offset += ROW_STEP) offsets.push(offset);
  return offsets;
}

function freeXIn(
  row: { top: number; bottom: number },
  width: number,
  side: Side,
  shape: NodeShape,
  rect: Rect,
  taken: readonly Rect[],
): number | null {
  const top = outlineSpanAt(shape, rect, row.top);
  const bottom = outlineSpanAt(shape, rect, row.bottom);
  if (!top || !bottom) return null;
  const left = Math.max(top.left, bottom.left) + MARK_OUTLINE_INSET;
  const right = Math.min(top.right, bottom.right) - MARK_OUTLINE_INSET;
  const inTheWay = taken
    .filter((other) => other.w > 0 && other.y < row.bottom && other.y + other.h > row.top)
    .sort((a, b) => a.x - b.x);
  const gaps: { from: number; to: number }[] = [];
  let from = left;
  for (const other of inTheWay) {
    gaps.push({ from, to: other.x - MARK_CLEARANCE });
    from = Math.max(from, other.x + other.w + MARK_CLEARANCE);
  }
  gaps.push({ from, to: right });
  const roomy = gaps.map((gap) => ({ from: gap.from, to: Math.min(gap.to, right) })).filter((gap) => gap.to - gap.from >= width);
  if (roomy.length === 0) return null;
  return side === 'left' ? roomy[0].from : roomy[roomy.length - 1].to - width;
}
