// Scores every graph of a .flow file as the canvas shows it — nodes without a position where the
// canvas places them, edges bent and their ends pinned as its canvas layer says — and beside each, what arranging that
// graph would score, so the report can say when arranging is the better fix.

import { placeNodes } from './auto-layout.js';
import type { CanvasLayer, NodeShape } from './canvas-layer.js';
import { adoptOrphanedEdgeLooks } from './canvas-layer-reconcile.js';
import type { EdgeBend } from './canvas-edge-style.js';
import {
  arrangeGraphScope,
  graphScopesOf,
  layerReadingOf,
  layoutScopeWithEdgesOf,
  type DocumentEdge,
  type LayerReading,
} from './document-layout.js';
import { UNPINNED_ENDS, type PinnedEnds } from './edge-sketch.js';
import { parseFlow, type ContextItem, type FlowDocument, type FlowItem, type FlowNode, type GraphItem, type Rect } from './flow-format.js';
import { scoreGraph, type GraphScore, type ScoredGraph } from './layout-score.js';

export interface ScopeScore {
  // The `graph:` block scored, or null for the file body.
  scope: string | null;
  current: GraphScore;
  // What the graph would score once arranged (the editor's Arrange, or `grafd layout --all`).
  arranged: number;
}

export function scoreDocumentText(text: string, layerAsRead: CanvasLayer | null): ScopeScore[] {
  const doc = parseFlow(text);
  // Scored as the canvas draws it: an edge relabelled since its look was given still has it.
  const layer = layerAsRead ? { ...layerAsRead } : null;
  if (layer) adoptOrphanedEdgeLooks(layer, doc);
  const arrangedCopy = parseFlow(text);
  const scopes = graphScopesOf(doc);
  const copies = graphScopesOf(arrangedCopy);
  const names = scopeNamesOf(doc);
  const reading = layerReadingOf(doc, layer);
  const copyReading = layerReadingOf(arrangedCopy, layer);
  return scopes.flatMap((items, index) => {
    if (!items.some((item) => item.kind === 'node')) return [];
    const current = scoreGraph(scoredGraphOf(items, placeNodes(layoutScopeWithEdgesOf(items).scope), reading));
    return [{ scope: names[index], current, arranged: arrangedScoreOf(copies[index], copyReading) }];
  });
}

// Arranging lets go of the pinned ends of edges whose nodes it moves; the rest the copy reads from
// the same layer: it was parsed from the same text, so its ids — what the layer is keyed by — are
// the document's.
function arrangedScoreOf(items: FlowItem[], reading: Required<LayerReading>): number {
  const { bends, unpinned } = arrangeGraphScope(items, undefined, { shapeOf: reading.shapeOf, textSizeOf: reading.textSizeOf });
  const bendOf = ({ node, spec }: DocumentEdge): EdgeBend | null =>
    bends.find((plan) => plan.node === node && plan.spec === spec)?.bend ?? null;
  const pinnedEndsOf = (edge: DocumentEdge): PinnedEnds =>
    unpinned.some(({ node, spec }) => node === edge.node && spec === edge.spec) ? UNPINNED_ENDS : reading.pinnedEndsOf(edge);
  const rects = layoutScopeWithEdgesOf(items).scope.nodes.map((node) => node.pos!);
  return scoreGraph(scoredGraphOf(items, rects, { ...reading, bendOf, pinnedEndsOf })).score;
}

function scoredGraphOf(items: FlowItem[], rects: Rect[], reading: Required<LayerReading>): ScoredGraph {
  const { bendOf, shapeOf, textSizeOf, pinnedEndsOf } = reading;
  const { scope, edges } = layoutScopeWithEdgesOf(items);
  const nodes = items.flatMap((item) => (item.kind === 'node' ? [item.node] : []));
  const indexOf = new Map(scope.nodes.map((node, index) => [node.name, index]));
  const regionNames = items.filter((item): item is ContextItem => item.kind === 'context').map((item) => item.block.name);
  return {
    nodes: scope.nodes.map((node, index) => ({
      name: node.name,
      rect: rects[index],
      description: node.description,
      shape: shapeOf(nodes[index]),
      textSize: textSizeOf(nodes[index]),
    })),
    edges: scope.edges.flatMap((edge, index) => {
      const to = indexOf.get(edge.target);
      if (to === undefined) return [];
      return [{ from: edge.from, to, kind: edge.kind, label: edge.label, bend: bendOf(edges[index]), ...pinnedEndsOf(edges[index]) }];
    }),
    regions: scope.regions.map((region, index) => ({
      name: regionNames[index],
      members: region.members.flatMap((member) => indexOf.get(member) ?? []),
      area: region.pos,
    })),
  };
}

function scopeNamesOf(doc: FlowDocument): (string | null)[] {
  return [null, ...doc.items.filter((item): item is GraphItem => item.kind === 'graph').map((item) => item.name)];
}
