// The expand/collapse affordances on a node carrying `expand`: where they sit, what they
// show, and how close a pointer has to be to count as hitting one.
//
// This is the contract between painting and hit-testing — the painter draws exactly these
// positions and the pointer code tests exactly them, so neither owns it and both read it.

import type { FlowNode, Rect } from '../../shared/flow-format.js';
import { displayRectOf, type FlowModel } from '../flow-doc.js';
import { distanceBetween, type Point } from '../geometry.js';

// `broken` stands in for both of the others on a node whose `expand` names nothing that is there.
export type BadgeKind = 'open' | 'inline' | 'collapse' | 'broken';

export interface Badge {
  kind: BadgeKind;
  x: number;
  y: number;
}

export interface BadgeHit {
  kind: BadgeKind;
  node: FlowNode;
}

export const BADGE_SYMBOLS: Record<BadgeKind, string> = { open: '⤢', inline: '⊞', collapse: '⊟', broken: '⚠' };
export const BADGE_HIT_RADIUS = 12;
export const BADGE_DIAMETER = 20;

const BADGE_SLOT_SPACING = 24;
const BADGE_INSET = { right: 16, top: 15 };

// Slots run right-to-left from the node's top-right corner. An unfolded node offers collapse
// where a folded one offers inline expansion; both always offer full-page open. A broken one has
// nothing to open or unfold, and says so in their place.
export function nodeBadges(model: FlowModel, node: FlowNode, isUnfolded: boolean, isBroken = false): Badge[] {
  if (!model.traits.get(node)?.expand) return [];
  return badgesOn(displayRectOf(model, node), isUnfolded, isBroken);
}

// The badges of a subgraph's host drawn at `rect`.
export function badgesOn(rect: Rect, isUnfolded: boolean, isBroken = false): Badge[] {
  const slotCenter = (slot: number) => ({
    x: rect.x + rect.w - BADGE_INSET.right - slot * BADGE_SLOT_SPACING,
    y: rect.y + BADGE_INSET.top,
  });
  if (isBroken) return [{ kind: 'broken', ...slotCenter(0) }];
  return [
    { kind: 'open', ...slotCenter(0) },
    { kind: isUnfolded ? 'collapse' : 'inline', ...slotCenter(1) },
  ];
}

// The badge a pointer at `at` means. Zoomed out, the reach of each grows past its neighbour, so the
// nearest one answers rather than whichever is asked first.
export function nearestBadgeWithin(badges: readonly Badge[], at: Point, reach: number): Badge | null {
  let nearest: Badge | null = null;
  for (const badge of badges) {
    if (distanceBetween(badge, at) > reach) continue;
    if (!nearest || distanceBetween(badge, at) < distanceBetween(nearest, at)) nearest = badge;
  }
  return nearest;
}

const SUBGRAPH_MARK_SQUARE = 7;
const SUBGRAPH_MARK_OFFSET = 3;

// The mark a picture shows where the buttons are on the canvas: two stacked squares, for a node
// that holds a graph of its own. Back to front. One whose link is broken holds none, and a warning
// about it is for whoever can mend it, so a picture shows neither.
export function subgraphMarkSquares(model: FlowModel, node: FlowNode, isBroken: boolean): Rect[] {
  const [corner] = isBroken ? [] : nodeBadges(model, node, false);
  if (!corner) return [];
  const half = (SUBGRAPH_MARK_SQUARE + SUBGRAPH_MARK_OFFSET) / 2;
  const left = corner.x - half;
  const top = corner.y - half;
  const square = (dx: number, dy: number): Rect => ({ x: left + dx, y: top + dy, w: SUBGRAPH_MARK_SQUARE, h: SUBGRAPH_MARK_SQUARE });
  return [square(SUBGRAPH_MARK_OFFSET, 0), square(0, SUBGRAPH_MARK_OFFSET)];
}
