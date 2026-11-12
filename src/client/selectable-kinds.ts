// What the editor's commands need to know about each kind of thing a selection can hold, in one
// table: what to call it, whether a copy carries it, and what deleting it leaves in place.
// Duplicate, copy, cut and delete read this rather than each naming the kinds it knows, so they
// say and do the same from every menu and every key — and a kind added to the selection does not
// compile until it has a row.

import type { CanvasSelection, SelectedKind } from './canvas/canvas-selection.js';

interface SelectableKind {
  one: string;
  many: string;
  // Whether a copy carries a selected thing of this kind on its own. An edge travels only with
  // the nodes it joins, so a selection of edges alone is nothing to copy.
  copiedOnItsOwn: boolean;
  // What deleting only things of this kind leaves in place, which the entry that deletes them
  // says before it happens (R32) — for one of them, then for several.
  deleteKeeps: { one: string; many: string } | null;
}

const SELECTABLE_KINDS: Record<SelectedKind, SelectableKind> = {
  node: { one: 'node', many: 'nodes', copiedOnItsOwn: true, deleteKeeps: null },
  edge: { one: 'edge', many: 'edges', copiedOnItsOwn: false, deleteKeeps: null },
  region: { one: 'region', many: 'regions', copiedOnItsOwn: true, deleteKeeps: { one: 'its nodes', many: 'their nodes' } },
  drawing: { one: 'drawing', many: 'drawings', copiedOnItsOwn: true, deleteKeeps: null },
};

// How many things of each kind a command is about to act on; a kind with none is left out.
export type KindCounts = ReadonlyMap<SelectedKind, number>;

export function kindCountsOf(selection: CanvasSelection): KindCounts {
  const counts = new Map<SelectedKind, number>();
  for (const { kind } of selection.all()) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return counts;
}

// The things a copy, a cut or a duplicate carries: everything selected of a kind a copy carries.
export function copiedCountsOf(selection: CanvasSelection): KindCounts {
  return new Map([...kindCountsOf(selection)].filter(([kind]) => SELECTABLE_KINDS[kind].copiedOnItsOwn));
}

export function selectionIsCopyable(selection: CanvasSelection): boolean {
  return copiedCountsOf(selection).size > 0;
}

// `Delete node`, `Delete 3 edges`, `Delete region (keeps its nodes)` — or `Delete 5 items` when
// what goes is more than one kind of thing, which no single noun covers.
export function deleteLabelFor(counts: KindCounts): string {
  return `Delete ${countedNounFor(counts)}${keptNoteFor(counts)}`;
}

// One thing is simply duplicated; more are counted, so the entry says how much it copies.
export function duplicateLabelFor(counts: KindCounts): string {
  return totalOf(counts) === 1 ? 'Duplicate' : `Duplicate ${countedNounFor(counts)}`;
}

function countedNounFor(counts: KindCounts): string {
  const total = totalOf(counts);
  const kind = onlyKindIn(counts);
  if (!kind) return `${total} items`;
  const { one, many } = SELECTABLE_KINDS[kind];
  return total === 1 ? one : `${total} ${many}`;
}

function keptNoteFor(counts: KindCounts): string {
  const kind = onlyKindIn(counts);
  const kept = kind ? SELECTABLE_KINDS[kind].deleteKeeps : null;
  if (!kept) return '';
  return ` (keeps ${totalOf(counts) === 1 ? kept.one : kept.many})`;
}

function onlyKindIn(counts: KindCounts): SelectedKind | null {
  const kinds = [...counts.keys()];
  return kinds.length === 1 ? kinds[0] : null;
}

function totalOf(counts: KindCounts): number {
  return [...counts.values()].reduce((total, count) => total + count, 0);
}
