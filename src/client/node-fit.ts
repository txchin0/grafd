// How a node grows when an edit leaves it too small for what it says. It only ever grows — a size
// the user chose is a floor — and about its centre, so it stays lined up with its neighbours and
// its edges keep their direction. Judged by the very layout the painter draws, so a node grown here
// shows all of its text.

import type { ContextBlock, FlowNode, Rect } from '../shared/flow-format.js';
import { CANVAS_SNAP, rectContainsRect, regionRectFrom, snapToCanvasGrid } from '../shared/rect-math.js';
import { badgesOn } from './canvas/node-badges.js';
import { badgeRect, layOutFaceText, type NodeFaceContent } from './canvas/node-face.js';
import type { NodeTextLayout } from './canvas/node-metrics.js';
import { rectsIntersect } from './geometry.js';

export interface NodeToFit extends NodeFaceContent {
  rect: Rect;
  // Whether the node carries the badges of a subgraph's host, which text keeps clear of.
  hasBadges: boolean;
}

// The other nodes and the regions of the graph a node grows in.
export interface FitSurroundings {
  node: FlowNode;
  nodes: readonly FlowNode[];
  regions: readonly ContextBlock[];
}

// Past this a node stops being a node; text that needs more is cut, and says so.
const MAX_GROWN_WIDTH = 640;
const MAX_GROWN_HEIGHT = 640;
const WIDTH_STEP = 2 * CANVAS_SNAP;
// A node reads best wider than it is tall, so height past this share of its width is held against it.
const COMFORTABLE_HEIGHT_SHARE = 0.75;
// Outweighs any difference in area, so a node grows over a neighbour only when every size would.
const COLLISION_COST = 10 * MAX_GROWN_WIDTH * MAX_GROWN_HEIGHT;

export function showsAllItsText(ctx: CanvasRenderingContext2D, node: NodeToFit): boolean {
  return textAt(ctx, node, node.rect).showsEverything;
}

// The rectangle the node needs, or null when it already shows all it can.
export function rectGrownToFit(ctx: CanvasRenderingContext2D, node: NodeToFit, surroundings: FitSurroundings): Rect | null {
  if (showsAllItsText(ctx, node)) return null;
  const measured = rememberingContext(ctx);
  const grown = cheapestFit(measured, node, surroundings) ?? largestUseful(measured, node);
  return grown.w === node.rect.w && grown.h === node.rect.h ? null : grown;
}

function cheapestFit(ctx: CanvasRenderingContext2D, node: NodeToFit, surroundings: FitSurroundings): Rect | null {
  let cheapest: { rect: Rect; cost: number } | null = null;
  for (const width of sizesFrom(node.rect.w, MAX_GROWN_WIDTH, WIDTH_STEP)) {
    if (cheapest && width * node.rect.h >= cheapest.cost) break;
    const height = sizesFrom(node.rect.h, MAX_GROWN_HEIGHT, CANVAS_SNAP)
      .find((candidate) => textAt(ctx, node, grownAboutCentre(node.rect, width, candidate)).showsEverything);
    if (height === undefined) continue;
    const rect = grownAboutCentre(node.rect, width, height);
    const cost = costOf(rect) + COLLISION_COST * newCollisions(rect, surroundings);
    if (!cheapest || cost < cheapest.cost) cheapest = { rect, cost };
  }
  return cheapest?.rect ?? null;
}

// For text no node may grow enough to hold: the least size that shows as much of it as any does.
function largestUseful(ctx: CanvasRenderingContext2D, node: NodeToFit): Rect {
  const width = Math.max(node.rect.w, MAX_GROWN_WIDTH);
  let best = { rect: node.rect, shown: linesShown(textAt(ctx, node, node.rect)) };
  for (const height of sizesFrom(node.rect.h, MAX_GROWN_HEIGHT, CANVAS_SNAP)) {
    const rect = grownAboutCentre(node.rect, width, height);
    const shown = linesShown(textAt(ctx, node, rect));
    if (best.rect === node.rect || shown > best.shown) best = { rect, shown };
  }
  return best.rect;
}

function linesShown(text: NodeTextLayout): number {
  return text.titleLines.length + text.descriptionLines.length;
}

function textAt(ctx: CanvasRenderingContext2D, node: NodeToFit, rect: Rect): NodeTextLayout {
  return layOutFaceText(ctx, rect, node, node.hasBadges ? badgesOn(rect, false).map(badgeRect) : []).text;
}

function costOf(rect: Rect): number {
  const excessHeight = Math.max(0, rect.h - rect.w * COMFORTABLE_HEIGHT_SHARE);
  return rect.w * rect.h + excessHeight * rect.w;
}

// The size it has, then every step of the lattice above it.
function sizesFrom(current: number, max: number, step: number): number[] {
  const sizes = [current];
  for (let size = Math.floor(current / CANVAS_SNAP) * CANVAS_SNAP + step; size <= max; size += step) sizes.push(size);
  return sizes;
}

// A side that does not grow stays exactly where it is, on the grid or off it.
function grownAboutCentre(rect: Rect, w: number, h: number): Rect {
  return {
    x: w === rect.w ? rect.x : snapToCanvasGrid(rect.x + (rect.w - w) / 2),
    y: h === rect.h ? rect.y : snapToCanvasGrid(rect.y + (rect.h - h) / 2),
    w,
    h,
  };
}

// What growing would spoil: a node it would newly lie over, a region it does not belong to that it
// would newly reach into, and a node outside a region that the region, following its member, would
// newly enclose — which would show it as a member the file does not list.
function newCollisions(grown: Rect, { node, nodes, regions }: FitSurroundings): number {
  const now = node.pos!;
  const others = nodes.filter((other) => other !== node && other.pos != null);
  const rectOf = (other: FlowNode) => (other === node ? grown : other.pos!);
  const nodesHit = others.filter((other) => rectsIntersect(grown, other.pos!) && !rectsIntersect(now, other.pos!)).length;
  const regionsSpoilt = regions.filter((region) => {
    const members = nodes.filter((other) => other.pos != null && region.members.includes(other.name));
    const before = regionRectFrom(region.pos, members.map((member) => member.pos!));
    if (!before) return false;
    if (!members.includes(node)) return rectsIntersect(grown, before) && !rectsIntersect(now, before);
    const after = regionRectFrom(region.pos, members.map(rectOf))!;
    return others.some((other) =>
      !members.includes(other) && rectContainsRect(after, other.pos!) && !rectContainsRect(before, other.pos!));
  }).length;
  return nodesHit + regionsSpoilt;
}

// Trying sizes wraps the same words over and over, so each run of text is measured once per font.
function rememberingContext(ctx: CanvasRenderingContext2D): CanvasRenderingContext2D {
  const widths = new Map<string, number>();
  const remembering = {
    font: ctx.font,
    measureText(text: string): { width: number } {
      const key = `${remembering.font}\n${text}`;
      let width = widths.get(key);
      if (width === undefined) {
        ctx.font = remembering.font;
        width = ctx.measureText(text).width;
        widths.set(key, width);
      }
      return { width };
    },
  };
  return remembering as unknown as CanvasRenderingContext2D;
}
