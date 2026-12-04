// The gestures that move only the camera: a pan follows one pointer, a pinch two.

import type { Point } from '../../geometry.js';
import type { View } from '../camera-transition.js';
import { pinchCenter, pinchDistance, viewForPinch, type PinchAnchor } from '../pinch-gesture.js';
import type { CanvasGesture, GestureHost } from './gesture.js';

export class PanGesture implements CanvasGesture {
  readonly movesOnlyTheCamera = true;
  readonly cursor = 'grab';
  private readonly startView: View;

  constructor(private readonly host: GestureHost, private readonly startScreen: Point) {
    this.startView = { ...host.view };
  }

  extend(_world: Point, screen: Point): void {
    this.host.view.x = this.startView.x + (screen.x - this.startScreen.x);
    this.host.view.y = this.startView.y + (screen.y - this.startScreen.y);
    this.host.requestRender();
    this.host.actions.viewChanged?.();
  }

  // The camera moved as the gesture went, so there is nothing left to write or to put back.
  finish(): void {}

  abandon(): void {}
}

export class PinchGesture implements CanvasGesture {
  readonly movesOnlyTheCamera = true;
  private readonly pointers: [number, number];
  private readonly start: PinchAnchor;

  constructor(private readonly host: GestureHost) {
    const positions = host.pointerPositions();
    const [first, second] = [...positions.keys()].slice(0, 2) as [number, number];
    const firstPoint = positions.get(first)!;
    const secondPoint = positions.get(second)!;
    this.pointers = [first, second];
    this.start = {
      view: { ...host.view },
      center: pinchCenter(firstPoint, secondPoint),
      distance: pinchDistance(firstPoint, secondPoint),
    };
  }

  // A pinch follows both of its pointers, wherever the one that just moved is.
  extend(): void {
    const positions = this.host.pointerPositions();
    const firstPoint = positions.get(this.pointers[0]);
    const secondPoint = positions.get(this.pointers[1]);
    if (!firstPoint || !secondPoint) return;
    this.host.setViewNow(viewForPinch(
      this.start,
      { center: pinchCenter(firstPoint, secondPoint), distance: pinchDistance(firstPoint, secondPoint) },
      this.host.zoomLimits,
    ));
  }

  finish(): void {}

  abandon(): void {}
}
