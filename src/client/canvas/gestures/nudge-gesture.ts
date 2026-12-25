// Moving the selection by the arrow keys. A run of presses is one drag that the keys carry instead
// of the pointer: it takes the same things along, measures the same regions against the frames as
// they stood when it began, and is written once, when the run ends — so a nudge never means
// anything a drag would not.

import type { DrawingTransform } from '../../../shared/drawing-geometry.js';
import type { ContextBlock, Rect } from '../../../shared/flow-format.js';
import type { FlowModel } from '../../flow-doc.js';
import type { Point } from '../../geometry.js';
import type { Selected } from '../canvas-selection.js';
import type { RestingRegion } from '../stretched-layout.js';
import type { CanvasGesture, GestureHost, Movable } from './gesture.js';
import { MoveGesture } from './move-gesture.js';

const ORIGIN: Point = { x: 0, y: 0 };

export class NudgeGesture implements CanvasGesture {
  readonly keepsPortsShown = true;
  private readonly move: MoveGesture;
  private readonly carried: readonly Selected[];
  private travelled: Point = ORIGIN;

  private constructor(private readonly host: GestureHost, pressed: Movable) {
    this.carried = [...host.selected.all()];
    this.move = new MoveGesture(host, { pressed, pressedBadge: null, additive: false }, ORIGIN, ORIGIN);
  }

  // Null when nothing selected is anything a drag could carry. Measured on a node where there is
  // one, as a drag of a mixed selection that began on it would be.
  static ofSelection(host: GestureHost): NudgeGesture | null {
    const [pressed] = [...host.selected.of('node'), ...host.selected.of('region'), ...host.selected.of('drawing')];
    return pressed ? new NudgeGesture(host, pressed) : null;
  }

  // Whether what is selected is still what the run began with.
  carriesTheSelection(): boolean {
    return this.host.selected.size === this.carried.length && this.carried.every((item) => this.host.isSelected(item));
  }

  nudge(distance: Point): void {
    this.travelled = { x: this.travelled.x + distance.x, y: this.travelled.y + distance.y };
    this.move.carryBy(this.travelled);
  }

  // The pointer has no part in it.
  extend(): void {}

  // A run that ends where it began moved nothing.
  finish(): void {
    if (this.travelled.x === 0 && this.travelled.y === 0) this.abandon();
    else this.move.commit();
  }

  abandon(): void {
    this.move.abandon();
  }

  regionRects(): ReadonlyMap<ContextBlock, Rect> {
    return this.move.regionRects();
  }

  regionsIfLetGo(model: FlowModel): RestingRegion[] {
    return this.move.regionsIfLetGo(model);
  }

  drawingTransforms(): ReadonlyMap<string, DrawingTransform> {
    return this.move.drawingTransforms();
  }
}
