// The DOM editors for a node (title, description, shape, behaviour), an edge (label, subgraph
// refinements, colour, data schema) and a region (name, description, references, colour and
// background), which share the docked inspector (inspector.ts), and the inline editors that overlay
// the canvas, which anchor to its geometry and are repositioned after every render. Shapes, colours
// and backgrounds live in the file's canvas layer rather than in the .flow, so they go through
// their own context calls.
// Field changes mutate the document immediately through the context callbacks; external file
// updates refresh unfocused fields only, so in-progress typing is never clobbered.

import {
  getProp,
  setProp,
  quoteValue,
  tidyDescription,
  parseListValue,
  formatListValue,
  type EdgeDataField,
  type FlowNode,
  type Reference,
} from '../shared/flow-format.js';
import type { NodeShape, NodeTextSize } from '../shared/canvas-layer.js';
import * as FlowDoc from './flow-doc.js';
import type { ModelEdge } from './flow-doc.js';
import type { CanvasView, RegionTarget } from './canvas/canvas-view.js';
import { createTitleEditor } from './title-editor.js';
import { createDescriptionEditor } from './description-editor.js';
import { createTextDrawingEditor, type TextEditRequest } from './text-drawing-editor.js';
import { createRegionNameEditor, type RenameRegion } from './region-name-editor.js';
import { createReferenceRows } from './reference-rows.js';
import type { LinkContext } from './reference-link.js';
import {
  createArrowheadPicker,
  createColorSwatches,
  createFillPatternPicker,
  createLineStylePicker,
  createShapePicker,
  createTextSizePicker,
} from './visual-pickers.js';
import { DEFAULT_EDGE_COLORS } from './canvas/default-colors.js';
import type { EdgeStyle, EdgeStylePatch } from '../shared/canvas-edge-style.js';
import type { RegionStyle, RegionStylePatch } from '../shared/canvas-region-style.js';
import { refuseEdgeLabelQuotes, refuseReservedNameCharacters } from './name-input.js';
import { createInspector } from './inspector.js';

export interface EditorContext {
  view: CanvasView;
  regionDescriptionOf(region: RegionTarget): string;
  applyRegionDescriptionEdit(region: RegionTarget, text: string): void;
  regionReferencesOf(region: RegionTarget): Reference[];
  applyRegionReferencesEdit(region: RegionTarget, references: Reference[]): void;
  // A member entry is a way back to the node on canvas, never a way to change the list (R17/R35).
  selectMember(region: RegionTarget, memberName: string): void;
  deleteRegion(region: RegionTarget): void;
  // Every provider this node may read, and whether it arrives from the graph above (R37).
  readableContexts(node: FlowNode): { name: string; inherited: boolean }[];
  findNode(nodeId: string): FlowNode | null;
  // The edge in the current model that `reference`, taken from an earlier build, is (isSameEdge).
  findEdge(reference: ModelEdge): ModelEdge | null;
  renameNode(node: FlowNode, requestedName: string): string;
  applyEdit(node: FlowNode, mutation: () => void): void;
  applyEditNow(node: FlowNode, mutation: () => void): void;
  // Editing `expand` can rename the target block rather than repoint the node, so the shell
  // decides and reports back the value that was actually written.
  applyExpandEdit(node: FlowNode, requestedValue: string): string;
  expandOptions(node: FlowNode): string[];
  // External expand targets store description and references in the target file's preamble.
  descriptionOf(node: FlowNode): string;
  applyDescriptionEdit(node: FlowNode, text: string): void;
  previewDescription(node: FlowNode | null, typed: string | null): void;
  applyDescriptionEditInPlace(node: FlowNode, text: string): void;
  describedFileOf(node: FlowNode): string | null;
  referencesOf(node: FlowNode): Reference[];
  applyReferencesEdit(node: FlowNode, references: Reference[]): void;
  linkContext(): LinkContext;
  ensureExpandTarget(node: FlowNode): Promise<void>;
  ensureInnerTargets(edge: ModelEdge): Promise<void>;
  ensureInnerSources(edge: ModelEdge): Promise<void>;
  openExpand(node: FlowNode): void;
  toggleExpand(node: FlowNode): void;
  deleteNodes(nodes: FlowNode[]): void;
  innerTargetOptions(edge: ModelEdge): string[];
  innerSourceOptions(edge: ModelEdge): string[];
  renameRegion: RenameRegion;
  shapeOf(node: FlowNode): NodeShape;
  applyShapeEdit(node: FlowNode, shape: NodeShape): void;
  textSizeOf(node: FlowNode): NodeTextSize;
  applyTextSizeEdit(node: FlowNode, textSize: NodeTextSize): void;
  edgeStyleOf(edge: ModelEdge): EdgeStyle;
  applyEdgeStyleEdit(edge: ModelEdge, patch: EdgeStylePatch): void;
  applyEdgeLabelEdit(edge: ModelEdge, label: string): void;
  regionStyleOf(region: RegionTarget): RegionStyle;
  applyRegionStyleEdit(region: RegionTarget, patch: RegionStylePatch): void;
  commitText(request: TextEditRequest, text: string): void;
}

export interface Editors {
  openNodeEditor(node: FlowNode, options?: { focusTitle?: boolean }): void;
  openEdgeEditor(edge: ModelEdge, options?: { focusLabel?: boolean }): void;
  openRegionEditor(region: RegionTarget): void;
  openTitleEditor(node: FlowNode): void;
  openDescriptionEditor(node: FlowNode): void;
  openRegionNameEditor(region: RegionTarget, rename?: RenameRegion): void;
  openTextEditor(request: TextEditRequest): void;
  closeAll(): void;
  // The node, edge and region editors, leaving whatever is being typed on the canvas open.
  closeObjectEditors(): void;
  reposition(): void;
  refreshFromDoc(): void;
  editingNode(): FlowNode | null;
}

function elementById<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function createEditors(context: EditorContext): Editors {
  const elements = {
    title: elementById<HTMLInputElement>('ne-title'),
    description: elementById<HTMLTextAreaElement>('ne-description'),
    descriptionNote: elementById<HTMLParagraphElement>('ne-description-note'),
    expand: elementById<HTMLInputElement>('ne-expand'),
    onError: elementById<HTMLInputElement>('ne-on-error'),
    updates: elementById<HTMLInputElement>('ne-updates'),
    entrypoint: elementById<HTMLInputElement>('ne-entrypoint'),
    expandOptions: elementById<HTMLDataListElement>('ne-expand-options'),
    referenceRows: elementById<HTMLDivElement>('ne-reference-rows'),
    addReference: elementById<HTMLButtonElement>('ne-add-reference'),
    openExpand: elementById<HTMLButtonElement>('ne-open-expand'),
    inlineExpand: elementById<HTMLButtonElement>('ne-inline-expand'),
    deleteNode: elementById<HTMLButtonElement>('ne-delete'),
    updatesOptions: elementById<HTMLDataListElement>('ne-updates-options'),
    updatesError: elementById<HTMLParagraphElement>('ne-updates-error'),
    nodeContexts: elementById<HTMLParagraphElement>('ne-contexts'),
    regionName: elementById<HTMLInputElement>('re-name'),
    regionNameError: elementById<HTMLParagraphElement>('re-name-error'),
    regionDescription: elementById<HTMLTextAreaElement>('re-description'),
    regionReferenceRows: elementById<HTMLDivElement>('re-reference-rows'),
    regionAddReference: elementById<HTMLButtonElement>('re-add-reference'),
    regionMembers: elementById<HTMLUListElement>('re-member-list'),
    regionDelete: elementById<HTMLButtonElement>('re-delete'),
    regionColorChoices: elementById<HTMLDivElement>('re-color'),
    regionFillColorChoices: elementById<HTMLDivElement>('re-fill-color'),
    regionFillChoices: elementById<HTMLDivElement>('re-fill'),
    edgeLabel: elementById<HTMLInputElement>('ee-label'),
    edgeInnerSource: elementById<HTMLSelectElement>('ee-inner-source'),
    edgeInnerTarget: elementById<HTMLSelectElement>('ee-inner-target'),
    edgeData: elementById<HTMLDivElement>('ee-data'),
    edgeDataRows: elementById<HTMLDivElement>('ee-data-rows'),
    addDataField: elementById<HTMLButtonElement>('ee-add-field'),
    deleteEdge: elementById<HTMLButtonElement>('ee-delete'),
    shapeChoices: elementById<HTMLDivElement>('ne-shape'),
    textSizeChoices: elementById<HTMLDivElement>('ne-text-size'),
    colorChoices: elementById<HTMLDivElement>('ee-color'),
    lineChoices: elementById<HTMLDivElement>('ee-line'),
    startHeadChoices: elementById<HTMLDivElement>('ee-start-head'),
    endHeadChoices: elementById<HTMLDivElement>('ee-end-head'),
    straighten: elementById<HTMLButtonElement>('ee-straighten'),
    resetEnds: elementById<HTMLButtonElement>('ee-reset-ends'),
  };

  const inspector = createInspector({ view: context.view, close: closeAll });
  refuseReservedNameCharacters(elements.title);
  refuseReservedNameCharacters(elements.regionName);
  refuseEdgeLabelQuotes(elements.edgeLabel);
  const titleEditor = createTitleEditor(context);
  const descriptionEditor = createDescriptionEditor(context);
  const regionNameEditor = createRegionNameEditor(context);
  const textEditor = createTextDrawingEditor(context);

  const referenceRows = createReferenceRows({
    rows: elements.referenceRows,
    addButton: elements.addReference,
    linkContext: () => context.linkContext(),
    commit: (references) => {
      const node = editingNode();
      if (node) context.applyReferencesEdit(node, references);
    },
  });

  const regionReferenceRows = createReferenceRows({
    rows: elements.regionReferenceRows,
    addButton: elements.regionAddReference,
    linkContext: () => context.linkContext(),
    commit: (references) => {
      if (editingRegion) context.applyRegionReferencesEdit(editingRegion, references);
    },
  });

  const shapePicker = createShapePicker(elements.shapeChoices, (shape) => {
    const node = editingNode();
    if (!node) return;
    context.applyShapeEdit(node, shape);
    shapePicker.fill(context.shapeOf(node));
  });

  const textSizePicker = createTextSizePicker(elements.textSizeChoices, (textSize) => {
    const node = editingNode();
    if (!node) return;
    context.applyTextSizeEdit(node, textSize);
    textSizePicker.fill(context.textSizeOf(node));
  });

  const colorSwatches = createColorSwatches(elements.colorChoices, (color) => applyEdgeStyle({ color }));
  const lineStylePicker = createLineStylePicker(elements.lineChoices, (line) => applyEdgeStyle({ line }));
  const startHeadPicker = createArrowheadPicker(elements.startHeadChoices, 'start', (startHead) => applyEdgeStyle({ startHead }));
  const endHeadPicker = createArrowheadPicker(elements.endHeadChoices, 'end', (endHead) => applyEdgeStyle({ endHead }));
  elements.straighten.addEventListener('click', () => applyEdgeStyle({ bend: null }));
  elements.resetEnds.addEventListener('click', () => applyEdgeStyle({ startAngle: null, endAngle: null }));

  function applyEdgeStyle(patch: EdgeStylePatch): void {
    const edge = editingEdge();
    if (!edge) return;
    context.applyEdgeStyleEdit(edge, patch);
    fillEdgeStyle(edge);
  }

  function fillEdgeStyle(edge: ModelEdge): void {
    const style = context.edgeStyleOf(edge);
    colorSwatches.showDefaultAs(DEFAULT_EDGE_COLORS[edge.kind]);
    colorSwatches.fill(style.color);
    lineStylePicker.fill(style.line);
    startHeadPicker.fill(style.startHead);
    endHeadPicker.fill(style.endHead);
    elements.straighten.classList.toggle('hidden', style.bend == null);
    elements.resetEnds.classList.toggle('hidden', style.startAngle == null && style.endAngle == null);
  }

  const regionColorSwatches = createColorSwatches(elements.regionColorChoices, (color) => applyRegionStyle({ color }));
  const regionFillColorSwatches = createColorSwatches(
    elements.regionFillColorChoices,
    (fillColor) => applyRegionStyle({ fillColor }),
    'Same as the region colour',
  );
  const regionFillPicker = createFillPatternPicker(elements.regionFillChoices, (fill) => applyRegionStyle({ fill }));

  function applyRegionStyle(patch: RegionStylePatch): void {
    if (!editingRegion) return;
    context.applyRegionStyleEdit(editingRegion, patch);
    fillRegionStyle(editingRegion);
  }

  function fillRegionStyle(region: RegionTarget): void {
    const style = context.regionStyleOf(region);
    regionColorSwatches.fill(style.color);
    regionFillColorSwatches.fill(style.fillColor);
    regionFillPicker.fill(style.fill);
  }

  let editingNodeId: string | null = null;
  let editingEdgeReference: ModelEdge | null = null;
  // Held as the target it was opened with rather than by name: the block object survives the
  // renders that replace the model, and a rename keeps editing the same block.
  let editingRegion: RegionTarget | null = null;

  function editingNode(): FlowNode | null {
    return editingNodeId ? context.findNode(editingNodeId) : null;
  }

  function editingEdge(): ModelEdge | null {
    return editingEdgeReference ? context.findEdge(editingEdgeReference) : null;
  }

  function closeInlineEditors(): void {
    titleEditor.close();
    descriptionEditor.close();
    textEditor.close();
    regionNameEditor.close();
  }

  function closeObjectEditors(): void {
    closeNodeEditor();
    closeEdgeEditor();
    closeRegionEditor();
  }

  function openTitleEditor(node: FlowNode): void {
    closeAll();
    titleEditor.open(node);
  }

  function openDescriptionEditor(node: FlowNode): void {
    closeAll();
    descriptionEditor.open(node);
  }

  function openRegionNameEditor(region: RegionTarget, rename?: RenameRegion): void {
    closeObjectEditors();
    titleEditor.close();
    descriptionEditor.close();
    textEditor.close();
    regionNameEditor.open(region, rename);
  }

  function openNodeEditor(node: FlowNode, { focusTitle = false }: { focusTitle?: boolean } = {}): void {
    closeInlineEditors();
    if (editingNodeId !== node.id) {
      closeObjectEditors();
      editingNodeId = node.id;
      elements.referenceRows.replaceChildren();
    }
    fillNodeFields(node);
    inspector.show('node', node.id, context.view.rect(node));
    void context.ensureExpandTarget(node).then(() => {
      if (editingNodeId === node.id) fillNodeFields(node);
    });
    if (focusTitle) {
      elements.title.focus();
      elements.title.select();
    }
  }

  function fillNodeFields(node: FlowNode): void {
    setUnlessFocused(elements.title, node.name);
    setUnlessFocused(elements.description, context.descriptionOf(node));
    fillDescriptionNote(context.describedFileOf(node));
    setUnlessFocused(elements.expand, getProp(node, 'expand') ?? '');
    fillExpandOptions(node);
    setUnlessFocused(elements.onError, getProp(node, 'on_error') ?? '');
    setUnlessFocused(elements.updates, parseListValue(getProp(node, 'updates')).join(', '));
    fillReadableContexts(node);
    elements.entrypoint.checked = getProp(node, 'entrypoint') === 'true';
    shapePicker.fill(context.shapeOf(node));
    textSizePicker.fill(context.textSizeOf(node));
    referenceRows.fill(context.referencesOf(node));
    const lacksExpand = !getProp(node, 'expand');
    elements.openExpand.classList.toggle('hidden', lacksExpand);
    elements.inlineExpand.classList.toggle('hidden', lacksExpand);
  }

  function fillDescriptionNote(describedFile: string | null): void {
    elements.descriptionNote.textContent = describedFile == null
      ? ''
      : `This is ${describedFile}'s own description. Editing it, or the references below, changes that file.`;
    elements.descriptionNote.classList.toggle('hidden', describedFile == null);
  }

  // Read access is implicit and not editable here: the regions listing this node, plus whatever
  // the file inherits (R37). An inherited provider is marked, since a member carrying `expand`
  // passes what it reads into its own expansion (R39).
  function fillReadableContexts(node: FlowNode): void {
    const readable = context.readableContexts(node);
    const named = readable.map((entry) => (entry.inherited ? `${entry.name} (from the graph above)` : entry.name));
    const passesDown = readable.length > 0 && getProp(node, 'expand') != null;
    elements.nodeContexts.textContent = readable.length === 0
      ? 'Not in any region.'
      : `Can use what these regions share: ${named.join(', ')}.${passesDown ? ' So can the subgraph inside it.' : ''}`;
    elements.updatesOptions.replaceChildren(...readable.map((entry) => {
      const option = document.createElement('option');
      option.value = entry.name;
      return option;
    }));
    reportUnreadableUpdates(node, readable.map((entry) => entry.name));
  }

  // A node may only update what it can read (spec §8.6). A value already in the file that names
  // something else is shown as the error it is, and the fix is membership — never widened here.
  function reportUnreadableUpdates(node: FlowNode, readableNames: string[]): void {
    const unreadable = parseListValue(getProp(node, 'updates')).filter((name) => !readableNames.includes(name));
    showUpdatesError(unreadable.length === 0 ? null : outsideRegionsMessage(node, unreadable));
  }

  function outsideRegionsMessage(node: FlowNode, regionNames: string[]): string {
    return `"${node.name}" is not in ${regionNames.join(', ')}. Drag it into that region first.`;
  }

  function showUpdatesError(message: string | null): void {
    elements.updatesError.textContent = message ?? '';
    elements.updatesError.classList.toggle('hidden', message == null);
  }

  function setUnlessFocused(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    if (document.activeElement !== field) field.value = value;
  }

  // Offering the file's `graph:` blocks is what separates the two intents behind an edit to
  // this field: picking a listed name repoints the node, typing an unlisted one renames.
  function fillExpandOptions(node: FlowNode): void {
    elements.expandOptions.replaceChildren(
      ...context.expandOptions(node).map((blockName) => {
        const option = document.createElement('option');
        option.value = blockName;
        return option;
      }),
    );
  }

  // `pos` is not a field at all — an area is what the user drew, not a number to type (R36).
  function openRegionEditor(region: RegionTarget): void {
    closeInlineEditors();
    if (editingRegion?.block !== region.block) {
      closeObjectEditors();
      editingRegion = region;
      showRegionNameError(null);
      elements.regionReferenceRows.replaceChildren();
    }
    fillRegionFields(region);
    inspector.show('region', region.block, context.view.regionRectOfBlock(region.block));
  }

  // A refused name stays in the field beside the reason until it is typed over.
  function commitRegionName(): void {
    const region = editingRegion;
    if (!region) return;
    const refusal = elements.regionName.value === region.block.name
      ? null
      : context.renameRegion(region, elements.regionName.value);
    showRegionNameError(refusal?.rejected ?? null);
    if (!refusal) elements.regionName.value = region.block.name;
  }

  let regionNameIsRefused = false;

  function showRegionNameError(reason: string | null): void {
    regionNameIsRefused = reason != null;
    elements.regionNameError.textContent = reason ?? '';
    elements.regionNameError.classList.toggle('hidden', reason == null);
  }

  function fillRegionFields(region: RegionTarget): void {
    if (!regionNameIsRefused) setUnlessFocused(elements.regionName, region.block.name);
    setUnlessFocused(elements.regionDescription, context.regionDescriptionOf(region));
    regionReferenceRows.fill(context.regionReferencesOf(region));
    fillRegionMembers(region);
    fillRegionStyle(region);
  }

  // A member naming a node that is not in the file is shown as the dangling entry it is rather
  // than hidden: the file says the provider reaches it, and only the file can say otherwise.
  function fillRegionMembers(region: RegionTarget): void {
    elements.regionMembers.replaceChildren(...region.block.members.map((memberName) => {
      const entry = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = memberName;
      const exists = FlowDoc.nodesIn(region.doc.items).some((node) => node.name === memberName);
      if (exists) button.addEventListener('click', () => context.selectMember(region, memberName));
      else {
        button.classList.add('missing');
        button.title = 'There is no node of this name in this file';
      }
      entry.appendChild(button);
      return entry;
    }));
    if (region.block.members.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'field-note';
      empty.textContent = 'No nodes yet.';
      elements.regionMembers.appendChild(empty);
    }
  }

  function closeRegionEditor(): void {
    if (!editingRegion) return;
    commitRegionName();
    editingRegion = null;
    inspector.hide();
  }

  function openEdgeEditor(edge: ModelEdge, { focusLabel = false }: { focusLabel?: boolean } = {}): void {
    closeInlineEditors();
    if (!editingEdgeReference || !FlowDoc.isSameEdge(editingEdgeReference, edge)) {
      closeObjectEditors();
      editingEdgeReference = edge;
      elements.edgeDataRows.replaceChildren();
    }
    fillEdgeFields(edge);
    inspector.show('edge', FlowDoc.edgeIdentityOf(edge), context.view.edgeBounds(edge));
    if (focusLabel) {
      elements.edgeLabel.focus();
      elements.edgeLabel.select();
    }
    void Promise.all([context.ensureInnerTargets(edge), context.ensureInnerSources(edge)]).then(() => {
      if (editingEdgeReference && FlowDoc.isSameEdge(editingEdgeReference, edge)) fillRefinementSelects(edge);
    });
  }

  function fillEdgeFields(edge: ModelEdge): void {
    setUnlessFocused(elements.edgeLabel, edge.spec.label ?? '');
    fillRefinementSelects(edge);
    fillEdgeStyle(edge);
    fillDataFields(edge);
  }

  function fillRefinementSelects(edge: ModelEdge): void {
    fillRefinementSelect(
      elements.edgeInnerSource,
      edge.kind === 'flow' ? context.innerSourceOptions(edge) : [],
      edge.spec.innerSource,
      'Leaves the subgraph where it ends',
    );
    fillRefinementSelect(
      elements.edgeInnerTarget,
      edge.kind === 'flow' ? context.innerTargetOptions(edge) : [],
      edge.spec.innerTarget,
      'Enters the subgraph where it starts',
    );
  }

  function fillRefinementSelect(
    select: HTMLSelectElement,
    options: string[],
    current: string | null,
    blankLabel: string,
  ): void {
    select.replaceChildren();
    if (options.length === 0 && !current) {
      select.classList.add('hidden');
      return;
    }
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = blankLabel;
    select.append(blank);
    const names = current && !options.includes(current) ? [...options, current] : options;
    for (const name of names) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      select.append(option);
    }
    select.value = current ?? '';
    select.classList.remove('hidden');
  }

  function fillDataFields(edge: ModelEdge): void {
    const supportsData = FlowDoc.edgeSupportsData(edge);
    elements.edgeData.classList.toggle('hidden', !supportsData);
    if (!supportsData) return;
    // Rebuilding discards rows the user is still filling in (a blank row, a key typed but
    // not yet committed), so only reload when the document itself diverged from the rows.
    if (dataFieldsSignature(readDataFieldRows()) === dataFieldsSignature(edge.spec.data ?? [])) return;
    elements.edgeDataRows.replaceChildren(
      ...(edge.spec.data ?? []).map((field) => createDataFieldRow(field)),
    );
  }

  function createDataFieldRow(field: EdgeDataField): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'data-row';
    const key = createDataFieldInput('name', field.key);
    const type = createDataFieldInput('type', field.type);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'row-remove';
    remove.title = 'Remove field';
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      row.remove();
      commitDataFields();
    });
    row.append(key, type, remove);
    return row;
  }

  function createDataFieldInput(placeholder: string, value: string): HTMLInputElement {
    const input = document.createElement('input');
    input.placeholder = placeholder;
    input.value = value;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.addEventListener('change', commitDataFields);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.blur();
    });
    return input;
  }

  function readDataFieldRows(): EdgeDataField[] {
    return [...elements.edgeDataRows.querySelectorAll('.data-row')].map((row) => {
      const inputs = row.querySelectorAll('input');
      return { key: inputs[0].value, type: inputs[1].value };
    });
  }

  function commitDataFields(): void {
    const edge = editingEdge();
    if (!edge || !FlowDoc.edgeSupportsData(edge)) return;
    context.applyEdit(edge.from, () => FlowDoc.setEdgeData(edge, readDataFieldRows()));
  }

  function dataFieldsSignature(fields: EdgeDataField[]): string {
    return FlowDoc.normalizeEdgeDataFields(fields).map((field) => `${field.key}: ${field.type}`).join('\n');
  }

  function commitPendingDataFields(edge: ModelEdge): void {
    if (!FlowDoc.edgeSupportsData(edge)) return;
    const edited = dataFieldsSignature(readDataFieldRows());
    if (edited === dataFieldsSignature(edge.spec.data ?? [])) return;
    commitDataFields();
  }

  // Closing must flush fields that commit on 'change': a click on the canvas closes the
  // editor before the browser fires blur/change, which would silently drop the edit.
  function closeNodeEditor(): void {
    commitPendingNodeFields();
    editingNodeId = null;
    inspector.hide();
  }

  function commitPendingNodeFields(): void {
    const node = editingNode();
    if (!node) return;
    const titleChanged = Boolean(elements.title.value.trim()) && elements.title.value !== node.name;
    // Read before the title commit: renaming the node can rename the `graph:` block it mirrors,
    // and an untouched expand field still showing the old block name must not be written back.
    const expandBefore = getProp(node, 'expand') ?? '';
    const requestedExpand = elements.expand.value.trim();
    const onErrorChanged = elements.onError.value.trim() !== (getProp(node, 'on_error') ?? '');
    const updatesEntries = elements.updates.value.split(',').map((entry) => entry.trim()).filter(Boolean);
    const updatesChanged = updatesEntries.join(', ') !== parseListValue(getProp(node, 'updates')).join(', ');
    if (titleChanged) {
      elements.title.value = context.renameNode(node, elements.title.value);
    }
    referenceRows.commitPending(context.referencesOf(node));
    if (requestedExpand !== expandBefore) {
      elements.expand.value = context.applyExpandEdit(node, requestedExpand);
    }
    if (!onErrorChanged && !updatesChanged) return;
    context.applyEdit(node, () => {
      if (onErrorChanged) setProp(node, 'on_error', FlowDoc.errorHandlerValueOf(elements.onError.value));
      if (updatesChanged) setProp(node, 'updates', updatesEntries.length ? formatListValue(updatesEntries) : null);
    });
  }

  function closeEdgeEditor(): void {
    if (!editingEdgeReference) return;
    const edge = editingEdge();
    if (edge && (elements.edgeLabel.value.trim() || null) !== (edge.spec.label ?? null)) {
      context.applyEdgeLabelEdit(edge, elements.edgeLabel.value);
    }
    if (edge) commitPendingDataFields(edge);
    editingEdgeReference = null;
    inspector.hide();
  }

  function openTextEditor(request: TextEditRequest): void {
    closeAll();
    textEditor.open(request);
  }

  // A canvas click closes every editor in pointerdown, before the browser fires blur — so the
  // inline editors must commit here or the blur that would have committed never runs.
  function closeAll(): void {
    closeInlineEditors();
    closeObjectEditors();
  }

  function reposition(): void {
    titleEditor.reposition();
    descriptionEditor.reposition();
    textEditor.reposition();
    regionNameEditor.reposition();
    if (editingRegion && !context.view.regionRectOfBlock(editingRegion.block)) abandonGoneRegion();
  }

  // The region left the canvas while it was being edited, so nothing typed has anywhere to go.
  function abandonGoneRegion(): void {
    editingRegion = null;
    inspector.hide();
  }

  function refreshFromDoc(): void {
    titleEditor.refreshFromDoc();
    descriptionEditor.refreshFromDoc();
    regionNameEditor.refreshFromDoc();
    textEditor.refreshFromDoc();
    if (editingRegion) fillRegionFields(editingRegion);
    const node = editingNode();
    if (editingNodeId && !node) {
      closeNodeEditor();
    } else if (node) {
      fillNodeFields(node);
    }
    const edge = editingEdge();
    if (editingEdgeReference && !edge) {
      closeEdgeEditor();
    } else if (edge) {
      fillEdgeFields(edge);
    }
    reposition();
  }

  function applyToNode(mutate: (node: FlowNode) => void): void {
    const node = editingNode();
    if (!node) return;
    context.applyEdit(node, () => mutate(node));
  }

  elements.title.addEventListener('change', () => {
    const node = editingNode();
    if (!node) return;
    elements.title.value = context.renameNode(node, elements.title.value);
  });
  elements.title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') elements.description.focus();
  });

  elements.description.addEventListener('input', () => {
    const node = editingNode();
    if (!node) return;
    context.applyDescriptionEdit(node, tidyDescription(elements.description.value));
  });

  elements.expand.addEventListener('change', () => {
    const node = editingNode();
    if (!node) return;
    elements.expand.value = context.applyExpandEdit(node, elements.expand.value);
    // An edit inside an external frame document does not run the open file's refresh, so the
    // buttons that depend on the node having an expansion are reconciled here.
    fillNodeFields(node);
  });

  elements.onError.addEventListener('change', () => {
    const value = FlowDoc.errorHandlerValueOf(elements.onError.value);
    elements.onError.value = value ?? '';
    applyToNode((node) => setProp(node, 'on_error', value));
  });

  // Typing a provider the node cannot read would be a claim the file cannot back, and membership
  // is the only thing that grants access — so the entry is refused and the fix is named (R38).
  elements.updates.addEventListener('change', () => {
    const node = editingNode();
    if (!node) return;
    const readableNames = context.readableContexts(node).map((entry) => entry.name);
    const entries = elements.updates.value.split(',').map((entry) => entry.trim()).filter(Boolean);
    const kept = entries.filter((name) => readableNames.includes(name));
    const refused = entries.filter((name) => !readableNames.includes(name));
    context.applyEdit(node, () => setProp(node, 'updates', kept.length ? formatListValue(kept) : null));
    elements.updates.value = kept.join(', ');
    showUpdatesError(refused.length === 0 ? null : outsideRegionsMessage(node, refused));
  });

  elements.entrypoint.addEventListener('change', () => {
    applyToNode((node) => setProp(node, 'entrypoint', elements.entrypoint.checked ? 'true' : null));
  });

  elements.openExpand.addEventListener('click', () => {
    const node = editingNode();
    if (node) context.openExpand(node);
  });

  elements.inlineExpand.addEventListener('click', () => {
    const node = editingNode();
    if (node) context.toggleExpand(node);
  });

  elements.deleteNode.addEventListener('click', () => {
    const node = editingNode();
    if (!node) return;
    closeNodeEditor();
    context.deleteNodes([node]);
  });

  function commitEdgeLabel(): void {
    const edge = editingEdge();
    if (!edge) return;
    context.applyEdgeLabelEdit(edge, elements.edgeLabel.value);
  }

  elements.edgeLabel.addEventListener('change', commitEdgeLabel);
  elements.edgeLabel.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      commitEdgeLabel();
      closeEdgeEditor();
    }
  });

  elements.edgeInnerTarget.addEventListener('change', () => {
    const edge = editingEdge();
    if (!edge) return;
    const value = elements.edgeInnerTarget.value || null;
    context.applyEdit(edge.from, () => FlowDoc.setEdgeInnerTarget(edge, value));
  });

  elements.edgeInnerSource.addEventListener('change', () => {
    const edge = editingEdge();
    if (!edge) return;
    const value = elements.edgeInnerSource.value || null;
    context.applyEdit(edge.from, () => FlowDoc.setEdgeInnerSource(edge, value));
  });

  elements.addDataField.addEventListener('click', () => {
    const row = createDataFieldRow({ key: '', type: '' });
    elements.edgeDataRows.append(row);
    row.querySelector('input')?.focus();
  });

  elements.deleteEdge.addEventListener('click', () => {
    const edge = editingEdge();
    if (!edge) return;
    closeEdgeEditor();
    context.applyEditNow(edge.from, () => FlowDoc.deleteEdge(edge));
  });

  elements.regionName.addEventListener('change', commitRegionName);
  elements.regionName.addEventListener('input', () => showRegionNameError(null));
  elements.regionName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') commitRegionName();
  });

  elements.regionDescription.addEventListener('input', () => {
    if (editingRegion) {
      context.applyRegionDescriptionEdit(editingRegion, tidyDescription(elements.regionDescription.value));
    }
  });

  elements.regionDelete.addEventListener('click', () => {
    const region = editingRegion;
    if (!region) return;
    closeRegionEditor();
    context.deleteRegion(region);
  });

  return {
    openNodeEditor,
    openEdgeEditor,
    openRegionEditor,
    openTitleEditor,
    openDescriptionEditor,
    openRegionNameEditor,
    openTextEditor,
    closeAll,
    closeObjectEditors,
    reposition,
    refreshFromDoc,
    editingNode,
  };
}
