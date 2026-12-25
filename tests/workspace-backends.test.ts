// What every workspace backend owes the editor about files coming, going and moving, held against
// each of the three: the server's (a real server on a temporary folder), the browser's (a stand-in
// for IndexedDB) and an opened folder's (stand-in directory handles).

import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket as NodeWebSocket } from 'ws';
import { startServer, type StartedServer } from '../src/server/server.js';
import type { Workspace, WorkspaceDelegate } from '../src/client/workspace.js';
import { ServerWorkspace } from '../src/client/workspace-server.js';
import { BrowserWorkspace } from '../src/client/workspace-browser.js';
import { FolderWorkspace } from '../src/client/workspace-folder.js';

const FLOW = '---\nname: T\n---\n';
const FLOW_PATH = 'auth/login.flow';
const LAYER_PATH = 'auth/login.flow.canvas.json';

interface Rig {
  workspace: Workspace;
  files: string[];
  failures: string[];
  connections: boolean[];
  onDisk(path: string): Promise<string | null>;
  // Another tool removes a file, with word of it not yet having reached the workspace.
  deleteBehindItsBack(path: string): Promise<void>;
}

const PATIENCE_MS = 4000;
const PAST_THE_RECONNECT_DELAY_MS = 1300;

function eventually(holds: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(holds, { timeout: PATIENCE_MS });
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

function recordingDelegate(rig: Pick<Rig, 'files' | 'failures' | 'connections'>): WorkspaceDelegate {
  return {
    filesChanged: (files) => rig.files.splice(0, rig.files.length, ...files),
    fileChanged: () => {},
    connectionChanged: (connected) => rig.connections.push(connected),
    writeFailed: (failed) => rig.failures.push(failed),
  };
}

async function rigFor(workspace: Workspace, disk: Pick<Rig, 'onDisk' | 'deleteBehindItsBack'>): Promise<Rig> {
  const rig: Rig = { workspace, files: [], failures: [], connections: [], ...disk };
  rig.files.push(...(await workspace.start(recordingDelegate(rig))));
  cleanups.push(() => workspace.stop());
  return rig;
}

// --- The server's --------------------------------------------------------------------------

// A browser's socket that cannot connect just closes; this library's throws unless listened to.
class PageWebSocket extends NodeWebSocket {
  constructor(url: string) {
    super(url);
    this.on('error', () => {});
  }
}

async function startServerOn(root: string, port = 0): Promise<StartedServer> {
  const server = await startServer({ workspaceRoot: root, port, host: '127.0.0.1' });
  const pageFetch = globalThis.fetch;
  // Left in place when the test ends: a workspace still owed an answer goes on asking for it.
  Object.assign(globalThis, { location: { protocol: 'http:', host: new URL(server.url).host, reload: () => {} } });
  vi.stubGlobal('WebSocket', PageWebSocket);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => pageFetch(new URL(url, server.url), init));
  return server;
}

async function temporaryWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grafd-backend-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'auth'));
  await writeFile(path.join(root, FLOW_PATH), FLOW);
  await writeFile(path.join(root, LAYER_PATH), '{"nodes":{}}');
  return root;
}

async function serverRig(): Promise<Rig & { root: string; server: StartedServer }> {
  const root = await temporaryWorkspace();
  const server = await startServerOn(root);
  cleanups.push(() => server.close());
  const rig = await rigFor(new ServerWorkspace(), {
    onDisk: (file) => readFile(path.join(root, file), 'utf8').catch(() => null),
    deleteBehindItsBack: (file) => rm(path.join(root, file)),
  });
  await eventually(() => expect(rig.connections.at(-1)).toBe(true));
  return Object.assign(rig, { root, server });
}

// --- The browser's -------------------------------------------------------------------------

// As much of IndexedDB as the workspace uses: requests answered in turn, a transaction complete once
// none of its requests is outstanding.
function stubIndexedDb(records: Map<string, { path: string; text: string }>): void {
  function transaction() {
    const running = { oncomplete: null as (() => void) | null, outstanding: 0, objectStore: () => store };
    const request = <T>(answer: () => T) => {
      const asked = { onsuccess: null as (() => void) | null, onerror: null, result: undefined as T | undefined };
      running.outstanding += 1;
      setTimeout(() => {
        asked.result = answer();
        asked.onsuccess?.();
        running.outstanding -= 1;
        if (running.outstanding === 0) running.oncomplete?.();
      }, 0);
      return asked;
    };
    const store = {
      get: (key: string) => request(() => records.get(key)),
      getKey: (key: string) => request(() => (records.has(key) ? key : undefined)),
      getAllKeys: () => request(() => [...records.keys()]),
      put: (record: { path: string; text: string }) => request(() => void records.set(record.path, record)),
      delete: (key: string) => request(() => void records.delete(key)),
    };
    return running;
  }
  const database = { transaction, close: () => {} };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const asked = { onsuccess: null as (() => void) | null, result: database };
      setTimeout(() => asked.onsuccess?.(), 0);
      return asked;
    },
  });
}

async function browserRig(): Promise<Rig> {
  const records = new Map([
    [FLOW_PATH, { path: FLOW_PATH, text: FLOW }],
    [LAYER_PATH, { path: LAYER_PATH, text: '{"nodes":{}}' }],
  ]);
  stubIndexedDb(records);
  return rigFor(new BrowserWorkspace(), {
    onDisk: async (file) => records.get(file)?.text ?? null,
    deleteBehindItsBack: async (file) => void records.delete(file),
  });
}

// --- An opened folder's --------------------------------------------------------------------

function notFound(): Error {
  return Object.assign(new Error('not found'), { name: 'NotFoundError' });
}

class StandInFile {
  readonly kind = 'file';
  lastModified = 1;
  constructor(readonly name: string, private readonly directory: StandInDirectory, public text = '') {}

  async getFile() {
    if (this.directory.entries.get(this.name) !== this) throw notFound();
    const { text, lastModified } = this;
    return { lastModified, text: async () => text };
  }

  async createWritable() {
    let written = '';
    return {
      write: async (chunk: string) => { written += chunk; },
      close: async () => {
        this.text = written;
        this.lastModified += 1;
        this.directory.entries.set(this.name, this);
      },
    };
  }
}

class StandInDirectory {
  readonly kind = 'directory';
  readonly entries = new Map<string, StandInFile | StandInDirectory>();
  constructor(readonly name: string) {}

  async getDirectoryHandle(name: string, { create }: { create: boolean }): Promise<StandInDirectory> {
    const found = this.entries.get(name);
    if (found instanceof StandInDirectory) return found;
    if (!create) throw notFound();
    const made = new StandInDirectory(name);
    this.entries.set(name, made);
    return made;
  }

  async getFileHandle(name: string, { create }: { create: boolean }): Promise<StandInFile> {
    const found = this.entries.get(name);
    if (found instanceof StandInFile) return found;
    if (!create) throw notFound();
    const made = new StandInFile(name, this);
    this.entries.set(name, made);
    return made;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.entries.delete(name)) throw notFound();
  }

  async *values() {
    yield* this.entries.values();
  }

  async locate(filePath: string): Promise<{ directory: StandInDirectory; name: string }> {
    const segments = filePath.split('/');
    const name = segments.pop()!;
    let directory: StandInDirectory = this;
    for (const segment of segments) directory = await directory.getDirectoryHandle(segment, { create: false });
    return { directory, name };
  }
}

async function folderRig(): Promise<Rig & { root: StandInDirectory }> {
  const root = new StandInDirectory('project');
  const auth = await root.getDirectoryHandle('auth', { create: true });
  auth.entries.set('login.flow', new StandInFile('login.flow', auth, FLOW));
  auth.entries.set('login.flow.canvas.json', new StandInFile('login.flow.canvas.json', auth, '{"nodes":{}}'));
  const rig = await rigFor(new FolderWorkspace(root as unknown as FileSystemDirectoryHandle), {
    onDisk: async (file) => {
      try {
        const { directory, name } = await root.locate(file);
        const entry = directory.entries.get(name);
        return entry instanceof StandInFile ? entry.text : null;
      } catch {
        return null;
      }
    },
    deleteBehindItsBack: async (file) => {
      const { directory, name } = await root.locate(file);
      directory.entries.delete(name);
    },
  });
  return Object.assign(rig, { root });
}

describe.each<[string, () => Promise<Rig>]>([
  ['the server', serverRig],
  ['the browser', browserRig],
  ['an opened folder', folderRig],
])('%s workspace', (_name, rigged) => {
  it('never writes back a .flow another tool deleted, nor its layer', async () => {
    const rig = await rigged();
    await rig.deleteBehindItsBack(FLOW_PATH);
    await rig.deleteBehindItsBack(LAYER_PATH);
    rig.workspace.writeFile(FLOW_PATH, 'written back');
    rig.workspace.writeFile(LAYER_PATH, '{"nodes":{"a":{}}}');
    // Still in the editor's hands after the workspace itself has noticed.
    rig.workspace.writeFile(LAYER_PATH, '{"nodes":{"b":{}}}');
    rig.workspace.writeFile('other.flow', FLOW);
    await eventually(async () => expect(await rig.onDisk('other.flow')).toBe(FLOW));
    expect(await rig.onDisk(FLOW_PATH)).toBeNull();
    expect(await rig.onDisk(LAYER_PATH)).toBeNull();
  });

  it('writes a .flow and its layer again after deleting them itself, as Undo does', async () => {
    const rig = await rigged();
    rig.workspace.deleteFile(FLOW_PATH);
    rig.workspace.writeFile(FLOW_PATH, FLOW);
    rig.workspace.writeFile(LAYER_PATH, '{"nodes":{"a":{}}}');
    await eventually(async () => expect(await rig.onDisk(LAYER_PATH)).toBe('{"nodes":{"a":{}}}'));
    expect(await rig.onDisk(FLOW_PATH)).toBe(FLOW);
  });

  it('moves a .flow and its layer to another folder and back', async () => {
    const rig = await rigged();
    expect(await rig.workspace.renameFile(FLOW_PATH, 'deep/er/login.flow')).toBe(true);
    expect(await rig.onDisk('deep/er/login.flow')).toBe(FLOW);
    expect(await rig.onDisk('deep/er/login.flow.canvas.json')).toBe('{"nodes":{}}');
    expect(await rig.onDisk(FLOW_PATH)).toBeNull();
    expect(await rig.onDisk(LAYER_PATH)).toBeNull();
    expect(await rig.workspace.renameFile('deep/er/login.flow', FLOW_PATH)).toBe(true);
    expect(await rig.onDisk(FLOW_PATH)).toBe(FLOW);
  });

  it('refuses to move a file to a name no file may have, or over another', async () => {
    const rig = await rigged();
    rig.workspace.writeFile('main.flow', FLOW);
    await eventually(async () => expect(await rig.onDisk('main.flow')).toBe(FLOW));
    expect(await rig.workspace.renameFile(FLOW_PATH, 'what now?.flow')).toBe(false);
    expect(await rig.workspace.renameFile(FLOW_PATH, 'main.flow')).toBe(false);
    expect(await rig.onDisk(FLOW_PATH)).toBe(FLOW);
  });

  it('says a file is missing only when it is', async () => {
    const rig = await rigged();
    expect(await rig.workspace.readFile(FLOW_PATH)).toBe(FLOW);
    expect(await rig.workspace.readFile('auth/nowhere.flow')).toBeNull();
  });
});

describe('an opened folder', () => {
  it('reports a move once, with neither file missing or doubled in between', async () => {
    const rig = await folderRig();
    const lists: string[][] = [];
    const listsSeen = vi.spyOn(rig.files, 'splice').mockImplementation((_start, _count, ...files) => {
      lists.push(files);
      return [];
    });
    await rig.workspace.renameFile(FLOW_PATH, 'login.flow');
    listsSeen.mockRestore();
    expect(lists).toEqual([['login.flow']]);
  });

  it('says why when it could not write, and does not take a folder it may not read for an empty one', async () => {
    const rig = await folderRig();
    const { directory } = await rig.root.locate(FLOW_PATH);
    directory.getFileHandle = async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); };
    rig.workspace.writeFile(FLOW_PATH, 'edited');
    await eventually(() => expect(rig.failures).toEqual([FLOW_PATH]));
    await expect(rig.workspace.readFile('auth/else.flow')).rejects.toThrow();
  });
});

describe('another tab of the browser workspace', () => {
  it('hears of a new file without losing the ones this tab made', async () => {
    const rig = await browserRig();
    rig.workspace.writeFile('mine.flow', FLOW);
    const other = new BrowserWorkspace();
    await other.start(recordingDelegate({ files: [], failures: [], connections: [] }));
    cleanups.push(() => other.stop());
    other.writeFile('theirs.flow', FLOW);
    await eventually(() => expect([...rig.files].sort()).toEqual([FLOW_PATH, 'mine.flow', 'theirs.flow']));
  });
});

describe('losing the server', () => {
  it('keeps what is written meanwhile, newest text only, and saves it when the server is back', async () => {
    const rig = await serverRig();
    const port = rig.server.port;
    await rig.server.close();
    await eventually(() => expect(rig.connections.at(-1)).toBe(false));
    expect(rig.workspace.hasUnsentChanges!()).toBe(false);

    rig.workspace.writeFile('grafd.manifest.json', '{}');
    expect(rig.workspace.hasUnsentChanges!()).toBe(false);
    rig.workspace.writeFile('new.flow', 'first');
    rig.workspace.writeFile('new.flow.canvas.json', '{"nodes":{"a":{}}}');
    rig.workspace.writeFile('new.flow', 'second');
    expect(rig.workspace.hasUnsentChanges!()).toBe(true);
    await expect(rig.workspace.readFile(FLOW_PATH)).rejects.toThrow();
    // Another tool deletes a file while nobody can say so.
    await rm(path.join(rig.root, FLOW_PATH));

    const restarted = await startServer({ workspaceRoot: rig.root, port, host: '127.0.0.1' });
    cleanups.push(() => restarted.close());
    await eventually(() => expect(rig.workspace.hasUnsentChanges!()).toBe(false));
    expect(await rig.onDisk('new.flow')).toBe('second');
    expect(await rig.onDisk('new.flow.canvas.json')).toBe('{"nodes":{"a":{}}}');
    await eventually(() => expect(rig.files).toEqual(['new.flow']));
  }, 10000);

  it('still sends what it owes the server after the page has left the workspace, and says no more', async () => {
    const rig = await serverRig();
    rig.workspace.writeFile('late.flow', FLOW);
    rig.workspace.stop();
    await eventually(async () => expect(await rig.onDisk('late.flow')).toBe(FLOW));
    await rig.server.close();
    expect(rig.connections).not.toContain(false);
  });

  it('does not come back to a workspace the page left while it was waiting to reconnect', async () => {
    const rig = await serverRig();
    await rig.server.close();
    await eventually(() => expect(rig.connections.at(-1)).toBe(false));
    const socketsOpened = vi.fn();
    vi.stubGlobal('WebSocket', class { constructor() { socketsOpened(); } addEventListener(): void {} });
    rig.workspace.stop();
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_RECONNECT_DELAY_MS));
    expect(socketsOpened).not.toHaveBeenCalled();
  });

  it('passes on why a write was refused', async () => {
    const rig = await serverRig();
    rig.workspace.writeFile('what now?.flow', FLOW);
    await eventually(() => expect(rig.failures).toEqual(['what now?.flow']));
    expect(rig.workspace.hasUnsentChanges!()).toBe(false);
  });
});
