// How a node's text is set at the medium text size, and how it wraps — and how big the pill an
// edge's label is drawn in. The painter measures with the canvas (client/canvas/node-metrics.ts)
// while the layout, which runs where there is no canvas, can only estimate (node-size-estimate.ts);
// both wrap through here, so a layout sized for some number of lines is sized for the lines the
// painter will actually draw.

import type { NodeTextSize } from './canvas-layer.js';

export const NODE_TEXT_SIDE_PADDING = 13;
export const TITLE_FONT_PX = 15;
export const TITLE_LINE_HEIGHT = 20;
export const DESCRIPTION_FONT_PX = 12.5;
export const DESCRIPTION_LINE_HEIGHT = 16;
export const TITLE_DESCRIPTION_GAP = 6;
export const TITLE_MAX_LINES = 2;
// What the layout sizes a node for. The painter draws however many lines the node has room for.
export const DESCRIPTION_MAX_LINES = 4;

// The medium text size, given above, is scaled as a whole for every other size.
export const NODE_TEXT_SCALES: Record<NodeTextSize, number> = {
  small: 0.8,
  medium: 1,
  large: 1.3,
  'x-large': 1.7,
};

export const EDGE_LABEL_FONT_PX = 12;
export const EDGE_LABEL_PADDING_X = 7;
export const EDGE_LABEL_HEIGHT = 21;

// Greedy word wrap. A line break in the text (a description may hold them) always starts a new
// line, and a blank line stays blank. A word wider than the line still gets a line of its own,
// and text that runs past `maxLines` ends its last line in an ellipsis.
export function wrapTextLines(
  text: string,
  maxWidth: number,
  maxLines: number,
  widthOf: (run: string) => number,
): string[] {
  if (maxLines <= 0 || text === '') return [];
  const lines = text.split('\n').flatMap((paragraph) => wrapParagraph(paragraph, maxWidth, widthOf));
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S*$/, '…');
  return kept;
}

function wrapParagraph(paragraph: string, maxWidth: number, widthOf: (run: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of paragraph.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;
    if (widthOf(candidate) <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}
