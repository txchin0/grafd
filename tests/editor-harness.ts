// The whole editor, headless: the real editor core (src/client/editor-core.ts) on a stand-in
// canvas and an in-memory workspace, driven by the pointer and keyboard input a user would
// produce and judged by the files it writes. The canvas-view tests check what a gesture reports;
// this checks what it does — through the session, the layers and the undo history to the disk.
//
// Time is fake. Rendering, commit debounces and animations all run on timers, so `settle` is the
// one way to let the editor catch up, and a test never depends on how long its machine took.
// Ids are counted rather than random, so a session replays byte for byte, and two runs of the
// same operation from the same point can be compared file for file.

import { vi } from 'vitest';
import { createEditorCore, type EditorCore, type EditorOverlays, type EditorShell } from '../src/client/editor-core.js';
import type { ImageDecoder } from '../src/client/canvas/image-cache.js';
import type { PreparedImage } from '../src/client/pasted-image.js';
import type { Workspace, WorkspaceDelegate } from '../src/client/workspace.js';
import type { MenuItem } from '../src/client/context-menu.js';
import type { Notice } from '../src/client/notice-bar.js';
import type { Point } from '../src/client/geometry.js';
import type { Tool } from '../src/client/canvas/canvas-view.js';
import type { TextEditRequest } from '../src/client/text-drawing-editor.js';
import { companionLayerOf, isFlowPath } from '../src/shared/canvas-layer.js';
import { VIEWPORT } from './canvas-mock.js';
import { proportionalWidthOf } from './proportional-context.js';

// Long enough for every timer the editor runs to fire: the commit debounce, the manifest save,
// an unfold animation, a dive.
const SETTLE_MS = 1500;
// A hand never lets go exactly where it pressed. Under the editor's drag threshold, so a click
// stays a click — and anything that acts on movement before the threshold is caught writing.
const CLICK_JITTER_SCREEN_PX = 2;
const FRAME_MS = 16;

const doNothing = () => {};

// Files kept in a map. Like every real backend, it lists only .flow files and moves or deletes a
// .flow's canvas layer with it.
export class MemoryWorkspace implements Workspace {
  readonly kind = 'browser';
  readonly label = 'memory';
  private readonly files = new Map<string, string>();
  // The image folder: each picture as the inline source it was written from, by its path.
  readonly images = new Map<string, string>();
  // Turned off to stand in for a backend that cannot take a picture just now.
  storesImages = true;
  private delegate: WorkspaceDelegate | null = null;

  constructor(initialFiles: Record<string, string>) {
    for (const [path, text] of Object.entries(initialFiles)) this.files.set(path, text);
  }

  async start(delegate: WorkspaceDelegate): Promise<string[]> {
    this.delegate = delegate;
    return this.flowPaths();
  }

  stop(): void {
    this.delegate = null;
  }

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  imageFiles(): ReadonlySet<string> {
    return new Set(this.images.keys());
  }

  async readImage(path: string): Promise<string | null> {
    return this.images.get(path) ?? null;
  }

  async writeImage(path: string, inlineSource: string): Promise<boolean> {
    if (!this.storesImages) return false;
    this.images.set(path, inlineSource);
    return true;
  }

  // Written as the editor asks, whether or not the file is still there: that a deleted file never
  // comes back has to hold without a backend's help.
  writeFile(path: string, text: string): void {
    this.files.set(path, text);
  }

  deleteFile(path: string): void {
    this.files.delete(path);
    const layer = companionLayerOf(path);
    if (layer) this.files.delete(layer);
  }

  async renameFile(from: string, to: string): Promise<boolean> {
    const text = this.files.get(from);
    if (text == null || this.files.has(to)) return false;
    this.files.delete(from);
    this.files.set(to, text);
    const fromLayer = companionLayerOf(from);
    const toLayer = companionLayerOf(to);
    const layerText = fromLayer ? this.files.get(fromLayer) : undefined;
    if (fromLayer && toLayer && layerText != null) {
      this.files.delete(fromLayer);
      this.files.set(toLayer, layerText);
    }
    return true;
  }

  file(path: string): string | null {
    return this.files.get(path) ?? null;
  }

  snapshot(): Map<string, string> {
    return new Map(this.files);
  }

  // Another tool writing to the workspace, as a watcher would report it.
  writeExternally(path: string, text: string): void {
    this.files.set(path, text);
    this.delegate?.fileChanged(path, text);
  }

  // Another tool deleting a file, as a watcher would report it.
  deleteExternally(path: string): void {
    this.deleteFile(path);
    this.delegate?.filesChanged(this.flowPaths());
  }

  reportFiles(): void {
    this.delegate?.filesChanged(this.flowPaths());
  }

  // A file list made just before `path` landed on disk: it is there, but not listed.
  listWithout(path: string): void {
    this.delegate?.filesChanged(this.flowPaths().filter((listed) => listed !== path));
  }

  // The write just made turns out not to have been possible: the file is as it was before it.
  refuseLastWriteOf(path: string, was: string | null, reason: string): void {
    if (was == null) this.files.delete(path);
    else this.files.set(path, was);
    this.delegate?.writeFailed?.(path, reason);
  }

  private flowPaths(): string[] {
    return [...this.files.keys()].filter(isFlowPath).sort();
  }
}

export interface PointerOptions {
  shiftKey?: boolean;
  button?: number;
  // Which click of a multi-click this press is, as the browser counts them.
  clickCount?: number;
}

// An editor the core opened in the inspector, and whether an edge's opened ready for its label.
export interface InspectedEditor {
  kind: 'node' | 'region' | 'edge';
  focusLabel: boolean;
}

export interface HeadlessEditor {
  core: EditorCore;
  workspace: MemoryWorkspace;
  canvas: HTMLCanvasElement;
  // Every menu the core has asked the shell to show, newest last.
  menus: MenuItem[][];
  // Every notice the core has asked the shell to show, newest last.
  notices: Notice[];
  // Every editor the core has opened in the inspector, newest last.
  inspected: InspectedEditor[];
  settle(): Promise<void>;
  setTool(tool: Tool): void;
  tool(): Tool;
  screenOf(world: Point): Point;
  hover(world: Point): void;
  press(world: Point, options?: PointerOptions): void;
  moveTo(world: Point): void;
  release(world: Point): void;
  // `beforeLettingGo` runs once the drag has been painted at the end of its path, still held.
  drag(path: Point[], options?: PointerOptions & { beforeLettingGo?: () => void }): Promise<void>;
  click(world: Point, options?: PointerOptions): Promise<void>;
  doubleClick(world: Point): Promise<void>;
  rightClick(world: Point): Promise<void>;
  chooseMenuItem(label: string): Promise<void>;
  cursor(): string;
  // The text the inline text editor is open on, if it is; `finishText` types into it and finishes
  // (Ctrl+Enter), committing what was typed as the real editor does.
  openText(): TextEditRequest | null;
  finishText(text: string): Promise<void>;
  // Types into the open text editor without finishing.
  typeText(text: string): void;
  // The kind of object editor open, if one is, and how many editors of any kind have been opened.
  objectEditor(): ObjectEditorKind | null;
  editorsOpened(): number;
  // An image off the system clipboard, already prepared as the page prepares one, pasted at a
  // point as Ctrl+V pastes it at the pointer.
  pasteImage(image: PreparedImage, world: Point): Promise<void>;
  // How many ids the editor has minted so far, and a way to mint the same ones again — for
  // comparing an operation with a replay of it from the same starting point.
  idsIssued(): number;
  rewindIds(to: number): void;
}

type Listener = (event: unknown) => void;

export async function createHeadlessEditor(
  files: Record<string, string>,
  { open = null }: { open?: string | null } = {},
): Promise<HeadlessEditor> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  stubBrowserGlobals();
  let idsIssued = 0;
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => countedUuid(++idsIssued));

  let currentTool: Tool = 'select';
  function pickTool(tool: Tool): void {
    currentTool = tool;
    core.view.setTool(tool);
  }

  const { canvas, listeners } = createHeadlessCanvas();
  const menus: MenuItem[][] = [];
  const notices: Notice[] = [];
  const inspected: InspectedEditor[] = [];
  const textEditor = new StandInTextEditor({
    commit: (request, text) => core.commitText(request, text),
    shownText: (request) => (request.kind === 'existing' ? core.view.laidOutText(request.drawing)?.text.text ?? '' : ''),
  });
  const editors = new StandInEditors(textEditor, inspected);
  const putDownTool = () => {
    if (currentTool === 'select') return false;
    pickTool('select');
    return true;
  };
  const core = createEditorCore({ canvas, shell: createInertShell(menus, notices, editors, putDownTool), decodeImage: decodeAtOnce });
  const workspace = new MemoryWorkspace(files);
  await core.switchWorkspace(workspace, { preferredPath: open });

  let pointerId = 1;
  let activePointer = pointerId;

  function screenOf(world: Point): Point {
    return core.view.worldToScreen(world);
  }

  function dispatch(type: string, event: object): void {
    for (const listener of listeners.get(type) ?? []) listener(event);
  }

  function pointerEvent(world: Point, pointer: number, options: PointerOptions = {}) {
    const screen = screenOf(world);
    return {
      pointerId: pointer,
      button: options.button ?? 0,
      shiftKey: options.shiftKey ?? false,
      clientX: screen.x,
      clientY: screen.y,
      detail: options.clickCount ?? 1,
      target: canvas,
      timeStamp: performance.now(),
      preventDefault: () => {},
    };
  }

  async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
  }

  function press(world: Point, options: PointerOptions = {}): void {
    activePointer = ++pointerId;
    dispatch('pointerdown', pointerEvent(world, activePointer, options));
  }

  function moveTo(world: Point): void {
    dispatch('pointermove', pointerEvent(world, activePointer));
  }

  function release(world: Point, options: PointerOptions = {}): void {
    dispatch('pointerup', pointerEvent(world, activePointer, options));
  }

  const editor: HeadlessEditor = {
    core,
    workspace,
    canvas,
    menus,
    notices,
    inspected,
    settle,
    setTool: pickTool,
    tool: () => currentTool,
    screenOf,
    hover: (world) => dispatch('pointermove', pointerEvent(world, 0)),
    press,
    moveTo,
    release,
    // A frame passes before letting go, so what a gesture paints while in flight is painted.
    async drag(path, options = {}) {
      const [first, ...rest] = path;
      press(first, options);
      for (const point of rest) moveTo(point);
      await vi.advanceTimersByTimeAsync(FRAME_MS);
      options.beforeLettingGo?.();
      release(path[path.length - 1]);
      await settle();
    },
    async click(world, options = {}) {
      const screen = screenOf(world);
      const letGo = core.view.screenToWorld({ x: screen.x + CLICK_JITTER_SCREEN_PX, y: screen.y + CLICK_JITTER_SCREEN_PX });
      press(world, options);
      moveTo(letGo);
      release(letGo);
      await settle();
    },

    // The browser's own order: two press-release pairs counting up, then the dblclick event.
    async doubleClick(world) {
      for (const clickCount of [1, 2]) {
        press(world, { clickCount });
        release(world, { clickCount });
      }
      const screen = screenOf(world);
      dispatch('dblclick', { clientX: screen.x, clientY: screen.y, detail: 2, preventDefault: () => {} });
      await settle();
    },
    async rightClick(world) {
      const screen = screenOf(world);
      dispatch('contextmenu', { clientX: screen.x, clientY: screen.y, button: 2, preventDefault: () => {} });
      await settle();
    },
    async chooseMenuItem(label) {
      const menu = menus[menus.length - 1] ?? [];
      const item = menu.find((candidate) => 'label' in candidate && candidate.label === label);
      if (!item || !('onSelect' in item)) throw new Error(`No menu item "${label}" in the last menu`);
      if (item.disabled) throw new Error(`Menu item "${label}" is disabled`);
      item.onSelect();
      await settle();
    },
    cursor: () => String(canvas.style.cursor ?? ''),
    openText: () => textEditor.request,
    typeText: (text) => textEditor.type(text),
    objectEditor: () => editors.openOn,
    editorsOpened: () => editors.opened,
    async finishText(text) {
      textEditor.type(text);
      textEditor.close();
      await settle();
    },
    async pasteImage(image, world) {
      core.pasteImage(await core.withImageFiled(image), world);
      await settle();
    },
    idsIssued: () => idsIssued,
    rewindIds: (to) => {
      idsIssued = to;
    },
  };
  await settle();
  return editor;
}

// A canvas whose drawing calls go nowhere. Plain functions rather than mocks: a mock records every
// call it receives and the test runner keeps every mock alive, which a long run of sessions —
// each painting thousands of frames — turns into an out-of-memory crash.
function createHeadlessCanvas(): { canvas: HTMLCanvasElement; listeners: Map<string, Listener[]> } {
  const listeners = new Map<string, Listener[]>();
  const { width, height } = VIEWPORT;
  const context = createHeadlessContext();
  const canvas = {
    width,
    height,
    style: {},
    parentElement: { tagName: 'DIV' },
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    setPointerCapture: doNothing,
    releasePointerCapture: doNothing,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}) }),
    getContext: () => context,
    // The grid draws its tile on a canvas of its own; this one shares the inert context.
    ownerDocument: { createElement: () => ({ width: 0, height: 0, getContext: () => context }) },
  } as unknown as HTMLCanvasElement;
  return { canvas, listeners };
}

function createHeadlessContext() {
  const drawingCalls = [
    'setTransform', 'clearRect', 'fillRect', 'strokeRect', 'save', 'restore', 'beginPath', 'moveTo', 'lineTo',
    'bezierCurveTo', 'quadraticCurveTo', 'ellipse', 'stroke', 'fill', 'fillText', 'setLineDash', 'clip', 'rect',
    'roundRect', 'arc', 'closePath', 'translate', 'scale', 'transform', 'drawImage',
  ];
  const context = {
    ...Object.fromEntries(drawingCalls.map((name) => [name, doNothing])),
    // Text has a width here, so what depends on whether it fits is exercised as it is on the page.
    measureText: (text: string) => ({ width: proportionalWidthOf(text, context.font) }),
    createPattern: () => ({ setTransform: doNothing }),
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  return context;
}

// Every image decodes at once into a stand-in its painter draws nothing from: what a session checks
// is where an image is and what it is filed under, never its pixels.
const decodeAtOnce: ImageDecoder = async (src) => ({ src }) as unknown as CanvasImageSource;

function countedUuid(count: number): `${string}-${string}-${string}-${string}-${string}` {
  return `00000000-0000-4000-8000-${count.toString(16).padStart(12, '0')}`;
}

// The inline text editor without its textarea: it opens holding what the real one would show —
// an existing text's words, or nothing — and commits what it holds when it closes: on finishing,
// on another editor opening, or on a canvas press closing every editor, exactly when the real one
// would.
class StandInTextEditor {
  request: TextEditRequest | null = null;
  private value = '';

  constructor(private readonly page: {
    commit(request: TextEditRequest, text: string): void;
    shownText(request: TextEditRequest): string;
  }) {}

  open(request: TextEditRequest): void {
    this.close();
    this.request = request;
    this.value = this.page.shownText(request);
  }

  type(text: string): void {
    this.value = text;
  }

  close(): void {
    const request = this.request;
    this.request = null;
    if (request) this.page.commit(request, this.value);
  }
}

export type ObjectEditorKind = 'node' | 'edge' | 'region';

// The page's editors as far as anything headless can tell: which object editor is open and how
// often any editor has opened. Opening one closes the others, as on the page. The text editor alone
// is stood in for further, since it is what writes text.
class StandInEditors implements EditorOverlays {
  openOn: ObjectEditorKind | null = null;
  opened = 0;

  constructor(private readonly textEditor: StandInTextEditor, private readonly inspected: InspectedEditor[]) {}

  openNodeEditor = () => this.inspect({ kind: 'node', focusLabel: false });
  openEdgeEditor: EditorOverlays['openEdgeEditor'] = (_edge, options) => this.inspect({ kind: 'edge', focusLabel: options?.focusLabel ?? false });
  openRegionEditor = () => this.inspect({ kind: 'region', focusLabel: false });
  openTitleEditor = () => this.open(null);
  openDescriptionEditor = () => this.open(null);
  openRegionNameEditor = () => this.open(null);

  openTextEditor = (request: TextEditRequest) => {
    this.open(null);
    this.textEditor.open(request);
  };

  closeAll = () => {
    this.textEditor.close();
    this.closeObjectEditors();
  };

  closeObjectEditors = () => {
    this.openOn = null;
  };

  reposition = () => {};
  refreshFromDoc = () => {};

  private inspect(editor: InspectedEditor): void {
    this.inspected.push(editor);
    this.open(editor.kind);
  }

  private open(on: ObjectEditorKind | null): void {
    this.openOn = on;
    this.opened += 1;
  }
}

// The chrome a headless run has no use for. Menus are recorded so a test can pick from them.
function createInertShell(menus: MenuItem[][], notices: Notice[], editors: EditorOverlays, putDownTool: () => boolean): EditorShell {
  return {
    editors,
    openMenu: (items) => menus.push(items),
    closePopups: () => {},
    putDownTool,
    openFlowChanged: () => {},
    trailChanged: () => {},
    fileListChanged: () => {},
    workspaceChanged: () => {},
    connectionChanged: () => {},
    showNotice: (notice) => notices.push(notice),
    flowShown: () => {},
    workspaceEmpty: () => {},
    canvasRendered: () => {},
    applyWorkspaceDisplay: async () => {},
  };
}

// Frames are timers here, so they advance with the fake clock rather than firing inline.
function stubBrowserGlobals(): void {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
    unobserve() {}
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), FRAME_MS) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
  vi.stubGlobal('window', {
    devicePixelRatio: 1,
    addEventListener: doNothing,
    removeEventListener: doNothing,
  });
}

export function disposeHeadlessEditor(): void {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
