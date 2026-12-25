import { describe, expect, it } from 'vitest';
import { WriteGate } from '../src/client/write-gate.js';

const FLOW = 'auth/login.flow';
const LAYER = 'auth/login.flow.canvas.json';

function gateWithLog(): { gate: WriteGate; written: string[] } {
  const written: string[] = [];
  return { gate: new WriteGate((path, text) => written.push(`${path}=${text}`)), written };
}

describe('WriteGate', () => {
  it('holds a file in doubt and its layer, then writes only the latest of each', () => {
    const { gate, written } = gateWithLog();
    gate.hold(FLOW);
    gate.submit(FLOW, 'one');
    gate.submit(LAYER, 'look');
    gate.submit(FLOW, 'two');
    gate.submit('main.flow', 'other');
    expect(written).toEqual(['main.flow=other']);
    gate.release(FLOW);
    expect(written).toEqual(['main.flow=other', `${FLOW}=two`, `${LAYER}=look`]);
  });

  it('writes what it held where the file went', () => {
    const { gate, written } = gateWithLog();
    gate.hold(FLOW);
    gate.submit(FLOW, 'text');
    gate.submit(LAYER, 'look');
    gate.releaseAs(FLOW, 'login.flow');
    expect(written).toEqual(['login.flow=text', 'login.flow.canvas.json=look']);
  });

  it('drops everything for a deleted file until one is there again', () => {
    const { gate, written } = gateWithLog();
    gate.hold(FLOW);
    gate.submit(FLOW, 'held');
    gate.refuse(FLOW);
    gate.submit(FLOW, 'late');
    gate.submit(LAYER, 'late');
    expect(written).toEqual([]);
    gate.allow(FLOW);
    gate.submit(FLOW, 'new');
    expect(written).toEqual([`${FLOW}=new`]);
  });

  it('does not let a file list reporting the file end a hold', () => {
    const { gate, written } = gateWithLog();
    gate.hold(FLOW);
    gate.allow(FLOW);
    gate.submit(FLOW, 'text');
    expect(written).toEqual([]);
  });
});
