// How a region is drawn: the colour of its outline, label and fill, a fill colour of its own when
// the background should differ, and the pattern the fill is drawn in. This module owns a region's
// canvas-layer entry; canvas-layer.ts only files it under the provider's name, re-keys it with a
// rename and copies it with a duplicate.
//
// A default is never written: an entry holds only what differs from the theme's region look.

import { colorField, patchEntryStyle, type CanvasLayer } from './canvas-layer.js';
import { choiceField, readStyle, type StylePatch, type StyleSchema } from './style-schema.js';

export const REGION_FILL_PATTERNS = ['hachure', 'cross-hatch', 'dots', 'solid', 'none'] as const;
export type RegionFillPattern = (typeof REGION_FILL_PATTERNS)[number];

export interface RegionStyle {
  // Null draws the theme's own region colours.
  color: string | null;
  // Null fills in `color`, so one choice tints the whole region.
  fillColor: string | null;
  fill: RegionFillPattern;
}

export type RegionStylePatch = StylePatch<RegionStyle>;

export function defaultRegionStyle(): RegionStyle {
  return { color: null, fillColor: null, fill: 'hachure' };
}

// A region has two colours, so each is called by its field's name.
export const REGION_STYLE: StyleSchema<RegionStyle> = {
  color: colorField({ code: 'invalid-region-color', called: 'color', drawnInstead: "the region is drawn in the theme's region colour instead" }),
  fillColor: colorField({ code: 'invalid-region-color', called: 'fillColor', drawnInstead: "the region is drawn in the region's colour instead" }),
  fill: choiceField(REGION_FILL_PATTERNS, {
    code: 'unknown-region-fill',
    called: 'fill',
    drawnInstead: 'the region is hatched',
    choicesCalled: 'Fills',
  }),
};

// Every field resolved: what the entry says where it says something valid, the default elsewhere.
export function regionStyleOf(layer: CanvasLayer | null, regionName: string): RegionStyle {
  return readStyle(REGION_STYLE, layer?.regions[regionName], defaultRegionStyle());
}

export function setRegionStyle(layer: CanvasLayer, regionName: string, patch: RegionStylePatch): void {
  patchEntryStyle(layer.regions, regionName, REGION_STYLE, patch, defaultRegionStyle());
}

// The colour a region's fill is drawn in, or null for the theme's own region fill.
export function regionFillColorOf(style: RegionStyle): string | null {
  return style.fillColor ?? style.color;
}
