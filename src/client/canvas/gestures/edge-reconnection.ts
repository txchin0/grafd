// What dragging one end of an edge onto something else means: the edge the .flow would then
// declare, or why it cannot. The nodes the edge would join are read as a port drag between them is
// (edge-drop.ts), so an edge can be moved to wherever it could have been drawn.

import type { EdgeEnd } from '../../../shared/canvas-edge-style.js';
import { getProp, type FlowNode } from '../../../shared/flow-format.js';
import {
  declarationOf,
  findIdenticalEdge,
  isDeclaredAs,
  type EdgeDeclaration,
  type FlowModel,
  type GhostNode,
  type ModelEdge,
} from '../../flow-doc.js';
import { declarationOfDrop, dropOntoNode, type DropHost } from './edge-drop.js';

export type Reconnection =
  | { kind: 'joins'; declaration: EdgeDeclaration }
  // Nothing to write: the edge already says this.
  | { kind: 'unchanged' }
  // Something the format cannot say, or that would lose something; `reason` is told to the user.
  | { kind: 'refused'; reason: string };

// The node drawn at one end of the edge: the node inside an unfolded frame the edge is refined to,
// or the edge's own.
export function drawnNodeAt(model: FlowModel, edge: ModelEdge, end: EdgeEnd): FlowNode | GhostNode {
  const own = end === 'start' ? edge.from : edge.to!;
  const innerName = end === 'start' ? edge.spec.innerSource : edge.spec.innerTarget;
  if (innerName == null || edge.kind === 'error' || isGhost(own)) return own;
  return model.display?.expansions.get(own)?.subModel.nodesByName.get(innerName) ?? own;
}

export function reconnectionOnto(host: DropHost, model: FlowModel, edge: ModelEdge, end: EdgeEnd, onto: FlowNode | GhostNode): Reconnection {
  const kept = drawnNodeAt(model, edge, end === 'start' ? 'end' : 'start');
  const declaration = isGhost(onto) || isGhost(kept)
    ? declarationWithGhost(host, edge, end, onto)
    : declarationBetween(host, edge, end, onto, kept);
  if (!declaration) return refusal(whyNotJoined(end, onto));
  if (isDeclaredAs(edge, declaration)) return { kind: 'unchanged' };
  if (edge.kind === 'error') return errorEdgeReconnection(edge, declaration);
  if (findIdenticalEdge(edge, declaration)) return refusal('Not moved: there is already an edge just like this one there');
  return { kind: 'joins', declaration };
}

function declarationBetween(host: DropHost, edge: ModelEdge, end: EdgeEnd, onto: FlowNode, kept: FlowNode): EdgeDeclaration | null {
  const [source, target] = end === 'start' ? [onto, kept] : [kept, onto];
  const drop = dropOntoNode(host, source, target);
  return drop && withUnseenRefinement(edge, end, kept, declarationOfDrop(source, drop));
}

// The end that stays may be refined to a node no frame is showing. That still holds as long as the
// end is still declared as the same node; where it is not — the edge would move into another graph,
// or join a node to its own subgraph — there is no saying it.
function withUnseenRefinement(edge: ModelEdge, end: EdgeEnd, kept: FlowNode, declaration: EdgeDeclaration): EdgeDeclaration | null {
  const keepsSource = end === 'end';
  const own = keepsSource ? edge.from : edge.to;
  const refinement = keepsSource ? edge.spec.innerSource : edge.spec.innerTarget;
  if (refinement == null || kept !== own) return declaration;
  const stillItsOwn = keepsSource ? declaration.declaredOn === own : declaration.targetName === own.name;
  const refinedAlready = keepsSource ? declaration.innerSource : declaration.innerTarget;
  if (!stillItsOwn || refinedAlready || declaration.declaredOn.name === declaration.targetName) return null;
  return keepsSource ? { ...declaration, innerSource: refinement } : { ...declaration, innerTarget: refinement };
}

// A ghost is a name nothing in its graph has yet: an edge may point at one, but not leave it.
function declarationWithGhost(host: DropHost, edge: ModelEdge, end: EdgeEnd, onto: FlowNode | GhostNode): EdgeDeclaration | null {
  const own = declarationOf(edge);
  if (isGhost(onto)) return end === 'end' && isInGraphOf(host, edge, onto) ? { ...own, targetName: onto.name, innerTarget: null } : null;
  if (isInSameGraph(host, onto, edge.from)) return { ...own, declaredOn: onto, innerSource: null };
  const frameHost = host.expansionLayer.hostOf(onto);
  return frameHost && isInSameGraph(host, frameHost, edge.from) ? { ...own, declaredOn: frameHost, innerSource: onto.name } : null;
}

function isInGraphOf(host: DropHost, edge: ModelEdge, ghost: GhostNode): boolean {
  return (host.expansionLayer.modelOf(edge.from) ?? host.model).ghosts.includes(ghost);
}

function isInSameGraph(host: DropHost, first: FlowNode, second: FlowNode): boolean {
  return (host.expansionLayer.modelOf(first) ?? host.model) === (host.expansionLayer.modelOf(second) ?? host.model);
}

// An error edge is its node's `on_error` property, which has room for one target and no
// refinement, and a node has one of them.
function errorEdgeReconnection(edge: ModelEdge, declaration: EdgeDeclaration): Reconnection {
  if (declaration.innerSource != null || declaration.innerTarget != null) {
    return refusal('Not moved: an error edge cannot reach inside a subgraph from outside it');
  }
  const { declaredOn } = declaration;
  if (declaredOn !== edge.from && getProp(declaredOn, 'on_error') != null) {
    return refusal(`Not moved: ${declaredOn.name} already has an error edge`);
  }
  return { kind: 'joins', declaration };
}

function whyNotJoined(end: EdgeEnd, onto: FlowNode | GhostNode): string {
  if (isGhost(onto)) {
    return end === 'start'
      ? `Not moved: ${onto.name} is not in the graph yet. Click it to add it first`
      : `Not moved: this edge cannot reach ${onto.name}`;
  }
  return `Not moved: the other end of this edge cannot be joined to ${onto.name}`;
}

function refusal(reason: string): Reconnection {
  return { kind: 'refused', reason };
}

export function isGhost(node: FlowNode | GhostNode): node is GhostNode {
  return 'ghost' in node;
}
