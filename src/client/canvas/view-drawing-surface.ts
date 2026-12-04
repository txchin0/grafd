// The drawings on screen as the view lays them out: a model, where it sits in the world, and the
// frame host it is unfolded under (null for the top-level graph).

import type { FlowNode } from '../../shared/flow-format.js';
import type { DrawingSurface } from './drawing-hit-test.js';
import type { StoredDrawing } from './drawing-selection.js';

export interface ViewDrawingSurface extends DrawingSurface {
  host: FlowNode | null;
}

// What a selected drawing remembers of the surface it was selected on, to be found on it again
// once an edit has rebuilt the models.
export function surfaceKeyOf(surface: ViewDrawingSurface): string {
  return [surface.host?.id ?? '', surface.model.sourcePath ?? '', surface.model.sourceScope ?? ''].join('\n');
}

export function isSurfaceStoring(surface: ViewDrawingSurface, stored: StoredDrawing): boolean {
  const { model } = surface;
  return model.sourcePath === stored.path
    && model.sourceScope === stored.scope
    && (model.visuals?.drawings().some((drawing) => drawing.id === stored.id) ?? false);
}
