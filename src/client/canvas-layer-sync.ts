// Keeps each canvas layer in step with the .flow it decorates. Layer entries are keyed by node
// ids and edge keys, and edits to the graph change those keys — a relabel, a retarget, an inner
// rename ripple, an extraction that lifts edges onto a host. Rather than every mutation site
// re-keying the layer itself, each flow commit compares the document's identities with those it
// had at its previous commit and moves (or drops) the entries that changed. Mutations edit node
// and edge objects in place, so object identity is what links an entry to its new key.
//
// Copies are new objects with fresh ids, so nothing links them to their sources: the copy
// sites capture their sources' visuals and put them on the copies explicitly.
//
// Drawings are filed by graph scope rather than by node, so they follow the same commits: a
// `graph:` block renamed or removed takes its drawings with it. Region looks are filed by
// provider name and follow a region's rename or removal the same way.

import {
  applyCapturedVisuals,
  applyRegionVisuals,
  canvasLayerIsUnreadable,
  canvasLayerPathOf,
  capturedRegionVisualsAreEmpty,
  capturedVisualsAreEmpty,
  captureRegionVisuals,
  captureVisuals,
  documentIdentities,
  drawingListsAreEditable,
  emptyCanvasLayer,
  flowPathOfCanvasLayer,
  followIdentityChanges,
  identityChangesReachLayer,
  nodeShapeOf,
  nodeTextSizeOf,
  parseCanvasLayer,
  serializeCanvasLayer,
  setNodeShape,
  setNodeTextSize,
  type CanvasLayer,
  type CapturedRegionVisuals,
  type CapturedVisuals,
  type DocumentIdentities,
  type EdgeVisual,
  type NodeShape,
  type NodeTextSize,
} from '../shared/canvas-layer.js';
import { adoptOrphanedEdgeLooks, followOutsideEdit } from '../shared/canvas-layer-reconcile.js';
import { edgeStyleOf, setEdgeStyle, type EdgeStyle, type EdgeStylePatch } from '../shared/canvas-edge-style.js';
import { regionStyleOf, setRegionStyle, type RegionStyle, type RegionStylePatch } from '../shared/canvas-region-style.js';
import type { CarriedDrawings } from '../shared/canvas-drawings.js';
import type { ContextBlock, FlowDocument, FlowNode } from '../shared/flow-format.js';
import type { DocumentOwner } from './canvas/expansion.js';
import type { CanvasLayerStore } from './canvas-layer-store.js';
import type { EditSession, FlowCommitObserver } from './edit-session.js';
import type { ModelEdge } from './flow-doc.js';
import { edgeLayerKey } from './model-visuals.js';

export interface CanvasLayerSync {
  // Handed to the edit session as its FlowCommitObserver.
  readonly observer: FlowCommitObserver;
  // The layer a model of `doc` is dressed in, or null as `CanvasLayerStore.layerFor` gives. The
  // first time a layer is handed out it adopts the looks an edit made while the editor was not
  // watching left behind — an edge relabelled by another tool (canvas-layer-reconcile.ts). Nothing
  // is written for it: the layer goes to disk as adopted with its next edit.
  layerDressing(path: string | null, doc: FlowDocument | null): CanvasLayer | null;
  // Another tool replaced the document at `path`. The layer follows what that edit renamed and
  // relabelled, as far as it can be told, and is written at once — outside the undo history, as
  // the edit it follows is; the history before it, which holds the layer under the names the edit
  // took away, is dropped. Returns whether the layer changed.
  followOutsideEdit(path: string, before: FlowDocument, after: FlowDocument): boolean;
  // Whether the document holds an edit, not yet committed, that re-keys something its layer holds.
  // Until that commit the layer files a look under a key the document no longer gives it, so
  // whatever is drawn from the two together is drawn without that look.
  layerAwaitsCommitOf(owner: DocumentOwner): boolean;
  shapeOf(owner: DocumentOwner, node: FlowNode): NodeShape;
  textSizeOf(owner: DocumentOwner, node: FlowNode): NodeTextSize;
  edgeStyleOf(owner: DocumentOwner, edge: ModelEdge): EdgeStyle;
  regionStyleOf(owner: DocumentOwner, block: ContextBlock): RegionStyle;
  // Standalone visual edits, each one undoable action that writes only the layer. False when
  // there was no layer to edit (still loading, or unreadable) or nothing to key the edit by.
  setShape(owner: DocumentOwner, node: FlowNode, shape: NodeShape): boolean;
  setTextSize(owner: DocumentOwner, node: FlowNode, textSize: NodeTextSize): boolean;
  setEdgeStyle(owner: DocumentOwner, edge: ModelEdge, patch: EdgeStylePatch): boolean;
  // An edge's look as the layer holds it, to be given to the edge again once it has moved where
  // nothing the layer is keyed by follows it; null when it is drawn in defaults.
  edgeLookOf(owner: DocumentOwner, edge: ModelEdge): EdgeVisual | null;
  // The look an edge brings along, changed by `patch`.
  giveEdgeLook(owner: DocumentOwner, edge: ModelEdge, look: EdgeVisual, patch: EdgeStylePatch): boolean;
  // Many edges' styles in one layer write, as an arrange routes them.
  setEdgeStyles(owner: DocumentOwner, edits: readonly { edge: ModelEdge; patch: EdgeStylePatch }[]): boolean;
  setRegionStyle(owner: DocumentOwner, block: ContextBlock, patch: RegionStylePatch): boolean;
  // Drawing edits, each its own undoable action — or part of the one already open, so a stroke
  // moved or deleted with nodes lands in the same undo step. False when there was no layer.
  // A drawing edit, its own undoable action or part of the one already open, so a stroke moved
  // or deleted with nodes lands in the same undo step. False, with nothing written, when there
  // was no layer or it cannot take drawing edits (see drawingListsAreEditable).
  editDrawings(owner: DocumentOwner, edit: (layer: CanvasLayer) => void): boolean;
  drawingsAreEditable(owner: DocumentOwner): boolean;
  // The drawings and groups an extraction copies from, or null when the layer is not readable.
  drawingContentOf(owner: DocumentOwner): CarriedDrawings | null;
  // A layer file changed on disk. Returns whether a loaded layer was replaced, so the canvas
  // needs redrawing.
  adoptWatchedLayer(layerPath: string, text: string | null): boolean;
  // Positional visuals of nodes about to be copied; null when there is nothing to carry.
  captureVisuals(owner: DocumentOwner, sources: FlowNode[]): CapturedVisuals | null;
  // Called inside the mutation that made `copies`, so the flow commit that follows carries the
  // layer write in the same undo step.
  applyCapturedVisuals(owner: DocumentOwner, copies: FlowNode[], captured: CapturedVisuals | null): void;
  // The same for regions, which are paired with their copies by position too.
  captureRegionVisuals(owner: DocumentOwner, sources: readonly ContextBlock[]): CapturedRegionVisuals | null;
  applyRegionVisuals(owner: DocumentOwner, copies: readonly ContextBlock[], captured: CapturedRegionVisuals | null): void;
  // The layer text for a document this editor is about to create from copies of `sources`
  // (paired by position, null where a source has no copy), the region looks it takes along
  // (filed by name, which an extraction keeps) and its drawings, or null when it has no visuals.
  layerTextForNewDocument(
    doc: FlowDocument,
    copies: (FlowNode | null)[],
    captured: CapturedVisuals | null,
    carried: CarriedDrawings,
    regions: CanvasLayer['regions'],
  ): string | null;
  // The region looks filed under `names` in the owner's layer, for a document about to take them.
  regionVisualsNamed(owner: DocumentOwner, names: readonly string[]): CanvasLayer['regions'];
}

export function createCanvasLayerSync(session: () => EditSession, layers: CanvasLayerStore): CanvasLayerSync {
  // The identities each document held at its last commit (or when it began being tracked).
  // Keyed by the document object: a re-parse is a new object with a fresh baseline.
  const baselines = new WeakMap<FlowDocument, DocumentIdentities>();
  // Layers a copy has written visuals to from inside a document's mutation, to be committed with
  // that document so the copy and its look are one undo step.
  const layersAwaitingACommit = new WeakSet<CanvasLayer>();
  // Layers that have been looked over once beside their document for looks an earlier outside
  // edit stranded. A layer read again — an undo, a watcher push — is a new object and looked over
  // again.
  const layersReadWithTheirDocument = new WeakSet<CanvasLayer>();

  const observer: FlowCommitObserver = {
    tracked(_path, doc) {
      if (!baselines.has(doc)) baselines.set(doc, documentIdentities(doc));
    },
    committing(path, doc, undoable) {
      const before = baselines.get(doc);
      const after = documentIdentities(doc);
      baselines.set(doc, after);
      const layer = layers.layerFor(path);
      if (!before || !layer) return;
      session().trackLayerWithBaseline(path, layer);
      const followedAnEdit = followIdentityChanges(layer, before, after);
      // The layer is written only when this commit has something of it to carry: an entry it
      // re-keyed, or the visuals a copy made inside the same mutation already put there. Most
      // commits move a node or change its text and carry nothing, and a layer is serialized
      // whole — every pasted image with it — to find out that it has not changed.
      if (!followedAnEdit && !layersAwaitingACommit.has(layer)) return;
      layersAwaitingACommit.delete(layer);
      const layerPath = canvasLayerPathOf(path);
      if (undoable) session().commit(layerPath);
      else session().commitWithoutUndo(layerPath);
    },
  };

  function layerDressing(path: string | null, doc: FlowDocument | null): CanvasLayer | null {
    const layer = layers.layerFor(path);
    if (layer && doc && !layersReadWithTheirDocument.has(layer)) {
      layersReadWithTheirDocument.add(layer);
      adoptOrphanedEdgeLooks(layer, doc);
    }
    return layer;
  }

  function followOutsideEditOf(path: string, before: FlowDocument, after: FlowDocument): boolean {
    const layer = layers.layerFor(path);
    if (!layer) return false;
    session().trackLayerWithBaseline(path, layer);
    if (!followOutsideEdit(layer, before, after)) return false;
    session().commitWithoutUndo(canvasLayerPathOf(path));
    session().forgetHistory();
    return true;
  }

  function layerAwaitsCommitOf(owner: DocumentOwner): boolean {
    const committed = baselines.get(owner.doc);
    const layer = layers.layerFor(owner.path);
    return committed != null && layer != null && identityChangesReachLayer(layer, committed, documentIdentities(owner.doc));
  }

  function editLayer(flowPath: string, mutation: (layer: CanvasLayer) => void): boolean {
    const layer = layers.layerFor(flowPath);
    if (!layer) return false;
    session().runAction(() => {
      session().trackLayerWithBaseline(flowPath, layer);
      mutation(layer);
      session().commit(canvasLayerPathOf(flowPath));
    });
    return true;
  }

  function setShape(owner: DocumentOwner, node: FlowNode, shape: NodeShape): boolean {
    const nodeId = node.id;
    return nodeId != null && editLayer(owner.path, (layer) => setNodeShape(layer, nodeId, shape));
  }

  function setTextSize(owner: DocumentOwner, node: FlowNode, textSize: NodeTextSize): boolean {
    const nodeId = node.id;
    return nodeId != null && editLayer(owner.path, (layer) => setNodeTextSize(layer, nodeId, textSize));
  }

  function setEdgeStyleOf(owner: DocumentOwner, edge: ModelEdge, patch: EdgeStylePatch): boolean {
    const key = edgeLayerKey(owner.doc, edge);
    return key != null && editLayer(owner.path, (layer) => setEdgeStyle(layer, key, patch, edge.kind));
  }

  function edgeLookOf(owner: DocumentOwner, edge: ModelEdge): EdgeVisual | null {
    const key = edgeLayerKey(owner.doc, edge);
    const look = key == null ? undefined : layers.layerFor(owner.path)?.edges[key];
    return look ? { ...look } : null;
  }

  function giveEdgeLook(owner: DocumentOwner, edge: ModelEdge, look: EdgeVisual, patch: EdgeStylePatch): boolean {
    const key = edgeLayerKey(owner.doc, edge);
    return key != null && editLayer(owner.path, (layer) => {
      layer.edges[key] = { ...look };
      setEdgeStyle(layer, key, patch, edge.kind);
    });
  }

  function setEdgeStyles(owner: DocumentOwner, edits: readonly { edge: ModelEdge; patch: EdgeStylePatch }[]): boolean {
    const keyed = edits.flatMap(({ edge, patch }) => {
      const key = edgeLayerKey(owner.doc, edge);
      return key == null ? [] : [{ key, patch, kind: edge.kind }];
    });
    if (keyed.length === 0) return false;
    return editLayer(owner.path, (layer) => {
      for (const { key, patch, kind } of keyed) setEdgeStyle(layer, key, patch, kind);
    });
  }

  function setRegionStyleOf(owner: DocumentOwner, block: ContextBlock, patch: RegionStylePatch): boolean {
    return editLayer(owner.path, (layer) => setRegionStyle(layer, block.name, patch));
  }

  function drawingsAreEditable(owner: DocumentOwner): boolean {
    const layer = layers.layerFor(owner.path);
    return layer != null && drawingListsAreEditable(layer);
  }

  function editDrawings(owner: DocumentOwner, edit: (layer: CanvasLayer) => void): boolean {
    return drawingsAreEditable(owner) && editLayer(owner.path, edit);
  }

  // A layer only matters once its .flow has been loaded; until then the next load reads the
  // file fresh. Like a document push, a tracked layer goes through the session, which cancels
  // any layer commit still pending against it. Text that is not a layer is never adopted as an
  // empty one: the session stops tracking it, so no edit overwrites the file before it is fixed.
  function adoptWatchedLayer(layerPath: string, text: string | null): boolean {
    const flowPath = flowPathOfCanvasLayer(layerPath);
    if (!layers.isLoaded(flowPath)) return false;
    if (canvasLayerIsUnreadable(text)) {
      session().forget(layerPath);
      layers.adoptUnreadable(flowPath);
    } else if (session().isTracking(layerPath)) {
      if (session().committedTextAt(layerPath) === text) return false;
      session().adoptLayerText(flowPath, text);
    } else {
      layers.adopt(flowPath, parseCanvasLayer(text));
    }
    return true;
  }

  function captureVisualsOf(owner: DocumentOwner, sources: FlowNode[]): CapturedVisuals | null {
    const layer = layers.layerFor(owner.path);
    if (!layer) return null;
    const captured = captureVisuals(layer, documentIdentities(owner.doc), sources);
    return capturedVisualsAreEmpty(captured) ? null : captured;
  }

  function applyCapturedVisualsTo(owner: DocumentOwner, copies: FlowNode[], captured: CapturedVisuals | null): void {
    if (!captured) return;
    const layer = layers.layerFor(owner.path);
    if (!layer) return;
    session().trackLayerWithBaseline(owner.path, layer);
    applyCapturedVisuals(layer, documentIdentities(owner.doc), copies, captured);
    layersAwaitingACommit.add(layer);
  }

  function captureRegionVisualsOf(owner: DocumentOwner, sources: readonly ContextBlock[]): CapturedRegionVisuals | null {
    const layer = layers.layerFor(owner.path);
    if (!layer) return null;
    const captured = captureRegionVisuals(layer, sources);
    return capturedRegionVisualsAreEmpty(captured) ? null : captured;
  }

  function applyRegionVisualsTo(owner: DocumentOwner, copies: readonly ContextBlock[], captured: CapturedRegionVisuals | null): void {
    if (!captured) return;
    const layer = layers.layerFor(owner.path);
    if (!layer) return;
    session().trackLayerWithBaseline(owner.path, layer);
    applyRegionVisuals(layer, copies, captured);
    layersAwaitingACommit.add(layer);
  }

  function regionVisualsNamed(owner: DocumentOwner, names: readonly string[]): CanvasLayer['regions'] {
    const layer = layers.layerFor(owner.path);
    const regions: CanvasLayer['regions'] = {};
    for (const name of names) {
      const entry = layer?.regions[name];
      if (entry) regions[name] = { ...entry };
    }
    return regions;
  }

  function layerTextForNewDocument(
    doc: FlowDocument,
    copies: (FlowNode | null)[],
    captured: CapturedVisuals | null,
    carried: CarriedDrawings,
    regions: CanvasLayer['regions'],
  ): string | null {
    const layer = emptyCanvasLayer();
    layer.regions = regions;
    layer.drawings = carried.drawings;
    layer.groups = carried.groups;
    if (captured) {
      const pairedCopies = copies.filter((copy): copy is FlowNode => copy != null);
      const pairedCaptured = captured.filter((_, index) => copies[index] != null);
      applyCapturedVisuals(layer, documentIdentities(doc), pairedCopies, pairedCaptured);
    }
    return serializeCanvasLayer(layer);
  }

  return {
    observer,
    layerDressing,
    followOutsideEdit: followOutsideEditOf,
    layerAwaitsCommitOf,
    shapeOf: (owner, node) => nodeShapeOf(layers.layerFor(owner.path), node.id),
    textSizeOf: (owner, node) => nodeTextSizeOf(layers.layerFor(owner.path), node.id),
    edgeStyleOf: (owner, edge) => edgeStyleOf(layers.layerFor(owner.path), edgeLayerKey(owner.doc, edge), edge.kind),
    regionStyleOf: (owner, block) => regionStyleOf(layers.layerFor(owner.path), block.name),
    setShape,
    setTextSize,
    setEdgeStyle: setEdgeStyleOf,
    edgeLookOf,
    giveEdgeLook,
    setEdgeStyles,
    setRegionStyle: setRegionStyleOf,
    editDrawings,
    drawingsAreEditable,
    drawingContentOf: (owner) => {
      const layer = layers.layerFor(owner.path);
      return layer ? { drawings: layer.drawings, groups: layer.groups } : null;
    },
    adoptWatchedLayer,
    captureVisuals: captureVisualsOf,
    applyCapturedVisuals: applyCapturedVisualsTo,
    captureRegionVisuals: captureRegionVisualsOf,
    applyRegionVisuals: applyRegionVisualsTo,
    regionVisualsNamed,
    layerTextForNewDocument,
  };
}
