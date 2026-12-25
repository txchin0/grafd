// Serverless default workspace: files persist in IndexedDB so a statically hosted Grafd
// keeps the user's work across visits. Other tabs on the same origin edit the same store;
// a BroadcastChannel relays writes between them (tagged with a sender id so a tab ignores
// its own).

import { isImageFilePath } from '../shared/canvas-image.js';
import { canvasLayerPathOf, companionLayerOf, flowPathOfCanvasLayer, isCanvasLayerPath } from '../shared/canvas-layer.js';
import { flowPathProblem } from '../shared/flow-path-rules.js';
import { MANIFEST_FILE_NAME } from '../shared/manifest.js';
import { newUuid } from '../shared/flow-format.js';
import type { Workspace, WorkspaceDelegate } from './workspace.js';

const DATABASE_NAME = 'grafd-workspace';
const DATABASE_VERSION = 1;
const FILE_STORE = 'files';
const CHANNEL_NAME = 'grafd-workspace';

interface StoredFile {
  path: string;
  text: string;
}

type ChannelMessage =
  | { sender: string; kind: 'file'; path: string; text: string }
  | { sender: string; kind: 'delete'; path: string }
  | { sender: string; kind: 'rename'; from: string; to: string };

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(FILE_STORE)) {
      request.result.createObjectStore(FILE_STORE, { keyPath: 'path' });
    }
  };
  return requestToPromise(request as IDBRequest<IDBDatabase>);
}

export class BrowserWorkspace implements Workspace {
  readonly kind = 'browser';
  readonly label = 'browser storage';
  private readonly clientId = newUuid();
  private delegate: WorkspaceDelegate | null = null;
  private database: IDBDatabase | null = null;
  private channel: BroadcastChannel | null = null;
  private knownFiles: string[] = [];

  async start(delegate: WorkspaceDelegate): Promise<string[]> {
    this.delegate = delegate;
    this.database = await openDatabase();
    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.onmessage = (event) => this.receiveFromOtherTab(event.data as ChannelMessage);
    delegate.connectionChanged(true);
    this.knownFiles = await this.listFlowPaths();
    return this.knownFiles;
  }

  stop(): void {
    this.channel?.close();
    this.database?.close();
  }

  async readFile(path: string): Promise<string | null> {
    const stored = await requestToPromise<StoredFile | undefined>(
      this.fileStore('readonly').get(path) as IDBRequest<StoredFile | undefined>,
    );
    return stored?.text ?? null;
  }

  writeFile(path: string, text: string): void {
    const store = this.fileStore('readwrite');
    const flowPath = isCanvasLayerPath(path) ? flowPathOfCanvasLayer(path) : path;
    const put = (): void => {
      const request = store.put({ path, text } satisfies StoredFile);
      request.onsuccess = () => {
        this.channel?.postMessage({ sender: this.clientId, kind: 'file', path, text } satisfies ChannelMessage);
      };
      request.onerror = () => {
        this.delegate?.writeFailed?.(path, 'The browser could not store it — its storage may be full.');
      };
    };
    if (flowPath === path && !this.knownFiles.includes(path)) {
      this.addKnownFile(path);
      put();
      return;
    }
    // Another tab may have deleted the .flow with word of it still on the way here, and writing it
    // — or its layer — would bring it back.
    const stillThere = store.getKey(flowPath);
    stillThere.onsuccess = () => {
      if (stillThere.result != null) put();
    };
  }

  private addKnownFile(path: string): void {
    if (!isListedPath(path) || this.knownFiles.includes(path)) return;
    this.knownFiles = [...this.knownFiles, path].sort();
  }

  private dropKnownFile(path: string): void {
    this.knownFiles = this.knownFiles.filter((known) => known !== path);
  }

  deleteFile(path: string): void {
    this.dropKnownFile(path);
    const request = this.fileStore('readwrite').delete(path);
    request.onsuccess = () => {
      this.channel?.postMessage({ sender: this.clientId, kind: 'delete', path } satisfies ChannelMessage);
    };
    const layerPath = companionLayerOf(path);
    if (layerPath) this.deleteFile(layerPath);
  }

  renameFile(from: string, to: string): Promise<boolean> {
    if (flowPathProblem(to)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const transaction = this.database!.transaction(FILE_STORE, 'readwrite');
      const store = transaction.objectStore(FILE_STORE);
      // Issued first so their results are settled before the source read's success handler runs.
      const toRequest = store.get(to) as IDBRequest<StoredFile | undefined>;
      const layerRequest = store.get(canvasLayerPathOf(from)) as IDBRequest<StoredFile | undefined>;
      const fromRequest = store.get(from) as IDBRequest<StoredFile | undefined>;
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      fromRequest.onsuccess = () => {
        const stored = fromRequest.result;
        if (!stored) {
          finish(false);
          return;
        }
        // IDB keys are case-sensitive, so a hit at the exact target key is a different file —
        // never let a rename overwrite it (the folder and server backends refuse too). A
        // case-variant collision is refused on top of that, matching the file list the
        // sidebar validates against.
        if (toRequest.result || this.hasCaseVariant(from, to)) {
          finish(false);
          return;
        }
        store.put({ path: to, text: stored.text } satisfies StoredFile);
        store.delete(from);
        moveCanvasLayer(store, from, to, layerRequest.result);
      };
      fromRequest.onerror = () => finish(false);
      toRequest.onerror = () => finish(false);
      transaction.oncomplete = () => {
        // The source read may have already rejected the rename (missing source, target
        // taken); the transaction still auto-commits, so the state only moves on a
        // completed, accepted move.
        if (settled) return;
        this.dropKnownFile(from);
        this.addKnownFile(to);
        this.channel?.postMessage({ sender: this.clientId, kind: 'rename', from, to } satisfies ChannelMessage);
        finish(true);
      };
      transaction.onabort = () => finish(false);
      transaction.onerror = () => finish(false);
    });
  }

  // An image is kept as the `data:` URL it arrived as, under its path among the files: the store
  // holds text, and a page draws from that URL as it is. Other tabs find it there when they ask,
  // so nothing is relayed to them.
  readImage(path: string): Promise<string | null> {
    return isImageFilePath(path) ? this.readFile(path) : Promise.resolve(null);
  }

  async writeImage(path: string, inlineSource: string): Promise<boolean> {
    if (!isImageFilePath(path)) return false;
    try {
      await requestToPromise(this.fileStore('readwrite').put({ path, text: inlineSource } satisfies StoredFile));
      return true;
    } catch {
      return false;
    }
  }

  private hasCaseVariant(from: string, to: string): boolean {
    const lowered = to.toLowerCase();
    return this.knownFiles.some((known) => known !== from && known.toLowerCase() === lowered);
  }

  private fileStore(mode: IDBTransactionMode): IDBObjectStore {
    return this.database!.transaction(FILE_STORE, mode).objectStore(FILE_STORE);
  }

  private async listFlowPaths(): Promise<string[]> {
    const keys = await requestToPromise(this.fileStore('readonly').getAllKeys());
    return keys
      .map(String)
      .filter(isListedPath)
      .sort();
  }

  private receiveFromOtherTab(message: ChannelMessage): void {
    if (message.sender === this.clientId) return;
    if (message.kind === 'delete') {
      this.receiveDeletion(message.path);
      return;
    }
    if (message.kind === 'rename') {
      this.dropKnownFile(message.from);
      this.addKnownFile(message.to);
      this.delegate?.fileRenamed?.(message.from, message.to);
      return;
    }
    if (isListedPath(message.path) && !this.knownFiles.includes(message.path)) {
      this.addKnownFile(message.path);
      this.delegate?.filesChanged([...this.knownFiles]);
    }
    this.delegate?.fileChanged(message.path, message.text);
  }

  // A canvas layer is never listed, so its removal is reported on its own.
  private receiveDeletion(path: string): void {
    if (isCanvasLayerPath(path)) {
      this.delegate?.fileDeleted?.(path);
      return;
    }
    this.dropKnownFile(path);
    this.delegate?.filesChanged([...this.knownFiles]);
  }
}

function isListedPath(path: string): boolean {
  return path !== MANIFEST_FILE_NAME && !isCanvasLayerPath(path) && !isImageFilePath(path);
}

// Inside the rename's transaction. Whatever sits at the destination's layer path is an orphan —
// no .flow owns it, or the rename would have been refused — so it is replaced or removed.
function moveCanvasLayer(store: IDBObjectStore, from: string, to: string, layer: StoredFile | undefined): void {
  const destination = canvasLayerPathOf(to);
  if (layer) {
    store.put({ path: destination, text: layer.text } satisfies StoredFile);
    store.delete(canvasLayerPathOf(from));
  } else {
    store.delete(destination);
  }
}
