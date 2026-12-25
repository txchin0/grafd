// App shell: the page around the canvas — the sidebar's file tree, the breadcrumb, the graph
// panel, the floating editors, menus and modals, the toolbar, preferences and keyboard
// shortcuts — wired to the editor core (editor-core.ts), which owns the open flow, the
// workspace and every edit. Nothing here edits a document; it renders what the core reports
// and hands the user's choices back to it.
//
// Files live in the active workspace (workspace.ts): the Grafd server when one is answering
// (self-hosted mode), browser storage when the app is statically hosted (serverless mode),
// or a local folder opened through the File System Access API in either mode. UI state —
// entrypoint, active flow, per-flow cameras — persists to the workspace's
// grafd.manifest.json.

import { quoteDescription, readDescription } from '../shared/flow-format.js';
import * as FlowDoc from './flow-doc.js';
import type { DrawStyle, Tool } from './canvas/canvas-view.js';
import type { Point } from './geometry.js';
import type { DrawingStylePatch } from '../shared/canvas-drawings.js';
import { createArrowheadPicker, createColorSwatches, createLineStylePicker, createStrokeWidthPicker } from './visual-pickers.js';
import { defaultColorShown, styleFieldsOffered, styleShown } from './draw-style-panel.js';
import { createContextMenu, type MenuItem } from './context-menu.js';
import { createModal, type Modal } from './modal.js';
import { finishesMultilineText, isTextField } from './text-field-keys.js';
import { createPreferencesDialog } from './preferences-dialog.js';
import { applyCanvasFont } from './canvas-font.js';
import { loadPreferences, savePreferences, type Preferences } from './preferences.js';
import type { LinkContext } from './reference-link.js';
import { applyTheme, type CanvasColorField } from './theme.js';
import type { TrailEntry } from './canvas/dive-navigation.js';
import { createEditors, type Editors } from './editors.js';
import type { Workspace } from './workspace.js';
import { ServerWorkspace, serverIsAvailable } from './workspace-server.js';
import { BrowserWorkspace } from './workspace-browser.js';
import { FolderWorkspace, folderPickingIsSupported, pickWorkspaceFolder } from './workspace-folder.js';
import { exportWorkspaceAsZip } from './export.js';
import { safeFileStem } from './download.js';
import { createScreenshotDialog } from './screenshot.js';
import { createSidebarFiles } from './sidebar-files.js';
import { createGraphPanel } from './graph-panel.js';
import { createNoticeBar } from './notice-bar.js';
import { showConnection } from './connection-status.js';
import { createFlowAddress } from './flow-address.js';
import { getBlockProp, setBlockProp } from './context/index.js';
import { createEditorCore } from './editor-core.js';
import { CLIPBOARD_EVENT_COMMANDS, COMMANDS_LEFT_TO_CONTROLS, commandForKey } from './editor-commands.js';
import { imageFileOf, preparePastedImage } from './pasted-image.js';

let currentPreferences: Preferences = loadPreferences();
applyTheme(currentPreferences.theme);
let defaultWorkspaceKind: 'server' | 'browser' = 'browser';

function elementById<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const elements = {
  fileList: elementById<HTMLUListElement>('file-list'),
  newFileButton: elementById<HTMLButtonElement>('new-file-button'),
  newFileInput: elementById<HTMLInputElement>('new-file-input'),
  newFileError: elementById<HTMLParagraphElement>('new-file-error'),
  breadcrumb: elementById<HTMLElement>('breadcrumb'),
  emptyState: elementById<HTMLDivElement>('empty-state'),
  emptyStateHint: elementById<HTMLParagraphElement>('empty-state-hint'),
  connectionDot: elementById<HTMLSpanElement>('connection-dot'),
  connectionBanner: elementById<HTMLDivElement>('connection-banner'),
  noticeBar: elementById<HTMLDivElement>('notice-bar'),
  workspaceName: elementById<HTMLSpanElement>('workspace-name'),
  workspaceMenuButton: elementById<HTMLButtonElement>('workspace-menu-button'),
  sidebarToggle: elementById<HTMLButtonElement>('sidebar-toggle'),
  sidebarReveal: elementById<HTMLButtonElement>('sidebar-reveal'),
  helpToggle: elementById<HTMLButtonElement>('help-toggle'),
  helpClose: elementById<HTMLButtonElement>('help-close'),
  emptyGraphHint: elementById<HTMLDivElement>('empty-graph-hint'),
  toolSelectButton: elementById<HTMLButtonElement>('tool-select-button'),
  toolNodeButton: elementById<HTMLButtonElement>('tool-node-button'),
  toolContextButton: elementById<HTMLButtonElement>('tool-context-button'),
  toolDrawButton: elementById<HTMLButtonElement>('tool-draw-button'),
  toolTextButton: elementById<HTMLButtonElement>('tool-text-button'),
  toolArrowButton: elementById<HTMLButtonElement>('tool-arrow-button'),
  drawStyle: elementById<HTMLDivElement>('draw-style'),
  drawColor: elementById<HTMLDivElement>('draw-color'),
  drawWidth: elementById<HTMLDivElement>('draw-width'),
  drawArrowStyle: elementById<HTMLDivElement>('draw-arrow-style'),
  drawLine: elementById<HTMLDivElement>('draw-line'),
  drawStartHead: elementById<HTMLDivElement>('draw-start-head'),
  drawEndHead: elementById<HTMLDivElement>('draw-end-head'),
  zoomIn: elementById<HTMLButtonElement>('zoom-in-button'),
  zoomOut: elementById<HTMLButtonElement>('zoom-out-button'),
  zoomLevel: elementById<HTMLButtonElement>('zoom-level-button'),
  zoomFit: elementById<HTMLButtonElement>('zoom-fit-button'),
  graphPanel: elementById<HTMLDivElement>('graph-panel'),
  graphToggle: elementById<HTMLButtonElement>('gp-toggle'),
  graphName: elementById<HTMLInputElement>('gp-name'),
  graphDescription: elementById<HTMLTextAreaElement>('gp-description'),
  graphOnError: elementById<HTMLInputElement>('gp-on-error'),
  graphEntrypoint: elementById<HTMLInputElement>('gp-entrypoint'),
  graphReferenceRows: elementById<HTMLDivElement>('gp-reference-rows'),
  graphAddReference: elementById<HTMLButtonElement>('gp-add-reference'),
};

const contextMenu = createContextMenu();
const noticeBar = createNoticeBar(elements.noticeBar);

const flowAddress = createFlowAddress({
  location,
  history,
  onMovedThroughHistory: (listener) => window.addEventListener('popstate', listener),
  fileExists: (path) => core.workspaceFiles().includes(path),
  openPath: () => core.openFlow()?.path ?? null,
  openFlow: (path) => core.openFlowFromAddress(path),
});

// The shell callbacks below reach the editors, the graph panel and the sidebar, which are built
// from the core and so exist only after it. The core calls them in response to edits and
// workspace events, never while it is being constructed, so the forward references are safe.
const core = createEditorCore({
  canvas: elementById<HTMLCanvasElement>('canvas'),
  shell: {
    editors: {
      openNodeEditor: (node, options) => editors.openNodeEditor(node, options),
      openEdgeEditor: (edge, options) => editors.openEdgeEditor(edge, options),
      openRegionEditor: (region) => editors.openRegionEditor(region),
      openTitleEditor: (node) => editors.openTitleEditor(node),
      openDescriptionEditor: (node) => editors.openDescriptionEditor(node),
      openRegionNameEditor: (region, rename) => editors.openRegionNameEditor(region, rename),
      openTextEditor: (request) => editors.openTextEditor(request),
      closeAll: () => editors.closeAll(),
      closeObjectEditors: () => editors.closeObjectEditors(),
      reposition: () => editors.reposition(),
      refreshFromDoc: () => editors.refreshFromDoc(),
    },
    openMenu: (items, at) => contextMenu.open(items, at),
    closePopups: () => contextMenu.close(),
    putDownTool: () => {
      if (currentTool === 'select') return false;
      setTool('select');
      return true;
    },
    openFlowChanged: (flow) => {
      renderBreadcrumb();
      graphPanel.render(flow);
    },
    trailChanged: () => renderBreadcrumb(),
    fileListChanged: () => renderFileList(),
    workspaceChanged: () => renderWorkspaceBar(),
    connectionChanged: (connected) => {
      const kind = core.workspace()?.kind ?? defaultWorkspaceKind;
      showConnection({ dot: elements.connectionDot, banner: elements.connectionBanner }, kind, connected);
    },
    showNotice: (notice) => noticeBar.show(notice),
    flowShown: (path) => {
      elements.emptyState.classList.add('hidden');
      flowAddress.show(path);
    },
    workspaceEmpty: () => showEmptyWorkspace(),
    canvasRendered: () => {
      editors.reposition();
      refreshDrawStylePanel();
      elements.emptyGraphHint.classList.toggle('hidden', !core.graphOnScreenIsEmpty());
      elements.zoomLevel.textContent = `${Math.round(view.view.scale * 100)}%`;
    },
    applyWorkspaceDisplay: () => applyWorkspaceDisplay(),
  },
});
const { view } = core;

// The header panel reads whatever flow it is handed and routes its edits back through `mutate`.
const graphPanel = createGraphPanel({
  elements: {
    panel: elements.graphPanel,
    toggle: elements.graphToggle,
    name: elements.graphName,
    description: elements.graphDescription,
    onError: elements.graphOnError,
    entrypoint: elements.graphEntrypoint,
    referenceRows: elements.graphReferenceRows,
    addReference: elements.graphAddReference,
  },
  openFlow: () => core.openFlow(),
  edit: core.mutate,
  renameGraph: core.renameGraph,
  linkContext,
  runAction: (body) => core.session.runAction(body),
  hostRenamed: core.rippleInnerRefsAcrossWorkspace,
});

// The sidebar renders the workspace's paths and reports what the user picked; the actions it
// names live in the core.
const sidebarFiles = createSidebarFiles({
  fileList: elements.fileList,
  newFileButton: elements.newFileButton,
  newFileInput: elements.newFileInput,
  newFileError: elements.newFileError,
  contextMenu,
  files: () => core.workspaceFiles(),
  activePath: () => core.openFlow()?.path ?? null,
  openFile: (path) => core.openFlowFromSidebar(path),
  flowsLinkingTo: core.flowsLinkingTo,
  deleteFile: (path) => void core.deleteFlowFile(path),
  moveFile: (path, folder) => void core.moveFlowFile(path, folder),
  duplicateFile: (path) => void core.duplicateFlowFile(path),
  renameFile: core.renameFlowFile,
  createFile: core.createFlowFile,
});

const editors: Editors = createEditors({
  view,
  regionDescriptionOf: (region) => readDescription(getBlockProp(region.block, 'description')),
  applyRegionDescriptionEdit: (region, text) => {
    const owner = core.contextOps.ownerOfRegion(region);
    core.applyToDoc(owner, () => setBlockProp(region.block, 'description', text ? quoteDescription(text) : null));
  },
  regionReferencesOf: (region) => region.block.references,
  applyRegionReferencesEdit: (region, references) => {
    const owner = core.contextOps.ownerOfRegion(region);
    core.applyToDoc(owner, () => { region.block.references = FlowDoc.normalizeReferences(references); });
  },
  selectMember: (region, memberName) => {
    const node = FlowDoc.nodesIn(region.doc.items).find((candidate) => candidate.name === memberName);
    if (node) view.select(node);
  },
  deleteRegion: (region) => core.deleteRegionsAction([region]),
  readableContexts: (node) => core.contextOps.readableContexts(node),
  findNode: core.findNode,
  findEdge: (reference) => core.findEdgeWhere((edge) => FlowDoc.isSameEdge(edge, reference)),
  renameNode: core.renameNodeAction,
  applyEdit: core.applyEdit,
  applyEditNow: (node, mutation) => core.applyEdit(node, mutation, { commit: 'now' }),
  applyExpandEdit: core.applyExpandEditAction,
  expandOptions: (node) => FlowDoc.graphBlockNames(core.ownerOf(node).doc),
  descriptionOf: core.descriptionOf,
  applyDescriptionEdit: core.applyDescriptionEdit,
  previewDescription: core.previewDescription,
  applyDescriptionEditInPlace: core.applyDescriptionEditInPlace,
  describedFileOf: core.describedFileOf,
  referencesOf: core.referencesOf,
  applyReferencesEdit: core.applyReferencesEdit,
  linkContext,
  ensureExpandTarget: core.ensureExpandTarget,
  ensureInnerTargets: (edge) => core.ensureInnerDocument(edge, 'target'),
  ensureInnerSources: (edge) => core.ensureInnerDocument(edge, 'source'),
  openExpand: core.openExpand,
  toggleExpand: core.toggleInlineExpansion,
  deleteNodes: core.deleteNodesAction,
  innerTargetOptions: (edge) => core.innerOptions(edge, 'target'),
  innerSourceOptions: (edge) => core.innerOptions(edge, 'source'),
  renameRegion: (region, name) => core.contextOps.renameRegion(region, name),
  shapeOf: core.shapeOf,
  applyShapeEdit: core.applyShapeEdit,
  textSizeOf: core.textSizeOf,
  applyTextSizeEdit: core.applyTextSizeEdit,
  edgeStyleOf: core.edgeStyleOf,
  applyEdgeStyleEdit: core.applyEdgeStyleEdit,
  applyEdgeLabelEdit: core.applyEdgeLabelEdit,
  regionStyleOf: core.regionStyleOf,
  applyRegionStyleEdit: core.applyRegionStyleEdit,
  commitText: core.commitText,
});

function linkContext(): LinkContext {
  return {
    projectRoot: core.workspace()?.projectRoot ?? null,
    editorLinkScheme: currentPreferences.editorLinkScheme,
  };
}

function renderBreadcrumb(): void {
  const flow = core.openFlow();
  const crumbs: HTMLElement[] = [];
  core.trail().forEach((entry, index) => {
    const crumb = document.createElement('span');
    crumb.className = 'crumb';
    crumb.textContent = crumbLabel(entry);
    crumb.title = entry.scope ? `${entry.path} › ${entry.scope}` : entry.path;
    crumb.addEventListener('click', () => core.navigateBackTo(index));
    crumbs.push(crumb, breadcrumbSeparator());
  });
  const current = document.createElement('span');
  current.className = 'crumb current';
  current.textContent = flow ? (flow.scope ? `${flow.path} › ${flow.scope}` : flow.path) : '';
  current.title = current.textContent;
  crumbs.push(current);
  elements.breadcrumb.replaceChildren(...crumbs);
}

function crumbLabel(entry: TrailEntry): string {
  if (entry.scope) return entry.scope;
  return entry.path.split('/').pop()!.replace(/\.flow$/, '');
}

function breadcrumbSeparator(): HTMLElement {
  const separator = document.createElement('span');
  separator.className = 'separator';
  separator.textContent = '/';
  return separator;
}

function screenshotFileStem(): string {
  const flow = core.openFlow();
  if (!flow) return 'grafd';
  const baseName = flow.path.split('/').pop()!.replace(/\.flow$/, '');
  const scoped = flow.scope ? `${baseName}-${flow.scope}` : baseName;
  return safeFileStem(scoped) || 'grafd';
}

const screenshot = createScreenshotDialog({ view, fileStem: screenshotFileStem, inlineImage: core.inlineImageDrawn });

function applyPreferences(preferences: Preferences): void {
  currentPreferences = preferences;
  view.gridIsVisible = preferences.showCanvasGrid;
  view.doubleClickOpensSubgraph = preferences.openSubgraphOnDoubleClick;
  applyTheme(preferences.theme);
  applySidebarVisibility(preferences.sidebarCollapsed);
  view.drawStyle = penFrom(preferences);
  refreshDrawStylePanel();
  view.requestRender();
}

// The canvas needs no part in this: it observes its own container and re-syncs when the
// sidebar stops taking width. The dataset key mirrors the pre-paint script in index.html.
function applySidebarVisibility(collapsed: boolean): void {
  if (collapsed) document.documentElement.dataset.sidebar = 'collapsed';
  else delete document.documentElement.dataset.sidebar;
  elements.sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  elements.sidebarReveal.setAttribute('aria-expanded', String(!collapsed));
}

// Unlike the user-level preferences, the workspace's display settings are read back from the
// manifest the editor already has open rather than from storage of their own.
async function applyWorkspaceDisplay(): Promise<void> {
  view.baseRoughness = core.uiState.roughness();
  await applyCanvasFont(core.uiState.font());
  view.requestRender();
}

const preferencesDialog = createPreferencesDialog(applyPreferences, {
  roughness: () => core.uiState.roughness(),
  setRoughness: (value) => {
    core.uiState.setRoughness(value);
    void applyWorkspaceDisplay();
  },
  font: () => core.uiState.font(),
  setFont: (value) => {
    core.uiState.setFont(value);
    void applyWorkspaceDisplay();
  },
});

const help = createModal('help-modal', 'help-panel');

// Only one modal is ever up at a time; Escape closes whichever it is.
const modals: Modal[] = [screenshot, preferencesDialog, help];

function openModal(): Modal | null {
  return modals.find((modal) => modal.isOpen()) ?? null;
}

let currentTool: Tool = 'select';

const toolButtons: Record<Tool, HTMLButtonElement> = {
  select: elements.toolSelectButton,
  node: elements.toolNodeButton,
  context: elements.toolContextButton,
  draw: elements.toolDrawButton,
  text: elements.toolTextButton,
  arrow: elements.toolArrowButton,
};

function setTool(tool: Tool): void {
  currentTool = tool;
  view.setTool(tool);
  for (const [name, button] of Object.entries(toolButtons)) {
    button.classList.toggle('active', name === tool);
    button.setAttribute('aria-pressed', String(name === tool));
  }
  refreshDrawStylePanel();
}

// The pen's style rows show whatever there is something to choose for (draw-style-panel.ts): the
// fields of what the tool in hand draws, and those of the drawings a pick would restyle. A pick
// sets the pen, and restyles those drawings with it. A selection of images alone, which have
// nothing to choose, shows no rows at all.
function refreshDrawStylePanel(): void {
  const selected = core.selectedCanvasDrawings();
  const offered = styleFieldsOffered(currentTool, selected);
  showOnlyWhen(elements.drawStyle, offered.size > 0);
  showOnlyWhen(elements.drawColor, offered.has('color'));
  showOnlyWhen(elements.drawWidth, offered.has('width'));
  showOnlyWhen(elements.drawArrowStyle, offered.has('line'));
  fillDrawStyleRows(styleShown(view.drawStyle, currentTool, selected), defaultColorShown(currentTool, selected));
}

function showOnlyWhen(element: HTMLElement, shown: boolean): void {
  if (element.hidden === shown) element.hidden = !shown;
}

const drawColorPicker = createColorSwatches(elements.drawColor, (color) => pickDrawStyle({ color }));
const drawWidthPicker = createStrokeWidthPicker(elements.drawWidth, (width) => pickDrawStyle({ width }));
const drawLinePicker = createLineStylePicker(elements.drawLine, (line) => pickDrawStyle({ line }));
const drawStartHeadPicker = createArrowheadPicker(elements.drawStartHead, 'start', (startHead) => pickDrawStyle({ startHead }));
const drawEndHeadPicker = createArrowheadPicker(elements.drawEndHead, 'end', (endHead) => pickDrawStyle({ endHead }));

// The rows are refilled on every render, so they are left alone while they already say this.
let drawStyleRowsShow = '';

function fillDrawStyleRows(style: DrawStyle, defaultColor: CanvasColorField): void {
  const shown = JSON.stringify([style, defaultColor]);
  if (shown === drawStyleRowsShow) return;
  drawStyleRowsShow = shown;
  drawColorPicker.showDefaultAs(defaultColor);
  drawColorPicker.fill(style.color);
  drawWidthPicker.fill(style.width);
  drawLinePicker.fill(style.line);
  drawStartHeadPicker.fill(style.startHead);
  drawEndHeadPicker.fill(style.endHead);
}

function pickDrawStyle(patch: DrawingStylePatch): void {
  core.pickDrawingStyle(patch);
  rememberPen(view.drawStyle);
  refreshDrawStylePanel();
}

function rememberPen(pen: DrawStyle): void {
  const preferences: Preferences = {
    ...currentPreferences,
    drawColor: pen.color,
    drawWidth: pen.width,
    drawLine: pen.line,
    drawStartHead: pen.startHead,
    drawEndHead: pen.endHead,
  };
  if (JSON.stringify(preferences) === JSON.stringify(currentPreferences)) return;
  savePreferences(preferences);
  currentPreferences = preferences;
}

function penFrom(preferences: Preferences): DrawStyle {
  return {
    color: preferences.drawColor,
    width: preferences.drawWidth,
    line: preferences.drawLine,
    startHead: preferences.drawStartHead,
    endHead: preferences.drawEndHead,
  };
}

function wireViewControls(): void {
  for (const [tool, button] of Object.entries(toolButtons)) {
    button.addEventListener('click', () => setTool(tool as Tool));
  }
  elements.zoomIn.addEventListener('click', () => view.stepZoom(1));
  elements.zoomOut.addEventListener('click', () => view.stepZoom(-1));
  elements.zoomLevel.addEventListener('click', () => view.setZoom(1));
  elements.zoomFit.addEventListener('click', () => view.fitToContent());
}

function renderFileList(): void {
  sidebarFiles.render();
}

function toggleSidebar(): void {
  // The context menu is placed in viewport coordinates and only re-closes on window resize, so
  // it would otherwise be left pointing at whatever the canvas slid underneath it.
  contextMenu.close();
  const preferences = { ...currentPreferences, sidebarCollapsed: !currentPreferences.sidebarCollapsed };
  savePreferences(preferences);
  applyPreferences(preferences);
  if (!preferences.sidebarCollapsed) elements.sidebarToggle.focus();
  else elements.sidebarReveal.focus();
}

function wireSidebarToggle(): void {
  elements.sidebarToggle.addEventListener('click', toggleSidebar);
  elements.sidebarReveal.addEventListener('click', toggleSidebar);
}

function wireHelp(): void {
  elements.helpToggle.addEventListener('click', help.open);
  elements.helpClose.addEventListener('click', help.close);
}

const CONTROLS = 'input, select, textarea, button, summary, a[href], [contenteditable="true"]';

function isOnControl(element: EventTarget | null): boolean {
  return element instanceof Element && element.closest(CONTROLS) != null;
}

// The browser's own select-all highlights every word of the page chrome, which Ctrl+A never means
// here outside a text field — whichever handler ends up with the key, even one that swallows it
// before it bubbles to the app.
function preventPageSelectAll(): void {
  window.addEventListener('keydown', (event) => {
    if (commandForKey(event) === 'select-all' && !isTextField(event.target)) event.preventDefault();
  }, true);
}

// Ctrl+C, Ctrl+X and Ctrl+V arrive here as the browser's clipboard events (CLIPBOARD_EVENT_COMMANDS).
// A copy also writes what it copied to the system clipboard as words, which displaces any image
// held there: whichever was copied last, here or in another program, is what a paste brings back.
function wireClipboard(): void {
  window.addEventListener('copy', (event) => copyToSystemClipboard(event, 'copy'));
  window.addEventListener('cut', (event) => copyToSystemClipboard(event, 'cut'));
  window.addEventListener('paste', (event) => {
    if (!clipboardEventIsTheCanvas(event)) return;
    const image = imageFileOf(event.clipboardData);
    if (!image) {
      if (core.runCommand('paste')) event.preventDefault();
      return;
    }
    event.preventDefault();
    void pasteImageFile(image, view.pointerOrViewportCenter());
  });
}

function copyToSystemClipboard(event: ClipboardEvent, command: 'copy' | 'cut'): void {
  if (!clipboardEventIsTheCanvas(event) || !core.runCommand(command)) return;
  event.clipboardData?.setData('text/plain', core.clipboard.plainText());
  event.preventDefault();
}

// A text field keeps the browser's own clipboard, and a modal keeps the canvas out of reach.
function clipboardEventIsTheCanvas(event: ClipboardEvent): boolean {
  return !isTextField(event.target) && !openModal();
}

async function pasteImageFile(file: File, world: Point): Promise<void> {
  try {
    core.pasteImage(await core.withImageFiled(await preparePastedImage(file)), world);
  } catch {
    view.flashNotice('Image not pasted: the clipboard image could not be read.');
  }
}

function wireKeyboard(): void {
  preventPageSelectAll();
  window.addEventListener('keydown', (event) => {
    const modal = openModal();

    if (isTextField(event.target)) {
      if (event.key === 'Escape' && modal) modal.close();
      else if (event.key === 'Escape' || finishesMultilineText(event)) event.target.blur();
      return;
    }

    if (modal) {
      const togglesHelpOff = modal === help && event.key === '?';
      if (event.key === 'Escape' || togglesHelpOff) modal.close();
      return;
    }

    const command = commandForKey(event);
    if (command && COMMANDS_LEFT_TO_CONTROLS.has(command) && isOnControl(event.target)) return;
    if (command) {
      if (!CLIPBOARD_EVENT_COMMANDS.has(command) && core.runCommand(command)) event.preventDefault();
      return;
    }

    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      toggleSidebar();
    } else if (!ctrl && (event.key.toLowerCase() === 'v' || event.key === '1')) {
      setTool('select');
    } else if (!ctrl && (event.key.toLowerCase() === 'n' || event.key === '2')) {
      setTool('node');
    } else if (!ctrl && (event.key.toLowerCase() === 'c' || event.key === '3')) {
      setTool('context');
    } else if (!ctrl && (event.key.toLowerCase() === 'd' || event.key === '4')) {
      setTool('draw');
    } else if (!ctrl && (event.key.toLowerCase() === 't' || event.key === '5')) {
      setTool('text');
    } else if (!ctrl && (event.key.toLowerCase() === 'a' || event.key === '6')) {
      setTool('arrow');
    } else if (event.key === '?') {
      help.open();
    }
  });
}

// --- Workspaces --------------------------------------------------------------------------

function createDefaultWorkspace(): Workspace {
  return defaultWorkspaceKind === 'server' ? new ServerWorkspace() : new BrowserWorkspace();
}

function showEmptyWorkspace(): void {
  flowAddress.show(null);
  elements.graphPanel.classList.add('collapsed');
  elements.graphToggle.textContent = '☰ graph';
  elements.graphToggle.setAttribute('aria-expanded', 'false');
  elements.emptyState.classList.remove('hidden');
  elements.emptyStateHint.textContent =
    core.workspace()?.kind === 'browser'
      ? 'Create your first flow with “+ New flow” — it is saved in this browser. Or open a local folder of .flow files.'
      : 'Create a new flow with “+ New flow”, or select one from the sidebar.';
  renderBreadcrumb();
  renderFileList();
}

function renderWorkspaceBar(): void {
  const workspace = core.workspace();
  if (!workspace) return;
  const names: Record<Workspace['kind'], string> = {
    server: 'server workspace',
    browser: 'browser storage',
    folder: `📁 ${workspace.label}`,
  };
  elements.workspaceName.textContent = names[workspace.kind];
  elements.workspaceName.title =
    workspace.kind === 'folder' ? `Local folder “${workspace.label}”` : names[workspace.kind];
}

async function exportWorkspace(): Promise<void> {
  const workspace = core.workspace();
  if (!workspace) return;
  core.session.flush();
  try {
    await exportWorkspaceAsZip({
      files: [...core.workspaceFiles()],
      // Tracked documents are exported from their committed text: the flush above has just
      // brought it up to date, and it needs no round-trip through the workspace backend.
      readFile: (path) => {
        const committed = core.session.committedTextAt(path);
        return committed != null ? Promise.resolve(committed) : core.workspace()!.readFile(path);
      },
      readImage: (path) => workspace.readImage(path),
      manifest: core.uiState.forExport(core.workspaceFiles()),
      workspaceLabel: workspace.kind === 'folder' ? workspace.label : 'grafd-workspace',
    });
  } catch (error) {
    console.error('Export failed', error);
    reportWorkspaceError('Export failed — see the browser console.');
  }
}

// Failures are reported through the workspace menu the action was started from. `alert` would
// be the obvious choice, but dialog boxes are suppressed in several embedded browser hosts —
// the same reason the new-file input and the delete confirmation are inline.
function reportWorkspaceError(message: string): void {
  contextMenu.toggleFromButton(elements.workspaceMenuButton, [
    { label: `⚠ ${message}`, danger: true, onSelect: () => {} },
  ]);
}

async function openWorkspaceFolder(): Promise<void> {
  const folder = await pickWorkspaceFolder();
  if (folder) await core.switchWorkspace(new FolderWorkspace(folder));
}

function workspaceMenuItems(): MenuItem[] {
  const items: MenuItem[] = [];
  if (core.workspace()?.kind === 'folder') {
    items.push({ label: '↩ Leave folder', onSelect: () => void core.switchWorkspace(createDefaultWorkspace()) });
  } else if (folderPickingIsSupported()) {
    items.push({ label: '📂 Open folder…', onSelect: () => void openWorkspaceFolder() });
  }
  items.push({ label: '⇩ Export .zip', onSelect: () => void exportWorkspace() });
  items.push({ label: '🖼 Export image…', disabled: !core.openFlow(), onSelect: () => screenshot.open() });
  items.push({ separator: true });
  items.push({ label: '⚙ Preferences…', onSelect: () => preferencesDialog.open() });
  return items;
}

function wireWorkspaceControls(): void {
  elements.workspaceMenuButton.addEventListener('click', () => {
    contextMenu.toggleFromButton(elements.workspaceMenuButton, workspaceMenuItems());
  });
}

// Closing the page is the one way left to lose an edit that has not reached its file. What is still
// waiting out its debounce is sent on its way whatever the answer.
function wireLeavingPage(): void {
  window.addEventListener('beforeunload', (event) => {
    if (!core.hasUnsavedChanges()) return;
    core.session.flush();
    event.preventDefault();
    event.returnValue = '';
  });
}

async function boot(): Promise<void> {
  wireViewControls();
  wireSidebarToggle();
  wireHelp();
  wireKeyboard();
  wireClipboard();
  wireWorkspaceControls();
  wireLeavingPage();
  applyPreferences(loadPreferences());
  setTool('select');

  defaultWorkspaceKind = (await serverIsAvailable()) ? 'server' : 'browser';
  // A reload lands back on the flow it was showing, which the location hash recorded.
  await core.switchWorkspace(createDefaultWorkspace(), { preferredPath: flowAddress.path() });
}

boot();
