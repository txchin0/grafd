// A canvas context that only measures: each character as wide as half the font size, read back from
// the font string that was set.

export const CHARACTER_WIDTH_PER_FONT_PX = 0.5;

const fontSizes = new Map<string, number>();

export function proportionalWidthOf(text: string, font: string): number {
  let fontPx = fontSizes.get(font);
  if (fontPx === undefined) {
    fontPx = Number(/([\d.]+)px/.exec(font)?.[1] ?? 0);
    fontSizes.set(font, fontPx);
  }
  return text.length * fontPx * CHARACTER_WIDTH_PER_FONT_PX;
}

export function proportionalContext(): CanvasRenderingContext2D {
  const context = {
    font: '',
    measureText: (text: string) => ({ width: proportionalWidthOf(text, context.font) }),
  };
  return context as unknown as CanvasRenderingContext2D;
}
