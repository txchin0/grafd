// How a graph makes room for the subgraphs unfolded in it. Each unfolded node stretches the plane
// across its own span, horizontally and vertically, by as much as its frame outgrows it; everything
// to one side of it is carried that way, everything to the other side the other way, and what lies
// beside nothing unfolded only moves over.
//
// A stretch never reorders anything along either axis and never brings two points closer, which is
// what makes the picture tell the truth about the file: rects apart in the file stay apart, what is
// inside a region stays inside it, and what is outside stays outside. It can also be undone exactly,
// so a point on screen always answers to one point of the file.

import type { Rect } from '../../shared/flow-format.js';
import { rectCenter, type Point } from '../geometry.js';

// A span of one axis that has to come out `extra` longer than it is.
export interface Stretch {
  from: number;
  to: number;
  extra: number;
}

// An unfolded node: where it rests, and the size its frame has grown to.
export interface GrownRect {
  resting: Rect;
  size: { w: number; h: number };
}

// One axis stretched: a displacement known at each breakpoint, linear between them and constant
// beyond the first and last.
class AxisWarp {
  private readonly breakpoints: number[];
  private readonly displacements: number[];

  constructor(stretches: readonly Stretch[]) {
    const growing = stretches.filter((stretch) => stretch.extra > 0 && stretch.to > stretch.from);
    this.breakpoints = [...new Set(growing.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
    // Where spans overlap the greatest stretch serves them all: one frame above another shares the
    // room it needs rather than each adding its own.
    const gained = [0];
    for (let index = 1; index < this.breakpoints.length; index += 1) {
      const from = this.breakpoints[index - 1];
      const to = this.breakpoints[index];
      const density = Math.max(0, ...growing
        .filter((stretch) => stretch.from <= from && stretch.to >= to)
        .map((stretch) => stretch.extra / (stretch.to - stretch.from)));
      gained.push(gained[index - 1] + density * (to - from));
    }
    // Shared evenly between the two sides, so a lone unfolded node keeps its place.
    const total = gained[gained.length - 1];
    this.displacements = gained.map((sum) => sum - total / 2);
  }

  toDisplay(value: number): number {
    return value + this.displacementWithin(this.breakpoints, value);
  }

  toLayout(value: number): number {
    const shown = this.breakpoints.map((breakpoint, index) => breakpoint + this.displacements[index]);
    return value - this.displacementWithin(shown, value);
  }

  // Read against breakpoints as laid out or as shown: the displacement is linear along either.
  private displacementWithin(breakpoints: readonly number[], value: number): number {
    const { displacements } = this;
    if (breakpoints.length === 0) return 0;
    const next = breakpoints.findIndex((breakpoint) => breakpoint >= value);
    if (next === 0) return displacements[0];
    if (next < 0) return displacements[displacements.length - 1];
    const span = breakpoints[next] - breakpoints[next - 1];
    const along = (value - breakpoints[next - 1]) / span;
    return displacements[next - 1] + (displacements[next] - displacements[next - 1]) * along;
  }
}

export class SpaceWarp {
  private readonly x: AxisWarp;
  private readonly y: AxisWarp;

  constructor(grown: readonly GrownRect[]) {
    this.x = new AxisWarp(grown.map(stretchAcross));
    this.y = new AxisWarp(grown.map(stretchDown));
  }

  toDisplay(point: Point): Point {
    return { x: this.x.toDisplay(point.x), y: this.y.toDisplay(point.y) };
  }

  toLayout(point: Point): Point {
    return { x: this.x.toLayout(point.x), y: this.y.toLayout(point.y) };
  }

  // An area takes up all of the room it has been given: each of its sides moves on its own.
  areaToDisplay(area: Rect): Rect {
    return rectBetween(this.toDisplay(area), this.toDisplay(farCorner(area)));
  }

  areaToLayout(area: Rect): Rect {
    return rectBetween(this.toLayout(area), this.toLayout(farCorner(area)));
  }

  // A thing with a size of its own keeps it, and is carried by its centre.
  carried(rect: Rect, size: { w: number; h: number } = rect): Rect {
    return rectAround(this.toDisplay(rectCenter(rect)), size);
  }

  // Where a thing shown at `shown` rests: the inverse of `carried` for a thing that keeps its size.
  restingPlaceOf(shown: Rect): Rect {
    return rectAround(this.toLayout(rectCenter(shown)), shown);
  }
}

function rectAround(center: Point, { w, h }: { w: number; h: number }): Rect {
  return { x: center.x - w / 2, y: center.y - h / 2, w, h };
}

function farCorner(rect: Rect): Point {
  return { x: rect.x + rect.w, y: rect.y + rect.h };
}

function rectBetween(near: Point, far: Point): Rect {
  return { x: near.x, y: near.y, w: far.x - near.x, h: far.y - near.y };
}

// How far the point `held` has to travel in the file to be shown at `mark`. Frames that travel with
// it (`moving`) take their stretch along, and share it with the ones left
// behind (`staying`) wherever the two overlap, so the picture itself changes on the way.
export function layoutTravelTo(
  mark: Point,
  held: Point,
  staying: readonly GrownRect[],
  moving: readonly GrownRect[],
): Point {
  return {
    x: axisTravelTo(mark.x, held.x, staying.map(stretchAcross), moving.map(stretchAcross)),
    y: axisTravelTo(mark.y, held.y, staying.map(stretchDown), moving.map(stretchDown)),
  };
}

function stretchAcross({ resting, size }: GrownRect): Stretch {
  return { from: resting.x, to: resting.x + resting.w, extra: size.w - resting.w };
}

function stretchDown({ resting, size }: GrownRect): Stretch {
  return { from: resting.y, to: resting.y + resting.h, extra: size.h - resting.h };
}

// How far off the mark a travel leaves the held point changes linearly between the travels at which
// something moving meets an edge of something staying, and one for one beyond them, so the travels
// that hit the mark are found exactly. A moving frame off to one side can leave several: the
// shortest is taken, which is none at all for a pointer brought back to where it started.
function axisTravelTo(mark: number, held: number, staying: readonly Stretch[], moving: readonly Stretch[]): number {
  const placeAfter = (travel: number) =>
    new AxisWarp([...staying, ...moving.map((stretch) => ({ ...stretch, from: stretch.from + travel, to: stretch.to + travel }))])
      .toDisplay(held + travel);
  const edgesOf = (stretches: readonly Stretch[]) => stretches.flatMap(({ from, to }) => [from, to]);
  const movingEdges = [held, ...edgesOf(moving)];
  const meetings = [...new Set([0, ...edgesOf(staying).flatMap((edge) => movingEdges.map((mover) => edge - mover))])].sort((a, b) => a - b);
  const misses = meetings.map((travel) => placeAfter(travel) - mark);
  const last = meetings.length - 1;
  const hits: number[] = [];
  if (misses[0] >= 0) hits.push(meetings[0] - misses[0]);
  if (misses[last] <= 0) hits.push(meetings[last] - misses[last]);
  for (let index = 0; index < last; index += 1) {
    const [near, far] = [misses[index], misses[index + 1]];
    if (near * far > 0) continue;
    const along = near === far ? 0 : near / (near - far);
    hits.push(meetings[index] + (meetings[index + 1] - meetings[index]) * along);
  }
  return hits.reduce((shortest, hit) => (Math.abs(hit) < Math.abs(shortest) ? hit : shortest));
}
