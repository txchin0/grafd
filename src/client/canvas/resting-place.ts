// Where something goes in the file to be shown where the user put it. The two differ only while a
// subgraph is unfolded, when the canvas shows everything around it carried aside (space-warp.ts).
// Every rectangle here is in the coordinates of the graph it is shown in.

import type { FlowNode, Rect } from '../../shared/flow-format.js';
import { CANVAS_SNAP, rectContainsRect, regionRectFrom, snapToCanvasGrid } from '../../shared/rect-math.js';
import type { FlowModel } from '../flow-doc.js';
import { distanceBetween, rectCenter, type Point } from '../geometry.js';
import { layOutStretched, restingRegionsOf, type RestingRegion } from './stretched-layout.js';

// A miss this small is rounding, and nowhere is nearer.
const NEGLIGIBLE_MISS = 0.01;
const NEAREST_BORDER_STEPS = 12;

export interface PlaceSearch {
  // Where the node's top-left would rest going by the stretch alone.
  guesses: readonly Point[];
  size: { w: number; h: number };
  // The region frames, as the file has them, that the node could come to lie across.
  borders: readonly Rect[];
  // Where the canvas would show the node's centre with its top-left at `place`.
  shownCentreAt(place: Point): Point;
}

// The place on the grid that shows a node's centre nearest `mark`. Nearly always that is a step of
// the grid beside the guess. But a node set down across a region's border is shown across it,
// however far the border's stretch would carry it in, so no place in the file is shown just inside
// such a border: a mark there gets the node held to the border, or set down just inside it,
// whichever is nearer.
export function placeShownNearest(mark: Point, { guesses, size, borders, shownCentreAt }: PlaceSearch): Point {
  const nearestOf = (xs: number[], ys: number[]) => xs
    .flatMap((x) => ys.map((y) => ({ x, y })))
    .map((place) => ({ place, miss: distanceBetween(shownCentreAt(place), mark) }))
    .reduce((nearest, candidate) => (candidate.miss < nearest.miss ? candidate : nearest));
  const xs = guesses.flatMap(({ x }) => gridStepsAround(x));
  const ys = guesses.flatMap(({ y }) => gridStepsAround(y));
  const besideGuess = nearestOf(xs, ys);
  if (borders.length === 0 || besideGuess.miss <= NEGLIGIBLE_MISS) return besideGuess.place;
  const last = guesses[guesses.length - 1];
  const besideBorders = nearestOf(
    [...xs, ...stepsAtBorders(borders.flatMap(({ x, w }) => [x, x + w]), size.w, last.x)],
    [...ys, ...stepsAtBorders(borders.flatMap(({ y, h }) => [y, y + h]), size.h, last.y)],
  );
  return besideBorders.miss < besideGuess.miss ? besideBorders.place : besideGuess.place;
}

function gridStepsAround(place: number): number[] {
  const below = Math.floor(place / CANVAS_SNAP) * CANVAS_SNAP;
  return [below, below + CANVAS_SNAP];
}

// The places along one axis just either side of where a node of this extent stops crossing each
// border: the few nearest to `around`, the only ones that could matter.
function stepsAtBorders(borders: readonly number[], extent: number, around: number): number[] {
  const steps = borders.flatMap((border) => [...gridStepsAround(border), ...gridStepsAround(border - extent)]);
  return [...new Set(steps.flatMap((step) => [step - CANVAS_SNAP, step, step + CANVAS_SNAP]))]
    .sort((a, b) => Math.abs(a - around) - Math.abs(b - around))
    .slice(0, NEAREST_BORDER_STEPS);
}

// Where a new node goes to be shown at `shown`: it keeps its size, and joins the regions it is made
// inside.
export function restingNodeRect(model: FlowModel, shown: Rect): Rect {
  const { display } = model;
  if (!display?.warp) return shown;
  const { w, h } = shown;
  const newNode = {} as FlowNode;
  const regions = restingRegionsOf(model);
  const { x, y } = placeShownNearest(rectCenter(shown), {
    guesses: [display.warp.restingPlaceOf(shown)],
    size: { w, h },
    borders: regions.map(({ frame }) => frame),
    shownCentreAt: (place) => {
      const rect = { ...place, w, h };
      const { rects } = layOutStretched({
        nodes: new Map([...model.nodes.map((node) => [node, node.pos!] as const), [newNode, rect]]),
        frames: new Map([...display.expansions].map(([host, { frame }]) => [host, { w: frame.w, h: frame.h }])),
        regions: regions.map((region) => (rectContainsRect(region.frame, rect) ? joinedBy(region, newNode, rect) : region)),
      });
      return rectCenter(rects.get(newNode)!);
    },
  });
  return { x, y, w, h };
}

function joinedBy(region: RestingRegion, node: FlowNode, rect: Rect): RestingRegion {
  return { ...region, members: [...region.members, node], frame: regionRectFrom(region.frame, [rect])! };
}

// A region's area is stretched with the plane, so each of its sides is put back on its own.
export function restingArea(model: FlowModel, shown: Rect): Rect {
  const warp = model.display?.warp;
  if (!warp) return shown;
  const { x, y, w, h } = warp.areaToLayout(shown);
  const left = snapToCanvasGrid(x);
  const top = snapToCanvasGrid(y);
  return { x: left, y: top, w: snapToCanvasGrid(x + w) - left, h: snapToCanvasGrid(y + h) - top };
}
