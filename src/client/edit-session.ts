// The workspace's edit pipeline: every .flow document an edit can reach — the open file and
// any external file unfolded inside a frame — is tracked here with its last committed text,
// its own debounce timer, and one shared undo history.
//
// There is deliberately no separate path for the open file. An edit inside a frame lands in
// that frame's (possibly external) document, so undo has to span every document an action
// could touch; treating them uniformly is also what makes two invariants enforceable in a
// single place:
//
//   Parse identity — `adoptText` is the only thing that parses a tracked document, and it
//   hands the resulting object straight to the expansion cache. The open file's document and
//   `documentAt(openPath)` are therefore always the same object, never two copies of one file
//   that drift apart as edits land on whichever one the caller happened to hold.
//
//   No resurrection — a pending commit stores only its path. The document is re-read from the
//   registry when the timer fires, and registering a replacement cancels the timer outright,
//   so a document replaced by a watcher push, an undo, or a file switch can never be
//   serialized back over the content that replaced it.
//
//   One action, one undo step — the unit of undo is the action the user took, not the commit.
//   A rename ripples into every file that names the node; a region gesture writes the block, the
//   members and the `inherits` of what they expand into. Undoing those one document at a time
//   would walk through states no user asked for, where one file has been renamed and the rest
//   still name what it used to be called. `runAction` marks the boundary and every commit inside
//   it records into one step.
//
//   A state to go back to — a document is tracked before anything can edit it: the open one when
//   it opens, one unfolded in a frame when the frame is first drawn, any other just ahead of the
//   edit. A drag moves things in place and only says so once it is over, so a document first
//   tracked then would have lost the state an undo has to restore.
//
//   One edit at a time — an edit waiting to be written, or still being made (`holdOpen`), is
//   finished before the next one changes anything, so no step ever holds two of them and steps
//   stand in the order they were made.
//
// A step holds the pre-action text of exactly the documents that action changed, recorded as
// each one is first written rather than snapshotted up front. An action that loads a file it
// has never seen — the workspace-wide rename does — would otherwise leave that file out of the
// step that has to restore it.
//
// Each .flow's canvas layer (`<file>.flow.canvas.json`) is tracked here too, under its own path,
// so an action that edits a graph and its visuals is one undo step. A layer is the one document
// whose file may legitimately not exist — an empty layer is deleted, not written — so "no file"
// is a state history records and undo restores by deleting the file again.

import {
  canvasLayerPathOf,
  flowPathOfCanvasLayer,
  isCanvasLayerPath,
  parseCanvasLayer,
  serializeCanvasLayer,
  type CanvasLayer,
} from '../shared/canvas-layer.js';
import { parseFlow, serializeFlow, type FlowDocument } from '../shared/flow-format.js';
import * as FlowDoc from './flow-doc.js';

export type CommitTiming = 'debounce' | 'now';

export const COMMIT_DEBOUNCE_MS = 300;
// How long an edit held open waits for more of itself. Longer than a keyboard takes to begin
// repeating a key held down, so holding one is a single run.
export const HELD_EDIT_IDLE_MS = 600;
const UNDO_LIMIT = 100;

type ActionId = number;

// What a document's file held: its text, or no file at all (a canvas layer with nothing in it).
export const ABSENT_FILE = Symbol('absent file');
type FileState = string | typeof ABSENT_FILE;

// One undo step: the state each document the action changed had before it ran.
interface HistoryStep {
  action: ActionId;
  before: Map<string, FileState>;
}

// The rest of an action, carried across an await. A ripple resolves in a later turn, by which
// time an undo or a watcher push may have re-parsed the documents it set out to rewrite; the
// work it carries then describes a state that no longer exists.
export interface ActionContinuation {
  /** Runs `body` in the action that opened it, or not at all if that state is gone. */
  resume<T>(body: () => T): T | undefined;
}

type TrackedContent = { kind: 'flow'; doc: FlowDocument } | { kind: 'layer'; layer: CanvasLayer };

interface TrackedDocument {
  content: TrackedContent;
  committed: FileState;
  // The file still holds what was read, which says the same as `committed` in another form —
  // other line endings, or without the ids and layout the editor assigns on load. The next
  // commit writes the canonical text, but records no undo step for it: undoing it would only
  // restore the old form, which the following commit writes again.
  fileUnnormalized?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  // The action a debounced commit was scheduled by, so the write it makes 300ms later still
  // lands in that action's step rather than in one of its own.
  pendingAction?: ActionId | null;
}

// The canvas layer keys visuals by node ids and edge keys, which an edit to the .flow can change.
// The session reports when a flow document starts being tracked — the identities it holds then
// are the baseline — and just before each of its commits, so the layer can follow the edit.
export interface FlowCommitObserver {
  tracked(path: string, doc: FlowDocument): void;
  committing(path: string, doc: FlowDocument, undoable: boolean): void;
}

export interface EditSessionOptions {
  writeFile(path: string, text: string): void;
  deleteFile(path: string): void;
  // Publishes a freshly parsed document to the expansion cache by identity. See the parse
  // identity note above.
  adoptDocument(path: string, doc: FlowDocument): void;
  // The same for a canvas layer, keyed by the .flow it belongs to.
  adoptLayer(flowPath: string, layer: CanvasLayer): void;
  // Re-keys a document entry in the expansion cache (and its layer) after its file was renamed,
  // so the caches and the tracked-document map stay the same objects under the new path.
  retargetDocument(from: string, to: string): void;
  observer?: FlowCommitObserver;
  debounceMs?: number;
}

export class EditSession {
  private readonly tracked = new Map<string, TrackedDocument>();
  private readonly undoStack: HistoryStep[] = [];
  private readonly redoStack: HistoryStep[] = [];
  private readonly writeFile: (path: string, text: string) => void;
  private readonly deleteFile: (path: string) => void;
  private readonly adoptDocument: (path: string, doc: FlowDocument) => void;
  private readonly adoptLayer: (flowPath: string, layer: CanvasLayer) => void;
  private readonly retargetDocument: (from: string, to: string) => void;
  private readonly observer: FlowCommitObserver | null;
  private readonly debounceMs: number;
  // Every wholesale replacement of a tracked document bumps this, so a continuation that finds
  // it moved knows the documents it described are gone.
  private replacements = 0;
  private nextActionId = 1;
  private currentAction: ActionId | null = null;
  private held: { finish: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor({
    writeFile,
    deleteFile,
    adoptDocument,
    adoptLayer,
    retargetDocument,
    observer,
    debounceMs = COMMIT_DEBOUNCE_MS,
  }: EditSessionOptions) {
    this.writeFile = writeFile;
    this.deleteFile = deleteFile;
    this.adoptDocument = adoptDocument;
    this.adoptLayer = adoptLayer;
    this.retargetDocument = retargetDocument;
    this.observer = observer ?? null;
    this.debounceMs = debounceMs;
  }

  // Marks one user action. Every commit made while it runs — in this document and in every
  // other one the action reaches — records into a single undo step. Nesting joins the action
  // already running, so an action assembled from smaller ones stays one step.
  runAction<T>(body: () => T): T {
    if (this.currentAction != null) return body();
    this.settle();
    return this.runInAction(this.nextActionId++, body);
  }

  // Runs one edit to a document. An edit written at once is an action. One that waits on the
  // debounce is typing: it joins the typing before it, and anything else pending is settled first.
  runEdit(timing: CommitTiming, edit: () => void): void {
    if (this.currentAction == null && timing === 'debounce') {
      this.finishHeldEdit();
      this.commitPendingWhere((action) => action != null);
      edit();
      return;
    }
    this.runAction(edit);
  }

  // Finishes whatever edit is still under way or waiting to be written, each as the step it is.
  // Anything about to change a document in place calls this first; a change made while an earlier
  // one was pending would be written, and undone, as part of it.
  settle(): void {
    this.finishHeldEdit();
    this.commitPendingWhere(() => true);
  }

  // Keeps an edit made of quick repeats — a run of arrow-key presses — open until they stop.
  // `finish` writes it. It runs once: when nothing has held it again for a while, or as soon as
  // anything else is about to be edited, undone or read back.
  holdOpen(finish: () => void): void {
    clearTimeout(this.held?.timer);
    this.held = { finish, timer: setTimeout(() => this.finishHeldEdit(), HELD_EDIT_IDLE_MS) };
  }

  private finishHeldEdit(): void {
    const held = this.held;
    if (!held) return;
    clearTimeout(held.timer);
    this.held = null;
    held.finish();
  }

  private commitPendingWhere(matches: (action: ActionId | null) => boolean): void {
    for (const [path, entry] of [...this.tracked]) {
      if (entry.timer !== undefined && matches(entry.pendingAction ?? null)) this.commitPending(path);
    }
  }

  // Hands the rest of the current action to work that finishes in a later turn. Called outside
  // an action it opens one, so a continuation's own writes still coalesce.
  suspendAction(): ActionContinuation {
    const action = this.currentAction ?? this.nextActionId++;
    const generation = this.replacements;
    return {
      resume: <T>(body: () => T): T | undefined => {
        this.finishHeldEdit();
        if (generation !== this.replacements) return undefined;
        return this.runInAction(action, body);
      },
    };
  }

  documentAt(path: string): FlowDocument | null {
    const content = this.tracked.get(path)?.content;
    return content?.kind === 'flow' ? content.doc : null;
  }

  layerAt(flowPath: string): CanvasLayer | null {
    const content = this.tracked.get(canvasLayerPathOf(flowPath))?.content;
    return content?.kind === 'layer' ? content.layer : null;
  }

  // Null for an untracked path and a layer with no file alike.
  committedTextAt(path: string): string | null {
    const committed = this.tracked.get(path)?.committed;
    return typeof committed === 'string' ? committed : null;
  }

  isTracking(path: string): boolean {
    return this.tracked.has(path);
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  // Parse `text` and install it as the document at `path`, replacing whatever was there. As with
  // a layer, the committed state is the canonical serialization rather than the text read.
  adoptText(path: string, text: string): FlowDocument {
    const doc = parseFlow(text);
    FlowDoc.assignMissingIds(doc);
    FlowDoc.ensureLayoutEverywhere(doc);
    const committed = serializeFlow(doc);
    this.replace(path, { content: { kind: 'flow', doc }, committed, fileUnnormalized: committed !== text });
    this.adoptDocument(path, doc);
    this.observer?.tracked(path, doc);
    return doc;
  }

  // Parse a canvas layer's file text — null when there is no file — and install it as the layer
  // of `flowPath`, replacing whatever was there. The committed state is the layer's canonical
  // serialization rather than the text read: a hand-written or older layer would otherwise
  // compare as changed at the next flush and be rewritten as an edit of its own — one that
  // lands on the undo stack and clears redo.
  adoptLayerText(flowPath: string, text: string | null): CanvasLayer {
    const layer = parseCanvasLayer(text);
    const committed = serializeCanvasLayer(layer) ?? ABSENT_FILE;
    this.replace(canvasLayerPathOf(flowPath), { content: { kind: 'layer', layer }, committed });
    this.adoptLayer(flowPath, layer);
    return layer;
  }

  // Register a document loaded by someone else (the expansion layer's lazy fetch) before anything
  // can mutate it, so its pre-edit text becomes the baseline the first undo restores. Laid out
  // first, as every commit is: a baseline without the positions the editor gives on load would
  // make an edit of them.
  trackWithBaseline(path: string, doc: FlowDocument): void {
    if (this.tracked.has(path)) return;
    FlowDoc.ensureLayoutEverywhere(doc);
    this.tracked.set(path, { content: { kind: 'flow', doc }, committed: serializeFlow(doc) });
    this.observer?.tracked(path, doc);
  }

  // The layer counterpart of trackWithBaseline: called before the layer is mutated, so its
  // current content — no file at all, when it is empty — is what the first undo restores.
  trackLayerWithBaseline(flowPath: string, layer: CanvasLayer): void {
    const path = canvasLayerPathOf(flowPath);
    if (this.tracked.has(path)) return;
    this.tracked.set(path, { content: { kind: 'layer', layer }, committed: serializeCanvasLayer(layer) ?? ABSENT_FILE });
  }

  // Whether an edit is still waiting out its debounce.
  hasPendingCommit(): boolean {
    return [...this.tracked.values()].some((entry) => entry.timer != null);
  }

  // Stop tracking a path whose file is gone — and its canvas layer, which went with it —
  // cancelling anything pending against either. The history lets go of both too: a step that put
  // either back would bring back a file that was deleted.
  forget(path: string): void {
    this.dropFromHistory(new Set([path, canvasLayerPathOf(path)]));
    for (const trackedPath of [path, canvasLayerPathOf(path)]) {
      const entry = this.tracked.get(trackedPath);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.tracked.delete(trackedPath);
      this.replacements += 1;
    }
  }

  // Moves a tracked document to a new path after its file was renamed. Pending commits follow
  // the move (re-armed against the new path). The expansion cache is re-keyed through
  // `retargetDocument`, so both maps keep pointing at the same document object. Deliberately
  // does not bump `replacements`: nothing was re-parsed, so in-flight action continuations
  // stay valid.
  //
  // History is clamped here: every earlier step restores pre-rename text that still spells
  // the old path, and the move itself is not undoable, so those steps can no longer describe
  // a real state. This holds even when the renamed file was never tracked — steps for other
  // documents name the old path too.
  //
  // The file's canvas layer moved with it and is re-keyed the same way: a layer commit still
  // pending against the old path would otherwise re-create the layer there.
  retarget(from: string, to: string): void {
    this.moveEntry(from, to);
    this.moveEntry(canvasLayerPathOf(from), canvasLayerPathOf(to));
    this.retargetDocument(from, to);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  // Drops the undo history when something outside it has changed what its steps would restore.
  // A layer that followed another tool's rename is the case: every earlier step holds that layer
  // filed under the names the rename took away, and restoring one would strand its looks again.
  forgetHistory(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  private dropFromHistory(paths: ReadonlySet<string>): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const step of stack) for (const path of paths) step.before.delete(path);
      stack.splice(0, stack.length, ...stack.filter((step) => step.before.size > 0));
    }
  }

  private moveEntry(from: string, to: string): void {
    const entry = this.tracked.get(from);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this.commitPending(to), this.debounceMs);
    }
    this.tracked.delete(from);
    this.tracked.set(to, entry);
  }

  // Writes a document's current serialized text without recording an undo step — the
  // file-rename ripple's writes are not part of undo history because the path move itself is
  // not undoable, and an undo that reverted only the links would leave them naming a file
  // that no longer exists.
  commitWithoutUndo(path: string): void {
    const entry = this.tracked.get(path);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.pendingAction = null;
    const state = this.serializeForCommit(path, entry, false);
    if (state === entry.committed && !entry.fileUnnormalized) return;
    this.writeCommitted(path, entry, state);
  }

  commitAfter(path: string, timing: CommitTiming): void {
    if (timing === 'now') this.commit(path);
    else this.scheduleCommit(path);
  }

  scheduleCommit(path: string): void {
    const entry = this.tracked.get(path);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.pendingAction = this.currentAction;
    entry.timer = setTimeout(() => this.commitPending(path), this.debounceMs);
  }

  // Runs as an action of its own when none is open, so the layer writes the observer makes for
  // this commit land in the same undo step as the write itself.
  commit(path: string): void {
    this.runInAction(this.currentAction ?? this.nextActionId++, () => {
      const entry = this.tracked.get(path);
      if (!entry) return;
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.pendingAction = null;
      const state = this.serializeForCommit(path, entry, true);
      if (state === entry.committed) {
        if (entry.fileUnnormalized) this.writeCommitted(path, entry, state);
        return;
      }
      this.recordPreActionState(path, entry.committed);
      this.writeCommitted(path, entry, state);
    });
  }

  private writeCommitted(path: string, entry: TrackedDocument, state: FileState): void {
    entry.committed = state;
    entry.fileUnnormalized = false;
    this.writeState(path, state);
  }

  private serializeForCommit(path: string, entry: TrackedDocument, undoable: boolean): FileState {
    const { content } = entry;
    if (content.kind === 'layer') return serializeCanvasLayer(content.layer) ?? ABSENT_FILE;
    FlowDoc.ensureLayoutEverywhere(content.doc);
    this.observer?.committing(path, content.doc, undoable);
    return serializeFlow(content.doc);
  }

  private writeState(path: string, state: FileState): void {
    if (state === ABSENT_FILE) this.deleteFile(path);
    else this.writeFile(path, state);
  }

  // A commit that was scheduled belongs to the action that scheduled it whatever makes it land —
  // its own timer, or a flush from an undo pressed before that timer fired.
  private commitPending(path: string): void {
    const action = this.tracked.get(path)?.pendingAction;
    if (action == null) {
      this.commit(path);
      return;
    }
    this.runInAction(action, () => this.commit(path));
  }

  flush(): void {
    this.finishHeldEdit();
    for (const path of [...this.tracked.keys()]) this.commitPending(path);
  }

  // Reinstate each document in a step that differs from its current state, writing every one
  // back (or deleting it) so other tools see the reverted state. Returns the paths that changed.
  private restore(step: HistoryStep): string[] {
    const changed: string[] = [];
    for (const [path, state] of step.before) {
      if (this.tracked.get(path)?.committed === state) continue;
      this.adoptState(path, state);
      this.writeState(path, state);
      changed.push(path);
    }
    return changed;
  }

  private adoptState(path: string, state: FileState): void {
    if (isCanvasLayerPath(path)) this.adoptLayerText(flowPathOfCanvasLayer(path), state === ABSENT_FILE ? null : state);
    else if (state !== ABSENT_FILE) this.adoptText(path, state);
  }

  undo(): string[] {
    this.flush();
    const step = this.undoStack.pop();
    if (!step) return [];
    this.redoStack.push(this.counterStep(step));
    return this.restore(step);
  }

  redo(): string[] {
    this.flush();
    const step = this.redoStack.pop();
    if (!step) return [];
    this.undoStack.push(this.counterStep(step));
    return this.restore(step);
  }

  // The step that undoes the one about to be restored: the same documents, at the state they
  // currently hold — "no file" included, which is how redo deletes a layer again. Built before
  // restoring, and only from documents still tracked — a path whose file is gone has no state
  // to come back to.
  private counterStep(step: HistoryStep): HistoryStep {
    const before = new Map<string, FileState>();
    for (const path of step.before.keys()) {
      const committed = this.tracked.get(path)?.committed;
      if (committed != null) before.set(path, committed);
    }
    return { action: step.action, before };
  }

  // Forgets every document and the whole history — the paths mean different files after a
  // workspace switch, and nothing pending may outlive them.
  reset(): void {
    clearTimeout(this.held?.timer);
    this.held = null;
    for (const entry of this.tracked.values()) clearTimeout(entry.timer);
    this.tracked.clear();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.replacements += 1;
  }

  private replace(path: string, entry: TrackedDocument): void {
    const existing = this.tracked.get(path);
    if (existing) {
      clearTimeout(existing.timer);
      this.replacements += 1;
    }
    this.tracked.set(path, entry);
  }

  private runInAction<T>(action: ActionId, body: () => T): T {
    const outer = this.currentAction;
    this.currentAction = action;
    try {
      return body();
    } finally {
      this.currentAction = outer;
    }
  }

  // Only the first write to a document within an action is its pre-action state; later ones in
  // the same action would record what the action itself put there.
  private recordPreActionState(path: string, state: FileState): void {
    const step = this.stepForCurrentAction();
    if (!step.before.has(path)) step.before.set(path, state);
  }

  // An action extends the step it is already building. A step left on top by some other action
  // is never extended: an unrelated edit that landed between an action and the continuation it
  // is still waiting on would otherwise be undone along with it.
  private stepForCurrentAction(): HistoryStep {
    const top = this.undoStack[this.undoStack.length - 1];
    if (this.currentAction != null && top?.action === this.currentAction) return top;
    return this.pushStep(this.currentAction ?? this.nextActionId++);
  }

  private pushStep(action: ActionId): HistoryStep {
    const step: HistoryStep = { action, before: new Map() };
    this.undoStack.push(step);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    return step;
  }
}
