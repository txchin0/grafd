// Inline expansion of subgraphs: a node whose `expand` points at a graph block or another
// .flow file can unfold that subgraph inside its own frame on the current canvas. This
// layer owns which nodes are unfolded, the open/close animation clock, fetching of
// external .flow documents, and the per-frame geometry pass: expanded frame rects, the
// transform that maps subgraph coordinates into a frame's interior, and the warp that carries
// everything around a growing frame out of its way (space-warp.ts).
//
// The open-set can be saved and restored via `openVisibleNodeIds` / `restoreOpen` (the
// app shell persists it in grafd.manifest.json). All derived geometry lives in
// `model.display`, which the canvas view prefers over a node's authored `pos`, so
// committed positions never change.

import {
  descriptionForNode,
  getProp,
  parseExpandLink,
  parseFlow,
  resolveLinkPath,
  resolvedExpandPath,
  type ContextBlock,
  type FlowDocument,
  type FlowNode,
  type Rect,
} from '../../shared/flow-format.js';
import * as FlowDoc from '../flow-doc.js';
import type { CanvasLayer } from '../../shared/canvas-layer.js';
import { dressModel } from '../model-visuals.js';
import type { FlowModel, GhostNode, ModelEdge } from '../flow-doc.js';
import {
  easeInOutCubic,
  lerp,
  rectCenter,
  rectContains,
  type Point,
} from '../geometry.js';
import { boundsOfRects, padRect } from '../../shared/rect-math.js';
import { drawingOffsetsUnder, type DrawingOffsets } from './drawing-displacement.js';
import type { SpaceWarp } from './space-warp.js';
import { layOutStretched, restingRegionsOf, type RestingRegion } from './stretched-layout.js';

export interface FrameTransform {
  scale: number;
  tx: number;
  ty: number;
}

export function transformPoint(point: Point, transform: FrameTransform): Point {
  return { x: point.x * transform.scale + transform.tx, y: point.y * transform.scale + transform.ty };
}

export function transformRect(rect: Rect, transform: FrameTransform): Rect {
  return {
    x: rect.x * transform.scale + transform.tx,
    y: rect.y * transform.scale + transform.ty,
    w: rect.w * transform.scale,
    h: rect.h * transform.scale,
  };
}

export function inverseTransformPoint(point: Point, transform: FrameTransform): Point {
  return { x: (point.x - transform.tx) / transform.scale, y: (point.y - transform.ty) / transform.scale };
}

export function inverseTransformRect(rect: Rect, transform: FrameTransform): Rect {
  return {
    x: (rect.x - transform.tx) / transform.scale,
    y: (rect.y - transform.ty) / transform.scale,
    w: rect.w / transform.scale,
    h: rect.h / transform.scale,
  };
}

// Applying `inner` then `outer`: the transform that maps the inner space straight to
// whatever space `outer` lands in.
export function composeTransforms(outer: FrameTransform, inner: FrameTransform): FrameTransform {
  return {
    scale: outer.scale * inner.scale,
    tx: inner.tx * outer.scale + outer.tx,
    ty: inner.ty * outer.scale + outer.ty,
  };
}

export interface InlineDiveAnchor {
  frame: Rect;
  transform: FrameTransform;
}

export interface FrameExpansion {
  subModel: FlowModel;
  frame: Rect;
  inner: Rect;
  transform: FrameTransform;
  alpha: number;
}

export interface DisplayGeometry {
  rects: Map<FlowNode, Rect>;
  expansions: Map<FlowNode, FrameExpansion>;
  // Set only while something is unfolded in the graph. What the canvas shows then differs from what
  // the file lays out, by exactly this warp.
  warp?: SpaceWarp;
  regions?: Map<ContextBlock, Rect>;
  ghosts?: Map<GhostNode, Rect>;
  drawingOffsets?: DrawingOffsets;
}

export interface NodeLocus {
  model: FlowModel;
  transform: FrameTransform;
  host: FlowNode | null;
}

// An unfolded frame as a place things can be created in: the subgraph it shows, the
// world-space region that means "inside this subgraph", and the transform between the two.
export interface FrameTarget {
  host: FlowNode;
  model: FlowModel;
  transform: FrameTransform;
  interior: Rect;
}

export interface DocumentOwner {
  doc: FlowDocument;
  path: string;
}

// A description being typed in place, not yet written, and the rectangle its node needs to show it.
export interface TypedDescription {
  nodeId: string;
  description: string | null;
  rect: Rect;
}

export interface LayoutOptions {
  // Leaves the drawings where the last pass showed them, while a gesture is under way: which node a
  // drawing sits beside is read from the file, and a node dragged past would otherwise pick up and
  // drop the drawings on its way.
  holdDrawings?: boolean;
  // The regions as they would be if the gesture under way were let go now, so what is dragged is
  // shown where it will stay.
  restingRegions?: (model: FlowModel) => RestingRegion[];
}

interface ToggleEntry {
  targetOpen: boolean;
  startTime: number;
  startProgress: number;
}

interface ExternalDocEntry {
  // The key this entry is currently cached under. A rename re-keys the entry while its load
  // is in flight, so the settle handler has to write back to the current key rather than the
  // one the fetch was started with.
  key?: string;
  doc?: FlowDocument;
  loading?: boolean;
  missing?: boolean;
  // The file could not be read, which says nothing about whether it is there: it is asked for
  // again once the workspace answers (retryUnreadDocuments).
  unread?: boolean;
  loadPromise?: Promise<FlowDocument | null>;
}

export const TOGGLE_DURATION_MS = 380;
const FRAME_HEADER_HEIGHT = 30;
const FRAME_PADDING = 16;
const CONTENT_MARGIN = 36;
const MAX_INNER_SIZE = { w: 680, h: 500 };
const EMPTY_CONTENT_SIZE = { w: 320, h: 180 };

export class ExpansionLayer {
  private readonly entries = new Map<string, ToggleEntry>();
  private readonly subModels = new Map<string, FlowModel>();
  private readonly externalDocs = new Map<string, ExternalDocEntry>();
  private readonly onNeedsRender: () => void;
  private readonly readExternalFile: (path: string) => Promise<string | null>;
  private readonly layerFor: (path: string | null) => CanvasLayer | null;
  private readonly loadCanvasLayer: (path: string) => Promise<unknown>;
  private typed: TypedDescription | null = null;
  private readonly onDocumentShown: (path: string, doc: FlowDocument) => void;
  private topModel: FlowModel | null = null;
  // Parents precede their children, so a reverse scan finds the innermost frame first.
  private frames: FrameTarget[] = [];
  locus: Map<FlowNode, NodeLocus> | null = null;

  constructor({
    onNeedsRender,
    readExternalFile,
    layerFor = () => null,
    loadCanvasLayer = () => Promise.resolve(),
    onDocumentShown = () => {},
  }: {
    onNeedsRender: () => void;
    readExternalFile: (path: string) => Promise<string | null>;
    // The canvas layer that dresses a file's sub-models.
    layerFor?: (path: string | null) => CanvasLayer | null;
    // An external document is published only once its canvas layer has loaded too, so the
    // first edit to it already has the layer its commits re-key.
    loadCanvasLayer?: (path: string) => Promise<unknown>;
    // An external document is about to be drawn unfolded, and so be within reach of every gesture.
    // Told each time its sub-model is built, before anything can have edited it.
    onDocumentShown?: (path: string, doc: FlowDocument) => void;
  }) {
    this.onNeedsRender = onNeedsRender;
    this.readExternalFile = readExternalFile;
    this.layerFor = layerFor;
    this.loadCanvasLayer = loadCanvasLayer;
    this.onDocumentShown = onDocumentShown;
  }

  // Forgets everything session-local — open frames, cached documents and sub-models — when
  // the app switches to another workspace, where the same paths mean different files.
  reset(): void {
    this.entries.clear();
    this.subModels.clear();
    this.externalDocs.clear();
    this.typed = null;
    this.topModel = null;
    this.locus = null;
    this.frames = [];
  }

  isOpen(nodeId: string | null): boolean {
    if (nodeId == null) return false;
    return this.entries.get(nodeId)?.targetOpen ?? false;
  }

  // Open node ids currently visible in the active flow's rendered hierarchy (top-level and
  // inside open frames at any depth). Scoped via the loci map, not the global entries map.
  openVisibleNodeIds(): string[] {
    if (!this.locus) return [];
    const ids: string[] = [];
    for (const node of this.locus.keys()) {
      if (node.id && this.entries.get(node.id)?.targetOpen) ids.push(node.id);
    }
    return ids;
  }

  // Seed ids as fully open (progress 1) with no animation. The next layout pass realizes
  // frames; nested/external entries activate as their sub-models become available.
  restoreOpen(nodeIds: string[]): void {
    const now = performance.now();
    for (const id of nodeIds) {
      this.entries.set(id, { targetOpen: true, startTime: now, startProgress: 1 });
    }
    this.onNeedsRender();
  }

  // Loci map every node visible on the canvas — top-level and inside unfolded frames, at
  // any depth — to its owning model, the composed local→world transform, and the frame
  // host it lives under. Rebuilt by the canvas after each geometry pass, it is what lets
  // pointer interaction and editing treat embedded subgraph nodes like ordinary nodes.
  collectLoci(topModel: FlowModel): void {
    this.topModel = topModel;
    this.locus = new Map();
    this.frames = [];
    this.addLoci(topModel, { scale: 1, tx: 0, ty: 0 }, null);
  }

  private addLoci(model: FlowModel, transform: FrameTransform, host: FlowNode | null): void {
    for (const node of model.nodes) this.locus!.set(node, { model, transform, host });
    if (!model.display) return;
    for (const [frameHost, expansion] of model.display.expansions) {
      const frameTransform = composeTransforms(transform, expansion.transform);
      this.frames.push({
        host: frameHost,
        model: expansion.subModel,
        transform: frameTransform,
        interior: transformRect(expansion.inner, transform),
      });
      this.addLoci(expansion.subModel, frameTransform, frameHost);
    }
  }

  // The subgraph a world point falls in, innermost first, or null for the top-level graph.
  frameAt(world: Point): FrameTarget | null {
    for (let index = this.frames.length - 1; index >= 0; index -= 1) {
      const frame = this.frames[index];
      if (rectContains(frame.interior, world)) return frame;
    }
    return null;
  }

  // Every unfolded frame on the canvas, outermost first.
  openFrames(): readonly FrameTarget[] {
    return this.frames;
  }

  frameFor(host: FlowNode): FrameTarget | null {
    return this.frames.find((frame) => frame.host === host) ?? null;
  }

  // Loci are collected by the render loop. Before the first pass there is no visibility
  // information at all — which is a different thing from "this node is not visible", and
  // callers that hide unlocated nodes have to tell the two apart.
  hasLoci(): boolean {
    return this.locus != null;
  }

  locusOf(node: FlowNode): NodeLocus | null {
    return this.locus?.get(node) ?? null;
  }

  modelOf(node: FlowNode): FlowModel | null {
    return this.locusOf(node)?.model ?? null;
  }

  scaleOf(node: FlowNode): number {
    return this.locusOf(node)?.transform.scale ?? 1;
  }

  hostOf(node: FlowNode): FlowNode | null {
    return this.locusOf(node)?.host ?? null;
  }

  // The frame hosts a node sits inside, outermost first — the levels a full-page dive into
  // that node skips over, and so the breadcrumb crumbs it has to synthesize. Empty for a
  // node in the top-level model.
  ancestorHosts(node: FlowNode): FlowNode[] {
    const hosts: FlowNode[] = [];
    for (let host = this.hostOf(node); host; host = this.hostOf(host)) hosts.unshift(host);
    return hosts;
  }

  // World-space anchor for diving into an already-unfolded frame at any depth: the frame's
  // warped rect and its subgraph→world transform, both composed through the node's locus so
  // the dive starts from exactly what is on screen. Null when the node is not unfolded.
  diveAnchor(node: FlowNode): InlineDiveAnchor | null {
    const locus = this.locusOf(node);
    if (!locus) return null;
    const expansion = locus.model.display?.expansions.get(node);
    if (!expansion) return null;
    const warpedFrame = locus.model.display!.rects.get(node) ?? expansion.frame;
    return {
      frame: transformRect(warpedFrame, locus.transform),
      transform: composeTransforms(locus.transform, expansion.transform),
    };
  }

  isEmbedded(node: FlowNode): boolean {
    const locus = this.locusOf(node);
    return locus != null && locus.model !== this.topModel;
  }

  ownerOf(node: FlowNode): DocumentOwner | null {
    for (const [path, entry] of this.externalDocs) {
      if (entry.doc && FlowDoc.allNodes(entry.doc).includes(node)) return { doc: entry.doc, path };
    }
    return null;
  }

  findNodeById(nodeId: string): FlowNode | null {
    for (const entry of this.externalDocs.values()) {
      if (!entry.doc) continue;
      const node = FlowDoc.findNodeById(entry.doc, nodeId);
      if (node) return node;
    }
    return null;
  }

  findEdgeWhere(matches: (edge: ModelEdge) => boolean): ModelEdge | null {
    for (const model of this.subModels.values()) {
      const edge = model.edges?.find(matches);
      if (edge) return edge;
    }
    return null;
  }

  toggle(node: FlowNode): void {
    if (!node.id) return;
    const now = performance.now();
    const existing = this.entries.get(node.id);
    if (existing) {
      existing.startProgress = this.progressOf(existing, now);
      existing.startTime = now;
      existing.targetOpen = !existing.targetOpen;
    } else {
      this.entries.set(node.id, { targetOpen: true, startTime: now, startProgress: 0 });
    }
    this.onNeedsRender();
  }

  collapseFrom(node: FlowNode): void {
    if (!node.id) return;
    this.entries.set(node.id, { targetOpen: false, startTime: performance.now(), startProgress: 1 });
    this.onNeedsRender();
  }

  discardToggle(nodeId: string): void {
    this.entries.delete(nodeId);
    this.subModels.delete(nodeId);
  }

  invalidateSubModels(): void {
    this.subModels.clear();
  }

  watchesPath(path: string): boolean {
    return this.externalDocs.has(path);
  }

  documentAt(path: string): FlowDocument | null {
    return this.externalDocs.get(path)?.doc ?? null;
  }

  loadedDocuments(): DocumentOwner[] {
    const loaded: DocumentOwner[] = [];
    for (const [path, entry] of this.externalDocs) {
      if (entry.doc) loaded.push({ doc: entry.doc, path });
    }
    return loaded;
  }

  ensureDocument(path: string): Promise<FlowDocument | null> {
    const cached = this.externalDocs.get(path);
    if (cached?.doc) return Promise.resolve(cached.doc);
    if (cached?.missing || cached?.unread) return Promise.resolve(null);
    if (cached?.loadPromise) return cached.loadPromise;
    this.externalDoc(path);
    return this.externalDocs.get(path)?.loadPromise ?? Promise.resolve(null);
  }

  // Whether a node's `expand` names a file or a `graph:` block that is not there. A file still being
  // fetched is not known to be missing.
  targetIsMissing(node: FlowNode, model: FlowModel): boolean {
    const expandValue = getProp(node, 'expand');
    if (!expandValue) return false;
    const path = resolvedExpandPath(expandValue, model.sourcePath);
    if (path != null) return this.fileIsMissing(path);
    return !FlowDoc.graphBlockNames(model.sourceDoc).includes(expandValue);
  }

  fileIsMissing(path: string): boolean {
    return this.externalDocs.get(path)?.missing ?? false;
  }

  // Whether a node has to say its link is broken. A frame left open on a `graph:` block that went
  // away is empty rather than broken: the first thing made in it makes the block again.
  linkIsBroken(node: FlowNode, model: FlowModel): boolean {
    return this.targetIsMissing(node, model) && !model.display?.expansions.has(node);
  }

  // The file was deleted: its frames close, and the nodes expanding it say it is missing. Which
  // nodes were unfolded is kept, so its frames are back if the file is.
  markMissing(path: string): void {
    this.externalDocs.set(path, { key: path, missing: true });
    this.subModels.clear();
    this.onNeedsRender();
  }

  // Files that exist after all — created, renamed here or restored since they were looked for.
  forgetMissing(paths: readonly string[]): void {
    this.dropEntriesWhere((path, entry) => Boolean(entry.missing) && paths.includes(path));
  }

  retryUnreadDocuments(): void {
    this.dropEntriesWhere((_path, entry) => Boolean(entry.unread));
  }

  private dropEntriesWhere(matches: (path: string, entry: ExternalDocEntry) => boolean): void {
    const dropped = [...this.externalDocs].filter(([path, entry]) => matches(path, entry));
    if (dropped.length === 0) return;
    for (const [path] of dropped) this.externalDocs.delete(path);
    this.onNeedsRender();
  }

  expandDocumentFor(node: FlowNode, containingPath: string | null): FlowDocument | null {
    const path = resolvedExpandPath(getProp(node, 'expand'), containingPath);
    return path ? this.documentAt(path) : null;
  }

  // A node's description, which for an external expand lives in the target document's
  // preamble rather than on the node — so resolving it needs the expand-document cache.
  descriptionFor(node: FlowNode, containingPath: string | null): string | null {
    if (node.id && this.typed?.nodeId === node.id) return this.typed.description;
    return descriptionForNode(node, this.expandDocumentFor(node, containingPath)) || null;
  }

  // Shows a node with the description being typed into it, at the size that takes, until told null.
  previewDescription(typed: TypedDescription | null): void {
    this.typed = typed;
  }


  adoptExternalText(path: string, text: string): void {
    const doc = parseFlow(text);
    FlowDoc.assignMissingIds(doc);
    this.externalDocs.set(path, { doc });
    this.subModels.clear();
    this.onNeedsRender();
  }

  // Cache an already-parsed document by identity so an open file's `state.doc` and the
  // expand-target cache stay the same object — edits remain visible through documentAt
  // after navigation, and description writes never serialize a stale prefetch snapshot.
  adoptDocument(path: string, doc: FlowDocument): void {
    this.externalDocs.set(path, { doc });
    this.subModels.clear();
  }

  // A file was renamed: move its cached entry — document, load state, in-flight load promise —
  // wholesale, so the new path resolves to the same object the old one did.
  retargetPath(from: string, to: string): void {
    this.forgetMissing([to]);
    const entry = this.externalDocs.get(from);
    if (!entry) return;
    this.externalDocs.delete(from);
    entry.key = to;
    this.externalDocs.set(to, entry);
    this.subModels.clear();
  }

  private progressOf(entry: ToggleEntry, now: number): number {
    const elapsed = Math.min(1, (now - entry.startTime) / TOGGLE_DURATION_MS);
    const target = entry.targetOpen ? 1 : 0;
    return entry.startProgress + (target - entry.startProgress) * elapsed;
  }

  // Called from the canvas render loop each frame. Attaches `display` geometry to the model
  // (recursing into unfolded subgraphs) and reports whether any animation is still running.
  //
  layout(model: FlowModel, now: number, options: LayoutOptions = {}): { animating: boolean } {
    const { holdDrawings = false, restingRegions = restingRegionsOf } = options;
    const heldDrawingOffsets = holdDrawings ? model.display?.drawingOffsets ?? null : null;
    const display: DisplayGeometry = { rects: new Map(), expansions: new Map() };
    model.display = display;
    let animating = false;

    // Prefetch every visible external expand so preamble fields (e.g. description) can paint
    // on collapsed nodes without waiting for the user to unfold the frame.
    this.prefetchExternalExpands(model);

    for (const node of model.nodes) {
      if (!node.id) continue;
      const entry = this.entries.get(node.id);
      if (!entry) continue;
      if (!getProp(node, 'expand')) {
        this.entries.delete(node.id);
        continue;
      }
      const progress = this.progressOf(entry, now);
      if (!entry.targetOpen && progress <= 0.001) {
        this.entries.delete(node.id);
        this.subModels.delete(node.id);
        continue;
      }
      if (progress !== (entry.targetOpen ? 1 : 0)) animating = true;

      const subModel = this.resolveSubModel(model, node);
      if (!subModel) continue;
      if (this.layout(subModel, now, options).animating) animating = true;

      const expansion = this.expansionGeometry(node, subModel, easeInOutCubic(progress));
      display.expansions.set(node, expansion);
      display.rects.set(node, expansion.frame);
    }

    this.showTypedDescription(model, display);
    this.applyWarp(model, display, restingRegions, heldDrawingOffsets);
    return { animating };
  }

  private showTypedDescription(model: FlowModel, display: DisplayGeometry): void {
    if (!this.typed) return;
    for (const node of model.nodes) {
      if (node.id === this.typed.nodeId && !display.rects.has(node)) display.rects.set(node, { ...this.typed.rect });
    }
  }

  private expansionGeometry(node: FlowNode, subModel: FlowModel, eased: number): FrameExpansion {
    const pos = node.pos!;
    const content = subModelBounds(subModel);
    const contentScale = Math.min(1, MAX_INNER_SIZE.w / content.w, MAX_INNER_SIZE.h / content.h);
    const targetW = Math.max(pos.w, content.w * contentScale + FRAME_PADDING * 2);
    const targetH = Math.max(pos.h, content.h * contentScale + FRAME_HEADER_HEIGHT + FRAME_PADDING);
    const center = rectCenter(pos);
    const frameW = lerp(pos.w, targetW, eased);
    const frameH = lerp(pos.h, targetH, eased);
    const frame: Rect = {
      x: center.x - frameW / 2,
      y: center.y - frameH / 2,
      w: frameW,
      h: frameH,
    };

    const inner: Rect = {
      x: frame.x + FRAME_PADDING,
      y: frame.y + FRAME_HEADER_HEIGHT,
      w: Math.max(1, frame.w - FRAME_PADDING * 2),
      h: Math.max(1, frame.h - FRAME_HEADER_HEIGHT - FRAME_PADDING),
    };
    const scale = Math.min(inner.w / content.w, inner.h / content.h);
    const transform: FrameTransform = {
      scale,
      tx: inner.x + (inner.w - content.w * scale) / 2 - content.x * scale,
      ty: inner.y + (inner.h - content.h * scale) / 2 - content.y * scale,
    };
    return { subModel, frame, inner, transform, alpha: eased };
  }

  // Makes room for the unfolded frames (stretched-layout.ts). A frame, which grows about its host's
  // centre, moves over whole, so its inner geometry shifts by the same delta to keep drawing,
  // hit-testing and selection in agreement.
  private applyWarp(
    model: FlowModel,
    display: DisplayGeometry,
    restingRegions: (model: FlowModel) => RestingRegion[],
    heldDrawingOffsets: DrawingOffsets | null,
  ): void {
    if (display.expansions.size === 0) {
      // The frame around this graph is as large as what it holds, regions included, so it too has to
      // be measured as letting go would leave it.
      if (model.embedded) display.regions = new Map(restingRegions(model).map(({ block, frame }) => [block, frame]));
      return;
    }
    // Nothing but a description being typed has given a folded node a rectangle of its own yet.
    const nodes = new Map(model.nodes.map((node) => [node, display.expansions.has(node) ? node.pos! : display.rects.get(node) ?? node.pos!]));
    const frames = new Map([...display.expansions].map(([host, { frame }]) => [host, { w: frame.w, h: frame.h }]));
    const { warp, rects, regions } = layOutStretched({ nodes, frames, regions: restingRegions(model) });
    display.warp = warp;
    display.regions = regions;
    for (const [node, rect] of rects) {
      const expansion = display.expansions.get(node);
      if (expansion) moveFrameTo(expansion, rect);
      else display.rects.set(node, rect);
    }
    display.ghosts = new Map(model.ghosts.map((ghost) => [ghost, warp.carried(ghost.pos)]));
    display.drawingOffsets = heldDrawingOffsets ?? drawingOffsetsUnder(model, nodes, display);
  }

  private resolveSubModel(model: FlowModel, node: FlowNode): FlowModel | null {
    const cached = this.subModels.get(node.id!);
    if (cached) return cached;
    const expandValue = getProp(node, 'expand');
    const subModel = this.buildSubModel(model, expandValue!);
    if (!subModel) return null;
    dressModel(subModel, this.layerFor(subModel.sourcePath));
    subModel.embedded = true;
    this.subModels.set(node.id!, subModel);
    return subModel;
  }

  private buildSubModel(model: FlowModel, expandValue: string): FlowModel | null {
    const link = parseExpandLink(expandValue);
    if (!link) {
      if (!FlowDoc.graphBlockNames(model.sourceDoc).includes(expandValue)) {
        return withSource(emptyModel(model.sourceDoc, expandValue), model.sourceDoc, model.sourcePath);
      }
      return withSource(FlowDoc.buildModel(model.sourceDoc, expandValue), model.sourceDoc, model.sourcePath);
    }
    const path = resolveLinkPath(model.sourcePath, link.path);
    const doc = this.externalDoc(path);
    if (!doc) return null;
    this.onDocumentShown(path, doc);
    return withSource(FlowDoc.buildModel(doc, null), doc, path);
  }

  private prefetchExternalExpands(model: FlowModel): void {
    for (const node of model.nodes) {
      const path = resolvedExpandPath(getProp(node, 'expand'), model.sourcePath);
      if (path) this.externalDoc(path);
    }
  }

  private externalDoc(path: string): FlowDocument | null {
    const cached = this.externalDocs.get(path);
    if (cached) return cached.doc ?? null;
    const entry: ExternalDocEntry = { key: path, loading: true };
    const layerLoaded = this.loadCanvasLayer(path).catch(() => undefined);
    entry.loadPromise = Promise.all([this.readExternalFile(path), layerLoaded])
      .then(([text]) => {
        // A later adoptDocument (open file) or adoptExternalText (watcher) may have replaced
        // this entry, a deletion marked it missing, or a rename re-keyed it while the fetch was
        // in flight — so settle under the key it currently holds and never clobber a replacement.
        const key = entry.key ?? path;
        const current = this.externalDocs.get(key);
        if (current !== entry) return current?.doc ?? null;
        if (text == null) {
          this.markMissing(key);
          return null;
        }
        this.adoptExternalText(key, text);
        return this.documentAt(key);
      })
      .catch(() => {
        const key = entry.key ?? path;
        if (this.externalDocs.get(key) === entry) this.externalDocs.set(key, { key, unread: true });
        return null;
      });
    this.externalDocs.set(path, entry);
    return null;
  }
}

function withSource(model: FlowModel, doc: FlowDocument, path: string | null): FlowModel {
  model.sourceDoc = doc;
  model.sourcePath = path;
  return model;
}

function emptyModel(doc: FlowDocument, scopeName: string | null): FlowModel {
  return {
    nodes: [],
    edges: [],
    ghosts: [],
    contexts: [],
    nodesByName: new Map(),
    traits: new Map(),
    sourceDoc: doc,
    sourcePath: null,
    sourceScope: scopeName,
  };
}

// A model and every sub-model unfolded inside it, outermost first. Each keeps its own
// coordinates, so a caller measuring geometry must stay within one model at a time.
export function modelsOnScreen(model: FlowModel): FlowModel[] {
  const models = [model];
  for (const expansion of model.display?.expansions.values() ?? []) {
    models.push(...modelsOnScreen(expansion.subModel));
  }
  return models;
}

export function subModelBounds(subModel: FlowModel): Rect {
  const bounds = boundsOfRects(FlowDoc.displayRects(subModel));
  if (!bounds) return { x: 0, y: 0, ...EMPTY_CONTENT_SIZE };
  return padRect(bounds, CONTENT_MARGIN);
}

function moveFrameTo(expansion: FrameExpansion, { x, y }: Point): void {
  const { frame, inner, transform } = expansion;
  const dx = x - frame.x;
  const dy = y - frame.y;
  frame.x = x;
  frame.y = y;
  inner.x += dx;
  inner.y += dy;
  transform.tx += dx;
  transform.ty += dy;
}
