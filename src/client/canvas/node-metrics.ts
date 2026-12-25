// How a node's text is laid out: where the title and description wrap inside its rect, and
// the bands the title and the description occupy. Measurement only — nothing here paints.
//
// The inline title and description editors overlay the bands computed here while the painter
// fills the same bands with text, so the two must agree exactly or an overlay drifts off the ink.
// Keeping the font strings and the wrapping in one place is what stops them from diverging.

import type { NodeTextSize } from '../../shared/canvas-layer.js';
import type { FlowNode, Rect } from '../../shared/flow-format.js';
import {
  DESCRIPTION_FONT_PX,
  DESCRIPTION_LINE_HEIGHT,
  NODE_TEXT_SCALES,

  NODE_TEXT_SIDE_PADDING,
  TITLE_DESCRIPTION_GAP,
  TITLE_FONT_PX,
  TITLE_LINE_HEIGHT,
  TITLE_MAX_LINES,
  wrapTextLines,
} from '../../shared/node-text-metrics.js';
import { handFontFamily } from '../canvas-font.js';

// Both text runs are drawn on a middle baseline, so the first description line sits a little
// tighter under the title than the block-height gap suggests.
const DESCRIPTION_FIRST_LINE_NUDGE = 4;

export const FRAME_TITLE_FONT_PX = 13;
export const FRAME_TITLE_LINE_HEIGHT = 18;
export const FRAME_TITLE_LEFT = 12;
export const FRAME_TITLE_MIDDLE_Y = 16;
// Keeps the frame's title clear of the expand/collapse badges in the header strip.
export const FRAME_TITLE_RIGHT_INSET = 64;
export const REGION_LABEL_RIGHT_INSET = 16;

const FRAME_TITLE_HIT_PADDING = 6;

// A node's text metrics at one text size.
export interface NodeTypography {
  titleFontPx: number;
  titleLineHeight: number;
  descriptionFontPx: number;
  descriptionLineHeight: number;
  titleDescriptionGap: number;
  descriptionFirstLineNudge: number;
}

export function nodeTypography(size: NodeTextSize): NodeTypography {
  const scale = NODE_TEXT_SCALES[size];
  return {
    titleFontPx: TITLE_FONT_PX * scale,
    titleLineHeight: TITLE_LINE_HEIGHT * scale,
    descriptionFontPx: DESCRIPTION_FONT_PX * scale,
    descriptionLineHeight: DESCRIPTION_LINE_HEIGHT * scale,
    titleDescriptionGap: TITLE_DESCRIPTION_GAP * scale,
    descriptionFirstLineNudge: DESCRIPTION_FIRST_LINE_NUDGE * scale,
  };
}

export function titleFont(typography: NodeTypography): string {
  return handFontAt(typography.titleFontPx, 600);
}

export function descriptionFont(typography: NodeTypography): string {
  return handFontAt(typography.descriptionFontPx);
}

export function frameTitleFont(): string {
  return `600 ${FRAME_TITLE_FONT_PX}px ${handFontFamily()}`;
}

export function handFontAt(sizePx: number, weight?: number | string): string {
  const size = `${sizePx}px ${handFontFamily()}`;
  return weight == null ? size : `${weight} ${size}`;
}

export interface NodeTextLayout {
  typography: NodeTypography;
  titleLines: string[];
  descriptionLines: string[];
  maxWidth: number;
  firstLineMiddleY: number;
  // Whether everything the node has to say is drawn whole. Where it is not, what is drawn says so:
  // a line cut short ends in an ellipsis, and a description with no room for even one line leaves
  // an ellipsis in its place — on a line of its own, or after the title when there is none for it.
  showsEverything: boolean;
  // The middle of the ellipsis standing in for a description that is not drawn at all.
  hiddenDescriptionMiddleY: number | null;
}

// What of a text box the text may use beyond what the box itself says.
export interface NodeTextRoom {
  // How far below the top of the box the text has to start to clear the badges — negative when they
  // sit above the box and only keep a title from spilling up into them. Null without badges.
  startsBelow: number | null;
  // How far past the box, above and below, a title may reach and still be inside the outline: a
  // diamond's text box is far shorter than the diamond is at its middle.
  spill: number;
}

const WHOLE_BOX: NodeTextRoom = { startsBelow: null, spill: 0 };
export const HIDDEN_TEXT_MARK = '…';
// An ellipsis inks only the foot of its line, so one standing alone needs far less than a line.
const HIDDEN_TEXT_MARK_HEIGHT = 8;

// Measures against `ctx`'s current font, so callers set the font for the run being wrapped.
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  return wrapTextLines(text, maxWidth, maxLines, (run) => ctx.measureText(run).width);
}

// Leaves ctx.font set to the description font.
export function layOutNodeText(
  ctx: CanvasRenderingContext2D,
  node: Pick<FlowNode, 'name'>,
  rect: Rect,
  description: string | null,
  typography: NodeTypography,
  room: NodeTextRoom = WHOLE_BOX,
): NodeTextLayout {
  const { titleLineHeight, descriptionLineHeight, titleDescriptionGap } = typography;
  const maxWidth = Math.max(1, rect.w - 2 * NODE_TEXT_SIDE_PADDING);
  const takenAtTop = Math.max(0, room.startsBelow ?? 0);
  const linesFitWidth = (lines: string[]) => lines.every((line) => ctx.measureText(line).width <= maxWidth);

  ctx.font = titleFont(typography);
  const allTitleLines = wrapText(ctx, node.name, maxWidth, Infinity);
  const titleHeight = rect.h - takenAtTop + Math.min(room.spill, titleLineHeight / 2);
  const titleLineLimit = Math.max(1, Math.min(TITLE_MAX_LINES, Math.floor(titleHeight / titleLineHeight)));
  const titleLines = wrapText(ctx, node.name, maxWidth, titleLineLimit);
  const titleFits = allTitleLines.length <= titleLineLimit && linesFitWidth(allTitleLines);

  ctx.font = descriptionFont(typography);
  const allDescriptionLines = description ? wrapText(ctx, description, maxWidth, Infinity) : [];
  // Part of the height is kept clear of text, so it never touches the outline — or the badges.
  const keptClear = Math.max(titleLineHeight, takenAtTop > 0 ? takenAtTop + titleDescriptionGap : 0);
  const descriptionLineBudget = Math.max(
    0,
    Math.floor((rect.h - keptClear - titleLines.length * titleLineHeight) / descriptionLineHeight),
  );
  const descriptionLines = description ? wrapText(ctx, description, maxWidth, descriptionLineBudget) : [];
  const descriptionFits = allDescriptionLines.length <= descriptionLineBudget && linesFitWidth(allDescriptionLines);

  const descriptionIsHidden = allDescriptionLines.length > 0 && descriptionLines.length === 0;
  const hiddenMarkHeight = (HIDDEN_TEXT_MARK_HEIGHT * descriptionLineHeight) / DESCRIPTION_LINE_HEIGHT;
  const titlesHeight = titleLines.length * titleLineHeight;
  const marksHiddenBelow = descriptionIsHidden && titlesHeight + hiddenMarkHeight <= rect.h - takenAtTop + room.spill;
  if (descriptionIsHidden && !marksHiddenBelow) {
    const last = titleLines.length - 1;
    titleLines[last] = `${titleLines[last].replace(/…$/, '')}${HIDDEN_TEXT_MARK}`;
  }

  const blockHeight = titlesHeight
    + (descriptionLines.length ? titleDescriptionGap + descriptionLines.length * descriptionLineHeight : 0)
    + (marksHiddenBelow ? hiddenMarkHeight : 0);
  const centredTop = (rect.h - blockHeight) / 2;
  const blockTop = rect.y + Math.max(room.startsBelow ?? centredTop, centredTop);

  return {
    typography,
    titleLines,
    descriptionLines,
    maxWidth,
    firstLineMiddleY: blockTop + titleLineHeight / 2,
    showsEverything: titleFits && descriptionFits,
    hiddenDescriptionMiddleY: marksHiddenBelow ? blockTop + titlesHeight : null,
  };
}

export function titleBandOf(rect: Rect, layout: NodeTextLayout): Rect {
  return {
    x: rect.x + NODE_TEXT_SIDE_PADDING,
    y: layout.firstLineMiddleY - layout.typography.titleLineHeight / 2,
    w: layout.maxWidth,
    h: Math.max(1, layout.titleLines.length) * layout.typography.titleLineHeight,
  };
}

// The band the description lines are drawn in — one line tall when there are none, which is where
// a description being written starts.
export function descriptionBandOf(rect: Rect, layout: NodeTextLayout): Rect {
  const { typography } = layout;
  const firstLineMiddleY = layout.firstLineMiddleY
    + layout.titleLines.length * typography.titleLineHeight
    + typography.descriptionFirstLineNudge;
  return {
    x: rect.x + NODE_TEXT_SIDE_PADDING,
    y: firstLineMiddleY - typography.descriptionLineHeight / 2,
    w: layout.maxWidth,
    h: Math.max(1, layout.descriptionLines.length) * typography.descriptionLineHeight,
  };
}

export function frameTitleBand(ctx: CanvasRenderingContext2D, node: FlowNode, frame: Rect): Rect {
  return headerLabelBand(ctx, node.name, frame, FRAME_TITLE_RIGHT_INSET);
}

// A region's name sits where a frame's title does, but a region carries no badges (R47), so its
// label may run closer to the right edge. Both go through here so the band a hit test measures is
// the band the painter fills.
export function regionLabelBand(ctx: CanvasRenderingContext2D, name: string, region: Rect): Rect {
  return headerLabelBand(ctx, name, region, REGION_LABEL_RIGHT_INSET);
}

function headerLabelBand(ctx: CanvasRenderingContext2D, text: string, rect: Rect, rightInset: number): Rect {
  ctx.font = frameTitleFont();
  const available = rect.w - rightInset;
  const width = Math.min(available, ctx.measureText(text).width) + 2 * FRAME_TITLE_HIT_PADDING;
  return {
    x: rect.x + FRAME_TITLE_LEFT - FRAME_TITLE_HIT_PADDING,
    y: rect.y + FRAME_TITLE_MIDDLE_Y - FRAME_TITLE_LINE_HEIGHT / 2,
    w: width,
    h: FRAME_TITLE_LINE_HEIGHT,
  };
}
