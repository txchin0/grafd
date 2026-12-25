// What the canvas's drawing gestures write. A stroke, a text, an image or an arrow is stored in the canvas layer of
// the file that owns the graph it was made in, filed under that graph's scope — one made inside an
// unfolded frame belongs to the subgraph the frame shows, whichever file that lives in.
//
// Every operation is one undoable action, or joins the action already open: a stroke dragged or
// deleted together with nodes lands in the same undo step, and strokes selected in several files
// at once are still edited in one.

import { canvasLayerPathOf, type CanvasLayer } from '../shared/canvas-layer.js';
import {
  STROKE_KIND,
  drawingBounds,
  transformedDrawing,
  type CanvasDrawing,
  addArrowDrawing,
  addImageDrawing,
  addStroke,
  addTextDrawing,
  drawingsToCopy,
  pasteDrawings as pasteDrawingsInto,
  removeDrawings,
  setArrowEnd,
  setDrawingStyle,
  setTextDrawing,
  transformDrawings,
  type CarriedDrawings,
  type DrawingStyle,
  type DrawingStylePatch,
  type Stroke,
} from '../shared/canvas-drawings.js';
import { isIdentityTransform, isStretch, transformedRect, translationBy, type DrawingTransform } from '../shared/drawing-geometry.js';
import { TEXT_KIND, textDrawingOf, type TextDrawing } from '../shared/canvas-text.js';
import { IMAGE_KIND, type ImageDrawing } from '../shared/canvas-image.js';
import { ARROW_KIND, withArrowEnd, type ArrowDrawing } from '../shared/canvas-arrow.js';
import type { EdgeEnd } from '../shared/canvas-edge-style.js';
import { groupDrawings as groupDrawingsIn, ungroupDrawings as ungroupDrawingsIn } from '../shared/canvas-groups.js';
import { newUuid, type FlowNode, type Rect } from '../shared/flow-format.js';
import { boundsOfRects } from '../shared/rect-math.js';
import { drawingOffsetOf, offsetOfDrawingShownAt, shownDrawingIn } from './canvas/drawing-displacement.js';
import {
  distinctDrawingMoves,
  drawingWritesOf,
  type DrawingMove,
  type DrawingSelection,
  type StoredDrawing,
} from './canvas/drawing-selection.js';
import type { DocumentOwner } from './canvas/expansion.js';
import type { CanvasLayerSync } from './canvas-layer-sync.js';
import type { EditSession } from './edit-session.js';
import { graphBlockNames, type FlowModel } from './flow-doc.js';
import type { Point } from './geometry.js';
import { relaidOutText, textBoxFor, type LineMeasurer } from './canvas/text-drawing-layout.js';

export interface CreationTarget {
  owner: DocumentOwner;
  scope: string | null;
}

// A text about to be written, its point and size in the coordinate space of the graph under
// `frameHost`.
export interface NewText {
  text: string;
  topLeft: Point;
  frameHost: FlowNode | null;
  color: string | null;
  fontPx: number;
}

// An image about to be placed: its source and its box in the target graph's own coordinates.
export interface NewImage {
  target: CreationTarget;
  frameHost: FlowNode | null;
  src: string;
  box: Rect;
}

// An arrow about to be drawn: its two ends in the coordinate space of the graph under `frameHost`,
// and how it is drawn.
export interface NewArrow {
  points: [Point, Point];
  frameHost: FlowNode | null;
  style: Omit<ArrowDrawing, 'kind' | 'id' | 'graph' | 'points'>;
}

// Strokes copied out of one graph, ready to be pasted into any.
export interface CopiedDrawings {
  owner: DocumentOwner;
  scope: string | null;
  carried: CarriedDrawings;
}

// What of the pen a stroke is inked with; the rest of it is an arrow's.
type StrokePen = Pick<DrawingStyle, 'color' | 'width'>;

type LayerEdit = (layer: CanvasLayer) => void;

export interface DrawingOpsOptions {
  session(): EditSession;
  layerSync: CanvasLayerSync;
  // The graph something drawn under `frameHost` belongs to; null when the frame on screen no
  // longer describes anything writable.
  creationTargetFor(frameHost: FlowNode | null): CreationTarget | null;
  // Writes the target's `graph:` block into its document when an `expand` names a block that
  // does not exist yet, so a stroke drawn there is never filed under a scope nothing owns.
  ensureScope(target: CreationTarget): void;
  documentOwnerAt(path: string): DocumentOwner | null;
  rerenderAfterEditTo(owner: DocumentOwner): void;
  notify(text: string): void;
  // The graph shown under `frameHost` as the canvas has it laid out. Everything here is given where
  // it was made on screen, and stored where that is in the file (drawing-displacement.ts).
  graphShownUnder(frameHost: FlowNode | null): FlowModel;
  // Text is measured where it is painted, so the box written is the box the painter fills.
  measureLine(): LineMeasurer;
}

export interface DrawingOps {
  createStroke(points: Point[], frameHost: FlowNode | null, pen: StrokePen): void;
  // Where the new text is stored, or null when nothing could be written.
  createText(newText: NewText): StoredDrawing | null;
  // Where the new image is stored, or null when nothing could be written.
  createImage(newImage: NewImage): StoredDrawing | null;
  // Where the new arrow is stored, or null when nothing could be written.
  createArrow(newArrow: NewArrow): StoredDrawing | null;
  // Whether a drawing made in the graph under `frameHost` can be written at all.
  canDrawUnder(frameHost: FlowNode | null): boolean;
  moveArrowEnd(selection: DrawingSelection, end: EdgeEnd, point: Point): void;
  // A text as its file holds it now, whether or not it is on screen; null when it is not there.
  storedText(stored: StoredDrawing): TextDrawing | null;
  // Rewrites a text in place: its top-left corner, size and wrap width stay, and its box fits the
  // new words. One gone from its layer while it was being typed into is put back as `lastSeen` was,
  // unless the graph it was in is gone too.
  rewriteText(stored: StoredDrawing, lastSeen: TextDrawing, text: string): void;
  removeText(stored: StoredDrawing): void;
  moveDrawings(moves: readonly DrawingMove[]): void;
  // Every stroke stretched by the same transform: a lone stroke, or a group as one.
  resizeDrawings(selections: readonly DrawingSelection[], transform: DrawingTransform): void;
  deleteDrawings(selections: readonly DrawingSelection[]): void;
  // Each drawing takes the fields of the patch its kind has: one pick restyles a mixed selection.
  restyleDrawings(selections: readonly DrawingSelection[], patch: DrawingStylePatch): void;
  // Whether the strokes can form one group: at least two, all drawn in the same graph.
  canGroup(selections: readonly DrawingSelection[]): boolean;
  groupDrawings(selections: readonly DrawingSelection[]): void;
  isAnyGrouped(selections: readonly DrawingSelection[]): boolean;
  ungroupDrawings(selections: readonly DrawingSelection[]): void;
  // One entry per graph the selected strokes are drawn in, with the groups among them.
  copyDrawings(selections: readonly DrawingSelection[]): CopiedDrawings[];
  // Every drawing filed under one `graph:` block, with the groups among them.
  copyDrawingsInScope(owner: DocumentOwner, scope: string): CarriedDrawings;
  // Copies into the target graph, shifted by `offset`; returns where the copies are stored.
  pasteDrawings(target: CreationTarget, carried: CarriedDrawings, offset: Point): StoredDrawing[];
}

export function createDrawingOps(options: DrawingOpsOptions): DrawingOps {
  const { layerSync } = options;

  function inOneAction(body: () => void): void {
    options.session().runAction(body);
  }

  function storedWhereShown<Shown extends CanvasDrawing>(drawing: Shown, frameHost: FlowNode | null): Shown {
    const offset = offsetOfDrawingShownAt(options.graphShownUnder(frameHost), drawingBounds(drawing));
    return isNoOffset(offset) ? drawing : transformedDrawing(drawing, translationBy(reversed(offset)));
  }

  function createStroke(points: Point[], frameHost: FlowNode | null, style: StrokePen): void {
    const target = options.creationTargetFor(frameHost);
    if (points.length === 0 || !target) return;
    const stroke = storedWhereShown<Stroke>(
      { kind: STROKE_KIND, id: newUuid(), graph: target.scope, color: style.color, width: style.width, points },
      frameHost,
    );
    reportWrite(target.owner, writeIntoScope(target, (layer) => addStroke(layer, stroke)));
  }

  function createText({ text, topLeft, frameHost, color, fontPx }: NewText): StoredDrawing | null {
    const target = options.creationTargetFor(frameHost);
    if (!target) return null;
    const box = textBoxFor(text, topLeft, fontPx, options.measureLine());
    const drawing = storedWhereShown<TextDrawing>(
      { kind: TEXT_KIND, id: newUuid(), graph: target.scope, color, text, box, size: fontPx, wrap: false },
      frameHost,
    );
    const written = writeIntoScope(target, (layer) => addTextDrawing(layer, drawing));
    reportWrite(target.owner, written);
    return written ? { path: target.owner.path, scope: target.scope, id: drawing.id } : null;
  }

  function createImage({ target, frameHost, src, box }: NewImage): StoredDrawing | null {
    const drawing = storedWhereShown<ImageDrawing>({ kind: IMAGE_KIND, id: newUuid(), graph: target.scope, src, box }, frameHost);
    const written = writeIntoScope(target, (layer) => addImageDrawing(layer, drawing));
    reportWrite(target.owner, written);
    return written ? { path: target.owner.path, scope: target.scope, id: drawing.id } : null;
  }

  function createArrow({ points, frameHost, style }: NewArrow): StoredDrawing | null {
    const target = options.creationTargetFor(frameHost);
    if (!target) return null;
    const arrow = storedWhereShown<ArrowDrawing>({ kind: ARROW_KIND, id: newUuid(), graph: target.scope, ...style, points }, frameHost);
    const written = writeIntoScope(target, (layer) => addArrowDrawing(layer, arrow));
    reportWrite(target.owner, written);
    return written ? { path: target.owner.path, scope: target.scope, id: arrow.id } : null;
  }

  function canDrawUnder(frameHost: FlowNode | null): boolean {
    const target = options.creationTargetFor(frameHost);
    return target != null && layerSync.drawingsAreEditable(target.owner);
  }

  function moveArrowEnd(selection: DrawingSelection, end: EdgeEnd, point: Point): void {
    const shown = shownDrawingIn(selection.model, selection.id);
    if (shown?.kind !== ARROW_KIND) return;
    const wasCarried = drawingOffsetOf(selection.model, selection.id);
    const willBeCarried = offsetOfDrawingShownAt(selection.model, drawingBounds({ ...shown, points: withArrowEnd(shown.points, end, point) }));
    const settle = translationBy({ x: wasCarried.x - willBeCarried.x, y: wasCarried.y - willBeCarried.y });
    writeEachFile([selection], (layer, ids) => {
      for (const id of ids) setArrowEnd(layer, id, end, { x: point.x - wasCarried.x, y: point.y - wasCarried.y });
      if (!isIdentityTransform(settle)) transformDrawings(layer, new Map([...ids].map((id) => [id, settle])));
    });
  }

  function storedText({ path, id }: StoredDrawing): TextDrawing | null {
    const owner = options.documentOwnerAt(path);
    const drawing = owner && layerSync.drawingContentOf(owner)?.drawings.find((candidate) => candidate.id === id);
    return drawing ? textDrawingOf(drawing) : null;
  }

  function rewriteText(stored: StoredDrawing, lastSeen: TextDrawing, text: string): void {
    const owner = options.documentOwnerAt(stored.path);
    if (!owner || !graphIsThere(owner, stored.scope)) return;
    const current = storedText(stored);
    const rewritten = relaidOutText({ ...(current ?? lastSeen), text }, options.measureLine());
    reportWrite(owner, layerSync.editDrawings(owner, (layer) => {
      if (current) setTextDrawing(layer, rewritten);
      else addTextDrawing(layer, rewritten);
    }));
  }

  function removeText(stored: StoredDrawing): void {
    const owner = options.documentOwnerAt(stored.path);
    if (owner) reportWrite(owner, layerSync.editDrawings(owner, (layer) => removeDrawings(layer, new Set([stored.id]))));
  }

  function graphIsThere(owner: DocumentOwner, scope: string | null): boolean {
    return scope == null || graphBlockNames(owner.doc).includes(scope);
  }

  // A stretch that gave text a width to wrap to leaves its height to the wrapped lines, which
  // only a measurement can count. Text scaled evenly keeps the lines it had.
  function relayOutStretchedTexts(layer: CanvasLayer, ids: ReadonlySet<string>, measure: LineMeasurer): void {
    for (const drawing of layer.drawings) {
      const text = typeof drawing.id === 'string' && ids.has(drawing.id) ? textDrawingOf(drawing) : null;
      if (text) setTextDrawing(layer, relaidOutText(text, measure));
    }
  }

  // Checked before the block is created, so drawings that cannot be stored leave no trace.
  function writeIntoScope(target: CreationTarget, edit: LayerEdit): boolean {
    return options.session().runAction(() => {
      if (!layerSync.drawingsAreEditable(target.owner)) return false;
      options.ensureScope(target);
      return layerSync.editDrawings(target.owner, edit);
    });
  }

  function moveDrawings(moves: readonly DrawingMove[]): void {
    const transformsByPath = new Map<string, { model: FlowModel; transforms: Map<string, DrawingTransform> }>();
    for (const move of distinctDrawingMoves(moves)) {
      const path = move.model.sourcePath;
      if (path == null) continue;
      const entry = transformsByPath.get(path) ?? { model: move.model, transforms: new Map<string, DrawingTransform>() };
      const travelled = translationBy(move.offset);
      entry.transforms.set(move.id, move.onScreen ? storedTransformOf(move.model, move.id, travelled) : travelled);
      transformsByPath.set(path, entry);
    }
    inOneAction(() => {
      for (const { model, transforms } of transformsByPath.values()) {
        writeToOwnerOf(model, (layer) => transformDrawings(layer, transforms));
      }
    });
  }

  // What a transform made of a drawing on screen comes to for the one stored, which is carried from
  // where it rests: from another place once it has moved to sit beside something else. Its group is
  // dragged with it, and carried as one, so any member answers for all.
  function storedTransformOf(model: FlowModel, id: string, onScreen: DrawingTransform): DrawingTransform {
    if (!model.display?.warp) return onScreen;
    const members = (model.visuals?.drawingGroupOf(id) ?? [id]).flatMap((member) => shownDrawingIn(model, member) ?? []);
    const shownBefore = boundsOfRects(members.map(drawingBounds));
    if (!shownBefore) return onScreen;
    const was = drawingOffsetOf(model, id);
    const willBe = offsetOfDrawingShownAt(model, transformedRect(shownBefore, onScreen));
    const { scaleX, scaleY } = onScreen;
    return { scaleX, scaleY, x: onScreen.x + scaleX * was.x - willBe.x, y: onScreen.y + scaleY * was.y - willBe.y };
  }

  function resizeDrawings(selections: readonly DrawingSelection[], shownTransform: DrawingTransform): void {
    const [first] = selections;
    if (!first) return;
    const transform = storedTransformOf(first.model, first.id, shownTransform);
    const measure = options.measureLine();
    writeEachFile(selections, (layer, ids) => {
      transformDrawings(layer, new Map([...ids].map((id) => [id, transform])));
      if (isStretch(transform)) relayOutStretchedTexts(layer, ids, measure);
    });
  }

  function deleteDrawings(selections: readonly DrawingSelection[]): void {
    writeEachFile(selections, (layer, ids) => removeDrawings(layer, ids));
  }

  function restyleDrawings(selections: readonly DrawingSelection[], patch: DrawingStylePatch): void {
    writeEachFile(selections, (layer, ids) => setDrawingStyle(layer, ids, patch));
  }

  // A group holds strokes of one graph only: strokes of different scopes live in different
  // coordinates, and moving them together would mean something different in each.
  function canGroup(selections: readonly DrawingSelection[]): boolean {
    const writes = drawingWritesOf(selections);
    const scopes = new Set(selections.map((selection) => selection.model.sourceScope));
    return writes.length === 1 && writes[0].ids.size >= 2 && scopes.size === 1;
  }

  function groupDrawings(selections: readonly DrawingSelection[]): void {
    if (!canGroup(selections)) return;
    const [{ model, ids }] = drawingWritesOf(selections);
    inOneAction(() => writeToOwnerOf(model, (layer) => groupDrawingsIn(layer, ids)));
  }

  function isAnyGrouped(selections: readonly DrawingSelection[]): boolean {
    return selections.some((selection) => (selection.model.visuals?.drawingGroupOf(selection.id).length ?? 1) > 1);
  }

  function ungroupDrawings(selections: readonly DrawingSelection[]): void {
    writeEachFile(selections, (layer, ids) => ungroupDrawingsIn(layer, ids));
  }

  // Strokes are copied from the file they are stored in, so a stroke shown in two frames is
  // copied once — per graph, since the model each was selected in names the graph it is filed
  // under and so the coordinates its points are in.
  function copyDrawings(selections: readonly DrawingSelection[]): CopiedDrawings[] {
    return selectionsByScope(selections).flatMap((sameScope) => drawingWritesOf(sameScope)).flatMap(({ model, ids }) => {
      const owner = liveOwnerOf(model);
      const content = owner ? layerSync.drawingContentOf(owner) : null;
      return owner && content ? [{ owner, scope: model.sourceScope, carried: drawingsToCopy(content, ids) }] : [];
    });
  }

  function copyDrawingsInScope(owner: DocumentOwner, scope: string): CarriedDrawings {
    const content = layerSync.drawingContentOf(owner);
    if (!content) return { drawings: [], groups: [] };
    const ids = new Set(content.drawings.flatMap((drawing) => (drawing.graph === scope && typeof drawing.id === 'string' ? [drawing.id] : [])));
    return drawingsToCopy(content, ids);
  }

  function selectionsByScope(selections: readonly DrawingSelection[]): DrawingSelection[][] {
    const byScope = new Map<string | null, DrawingSelection[]>();
    for (const selection of selections) {
      const scope = selection.model.sourceScope;
      byScope.set(scope, [...(byScope.get(scope) ?? []), selection]);
    }
    return [...byScope.values()];
  }

  function pasteDrawings(target: CreationTarget, carried: CarriedDrawings, offset: Point): StoredDrawing[] {
    if (carried.drawings.length === 0) return [];
    let pastedIds: string[] = [];
    const written = writeIntoScope(target, (layer) => {
      pastedIds = pasteDrawingsInto(layer, carried, target.scope, offset);
    });
    reportWrite(target.owner, written);
    return written ? pastedIds.map((id) => ({ path: target.owner.path, scope: target.scope, id })) : [];
  }

  function writeEachFile(
    selections: readonly DrawingSelection[],
    edit: (layer: CanvasLayer, ids: ReadonlySet<string>) => void,
  ): void {
    inOneAction(() => {
      for (const { model, ids } of drawingWritesOf(selections)) writeToOwnerOf(model, (layer) => edit(layer, ids));
    });
  }

  // The live document at the model's path rather than the model's own document, which a
  // re-parse may already have replaced.
  function liveOwnerOf(model: FlowModel): DocumentOwner | null {
    return model.sourcePath != null ? options.documentOwnerAt(model.sourcePath) : null;
  }

  function writeToOwnerOf(model: FlowModel, edit: LayerEdit): void {
    const owner = liveOwnerOf(model);
    if (owner) reportWrite(owner, layerSync.editDrawings(owner, edit));
  }

  // The layer refuses drawing edits while it cannot be read, or holds a drawing list it cannot
  // write, and the user just watched the stroke appear or move — so the refusal is said out loud
  // rather than undone in silence.
  function reportWrite(owner: DocumentOwner, written: boolean): void {
    if (!written) {
      const layerName = canvasLayerPathOf(owner.path).split('/').pop();
      options.notify(`Drawing not saved: ${layerName} cannot be edited until it is fixed`);
    }
    options.rerenderAfterEditTo(owner);
  }

  return {
    createStroke,
    createText,
    createImage,
    createArrow,
    canDrawUnder,
    moveArrowEnd,
    storedText,
    rewriteText,
    removeText,
    moveDrawings,
    resizeDrawings,
    deleteDrawings,
    restyleDrawings,
    canGroup,
    groupDrawings,
    isAnyGrouped,
    ungroupDrawings,
    copyDrawings,
    copyDrawingsInScope,
    pasteDrawings,
  };
}

function reversed({ x, y }: Point): Point {
  return { x: -x, y: -y };
}

function isNoOffset({ x, y }: Point): boolean {
  return x === 0 && y === 0;
}
