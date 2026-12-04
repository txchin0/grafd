// User-level options for the editor chrome. These live in localStorage rather than in
// grafd.manifest.json because they describe how this browser draws any workspace, not
// anything about a workspace's documents — the manifest travels inside a .zip export, and
// one person's display choices must not ride along into someone else's copy.

export const PREFERENCES_STORAGE_KEY = 'grafd.preferences';

import { DEFAULT_DRAWING_STYLE, isStrokeWidth, type StrokeWidth } from '../shared/canvas-drawings.js';
import { isArrowhead, isLineStyle, type Arrowhead, type LineStyle } from '../shared/canvas-edge-style.js';
import { isLayerColor } from '../shared/canvas-layer.js';
import { EDITOR_LINK_SCHEMES, type EditorLinkScheme } from './reference-link.js';
import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from './theme.js';

export interface Preferences {
  showCanvasGrid: boolean;
  openSubgraphOnDoubleClick: boolean;
  editorLinkScheme: EditorLinkScheme;
  theme: ThemeId;
  sidebarCollapsed: boolean;
  // The pen the draw and arrow tools pick up with: a colour slot or `#rrggbb` (null for the
  // theme's own colour) and a width, and for an arrow its line and the head at each end.
  drawColor: string | null;
  drawWidth: StrokeWidth;
  drawLine: LineStyle;
  drawStartHead: Arrowhead;
  drawEndHead: Arrowhead;
}

export function defaultPreferences(): Preferences {
  return {
    showCanvasGrid: true,
    openSubgraphOnDoubleClick: true,
    editorLinkScheme: 'vscode',
    theme: DEFAULT_THEME_ID,
    sidebarCollapsed: false,
    drawColor: DEFAULT_DRAWING_STYLE.color,
    drawWidth: DEFAULT_DRAWING_STYLE.width,
    drawLine: DEFAULT_DRAWING_STYLE.line,
    drawStartHead: DEFAULT_DRAWING_STYLE.startHead,
    drawEndHead: DEFAULT_DRAWING_STYLE.endHead,
  };
}

// Tolerant of hand-edited or older stored values: anything missing or of the wrong type
// falls back to its default, so a bad entry can never keep the editor from booting.
export function parsePreferences(text: string | null | undefined): Preferences {
  const defaults = defaultPreferences();
  if (!text) return defaults;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return defaults;
  }
  if (typeof raw !== 'object' || raw == null) return defaults;
  const record = raw as Record<string, unknown>;
  return {
    showCanvasGrid: typeof record.showCanvasGrid === 'boolean' ? record.showCanvasGrid : defaults.showCanvasGrid,
    openSubgraphOnDoubleClick: typeof record.openSubgraphOnDoubleClick === 'boolean'
      ? record.openSubgraphOnDoubleClick
      : defaults.openSubgraphOnDoubleClick,
    editorLinkScheme: isEditorLinkScheme(record.editorLinkScheme)
      ? record.editorLinkScheme
      : defaults.editorLinkScheme,
    theme: isThemeId(record.theme) ? record.theme : defaults.theme,
    sidebarCollapsed: typeof record.sidebarCollapsed === 'boolean'
      ? record.sidebarCollapsed
      : defaults.sidebarCollapsed,
    drawColor: isLayerColor(record.drawColor) ? record.drawColor : defaults.drawColor,
    drawWidth: isStrokeWidth(record.drawWidth) ? record.drawWidth : defaults.drawWidth,
    drawLine: isLineStyle(record.drawLine) ? record.drawLine : defaults.drawLine,
    drawStartHead: isArrowhead(record.drawStartHead) ? record.drawStartHead : defaults.drawStartHead,
    drawEndHead: isArrowhead(record.drawEndHead) ? record.drawEndHead : defaults.drawEndHead,
  };
}

function isEditorLinkScheme(value: unknown): value is EditorLinkScheme {
  return EDITOR_LINK_SCHEMES.includes(value as EditorLinkScheme);
}

export function loadPreferences(): Preferences {
  try {
    return parsePreferences(localStorage.getItem(PREFERENCES_STORAGE_KEY));
  } catch {
    return defaultPreferences();
  }
}

export function savePreferences(preferences: Preferences): void {
  try {
    localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch (error) {
    console.error('Could not save preferences', error);
  }
}
