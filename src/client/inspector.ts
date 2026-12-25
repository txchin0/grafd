// The docked panel holding the editor for whatever is selected: one of its sections — node, region
// or edge — at a time. It floats over one side of the canvas and stays there while one thing is
// being edited, whatever happens to that thing or to the camera. What each section edits is
// editors.ts's; this owns the panel, the side it stands on, and the keys every section shares.

import type { CanvasView } from './canvas/canvas-view.js';
import type { Rect } from '../shared/flow-format.js';
import type { Point } from './geometry.js';
import { COMMANDS_PAST_EDITOR_CONTROLS, commandForKey } from './editor-commands.js';
import { finishesMultilineText, revertOneLineFieldsOnEscape } from './text-field-keys.js';

export type InspectorSection = 'node' | 'region' | 'edge';
export type DockSide = 'left' | 'right';

export interface Inspector {
  // `inspected` identifies the thing across rebuilds of the model, and `worldBounds` is where it is
  // drawn.
  show(section: InspectorSection, inspected: unknown, worldBounds: Rect | null): void;
  hide(): void;
}

export interface InspectorOptions {
  view: CanvasView;
  // Closes whichever editor is open, saving it — which hides the panel in turn.
  close(): void;
}

const SECTION_TITLES: Record<InspectorSection, string> = { node: 'Node', region: 'Region', edge: 'Edge' };
const SECTION_ELEMENT_IDS: Record<InspectorSection, string> = {
  node: 'node-editor',
  region: 'region-editor',
  edge: 'edge-editor',
};
// Screen pixels kept clear between the panel and what it must not cover.
const DOCK_CLEARANCE_PX = 24;

export function createInspector({ view, close }: InspectorOptions): Inspector {
  const canvasContainer = document.getElementById('canvas-container') as HTMLDivElement;
  const panel = document.getElementById('inspector') as HTMLElement;
  const title = document.getElementById('inspector-title') as HTMLHeadingElement;
  const closeButton = document.getElementById('inspector-close') as HTMLButtonElement;
  const sections = Object.entries(SECTION_ELEMENT_IDS)
    .map(([section, id]) => ({ section, element: document.getElementById(id) as HTMLDivElement }));
  // Outlives hiding: a press on a region or an edge closes its editor and the click opens it again.
  let lastDocked: { inspected: unknown; side: DockSide } | null = null;

  function show(section: InspectorSection, inspected: unknown, worldBounds: Rect | null): void {
    title.textContent = SECTION_TITLES[section];
    for (const { section: name, element } of sections) element.classList.toggle('hidden', name !== section);
    panel.classList.remove('hidden');
    const side = dockSideFor({
      canvasWidth: view.viewportSize().width,
      dockWidth: panel.offsetWidth + DOCK_CLEARANCE_PX,
      object: worldBounds && view.worldRectToScreen(worldBounds),
      pointer: view.worldToScreen(view.pointerOrViewportCenter()),
      currentSide: lastDocked && lastDocked.inspected === inspected ? lastDocked.side : null,
    });
    lastDocked = { inspected, side };
    canvasContainer.dataset.inspector = side;
  }

  function hide(): void {
    panel.classList.add('hidden');
    delete canvasContainer.dataset.inspector;
  }

  closeButton.addEventListener('click', close);
  revertOneLineFieldsOnEscape(panel);
  // Text fields keep their own undo and select-all — the app's handler ignores keys typed into them.
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
    else if (finishesMultilineText(event)) (event.target as HTMLTextAreaElement).blur();
    if (!reachesCanvasPastEditor(event)) event.stopPropagation();
  });

  return { show, hide };
}

export interface DockQuestion {
  canvasWidth: number;
  // The width of canvas the panel takes from a side it is docked to.
  dockWidth: number;
  // Where the inspected thing is drawn and where the pointer is, in canvas pixels.
  object: Rect | null;
  pointer: Point;
  // The side already taken for this same thing, if it is being opened again.
  currentSide: DockSide | null;
}

// The right, unless the thing would lie under the panel there and less of it would on the left. A
// thing already being edited keeps its side. The side under the pointer is never taken: what was
// clicked would vanish, and the second click of a double-click would land on the panel.
export function dockSideFor({ canvasWidth, dockWidth, object, pointer, currentSide }: DockQuestion): DockSide {
  const bands: Record<DockSide, { from: number; to: number }> = {
    left: { from: 0, to: dockWidth },
    right: { from: canvasWidth - dockWidth, to: canvasWidth },
  };
  const isUnderPointer = (side: DockSide) => pointer.x >= bands[side].from && pointer.x <= bands[side].to;
  const coveredWidth = (side: DockSide) => object
    ? Math.max(0, Math.min(object.x + object.w, bands[side].to) - Math.max(object.x, bands[side].from))
    : 0;
  if (currentSide && !isUnderPointer(currentSide)) return currentSide;
  if (isUnderPointer('right')) return 'left';
  if (isUnderPointer('left')) return 'right';
  return coveredWidth('left') < coveredWidth('right') ? 'left' : 'right';
}

function reachesCanvasPastEditor(event: KeyboardEvent): boolean {
  const command = commandForKey(event);
  return command !== null && COMMANDS_PAST_EDITOR_CONTROLS.has(command);
}
