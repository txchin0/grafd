// What letting go of an edge being drawn means, wherever it is let go: on a node, on a ghost, on
// empty canvas, inside an unfolded frame or across its boundary. A port drag and an arrow-tool drag
// from a node both ask here, so the two can never disagree about which releases make an edge. An end
// of an edge already there, dragged onto another node (edge-reconnection.ts), joins the same nodes.

import type { FlowNode } from '../../../shared/flow-format.js';
import { padRect } from '../../../shared/rect-math.js';
import type { EdgeDeclaration, GhostNode } from '../../flow-doc.js';
import { rectContains, type Point } from '../../geometry.js';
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
  // Released back on the node the drag started from, having never really left it.
  | { kind: 'source' }
  // Released back on the node the drag started from after leaving it: an edge from it to itself.
  | { kind: 'self'; target: FlowNode }
  // No single-level edge can express this release, so it creates nothing.
  | { kind: 'rejected' }
  // Both ends share a graph: an ordinary edge.
  | { kind: 'node'; target: FlowNode }
  // §5.7 target-side: declared on `target`, the frame's host, naming a node inside it.
  | { kind: 'into-frame'; target: FlowNode; innerName: string }
  // §5.8 source-side: declared on `host`, which owns the frame the drag left, naming the inner
  // node it started from. The edge lives in the parent graph, not inside the subgraph.
  | { kind: 'out-of-frame'; target: FlowNode; host: FlowNode; innerName: string }
  // Both at once: from inside one frame to inside another beside it, `{Inner} -> Target {Inner}`.
  | { kind: 'between-frames'; target: FlowNode; host: FlowNode; innerName: string; innerTarget: string }
  // Released on an unresolved edge target: materialize that ghost and join it.
  | { kind: 'ghost'; ghost: GhostNode }
  // Empty canvas at the top level: create a node where it landed and join it.
  | { kind: 'empty'; point: Point }
  // Empty canvas inside the frame the drag left: a sibling in that subgraph.
  | { kind: 'empty-inner'; host: FlowNode; point: Point }
  // Empty canvas one level out, in the graph that owns the frame (§5.8).
  | { kind: 'empty-outer'; host: FlowNode; innerName: string; point: Point };

export type DropHost = Pick<GestureHost, 'model' | 'expansionLayer' | 'hitGhost' | 'isFrameBackground'>;

// A release that attaches to a node already on the canvas, and so lights it up under the cursor
// while the drag is live.
export type AttachingDrop = Extract<EdgeDrop, { kind: 'self' | 'node' | 'into-frame' | 'out-of-frame' | 'between-frames' }>;

export function dropAttachesToNode(drop: EdgeDrop): drop is AttachingDrop {
  switch (drop.kind) {
    case 'self':
    case 'node':
    case 'into-frame':
    case 'out-of-frame':
    case 'between-frames':
      return true;
    default:
      return false;
  }
}

// The edge line a release on a node writes, and the node it is written under.
export function declarationOfDrop(from: FlowNode, drop: AttachingDrop): EdgeDeclaration {
  const targetName = drop.target.name;
  switch (drop.kind) {
    case 'self':
    case 'node':
      return { declaredOn: from, targetName, innerSource: null, innerTarget: null };
    case 'into-frame':
      return { declaredOn: from, targetName, innerSource: null, innerTarget: drop.innerName };
    case 'out-of-frame':
      return { declaredOn: drop.host, targetName, innerSource: drop.innerName, innerTarget: null };
    case 'between-frames':
      return { declaredOn: drop.host, targetName, innerSource: drop.innerName, innerTarget: drop.innerTarget };
  }
}

// Screen pixels: how far outside its node a drag must have been before letting go back on it draws
// an edge from the node to itself. Wider than a port's reach, so a hand slipping on a port draws none.
const DEPARTURE_PX = 24;

// Whether the pointer is really outside the node a drag began on, rather than wobbling at its edge.
export function isAwayFrom(host: Pick<GestureHost, 'rect' | 'view'>, node: FlowNode, world: Point): boolean {
  return !rectContains(padRect(host.rect(node), DEPARTURE_PX / host.view.scale), world);
}

// Port-drag between an expanded frame and the surrounding graph resolves to a single-level
// subgraph refinement (§5.7 target-side entering a frame, §5.8 source-side leaving one). `leftSource`
// says whether the drag has been away from the node it began on.
export function resolveEdgeDrop(host: DropHost, from: FlowNode, rawTarget: FlowNode | null, world: Point, leftSource: boolean): EdgeDrop {
  if (rawTarget === from) return leftSource ? { kind: 'self', target: from } : { kind: 'source' };
  const ontoNode = rawTarget ? dropOntoNode(host, from, rawTarget) : null;
  return ontoNode ?? dropOntoEmptyCanvas(host, from, rawTarget, world);
}

function inSameModel(host: DropHost, nodeA: FlowNode | null, nodeB: FlowNode | null): boolean {
  if (!nodeA || !nodeB) return false;
  return (host.expansionLayer.modelOf(nodeA) ?? host.model) === (host.expansionLayer.modelOf(nodeB) ?? host.model);
}

// Null when the two nodes are in different graphs and no single-level form joins them: either end may
// be a node directly inside a frame, as long as the edge's own ends — the frame's host standing in
// for the node inside it — share a graph. A host and a node inside its own frame would make an edge
// from the host to itself, which is not what was drawn.
export function dropOntoNode(host: DropHost, from: FlowNode, rawTarget: FlowNode): AttachingDrop | null {
  if (inSameModel(host, from, rawTarget)) return { kind: 'node', target: rawTarget };
  const sourceHost = host.expansionLayer.hostOf(from);
  const targetHost = host.expansionLayer.hostOf(rawTarget);
  if (targetHost && targetHost !== from && inSameModel(host, from, targetHost)) {
    return { kind: 'into-frame', target: targetHost, innerName: rawTarget.name };
  }
  if (!sourceHost) return null;
  if (sourceHost !== rawTarget && inSameModel(host, sourceHost, rawTarget)) {
    return { kind: 'out-of-frame', target: rawTarget, host: sourceHost, innerName: from.name };
  }
  if (targetHost && targetHost !== sourceHost && inSameModel(host, sourceHost, targetHost)) {
    return { kind: 'between-frames', target: targetHost, host: sourceHost, innerName: from.name, innerTarget: rawTarget.name };
  }
  return null;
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
