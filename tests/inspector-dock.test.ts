// Which side of the canvas the inspector takes: never over what it edits when that can be helped,
// never under the pointer, and never changing side while one thing is being edited.

import { describe, expect, it } from 'vitest';
import { dockSideFor, type DockQuestion } from '../src/client/inspector.js';

const CANVAS_WIDTH = 1000;
const DOCK_WIDTH = 300;
const MIDDLE = { x: 500, y: 300 };

function sideFor(question: Partial<DockQuestion>) {
  return dockSideFor({ canvasWidth: CANVAS_WIDTH, dockWidth: DOCK_WIDTH, object: null, pointer: MIDDLE, currentSide: null, ...question });
}

function objectAcross(from: number, to: number) {
  return { x: from, y: 100, w: to - from, h: 80 };
}

describe('the side the inspector docks to', () => {
  it('is the right for anything clear of it', () => {
    expect(sideFor({ object: objectAcross(20, 220) })).toBe('right');
    expect(sideFor({ object: objectAcross(400, 700) })).toBe('right');
  });

  it('is the left for something that would lie under it on the right', () => {
    expect(sideFor({ object: objectAcross(690, 890) })).toBe('left');
  });

  it('covers as little as it can of something reaching both sides', () => {
    expect(sideFor({ object: objectAcross(250, 1000) })).toBe('left');
    expect(sideFor({ object: objectAcross(0, 1000) })).toBe('right');
  });

  it('is never the side the pointer is on', () => {
    expect(sideFor({ object: objectAcross(0, 1000), pointer: { x: 900, y: 140 } })).toBe('left');
    expect(sideFor({ object: objectAcross(0, 800), pointer: { x: 100, y: 140 } })).toBe('right');
  });

  it('stays where it is for the same thing, unless the pointer is there', () => {
    expect(sideFor({ object: objectAcross(690, 890), currentSide: 'right' })).toBe('right');
    expect(sideFor({ object: objectAcross(400, 600), currentSide: 'left' })).toBe('left');
    expect(sideFor({ object: objectAcross(690, 890), currentSide: 'right', pointer: { x: 800, y: 140 } })).toBe('left');
  });
});
