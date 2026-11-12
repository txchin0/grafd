// What letting go of an edge being drawn means, wherever it is let go: on a node, on a ghost, on
// empty canvas, inside an unfolded frame or across its boundary. A port drag and an arrow-tool drag
// from a node both ask here, so the two can never disagree about which releases make an edge.

import type { FlowNode } from '../../../shared/flow-format.js';
import type { GhostNode } from '../../flow-doc.js';
import type { Point } from '../../geometry.js';
import { inverseTransformPoint } from '../expansion.js';
import type { GestureHost } from './gesture.js';

// What a released port-drag meant. The view classifies the release; main.ts turns the
// classification into document edits. Several members describe an edge that is not the one the
// pointer drew: a drag between a frame and the graph around it resolves to a single-level
// subgraph refinement declared on the frame's host.
//
// Points travel in the coordinate space of the graph that will own the new node — world space
// at the top level, frame-local whenever a host comes with them.
export type EdgeDrop =
  // Released back on the node the drag started from.
  | { kind: 'source' }
  // No single-level edge can express this release, so it creates nothing.
  | { kind: 'rejected' }
  // Both ends share a graph: an ordinary edge.
  | { kind: 'node'; target: FlowNode }
  // §5.7 target-side: declared on `target`, the frame's host, naming a node inside it.
  | { kind: 'into-frame'; target: FlowNode; innerName: string }
  // §5.8 source-side: declared on `host`, which owns the frame the drag left, naming the inner
  // node it started from. The edge lives in the parent graph, not inside the subgraph.
  | { kind: 'out-of-frame'; target: FlowNode; host: FlowNode; innerName: string }
  // Released on an unresolved edge target: materialize that ghost and join it.
  | { kind: 'ghost'; ghost: GhostNode }
  // Empty canvas at the top level: create a node where it landed and join it.
  | { kind: 'empty'; point: Point }
  // Empty canvas inside the frame the drag left: a sibling in that subgraph.
  | { kind: 'empty-inner'; host: FlowNode; point: Point }
  // Empty canvas one level out, in the graph that owns the frame (§5.8).
  | { kind: 'empty-outer'; host: FlowNode; innerName: string; point: Point };

type DropHost = Pick<GestureHost, 'model' | 'expansionLayer' | 'hitGhost' | 'isFrameBackground'>;

// The three releases that attach to a node already on the canvas, and so light it up under the
// cursor while the drag is live.
export function dropAttachesToNode(drop: EdgeDrop): boolean {
  return drop.kind === 'node' || drop.kind === 'into-frame' || drop.kind === 'out-of-frame';
}

// Port-drag between an expanded frame and the surrounding graph resolves to a single-level
// subgraph refinement (§5.7 target-side entering a frame, §5.8 source-side leaving one).
export function resolveEdgeDrop(host: DropHost, from: FlowNode, rawTarget: FlowNode | null, world: Point): EdgeDrop {
  if (rawTarget === from) return { kind: 'source' };
  const ontoNode = rawTarget ? dropOntoNode(host, from, rawTarget) : null;
  return ontoNode ?? dropOntoEmptyCanvas(host, from, rawTarget, world);
}

function inSameModel(host: DropHost, nodeA: FlowNode | null, nodeB: FlowNode | null): boolean {
  if (!nodeA || !nodeB) return false;
  return (host.expansionLayer.modelOf(nodeA) ?? host.model) === (host.expansionLayer.modelOf(nodeB) ?? host.model);
}

// Null when the two nodes are in different graphs and no single-level form joins them.
function dropOntoNode(host: DropHost, from: FlowNode, rawTarget: FlowNode): EdgeDrop | null {
  if (inSameModel(host, from, rawTarget)) return { kind: 'node', target: rawTarget };
  if (host.expansionLayer.isEmbedded(from)) {
    // §5.8: an edge dragged out of a frame lands on a sibling of the frame's host.
    // Single-level: the host must share a graph with the drop target.
    const frameHost = host.expansionLayer.hostOf(from);
    if (!frameHost || frameHost === rawTarget || !inSameModel(host, frameHost, rawTarget)) return null;
    return { kind: 'out-of-frame', target: rawTarget, host: frameHost, innerName: from.name };
  }
  const targetHost = host.expansionLayer.hostOf(rawTarget);
  // Dropping from a host onto a node inside its own frame would be a self-edge; reject it.
  if (!targetHost || targetHost === from || !inSameModel(host, from, targetHost)) return null;
  return { kind: 'into-frame', target: targetHost, innerName: rawTarget.name };
}

// A frame's empty interior hit-tests as its host, so "released on empty canvas" means no node
// under the cursor *or* only the frame the cursor is drawing inside.
//
// A drag that started at the top level always creates something where it landed. One that
// left a frame can only express two single-level forms — a sibling in the frame it left, or a
// node one level out joined by an `{Inner Source}` edge on the host (§5.8) — and releasing it
// anywhere else, including on a node it cannot legally reach, creates nothing.
function dropOntoEmptyCanvas(host: DropHost, from: FlowNode, rawTarget: FlowNode | null, world: Point): EdgeDrop {
  const frameHost = host.expansionLayer.hostOf(from);
  if (!frameHost) {
    const ghost = host.hitGhost(world);
    return ghost ? { kind: 'ghost', ghost } : { kind: 'empty', point: world };
  }
  if (rawTarget && !host.isFrameBackground(rawTarget, world)) return { kind: 'rejected' };

  const dropFrame = host.expansionLayer.frameAt(world);
  const dropHost = dropFrame?.host ?? null;
  const point = dropFrame ? inverseTransformPoint(world, dropFrame.transform) : world;
  if (dropHost === frameHost) return { kind: 'empty-inner', host: frameHost, point };
  if (dropHost === host.expansionLayer.hostOf(frameHost)) {
    return { kind: 'empty-outer', host: frameHost, innerName: from.name, point };
  }
  return { kind: 'rejected' };
}
