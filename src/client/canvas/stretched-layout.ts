// A graph laid out around the subgraphs unfolded in it: every node keeps its size and is carried by
// its centre, and every region is stretched with the plane it lies on (space-warp.ts). A function of
// where things rest and nothing else, so what a drag would look like let go here or there can be
// asked without letting go.

import type { ContextBlock, FlowNode, Rect } from '../../shared/flow-format.js';
import { rectContainsRect } from '../../shared/rect-math.js';
import { layoutRegionRectOf, type FlowModel } from '../flow-doc.js';
import { SpaceWarp } from './space-warp.js';

// A region as the file lays it out.
export interface RestingRegion {
  block: ContextBlock;
  members: readonly FlowNode[];
  frame: Rect;
}

export function restingRegionsOf(model: FlowModel): RestingRegion[] {
  return model.contexts.flatMap((context) => {
    const frame = layoutRegionRectOf(context);
    return frame ? [{ block: context.block, members: context.members, frame }] : [];
  });
}

export interface RestingGraph {
  nodes: ReadonlyMap<FlowNode, Rect>;
  // The size each unfolded node's frame has grown to.
  frames: ReadonlyMap<FlowNode, { w: number; h: number }>;
  regions: readonly RestingRegion[];
}

export interface StretchedLayout {
  warp: SpaceWarp;
  rects: Map<FlowNode, Rect>;
  regions: Map<ContextBlock, Rect>;
}

type Axis = 'x' | 'y';

export function layOutStretched({ nodes, frames, regions }: RestingGraph): StretchedLayout {
  const warp = new SpaceWarp([...frames].map(([host, size]) => ({ resting: nodes.get(host)!, size })));
  const layout: StretchedLayout = {
    warp,
    rects: new Map([...nodes].map(([node, rect]) => [node, warp.carried(rect, frames.get(node))])),
    regions: new Map(regions.map(({ block, frame }) => [block, warp.areaToDisplay(frame)])),
  };
  const heldAxes = new Map<FlowNode, Set<Axis>>();
  // Holding a node to one border can move it inside another region's, so every region is asked
  // again until none has a node to put back; each node is held at most once along each axis.
  while (regions.some((region) => keepStraddlersOnTheBorder(layout, nodes, region, heldAxes)));
  return layout;
}

// A node lying across a region's border belongs to it no more than one beside it, and has to stay
// across it: the border's stretch can open a gap on its inner side wide enough to take the node in
// whole. Such a node is carried by the point where the border crosses it rather than by its centre.
// It can hold to one border along each axis; where it crosses the borders of more regions than
// that, the ones listed first win, and only there may a node that merely overlaps a region come to
// lie inside it. Returns whether any node had to be put back.
function keepStraddlersOnTheBorder(
  { warp, rects, regions }: StretchedLayout,
  resting: ReadonlyMap<FlowNode, Rect>,
  { block, members, frame: restingFrame }: RestingRegion,
  heldAxes: Map<FlowNode, Set<Axis>>,
): boolean {
  const frame = regions.get(block)!;
  let putBack = false;
  for (const [node, rect] of resting) {
    const shown = rects.get(node)!;
    if (members.includes(node) || rectContainsRect(restingFrame, rect) || !rectContainsRect(frame, shown)) continue;
    const held = heldAxes.get(node) ?? new Set<Axis>();
    const crossing = borderCrossedFurthest(restingFrame, rect, held);
    if (!crossing) continue;
    const { axis, border } = crossing;
    heldAxes.set(node, held.add(axis));
    const extent = axis === 'x' ? 'w' : 'h';
    const crossedAt = warp.toDisplay({ x: border, y: border })[axis];
    const share = (border - rect[axis]) / rect[extent];
    rects.set(node, { ...shown, [axis]: crossedAt - share * shown[extent] });
    putBack = true;
  }
  return putBack;
}

// The side of a region's frame a node reaches furthest across, along the axes still free.
function borderCrossedFurthest(frame: Rect, rect: Rect, held: ReadonlySet<Axis>): { axis: Axis; border: number } | null {
  const crossings = [
    { axis: 'x' as const, border: frame.x, beyond: frame.x - rect.x },
    { axis: 'x' as const, border: frame.x + frame.w, beyond: rect.x + rect.w - frame.x - frame.w },
    { axis: 'y' as const, border: frame.y, beyond: frame.y - rect.y },
    { axis: 'y' as const, border: frame.y + frame.h, beyond: rect.y + rect.h - frame.y - frame.h },
  ].filter(({ axis, beyond }) => beyond > 0 && !held.has(axis));
  return crossings.reduce<(typeof crossings)[number] | null>((furthest, crossing) =>
    (furthest && furthest.beyond >= crossing.beyond ? furthest : crossing), null);
}
