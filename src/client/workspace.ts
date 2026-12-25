// A workspace is where the .flow files of the current editing session live. The app shell
// talks only to this interface; the backends are:
//
// - ServerWorkspace  — the self-hosted mode: files on the server's disk, synced over
//   WebSocket (workspace-server.ts).
// - BrowserWorkspace — the serverless default: files persisted in IndexedDB, synced across
//   tabs with a BroadcastChannel (workspace-browser.ts).
// - FolderWorkspace  — a local folder opened via the File System Access API, with a polling
//   watcher for synchronized editing (workspace-folder.ts).
//
// Paths are portable (forward-slash, workspace-root-relative). The workspace manifest
// (grafd.manifest.json) and each .flow's canvas layer (`<file>.flow.canvas.json`) travel
// through the same read/write calls as any other file; backends exclude both from file
// listings. A canvas layer moves and is deleted with its .flow inside the backend: renaming or
// deleting a .flow is the only way a client relocates or removes one implicitly.
//
// Pictures are the one thing a workspace holds that is not text. Each is a file in the workspace's
// image folder (`grafd.images/`, shared/canvas-image.ts), named by a hash of its bytes, so it is
// written once and never changed, moved or listed; a backend reads and writes there only paths of
// that one shape.

export type WorkspaceKind = 'server' | 'browser' | 'folder';

export interface WorkspaceDelegate {
  filesChanged(files: string[]): void;
  // A file was renamed by the workspace itself (another client in server or browser mode),
  // before the follow-up file-list broadcast. The delegate retargets its in-memory handles
  // so the old path is not treated as deleted and never written back.
  fileRenamed?(from: string, to: string): void;
  fileChanged(path: string, text: string): void;
  // A file that file listings never show (a canvas layer) was removed. Listed files report
  // their removal through filesChanged instead.
  fileDeleted?(path: string): void;
  // Called again with the same value whenever the backend finds itself in that state again.
  connectionChanged(connected: boolean): void;
  // A write or delete the backend tried and could not do, with why in words for the user. What was
  // written is then only in the editor.
  writeFailed?(path: string, reason: string): void;
}

export interface Workspace {
  readonly kind: WorkspaceKind;
  readonly label: string;
  // Absolute path that node references resolve against, when the backend can know one.
  // Only the server workspace can; the others leave references to the clipboard.
  readonly projectRoot?: string | null;
  // Portable path of the workspace root relative to the project root ('' when they are the
  // same), used to rewrite project-root-relative reference targets after a rename. Only the
  // server workspace knows it; the others leave it null and references are treated as
  // workspace-relative.
  readonly workspaceRootPrefix?: string | null;
  start(delegate: WorkspaceDelegate): Promise<string[]>;
  stop(): void;
  // Null when there is no such file. Rejects when the backend cannot tell — it is disconnected —
  // which a caller must not take for the file being gone.
  readFile(path: string): Promise<string | null>;
  // Saving a .flow the backend knew, or the layer of one, never brings it back once another tool
  // has deleted it: the write is dropped and the new file list reported. A layer is only ever
  // written beside its .flow, so a new .flow is written first.
  writeFile(path: string, text: string): void;
  // Whether something the user made is still on its way to where it is kept.
  hasUnsentChanges?(): boolean;
  // Deleting a .flow also deletes its canvas layer.
  deleteFile(path: string): void;
  // Moves a file (and its content) from one workspace path to another. Both paths are
  // portable and .flow-relative to the workspace root, like the read/write/delete paths.
  // Resolves to whether the move actually happened: every backend refuses a rename whose
  // source is missing or whose target is already taken (a same-file case-only rename being
  // the one exception), and none of them overwrite. Backends also refuse without attempting
  // when they cannot currently perform the move — the connection is down, or the browser
  // lacks the file-system API a case-only rename would need. The .flow's canvas layer moves
  // with it, replacing any orphaned layer at the destination.
  renameFile(from: string, to: string): Promise<boolean>;
  // A URL the page can draw the image at `path` from, or null when the image folder holds no
  // such file.
  readImage(path: string): Promise<string | null>;
  // Files the picture an inline `data:` source holds at `path`, and resolves to whether it is
  // there afterwards. A file already at the path is the same picture, and is left as it is.
  writeImage(path: string, inlineSource: string): Promise<boolean>;
}
