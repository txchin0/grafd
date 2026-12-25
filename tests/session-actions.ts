// What a random session does: the gestures, menu choices, text edits, style picks and keyboard
// commands a user can perform, each aimed at a *kind* of place rather than at coordinates. A pick says "the second
// region's border" or "a point on a stroke", and is resolved against whatever is on the canvas
// when the step runs — so the same generated session stays meaningful as earlier steps create,
// move and delete things, and fast-check can shrink it without the aims going stale.

import fc from 'fast-check';
import type { PressTargetKind, Tool } from '../src/client/canvas/canvas-view.js';
import type { SelectedKind } from '../src/client/canvas/canvas-selection.js';
import { allContextBlocks, allNodes, displayRectOf, regionRectOf, renameContextBlock, renameGraphBlock, type ModelEdge } from '../src/client/flow-doc.js';
import { collapseToSingleLine, parseFlow, serializeFlow, type FlowDocument, type FlowNode, type Rect } from '../src/shared/flow-format.js';
import { LAYER_COLOR_SLOTS, NODE_SHAPES, NODE_TEXT_SIZES, isFlowPath, type NodeShape, type NodeTextSize } from '../src/shared/canvas-layer.js';
import { ARROWHEADS, LINE_STYLES, angleFieldOf, defaultEdgeStyle, type EdgeEnd, type EdgeStyle, type EdgeStylePatch } from '../src/shared/canvas-edge-style.js';
import { REGION_FILL_PATTERNS, defaultRegionStyle, type RegionStylePatch } from '../src/shared/canvas-region-style.js';
import { rectContains, type Point } from '../src/client/geometry.js';
import type { MenuItem } from '../src/client/context-menu.js';
import { nodeBadges } from '../src/client/canvas/node-badges.js';
import { EDITOR_COMMANDS, isNudgeCommand, type EditorCommand, type NudgeCommand } from '../src/client/editor-commands.js';
import {
  DEFAULT_DRAWING_STYLE,
  STROKE_KIND,
  STROKE_WIDTHS,
  drawingStyleFieldsOf,
  type CanvasDrawing,
  type DrawingStyle,
  type DrawingStylePatch,
  type Stroke,
} from '../src/shared/canvas-drawings.js';
import { TEXT_KIND, type TextDrawing } from '../src/shared/canvas-text.js';
import { IMAGE_KIND, type ImageDrawing } from '../src/shared/canvas-image.js';
import type { PreparedImage } from '../src/client/pasted-image.js';
import type { TextEditRequest } from '../src/client/text-drawing-editor.js';
import type { ResizeHandle } from '../src/client/canvas/resize-handles.js';
import type { GraphUnit } from '../src/client/paste-transplant.js';
import type { HeadlessEditor, InspectedEditor } from './editor-harness.js';
import { SESSION_FLOW_PATH } from './session-fixtures.js';
import { ARROW_KIND, type ArrowDrawing } from '../src/shared/canvas-arrow.js';

// What a pick can aim at. Handles, ports and grips are all one kind, `affordance`, resolved
// against what the view itself reports is on screen (`CanvasView.affordances`), so a target never
// re-derives where the view draws one.
export const TARGET_KINDS = [
  'node',
  'frame-node',
  'badge',
  'ghost',
  'region-border',
  'region-inside',
  'edge',
  'edge-line',
  'stroke',
  'text',
  'image',
  'arrow',
  'affordance',
  'empty',
  'frame-inside',
] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export interface TargetPick {
  kind: TargetKind;
  // Wrapped around however many of that kind are on the canvas when the step runs.
  index: number;
  nudge: Point;
}

export const TOOLS = ['select', 'node', 'context', 'draw', 'text', 'arrow'] as const satisfies readonly Tool[];

// Every keyboard command the page binds, from the same table it binds them with.
export const COMMANDS = EDITOR_COMMANDS;
export type Command = EditorCommand;

// What people actually type into a name or description field, the awkward cases included: the
// format's own punctuation, surrounding and inner whitespace, a name already taken, nothing. A
// name field is a single-line input, so no name here holds a line break.
export const TYPED_NAMES = [
  'Renamed',
  'Beta',
  '',
  '   ',
  'a: b',
  'x -> y',
  '# heading',
  '{Inner}',
  'say "hi"',
  'trailing  ',
  'émoji 🎉',
  '- item',
  'id: fake',
  '---',
  'Is the payment already authenticated by the bank',
] as const;

export const TYPED_DESCRIPTIONS = [
  'plain words',
  '',
  'two\nlines',
  'a "quoted" word',
  'colon: here',
  '  padded  ',
  'back\\slash',
  '# not a comment',
  'ends with a backslash\\',
  'Asks the bank to confirm the card, waits for its answer, and retries twice before giving up on it',
] as const;

// What people type as free text on the canvas: a word, several lines, nothing at all, only the
// blank lines Enter leaves behind, and characters that mean something elsewhere in the format.
export const TYPED_TEXTS = [
  'Note',
  'two\nlines',
  '',
  '   ',
  'trailing\n\n',
  '-> not an edge',
  'émoji 🎉',
  '{"json": true}',
] as const;

// What people type as an edge's label, the format's own punctuation included. A label is part of
// what an edge's look is filed under, so each of these also moves that look to a new key.
export const TYPED_LABELS = [
  'yes',
  '',
  '  padded  ',
  'next',
  'a: b',
  'say "hi"',
  '-> elsewhere',
  '{Inner}',
  '# not a comment',
  'émoji 🎉',
] as const;

// Every choice a swatch row offers: the default, then each slot.
const COLOR_CHOICES: readonly (string | null)[] = [null, ...LAYER_COLOR_SLOTS];

// One pick from the node editor's shape row or its text size row.
export type NodeStyleEdit = { shape: NodeShape } | { textSize: NodeTextSize };

export const NODE_STYLE_EDITS: readonly NodeStyleEdit[] = [
  ...NODE_SHAPES.map((shape) => ({ shape })),
  ...NODE_TEXT_SIZES.map((textSize) => ({ textSize })),
];

// One pick from each row of the edge editor, then its Straighten and Reset ends buttons. A bend or
// a pinned end is only ever put there by a drag, which the sessions make by an edge's grip and dots.
export const EDGE_STYLE_PATCHES: readonly EdgeStylePatch[] = [
  ...COLOR_CHOICES.map((color) => ({ color })),
  ...LINE_STYLES.map((line) => ({ line })),
  ...ARROWHEADS.map((startHead) => ({ startHead })),
  ...ARROWHEADS.map((endHead) => ({ endHead })),
  { bend: null },
  { startAngle: null, endAngle: null },
];

// One pick from each of the pen's style rows: a colour, a width, and for an arrow its line and the
// head at each end.
export const DRAWING_STYLE_PATCHES: readonly DrawingStylePatch[] = [
  ...COLOR_CHOICES.map((color) => ({ color })),
  ...STROKE_WIDTHS.map((width) => ({ width })),
  ...LINE_STYLES.map((line) => ({ line })),
  ...ARROWHEADS.map((startHead) => ({ startHead })),
  ...ARROWHEADS.map((endHead) => ({ endHead })),
];

// One pick from each row of the region editor.
export const REGION_STYLE_PATCHES: readonly RegionStylePatch[] = [
  ...COLOR_CHOICES.map((color) => ({ color })),
  ...COLOR_CHOICES.map((fillColor) => ({ fillColor })),
  ...REGION_FILL_PATTERNS.map((fill) => ({ fill })),
];

export type SessionAction =
  | { type: 'tool'; tool: Tool }
  | { type: 'click'; target: TargetPick; shift: boolean }
  | { type: 'double-click'; target: TargetPick }
  | { type: 'drag'; from: TargetPick; to: TargetPick; shift: boolean }
  | { type: 'nudge'; from: TargetPick; by: Point; shift: boolean }
  // Pressed, carried away, brought back to where it started, released.
  | { type: 'wiggle'; from: TargetPick; by: Point }
  // Pressed and carried away, then Escape before letting go.
  | { type: 'abandoned-drag'; from: TargetPick; by: Point }
  // Pressed and carried away while another tool rewrites the open file and puts it back, then let go:
  // the files end as they were, but every object the drag began on has been rebuilt.
  | { type: 'drag-through-external-write'; from: TargetPick; by: Point }
  // Clicks something, then drags one of the affordances that selecting it put on screen — the only
  // way to a corner handle or a bend grip that does not wait on an earlier step to select it.
  | { type: 'grab-affordance'; owner: TargetPick; affordance: number; by: Point }
  | { type: 'menu'; target: TargetPick; choice: number }
  | { type: 'rename'; target: TargetPick; name: number }
  | { type: 'describe'; target: TargetPick; text: number }
  | { type: 'rename-region'; region: number; name: number }
  | { type: 'rename-graph'; name: number }
  // Typed into the inline text editor, if a step before opened it, and finished with Ctrl+Enter.
  | { type: 'type-text'; text: number }
  // An image from the system clipboard, pasted with the pointer over a pick.
  | { type: 'paste-image'; at: TargetPick; image: number }
  // A pick from a style row of the node, edge or region editor.
  | { type: 'style-node'; target: TargetPick; edit: number }
  | { type: 'style-edge'; edge: number; edit: number }
  | { type: 'style-region'; region: number; edit: number }
  // A pick from the pen's style rows, which sets the pen and restyles the drawings selected.
  | { type: 'restyle-drawings'; edit: number }
  // Selects an edge and drags one of its end dots to a pick, the node it would join.
  | { type: 'reconnect-edge'; edge: number; end: EdgeEnd; to: TargetPick }
  // Typed into the edge editor's label box.
  | { type: 'relabel-edge'; edge: number; label: number }
  // Another tool rewrites the open file on disk: it relabels an edge, or renames a region or a
  // `graph:` block — the edits that change what a look is filed under.
  | { type: 'outside-edit'; edit: number; target: number }
  // Another tool deletes a .flow other than the one the session opened with — one a step before
  // extracted a subgraph into, which may be unfolded in a frame or open.
  | { type: 'outside-delete'; file: number }
  | { type: 'command'; command: Command }
  // An arrow key pressed several times in quick succession, or held down: one press of each command
  // in turn, with no pause between them. A run moves the selection once.
  | { type: 'nudge-run'; commands: NudgeCommand[] }
  // Words typed into a node's description and, before the typing has been written, something
  // dragged: two edits, each of which has to be a step of its own.
  | { type: 'describe-then-drag'; target: TargetPick; text: number; from: TargetPick; by: Point };

export const NUDGE_COMMANDS: readonly NudgeCommand[] = EDITOR_COMMANDS.filter(isNudgeCommand);
const LONGEST_NUDGE_RUN = 6;

export const STYLE_ACTIONS: ReadonlySet<SessionAction['type']> = new Set<SessionAction['type']>([
  'style-node',
  'style-edge',
  'style-region',
  'restyle-drawings',
]);

// An edge as the files name it: the file declaring it, its source node's id, and its place among
// that node's edges — null for the node's `on_error` edge.
export interface EdgeAddress {
  path: string;
  sourceId: string;
  edgeIndex: number | null;
}

// What an action actually did once its picks were resolved, for rules that judge an outcome
// against what was asked for.
export interface ActionTrace {
  // The pointer's path in world coordinates, press first, for a gesture that ran.
  path: Point[] | null;
  // Where a context menu was opened, and the entry chosen from it.
  menuAt: Point | null;
  menuItem: string | null;
  // The node a text edit went to, and what was typed.
  editedNode: FlowNode | null;
  // The node a pick from its shape or text size row went to.
  restyledNode: FlowNode | null;
  // Where the canvas showed each node of the graph on screen, by id, as a drag was about to be let go.
  nodesAsHeld: ReadonlyMap<string, Rect> | null;
  typed: string | null;
  // The free text the inline text editor was open on when it was typed into.
  textRequest: TextEditRequest | null;
  // The corner or side a grab-affordance step dragged, when the affordance was a resize handle.
  grabbedHandle: ResizeHandle | null;
  // What the press that began a drag or a click landed on, as the view settled it just before
  // pressing.
  pressedKind: PressTargetKind | null;
  // Whether a click landed on a badge, whatever it was aimed at.
  pressedBadge: boolean;
  // What a command or a chosen menu entry warned of before it went ahead; null when it did not stop.
  warning: string | null;
  // Whether a right-click opened a menu.
  menuOpened: boolean | null;
  // Every editor the step opened in the inspector.
  inspected: InspectedEditor[];
  // What a right-click left selected just after it, before any entry of its menu was chosen: the
  // kinds of thing, and how many things. Null when it left the selection as it was.
  selectedByRightClick: { kinds: SelectedKind[]; things: number } | null;
  // The graph a paste was asked into — the one under the pointer as the paste began.
  pastedInto: GraphUnit | null;
  // Where an image was pasted, in the coordinates of the graph it was pasted into.
  pastedImageAt: Point | null;
  // Whether what a style pick was made on then read back as picked; null when nothing was styled.
  styleTook: boolean | null;
  // The edge a relabel went to.
  relabelledEdge: EdgeAddress | null;
  // Whether an edge whose end was dragged is still drawn as it was but for its route; null when no
  // end was dragged, or the edge was not there afterwards.
  lookHeldThroughReconnecting: boolean | null;
  // The file whose region a rename went to.
  renamedRegionIn: string | null;
  // Whether a relabelled edge or a renamed region read as the same look the moment the edit was
  // made, before anything had been given time to settle.
  lookHeldThroughEdit: boolean | null;
  // Whether typing still waiting to be written had been, by the time a press on the canvas could
  // change anything else. Null for a step that typed nothing.
  typingWrittenByPress: boolean | null;
}

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Images as the page prepares them off the clipboard. Only their size matters to where one lands:
// one small, one wider than any viewport, one taller.
export const PASTED_IMAGES: readonly PreparedImage[] = [
  { src: ONE_PIXEL_PNG, width: 120, height: 80 },
  { src: ONE_PIXEL_PNG, width: 1600, height: 300 },
  { src: ONE_PIXEL_PNG, width: 200, height: 1500 },
];

export const MAX_PICK_INDEX = 7;
// Enough to reach every affordance of the busiest selection: a lone node's four corners, four
// sides and four ports.
export const MAX_AFFORDANCE_INDEX = 11;
const MAX_NUDGE = 4;
const MAX_DRAG_OFFSET = 160;
// Far from anything the fixture draws, so a press there lands on bare canvas.
const EMPTY_ORIGIN: Point = { x: -700, y: -600 };
const EMPTY_SPACING = 37;
// Along an edge, well clear of both ends and of the grip at its middle.
const EDGE_LINE_FRACTION = 0.3;

// What another tool does to a file that changes what a look is filed under. Each edits a parsed
// copy of the file and says whether there was anything of its kind to edit. The name it gives is
// one nothing in the file has, so the file stays valid and the edit can be told for what it is.
type OutsideEdit = (doc: FlowDocument, target: number, path: string) => boolean;

const OUTSIDE_EDITS: readonly OutsideEdit[] = [
  function relabelAnEdge(doc, target) {
    const edge = itemAt(allNodes(doc).flatMap((node) => node.edges), target);
    if (!edge) return false;
    edge.label = unusedNameIn(doc, 'relabelled outside');
    return true;
  },
  function renameARegion(doc, target) {
    const block = itemAt(allContextBlocks(doc), target);
    if (!block) return false;
    renameContextBlock(doc, block, unusedNameIn(doc, 'Renamed Outside'));
    return true;
  },
  function renameAGraphBlock(doc, target, path) {
    const block = itemAt(doc.items.flatMap((item) => (item.kind === 'graph' ? [item] : [])), target);
    if (!block) return false;
    renameGraphBlock(doc, block, unusedNameIn(doc, 'Renamed Block'), { path });
    return true;
  },
];

export const targetPick: fc.Arbitrary<TargetPick> = fc.record({
  kind: fc.constantFrom(...TARGET_KINDS),
  index: fc.nat(MAX_PICK_INDEX),
  nudge: fc.record({ x: fc.integer({ min: -MAX_NUDGE, max: MAX_NUDGE }), y: fc.integer({ min: -MAX_NUDGE, max: MAX_NUDGE }) }),
});

const dragOffset: fc.Arbitrary<Point> = fc.record({
  x: fc.integer({ min: -MAX_DRAG_OFFSET, max: MAX_DRAG_OFFSET }),
  y: fc.integer({ min: -MAX_DRAG_OFFSET, max: MAX_DRAG_OFFSET }),
});

export const sessionAction: fc.Arbitrary<SessionAction> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ type: fc.constant('tool' as const), tool: fc.constantFrom(...TOOLS) }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant('click' as const), target: targetPick, shift: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('double-click' as const), target: targetPick }) },
  { weight: 4, arbitrary: fc.record({ type: fc.constant('drag' as const), from: targetPick, to: targetPick, shift: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant('nudge' as const), from: targetPick, by: dragOffset, shift: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('wiggle' as const), from: targetPick, by: dragOffset }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('abandoned-drag' as const), from: targetPick, by: dragOffset }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('drag-through-external-write' as const), from: targetPick, by: dragOffset }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('grab-affordance' as const), owner: targetPick, affordance: fc.nat(MAX_AFFORDANCE_INDEX), by: dragOffset }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('menu' as const), target: targetPick, choice: fc.nat(12) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('rename' as const), target: targetPick, name: fc.nat(TYPED_NAMES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('describe' as const), target: targetPick, text: fc.nat(TYPED_DESCRIPTIONS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('rename-region' as const), region: fc.nat(MAX_PICK_INDEX), name: fc.nat(TYPED_NAMES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('rename-graph' as const), name: fc.nat(TYPED_NAMES.length - 1) }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('type-text' as const), text: fc.nat(TYPED_TEXTS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('paste-image' as const), at: targetPick, image: fc.nat(PASTED_IMAGES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('style-node' as const), target: targetPick, edit: fc.nat(NODE_STYLE_EDITS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('style-edge' as const), edge: fc.nat(MAX_PICK_INDEX), edit: fc.nat(EDGE_STYLE_PATCHES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('style-region' as const), region: fc.nat(MAX_PICK_INDEX), edit: fc.nat(REGION_STYLE_PATCHES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('restyle-drawings' as const), edit: fc.nat(DRAWING_STYLE_PATCHES.length - 1) }) },
  { weight: 2, arbitrary: fc.record({ type: fc.constant('reconnect-edge' as const), edge: fc.nat(MAX_PICK_INDEX), end: fc.constantFrom<EdgeEnd>('start', 'end'), to: targetPick }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('relabel-edge' as const), edge: fc.nat(MAX_PICK_INDEX), label: fc.nat(TYPED_LABELS.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('outside-edit' as const), edit: fc.nat(OUTSIDE_EDITS.length - 1), target: fc.nat(MAX_PICK_INDEX) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('outside-delete' as const), file: fc.nat(MAX_PICK_INDEX) }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant('command' as const), command: fc.constantFrom(...COMMANDS) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('nudge-run' as const), commands: fc.array(fc.constantFrom(...NUDGE_COMMANDS), { minLength: 1, maxLength: LONGEST_NUDGE_RUN }) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant('describe-then-drag' as const), target: targetPick, text: fc.nat(TYPED_DESCRIPTIONS.length - 1), from: targetPick, by: dragOffset }) },
);

// Where a pick lands on the canvas as it stands now, or null when nothing of that kind is there.
export function resolveTarget(editor: HeadlessEditor, pick: TargetPick): Point | null {
  const point = anchorOf(editor, pick);
  return point ? { x: point.x + pick.nudge.x, y: point.y + pick.nudge.y } : null;
}

function anchorOf(editor: HeadlessEditor, pick: TargetPick): Point | null {
  const { view } = editor.core;
  const model = view.model;
  switch (pick.kind) {
    case 'node':
    case 'frame-node': {
      const node = pickedNode(editor, pick);
      if (!node) return null;
      const { x, y, w, h } = view.rect(node);
      return { x: x + w / 2, y: y + h / 2 };
    }
    case 'ghost': {
      const ghost = itemAt(model.ghosts, pick.index);
      return ghost ? { x: ghost.pos.x + ghost.pos.w / 2, y: ghost.pos.y + ghost.pos.h / 2 } : null;
    }
    case 'affordance':
      return itemAt(view.affordances(), pick.index)?.point ?? null;
    case 'badge': {
      const badges = model.nodes.flatMap((node) => nodeBadges(model, node, editor.core.expansions.isOpen(node.id)));
      return itemAt(badges, pick.index);
    }
    case 'region-border':
    case 'region-inside': {
      const context = itemAt(model.contexts, pick.index);
      const rect = context ? regionRectOf(model, context) : null;
      if (!rect) return null;
      if (pick.kind === 'region-inside') return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      return { x: rect.x + rect.w / 3, y: rect.y };
    }
    case 'edge':
    case 'edge-line': {
      const edge = drawnEdgeAt(editor, pick.index);
      if (!edge) return null;
      if (pick.kind === 'edge') return view.edgeAnchor(edge);
      const path = view.edgeGeometryOf(edge)!.path;
      return path[Math.floor((path.length - 1) * EDGE_LINE_FRACTION)];
    }
    case 'stroke': {
      const stroke = itemAt((model.visuals?.drawings() ?? []).filter((drawing): drawing is Stroke => drawing.kind === STROKE_KIND), pick.index);
      return stroke ? stroke.points[Math.floor(stroke.points.length / 2)] : null;
    }
    case 'text': {
      const text = itemAt((model.visuals?.drawings() ?? []).filter((drawing): drawing is TextDrawing => drawing.kind === TEXT_KIND), pick.index);
      return text ? { x: text.box.x + text.box.w / 2, y: text.box.y + text.box.h / 2 } : null;
    }
    case 'image': {
      const image = itemAt((model.visuals?.drawings() ?? []).filter((drawing): drawing is ImageDrawing => drawing.kind === IMAGE_KIND), pick.index);
      return image ? { x: image.box.x + image.box.w / 2, y: image.box.y + image.box.h / 2 } : null;
    }
    case 'arrow': {
      const arrow = itemAt((model.visuals?.drawings() ?? []).filter((drawing): drawing is ArrowDrawing => drawing.kind === ARROW_KIND), pick.index);
      return arrow ? { x: (arrow.points[0].x + arrow.points[1].x) / 2, y: (arrow.points[0].y + arrow.points[1].y) / 2 } : null;
    }

    case 'empty':
      return { x: EMPTY_ORIGIN.x + pick.index * EMPTY_SPACING, y: EMPTY_ORIGIN.y };
    case 'frame-inside':
      return itemAt(frameInteriorPoints(editor), pick.index);
  }
}

// One point per unfolded frame on its empty interior: the subgraph's own surface, which a press
// answers as the frame's host and a paste or a new node lands in. Found by asking the view what is
// there, over a lattice across the frame, rather than by working out where the frame draws.
function frameInteriorPoints(editor: HeadlessEditor): Point[] {
  const { core } = editor;
  const { view } = core;
  const visible = [...view.model.nodes, ...(core.expansions.locus?.keys() ?? [])];
  const unfolded = [...new Set(visible)].filter((node) => core.expansions.isOpen(node.id));
  return unfolded.flatMap((host) => {
    const point = latticeOver(view.rect(host)).find((candidate) => isFrameInterior(editor, host, candidate));
    return point ? [point] : [];
  });
}

const FRAME_LATTICE_STEPS = 7;

function latticeOver({ x, y, w, h }: Rect): Point[] {
  const points: Point[] = [];
  for (let row = 1; row < FRAME_LATTICE_STEPS; row++) {
    for (let column = 1; column < FRAME_LATTICE_STEPS; column++) {
      points.push({ x: x + (w * column) / FRAME_LATTICE_STEPS, y: y + (h * row) / FRAME_LATTICE_STEPS });
    }
  }
  return points;
}

function isFrameInterior(editor: HeadlessEditor, host: FlowNode, point: Point): boolean {
  const { core } = editor;
  const { view } = core;
  if (view.creationTargetAt(point).frameHost !== host || view.pressTargetKindAt(point) !== 'node') return false;
  const embedded = [...(core.expansions.locus?.keys() ?? [])].filter((node) => core.expansions.isEmbedded(node));
  return !embedded.some((node) => rectContains(view.rect(node), point));
}

// A node on screen: one of the graph's own for most picks, one inside an unfolded frame for a
// frame-node pick.
export function pickedNode(editor: HeadlessEditor, pick: TargetPick): FlowNode | null {
  const { core } = editor;
  if (pick.kind === 'frame-node') {
    const embedded = [...(core.expansions.locus?.keys() ?? [])].filter((node) => core.expansions.isEmbedded(node));
    return itemAt(embedded, pick.index);
  }
  return itemAt(core.view.model.nodes.filter((candidate) => candidate.pos), pick.index);
}

// How many separate things are selected, a group of drawings counting as the one thing it is.
function selectedThingCount(editor: HeadlessEditor): number {
  const things = editor.core.view.selected.all().map((item) => {
    if (item.kind !== 'drawing') return item;
    const { model, id } = item.drawing;
    const group = model.visuals?.drawingGroupOf(id) ?? [id];
    return `${model.sourcePath} ${model.sourceScope} ${[...group].sort().join(' ')}`;
  });
  return new Set(things).size;
}

// An edge of the graph on screen that the canvas has drawn.
function drawnEdgeAt(editor: HeadlessEditor, index: number): ModelEdge | null {
  const { view } = editor.core;
  return itemAt(view.model.edges.filter((candidate) => view.edgeGeometryOf(candidate)), index);
}

function addressOfEdge(editor: HeadlessEditor, edge: ModelEdge): EdgeAddress | null {
  if (!edge.from.id) return null;
  return {
    path: editor.core.ownerOf(edge.from).path,
    sourceId: edge.from.id,
    edgeIndex: edge.kind === 'error' ? null : edge.from.edges.indexOf(edge.spec),
  };
}

function itemAt<T>(items: readonly T[], index: number): T | null {
  return items.length === 0 ? null : items[index % items.length];
}

// Whether a drawing is drawn as a pick asked, in every field of the pick its kind has.
function drawingShowsPatch(drawing: CanvasDrawing, patch: DrawingStylePatch): boolean {
  const look = drawing as Partial<DrawingStyle>;
  return drawingStyleFieldsOf(drawing.kind).every((field) => patch[field] === undefined || look[field] === patch[field]);
}

// What dragging an end of an edge leaves alone: everything but its bend and that end's pin.
function lookBesidesRoute(style: EdgeStyle, movedEnd: EdgeEnd): string {
  return JSON.stringify({ ...style, bend: null, [angleFieldOf(movedEnd)]: null });
}

// Whether a look reads as a patch asked: every field the patch names at the value picked, or back
// at its default when the pick cleared it.
function showsPatch<Look extends object>(look: Look, defaults: Look, patch: { [Field in keyof Look]?: Look[Field] | null }): boolean {
  return (Object.keys(patch) as (keyof Look)[]).every((field) => look[field] === (patch[field] ?? defaults[field]));
}

// The menu entries a user could actually pick: not separators, not greyed out.
export function choosableItems(menu: readonly MenuItem[]): { label: string; onSelect: () => void }[] {
  return menu.flatMap((item) => ('onSelect' in item && !item.disabled ? [{ label: item.label, onSelect: item.onSelect }] : []));
}

function emptyTrace(): ActionTrace {
  return {
    path: null,
    menuAt: null,
    menuItem: null,
    editedNode: null,
    restyledNode: null,
    nodesAsHeld: null,
    typed: null,
    textRequest: null,
    grabbedHandle: null,
    pressedKind: null,
    pressedBadge: false,
    warning: null,
    menuOpened: null,
    inspected: [],
    selectedByRightClick: null,
    pastedInto: null,
    pastedImageAt: null,
    styleTook: null,
    relabelledEdge: null,
    lookHeldThroughReconnecting: null,
    renamedRegionIn: null,
    lookHeldThroughEdit: null,
    typingWrittenByPress: null,
  };
}

export async function performAction(editor: HeadlessEditor, action: SessionAction): Promise<ActionTrace> {
  const inspectedBefore = editor.inspected.length;
  const trace = await performTraced(editor, action);
  return { ...trace, inspected: editor.inspected.slice(inspectedBefore) };
}

async function performTraced(editor: HeadlessEditor, action: SessionAction): Promise<ActionTrace> {
  const trace = emptyTrace();
  switch (action.type) {
    case 'tool':
      editor.setTool(action.tool);
      return trace;
    case 'click': {
      const point = resolveTarget(editor, action.target);
      if (!point) return trace;
      trace.path = [point];
      trace.pressedKind = editor.core.view.pressTargetKindAt(point, action.shift);
      trace.pressedBadge = editor.core.view.pressesBadgeAt(point);
      await editor.click(point, { shiftKey: action.shift });
      return trace;
    }
    case 'double-click': {
      const point = resolveTarget(editor, action.target);
      if (!point) return trace;
      trace.path = [point];
      await editor.doubleClick(point);
      return trace;
    }
    case 'drag': {
      const from = resolveTarget(editor, action.from);
      const to = resolveTarget(editor, action.to);
      if (!from || !to) return trace;
      trace.path = pathBetween(from, to);
      trace.pressedKind = editor.core.view.pressTargetKindAt(from, action.shift);
      await editor.drag(trace.path, { shiftKey: action.shift, beforeLettingGo: () => { trace.nodesAsHeld = nodesOnScreen(editor); } });
      return trace;
    }
    case 'nudge': {
      const from = resolveTarget(editor, action.from);
      if (!from) return trace;
      trace.path = pathBetween(from, { x: from.x + action.by.x, y: from.y + action.by.y });
      trace.pressedKind = editor.core.view.pressTargetKindAt(from, action.shift);
      await editor.drag(trace.path, { shiftKey: action.shift, beforeLettingGo: () => { trace.nodesAsHeld = nodesOnScreen(editor); } });
      return trace;
    }
    case 'wiggle': {
      const from = resolveTarget(editor, action.from);
      if (!from) return trace;
      const away = { x: from.x + action.by.x, y: from.y + action.by.y };
      trace.path = [...pathBetween(from, away), ...pathBetween(away, from).slice(1)];
      await editor.drag(trace.path);
      return trace;
    }
    case 'abandoned-drag': {
      const from = resolveTarget(editor, action.from);
      if (!from) return trace;
      const away = { x: from.x + action.by.x, y: from.y + action.by.y };
      trace.path = pathBetween(from, away);
      editor.press(from);
      for (const point of trace.path.slice(1)) editor.moveTo(point);
      editor.core.runCommand('escape');
      editor.moveTo({ x: away.x + action.by.x, y: away.y + action.by.y });
      editor.release(away);
      await editor.settle();
      return trace;
    }
    case 'drag-through-external-write': {
      const from = resolveTarget(editor, action.from);
      const openPath = editor.core.openFlow()?.path;
      const openText = openPath ? editor.workspace.file(openPath) : null;
      if (!from || !openPath || openText == null) return trace;
      trace.path = pathBetween(from, { x: from.x + action.by.x, y: from.y + action.by.y });
      trace.pressedKind = editor.core.view.pressTargetKindAt(from);
      const halfway = Math.floor(trace.path.length / 2);
      editor.press(from);
      for (const point of trace.path.slice(1, halfway + 1)) editor.moveTo(point);
      editor.workspace.writeExternally(openPath, `${openText}\n# rewritten by another tool\n`);
      editor.workspace.writeExternally(openPath, openText);
      for (const point of trace.path.slice(halfway + 1)) editor.moveTo(point);
      editor.release(trace.path[trace.path.length - 1]);
      await editor.settle();
      return trace;
    }
    case 'grab-affordance': {
      const owner = resolveTarget(editor, action.owner);
      if (!owner) return trace;
      await editor.click(owner);
      const from = resolveTarget(editor, { kind: 'affordance', index: action.affordance, nudge: { x: 0, y: 0 } });
      if (!from) return trace;
      trace.grabbedHandle = itemAt(editor.core.view.affordances(), action.affordance)?.handle ?? null;
      trace.path = pathBetween(from, { x: from.x + action.by.x, y: from.y + action.by.y });
      trace.pressedKind = editor.core.view.pressTargetKindAt(from);
      await editor.drag(trace.path);
      return trace;
    }
    case 'menu': {
      const point = resolveTarget(editor, action.target);
      if (!point) return trace;
      const menusBefore = editor.menus.length;
      const { selected } = editor.core.view;
      const selectedBefore = [...selected.all()];
      trace.pressedKind = editor.core.view.pressTargetKindAt(point);
      await editor.rightClick(point);
      const selectionChanged = selected.size !== selectedBefore.length || selectedBefore.some((item) => !selected.has(item));
      if (selectionChanged) trace.selectedByRightClick = { kinds: [...selected.kinds()], things: selectedThingCount(editor) };
      trace.menuOpened = editor.menus.length > menusBefore;
      if (!trace.menuOpened) return trace;
      const choices = choosableItems(editor.menus[editor.menus.length - 1]);
      if (choices.length === 0) return trace;
      const choice = choices[action.choice % choices.length];
      trace.menuAt = point;
      trace.menuItem = choice.label;
      if (choice.label === 'Paste') trace.pastedInto = pasteDestinationAt(editor, point);
      const menusBeforeChoosing = editor.menus.length;
      choice.onSelect();
      await editor.settle();
      await goAheadIfWarned(editor, menusBeforeChoosing, trace);
      return trace;
    }
    case 'rename': {
      const node = pickedNode(editor, action.target);
      if (!node) return trace;
      trace.editedNode = node;
      trace.typed = TYPED_NAMES[action.name];
      editor.core.renameNodeAction(node, trace.typed);
      await editor.settle();
      return trace;
    }
    case 'describe': {
      const node = pickedNode(editor, action.target);
      if (!node) return trace;
      trace.editedNode = node;
      trace.typed = TYPED_DESCRIPTIONS[action.text];
      // The node editor's description box folds line breaks before it writes, as here.
      editor.core.applyDescriptionEdit(node, collapseToSingleLine(trace.typed));
      await editor.settle();
      return trace;
    }
    case 'rename-region': {
      const { view } = editor.core;
      const context = itemAt(view.model.contexts, action.region);
      if (!context) return trace;
      trace.typed = TYPED_NAMES[action.name];
      trace.renamedRegionIn = view.model.sourcePath;
      const region = { block: context.block, doc: view.model.sourceDoc, path: view.model.sourcePath };
      const lookBefore = JSON.stringify(editor.core.regionStyleOf(region));
      editor.core.contextOps.renameRegion(region, trace.typed);
      trace.lookHeldThroughEdit = JSON.stringify(editor.core.regionStyleOf(region)) === lookBefore;
      await editor.settle();
      return trace;
    }
    case 'style-node': {
      const { core } = editor;
      const node = pickedNode(editor, action.target);
      if (!node) return trace;
      trace.restyledNode = node;
      const edit = NODE_STYLE_EDITS[action.edit];
      if ('shape' in edit) core.applyShapeEdit(node, edit.shape);
      else core.applyTextSizeEdit(node, edit.textSize);
      await editor.settle();
      trace.styleTook = 'shape' in edit ? core.shapeOf(node) === edit.shape : core.textSizeOf(node) === edit.textSize;
      return trace;
    }
    case 'style-edge': {
      const { core } = editor;
      const edge = drawnEdgeAt(editor, action.edge);
      if (!edge) return trace;
      const patch = EDGE_STYLE_PATCHES[action.edit];
      core.applyEdgeStyleEdit(edge, patch);
      await editor.settle();
      trace.styleTook = showsPatch(core.edgeStyleOf(edge), defaultEdgeStyle(edge.kind), patch);
      return trace;
    }
    case 'style-region': {
      const { core } = editor;
      const { view } = core;
      const context = itemAt(view.model.contexts, action.region);
      if (!context) return trace;
      const region = { block: context.block, doc: view.model.sourceDoc, path: view.model.sourcePath };
      const patch = REGION_STYLE_PATCHES[action.edit];
      core.applyRegionStyleEdit(region, patch);
      await editor.settle();
      trace.styleTook = showsPatch(core.regionStyleOf(region), defaultRegionStyle(), patch);
      return trace;
    }
    case 'restyle-drawings': {
      const { core } = editor;
      const patch = DRAWING_STYLE_PATCHES[action.edit];
      const restylesSelection = !core.view.drawsOverEverything() && core.view.selected.countOf('drawing') > 0;
      core.pickDrawingStyle(patch);
      await editor.settle();
      const tookOnThePen = showsPatch(core.view.drawStyle, DEFAULT_DRAWING_STYLE, patch);
      const tookOnTheSelection = !restylesSelection || core.selectedCanvasDrawings().every((drawing) => drawingShowsPatch(drawing, patch));
      trace.styleTook = tookOnThePen && tookOnTheSelection;
      return trace;
    }
    case 'reconnect-edge': {
      const { core } = editor;
      const edge = drawnEdgeAt(editor, action.edge);
      if (!edge) return trace;
      core.view.selectEdge(edge);
      const dots = core.view.affordances().filter((affordance) => affordance.kind === 'edge-end-handle');
      const from = dots[action.end === 'start' ? 0 : 1]?.point;
      const to = resolveTarget(editor, action.to);
      if (!from || !to) return trace;
      trace.path = pathBetween(from, to);
      trace.pressedKind = core.view.pressTargetKindAt(from);
      const lookBefore = lookBesidesRoute(core.edgeStyleOf(edge), action.end);
      await editor.drag(trace.path);
      const [dragged] = core.view.selected.edges();
      if (dragged && editor.tool() === 'select') {
        trace.lookHeldThroughReconnecting = lookBesidesRoute(core.edgeStyleOf(dragged), action.end) === lookBefore
          || dragged.to === dragged.from;
      }
      return trace;
    }
    case 'relabel-edge': {
      const edge = drawnEdgeAt(editor, action.edge);
      if (!edge) return trace;
      trace.relabelledEdge = addressOfEdge(editor, edge);
      trace.typed = TYPED_LABELS[action.label];
      const lookBefore = JSON.stringify(editor.core.edgeStyleOf(edge));
      editor.core.applyEdgeLabelEdit(edge, trace.typed);
      trace.lookHeldThroughEdit = JSON.stringify(editor.core.edgeStyleOf(edge)) === lookBefore;
      await editor.settle();
      return trace;
    }
    case 'rename-graph': {
      if (editor.core.openFlow()?.scope) return trace;
      trace.typed = TYPED_NAMES[action.name];
      editor.core.renameGraph(trace.typed);
      await editor.settle();
      return trace;
    }
    case 'type-text': {
      const request = editor.openText();
      if (!request) return trace;
      trace.textRequest = request;
      trace.typed = TYPED_TEXTS[action.text];
      await editor.finishText(trace.typed);
      return trace;
    }
    case 'paste-image': {
      const point = resolveTarget(editor, action.at);
      if (!point) return trace;
      trace.path = [point];
      trace.pastedInto = pasteDestinationAt(editor, point);
      trace.pastedImageAt = editor.core.pasteTargetAt(point)?.point ?? null;
      await editor.pasteImage(PASTED_IMAGES[action.image], point);
      return trace;
    }
    case 'outside-edit': {
      const openPath = editor.core.openFlow()?.path;
      const text = openPath ? editor.workspace.file(openPath) : null;
      if (!openPath || text == null) return trace;
      const doc = parseFlow(text);
      if (!OUTSIDE_EDITS[action.edit](doc, action.target, openPath)) return trace;
      editor.workspace.writeExternally(openPath, serializeFlow(doc));
      await editor.settle();
      return trace;
    }
    case 'outside-delete': {
      const path = itemAt([...editor.workspace.snapshot().keys()].filter((file) => isFlowPath(file) && file !== SESSION_FLOW_PATH), action.file);
      if (!path) return trace;
      editor.workspace.deleteExternally(path);
      await editor.settle();
      return trace;
    }
    case 'nudge-run':
      for (const command of action.commands) editor.core.runCommand(command);
      await editor.settle();
      return trace;
    case 'describe-then-drag': {
      const node = pickedNode(editor, action.target);
      const from = resolveTarget(editor, action.from);
      if (!node || !from) return trace;
      const start = editor.workspace.snapshot();
      const textBefore = editor.core.descriptionOf(node);
      editor.core.applyDescriptionEdit(node, collapseToSingleLine(TYPED_DESCRIPTIONS[action.text]));
      const described = editor.core.descriptionOf(node) !== textBefore;
      trace.pressedKind = editor.core.view.pressTargetKindAt(from);
      editor.press(from);
      const pressed = editor.workspace.snapshot();
      for (const point of pathBetween(from, { x: from.x + action.by.x, y: from.y + action.by.y }).slice(1)) editor.moveTo(point);
      editor.release({ x: from.x + action.by.x, y: from.y + action.by.y });
      await editor.settle();
      trace.typingWrittenByPress = !described || [...pressed].some(([path, text]) => start.get(path) !== text);
      return trace;
    }
    case 'command':
      if (action.command === 'paste') trace.pastedInto = pasteDestinationAt(editor, editor.core.view.pointerOrViewportCenter());
      const menusBeforeCommand = editor.menus.length;
      editor.core.runCommand(action.command);
      await editor.settle();
      await goAheadIfWarned(editor, menusBeforeCommand, trace);
      return trace;
  }
}

function nodesOnScreen(editor: HeadlessEditor): Map<string, Rect> {
  const { model } = editor.core.view;
  return new Map(model.nodes.map((node) => [node.id ?? node.name, { ...displayRectOf(model, node) }]));
}

// A command or a menu entry that would strip something beyond what it names stops to warn, in a
// menu of its own whose first entry goes ahead. The session reads the warning and goes ahead.
async function goAheadIfWarned(editor: HeadlessEditor, menusBefore: number, trace: ActionTrace): Promise<void> {
  if (editor.menus.length === menusBefore) return;
  const [goAhead] = choosableItems(editor.menus[editor.menus.length - 1]);
  if (!goAhead) return;
  trace.warning = goAhead.label;
  goAhead.onSelect();
  await editor.settle();
}

function pasteDestinationAt(editor: HeadlessEditor, world: Point): GraphUnit | null {
  const destination = editor.core.pasteTargetAt(world);
  return destination ? { path: destination.target.owner.path, scope: destination.target.scope } : null;
}

// A drag passes through intermediate points, as a real pointer does, so gestures that only
// commit once they have travelled a little are given the chance to.
export function pathBetween(from: Point, to: Point): Point[] {
  const steps = 4;
  return Array.from({ length: steps + 1 }, (_, step) => ({
    x: from.x + ((to.x - from.x) * step) / steps,
    y: from.y + ((to.y - from.y) * step) / steps,
  }));
}

function unusedNameIn(doc: FlowDocument, stem: string): string {
  const text = serializeFlow(doc);
  for (let count = 1; ; count++) {
    const name = `${stem} ${count}`;
    if (!text.includes(name)) return name;
  }
}

// An edit that is not the editor's own leaves no undo step: a step back or forward through
// history, and another tool's edit to the file.
export function leavesNoUndoStep(action: SessionAction): boolean {
  return isHistoryAction(action) || action.type === 'outside-edit' || action.type === 'outside-delete';
}

export function gesturesIn(action: SessionAction): number {
  return ACTIONS_OF_TWO_EDITS.has(action.type) ? 2 : 1;
}

const ACTIONS_OF_TWO_EDITS: ReadonlySet<SessionAction['type']> = new Set<SessionAction['type']>([
  'double-click',
  'grab-affordance',
  'describe-then-drag',
]);

export function isHistoryAction(action: SessionAction): boolean {
  return action.type === 'command' && (action.command === 'undo' || action.command === 'redo');
}
