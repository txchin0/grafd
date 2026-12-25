// What stands between the edit session and the workspace's files, so that nothing the editor still
// has in hand — a debounced commit, an editor closing, a ripple resuming after a load — can write
// a .flow back after it was deleted, or under a name it was just moved away from.
//
// While a .flow's file is in doubt (it left the file list, or a rename of it is in flight) its
// writes are held. They are then let through, let through under its new path, or dropped for good
// once the file is known to be gone. A canvas layer is written on the same terms as its .flow.

import { canvasLayerPathOf, flowPathOfCanvasLayer, isCanvasLayerPath } from '../shared/canvas-layer.js';

type Verdict = { kind: 'held'; latest: Map<string, string> } | { kind: 'gone' };

export class WriteGate {
  private readonly verdicts = new Map<string, Verdict>();

  constructor(private readonly write: (path: string, text: string) => void) {}

  submit(path: string, text: string): void {
    const verdict = this.verdicts.get(flowPathOf(path));
    if (!verdict) this.write(path, text);
    else if (verdict.kind === 'held') verdict.latest.set(path, text);
  }

  isHolding(flowPath: string): boolean {
    return this.verdicts.get(flowPath)?.kind === 'held';
  }

  hold(flowPath: string): void {
    if (!this.isHolding(flowPath)) this.verdicts.set(flowPath, { kind: 'held', latest: new Map() });
  }

  release(flowPath: string): void {
    this.releaseAs(flowPath, flowPath);
  }

  // The file is at `toPath` now, so what was held for it is written there.
  releaseAs(flowPath: string, toPath: string): void {
    const verdict = this.verdicts.get(flowPath);
    this.verdicts.delete(flowPath);
    this.verdicts.delete(toPath);
    if (verdict?.kind !== 'held') return;
    for (const [path, text] of verdict.latest) {
      this.write(isCanvasLayerPath(path) ? canvasLayerPathOf(toPath) : toPath, text);
    }
  }

  // The file was deleted: whatever is held, and whatever still comes, is dropped until a file is
  // there again (`allow`).
  refuse(flowPath: string): void {
    this.verdicts.set(flowPath, { kind: 'gone' });
  }

  allow(flowPath: string): void {
    if (this.verdicts.get(flowPath)?.kind === 'gone') this.verdicts.delete(flowPath);
  }

  reset(): void {
    this.verdicts.clear();
  }
}

function flowPathOf(path: string): string {
  return isCanvasLayerPath(path) ? flowPathOfCanvasLayer(path) : path;
}
