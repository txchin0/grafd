import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startServer, type StartedServer } from '../src/server/server.js';
import { imageFilePathFor, inlineImageSourceOf } from '../src/shared/canvas-image.js';

// About when the server's watcher reports a file that has stopped growing.
const WATCHER_REPORTS_AFTER_MS = 80;
const OWN_WRITE_SPACING_MS = 7;
const OWN_WRITE_ROUNDS = 8;

const servers: StartedServer[] = [];
const tempDirectories: string[] = [];

async function makeWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'grafd-server-'));
  tempDirectories.push(directory);
  await writeFile(path.join(directory, 'main.flow'), '---\nname: T\n---\n\nStart\n');
  return directory;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close().catch(() => undefined)));
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openSocket(server: StartedServer): Promise<WebSocket> {
  const client = new WebSocket(server.url.replace('http://', 'ws://'));
  return new Promise((resolve, reject) => {
    client.once('open', () => resolve(client));
    client.once('error', () => reject(new Error('websocket connection failed')));
  });
}

function waitForFiles(client: WebSocket, predicate: (files: string[]) => boolean): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timed out waiting for a files message')), 3000);
    const listener = (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as { type?: string; files?: string[] };
      if (message.type === 'files' && predicate(message.files ?? [])) {
        clearTimeout(timeout);
        client.off('message', listener);
        resolve(message.files!);
      }
    };
    client.on('message', listener);
  });
}

function waitForRenameResult(client: WebSocket): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timed out waiting for a rename result')), 3000);
    const listener = (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as { type?: string; ok?: boolean };
      if (message.type === 'rename-result') {
        clearTimeout(timeout);
        client.off('message', listener);
        resolve(message.ok ?? false);
      }
    };
    client.on('message', listener);
  });
}

function waitForRenameMessage(client: WebSocket): Promise<{ from: string; to: string }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timed out waiting for a rename broadcast')), 3000);
    const listener = (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as { type?: string; from?: string; to?: string };
      if (message.type === 'rename') {
        clearTimeout(timeout);
        client.off('message', listener);
        resolve({ from: message.from!, to: message.to! });
      }
    };
    client.on('message', listener);
  });
}

async function filesAt(server: StartedServer): Promise<string[]> {
  const response = await fetch(`${server.url}/api/files`);
  return ((await response.json()) as { files: string[] }).files;
}

describe('startServer', () => {
  it('serves the workspace, guide, and roughjs bundle, then closes cleanly', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);

    const filesResponse = await fetch(`${server.url}/api/files`);
    expect(filesResponse.ok).toBe(true);
    expect(await filesResponse.json()).toEqual({ files: ['main.flow'] });

    const guideResponse = await fetch(`${server.url}/SAVE-GUIDE.md`);
    expect(guideResponse.ok).toBe(true);
    expect(await guideResponse.text()).toContain('.flow Format Guide');

    const roughResponse = await fetch(`${server.url}/vendor/roughjs/rough.esm.js`);
    expect(roughResponse.ok).toBe(true);
    expect((await roughResponse.text()).length).toBeGreaterThan(0);

    await server.close();
    const index = servers.indexOf(server);
    if (index >= 0) servers.splice(index, 1);

    let refused = false;
    try {
      const response = await fetch(`${server.url}/api/files`);
      refused = !response.ok;
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });

  it('closes even while a client is connected', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);

    const client = new WebSocket(server.url.replace('http://', 'ws://'));
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => resolve());
      client.once('error', () => reject(new Error('websocket connection failed')));
    });

    await server.close();
    const index = servers.indexOf(server);
    if (index >= 0) servers.splice(index, 1);
  });

  it('rejects with EADDRINUSE when the port is already taken', async () => {
    const workspace = await makeWorkspace();
    const first = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(first);

    await expect(
      startServer({ workspaceRoot: workspace, port: first.port, host: '127.0.0.1' }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
// A picture is filed only under the name its bytes give it.
const IMAGE_PATH = (await imageFilePathFor(inlineImageSourceOf(PNG_BYTES, 'image/png')))!;

describe('the image folder', () => {

  async function startedServer(): Promise<{ server: StartedServer; workspace: string }> {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    return { server, workspace };
  }

  function imageUrl(server: StartedServer, imagePath: string): string {
    return `${server.url}/api/image?path=${encodeURIComponent(imagePath)}`;
  }

  it('stores a picture as a file and serves it back as it was', async () => {
    const { server, workspace } = await startedServer();
    expect((await fetch(imageUrl(server, IMAGE_PATH))).status).toBe(404);

    const stored = await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: PNG_BYTES });
    expect(stored.ok).toBe(true);
    expect(new Uint8Array(await readFile(path.join(workspace, IMAGE_PATH)))).toEqual(PNG_BYTES);

    const served = await fetch(imageUrl(server, IMAGE_PATH));
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG_BYTES);
    expect((await fetch(imageUrl(server, IMAGE_PATH), { method: 'HEAD' })).ok).toBe(true);
  });

  it('refuses bytes that are not the picture the path names', async () => {
    const { server, workspace } = await startedServer();
    await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', body: PNG_BYTES });
    for (const notThePicture of [new Uint8Array([9, 9, 9]), new Uint8Array(0)]) {
      expect((await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', body: notThePicture })).status).toBe(400);
    }
    expect(new Uint8Array(await readFile(path.join(workspace, IMAGE_PATH)))).toEqual(PNG_BYTES);
  });

  it('neither serves nor keeps a file that is not the picture its name says', async () => {
    const { server, workspace } = await startedServer();
    const cutShort = path.join(workspace, IMAGE_PATH);
    await mkdir(path.dirname(cutShort), { recursive: true });
    await writeFile(cutShort, PNG_BYTES.subarray(0, 4));

    const served = await fetch(imageUrl(server, IMAGE_PATH));
    expect(served.status).toBe(404);
    expect(served.headers.get('cache-control') ?? '').not.toContain('immutable');

    expect((await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', body: PNG_BYTES })).ok).toBe(true);
    expect(new Uint8Array(await readFile(cutShort))).toEqual(PNG_BYTES);
    expect(new Uint8Array(await (await fetch(imageUrl(server, IMAGE_PATH))).arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('leaves nothing but the picture behind once it is written', async () => {
    const { server, workspace } = await startedServer();
    await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', body: PNG_BYTES });
    expect(await readdir(path.join(workspace, path.dirname(IMAGE_PATH)))).toEqual([path.basename(IMAGE_PATH)]);
  });

  it('reads and writes nothing but pictures in the image folder', async () => {
    const { server, workspace } = await startedServer();
    for (const elsewhere of ['main.flow', 'grafd.images/../main.flow', 'grafd.images/picture.png', '../outside.png']) {
      expect((await fetch(imageUrl(server, elsewhere))).status).toBe(400);
      expect((await fetch(imageUrl(server, elsewhere), { method: 'PUT', body: PNG_BYTES })).status).toBe(400);
    }
    expect(await readFile(path.join(workspace, 'main.flow'), 'utf8')).toContain('name: T');
  });

  it('never lists a picture among the workspace\'s files', async () => {
    const { server } = await startedServer();
    await fetch(imageUrl(server, IMAGE_PATH), { method: 'PUT', body: PNG_BYTES });
    expect(await (await fetch(`${server.url}/api/files`)).json()).toEqual({ files: ['main.flow'] });
  });
});

describe('websocket rename', () => {
  it('renames a flow file on disk and broadcasts the updated list', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    // The watcher may broadcast the list more than once around the rename, so the test only
    // asserts that a list containing the new name arrives.
    const listPromise = waitForFiles(client, (files) => files.includes('renamed.flow'));
    const resultPromise = waitForRenameResult(client);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'renamed.flow' }));
    const files = await listPromise;
    expect(await resultPromise).toBe(true);
    expect(files).not.toContain('main.flow');

    const content = await fetch(`${server.url}/api/file?path=${encodeURIComponent('renamed.flow')}`);
    expect(content.ok).toBe(true);
    expect(((await content.json()) as { text: string }).text).toContain('name: T');
    const gone = await fetch(`${server.url}/api/file?path=${encodeURIComponent('main.flow')}`);
    expect(gone.status).toBe(404);
  });

  it('supports a case-only rename', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    const listPromise = waitForFiles(client, (files) => files.includes('Main.flow'));
    const resultPromise = waitForRenameResult(client);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'Main.flow' }));
    await listPromise;
    expect(await resultPromise).toBe(true);
    const content = await fetch(`${server.url}/api/file?path=${encodeURIComponent('Main.flow')}`);
    expect(content.ok).toBe(true);
  });

  it('renames a file inside a subfolder and broadcasts the updated list', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'grafd-server-'));
    tempDirectories.push(directory);
    await mkdir(path.join(directory, 'auth'));
    await writeFile(path.join(directory, 'auth', 'login.flow'), 'Login\n');
    const server = await startServer({ workspaceRoot: directory, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    const listPromise = waitForFiles(client, (files) => files.includes('auth/signin.flow'));
    const resultPromise = waitForRenameResult(client);
    client.send(JSON.stringify({ type: 'rename', from: 'auth/login.flow', to: 'auth/signin.flow' }));
    const files = await listPromise;
    expect(await resultPromise).toBe(true);
    expect(files).not.toContain('auth/login.flow');

    const content = await fetch(`${server.url}/api/file?path=${encodeURIComponent('auth/signin.flow')}`);
    expect(content.ok).toBe(true);
    expect(((await content.json()) as { text: string }).text).toBe('Login\n');
  });

  it('ignores a rename whose source is missing', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'missing.flow', to: 'new.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await filesAt(server)).toEqual(['main.flow']);
  });

  it('refuses to overwrite an existing target', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'grafd-server-'));
    tempDirectories.push(directory);
    await writeFile(path.join(directory, 'a.flow'), 'A\n');
    await writeFile(path.join(directory, 'b.flow'), 'B\n');
    const server = await startServer({ workspaceRoot: directory, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'a.flow', to: 'b.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await filesAt(server)).toEqual(['a.flow', 'b.flow']);
    const response = await fetch(`${server.url}/api/file?path=b.flow`);
    expect(((await response.json()) as { text: string }).text).toBe('B\n');
  });

  it('rejects rename paths outside the workspace root', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: '../evil.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await filesAt(server)).toEqual(['main.flow']);
  });

  it('broadcasts the rename to other clients', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const renamer = await openSocket(server);
    const observer = await openSocket(server);
    const renameMessage = waitForRenameMessage(observer);
    const listPromise = waitForFiles(observer, (files) => files.includes('renamed.flow'));
    renamer.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'renamed.flow' }));
    expect(await waitForRenameResult(renamer)).toBe(true);
    expect(await renameMessage).toEqual({ from: 'main.flow', to: 'renamed.flow' });
    expect(await listPromise).toContain('renamed.flow');
  });

  it('refuses to rename onto or away from the manifest', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'grafd.manifest.json' }));
    expect(await waitForRenameResult(client)).toBe(false);
    client.send(JSON.stringify({ type: 'rename', from: 'grafd.manifest.json', to: 'main.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await filesAt(server)).toEqual(['main.flow']);
  });

  it('refuses to move a directory whose name ends in .flow', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'grafd-server-'));
    tempDirectories.push(directory);
    await mkdir(path.join(directory, 'dir.flow'));
    await writeFile(path.join(directory, 'dir.flow', 'inner.flow'), '---\nname: Inner\n---\n');
    const server = await startServer({ workspaceRoot: directory, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'dir.flow', to: 'dir2.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await filesAt(server)).toEqual(['dir.flow/inner.flow']);
  });
});

interface Settled {
  type: 'settled';
  id: number;
  path: string;
  refused?: string;
}

function sendAndSettle(client: WebSocket, change: { type: 'write' | 'delete'; path: string; text?: string; onlyIfPresent?: boolean }, id = 1): Promise<Settled> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timed out waiting for the change to settle')), 3000);
    const listener = (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as Settled;
      if (message.type !== 'settled' || message.id !== id) return;
      clearTimeout(timeout);
      client.off('message', listener);
      resolve(message);
    };
    client.on('message', listener);
    client.send(JSON.stringify({ ...change, id }));
  });
}

describe('writes and moves over the websocket', () => {
  async function started(): Promise<{ server: StartedServer; workspace: string; client: WebSocket }> {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    return { server, workspace, client: await openSocket(server) };
  }

  it('refuses a name no file may have, for a write, a layer and a rename, and says why', async () => {
    const { server, workspace, client } = await started();
    for (const [index, name] of ['bad:name?*.flow', 'bad:x.flow', 'what now?.flow', 'con.flow', 'dot..flow', 'bad:x.flow.canvas.json'].entries()) {
      const settled = await sendAndSettle(client, { type: 'write', path: name, text: 'A\n' }, index + 1);
      expect(settled.refused, name).toEqual(expect.any(String));
    }
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'what now?.flow' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await readdir(workspace)).toEqual(['main.flow']);
    expect(await filesAt(server)).toEqual(['main.flow']);
  });

  it('answers a write it made, and one it could not make with the reason', async () => {
    const { workspace, client } = await started();
    expect((await sendAndSettle(client, { type: 'write', path: 'new/a.flow', text: 'A\n' })).refused).toBeUndefined();
    expect(await readFile(path.join(workspace, 'new', 'a.flow'), 'utf8')).toBe('A\n');
    await mkdir(path.join(workspace, 'taken.flow'));
    expect((await sendAndSettle(client, { type: 'write', path: 'taken.flow', text: 'A\n' }, 2)).refused).toMatch(/folder/);
    expect((await sendAndSettle(client, { type: 'write', path: '../out.flow', text: 'A\n' }, 3)).refused).toMatch(/inside the workspace/);
  });

  it('does not bring back a deleted file for a client saving what it thought was there', async () => {
    const { workspace, client } = await started();
    await rm(path.join(workspace, 'main.flow'));
    const listed = waitForFiles(client, (files) => files.length === 0);
    await sendAndSettle(client, { type: 'write', path: 'main.flow', text: 'A\n', onlyIfPresent: true });
    await sendAndSettle(client, { type: 'write', path: 'main.flow.canvas.json', text: '{}', onlyIfPresent: true }, 2);
    expect(await listed).toEqual([]);
    expect(await readdir(workspace)).toEqual([]);
  });

  it('moves a file and its layer into a new folder, and tidies away one it empties', async () => {
    const { workspace, client } = await started();
    await writeFile(path.join(workspace, 'main.flow.canvas.json'), '{"nodes":{}}');
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'deep/er/main.flow' }));
    expect(await waitForRenameResult(client)).toBe(true);
    expect((await readdir(path.join(workspace, 'deep', 'er'))).sort()).toEqual(['main.flow', 'main.flow.canvas.json']);
    client.send(JSON.stringify({ type: 'rename', from: 'deep/er/main.flow', to: 'main.flow' }));
    expect(await waitForRenameResult(client)).toBe(true);
    expect((await readdir(workspace)).sort()).toEqual(['main.flow', 'main.flow.canvas.json']);
  });
});

// Where the file system allows them, files with odd names were made by other tools and stay usable.
describe.skipIf(process.platform === 'win32')('a file already there under an odd name', () => {
  it('still opens and saves', async () => {
    const workspace = await makeWorkspace();
    await writeFile(path.join(workspace, 'what now?.flow'), 'A\n');
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    expect((await sendAndSettle(client, { type: 'write', path: 'what now?.flow', text: 'B\n', onlyIfPresent: true })).refused).toBeUndefined();
    expect(await readFile(path.join(workspace, 'what now?.flow'), 'utf8')).toBe('B\n');
  });
});

describe('a client writing one file again and again', () => {
  // The watcher reports the first write while the next is landing. Reading the file then finds the
  // first write's text, or half of the next, under the next one's hash; sent back to the client as
  // another tool's edit, it would replace what the client had just written.
  it('is never sent its own writes back as somebody else\'s', async () => {
    const workspace = await makeWorkspace();
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    const sentBack: string[] = [];
    client.on('message', (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as { type?: string; path?: string };
      if (message.type === 'file') sentBack.push(message.path!);
    });

    const filler = 'x'.repeat(200_000);
    for (let round = 0; round < OWN_WRITE_ROUNDS; round++) {
      const layerPath = `flow-${round}.flow.canvas.json`;
      client.send(JSON.stringify({ type: 'write', path: layerPath, text: `{"round":"first ${filler}"}` }));
      await pause(WATCHER_REPORTS_AFTER_MS);
      for (let write = 0; write < 12; write++) {
        client.send(JSON.stringify({ type: 'write', path: layerPath, text: `{"round":"${write} ${filler}"}` }));
        await pause(OWN_WRITE_SPACING_MS);
      }
    }
    await pause(WATCHER_REPORTS_AFTER_MS * 3);
    client.close();
    expect(sentBack).toEqual([]);
  }, 20_000);
});

describe('canvas layers', () => {
  const LAYER = '{"format":"grafd-canvas/1","nodes":{"n":{"shape":"diamond"}}}\n';

  async function readText(server: StartedServer, file: string): Promise<string | null> {
    const response = await fetch(`${server.url}/api/file?path=${encodeURIComponent(file)}`);
    return response.ok ? ((await response.json()) as { text: string }).text : null;
  }

  async function startWithLayer(): Promise<{ server: StartedServer; workspace: string }> {
    const workspace = await makeWorkspace();
    await writeFile(path.join(workspace, 'main.flow.canvas.json'), LAYER);
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    return { server, workspace };
  }

  it('serves a layer but never lists it', async () => {
    const { server } = await startWithLayer();
    expect(await readText(server, 'main.flow.canvas.json')).toBe(LAYER);
    expect(await filesAt(server)).toEqual(['main.flow']);
  });

  it('moves the layer with its .flow, replacing an orphaned layer at the destination', async () => {
    const { server, workspace } = await startWithLayer();
    await writeFile(path.join(workspace, 'renamed.flow.canvas.json'), '{"nodes":{"stale":{"shape":"ellipse"}}}');
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'renamed.flow' }));
    expect(await waitForRenameResult(client)).toBe(true);
    expect(await readText(server, 'renamed.flow.canvas.json')).toBe(LAYER);
    expect(await readText(server, 'main.flow.canvas.json')).toBeNull();
  });

  it('removes an orphaned layer at the destination even when the renamed .flow has none', async () => {
    const workspace = await makeWorkspace();
    await writeFile(path.join(workspace, 'renamed.flow.canvas.json'), LAYER);
    const server = await startServer({ workspaceRoot: workspace, port: 0, host: '127.0.0.1' });
    servers.push(server);
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow', to: 'renamed.flow' }));
    expect(await waitForRenameResult(client)).toBe(true);
    expect(await readText(server, 'renamed.flow.canvas.json')).toBeNull();
  });

  it('refuses a rename of the layer itself', async () => {
    const { server } = await startWithLayer();
    const client = await openSocket(server);
    client.send(JSON.stringify({ type: 'rename', from: 'main.flow.canvas.json', to: 'other.flow.canvas.json' }));
    expect(await waitForRenameResult(client)).toBe(false);
    expect(await readText(server, 'main.flow.canvas.json')).toBe(LAYER);
  });

  it('deletes the layer with its .flow', async () => {
    const { server } = await startWithLayer();
    const client = await openSocket(server);
    const listPromise = waitForFiles(client, (files) => !files.includes('main.flow'));
    client.send(JSON.stringify({ type: 'delete', path: 'main.flow' }));
    await listPromise;
    expect(await readText(server, 'main.flow.canvas.json')).toBeNull();
  });
});
