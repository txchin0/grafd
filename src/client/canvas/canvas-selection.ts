// Everything selected on the canvas, of whatever kind, as one ordered set. A node, an edge, a
// region and a drawing are added, toggled, counted and cleared alike, so nothing that asks what is
// selected — or whether anything is — has to remember how many kinds of thing there are. A kind
// added to `Selected` does not compile until it says when two of it are the same thing
// (`sameSelected`) and how one is found again after an edit rebuilds the models
// (`SelectionResolvers`).
//
// What selecting one thing brings along with it — a grouped drawing brings its group — is the
// view's to decide; this only holds what it is given.

import type { FlowNode } from '../../shared/flow-format.js';
import { isSameEdge, type ModelContext, type ModelEdge } from '../flow-doc.js';
import { sameDrawingSelection, type DrawingSelection } from './drawing-selection.js';

export type Selected =
  | { kind: 'node'; node: FlowNode }
  | { kind: 'edge'; edge: ModelEdge }
  | { kind: 'region'; context: ModelContext }
  // `surfaceKey` names the surface the drawing was selected on, which finds it again once an edit
  // has rebuilt the model it is drawn in.
  | { kind: 'drawing'; drawing: DrawingSelection; surfaceKey: string };

export type SelectedKind = Selected['kind'];
export type SelectedOf<Kind extends SelectedKind> = Extract<Selected, { kind: Kind }>;

// How a selected thing of each kind is found again in the models as they now are: itself or
// whatever stands in its place, or null once it is gone.
export type SelectionResolvers = { [Kind in SelectedKind]: (item: SelectedOf<Kind>) => SelectedOf<Kind> | null };

export function selectedNode(node: FlowNode): SelectedOf<'node'> {
  return { kind: 'node', node };
}

export function selectedEdge(edge: ModelEdge): SelectedOf<'edge'> {
  return { kind: 'edge', edge };
}

export function selectedRegion(context: ModelContext): SelectedOf<'region'> {
  return { kind: 'region', context };
}

export function selectedDrawing(drawing: DrawingSelection, surfaceKey: string): SelectedOf<'drawing'> {
  return { kind: 'drawing', drawing: { model: drawing.model, id: drawing.id }, surfaceKey };
}

// A rebuild makes a fresh ModelEdge for the same edge, so an edge is compared by what identifies
// it across builds; a drawing shown in two frames is a separate selection in each.
function sameSelected(first: Selected, second: Selected): boolean {
  switch (first.kind) {
    case 'node':
      return second.kind === 'node' && first.node === second.node;
    case 'edge':
      return second.kind === 'edge' && isSameEdge(first.edge, second.edge);
    case 'region':
      return second.kind === 'region' && first.context === second.context;
    case 'drawing':
      return second.kind === 'drawing' && sameDrawingSelection(first.drawing, second.drawing);
  }
}

function resolvedWith(resolvers: SelectionResolvers, item: Selected): Selected | null {
  switch (item.kind) {
    case 'node':
      return resolvers.node(item);
    case 'edge':
      return resolvers.edge(item);
    case 'region':
      return resolvers.region(item);
    case 'drawing':
      return resolvers.drawing(item);
  }
}

export class CanvasSelection {
  private items: Selected[] = [];

  get size(): number {
    return this.items.length;
  }

  get isEmpty(): boolean {
    return this.items.length === 0;
  }

  all(): readonly Selected[] {
    return this.items;
  }

  of<Kind extends SelectedKind>(kind: Kind): SelectedOf<Kind>[] {
    return this.items.filter((item): item is SelectedOf<Kind> => item.kind === kind);
  }

  nodes(): FlowNode[] {
    return this.of('node').map((item) => item.node);
  }

  edges(): ModelEdge[] {
    return this.of('edge').map((item) => item.edge);
  }

  regions(): ModelContext[] {
    return this.of('region').map((item) => item.context);
  }

  // One entry per place a selected drawing is shown.
  drawings(): DrawingSelection[] {
    return this.of('drawing').map((item) => item.drawing);
  }

  countOf(kind: SelectedKind): number {
    return this.of(kind).length;
  }

  kinds(): Set<SelectedKind> {
    return new Set(this.items.map((item) => item.kind));
  }

  // Whether something is selected and all of it is of one kind.
  isOnly(kind: SelectedKind): boolean {
    return !this.isEmpty && this.items.every((item) => item.kind === kind);
  }

  // The selection when it is exactly one thing.
  sole(): Selected | null {
    return this.items.length === 1 ? this.items[0] : null;
  }

  has(item: Selected): boolean {
    return this.items.some((held) => sameSelected(held, item));
  }

  add(item: Selected): void {
    if (!this.has(item)) this.items.push(item);
  }

  remove(item: Selected): void {
    this.items = this.items.filter((held) => !sameSelected(held, item));
  }

  clear(): void {
    this.items = [];
  }

  replaceWith(items: readonly Selected[]): void {
    this.clear();
    for (const item of items) this.add(item);
  }

  // Carries the selection over to rebuilt models: each thing is replaced by what the resolver of
  // its kind finds for it, and leaves the selection when that is nothing. Two things that resolve
  // to the same one are kept once. A render resolves on every frame, so a selection nothing has
  // changed under is recognised by its resolvers handing every item back, and left alone.
  resolve(resolvers: SelectionResolvers): void {
    const found = this.items.map((item) => resolvedWith(resolvers, item));
    if (found.every((now, index) => now === this.items[index])) return;
    this.replaceWith(found.filter((now): now is Selected => now != null));
  }
}
