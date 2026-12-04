// Lints a .flow's canvas layer (`<file>.flow.canvas.json`). A layer is decoration, so nothing
// in it can be an error: a broken layer loads as an empty one and costs only looks. Warnings
// flag what was probably a mistake; entries whose node, edge, region or graph block no longer
// exists are reported as info, since any edit to the .flow made outside the editor leaves some behind.

import {
  CANVAS_LAYER_FORMAT,
  NODE_STYLE,
  canvasLayerIsFromALaterFormat,
  documentIdentities,
  parseCanvasLayer,
  parseJsonObject,
  type CanvasLayer,
} from './canvas-layer.js';
import { EDGE_STYLE } from './canvas-edge-style.js';
import { ARROW_KIND, arrowPointsOf } from './canvas-arrow.js';
import { REGION_STYLE } from './canvas-region-style.js';
import { STROKE_KIND, refusedDrawingStyleFields, strokePointsOf, type CanvasDrawing } from './canvas-drawings.js';
import { refusedStyleFields, type PartialStyleSchema, type StoredFields } from './style-schema.js';
import { TEXT_KIND, isDrawableText, isTextSize } from './canvas-text.js';
import { IMAGE_FOLDER, IMAGE_KIND, isImageFilePath, isImageSource, isInlineImageSource } from './canvas-image.js';
import { drawingBoxOf } from './drawing-geometry.js';
import { DRAWING_MEMBER_KIND, groupMembersOf, type Group } from './canvas-groups.js';
import { byLine, info, warning, type Diagnostic } from './flow-diagnostics.js';
import { parseFlow, type FlowDocument } from './flow-format.js';

const FIRST_LINE = 1;

// `flowText` is the paired .flow's text, or null when no .flow sits beside the layer.
// `imageFiles` is every path in the workspace's image folder, where the caller can list it: an
// image drawn from a file that is not among them is reported. Left out, files are not checked.
export function lintCanvasLayer(layerText: string, flowText: string | null, imageFiles: ReadonlySet<string> | null = null): Diagnostic[] {
  if (!parseJsonObject(layerText)) {
    return [warning('canvas-layer-unreadable', FIRST_LINE, 'The canvas layer is not a JSON object, so the editor ignores it and draws every node and edge in its default look.')];
  }
  if (canvasLayerIsFromALaterFormat(layerText)) {
    return [warning('canvas-layer-later-format', FIRST_LINE, `This canvas layer was written in a later format than ${CANVAS_LAYER_FORMAT}, the one this version reads, so the editor draws every node and edge in its default look and leaves the file as it is. Update grafd to read it.`)];
  }
  const diagnostics: Diagnostic[] = [];
  if (flowText == null) {
    diagnostics.push(warning('canvas-layer-without-flow', FIRST_LINE, 'No .flow file sits beside this canvas layer, so nothing uses it. Delete it, or rename it with the .flow it belonged to.'));
  }
  const layer = parseCanvasLayer(layerText);
  const lineOf = (key: string) => lineOfKey(layerText, key);

  for (const [nodeId, visual] of Object.entries(layer.nodes)) {
    diagnostics.push(...refusedStyleDiagnostics(NODE_STYLE, visual, lineOf(nodeId)));
  }
  for (const [edgeKey, visual] of Object.entries(layer.edges)) {
    diagnostics.push(...refusedStyleDiagnostics(EDGE_STYLE, visual, lineOf(edgeKey)));
  }
  const lineOfRegion = (name: string) => lineOfKey(layerText, name, lineOfKey(layerText, 'regions'));
  for (const [name, visual] of Object.entries(layer.regions)) {
    diagnostics.push(...refusedStyleDiagnostics(REGION_STYLE, visual, lineOfRegion(name)));
  }

  const flow = flowText != null ? parseFlow(flowText) : null;
  diagnostics.push(...drawingDiagnostics(layerText, flow));
  if (imageFiles) diagnostics.push(...missingImageDiagnostics(layerText, imageFiles));
  diagnostics.push(...groupDiagnostics(layerText));
  if (flow) diagnostics.push(...staleEntries(layer, flow, lineOf, lineOfRegion));
  return diagnostics.sort(byLine);
}

// A warning for every field of a look stored as something it cannot be, in the words its schema
// gives it: the linter knows no field of any look itself.
function refusedStyleDiagnostics<Style>(schema: PartialStyleSchema<Style>, stored: StoredFields, line: number): Diagnostic[] {
  return refusedStyleFields(schema, stored).map(({ code, message }) => warning(code, line, message));
}

// Read from the raw JSON rather than the parsed layer, which already dropped what is broken.
function drawingDiagnostics(layerText: string, flow: FlowDocument | null): Diagnostic[] {
  const drawings = parseJsonObject(layerText)?.drawings;
  if (drawings === undefined) return [];
  const drawingsLine = lineOfKey(layerText, 'drawings');
  if (!Array.isArray(drawings)) {
    return [warning('invalid-drawings', drawingsLine, '`drawings` is not a list, so no drawing in it is shown. The editor keeps it as it is, and makes no drawing edits, until it is fixed.')];
  }
  const blockNames = flow ? graphBlockNamesOf(flow) : null;
  const seenIds = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  drawings.forEach((drawing: unknown, index) => {
    const line = lineOfDrawing(layerText, drawingsLine, index, drawing);
    if (typeof drawing !== 'object' || drawing == null || Array.isArray(drawing)) {
      diagnostics.push(warning('invalid-drawings', line, `Drawing ${index + 1} is not an object; the editor drops it on its next save.`));
      return;
    }
    const entry = drawing as Record<string, unknown>;
    if (typeof entry.id === 'string') {
      if (seenIds.has(entry.id)) diagnostics.push(warning('duplicate-drawing-id', line, `Another drawing already has id ${entry.id}; editing one of them edits both.`));
      seenIds.add(entry.id);
    }
    const kind = drawnKindOf(entry.kind);
    if (!kind) return;
    const { terms, geometryDiagnostics } = DRAWING_KIND_LINTS[kind];
    diagnostics.push(
      ...filingDiagnostics(entry, line, blockNames, terms),
      ...geometryDiagnostics(entry, line),
      ...refusedDrawingStyleFields(kind, entry).map(({ code, message }) => warning(code, line, message)),
    );
  });
  return diagnostics;
}

// What each kind of drawing this editor draws is checked for besides its look, which its schema
// answers for: what it is called, and whether it has what it takes to be drawn at all. A kind added
// to `CanvasDrawing` does not compile until it has a row.
interface DrawingKindLint {
  terms: DrawingKindTerms;
  geometryDiagnostics(drawing: StoredFields, line: number): Diagnostic[];
}

const DRAWING_KIND_LINTS: { [Kind in CanvasDrawing['kind']]: DrawingKindLint } = {
  [STROKE_KIND]: { terms: { noun: 'stroke', invalidCode: 'invalid-stroke' }, geometryDiagnostics: strokeDiagnostics },
  [TEXT_KIND]: { terms: { noun: 'text', invalidCode: 'invalid-text' }, geometryDiagnostics: textDiagnostics },
  [IMAGE_KIND]: { terms: { noun: 'image', invalidCode: 'invalid-image' }, geometryDiagnostics: imageDiagnostics },
  [ARROW_KIND]: { terms: { noun: 'arrow', invalidCode: 'invalid-arrow' }, geometryDiagnostics: arrowDiagnostics },
};

// Null for a kind this editor does not draw: a later editor wrote it, and it is carried through as
// it is, so there is nothing here to say about it.
function drawnKindOf(kind: unknown): CanvasDrawing['kind'] | null {
  if (typeof kind !== 'string' || !Object.hasOwn(DRAWING_KIND_LINTS, kind)) return null;
  return kind as CanvasDrawing['kind'];
}

// A group names its members by id, so it is checked against the drawings the layer holds.
function groupDiagnostics(layerText: string): Diagnostic[] {
  const raw = parseJsonObject(layerText);
  const groups = raw?.groups;
  if (groups === undefined) return [];
  const groupsLine = lineOfKey(layerText, 'groups');
  if (!Array.isArray(groups)) {
    return [warning('invalid-groups', groupsLine, '`groups` is not a list, so no group in it holds anything together. The editor keeps it as it is, and makes no drawing edits, until it is fixed.')];
  }
  const drawingIds = new Set(
    (Array.isArray(raw?.drawings) ? raw.drawings : []).flatMap((drawing: unknown) => {
      const id = typeof drawing === 'object' && drawing != null ? (drawing as Record<string, unknown>).id : undefined;
      return typeof id === 'string' ? [id] : [];
    }),
  );
  const diagnostics: Diagnostic[] = [];
  groups.forEach((group: unknown, index) => {
    const line = groupsLine + 1 + index;
    if (typeof group !== 'object' || group == null || Array.isArray(group)) {
      diagnostics.push(warning('invalid-groups', line, `Group ${index + 1} is not an object; the editor drops it on its next save.`));
      return;
    }
    if (!Array.isArray((group as Group).members)) {
      diagnostics.push(warning('invalid-groups', line, `Group ${index + 1} has no \`members\` list, so it holds nothing together. The editor keeps it as written.`));
      return;
    }
    const missing = groupMembersOf(group as Group)
      .filter((member) => member.kind === DRAWING_MEMBER_KIND && !drawingIds.has(member.id));
    for (const member of missing) {
      diagnostics.push(info('stale-group-member', line, `No drawing has id ${member.id} any more; the group no longer holds it.`));
    }
  });
  return diagnostics;
}

// The words and the code every kind of drawing is told in that it cannot be found or filed.
interface DrawingKindTerms {
  noun: string;
  invalidCode: string;
}

// Past this many characters of source, one image makes every write of its layer heavy: the layer
// is rewritten whole on each edit and kept whole in each undo step.
export const LARGE_IMAGE_SOURCE_LENGTH = 2_000_000;

function strokeDiagnostics(stroke: StoredFields, line: number): Diagnostic[] {
  if (strokePointsOf(stroke.points)) return [];
  return [warning('invalid-stroke', line, 'This stroke\'s `points` must be a non-empty list of [x, y] number pairs; it is not drawn.')];
}

function textDiagnostics(text: StoredFields, line: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (!isDrawableText(text.text)) {
    diagnostics.push(warning('invalid-text', line, 'This text\'s `text` must be a string with something besides spaces in it; it is not drawn.'));
  }
  if (!drawingBoxOf(text.box)) {
    diagnostics.push(warning('invalid-text', line, 'This text\'s `box` must be [x, y, width, height] with a positive width and height; it is not drawn.'));
  }
  if (text.size !== undefined && !isTextSize(text.size)) {
    diagnostics.push(warning('invalid-text-size', line, `Invalid size ${JSON.stringify(text.size)}; the text is drawn as large as its box holds. A size is a positive number.`));
  }
  if (text.wrap !== undefined && typeof text.wrap !== 'boolean') {
    diagnostics.push(warning('invalid-text-wrap', line, `Invalid wrap ${JSON.stringify(text.wrap)}; the text is not wrapped. \`wrap\` is true or false.`));
  }
  return diagnostics;
}

function imageDiagnostics(image: StoredFields, line: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (!isImageSource(image.src)) {
    diagnostics.push(warning('invalid-image', line, `This image's \`src\` must be the path of a file in \`${IMAGE_FOLDER}/\`, as the editor writes it, or a base64 \`data:image/png\`, \`jpeg\`, \`webp\` or \`gif\` URL; it is not drawn.`));
  } else if (isInlineImageSource(image.src) && image.src.length > LARGE_IMAGE_SOURCE_LENGTH) {
    diagnostics.push(info('large-image', line, `This image is ${Math.round(image.src.length / 1_000_000)} MB of text inside the layer; every edit to this layer rewrites it. Pasted into the editor again, it is kept as a file in \`${IMAGE_FOLDER}/\` instead.`));
  }
  if (!drawingBoxOf(image.box)) {
    diagnostics.push(warning('invalid-image', line, "This image's `box` must be [x, y, width, height] with a positive width and height; it is not drawn."));
  }
  return diagnostics;
}

function arrowDiagnostics(arrow: StoredFields, line: number): Diagnostic[] {
  if (arrowPointsOf(arrow.points)) return [];
  return [warning('invalid-arrow', line, 'This arrow\'s `points` must be exactly two [x, y] number pairs, where it starts and where it points; it is not drawn.')];
}

// What every kind of drawing needs to be found and shown at all: an id, and a graph to be filed under.
function filingDiagnostics(
  drawing: StoredFields,
  line: number,
  blockNames: Set<string> | null,
  { noun, invalidCode }: DrawingKindTerms,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (typeof drawing.id !== 'string' || drawing.id === '') {
    diagnostics.push(warning(invalidCode, line, `This ${noun} has no \`id\`, so it is not drawn.`));
  }
  if (drawing.graph !== undefined && typeof drawing.graph !== 'string') {
    diagnostics.push(warning(invalidCode, line, `This ${noun}'s \`graph\` must name a \`graph:\` block; it is not drawn.`));
  } else if (typeof drawing.graph === 'string' && blockNames && !blockNames.has(drawing.graph)) {
    diagnostics.push(info('unknown-drawing-graph', line, `No \`graph: ${drawing.graph}\` block is in the .flow any more; this ${noun} is never shown.`));
  }
  return diagnostics;
}

// An image whose file is gone is still there to select and move, and is drawn as an empty box.
function missingImageDiagnostics(layerText: string, imageFiles: ReadonlySet<string>): Diagnostic[] {
  const drawings = parseJsonObject(layerText)?.drawings;
  if (!Array.isArray(drawings)) return [];
  const drawingsLine = lineOfKey(layerText, 'drawings');
  return drawings.flatMap((drawing: unknown, index) => {
    const src = typeof drawing === 'object' && drawing != null ? (drawing as StoredFields).src : undefined;
    if (!isImageFilePath(src) || imageFiles.has(src)) return [];
    return [warning('missing-image-file', lineOfDrawing(layerText, drawingsLine, index, drawing), `No file ${src} is in the workspace, so this image is drawn as an empty box. Put the file back, or delete the image.`)];
  });
}

function graphBlockNamesOf(flow: FlowDocument): Set<string> {
  return new Set(flow.items.flatMap((item) => (item.kind === 'graph' ? [item.name] : [])));
}

function staleEntries(
  layer: CanvasLayer,
  flow: FlowDocument,
  lineOf: (key: string) => number,
  lineOfRegion: (name: string) => number,
): Diagnostic[] {
  const identities = documentIdentities(flow);
  const nodeIds = new Set(identities.nodeIds.values());
  const edgeKeys = new Set(identities.edgeKeys.values());
  const regionNames = new Set(identities.contextNames.values());
  const stale: Diagnostic[] = [];
  for (const nodeId of Object.keys(layer.nodes)) {
    if (!nodeIds.has(nodeId)) {
      stale.push(info('stale-canvas-entry', lineOf(nodeId), `No node with id ${nodeId} is in the .flow any more; its visuals are unused.`));
    }
  }
  for (const edgeKey of Object.keys(layer.edges)) {
    if (!edgeKeys.has(edgeKey)) {
      stale.push(info('stale-canvas-entry', lineOf(edgeKey), `No edge matches ${JSON.stringify(edgeKey)} any more; its visuals are unused.`));
    }
  }
  for (const name of Object.keys(layer.regions)) {
    if (!regionNames.has(name)) {
      stale.push(info('stale-canvas-entry', lineOfRegion(name), `No \`context: ${name}\` block is in the .flow any more; its visuals are unused.`));
    }
  }
  return stale;
}

// The line a key is written on, found by its JSON spelling at or after `fromLine`; that line
// when the key's text cannot be found (it is reported, just less precisely).
function lineOfKey(text: string, key: string, fromLine = FIRST_LINE): number {
  const index = text.indexOf(`${JSON.stringify(key)}:`, indexOfLine(text, fromLine));
  if (index === -1) return fromLine;
  return lineAtIndex(text, index);
}

function indexOfLine(text: string, line: number): number {
  let index = 0;
  for (let current = FIRST_LINE; current < line; current += 1) {
    const lineEnd = text.indexOf('\n', index);
    if (lineEnd === -1) return index;
    index = lineEnd + 1;
  }
  return index;
}

// A drawing is a value, not a key, so it is found by position: the editor writes one drawing per
// line after the `drawings` key. A hand-formatted file is searched for the drawing's id instead,
// and failing that the `drawings` key's own line is reported.
function lineOfDrawing(text: string, drawingsLine: number, index: number, drawing: unknown): number {
  const id = typeof drawing === 'object' && drawing != null ? (drawing as Record<string, unknown>).id : undefined;
  const positionalLine = drawingsLine + 1 + index;
  const lineText = text.split('\n')[positionalLine - 1] ?? '';
  if (typeof id !== 'string' || lineText.includes(JSON.stringify(id))) {
    return lineText.trim() === '' ? drawingsLine : positionalLine;
  }
  for (const spelling of [`"id":${JSON.stringify(id)}`, `"id": ${JSON.stringify(id)}`]) {
    const found = text.indexOf(spelling);
    if (found !== -1) return lineAtIndex(text, found);
  }
  return drawingsLine;
}

function lineAtIndex(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}
