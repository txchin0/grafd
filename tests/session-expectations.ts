// What a user can expect of a single step, judged with the step in hand: what was asked, with which
// tool, what was selected before and after, and what the files became. Where session-invariants.ts
// holds rules about any state, these hold the editor to common sense about each kind of action —
// a click changes nothing, shift changes one thing, a dragged thing stays under the pointer, a
// paste lands where it was asked to. Each was a bug once; the rule keeps its whole class closed.

import type { PressTargetKind, Tool } from '../src/client/canvas/canvas-view.js';
import type { Selected, SelectedKind } from '../src/client/canvas/canvas-selection.js';
import { DRAG_THRESHOLD_PX } from '../src/client/canvas/gestures/gesture.js';
import { isInkingTool } from '../src/client/draw-style-panel.js';
import { distanceBetween, rectCenter, type Point } from '../src/client/geometry.js';
import { shownDrawingsOf } from '../src/client/canvas/drawing-displacement.js';
import { allContextBlocks, allNodes, buildModel, containingGraphBlockName, displayRectOf, graphBlockNames, regionRectOf, type FlowModel } from '../src/client/flow-doc.js';
import { getProp, parseFlow, parseListValue, serializeFlow, type FlowDocument, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { canvasLayerPathOf, documentIdentities, isCanvasLayerPath, isFlowPath, parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { isDrawableText, textDrawingOf, type TextDrawing } from '../src/shared/canvas-text.js';
import { imageDrawingOf, type ImageDrawing } from '../src/shared/canvas-image.js';
import { axesOf, isResizeEdge, type ResizeEdge } from '../src/client/canvas/resize-handles.js';
import { boundsOfRects, rectContainsRect, regionRectFrom } from '../src/shared/rect-math.js';
import { layOutStretched } from '../src/client/canvas/stretched-layout.js';
import { arrangeGraphScope, layerReadingOf } from '../src/shared/document-layout.js';
import { STROKE_KIND, drawingBounds, strokeBounds, strokePointBounds, strokePointsOf, type Stroke } from '../src/shared/canvas-drawings.js';
import { arrowDrawingOf } from '../src/shared/canvas-arrow.js';
import { NUDGES, isNudgeCommand, type NudgeCommand } from '../src/client/editor-commands.js';
import { DEFAULT_NODE_SIZE } from '../src/shared/auto-layout.js';
import type { HeadlessEditor } from './editor-harness.js';
import { STYLE_ACTIONS, isHistoryAction, type ActionTrace, type EdgeAddress, type SessionAction } from './session-actions.js';
import { contentChanged, contentOf, differingPaths, type FileSnapshot, type Violation } from './session-invariants.js';

// Node moves snap to this grid, so a dragged node can land up to this far from the pointer's path.
const SNAP = 8;
// While a subgraph is unfolded one step of the grid can span several on screen, where the picture is
// stretched the most.
const STRETCHED_SNAP = 4 * SNAP;
// A pasted stroke's points are stored to a tenth of a unit, and a pasted offset is rounded.
const PASTE_TOLERANCE = 1;
// The same rounding can leave two points carried by one move a tenth of a unit apart.
const RIGID_MOVE_TOLERANCE = 0.15;
// A text box is stored to a tenth of a unit too, which can tilt a resized box's proportions by
// that much over its height.
const TEXT_PROPORTION_TOLERANCE = 0.02;
// Each side of an image's box is stored to a tenth of a unit, so either may be up to half that off.
const BOX_SIDE_ROUNDING = 0.05;
// A node's or region's sides are stored exactly; a drawing's to a tenth of a unit.
const EXACT_SIDE_TOLERANCE = 0.01;
const VIEWPORT = { width: 1280, height: 800 };

export interface SessionStep {
  editor: HeadlessEditor;
  flowPath: string;
  action: SessionAction;
  trace: ActionTrace;
  tool: Tool;
  before: FileSnapshot;
  after: FileSnapshot;
  // What was selected, as `kind:identity` entries; a group of drawings counts once.
  selectionBefore: ReadonlySet<string>;
  selectionAfter: ReadonlySet<string>;
  // Each region's frame as the canvas drew it before the step, by name. An unfolded subgraph moves
  // the nodes around it on screen and so the frames drawn around them, which the file never sees.
  regionFramesBefore: ReadonlyMap<string, Rect>;
  // Where the canvas showed each node and drawing of the graph on screen before and after the step,
  // as `kind:id` entries. The same as in the file, but for what an unfolded subgraph carries aside.
  shownBefore: ReadonlyMap<string, Rect>;
  shownAfter: ReadonlyMap<string, Rect>;
  // Which graph was on screen before the step — a dive or a step back changes it, and a selection
  // never survives into another graph.
  graphBefore: string;
  stepsAdded: number;
  toolBefore: Tool;
  // How many editors of any kind the step opened.
  editorsOpened: number;
}

export function graphOnScreen(editor: HeadlessEditor): string {
  const flow = editor.core.openFlow();
  return flow ? `${flow.path} ${flow.scope ?? ''}` : '';
}

// The graph of one file as a step left it: its top-level nodes by id, its regions by name, its
// top-level drawings by id, and every edge as the line that declares it. Text and images are both
// drawn in a box, and `boxes` holds every such box, so a rule about where boxes go covers both.
interface GraphState {
  model: FlowModel;
  nodeIds: Set<string>;
  topNodes: Map<string, { name: string; pos: Rect | null }>;
  regions: Map<string, { pos: Rect | null; members: string[]; frame: Rect | null }>;
  strokes: Map<string, Stroke>;
  texts: Map<string, TextDrawing>;
  images: Map<string, ImageDrawing>;
  boxes: Map<string, Rect>;
  groups: string[][];
  edgesBySource: Map<string, string[]>;
}

function graphStateOf(snapshot: FileSnapshot, flowPath: string): GraphState {
  const doc = parseFlow(snapshot.get(flowPath) ?? '---\nname: gone\n---\n');
  const model = buildModel(doc, null);
  const layer = parseCanvasLayer(snapshot.get(canvasLayerPathOf(flowPath)) ?? null);
  const strokes = new Map<string, Stroke>();
  const texts = new Map<string, TextDrawing>();
  const images = new Map<string, ImageDrawing>();
  for (const drawing of layer.drawings) {
    const points = strokePointsOf(drawing.points);
    if (drawing.graph == null && points && typeof drawing.id === 'string') {
      strokes.set(drawing.id, { kind: STROKE_KIND, id: drawing.id, graph: null, color: null, width: 'medium', points });
    }
    const text = textDrawingOf(drawing);
    if (text && text.graph == null) texts.set(text.id, text);
    const image = imageDrawingOf(drawing);
    if (image && image.graph == null) images.set(image.id, image);
  }
  const boxes = new Map<string, Rect>([...texts, ...images].map(([id, drawing]) => [id, drawing.box]));
  return {
    model,
    nodeIds: new Set(allNodes(doc).map((node) => node.id ?? node.name)),
    topNodes: new Map(model.nodes.map((node) => [node.id ?? node.name, { name: node.name, pos: node.pos ? { ...node.pos } : null }])),
    regions: new Map(model.contexts.map((context) => [
      context.block.name,
      { pos: context.block.pos, members: [...context.block.members], frame: regionRectOf(model, context) },
    ])),
    strokes,
    texts,
    images,
    boxes,
    groups: layer.groups.map((group) => drawingIdsOfGroup(group)),
    edgesBySource: new Map(allNodes(doc).map((node) => [node.id ?? node.name, node.edges.map((spec) => JSON.stringify(spec))])),
  };
}

function drawingIdsOfGroup(group: unknown): string[] {
  const members = (group as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  return members.flatMap((member) => (typeof member?.id === 'string' && member.kind === 'drawing' ? [member.id] : []));
}

// The selection as entries a test can compare across steps: every node, region and edge on its own,
// and a group of drawings as the one thing it is.
export function regionFramesOnScreen(editor: HeadlessEditor): Map<string, Rect> {
  const { model } = editor.core.view;
  return new Map(model.contexts.flatMap((context) => {
    const frame = regionRectOf(model, context);
    return frame ? [[context.block.name, frame] as const] : [];
  }));
}

export function thingsOnScreen(editor: HeadlessEditor): Map<string, Rect> {
  const { model } = editor.core.view;
  return new Map([
    ...model.nodes.map((node) => [`node:${node.id ?? node.name}`, displayRectOf(model, node)] as const),
    ...shownDrawingsOf(model).map((drawing) => [`drawing:${drawing.id}`, drawingBounds(drawing)] as const),
  ]);
}

export function selectionOf(editor: HeadlessEditor, flowPath: string): Set<string> {
  const { view } = editor.core;
  const groups = parseCanvasLayer(editor.workspace.file(canvasLayerPathOf(flowPath))).groups.map(drawingIdsOfGroup);
  return new Set(view.selected.all().map((item) => selectionEntryOf(item, groups)));
}

// One answer per kind of thing a selection can hold, so a kind added to it does not compile until
// the rules that compare selections can tell two of it apart.
function selectionEntryOf(item: Selected, groups: readonly string[][]): string {
  switch (item.kind) {
    case 'node':
      return `node:${item.node.id ?? item.node.name}`;
    case 'region':
      return `region:${item.context.block.name}`;
    case 'edge':
      return `edge:${item.edge.from.id ?? item.edge.from.name}:${JSON.stringify(item.edge.spec)}`;
    case 'drawing': {
      const group = groups.find((members) => members.includes(item.drawing.id));
      return group ? `group:${group.join(',')}` : `drawing:${item.drawing.id}`;
    }
  }
}

export function expectationViolations(step: SessionStep): Violation[] {
  const was = graphStateOf(step.before, step.flowPath);
  const now = graphStateOf(step.after, step.flowPath);
  return [
    ...undoStepWithoutChange(step),
    ...clickThatChangedFiles(step, was, now),
    ...plainClickThatSelectedMany(step),
    ...shiftClickThatChangedMany(step),
    ...draggedThingsOffThePointer(step, was, now),
    ...dropThatJumped(step, was, now),
    ...regionDragThatLeftDrawings(step, was, now),
    ...regionsMadeUnreachable(step, was, now),
    ...emptiedRegionsMovedOffTheirFrame(step, was, now),
    ...edgesDuplicated(step, was, now),
    ...pasteAwayFromThePointer(step, was, now),
    ...pasteIntoAnotherGraph(step),
    ...copiesLeftUnselected(step, was, now),
    ...deleteThatMissedTheSelection(step, was, now),
    ...abandonedDragThatWrote(step),
    ...selectAllThatMissedSomething(step),
    ...fitThatLeftSomethingOut(step),
    ...arrangeThatLeftItUntidy(step, was, now),
    ...arrangeThatKeptOldPins(step, was, now),
    ...newNodesInTheWrongRegions(step, was, now),
    ...newTextNotAsTyped(step, was, now),
    ...editedTextNotAsTyped(step),
    ...textResizedOtherThanWhole(step, was, now),
    ...imageResizedOutOfProportion(step, was, now),
    ...imagePasteNotAsAsked(step),
    ...sideDragThatMovedOtherSides(step, was, now),
    ...arrowToolDragNotOneArrowOrEdge(step),
    ...edgeEndDragNotPinOrReconnect(step),
    ...clickThatOpenedTheWrongEditor(step),
    ...dragThatOpenedAnEditor(step),
    ...rightClickWithoutMenu(step),
    ...rightClickThatKeptStrangersSelected(step),
    ...regionDeletedWithoutWarning(step),
    ...inkingDoubleClickThatEdited(step),
    ...shiftClickOnAffordanceThatMissedItsOwner(step),
    ...styleEditThatWroteAFlow(step),
    ...styleEditThatDidNotTake(step),
    ...editThatHidText(step),
    ...nodeThatShrankByItself(step),
    ...lookDroppedWhileAnEditSettled(step),
    ...looksLostByTheLiving(step),
    ...relabelledEdgeThatLostItsLook(step),
    ...reconnectedEdgeThatLostItsLook(step),
    ...renamedRegionThatLostItsLook(step),
    ...flowFileNobodyAskedFor(step),
    ...shiftClickThatOpenedAnEditor(step),
    ...editorLeftOpenOnPartOfASelection(step),
    ...nodeToolClickThatMadeNoNode(step, was, now),
    ...escapeThatDidTwoThings(step),
    ...nudgeNotOneStepOfEverythingSelected(step, was, now),
    ...typingSweptUpByAPress(step),
  ];
}

// Shift gathers a selection. An editor opened by it would cover what is to be added next.
function shiftClickThatOpenedAnEditor(step: SessionStep): Violation[] {
  if (step.action.type !== 'click' || !step.action.shift || !step.trace.path || step.editorsOpened === 0) return [];
  return violation('a shift-click opens no editor', `shift-clicking a ${step.trace.pressedKind} with the ${step.tool} tool opened one`);
}

// An object's editor stands for the one thing selected: with several selected, or nothing, its
// fields and its Delete would act on something other than the selection.
function editorLeftOpenOnPartOfASelection(step: SessionStep): Violation[] {
  const open = step.editor.objectEditor();
  if (!open || step.editor.core.view.selected.size === 1) return [];
  return violation('an object editor is open only on the one thing selected', `after ${step.action.type} the ${open} editor is open with ${step.selectionAfter.size} thing(s) selected`);
}

// A click with the node tool on bare canvas makes one node of the usual size around the click,
// selected and open for its name to be typed.
function nodeToolClickThatMadeNoNode(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const { action, trace } = step;
  if (action.type !== 'click' || action.shift || step.tool !== 'node' || trace.pressedKind !== 'canvas') return [];
  const nodesIn = (snapshot: FileSnapshot) => new Set([...flowDocumentsOf(snapshot).values()].flatMap((doc) => allNodes(doc).map((node) => node.id)));
  const before = nodesIn(step.before);
  const made = [...nodesIn(step.after)].filter((id) => !before.has(id));
  if (made.length !== 1 || step.editorsOpened !== 1 || !step.selectionAfter.has(`node:${made[0]}`)) {
    return violation('a node-tool click makes a node to name', `it made ${made.length} node(s), opened ${step.editorsOpened} editor(s) and left ${[...step.selectionAfter].join(', ') || 'nothing'} selected`);
  }
  const pos = step.graphBefore === `${step.flowPath} ` && !was.nodeIds.has(made[0]!) ? now.topNodes.get(made[0]!)?.pos : null;
  if (!pos) return [];
  const [at] = trace.path!;
  const { model } = step.editor.core.view;
  if (model.display?.warp) {
    const node = model.nodes.find(({ id }) => id === made[0])!;
    const miss = distanceBetween(rectCenter(step.shownAfter.get(`node:${node.id}`)!), at);
    if (!couldBeShownNearer(step, was, new Set([node]), node, at, miss)) return [];
    return violation('a node-tool click makes a node as near around it as anything could be shown', `clicked at ${at.x},${at.y}, it made one shown ${Math.round(miss)} away`);
  }
  const isCentred = Math.abs(pos.x + pos.w / 2 - at.x) <= PASTE_TOLERANCE && Math.abs(pos.y + pos.h / 2 - at.y) <= PASTE_TOLERANCE;
  const isDefaultSize = pos.w === DEFAULT_NODE_SIZE.w && pos.h === DEFAULT_NODE_SIZE.h;
  if (isCentred && isDefaultSize) return [];
  return violation('a node-tool click makes a node around it', `clicked at ${at.x},${at.y}, it made one at ${JSON.stringify(pos)}`);
}

// Escape lets go of one thing at a time: the tool in hand, the selection, or the level dived into.
function escapeThatDidTwoThings(step: SessionStep): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'escape') return [];
  const putDownTheTool = step.tool !== step.toolBefore;
  const leftTheGraph = graphOnScreen(step.editor) !== step.graphBefore;
  const droppedTheSelection = step.selectionBefore.size > 0 && step.selectionAfter.size === 0;
  const done = [putDownTheTool && 'put down the tool', droppedTheSelection && 'dropped the selection', leftTheGraph && 'left the graph'].filter(Boolean);
  if (step.toolBefore !== 'select' && !putDownTheTool) return violation('escape puts down the tool in hand first', `the ${step.toolBefore} tool stayed in hand`);
  if (done.length <= 1) return [];
  return violation('escape does one thing at a time', `one press ${done.join(' and ')}`);
}

// The arrow keys move everything selected that a drag could, exactly as far as they were pressed,
// as one step however many presses the run had.
function nudgeNotOneStepOfEverythingSelected(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const commands = nudgesOf(step.action);
  if (commands.length === 0) return [];
  const asked = commands.map((command) => NUDGES[command]).reduce((sum, by) => ({ x: sum.x + by.x, y: sum.y + by.y }));
  const violations: Violation[] = [];
  for (const { what, delta } of translationsOf(was, now)) {
    if (Math.abs(delta.x - asked.x) <= RIGID_MOVE_TOLERANCE && Math.abs(delta.y - asked.y) <= RIGID_MOVE_TOLERANCE) continue;
    violations.push(...violation('a nudge moves by whole steps', `${what} moved ${delta.x},${delta.y} for ${commands.join(', ')}`));
  }
  const movable = [...step.selectionBefore].filter((entry) => !entry.startsWith('edge:'));
  const movedSomewhere = asked.x !== 0 || asked.y !== 0;
  if (movable.length > 0 && movedSomewhere && step.stepsAdded !== 1) {
    violations.push(...violation('a run of nudges is one undo step', `nudging ${movable.join(', ')} added ${step.stepsAdded} undo steps`));
  }
  const left = movedSomewhere ? movable.filter((entry) => entry.startsWith('node:') && nodeStayed(entry.slice('node:'.length), was, now)) : [];
  if (left.length > 0) violations.push(...violation('a nudge moves everything selected', `${left.join(', ')} stayed where it was`));
  return violations;
}

function nudgesOf(action: SessionAction): NudgeCommand[] {
  if (action.type === 'nudge-run') return action.commands;
  return action.type === 'command' && isNudgeCommand(action.command) ? [action.command] : [];
}

function nodeStayed(id: string, was: GraphState, now: GraphState): boolean {
  const before = was.topNodes.get(id)?.pos;
  const after = now.topNodes.get(id)?.pos;
  return before != null && after != null && sameRect(before, after);
}

// Typing waits a moment to be written. A press can move things in place straight away, so the
// typing has to be on disk, as its own step, before one does.
function typingSweptUpByAPress(step: SessionStep): Violation[] {
  if (step.trace.typingWrittenByPress !== false) return [];
  return violation('typing is its own step', 'what was typed was still unwritten when the canvas was pressed');
}

// A .flow comes into being only when it is asked for by name. One that turns up at any other step is
// a deleted file written back by an edit that still held it, or one a broken link quietly filled in.
function flowFileNobodyAskedFor(step: SessionStep): Violation[] {
  if (step.action.type === 'menu' && /^(Extract into file|Create )/.test(step.trace.menuItem ?? '')) return [];
  const appeared = [...step.after.keys()].filter((path) => isFlowPath(path) && !step.before.has(path));
  return appeared.map((path) => ({ invariant: 'a .flow appears only when asked for', detail: `${path} was written by ${step.action.type}` }));
}

// Styling is decoration: it is written to a canvas layer and never to a .flow — but for one thing,
// the size of a node whose new look leaves its text no room.
function styleEditThatWroteAFlow(step: SessionStep): Violation[] {
  if (!STYLE_ACTIONS.has(step.action.type)) return [];
  const flowsChanged = differingPaths(contentOf(step.before), contentOf(step.after)).filter(isFlowPath);
  const restyledId = step.trace.restyledNode?.id ?? null;
  return flowsChanged
    .filter((path) => !onlyGrewNode(parseFlow(step.before.get(path)!), parseFlow(step.after.get(path)!), restyledId))
    .flatMap((path) => violation('a style edit writes nothing to a .flow but a node grown to fit', `${step.action.type} changed ${path}`));
}

function onlyGrewNode(before: FlowDocument, after: FlowDocument, nodeId: string | null): boolean {
  const was = allNodes(before).find((node) => node.id === nodeId);
  const now = allNodes(after).find((node) => node.id === nodeId);
  if (!was?.pos || !now?.pos || !rectContainsRect(now.pos, was.pos)) return false;
  now.pos = { ...was.pos };
  return serializeFlow(before) === serializeFlow(after);
}

// Whatever gave a node more to say, or a look with less room for it, the node shows all of its text
// afterwards: none of it is left out of sight because the node stayed the size it was.
function editThatHidText(step: SessionStep): Violation[] {
  const edited = step.trace.editedNode ?? step.trace.restyledNode;
  const live = edited?.id ? step.editor.core.findNode(edited.id) : null;
  if (!live || !contentChanged(step.before, step.after) || step.editor.core.nodeShowsAllItsText(live)) return [];
  return violation('an edit to a node leaves none of its text hidden', `${JSON.stringify(step.action)} left ${live.name} too small for its text at ${JSON.stringify(live.pos)}`);
}

// Only a hand on a node's own handle makes it smaller; Arrange lays every node out afresh, and a
// step back through history puts back the size it had.
function nodeThatShrankByItself(step: SessionStep): Violation[] {
  const { action, trace } = step;
  const mayShrink = isHistoryAction(action) || trace.pressedKind === 'node-handle' || trace.grabbedHandle != null
    || (action.type === 'command' && action.command === 'arrange') || /^Arrange/.test(trace.menuItem ?? '');
  if (mayShrink) return [];
  const after = flowDocumentsOf(step.after);
  return [...flowDocumentsOf(step.before)].flatMap(([path, before]) => {
    const now = new Map(allNodes(after.get(path) ?? parseFlow('')).map((node) => [node.id, node.pos]));
    return allNodes(before).flatMap(({ id, name, pos }) => {
      const later = now.get(id);
      if (!pos || !later || (later.w >= pos.w && later.h >= pos.h)) return [];
      return violation('a node never shrinks by itself', `${action.type} took ${name} from ${pos.w}×${pos.h} to ${later.w}×${later.h}`);
    });
  });
}

// A look is filed under a label or a name, and the edit that changes one is painted at once: the
// look has to be under the new key by then, not a commit's debounce later.
function lookDroppedWhileAnEditSettled(step: SessionStep): Violation[] {
  if (step.trace.lookHeldThroughEdit !== false) return [];
  return violation('a look survives an edit from the moment it is made', `${JSON.stringify(step.action)} left its target drawn without its look until the edit was committed`);
}

function styleEditThatDidNotTake(step: SessionStep): Violation[] {
  if (step.trace.styleTook !== false) return [];
  return violation('a style pick is how the thing is then drawn', `${JSON.stringify(step.action)} left its target drawn some other way`);
}

// A node's look is filed under its id and a region's under its name, so whatever a step does to a
// graph, each node and region it leaves standing is drawn as it was. Only a style pick on that kind
// of thing, or a step back or forward through history, may say otherwise.
function looksLostByTheLiving(step: SessionStep): Violation[] {
  if (isHistoryAction(step.action)) return [];
  const violations: Violation[] = [];
  for (const [path, flowBefore] of step.before) {
    const flowAfter = step.after.get(path);
    const layerPath = canvasLayerPathOf(path);
    if (!isFlowPath(path) || flowAfter == null || step.before.get(layerPath) === step.after.get(layerPath)) continue;
    const layerBefore = parseCanvasLayer(step.before.get(layerPath) ?? null);
    const layerAfter = parseCanvasLayer(step.after.get(layerPath) ?? null);
    const docBefore = parseFlow(flowBefore);
    const docAfter = parseFlow(flowAfter);
    if (step.action.type !== 'style-node') {
      const changed = keysWithChangedLooks(nodeIdsOf(docBefore), nodeIdsOf(docAfter), layerBefore.nodes, layerAfter.nodes);
      violations.push(...changed.flatMap((id) => violation('a node keeps its look while it lives', `${step.action.type} changed how node ${id} in ${path} is drawn`)));
    }
    if (step.action.type !== 'style-region') {
      const changed = keysWithChangedLooks(regionNamesOf(docBefore), regionNamesOf(docAfter), layerBefore.regions, layerAfter.regions);
      violations.push(...changed.flatMap((name) => violation('a region keeps its look while it lives', `${step.action.type} changed how region ${name} in ${path} is drawn`)));
    }
  }
  return violations;
}

function nodeIdsOf(doc: FlowDocument): Set<string> {
  return new Set(allNodes(doc).flatMap((node) => (node.id ? [node.id] : [])));
}

function regionNamesOf(doc: FlowDocument): Set<string> {
  return new Set(allContextBlocks(doc).map((block) => block.name));
}

// The keys present before and after whose look differs between the two layers.
function keysWithChangedLooks(
  keysBefore: ReadonlySet<string>,
  keysAfter: ReadonlySet<string>,
  looksBefore: Record<string, unknown>,
  looksAfter: Record<string, unknown>,
): string[] {
  return [...keysBefore].filter((key) => keysAfter.has(key) && !sameLook(looksBefore[key], looksAfter[key]));
}

// A look is compared as written: a layer entry is plain JSON, moved whole when its key changes.
function sameLook(first: unknown, second: unknown): boolean {
  return JSON.stringify(first ?? null) === JSON.stringify(second ?? null);
}

// An edge's look is filed under what the edge says, its label included, so a relabel has to carry
// the look to the edge's new key.
function relabelledEdgeThatLostItsLook(step: SessionStep): Violation[] {
  const relabelled = step.trace.relabelledEdge;
  if (step.action.type !== 'relabel-edge' || !relabelled) return [];
  if (sameLook(edgeLookIn(step.before, relabelled), edgeLookIn(step.after, relabelled))) return [];
  return violation('a relabelled edge keeps its look', `relabelling edge ${relabelled.edgeIndex ?? 'on_error'} of ${relabelled.sourceId} to ${JSON.stringify(step.trace.typed)} changed how it is drawn`);
}

// An edge's look is filed under what both its ends say too, so an edge joined to another node has to
// take it along — everything but the route, which was between the nodes it joined before.
function reconnectedEdgeThatLostItsLook(step: SessionStep): Violation[] {
  if (step.trace.lookHeldThroughReconnecting !== false) return [];
  return violation('an edge keeps its look when an end of it is dragged', `${JSON.stringify(step.action)} left the edge drawn some other way`);
}

function edgeLookIn(snapshot: FileSnapshot, { path, sourceId, edgeIndex }: EdgeAddress): unknown {
  const doc = parseFlow(snapshot.get(path) ?? '');
  const source = allNodes(doc).find((node) => node.id === sourceId);
  const filedUnder = edgeIndex == null ? source : source?.edges[edgeIndex];
  const key = filedUnder ? documentIdentities(doc).edgeKeys.get(filedUnder) : undefined;
  if (key == null) return null;
  return parseCanvasLayer(snapshot.get(canvasLayerPathOf(path)) ?? null).edges[key] ?? null;
}

// A region's look is filed under its name, so a rename has to carry it to the new one. Judged when
// the step took exactly one name away and brought exactly one in: a refused rename changes neither.
function renamedRegionThatLostItsLook(step: SessionStep): Violation[] {
  const path = step.trace.renamedRegionIn;
  if (step.action.type !== 'rename-region' || !path) return [];
  const namesBefore = regionNamesOf(parseFlow(step.before.get(path) ?? ''));
  const namesAfter = regionNamesOf(parseFlow(step.after.get(path) ?? ''));
  const gone = [...namesBefore].filter((name) => !namesAfter.has(name));
  const arrived = [...namesAfter].filter((name) => !namesBefore.has(name));
  if (gone.length !== 1 || arrived.length !== 1) return [];
  const lookBefore = parseCanvasLayer(step.before.get(canvasLayerPathOf(path)) ?? null).regions[gone[0]];
  const lookAfter = parseCanvasLayer(step.after.get(canvasLayerPathOf(path)) ?? null).regions[arrived[0]];
  if (sameLook(lookBefore, lookAfter)) return [];
  return violation('a renamed region keeps its look', `renaming ${gone[0]} to ${arrived[0]} changed how it is drawn`);
}

// A plain click opens the editor of what it lands on, whichever kind that is and whatever part of it
// was clicked, and never takes the caret into a label. A badge is a button of its own, and a click
// that dives leaves the graph the editor would be for.
function clickThatOpenedTheWrongEditor(step: SessionStep): Violation[] {
  const { pressedKind, inspected } = step.trace;
  if (step.action.type !== 'click' || step.action.shift || !pressedKind || isInkingTool(step.tool)) return [];
  if (step.trace.pressedBadge || graphOnScreen(step.editor) !== step.graphBefore) return [];
  const clicked = SELECTED_BY_A_RIGHT_CLICK_ON[pressedKind];
  const expected = clicked === 'drawing' || clicked === null ? [] : [{ kind: clicked, focusLabel: false }];
  if (JSON.stringify(inspected) === JSON.stringify(expected)) return [];
  return violation('a click opens the editor of what it lands on', `clicking a ${pressedKind} opened ${describedEditors(inspected)}`);
}

// A drag is never a click, so the one editor it opens is that of an edge it drew, ready to be labelled.
function dragThatOpenedAnEditor(step: SessionStep): Violation[] {
  const { action } = step;
  if (action.type !== 'drag' && action.type !== 'nudge' && action.type !== 'wiggle') return [];
  if (!step.trace.path || !travelledPastAnyClick(step.trace.path, step.editor.core.view.view.scale)) return [];
  const opened = step.trace.inspected.filter(({ kind, focusLabel }) => kind !== 'edge' || !focusLabel);
  if (opened.length === 0) return [];
  return violation('a drag opens no editor', `${action.type} from a ${action.from.kind} opened ${describedEditors(opened)}`);
}

function describedEditors(opened: readonly { kind: string }[]): string {
  return opened.map(({ kind }) => `the ${kind} editor`).join(', ') || 'none';
}

// Twice the threshold, so a drag the canvas could have read as a click is never judged.
function travelledPastAnyClick(path: readonly Point[], scale: number): boolean {
  return path.some((point) => distanceBetween(path[0], point) * scale > 2 * DRAG_THRESHOLD_PX);
}

// Every press target answers a right-click: an affordance with its owner's menu, bare canvas with
// the canvas's.
function rightClickWithoutMenu(step: SessionStep): Violation[] {
  if (step.action.type !== 'menu' || step.trace.menuOpened !== false) return [];
  return violation('a right-click opens a menu', `right-clicking a ${step.trace.pressedKind} opened none`);
}

// R33, R53: deleting a region strips every `updates:` that named it, which is more than the
// delete says it takes — so it warns first, from wherever it was asked: the Delete key, a cut, or
// any menu's entry.
function regionDeletedWithoutWarning(step: SessionStep): Violation[] {
  if (!asksToDelete(step) || step.trace.warning != null) return [];
  return [...step.before].flatMap(([path, flowBefore]) => {
    const flowAfter = step.after.get(path);
    if (!isFlowPath(path) || flowAfter == null) return [];
    const docBefore = parseFlow(flowBefore);
    const namesAfter = regionNamesOf(parseFlow(flowAfter));
    const updated = new Set(allNodes(docBefore).flatMap((node) => parseListValue(getProp(node, 'updates'))));
    return [...regionNamesOf(docBefore)]
      .filter((name) => !namesAfter.has(name) && updated.has(name))
      .flatMap((name) => violation('deleting a region some node updates warns first', `${describedAsk(step)} deleted ${name} in ${path}, which a node updates, without a warning`));
  });
}

function asksToDelete(step: SessionStep): boolean {
  const { action, trace } = step;
  if (action.type === 'command') return action.command === 'delete' || action.command === 'cut';
  return action.type === 'menu' && trace.menuItem != null && /^(Delete|Cut)\b/.test(trace.menuItem);
}

function describedAsk(step: SessionStep): string {
  return step.action.type === 'command' ? `the ${step.action.command} command` : `"${step.trace.menuItem}"`;
}

// A right-click acts on what it lands on. When it changes the selection, that one thing — a group
// of drawings being one thing — is all it leaves selected, whatever kinds were selected before.
function rightClickThatKeptStrangersSelected(step: SessionStep): Violation[] {
  const { pressedKind, selectedByRightClick } = step.trace;
  if (step.action.type !== 'menu' || !pressedKind || !selectedByRightClick) return [];
  const landedOn = SELECTED_BY_A_RIGHT_CLICK_ON[pressedKind];
  const { kinds, things } = selectedByRightClick;
  if (landedOn && kinds.length === 1 && kinds[0] === landedOn && things === 1) return [];
  return violation('a right-click selects only what it lands on', `right-clicking a ${pressedKind} left ${things} thing(s) selected, of kinds ${kinds.join(', ') || 'none'}`);
}

// The kind of thing each press target stands for under a right-click; null for one that is nothing
// to select, which leaves the selection alone.
const SELECTED_BY_A_RIGHT_CLICK_ON: Record<PressTargetKind, SelectedKind | null> = {
  'node': 'node',
  'port': 'node',
  'node-handle': 'node',
  'edge': 'edge',
  'selected-edge-grip': 'edge',
  'edge-end-handle': 'edge',
  'region': 'region',
  'region-handle': 'region',
  'drawing': 'drawing',
  'drawing-handle': 'drawing',
  'arrow-end-handle': 'drawing',
  'ghost': null,
  'canvas': null,
};

// The pen and the arrow tool draw over everything, so a double-click with one only draws: it never
// edits the graph or opens an editor.
function inkingDoubleClickThatEdited(step: SessionStep): Violation[] {
  const inking = step.tool === 'draw' || step.tool === 'arrow';
  if (step.action.type !== 'double-click' || !inking || !step.trace.path) return [];
  const after = contentOf(step.after);
  const flowsChanged = [...contentOf(step.before)].some(([path, text]) => isFlowPath(path) && after.get(path) !== text);
  if (!flowsChanged && !step.editor.openText()) return [];
  return violation('a double-click with the pen or arrow tool only draws', `double-clicking a ${step.action.target.kind} with the ${step.tool} tool ${flowsChanged ? 'changed a .flow' : 'opened the text editor'}`);
}

// Shift on a handle, grip or end dot adds or removes what it belongs to, as shift on the thing
// itself does — exactly one entry, never none.
function shiftClickOnAffordanceThatMissedItsOwner(step: SessionStep): Violation[] {
  const { action, trace } = step;
  if (action.type !== 'click' || !action.shift || !isClickThatRan(step) || step.tool !== 'select') return [];
  if (!trace.pressedKind || !SHIFT_SELECTS_OWNER.has(trace.pressedKind) || graphOnScreen(step.editor) !== step.graphBefore) return [];
  const changed = [...step.selectionAfter].filter((entry) => !step.selectionBefore.has(entry)).length
    + [...step.selectionBefore].filter((entry) => !step.selectionAfter.has(entry)).length;
  if (changed === 1) return [];
  return violation('shift-click on an affordance toggles its owner', `shift-clicking a ${trace.pressedKind} changed ${changed} selection entries`);
}

const SHIFT_SELECTS_OWNER: ReadonlySet<PressTargetKind> = new Set<PressTargetKind>([
  'node-handle',
  'region-handle',
  'drawing-handle',
  'selected-edge-grip',
  'edge-end-handle',
  'arrow-end-handle',
]);

// Every edge and every free arrow in the workspace, and the .flow files' text: what an arrow
// gesture may add to, take from or leave alone.
interface ArrowCensus {
  edges: number;
  arrows: number;
  flowText: string;
}

function arrowCensusOf(snapshot: FileSnapshot): ArrowCensus {
  let edges = 0;
  let arrows = 0;
  const flowTexts: string[] = [];
  for (const [path, text] of [...contentOf(snapshot)].sort(([a], [b]) => a.localeCompare(b))) {
    if (isFlowPath(path)) {
      flowTexts.push(`${path}\n${text}`);
      edges += allNodes(parseFlow(text)).reduce((count, node) => count + node.edges.length + (node.props.some((prop) => prop.key === 'on_error') ? 1 : 0), 0);
    } else if (isCanvasLayerPath(path)) {
      arrows += parseCanvasLayer(text).drawings.filter((drawing) => arrowDrawingOf(drawing) != null).length;
    }
  }
  return { edges, arrows, flowText: flowTexts.join('\n') };
}

// The arrow tool writes exactly one thing: an edge in the .flow when it joined two nodes, or one
// free arrow, leaving every .flow as it was, when it did not.
function arrowToolDragNotOneArrowOrEdge(step: SessionStep): Violation[] {
  const isDrag = step.action.type === 'drag' || step.action.type === 'nudge' || step.action.type === 'wiggle';
  if (!isDrag || step.tool !== 'arrow' || !step.trace.path || !contentChanged(step.before, step.after)) return [];
  const was = arrowCensusOf(step.before);
  const now = arrowCensusOf(step.after);
  const drewOneEdge = now.edges === was.edges + 1 && now.arrows === was.arrows;
  const drewOneArrow = now.arrows === was.arrows + 1 && now.flowText === was.flowText;
  if (drewOneEdge || drewOneArrow) return [];
  return violation('the arrow tool draws one arrow or one edge', `edges ${was.edges} -> ${now.edges}, arrows ${was.arrows} -> ${now.arrows}, .flow ${now.flowText === was.flowText ? 'unchanged' : 'changed'}`);
}

// An edge's end dot either pins the end, which only its canvas layer hears of, or joins it to another
// node: as many edges as before, no arrow, and every edge saying what it said. Let go anywhere else
// it changes nothing.
function edgeEndDragNotPinOrReconnect(step: SessionStep): Violation[] {
  if (!DRAGGING_ACTIONS.has(step.action.type) || step.trace.pressedKind !== 'edge-end-handle') return [];
  if (step.tool === 'draw' || step.tool === 'arrow') return [];
  if (!contentChanged(step.before, step.after)) return [];
  const was = arrowCensusOf(step.before);
  const now = arrowCensusOf(step.after);
  const pinned = now.flowText === was.flowText && now.arrows === was.arrows;
  const reconnected = now.edges === was.edges && now.arrows === was.arrows && sameItems(edgeWordsIn(step.before), edgeWordsIn(step.after));
  if (pinned || reconnected) return [];
  return violation('an edge end is pinned or joined to another node', `edges ${was.edges} -> ${now.edges}, arrows ${was.arrows} -> ${now.arrows}, .flow ${now.flowText === was.flowText ? 'unchanged' : 'changed'}`);
}

// What every edge in the workspace says besides where it runs: its label and its data fields.
function edgeWordsIn(snapshot: FileSnapshot): string[] {
  return [...flowDocumentsOf(snapshot).values()]
    .flatMap((doc) => allNodes(doc).flatMap((node) => node.edges.map((spec) => JSON.stringify([spec.label, spec.data]))))
    .sort();
}

function sameItems(first: readonly string[], second: readonly string[]): boolean {
  return first.length === second.length && first.every((item, index) => item === second[index]);
}

const DRAGGING_ACTIONS: ReadonlySet<SessionAction['type']> = new Set<SessionAction['type']>([
  'drag',
  'nudge',
  'wiggle',
  'grab-affordance',
  'drag-through-external-write',
  'reconnect-edge',
]);

function violation(invariant: string, detail: string): Violation[] {
  return [{ invariant, detail }];
}

// An undo step with nothing in it makes the next Ctrl+Z look broken. Opening another file starts
// its own history, which shows here as steps going away rather than added.
function undoStepWithoutChange(step: SessionStep): Violation[] {
  if (isHistoryAction(step.action) || step.stepsAdded <= 0 || contentChanged(step.before, step.after)) return [];
  return violation('every undo step undoes something', `${step.action.type} added ${step.stepsAdded} undo step(s) but changed no file`);
}

// A click selects, opens or toggles; it never edits. Three clicks are deliberate exceptions: the
// pen's, which draws a dot, the node tool's on bare canvas, which makes a node there, and one on a
// ghost, which is how a ghost is made real.
function clickThatChangedFiles(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (step.action.type !== 'click' || !isClickThatRan(step) || step.tool === 'draw' || !contentChanged(step.before, step.after)) return [];
  const materializedGhost = [...now.topNodes.values()].some((node) => was.model.ghosts.some((ghost) => ghost.name === node.name));
  const madeANode = step.tool === 'node' && step.trace.pressedKind === 'canvas' && !step.action.shift;
  if (materializedGhost || madeANode) return [];
  return violation('a click changes no file', `clicking a ${step.action.target.kind} changed ${differingPaths(contentOf(step.before), contentOf(step.after)).join(', ')}`);
}

function plainClickThatSelectedMany(step: SessionStep): Violation[] {
  if (graphOnScreen(step.editor) !== step.graphBefore) return [];
  if (!isClickThatRan(step) || step.action.type !== 'click' || step.action.shift || step.tool !== 'select') return [];
  if (contentChanged(step.before, step.after) || step.selectionAfter.size <= 1) return [];
  return violation('a plain click selects one thing', `clicking a ${step.action.target.kind} left ${[...step.selectionAfter].join(', ')} selected`);
}

function shiftClickThatChangedMany(step: SessionStep): Violation[] {
  if (graphOnScreen(step.editor) !== step.graphBefore) return [];
  if (!isClickThatRan(step) || step.action.type !== 'click' || !step.action.shift || step.tool !== 'select') return [];
  if (contentChanged(step.before, step.after)) return [];
  const added = [...step.selectionAfter].filter((entry) => !step.selectionBefore.has(entry));
  const removed = [...step.selectionBefore].filter((entry) => !step.selectionAfter.has(entry));
  if (added.length + removed.length <= 1) return [];
  return violation('shift-click adds or removes one thing', `shift-clicking a ${step.action.target.kind} added ${added.join(', ') || 'nothing'} and removed ${removed.join(', ') || 'nothing'}`);
}

// Whatever a drag picks up stays under the pointer: everything it moved, moved as far as the
// pointer did. Node positions snap, so they may land a grid step off.
function draggedThingsOffThePointer(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const isDrag = step.action.type === 'drag' || step.action.type === 'nudge';
  if (!isDrag || step.tool !== 'select' || !step.trace.path || !contentChanged(step.before, step.after)) return [];
  if (createdAnything(was, now) || reshapedAnything(was, now)) return [];
  const pointer = travelOf(step.trace.path);
  if (step.editor.core.view.model.display?.warp) return draggedOffThePointerWhileUnfolded(step, was, now, pointer);
  return translationsOf(was, now)
    .filter(({ delta }) => Math.abs(delta.x - pointer.x) > SNAP || Math.abs(delta.y - pointer.y) > SNAP)
    .flatMap(({ what, delta }) => violation('a dragged thing follows the pointer', `${what} moved ${Math.round(delta.x)},${Math.round(delta.y)} for a pointer move of ${Math.round(pointer.x)},${Math.round(pointer.y)}`));
}

// While a subgraph is unfolded a distance on screen is not the same distance in the file, so the
// pointer is followed on screen, by what it holds; everything carried with that moves in the file
// exactly as far as it does.
function draggedOffThePointerWhileUnfolded(step: SessionStep, was: GraphState, now: GraphState, pointer: Point): Violation[] {
  const moves = translationsOf(was, now);
  const [first] = moves;
  if (!first) return [];
  const drawingsAlone = moves.every(({ what }) => /^(stroke|text|image) /.test(what));
  const strays = drawingsAlone ? [] : moves.filter(({ delta }) =>
    Math.abs(delta.x - first.delta.x) > PASTE_TOLERANCE || Math.abs(delta.y - first.delta.y) > PASTE_TOLERANCE);
  if (strays.length > 0) {
    return violation('things dragged together move together', `${first.what} moved ${JSON.stringify(first.delta)} and ${strays.map(({ what, delta }) => `${what} ${JSON.stringify(delta)}`).join(', ')}`);
  }
  if (step.trace.pressedKind !== 'node' && step.trace.pressedKind !== 'drawing') return [];
  const travelled = [...step.selectionAfter].flatMap((entry) => {
    const before = step.shownBefore.get(entry);
    const after = step.shownAfter.get(entry);
    if (!before || !after) return [];
    // By their centres: a frame may grow about its own as what is inside it is dragged with it.
    const [from, to] = [rectCenter(before), rectCenter(after)];
    return [{ entry, x: to.x - from.x, y: to.y - from.y }];
  });
  const missOf = ({ x, y }: Point) => Math.hypot(x - pointer.x, y - pointer.y);
  if (travelled.length === 0) return [];
  const held = travelled.reduce((nearest, other) => (missOf(other) < missOf(nearest) ? other : nearest));
  if (step.trace.pressedKind === 'drawing' ? missOf(held) <= PASTE_TOLERANCE * 2 : !heldNodeCouldBeNearer(step, was, held.entry, pointer, missOf(held))) return [];
  return violation('a dragged thing is shown as near the pointer as anything set down could be', `for a pointer move of ${Math.round(pointer.x)},${Math.round(pointer.y)}: ${travelled.map(({ entry, x, y }) => `${entry} ${Math.round(x)},${Math.round(y)}`).join('; ')}`);
}

// Whether some other place on the grid would have shown the dragged node nearer the pointer than
// where it was set down. Found by trying them all, every node dragged with it moving alike: a step
// of the grid can span several on screen, and no place in the file is shown just inside a region's
// border that a frame has stretched, so how near is near enough is only what the picture allows.
function heldNodeCouldBeNearer(step: SessionStep, was: GraphState, heldEntry: string, pointer: Point, miss: number): boolean {
  if (!heldEntry.startsWith('node:')) return false;
  // Regions dragged along sweep up what they come to rest over, which is judged by rules of its own.
  if ([...step.selectionAfter].some((entry) => entry.startsWith('region:'))) return miss > STRETCHED_SNAP;
  const { model } = step.editor.core.view;
  const isMoved = (node: FlowNode) => {
    const before = was.topNodes.get(node.id ?? node.name)?.pos;
    return before != null && (before.x !== node.pos!.x || before.y !== node.pos!.y);
  };
  const moved = new Set(model.nodes.filter(isMoved));
  const heldNode = model.nodes.find((node) => `node:${node.id ?? node.name}` === heldEntry)!;
  const pickedUpAt = rectCenter(step.shownBefore.get(heldEntry)!);
  return couldBeShownNearer(step, was, moved, heldNode, { x: pickedUpAt.x + pointer.x, y: pickedUpAt.y + pointer.y }, miss);
}

function couldBeShownNearer(step: SessionStep, was: GraphState, moved: ReadonlySet<FlowNode>, held: FlowNode, mark: Point, miss: number): boolean {
  if (miss <= SNAP / 2) return false;
  const { model } = step.editor.core.view;
  const frames = new Map([...model.display!.expansions].map(([host, { frame }]) => [host, { w: frame.w, h: frame.h }]));
  const reach = Math.ceil((miss + 2 * SNAP) / SNAP) * SNAP;
  for (let dx = -reach; dx <= reach; dx += SNAP) {
    for (let dy = -reach; dy <= reach; dy += SNAP) {
      const nodes = new Map(model.nodes.map((node) => [node, moved.has(node) ? { ...node.pos!, x: node.pos!.x + dx, y: node.pos!.y + dy } : node.pos!]));
      const regions = model.contexts.flatMap(({ block }) => {
        const before = was.regions.get(block.name)!;
        const members = model.nodes.filter((node) =>
          (moved.has(node) ? before.frame != null && rectContainsRect(before.frame, nodes.get(node)!) : before.members.includes(node.name)));
        const frame = regionRectFrom(before.pos ?? (members.length === 0 ? before.frame : null), members.map((member) => nodes.get(member)!));
        return frame ? [{ block, members, frame }] : [];
      });
      const shown = rectCenter(layOutStretched({ nodes, frames, regions }).rects.get(held)!);
      if (distanceBetween(shown, mark) < miss - 1) return true;
    }
  }
  return false;
}

// What a drag shows is what letting go leaves: no node moves on release, the one held or any other.
function dropThatJumped(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const { nodesAsHeld } = step.trace;
  if (!nodesAsHeld || step.tool !== 'select' || createdAnything(was, now) || translationsOf(was, now).length === 0) return [];
  return [...nodesAsHeld].flatMap(([id, held]) => {
    const dropped = step.shownAfter.get(`node:${id}`);
    if (!dropped || Math.max(Math.abs(dropped.x - held.x), Math.abs(dropped.y - held.y)) <= EXACT_SIDE_TOLERANCE) return [];
    return violation('letting go moves nothing', `node ${id} was shown at ${Math.round(held.x)},${Math.round(held.y)} while held and at ${Math.round(dropped.x)},${Math.round(dropped.y)} once let go`);
  });
}

// R28b: a dragged region takes along the drawings lying wholly inside its frame — the frame the user
// saw when the drag began — a group only whole.
function regionDragThatLeftDrawings(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const isDrag = step.action.type === 'drag' || step.action.type === 'nudge';
  if (!isDrag || createdAnything(was, now) || reshapedAnything(was, now)) return [];
  const violations: Violation[] = [];
  for (const entry of step.selectionAfter) {
    if (!entry.startsWith('region:')) continue;
    const name = entry.slice('region:'.length);
    const delta = regionTravel(name, was, now);
    const frame = step.regionFramesBefore.get(name);
    if (!delta || !frame || (delta.x === 0 && delta.y === 0)) continue;
    for (const id of [...was.strokes.keys(), ...was.boxes.keys()]) {
      if (!drawingAndGroupInside(id, frame, was, step.shownBefore)) continue;
      const travel = drawingTravel(id, was, now);
      if (!travel) continue;
      if (Math.abs(travel.x - delta.x) > PASTE_TOLERANCE || Math.abs(travel.y - delta.y) > PASTE_TOLERANCE) {
        violations.push({ invariant: 'a dragged region takes the drawings inside it', detail: `region ${name} moved ${delta.x},${delta.y} but drawing ${id} inside it moved ${travel.x},${travel.y}` });
      }
    }
  }
  return violations;
}

// R18a: anything a gesture leaves in the file, the canvas still shows — a region that had a frame
// keeps one.
function regionsMadeUnreachable(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (isHistoryAction(step.action)) return [];
  return [...was.regions]
    .filter(([name, region]) => region.frame && now.regions.has(name) && !now.regions.get(name)!.frame)
    .flatMap(([name]) => violation('a region stays on the canvas', `region ${name} is still in the file but no longer has a frame to see or select it by`));
}

// R18a again: the frame an emptied region keeps is the one the file gave it. An unfolded frame
// warps the nodes around it on screen, and the frame painted around them with it, but the warp is
// view-only and never reaches disk. A resize shapes the area it leaves, so it is judged by the
// side-drag rule instead.
function emptiedRegionsMovedOffTheirFrame(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (isHistoryAction(step.action) || step.trace.pressedKind === 'region-handle') return [];
  return [...now.regions].flatMap(([name, region]) => {
    const before = was.regions.get(name);
    if (!before?.frame || before.pos || !region.pos || region.members.length > 0) return [];
    if (sameRect(region.pos, roundedRect(before.frame))) return [];
    return violation('an emptied region keeps the frame the file gave it', `region ${name} was laid out at ${JSON.stringify(before.frame)} but kept ${JSON.stringify(region.pos)}`);
  });
}

function roundedRect(rect: Rect): Rect {
  return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) };
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

// A second edge identical to an unlabelled one already there says nothing new.
function edgesDuplicated(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const violations: Violation[] = [];
  for (const [source, edges] of now.edgesBySource) {
    const before = was.edgesBySource.get(source) ?? [];
    for (const edge of new Set(edges)) {
      const count = edges.filter((candidate) => candidate === edge).length;
      const countBefore = before.filter((candidate) => candidate === edge).length;
      if (count > 1 && count > countBefore) {
        violations.push({ invariant: 'no node gains a duplicate edge', detail: `${step.action.type} gave ${source} ${count} identical edges ${edge}` });
      }
    }
  }
  return violations;
}

// "Paste" from the canvas menu puts the top-left corner of what was copied where the menu opened.
function pasteAwayFromThePointer(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (step.trace.menuItem !== 'Paste' || !step.trace.menuAt) return [];
  const pasted = step.editor.core.view.model.display?.warp ? shownCornerOfLoneNodeAdded(step) : boundsOfAdded(was, now);
  if (!pasted) return [];
  const at = step.trace.menuAt;
  if (Math.abs(pasted.x - at.x) <= PASTE_TOLERANCE && Math.abs(pasted.y - at.y) <= PASTE_TOLERANCE) return [];
  return violation('paste here lands at the pointer', `asked to paste at ${Math.round(at.x)},${Math.round(at.y)}; the copy's top-left landed at ${Math.round(pasted.x)},${Math.round(pasted.y)}`);
}

// While a subgraph is unfolded several things pasted together are carried apart, so only one pasted
// by itself has a corner to compare.
function shownCornerOfLoneNodeAdded(step: SessionStep): Point | null {
  const added = [...step.shownAfter].filter(([entry]) => !step.shownBefore.has(entry));
  return added.length === 1 && added[0][0].startsWith('node:') ? added[0][1] : null;
}

// A paste lands in the graph it was asked into — the one under the pointer, an unfolded frame's
// subgraph included — whichever graph, or file, the copy came from. A `graph:` block the paste
// itself wrote is a subgraph carried along with a pasted host, so what lands inside it is the
// host's to answer for.
function pasteIntoAnotherGraph(step: SessionStep): Violation[] {
  const destination = step.trace.pastedInto;
  if (!destination) return [];
  const idsBefore = new Set([...flowDocumentsOf(step.before).values()].flatMap((doc) => allNodes(doc).map((node) => node.id)));
  const strays: string[] = [];
  for (const [path, doc] of flowDocumentsOf(step.after)) {
    const before = flowDocumentsOf(step.before).get(path);
    const blocksBefore = new Set(before ? graphBlockNames(before) : []);
    for (const node of allNodes(doc)) {
      if (idsBefore.has(node.id)) continue;
      const scope = containingGraphBlockName(doc, node);
      if (path === destination.path && scope === destination.scope) continue;
      if (scope != null && !blocksBefore.has(scope)) continue;
      strays.push(`${node.name} in ${path} ${scope ?? '(top level)'}`);
    }
  }
  if (strays.length === 0) return [];
  return violation('a paste lands in the graph it was pasted into', `asked into ${destination.path} ${destination.scope ?? '(top level)'}; landed: ${strays.join(', ')}`);
}

function flowDocumentsOf(snapshot: FileSnapshot): Map<string, FlowDocument> {
  return new Map([...snapshot].filter(([path]) => path.endsWith('.flow')).map(([path, text]) => [path, parseFlow(text)]));
}

// Pasting the same copy again from the keyboard lands each paste a step further on than the last,
// so no paste hides exactly under the one before it. Unlike the rules above this one remembers an
// earlier step — the last keyboard paste's landing — so a session keeps one checker for its whole
// run; copying or cutting afresh starts the cascade over.
export function createRepeatedPasteCheck(): (step: SessionStep) => Violation[] {
  let lastLanding: Point | null = null;
  return (step) => {
    if (refillsTheClipboard(step)) lastLanding = null;
    if (!isKeyboardPaste(step)) return [];
    const landing = boundsOfAdded(graphStateOf(step.before, step.flowPath), graphStateOf(step.after, step.flowPath));
    if (!landing) return [];
    const previous = lastLanding;
    lastLanding = landing;
    if (!previous || previous.x !== landing.x || previous.y !== landing.y) return [];
    return violation('pasting again never lands on the last paste', `two pastes in a row both landed at ${landing.x},${landing.y}`);
  };
}

function refillsTheClipboard(step: SessionStep): boolean {
  const { action, trace } = step;
  const copyCommand = action.type === 'command' && (action.command === 'copy' || action.command === 'cut');
  return copyCommand || /^(Copy|Cut)$/.test(trace.menuItem ?? '');
}

function isKeyboardPaste(step: SessionStep): boolean {
  return step.action.type === 'command' && step.action.command === 'paste';
}

// Pasted or duplicated copies are what is selected afterwards, so they can be moved straight away.
// Judged in the graph on screen — a dive can put it inside a `graph:` block — since a copied host's
// own subgraph is copied too, and what is inside it is never selected on its own.
function copiesLeftUnselected(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (!isCopying(step) || !contentChanged(step.before, step.after)) return [];
  const onScreen = new Set(step.editor.core.view.model.nodes.map((node) => node.id ?? node.name));
  const selectedNodes = [...step.selectionAfter].filter((entry) => entry.startsWith('node:')).map((entry) => entry.slice('node:'.length));
  const originals = selectedNodes.filter((id) => was.nodeIds.has(id));
  const unselectedCopies = [...now.nodeIds].filter((id) => !was.nodeIds.has(id) && onScreen.has(id) && !selectedNodes.includes(id));
  if (originals.length === 0 && unselectedCopies.length === 0) return [];
  return violation('copies are selected after a paste', `still selected: ${originals.join(', ') || 'none'}; copies not selected: ${unselectedCopies.join(', ') || 'none'}`);
}

// Delete removes what is selected — all of it, and nothing else.
function deleteThatMissedTheSelection(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'delete') return [];
  const violations: Violation[] = [];
  const selected = step.selectionBefore;
  if (selected.size === 0 && contentChanged(step.before, step.after)) {
    violations.push({ invariant: 'delete removes exactly the selection', detail: 'delete with nothing selected changed files' });
  }
  for (const id of was.nodeIds) {
    const gone = !now.nodeIds.has(id);
    if (gone !== selected.has(`node:${id}`) && (gone || was.topNodes.has(id))) {
      violations.push({ invariant: 'delete removes exactly the selection', detail: `node ${id} was ${selected.has(`node:${id}`) ? '' : 'not '}selected but is ${gone ? 'gone' : 'still there'}` });
    }
  }
  for (const name of was.regions.keys()) {
    const gone = !now.regions.has(name);
    if (gone !== selected.has(`region:${name}`)) {
      violations.push({ invariant: 'delete removes exactly the selection', detail: `region ${name} was ${selected.has(`region:${name}`) ? '' : 'not '}selected but is ${gone ? 'gone' : 'still there'}` });
    }
  }
  return violations;
}

// Escape during a drag means the drag never happened.
function abandonedDragThatWrote(step: SessionStep): Violation[] {
  if (step.action.type !== 'abandoned-drag') return [];
  if (!contentChanged(step.before, step.after) && step.stepsAdded === 0) return [];
  return violation('escape cancels a drag', `a drag abandoned with Escape changed ${differingPaths(contentOf(step.before), contentOf(step.after)).join(', ') || 'nothing'} and added ${step.stepsAdded} undo step(s)`);
}

function selectAllThatMissedSomething(step: SessionStep): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'select-all') return [];
  const { view } = step.editor.core;
  const missing = [
    ...view.model.nodes.filter((node) => !view.selected.nodes().includes(node)).map((node) => `node ${node.name}`),
    ...view.model.contexts.filter((context) => !view.selected.regions().includes(context)).map((context) => `region ${context.block.name}`),
    ...(view.model.visuals?.drawings() ?? [])
      .filter((laidOut) => !view.selected.drawings().some((drawing) => drawing.id === laidOut.id && drawing.model === view.model))
      .map((laidOut) => `drawing ${laidOut.id}`),
  ];
  return missing.length === 0 ? [] : violation('select all selects everything', `left out ${missing.join(', ')}`);
}

// Arrange tidies the graph on screen: arranging it whole leaves nothing for a second arrange to do,
// and the nodes it was given to arrange land clear of every other node.
function arrangeThatLeftItUntidy(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'arrange') return [];
  if (step.graphBefore !== `${step.flowPath} `) return [];
  const chosen = [...step.selectionBefore]
    .filter((entry) => entry.startsWith('node:'))
    .map((entry) => entry.slice('node:'.length))
    .filter((id) => was.topNodes.has(id));
  if (step.selectionBefore.size > 0 && chosen.length === 0) return [];

  const wholeGraph = chosen.length === 0 || chosen.length === was.topNodes.size;
  if (wholeGraph) {
    const doc = parseFlow(step.after.get(step.flowPath) ?? '');
    // Arranged as the editor arranges it: each node sized for the shape the layer draws it in.
    const layer = parseCanvasLayer(step.after.get(canvasLayerPathOf(step.flowPath)) ?? null);
    const rearranged = arrangeGraphScope(doc.items, undefined, layerReadingOf(doc, layer));
    if (rearranged.moved) return violation('arrange tidies the graph', 'arranging the arranged graph again moved something');
    return [];
  }
  const crowded = chosen.flatMap((id) => {
    const placed = now.topNodes.get(id)?.pos;
    if (!placed) return [];
    return [...now.topNodes]
      .filter(([otherId, other]) => otherId !== id && other.pos && rectsOverlap(placed, other.pos))
      .map(([, other]) => `${now.topNodes.get(id)!.name} overlaps ${other.name}`);
  });
  return crowded.length === 0 ? [] : violation('arrange tidies the graph', crowded.join('; '));
}

// An angle an end is pinned to was picked for where its nodes stood, so an edge whose node an
// arrange moved is pinned nowhere afterwards.
function arrangeThatKeptOldPins(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'arrange') return [];
  const doc = parseFlow(step.after.get(step.flowPath) ?? '');
  const pinnedEndsOf = layerReadingOf(doc, parseCanvasLayer(step.after.get(canvasLayerPathOf(step.flowPath)) ?? null)).pinnedEndsOf;
  const hasMoved = (name: string) => [...now.topNodes].some(([id, node]) => {
    const before = was.topNodes.get(id)?.pos;
    return node.name === name && before && node.pos && !sameRect(before, node.pos);
  });
  return buildModel(doc, null).edges
    .filter((edge) => hasMoved(edge.from.name) || hasMoved(edge.spec.target))
    .filter((edge) => {
      const { startAngle, endAngle } = pinnedEndsOf({ node: edge.from, spec: edge.kind === 'error' ? null : edge.spec });
      return startAngle != null || endAngle != null;
    })
    .flatMap((edge) => violation('arrange releases the pins of the edges it moves', `${edge.from.name} -> ${edge.spec.target} is still pinned`));
}

function rectsOverlap(first: Rect, second: Rect): boolean {
  return first.x < second.x + second.w && second.x < first.x + first.w
    && first.y < second.y + second.h && second.y < first.y + first.h;
}

function fitThatLeftSomethingOut(step: SessionStep): Violation[] {
  if (step.action.type !== 'command' || step.action.command !== 'fit') return [];
  const { view } = step.editor.core;
  const onScreen = (point: Point) => {
    const screen = view.worldToScreen(point);
    return screen.x >= -1 && screen.y >= -1 && screen.x <= VIEWPORT.width + 1 && screen.y <= VIEWPORT.height + 1;
  };
  const rectOnScreen = (rect: Rect) => onScreen(rect) && onScreen({ x: rect.x + rect.w, y: rect.y + rect.h });
  const outside = [
    ...view.model.nodes.filter((node) => !rectOnScreen(view.rect(node))).map((node) => `node ${node.name}`),
    ...view.model.contexts
      .filter((context) => {
        const frame = regionRectOf(view.model, context);
        return frame && !rectOnScreen(frame);
      })
      .map((context) => `region ${context.block.name}`),
    ...(view.model.visuals?.drawings() ?? []).filter((drawing) => !rectOnScreen(drawingBounds(drawing))).map((drawing) => `drawing ${drawing.id}`),
  ];
  return outside.length === 0 ? [] : violation('fit to content shows everything', `off screen after fitting: ${outside.join(', ')}`);
}

// R9a: a node made inside a region joins it; one made outside does not. R9b: a subgraph host also
// stays in a region that held everything it was folded from. Judged where the node ended up, so a
// grab-affordance step is left out: its click can make a ghost real, and its drag then resize that
// node across a region's frame — and a resize never changes which regions a node belongs to.
function newNodesInTheWrongRegions(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (isCopying(step) || isHistoryAction(step.action) || step.action.type === 'grab-affordance') return [];
  const folded = [...was.topNodes].filter(([id]) => !now.topNodes.has(id)).map(([, node]) => node.name);
  const heldAllFolded = (members: readonly string[]) => folded.length > 0 && folded.every((name) => members.includes(name));
  const violations: Violation[] = [];
  for (const [id, node] of now.topNodes) {
    if (was.nodeIds.has(id) || !node.pos) continue;
    for (const [name, region] of was.regions) {
      const after = now.regions.get(name);
      if (!region.frame || !after) continue;
      const enclosed = rectContainsRect(region.frame, node.pos);
      const belongs = enclosed || heldAllFolded(region.members);
      if (belongs !== after.members.includes(node.name)) {
        violations.push({ invariant: 'a new node joins the regions around it', detail: `${node.name} was made ${enclosed ? 'inside' : 'outside'} region ${name} but is ${belongs ? 'not ' : ''}a member` });
      }
    }
  }
  return violations;
}

// A text typed into a new text's editor lands as typed, once, where the press was — less the blank
// lines and spaces Enter and the space bar leave at its end. Nothing but blanks writes nothing.
function newTextNotAsTyped(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const request = step.trace.textRequest;
  if (step.action.type !== 'type-text' || request?.kind !== 'new' || step.trace.typed == null) return [];
  const typed = step.trace.typed.trimEnd();
  const added = [...textsIn(step.after)].filter(([id]) => !textsIn(step.before).has(id)).map(([, text]) => text);
  if (!isDrawableText(typed)) {
    if (!contentChanged(step.before, step.after) && step.stepsAdded === 0) return [];
    return violation('a blank text writes nothing', `finishing a new text as ${JSON.stringify(step.trace.typed)} changed ${differingPaths(contentOf(step.before), contentOf(step.after)).join(', ') || 'nothing'}`);
  }
  if (added.length !== 1 || added[0].text !== typed) {
    return violation('a text lands as typed', `typed ${JSON.stringify(step.trace.typed)} and the layers gained ${JSON.stringify(added.map((text) => text.text))}`);
  }
  const landedOnScreen = request.frameHost == null && step.editor.core.openFlow()?.scope == null;
  const landed = now.texts.get(added[0].id);
  if (!landedOnScreen || !landed || was.texts.has(landed.id)) return [];
  const shown = step.shownAfter.get(`drawing:${landed.id}`) ?? landed.box;
  const offBy = Math.max(Math.abs(shown.x - request.topLeft.x), Math.abs(shown.y - request.topLeft.y));
  if (offBy <= RIGID_MOVE_TOLERANCE) return [];
  return violation('a text lands where it was placed', `placed at ${request.topLeft.x},${request.topLeft.y}, its box starts at ${shown.x},${shown.y}`);
}

// Typing into an existing text changes its words and nothing else of it: it stays where it starts
// and as large as it was. Emptied, it is gone.
function editedTextNotAsTyped(step: SessionStep): Violation[] {
  const request = step.trace.textRequest;
  if (step.action.type !== 'type-text' || request?.kind !== 'existing' || step.trace.typed == null) return [];
  const typed = step.trace.typed.trimEnd();
  const before = textsIn(step.before).get(request.drawing.id);
  const after = textsIn(step.after).get(request.drawing.id);
  if (!before) return [];
  if (!isDrawableText(typed)) {
    return after ? violation('an emptied text is deleted', `text ${before.id} was emptied but is still there`) : [];
  }
  if (!after || after.text !== typed) {
    return violation('a text lands as typed', `text ${before.id} was typed as ${JSON.stringify(typed)} but reads ${JSON.stringify(after?.text ?? null)}`);
  }
  const moved = Math.abs(after.box.x - before.box.x) > RIGID_MOVE_TOLERANCE || Math.abs(after.box.y - before.box.y) > RIGID_MOVE_TOLERANCE;
  const resized = Math.abs(after.size - before.size) > RIGID_MOVE_TOLERANCE;
  if (!moved && !resized) return [];
  return violation('editing a text keeps where it starts and its size', `text ${before.id} went from ${JSON.stringify(before.box)} to ${JSON.stringify(after.box)}`);
}

// A text resizes one of two ways, alone or in a group: whole, its size growing with its box, or
// re-wrapped to a new width at the size it had. A box stretched any other way draws nothing like
// what the user dragged.
function textResizedOtherThanWhole(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (isHistoryAction(step.action) || step.action.type === 'type-text') return [];
  return [...now.texts]
    .filter(([id, text]) => {
      const before = was.texts.get(id);
      return before !== undefined && sizeChanged(before.box, text.box) && !scaledWhole(before, text) && !rewrapped(before, text);
    })
    .flatMap(([id, text]) => {
      const before = was.texts.get(id)!;
      return violation('a resized text scales whole or re-wraps', `text ${id} went from ${JSON.stringify(before.box)} at ${before.size} to ${JSON.stringify(text.box)} at ${text.size}`);
    });
}

function scaledWhole(before: TextDrawing, after: TextDrawing): boolean {
  const widthScale = after.box.w / before.box.w;
  const isProportional = (scale: number) => Math.abs(scale - widthScale) / widthScale <= TEXT_PROPORTION_TOLERANCE;
  return isProportional(after.box.h / before.box.h) && isProportional(after.size / before.size);
}

function rewrapped(before: TextDrawing, after: TextDrawing): boolean {
  return after.wrap && Math.abs(after.size - before.size) <= RIGID_MOVE_TOLERANCE;
}

// An image is never distorted: however it is resized, alone or in a group, its box keeps its
// proportions.
function imageResizedOutOfProportion(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  if (isHistoryAction(step.action)) return [];
  return [...now.images].flatMap(([id, image]) => {
    const before = was.images.get(id);
    if (!before || !sizeChanged(before.box, image.box) || keptProportions(before.box, image.box)) return [];
    return violation('a resized image keeps its proportions', `image ${id} went from ${JSON.stringify(before.box)} to ${JSON.stringify(image.box)}`);
  });
}

// Compared crosswise, so that rounding each stored side is allowed for on both.
function keptProportions(before: Rect, after: Rect): boolean {
  const skew = Math.abs(after.w * before.h - after.h * before.w);
  return skew <= BOX_SIDE_ROUNDING * (before.w + before.h) + EXACT_SIDE_TOLERANCE;
}

// A pasted image lands once, as one undo step, in the graph under the pointer, centred on the
// pointer, and is what is selected afterwards — as anything pasted is.
function imagePasteNotAsAsked(step: SessionStep): Violation[] {
  const { pastedInto, pastedImageAt } = step.trace;
  if (step.action.type !== 'paste-image' || !pastedInto || !pastedImageAt) return [];
  const imagesBefore = imagesIn(step.before);
  const added = [...imagesIn(step.after)].filter(([id]) => !imagesBefore.has(id));
  if (added.length !== 1 || step.stepsAdded !== 1) {
    return violation('an image pastes as one undoable step', `pasting an image added ${added.length} image(s) in ${step.stepsAdded} undo step(s)`);
  }
  const [[id, { path, image }]] = added;
  const violations: Violation[] = [];
  if (path !== canvasLayerPathOf(pastedInto.path) || image.graph !== pastedInto.scope) {
    violations.push({ invariant: 'a paste lands in the graph it was pasted into', detail: `image asked into ${pastedInto.path} ${pastedInto.scope ?? '(top level)'} landed in ${path} ${image.graph ?? '(top level)'}` });
  }
  const box = step.shownAfter.get(`drawing:${id}`) ?? image.box;
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  if (Math.abs(center.x - pastedImageAt.x) > PASTE_TOLERANCE || Math.abs(center.y - pastedImageAt.y) > PASTE_TOLERANCE) {
    violations.push({ invariant: 'a pasted image lands centred on the pointer', detail: `pasted at ${Math.round(pastedImageAt.x)},${Math.round(pastedImageAt.y)}; centred at ${Math.round(center.x)},${Math.round(center.y)}` });
  }
  if (!step.selectionAfter.has(`drawing:${id}`)) {
    violations.push({ invariant: 'copies are selected after a paste', detail: `pasted image ${id} is not selected; selected: ${[...step.selectionAfter].join(', ') || 'nothing'}` });
  }
  return violations;
}

// Every image in every layer of a snapshot, by id, with the layer it is in.
function imagesIn(snapshot: FileSnapshot): Map<string, { path: string; image: ImageDrawing }> {
  const images = new Map<string, { path: string; image: ImageDrawing }>();
  for (const [path, contents] of snapshot) {
    if (!isCanvasLayerPath(path)) continue;
    for (const drawing of parseCanvasLayer(contents).drawings) {
      const image = imageDrawingOf(drawing);
      if (image) images.set(image.id, { path, image });
    }
  }
  return images;
}

// A side drags only its own side: the side opposite it stays, and so does the side at the start
// of the axis it runs along — the top for a left or right side, the left for a top or bottom.
// The far end of that axis stays too, unless text or an image is being resized: re-wrapped text
// grows downward, and text or an image scaled evenly grows rightward.
function sideDragThatMovedOtherSides(step: SessionStep, was: GraphState, now: GraphState): Violation[] {
  const handle = step.trace.grabbedHandle;
  if (step.action.type !== 'grab-affordance' || !handle || !isResizeEdge(handle)) return [];
  return reshapedRects(was, now).flatMap(({ what, before, after, growsAcross, tolerance }) => {
    const moved = sidesHeldBy(handle, growsAcross).filter((side) => !sideStayed(before, after, side, handle, tolerance));
    return moved.length === 0 ? [] : violation('a side drag moves only that side', `dragging the ${handle} side moved the ${moved.join(', ')} side of ${what}: ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
  });
}

type RectSide = 'left' | 'right' | 'top' | 'bottom';

function sidesHeldBy(handle: ResizeEdge, growsAcross: boolean): RectSide[] {
  const axes = axesOf(handle);
  const held: RectSide[] = axes.x !== 0
    ? [oppositeSideOf(handle), 'top', ...(growsAcross ? [] : ['bottom' as const])]
    : [oppositeSideOf(handle), 'left', ...(growsAcross ? [] : ['right' as const])];
  return held;
}

function oppositeSideOf(handle: ResizeEdge): RectSide {
  const axes = axesOf(handle);
  if (axes.x !== 0) return axes.x === 1 ? 'left' : 'right';
  return axes.y === 1 ? 'top' : 'bottom';
}

// A region has no minimum size, so its dragged side can be taken past the opposite one, which
// turns the rectangle over: the side that stayed is then the other end of its axis.
function sideStayed(before: Rect, after: Rect, side: RectSide, handle: ResizeEdge, tolerance: number): boolean {
  const stayedAt = sideOf(before, side);
  const endsItCanBe = side === oppositeSideOf(handle) ? endsOfAxisOf(side) : [side];
  return endsItCanBe.some((end) => Math.abs(sideOf(after, end) - stayedAt) <= tolerance);
}

function endsOfAxisOf(side: RectSide): RectSide[] {
  return side === 'left' || side === 'right' ? ['left', 'right'] : ['top', 'bottom'];
}

function sideOf(rect: Rect, side: RectSide): number {
  switch (side) {
    case 'left':
      return rect.x;
    case 'right':
      return rect.x + rect.w;
    case 'top':
      return rect.y;
    case 'bottom':
      return rect.y + rect.h;
  }
}

// Everything whose shape a step changed: each node and region on its own, and the drawings — a
// lone one or a whole group, resized as one — by their combined geometry. `growsAcross` says a
// side drag may also move the far end of the axis that side runs along, as text and images do.
interface ReshapedRect {
  what: string;
  before: Rect;
  after: Rect;
  growsAcross: boolean;
  tolerance: number;
}

function reshapedRects(was: GraphState, now: GraphState): ReshapedRect[] {
  const reshaped: ReshapedRect[] = [];
  for (const [id, node] of now.topNodes) {
    const before = was.topNodes.get(id)?.pos;
    if (before && node.pos && sizeChanged(before, node.pos)) reshaped.push({ what: `node ${node.name}`, before, after: node.pos, growsAcross: false, tolerance: EXACT_SIDE_TOLERANCE });
  }
  // A region is measured from the frame the file gave it — its drawn area grown to hold its
  // members, or their bounds when it has none — since that is what a resize starts from. The one
  // painted can differ while a subgraph is unfolded, and that difference must never be written.
  for (const [name, region] of now.regions) {
    const before = was.regions.get(name);
    const posChanged = region.pos && !(before?.pos && sameRect(before.pos, region.pos));
    if (before?.frame && region.pos && posChanged && sizeChanged(before.frame, region.pos)) {
      reshaped.push({ what: `region ${name}`, before: before.frame, after: region.pos, growsAcross: false, tolerance: EXACT_SIDE_TOLERANCE });
    }
  }
  const changedStrokes = [...now.strokes.keys()].filter((id) => was.strokes.has(id) && drawingTravel(id, was, now) === null);
  const changedBoxes = [...now.boxes.keys()].filter((id) => was.boxes.has(id) && drawingTravel(id, was, now) === null);
  const geometryIn = (state: GraphState) => boundsOfRects([
    ...changedStrokes.map((id) => strokePointBounds(state.strokes.get(id)!)),
    ...changedBoxes.map((id) => state.boxes.get(id)!),
  ]);
  const before = geometryIn(was);
  const after = geometryIn(now);
  if (before && after) {
    reshaped.push({ what: `drawings ${[...changedStrokes, ...changedBoxes].join(', ')}`, before, after, growsAcross: changedBoxes.length > 0, tolerance: RIGID_MOVE_TOLERANCE });
  }
  return reshaped;
}

// Every text in every layer of a snapshot, by id: a text can be made inside any graph on screen.
function textsIn(snapshot: FileSnapshot): Map<string, TextDrawing> {
  const texts = new Map<string, TextDrawing>();
  for (const [path, contents] of snapshot) {
    if (!isCanvasLayerPath(path)) continue;
    for (const drawing of parseCanvasLayer(contents).drawings) {
      const text = textDrawingOf(drawing);
      if (text) texts.set(text.id, text);
    }
  }
  return texts;
}

// A click whose target was on the canvas — one aimed at a kind of thing there is none of never ran.
function isClickThatRan(step: SessionStep): boolean {
  return step.action.type === 'click' && step.trace.path != null;
}

function isCopying(step: SessionStep): boolean {
  const { action, trace } = step;
  const copyCommand = action.type === 'command' && (action.command === 'paste' || action.command === 'duplicate');
  return copyCommand || /^(Paste|Duplicate)/.test(trace.menuItem ?? '');
}

function createdAnything(was: GraphState, now: GraphState): boolean {
  return [...now.nodeIds].some((id) => !was.nodeIds.has(id))
    || [...now.strokes.keys()].some((id) => !was.strokes.has(id))
    || [...now.boxes.keys()].some((id) => !was.boxes.has(id));
}

// Anything changed in shape rather than only moved: a node or a region's drawn area resized
// against the frame it had — a resized region always ends with a drawn area (R30) — a stroke
// whose points did not all travel together, or a text or an image whose box changed size. Judging a stroke by
// every point rather than by its size means any transform other than a move counts, whatever it
// does to the bounds.
function reshapedAnything(was: GraphState, now: GraphState): boolean {
  const resizedNode = [...now.topNodes].some(([id, node]) => sizeChanged(was.topNodes.get(id)?.pos, node.pos));
  const resizedRegion = [...now.regions].some(([name, region]) => sizeChanged(was.regions.get(name)?.frame, region.pos));
  const reshapedStroke = [...now.strokes].some(([id, stroke]) => {
    const before = was.strokes.get(id);
    return before !== undefined && rigidTranslation(before, stroke) === null;
  });
  const resizedBox = [...now.boxes].some(([id, box]) => sizeChanged(was.boxes.get(id), box));
  return resizedNode || resizedRegion || reshapedStroke || resizedBox;
}

function sizeChanged(before: Rect | null | undefined, after: Rect | null | undefined): boolean {
  if (!before || !after) return false;
  return before.w !== after.w || before.h !== after.h;
}

// How far a stroke moved when every one of its points moved that far; null when it changed in any
// other way.
function rigidTranslation(before: Stroke, after: Stroke): Point | null {
  if (before.points.length !== after.points.length) return null;
  const offset = { x: after.points[0].x - before.points[0].x, y: after.points[0].y - before.points[0].y };
  const carried = before.points.every((point, index) =>
    Math.abs(after.points[index].x - point.x - offset.x) <= RIGID_MOVE_TOLERANCE
    && Math.abs(after.points[index].y - point.y - offset.y) <= RIGID_MOVE_TOLERANCE);
  return carried ? offset : null;
}

function travelOf(path: readonly Point[]): Point {
  const [first, last] = [path[0], path[path.length - 1]];
  return { x: last.x - first.x, y: last.y - first.y };
}

function translationsOf(was: GraphState, now: GraphState): { what: string; delta: Point }[] {
  const moves: { what: string; delta: Point }[] = [];
  for (const [id, node] of now.topNodes) {
    const old = was.topNodes.get(id)?.pos;
    if (old && node.pos && (old.x !== node.pos.x || old.y !== node.pos.y)) moves.push({ what: `node ${node.name}`, delta: { x: node.pos.x - old.x, y: node.pos.y - old.y } });
  }
  for (const [name, region] of now.regions) {
    const old = was.regions.get(name)?.pos;
    if (old && region.pos && old.w === region.pos.w && old.h === region.pos.h && (old.x !== region.pos.x || old.y !== region.pos.y)) {
      moves.push({ what: `region ${name}`, delta: { x: region.pos.x - old.x, y: region.pos.y - old.y } });
    }
  }
  for (const [id, stroke] of now.strokes) {
    const old = was.strokes.get(id);
    const delta = old ? rigidTranslation(old, stroke) : null;
    if (delta && (delta.x !== 0 || delta.y !== 0)) moves.push({ what: `stroke ${id}`, delta });
  }
  for (const id of now.boxes.keys()) {
    const delta = drawingTravel(id, was, now);
    if (delta && (delta.x !== 0 || delta.y !== 0)) moves.push({ what: `${now.texts.has(id) ? 'text' : 'image'} ${id}`, delta });
  }
  return moves;
}

// How far a region travelled: its drawn area's move, or — with none drawn — its members'.
function regionTravel(name: string, was: GraphState, now: GraphState): Point | null {
  const before = was.regions.get(name);
  const after = now.regions.get(name);
  if (!before || !after) return null;
  if (before.pos && after.pos) return { x: after.pos.x - before.pos.x, y: after.pos.y - before.pos.y };
  const member = [...was.topNodes].find(([, node]) => before.members.includes(node.name));
  const start = member?.[1].pos;
  const end = member ? now.topNodes.get(member[0])?.pos : null;
  return start && end ? { x: end.x - start.x, y: end.y - start.y } : null;
}

function drawingAndGroupInside(id: string, frame: Rect, state: GraphState, shown: ReadonlyMap<string, Rect>): boolean {
  const members = state.groups.find((group) => group.includes(id)) ?? [id];
  return members.every((member) => {
    const bounds = shown.get(`drawing:${member}`);
    return bounds != null && rectContainsRect(frame, bounds);
  });
}

// How far a drawing moved when it only moved: every point of a stroke alike, a text's or an
// image's box at the same size. Null when it changed in any other way, or is not in both states.
function drawingTravel(id: string, was: GraphState, now: GraphState): Point | null {
  const [strokeBefore, strokeAfter] = [was.strokes.get(id), now.strokes.get(id)];
  if (strokeBefore && strokeAfter) return rigidTranslation(strokeBefore, strokeAfter);
  const [boxBefore, boxAfter] = [was.boxes.get(id), now.boxes.get(id)];
  if (!boxBefore || !boxAfter || sizeChanged(boxBefore, boxAfter)) return null;
  return { x: boxAfter.x - boxBefore.x, y: boxAfter.y - boxBefore.y };
}

function boundsOfAdded(was: GraphState, now: GraphState): Point | null {
  const corners: Point[] = [];
  for (const [id, node] of now.topNodes) if (!was.nodeIds.has(id) && node.pos) corners.push(node.pos);
  for (const [name, region] of now.regions) if (!was.regions.has(name) && region.pos) corners.push(region.pos);
  for (const [id, stroke] of now.strokes) if (!was.strokes.has(id)) corners.push(...stroke.points);
  for (const [id, box] of now.boxes) if (!was.boxes.has(id)) corners.push(box);
  if (corners.length === 0) return null;
  return { x: Math.min(...corners.map((corner) => corner.x)), y: Math.min(...corners.map((corner) => corner.y)) };
}
