import { describe, expect, it } from 'vitest';
import { parseFlow, type FlowNode } from '../src/shared/flow-format.js';
import { descriptionBandOf, layOutNodeText, nodeTypography, titleBandOf, titleFont } from '../src/client/canvas/node-metrics.js';
import { wrapTextLines } from '../src/shared/node-text-metrics.js';

const NODE: FlowNode = parseFlow('Check the order\n  pos: 0, 0, 200, 88\n').items
  .flatMap((item) => (item.kind === 'node' ? [item.node] : []))[0];
const RECT = { x: 0, y: 0, w: 200, h: 88 };
const LONG_DESCRIPTION = 'Every word of this description wraps onto a line of its own once the text is large enough';

// Each character as wide as half the font size, read back from the font string the layout set.
function proportionalContext(): CanvasRenderingContext2D {
  const context = {
    font: '',
    measureText(text: string) {
      const fontPx = Number(/([\d.]+)px/.exec(context.font)![1]);
      return { width: text.length * fontPx * 0.5 };
    },
  };
  return context as unknown as CanvasRenderingContext2D;
}

describe('node text sizes', () => {
  it('scales the title font and the band the inline title editor overlays', () => {
    const medium = layOutNodeText(proportionalContext(), NODE, RECT, null, nodeTypography('medium'));
    const large = layOutNodeText(proportionalContext(), NODE, RECT, null, nodeTypography('large'));
    expect(titleFont(large.typography)).toContain(`${nodeTypography('large').titleFontPx}px`);
    expect(titleBandOf(RECT, large).h).toBeGreaterThan(titleBandOf(RECT, medium).h);
  });

  it('fits fewer description lines into the same node as the text grows', () => {
    const small = layOutNodeText(proportionalContext(), NODE, RECT, LONG_DESCRIPTION, nodeTypography('small'));
    const extraLarge = layOutNodeText(proportionalContext(), NODE, RECT, LONG_DESCRIPTION, nodeTypography('x-large'));
    expect(extraLarge.descriptionLines.length).toBeLessThan(small.descriptionLines.length);
  });
});

describe('the description band', () => {
  const TALL_RECT = { x: 0, y: 0, w: 200, h: 160 };

  it('sits under the title band, one line tall for each line drawn', () => {
    const layout = layOutNodeText(proportionalContext(), NODE, TALL_RECT, 'One\nTwo', nodeTypography('medium'));
    const title = titleBandOf(TALL_RECT, layout);
    const description = descriptionBandOf(TALL_RECT, layout);
    expect(description.y).toBeGreaterThanOrEqual(title.y + title.h);
    expect(description.h).toBe(2 * layout.typography.descriptionLineHeight);
  });

  it('is one line tall under the title when there is no description to draw', () => {
    const layout = layOutNodeText(proportionalContext(), NODE, RECT, null, nodeTypography('medium'));
    const title = titleBandOf(RECT, layout);
    const description = descriptionBandOf(RECT, layout);
    expect(description.y).toBeGreaterThanOrEqual(title.y + title.h);
    expect(description.h).toBe(layout.typography.descriptionLineHeight);
  });
});

describe('wrapping across line breaks', () => {
  const characterWidth = (run: string) => run.length;

  it('starts a new line at every break and keeps a blank line blank', () => {
    expect(wrapTextLines('one two\n\nthree', 100, 10, characterWidth)).toEqual(['one two', '', 'three']);
  });

  it('wraps each line on its own', () => {
    expect(wrapTextLines('aaa bbb\nccc', 4, 10, characterWidth)).toEqual(['aaa', 'bbb', 'ccc']);
  });

  it('shares one line budget across the breaks and ends the last kept line in an ellipsis', () => {
    expect(wrapTextLines('first line\nsecond line\nthird', 100, 2, characterWidth)).toEqual(['first line', 'second…']);
  });
});
