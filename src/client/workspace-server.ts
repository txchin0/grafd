// Self-hosted workspace: the Grafd server owns the files on disk. Reads go through the REST
// endpoints, writes and external changes travel over the WebSocket (the server suppresses
// echoes of its own writes by content hash and broadcasts everything else).

import { decodedInlineImage } from '../shared/canvas-image.js';
import { isCanvasLayerPath, isFlowPath } from '../shared/canvas-layer.js';
import { MANIFEST_FILE_NAME } from '../shared/manifest.js';
import type { Workspace, WorkspaceDelegate } from './workspace.js';

// Relative so the probe works when the app is hosted under a subpath (where no Grafd server
// answers and the app falls back to the serverless browser workspace).
const FILES_ENDPOINT = './api/files';
const PROJECT_ROOT_ENDPOINT = './api/project-root';

const RECONNECT_DELAY_MS = 1000;
const NOT_FOUND = 404;

// A change the server has not yet said it settled, in the order the changes were made.
interface UnsettledChange {
  type: 'write' | 'delete';
  path: string;
  text?: string;
  onlyIfPresent?: boolean;
}

type ServerMessage =
  | { type: 'files'; files: string[] }
  | { type: 'file'; path: string; text: string }
  | { type: 'deleted'; path: string }
  | { type: 'hello'; reloadOnReconnect: boolean }
  | { type: 'rename'; from: string; to: string }
  | { type: 'rename-result'; ok: boolean; id?: number }
  | { type: 'settled'; id?: number; path: string; refused?: string }
  | { type: 'reload' };

function imageEndpointFor(path: string): string {
  return `./api/image?path=${encodeURIComponent(path)}`;
}

export async function serverIsAvailable(): Promise<boolean> {
  try {
    const response = await fetch(FILES_ENDPOINT);
    if (!response.ok) return false;
    const body = (await response.json()) as { files?: unknown };
    return Array.isArray(body.files);
  } catch {
    return false;
  }
}

export class ServerWorkspace implements Workspace {
  readonly kind = 'server';
  readonly label = 'server';
  // Absolute path node references resolve against; only this backend can know it.
  projectRoot: string | null = null;
  // Portable path of the workspace root relative to the project root, e.g. ".grafd" when the
  // flow files live in a subfolder of the project; '' when the workspace is the project root.
  workspaceRootPrefix: string | null = null;
  private delegate: WorkspaceDelegate | null = null;
  private socket: WebSocket | null = null;
  private stopping = false;
  private stopped = false;
  // Set by the server's greeting when it was started with --dev. A reconnect then means the
  // server restarted on a recompile, so the page is reloaded to pick up the new modules.
  private reloadOnReconnect = false;
  private hasConnectedBefore = false;
  // The rename whose server result is still awaited, if any. A rename is only sent while the
  // socket is open, so a pending slot always has a message in flight. Every message carries
  // an id so a slow result from an earlier rename can never settle a later one.
  private pendingRename: { id: number; resolve: (ok: boolean) => void } | null = null;
  private nextRenameId = 1;
  // Every write and delete the server has not answered for: made while the socket was down, or
  // sent just before it dropped and so perhaps lost with it. All of them are sent again on
  // reconnect (renames never are — see renameFile). Order matters: a delete followed by a
  // re-create must replay as such.
  private readonly unsettled = new Map<number, UnsettledChange>();
  private nextChangeId = 1;
  private reloadOnceSettled = false;
  private listedFiles: ReadonlySet<string> = new Set();

  async start(delegate: WorkspaceDelegate): Promise<string[]> {
    this.delegate = delegate;
    this.connect();
    void this.loadProjectRoot();
    const response = await fetch(FILES_ENDPOINT);
    const { files } = (await response.json()) as { files: string[] };
    this.listedFiles = new Set(files);
    return files;
  }

  // Best-effort: an older server without the endpoint just leaves references un-linkable.
  private async loadProjectRoot(): Promise<void> {
    try {
      const response = await fetch(PROJECT_ROOT_ENDPOINT);
      if (!response.ok) return;
      const body = (await response.json()) as { root?: unknown; workspaceRoot?: unknown };
      if (typeof body.root === 'string') this.projectRoot = body.root;
      if (typeof body.workspaceRoot === 'string') this.workspaceRootPrefix = body.workspaceRoot;
    } catch {
      this.projectRoot = null;
      this.workspaceRootPrefix = null;
    }
  }

  // The page is done with this workspace at once, but the server may still be owed changes: the
  // socket stays, or keeps being reopened, until it has them all.
  stop(): void {
    this.delegate = null;
    this.stopping = true;
    this.closeIfSettled();
  }

  private closeIfSettled(): void {
    if (!this.stopping || this.unsettled.size > 0) return;
    this.stopped = true;
    this.socket?.close();
  }

  async readFile(path: string): Promise<string | null> {
    const response = await fetch(`./api/file?path=${encodeURIComponent(path)}`);
    if (response.status === NOT_FOUND) return null;
    if (!response.ok) throw new Error(`The server could not read ${path} (${response.status})`);
    return ((await response.json()) as { text: string | null }).text;
  }

  writeFile(path: string, text: string): void {
    // A layer never comes before its .flow, so one is only ever written beside it.
    const onlyIfPresent = isCanvasLayerPath(path) || this.listedFiles.has(path);
    if (this.replaceUnsentWriteOf(path, text)) return;
    this.send({ type: 'write', path, text, onlyIfPresent });
    if (isFlowPath(path)) this.listedFiles = new Set([...this.listedFiles, path]);
  }

  deleteFile(path: string): void {
    this.send({ type: 'delete', path });
    this.listedFiles = new Set([...this.listedFiles].filter((listed) => listed !== path));
  }

  // The manifest is where the camera sat, which is not worth stopping anyone over.
  hasUnsentChanges(): boolean {
    return [...this.unsettled.values()].some(({ path }) => path !== MANIFEST_FILE_NAME);
  }

  renameFile(from: string, to: string): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.socket?.readyState !== WebSocket.OPEN) {
        // Never queue a rename for replay: a queued message could move the file after the
        // editor has already shown the rename as refused.
        resolve(false);
        return;
      }
      const id = this.nextRenameId++;
      this.pendingRename?.resolve(false);
      this.pendingRename = { id, resolve };
      this.socket.send(JSON.stringify({ type: 'rename', from, to, id }));
    });
  }

  // The server serves the file itself, so the page draws straight from its URL.
  async readImage(path: string): Promise<string | null> {
    try {
      const response = await fetch(imageEndpointFor(path), { method: 'HEAD' });
      return response.ok ? imageEndpointFor(path) : null;
    } catch {
      return null;
    }
  }

  async writeImage(path: string, inlineSource: string): Promise<boolean> {
    const image = decodedInlineImage(inlineSource);
    if (!image) return false;
    try {
      const response = await fetch(imageEndpointFor(path), {
        method: 'PUT',
        headers: { 'Content-Type': image.mimeType },
        body: image.bytes as BodyInit,
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private send(change: UnsettledChange): void {
    const id = this.nextChangeId++;
    this.unsettled.set(id, change);
    if (this.isConnected()) this.sendChange(id, change);
  }

  private sendChange(id: number, change: UnsettledChange): void {
    this.socket?.send(JSON.stringify({ ...change, id }));
  }

  private isConnected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  // While disconnected only the newest text of a file is worth keeping. It takes the place of the
  // one before it in the queue, so a new .flow is still written before its layer.
  private replaceUnsentWriteOf(path: string, text: string): boolean {
    if (this.isConnected()) return false;
    const [id, latest] = [...this.unsettled].reverse().find(([, change]) => change.path === path) ?? [];
    if (id == null || latest?.type !== 'write') return false;
    this.unsettled.set(id, { ...latest, text });
    return true;
  }

  private settle(message: Extract<ServerMessage, { type: 'settled' }>): void {
    if (message.id != null) this.unsettled.delete(message.id);
    if (message.refused != null) this.delegate?.writeFailed?.(message.path, message.refused);
    this.closeIfSettled();
    this.reloadIfSettled();
  }

  private reloadIfSettled(): void {
    if (this.reloadOnceSettled && this.unsettled.size === 0) location.reload();
  }

  private reload(): void {
    this.reloadOnceSettled = true;
    this.reloadIfSettled();
  }

  // The page may be done with this workspace by the time the wait is over.
  private reconnectSoon(): void {
    if (this.stopped) return;
    setTimeout(() => {
      if (!this.stopped) this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private connect(): void {
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${protocol}://${location.host}`);
    this.socket = socket;
    socket.addEventListener('open', () => {
      const isReconnect = this.hasConnectedBefore;
      this.hasConnectedBefore = true;
      for (const [id, change] of this.unsettled) this.sendChange(id, change);
      if (isReconnect && this.reloadOnReconnect) {
        this.reload();
        return;
      }
      this.delegate?.connectionChanged(true);
      // Answered after the changes above are done, so it lists what they made and nothing they
      // deleted — and lets go of whatever another tool deleted in the meantime.
      if (isReconnect) socket.send(JSON.stringify({ type: 'files-request' }));
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data as string) as ServerMessage;
      if (message.type === 'files') {
        this.listedFiles = new Set(message.files);
        this.delegate?.filesChanged(message.files);
      }
      else if (message.type === 'settled') this.settle(message);
      else if (message.type === 'file') this.delegate?.fileChanged(message.path, message.text);
      else if (message.type === 'deleted') this.delegate?.fileDeleted?.(message.path);
      else if (message.type === 'hello') this.reloadOnReconnect = message.reloadOnReconnect;
      else if (message.type === 'rename-result') {
        const pending = this.pendingRename;
        if (pending && message.id === pending.id) {
          pending.resolve(message.ok);
          this.pendingRename = null;
        }
      }
      else if (message.type === 'rename') {
        this.delegate?.fileRenamed?.(message.from, message.to);
      }
      else if (message.type === 'reload') this.reload();
    });
    socket.addEventListener('close', () => {
      this.pendingRename?.resolve(false);
      this.pendingRename = null;
      this.delegate?.connectionChanged(false);
      this.reconnectSoon();
    });
  }
}
