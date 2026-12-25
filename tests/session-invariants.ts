// What must hold after every step of every session, whatever the step was. None of these name a
// feature: each is a rule the whole editor owes the user, so a feature added later is held to it
// without anyone writing a test for that feature.

import { parseFlow, serializeFlow, type FlowDocument, type FlowNode } from '../src/shared/flow-format.js';
import { allNodes, buildModel, contextBlockNamed, regionRectOf } from '../src/client/flow-doc.js';
import { movingRegionGroupFor } from '../src/client/canvas/region-gestures.js';
import { modelsOnScreen } from '../src/client/canvas/expansion.js';
import { layOutModelEdges, type EdgeGeometryMap } from '../src/client/canvas/edge-layout.js';
import type { Selected } from '../src/client/canvas/canvas-selection.js';
import { rectContainsRect } from '../src/shared/rect-math.js';
import { lintFlowFile } from '../src/shared/flow-lint.js';
import { lintCanvasLayer } from '../src/shared/canvas-layer-lint.js';
import { canvasLayerPathOf, flowPathOfCanvasLayer, isCanvasLayerPath, isFlowPath, parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { MANIFEST_FILE_NAME } from '../src/shared/manifest.js';
import type { HeadlessEditor } from './editor-harness.js';

export interface Violation {
  invariant: string;
  detail: string;
}

export type FileSnapshot = ReadonlyMap<string, string>;

// The manifest is UI state — cameras, open frames — saved on its own debounce and outside the
// undo history by design, so it never counts as content.
export function contentOf(snapshot: FileSnapshot): Map<string, string> {
  return new Map([...snapshot].filter(([path]) => path !== MANIFEST_FILE_NAME));
}

export function contentChanged(before: FileSnapshot, after: FileSnapshot): boolean {
  return differingPaths(contentOf(before), contentOf(after)).length > 0;
}

export function differingPaths(expected: FileSnapshot, actual: FileSnapshot): string[] {
  const paths = new Set([...expected.keys(), ...actual.keys()]);
  return [...paths].filter((path) => expected.get(path) !== actual.get(path)).sort();
}

// Every file the editor leaves behind is one it can read back without losing anything: a .flow
// lints without errors (content dropped or misread) and is a fixed point of parse → serialize,
// and a canvas layer lints without warnings against its graph, with no entry left behind.
// `imageFiles` is every picture the workspace's image folder holds: a layer that names one that is
// not there would draw an empty box where the user put a picture.
export function fileViolations(snapshot: FileSnapshot, imageFiles: ReadonlySet<string>): Violation[] {
  const violations: Violation[] = [];
  for (const [path, text] of snapshot) {
    if (isCanvasLayerPath(path) && !snapshot.has(flowPathOfCanvasLayer(path))) {
      violations.push({ invariant: 'a canvas layer goes with its .flow', detail: `${path} is left without the graph it dresses` });
    }
    if (isFlowPath(path)) violations.push(...flowFileViolations(path, text));
    else if (isCanvasLayerPath(path)) violations.push(...layerFileViolations(path, text, snapshot.get(flowPathOfCanvasLayer(path)) ?? null, imageFiles));
  }
  return violations;
}

function flowFileViolations(path: string, text: string): Violation[] {
  const violations: Violation[] = [];
  for (const diagnostic of lintFlowFile(text)) {
    if (diagnostic.severity !== 'error') continue;
    violations.push({ invariant: 'written .flow lints clean', detail: `${path}:${diagnostic.line} ${diagnostic.rule} — ${diagnostic.message}` });
  }
  if (serializeFlow(parseFlow(text)) !== text) {
    violations.push({ invariant: 'written .flow round-trips', detail: `${path} changes when parsed and serialized again` });
  }
  for (const node of allNodes(parseFlow(text))) {
    const pos = node.pos;
    if (pos && ![pos.x, pos.y, pos.w, pos.h].every(Number.isFinite)) {
      violations.push({ invariant: 'positions are finite', detail: `${path}: ${node.name} has pos ${JSON.stringify(pos)}` });
    }
  }
  return violations;
}

// What the layer linter only mentions, as info, because an edit made outside the editor always
// leaves some behind: an entry whose node, edge, region, drawing or `graph:` block is gone. The
// editor's own edits move or drop those entries, so one left behind is a look lost or a leak.
const LEFT_BEHIND_BY_AN_EDIT: ReadonlySet<string> = new Set(['stale-canvas-entry', 'stale-group-member', 'unknown-drawing-graph']);

// The layer linter reports nothing as an error — a broken layer only costs looks — so the editor
// is held to its warnings too: it never writes what it would itself flag as probably a mistake.
function layerFileViolations(path: string, text: string, flowText: string | null, imageFiles: ReadonlySet<string>): Violation[] {
  return lintCanvasLayer(text, flowText, imageFiles)
    .filter((diagnostic) => diagnostic.severity !== 'info' || LEFT_BEHIND_BY_AN_EDIT.has(diagnostic.rule))
    .map((diagnostic) => ({ invariant: 'written canvas layer lints clean', detail: `${path} ${diagnostic.rule} — ${diagnostic.message}` }));
}

// R13–R16: a node a drag sets down is a member of exactly the regions whose frame, as it stood
// when the drag began, fully encloses it — however many regions overlap there and whatever else
// the drag carried along. That holds for a node a dragged region carried as much as for one dragged
// on its own, so it is judged against every region the drag left standing: the regions it moved
// follow R28–R29 instead, and they are the ones selected plus every region whose frame lay inside
// one of those when the drag began (R28a). Judged on the files alone, so it applies only to a step
// that translated top-level nodes and resized nothing.
export function dropMembershipViolations(
  before: FileSnapshot,
  after: FileSnapshot,
  path: string,
  selectedRegionNames: ReadonlySet<string>,
): Violation[] {
  const beforeText = before.get(path);
  const afterText = after.get(path);
  if (!beforeText || !afterText) return [];
  const beforeDoc = parseFlow(beforeText);
  const afterDoc = parseFlow(afterText);
  const moved = translatedNodes(beforeDoc, afterDoc);
  if (moved.length === 0 || regionsResized(beforeDoc, afterDoc)) return [];
  const framesAtDragStart = buildModel(beforeDoc, null);
  const movingRegions = movingRegionGroupFor(
    framesAtDragStart,
    framesAtDragStart.contexts.filter((context) => selectedRegionNames.has(context.block.name)),
  );
  const violations: Violation[] = [];
  for (const node of moved) {
    for (const context of framesAtDragStart.contexts) {
      if (movingRegions.includes(context)) continue;
      const frame = regionRectOf(framesAtDragStart, context);
      if (!frame || !node.pos) continue;
      const enclosed = rectContainsRect(frame, node.pos);
      const member = contextBlockNamed(afterDoc, context.block.name)?.members.includes(node.name) ?? false;
      if (enclosed === member) continue;
      violations.push({
        invariant: 'a dropped node belongs to exactly the regions enclosing it',
        detail: enclosed
          ? `${node.name} came to rest inside ${context.block.name}'s frame but is not a member`
          : `${node.name} came to rest outside ${context.block.name}'s frame but is still a member`,
      });
    }
  }
  return violations;
}

// The top-level nodes a step moved without resizing, or none when the step did anything else to
// them — created, deleted or resized one.
function translatedNodes(beforeDoc: FlowDocument, afterDoc: FlowDocument): FlowNode[] {
  const beforeNodes = buildModel(beforeDoc, null).nodes;
  const afterNodes = buildModel(afterDoc, null).nodes;
  if (beforeNodes.length !== afterNodes.length) return [];
  const moved: FlowNode[] = [];
  for (const node of afterNodes) {
    const previous = beforeNodes.find((candidate) => candidate.id === node.id);
    if (!previous?.pos || !node.pos) return [];
    if (previous.pos.w !== node.pos.w || previous.pos.h !== node.pos.h) return [];
    if (previous.pos.x !== node.pos.x || previous.pos.y !== node.pos.y) moved.push(node);
  }
  return moved;
}

// A region keeping the frame its last member left it (R18a) gains a drawn area; that is not a resize.
function regionsResized(beforeDoc: FlowDocument, afterDoc: FlowDocument): boolean {
  const beforeBlocks = buildModel(beforeDoc, null).contexts.map((context) => context.block);
  return beforeBlocks.some((block) => {
    const afterBlock = contextBlockNamed(afterDoc, block.name);
    if (!afterBlock) return true;
    if (!block.pos || !afterBlock.pos) return false;
    return block.pos.w !== afterBlock.pos.w || block.pos.h !== afterBlock.pos.h;
  });
}

// The selection only ever holds things that exist: nodes some loaded document still contains,
// regions of the model on screen, strokes still in their file's layer.
export function selectionViolations(editor: HeadlessEditor): Violation[] {
  return editor.core.view.selected.all().flatMap((item) => {
    const gone = whyNoLongerLive(editor, item);
    return gone ? [{ invariant: 'selection holds only live objects', detail: gone }] : [];
  });
}

// Why a selected thing is not there to be selected, or null while it is. One answer per kind of
// thing a selection can hold, so a kind added to it does not compile until it has one here.
function whyNoLongerLive(editor: HeadlessEditor, item: Selected): string | null {
  const { core } = editor;
  switch (item.kind) {
    case 'node': {
      const { node } = item;
      const live = node.id ? core.findNode(node.id) : null;
      return live === node ? null : `node ${node.name} (${node.id}) is selected but no document holds it`;
    }
    case 'edge': {
      const { edge } = item;
      const drawn = core.findEdgeWhere((candidate) => candidate === edge);
      return drawn ? null : `edge ${edge.from.name} -> ${edge.spec.target} is selected but not on the canvas`;
    }
    case 'region':
      return core.view.model.contexts.includes(item.context) ? null : `region ${item.context.block.name} is selected but not in the model`;
    case 'drawing': {
      const flowPath = item.drawing.model.sourcePath;
      const layerText = flowPath ? editor.workspace.file(canvasLayerPathOf(flowPath)) : null;
      const stored = parseCanvasLayer(layerText).drawings.some((entry) => entry.id === item.drawing.id);
      return stored ? null : `stroke ${item.drawing.id} is selected but not in ${flowPath}'s layer`;
    }
  }
}

// What the canvas last painted is what its model says now: every edge of the graph on screen runs
// where laying it out afresh puts it. A change that reaches an edge's route without a repaint —
// its look re-keyed under it, a layer swapped in — leaves it painted, and answering presses, where
// it no longer runs.
export function stalePaintViolations(editor: HeadlessEditor): Violation[] {
  const { view } = editor.core;
  const laidOutAfresh: EdgeGeometryMap = new Map();
  layOutModelEdges(view.model, laidOutAfresh);
  return view.model.edges.flatMap((edge) => {
    const painted = JSON.stringify(view.edgeGeometryOf(edge)?.path ?? null);
    const expected = JSON.stringify(laidOutAfresh.get(edge)?.path ?? null);
    if (painted === expected) return [];
    return [{ invariant: 'the canvas paints every edge where it runs', detail: `edge ${edge.from.name} -> ${edge.spec.target} is painted somewhere its model no longer puts it` }];
  });
}

// Once a step has settled, everything it did is in the files: each document the canvas draws, an
// unfolded frame's as much as the open one, holds what its file does. An edit painted but never
// written looks done until the file is next read.
export function unwrittenEditViolations(editor: HeadlessEditor): Violation[] {
  const drawn = new Map(modelsOnScreen(editor.core.view.model).map((model) => [model.sourcePath, model.sourceDoc]));
  return [...drawn].flatMap(([path, doc]) => {
    if (path == null || editor.workspace.file(path) === serializeFlow(doc)) return [];
    return [{ invariant: 'what the canvas shows is in the files', detail: `${path} is drawn holding an edit its file does not` }];
  });
}

export interface HistoryGrowth {
  // Undo steps the action added to the history.
  stepsAdded: number;
  // Separate gestures the action was made of — a double-click is two presses.
  gestures: number;
}

// Every gesture is at most one undo step, and an edit with no step at all is one the user cannot
// take back. Undoing the steps an action added puts back every file exactly as it was before it;
// redoing them puts back exactly what it wrote. A .flow file the action created is the one thing
// undo may leave — an extracted subgraph's new file is not part of the step, and a file made for a
// broken link by itself is no step at all. Whether it was asked for is another rule's to judge
// (flowFileNobodyAskedFor in session-expectations.ts).
export async function undoViolations(
  editor: HeadlessEditor,
  before: FileSnapshot,
  after: FileSnapshot,
  { stepsAdded, gestures }: HistoryGrowth,
): Promise<Violation[]> {
  const onlyMadeFlows = differingPaths(contentOf(before), contentOf(after)).every((path) => isFlowPath(path) && !before.has(path));
  if (stepsAdded === 0 && onlyMadeFlows) return [];
  if (stepsAdded === 0) {
    return [{ invariant: 'every edit is undoable', detail: `the action changed ${differingPaths(contentOf(before), contentOf(after)).join(', ')} but added no undo step` }];
  }
  const violations: Violation[] = [];
  if (stepsAdded > gestures) {
    violations.push({ invariant: 'one gesture is one undo step', detail: `${gestures} gesture(s) added ${stepsAdded} undo steps` });
  }
  for (let step = 0; step < stepsAdded; step++) {
    editor.core.undo();
    await editor.settle();
  }
  const restored = contentOf(editor.workspace.snapshot());
  const createdFlows = [...contentOf(after).keys()].filter((path) => isFlowPath(path) && !before.has(path));
  const leftByDesign = (path: string) => createdFlows.some((created) => path === created || path === canvasLayerPathOf(created));
  const notRestored = differingPaths(contentOf(before), restored).filter((path) => !leftByDesign(path));
  if (notRestored.length > 0) {
    violations.push({ invariant: 'undo restores the action', detail: `undo left ${notRestored.join(', ')} different from before the action` });
  }
  for (let step = 0; step < stepsAdded; step++) {
    editor.core.redo();
    await editor.settle();
  }
  const notRedone = differingPaths(contentOf(after), contentOf(editor.workspace.snapshot()));
  if (notRedone.length > 0) {
    violations.push({ invariant: 'redo reapplies the step', detail: `redo left ${notRedone.join(', ')} different from after the action` });
  }
  return violations;
}
