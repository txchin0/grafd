import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { access, mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import chokidar from 'chokidar';
import { WebSocketServer, type WebSocket } from 'ws';
import { isPictureNamedBy, mimeTypeOfImageFile } from '../shared/canvas-image.js';
import { canvasLayerPathOf, companionLayerOf, flowPathOfCanvasLayer, isCanvasLayerPath, isFlowPath } from '../shared/canvas-layer.js';
import { flowPathProblem } from '../shared/flow-path-rules.js';
import { contentHash, listFlowFiles, reasonNotToTouch, resolveImagePath, resolveWorkspacePath, toPortablePath } from './flow-files.js';

export const DEFAULT_WORKSPACE = '.grafd';
export const DEFAULT_PORT = 3103;
export const DEFAULT_HOST = '127.0.0.1';
const COMPILED_OUTPUT_SETTLE_MS = 120;
// A pasted picture is scaled down before it is stored, so this is far more than one ever is; it
// only keeps a stray request from filling the disk.
const LARGEST_IMAGE_UPLOAD = '32mb';
// A file is named by its bytes, so what a path serves never changes.
const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
// A picture being written is staged under a name no image path can have, so a reader never finds it.
const STAGED_IMAGE_SUFFIX = '.partial';
// This file runs from dist/server, two levels below the package root. Static assets stay
// under the package; the .flow workspace defaults to .grafd/ relative to the package root
// and can be overridden with a path argument (absolute, or relative to the package root).
const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
// The server used to serve `repoRoot/node_modules/roughjs/bundled`, which breaks in an
// installed package: npm hoists roughjs to the consumer's node_modules, not inside
// node_modules/grafd/node_modules. Resolving from this module finds it in either place.
const require = createRequire(import.meta.url);
const roughjsBundledRoot = path.join(path.dirname(require.resolve('roughjs/package.json')), 'bundled');

export interface StartServerOptions {
  workspaceRoot?: string;
  projectRoot?: string;
  port?: number;
  host?: string;
  dev?: boolean;
}

export interface StartedServer {
  port: number;
  host: string;
  url: string;
  workspaceRoot: string;
  close(): Promise<void>;
}

// The picture at `imagePath`, or null when there is none — including a file there that is not the
// picture its name says, which is no picture however it got there.
async function readPicture(absolute: string, imagePath: string): Promise<Buffer | null> {
  const bytes = await readFile(absolute).catch(() => null);
  return bytes && (await isPictureNamedBy(imagePath, bytes)) ? bytes : null;
}

// Files a picture whose bytes are already known to be the one its path names. A file there that
// already is that picture is left alone; anything else there is replaced. The bytes are written
// beside the file and renamed over it, so the path never holds part of a picture, even when a
// write is cut short.
async function storePicture(absolute: string, imagePath: string, bytes: Buffer): Promise<void> {
  if (await readPicture(absolute, imagePath)) return;
  const staging = `${absolute}.${randomUUID()}${STAGED_IMAGE_SUFFIX}`;
  try {
    await writeFile(staging, bytes);
    await rename(staging, absolute);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
}

const OUTSIDE_WORKSPACE = 'The path is not a .flow file inside the workspace.';

const FAILURE_REASONS: Readonly<Record<string, string>> = {
  EACCES: 'The file or its folder cannot be written to (permission denied).',
  EPERM: 'The file or its folder cannot be written to (permission denied).',
  EROFS: 'The disk is read-only.',
  EBUSY: 'Another program is using the file.',
  ENOSPC: 'The disk is full.',
  ENAMETOOLONG: 'The path is too long.',
  EISDIR: 'A folder already has that name.',
  EEXIST: 'A file is where the path needs a folder.',
  ENOTDIR: 'A file is where the path needs a folder.',
};

function reasonOfFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code ?? '';
  return FAILURE_REASONS[code] ?? `The server could not write the file${code ? ` (${code})` : ''}.`;
}

function normalizePort(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new RangeError(`Port must be an integer between 0 and 65535, got ${value}`);
  }
  return value;
}

// A bind failure surfaces on the HTTP server and, because ws forwards the HTTP server's
// error events onto itself, on the WebSocket server too. The HTTP server's events are the
// single authority for the promise; the WebSocketServer listener only swallows the
// forwarded duplicate so it is never left unhandled.
async function listenForRequests(
  httpServer: Server,
  socketServer: WebSocketServer,
  port: number,
  host: string,
): Promise<void> {
  socketServer.on('error', () => undefined);
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.once('listening', resolve);
    httpServer.listen(port, host);
  });
}

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? path.join(repoRoot, DEFAULT_WORKSPACE));
  // Reference targets are relative to the project root — the directory an agent works in,
  // which is where Grafd was launched from — not to the .flow workspace under it.
  const projectRoot = options.projectRoot ? path.resolve(options.projectRoot) : process.cwd();
  const host = options.host ?? DEFAULT_HOST;
  const port = normalizePort(options.port ?? DEFAULT_PORT);
  const developmentMode = options.dev ?? false;

  const app = express();
  app.use(express.static(path.join(repoRoot, 'public')));
  app.use('/js', express.static(path.join(repoRoot, 'dist', 'client')));
  app.use('/shared', express.static(path.join(repoRoot, 'dist', 'shared')));
  app.use('/vendor/roughjs', express.static(roughjsBundledRoot));

  app.get('/api/files', async (_request, response) => {
    response.json({ files: await listFlowFiles(workspaceRoot) });
  });

  // Reports the absolute root so the client can turn a node's file references into editor
  // deep links, plus the workspace's portable path under that root so a rename can rewrite
  // project-root-relative reference targets. It exposes paths only — no file access hangs
  // off it.
  app.get('/api/project-root', (_request, response) => {
    response.json({ root: projectRoot, workspaceRoot: toPortablePath(projectRoot, workspaceRoot) });
  });

  app.get('/SAVE-GUIDE.md', (_request, response) => {
    response.sendFile(path.join(repoRoot, 'SAVE-GUIDE.md'));
  });

  app.get('/api/file', async (request, response) => {
    const absolute = resolveWorkspacePath(workspaceRoot, String(request.query.path ?? ''));
    if (!absolute) {
      response.status(400).json({ error: 'invalid path' });
      return;
    }
    // A file just created, or restored, is answered for once it is on disk rather than as missing.
    await fileOperations.get(absolute);
    try {
      response.json({ path: request.query.path, text: await readFile(absolute, 'utf8') });
    } catch {
      // Most graphs have no canvas layer, so a missing one is the normal case rather than an
      // error — and a 404 for every graph opened would fill the browser console.
      if (isCanvasLayerPath(String(request.query.path))) response.json({ path: request.query.path, text: null });
      else response.status(404).json({ error: 'not found' });
    }
  });

  app.get('/api/image', async (request, response) => {
    const image = resolveImagePath(workspaceRoot, request.query.path);
    if (!image) {
      response.status(400).json({ error: 'invalid path' });
      return;
    }
    const { absolute, imagePath } = image;
    const bytes = await readPicture(absolute, imagePath);
    if (bytes) response.set('Cache-Control', IMAGE_CACHE_CONTROL).type(mimeTypeOfImageFile(absolute)).send(bytes);
    else response.status(404).json({ error: 'not found' });
  });

  app.put('/api/image', express.raw({ type: () => true, limit: LARGEST_IMAGE_UPLOAD }), async (request, response) => {
    const image = resolveImagePath(workspaceRoot, request.query.path);
    const bytes: unknown = request.body;
    if (!image || !Buffer.isBuffer(bytes) || !(await isPictureNamedBy(image.imagePath, bytes))) {
      response.status(400).json({ error: 'invalid image' });
      return;
    }
    try {
      await mkdir(path.dirname(image.absolute), { recursive: true });
      await storePicture(image.absolute, image.imagePath, bytes);
      response.status(204).end();
    } catch {
      response.status(500).json({ error: 'not written' });
    }
  });

  const httpServer = createServer(app);
  const socketServer = new WebSocketServer({ server: httpServer });
  const lastWrittenHashes = new Map<string, string>();
  const fileOperations = new Map<string, Promise<void>>();
  let compiledOutputWatcher: chokidar.FSWatcher | null = null;
  let pendingReload: NodeJS.Timeout | null = null;
  let closed = false;

  // A write or delete is answered with `settled` once it is done or refused, carrying its `id`: the
  // client keeps whatever has not been answered, to send again when a connection is lost.
  interface WriteMessage {
    type: 'write';
    path: string;
    text: string;
    id?: number;
    // The client is saving a .flow it believes is there (or the canvas layer of one). If another
    // tool has deleted it since, the write is dropped rather than bringing the file back.
    onlyIfPresent?: boolean;
  }

  interface DeleteMessage {
    type: 'delete';
    path: string;
    id?: number;
  }

  interface FilesRequestMessage {
    type: 'files-request';
  }

  interface RenameMessage {
    type: 'rename';
    from: string;
    to: string;
    id?: number;
  }

  type ClientMessage = WriteMessage | DeleteMessage | RenameMessage | FilesRequestMessage;

  function broadcast(message: object, { except }: { except?: WebSocket } = {}): void {
    const payload = JSON.stringify(message);
    for (const client of socketServer.clients) {
      if (client !== except && client.readyState === client.OPEN) client.send(payload);
    }
  }

  // The rename result gates client-side state (the editor only re-keys its handles after the
  // move is confirmed), so it must always be sent for an attempted rename — even when the
  // operation fails after the move. A socket that closed mid-rename is skipped; the client
  // reconciles through the next file-list broadcast.
  function sendRenameResult(socket: WebSocket, ok: boolean, id?: number): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify({ type: 'rename-result', ok, id }));
    }
  }

  // `refused` is why the file was not written or deleted, in words for the user.
  function sendSettled(socket: WebSocket, message: WriteMessage | DeleteMessage, refused: string | null = null): void {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify({ type: 'settled', id: message.id, path: message.path, ...(refused == null ? {} : { refused }) }));
  }

  async function answeringWhenSettled(
    socket: WebSocket,
    message: WriteMessage | DeleteMessage,
    operation: () => Promise<void>,
  ): Promise<void> {
    const refused = await reasonNotToTouch(workspaceRoot, message.path);
    if (refused) {
      sendSettled(socket, message, refused);
      return;
    }
    try {
      await operation();
      sendSettled(socket, message);
    } catch (error) {
      sendSettled(socket, message, reasonOfFailure(error));
      await sendFileList(socket);
      throw error;
    }
  }

  // One in-flight file operation per path. The message handler is async, so without this two
  // messages arriving close together — an undo burst, a debounced commit landing on a drag —
  // start two independent writeFile calls on the same path. Each truncates and writes from
  // offset zero on its own descriptor, so a shorter write finishing inside a longer one leaves
  // the longer one's tail past the end of the file: silent corruption that the tolerant .flow
  // parser then reads as extra nodes. Chaining also keeps `lastWrittenHashes` and the broadcast
  // in the order the writes actually land.
  //
  // A rename spans two paths, so it chains onto both queues: it waits for anything already
  // queued on either, and anything queued after it on either waits for the move.
  function queueFileOperation(paths: string[], operation: () => Promise<void>): Promise<void> {
    const settled = Promise.allSettled(paths.map((filePath) => fileOperations.get(filePath) ?? Promise.resolve()));
    // `.then(op, op)` rather than `.finally`: a failed operation must not cancel the ones queued
    // behind it, which are usually the writes that would have corrected it.
    const next = settled.then(operation, operation);
    const tracked = next.catch((error) => {
      console.error('File operation failed', paths.join(' -> '), error);
    });
    for (const filePath of paths) fileOperations.set(filePath, tracked);
    void tracked.then(() => {
      for (const filePath of paths) {
        if (fileOperations.get(filePath) === tracked) fileOperations.delete(filePath);
      }
    });
    return tracked;
  }

  socketServer.on('connection', (socket) => {
    // The client reloads on any reconnect while this is set, which covers the compile that
    // restarts the server before its own reload broadcast can go out.
    socket.send(JSON.stringify({ type: 'hello', reloadOnReconnect: developmentMode }));
    socket.on('message', (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }
      if (message.type === 'write') {
        const { path: portablePath, text } = message;
        const absolute = resolveWorkspacePath(workspaceRoot, portablePath);
        if (!absolute || typeof text !== 'string') {
          sendSettled(socket, message, OUTSIDE_WORKSPACE);
          return;
        }
        // A layer is written after whatever is queued for its .flow, which has to be there first.
        const flowAbsolute = isCanvasLayerPath(portablePath)
          ? resolveWorkspacePath(workspaceRoot, flowPathOfCanvasLayer(portablePath))!
          : absolute;
        const paths = [...new Set([absolute, flowAbsolute])];
        void queueFileOperation(paths, () => answeringWhenSettled(socket, message, async () => {
          if (message.onlyIfPresent && !(await isFile(flowAbsolute))) {
            await sendFileList(socket);
            return;
          }
          // Recorded here rather than on receipt so the watcher's echo suppression follows the
          // order the writes land in, not the order they were queued.
          lastWrittenHashes.set(absolute, contentHash(text));
          try {
            await mkdir(path.dirname(absolute), { recursive: true });
            await writeFile(absolute, text, 'utf8');
          } catch (error) {
            lastWrittenHashes.delete(absolute);
            throw error;
          }
          broadcast({ type: 'file', path: portablePath, text }, { except: socket });
        }));
      } else if (message.type === 'delete') {
        const { path: portablePath } = message;
        const absolute = resolveWorkspacePath(workspaceRoot, portablePath);
        if (!absolute) {
          sendSettled(socket, message, OUTSIDE_WORKSPACE);
          return;
        }
        const companion = companionLayerOf(portablePath);
        const companionAbsolute = companion ? resolveWorkspacePath(workspaceRoot, companion) : null;
        void queueFileOperation(companionAbsolute ? [absolute, companionAbsolute] : [absolute], () => answeringWhenSettled(socket, message, async () => {
          await removeWorkspaceFile(absolute);
          const companionExisted = companionAbsolute != null && (await isFile(companionAbsolute));
          if (companionAbsolute) await removeWorkspaceFile(companionAbsolute);
          await removeEmptyParentDirectories(path.dirname(absolute));
          // A canvas layer is never listed, so its removal is announced on its own.
          if (isCanvasLayerPath(portablePath)) broadcast({ type: 'deleted', path: portablePath }, { except: socket });
          if (companion && companionExisted) broadcast({ type: 'deleted', path: companion }, { except: socket });
          await broadcastFileList();
        }));
      } else if (message.type === 'files-request') {
        void Promise.allSettled([...fileOperations.values()]).then(() => sendFileList(socket));
      } else if (message.type === 'rename') {
        const { from, to, id } = message;
        // Renames move .flow files only — the manifest is client-owned UI state and must not
        // be relocatable through the same path, and a canvas layer moves only with its .flow
        // (below). resolveWorkspacePath also admits both for read/write, so the extension is
        // enforced here rather than by that helper.
        const absolute = resolveWorkspacePath(workspaceRoot, from);
        const toAbsolute = resolveWorkspacePath(workspaceRoot, to);
        if (!absolute || !toAbsolute || !isFlowPath(from) || !isFlowPath(to) || flowPathProblem(to)) {
          sendRenameResult(socket, false, id);
          return;
        }
        const companionPaths = [canvasLayerAbsolutePathOf(from), canvasLayerAbsolutePathOf(to)]
          .filter((companion): companion is string => companion != null);
        void queueFileOperation([absolute, toAbsolute, ...companionPaths], async () => {
          let ok = false;
          try {
            ok = await renameWorkspaceFile(absolute, toAbsolute, from, to, socket);
          } catch (error) {
            console.error('Failed to rename', absolute, 'to', toAbsolute, error);
          }
          sendRenameResult(socket, ok, id);
        });
      }
    });
  });

  // The move itself, plus the watcher-echo suppression and the list broadcast that go with
  // it. Returns whether the file actually moved.
  async function renameWorkspaceFile(
    absolute: string,
    toAbsolute: string,
    portableFrom: string,
    portableTo: string,
    except: WebSocket,
  ): Promise<boolean> {
    if (!(await isFile(absolute)) || (await reasonNotToTouch(workspaceRoot, portableFrom))) return false;
    // Never let a rename overwrite an existing file; a case-only rename is the same file on
    // a case-insensitive filesystem and is the one exception.
    if ((await pathExists(toAbsolute)) && !(await sameFilePath(absolute, toAbsolute))) return false;
    try {
      await mkdir(path.dirname(toAbsolute), { recursive: true });
      await rename(absolute, toAbsolute);
    } catch (error) {
      console.error('Failed to rename', absolute, 'to', toAbsolute, error);
      await removeEmptyParentDirectories(path.dirname(toAbsolute));
      return false;
    }
    carryWrittenHash(absolute, toAbsolute);
    await moveCanvasLayer(portableFrom, portableTo);
    await removeEmptyParentDirectories(path.dirname(absolute));
    // Other clients retarget their open flow and cached documents from this message; it goes
    // out before the file list so the old path is never mistaken for a deletion.
    broadcast({ type: 'rename', from: portableFrom, to: portableTo }, { except });
    await broadcastFileList();
    return true;
  }

  function carryWrittenHash(fromAbsolute: string, toAbsolute: string): void {
    const hash = lastWrittenHashes.get(fromAbsolute);
    if (!hash) return;
    lastWrittenHashes.delete(fromAbsolute);
    // Carried to the new path so the watcher's `add` echo for the moved file is suppressed
    // here too: other clients receive the file list, not a content push, exactly as with an
    // external rename.
    lastWrittenHashes.set(toAbsolute, hash);
  }

  async function removeWorkspaceFile(absolute: string): Promise<void> {
    lastWrittenHashes.delete(absolute);
    await rm(absolute, { force: true });
  }

  function canvasLayerAbsolutePathOf(portableFlowPath: string): string | null {
    return resolveWorkspacePath(workspaceRoot, canvasLayerPathOf(portableFlowPath));
  }

  // A .flow's canvas layer follows it. Clients re-key their own copy from the rename message,
  // so the move sends nothing of its own. Best-effort: the .flow has already moved, and
  // reporting the rename as failed would leave the client writing to the old path.
  async function moveCanvasLayer(portableFrom: string, portableTo: string): Promise<void> {
    const layer = canvasLayerAbsolutePathOf(portableFrom);
    const destination = canvasLayerAbsolutePathOf(portableTo);
    if (!layer || !destination) return;
    try {
      await replaceWithCanvasLayer(layer, destination);
    } catch (error) {
      console.error('Failed to move the canvas layer', layer, 'to', destination, error);
    }
  }

  // Whatever sits at the destination is an orphan — no .flow owns it, or the rename would have
  // been refused — and is overwritten.
  async function replaceWithCanvasLayer(layer: string, destination: string): Promise<void> {
    if (await sameFilePath(layer, destination)) {
      await rename(layer, destination);
      return;
    }
    await removeWorkspaceFile(destination);
    if (!(await isFile(layer))) return;
    await rename(layer, destination);
    carryWrittenHash(layer, destination);
  }

  // Whether two absolute paths name the same entry. realpath resolves to the on-disk casing
  // on Windows, so the two spellings of one file compare equal there, while two genuinely
  // distinct files — e.g. main.flow and Main.flow both present on a case-sensitive
  // filesystem — never do.
  async function sameFilePath(a: string, b: string): Promise<boolean> {
    try {
      return (await realpath(a)) === (await realpath(b));
    } catch {
      return false;
    }
  }

  async function pathExists(absolute: string): Promise<boolean> {
    try {
      await access(absolute);
      return true;
    } catch {
      return false;
    }
  }

  async function isFile(absolute: string): Promise<boolean> {
    try {
      return (await stat(absolute)).isFile();
    } catch {
      return false;
    }
  }

  async function removeEmptyParentDirectories(directory: string): Promise<void> {
    try {
      while (directory.startsWith(workspaceRoot + path.sep)) {
        if ((await readdir(directory)).length > 0) return;
        await rmdir(directory);
        directory = path.dirname(directory);
      }
    } catch {
      // A concurrent write into the directory loses the race benignly — leave it in place.
    }
  }

  // In turn with the writes to the same file. Read while one is landing, the file holds the text
  // before it, or part of it, under a hash already moved on to the new text — and would go back to
  // the client that is writing as another tool's edit, undoing what it just wrote.
  function handleFileChangedOnDisk(relativePath: string): Promise<void> {
    const absolute = path.resolve(workspaceRoot, relativePath);
    return queueFileOperation([absolute], () => broadcastUnlessOwnWrite(absolute));
  }

  async function broadcastUnlessOwnWrite(absolute: string): Promise<void> {
    let text: string;
    try {
      text = await readFile(absolute, 'utf8');
    } catch {
      return;
    }
    const isOwnWrite = lastWrittenHashes.get(absolute) === contentHash(text);
    if (isOwnWrite) return;
    broadcast({ type: 'file', path: toPortablePath(workspaceRoot, absolute), text });
  }

  async function sendFileList(socket: WebSocket): Promise<void> {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify({ type: 'files', files: await listFlowFiles(workspaceRoot) }));
  }

  async function broadcastFileList(): Promise<void> {
    broadcast({ type: 'files', files: await listFlowFiles(workspaceRoot) });
  }

  const watcher = chokidar.watch(['**/*.flow', '**/*.flow.canvas.json'], {
    cwd: workspaceRoot,
    ignored: /(^|[\\/])(node_modules|\.git|\.claude|dist)([\\/]|$)/,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
  });
  // Windows refuses to watch a file or folder that is just being deleted. Without a listener that
  // would end the server, over something that no longer needs watching.
  watcher.on('error', (error) => console.error('Watching the workspace failed for one path', error));
  watcher.on('change', handleFileChangedOnDisk);
  watcher.on('add', async (relativePath) => {
    await handleFileChangedOnDisk(relativePath);
    if (!isCanvasLayerPath(relativePath)) await broadcastFileList();
  });
  watcher.on('unlink', async (relativePath) => {
    const portablePath = toPortablePath(workspaceRoot, path.resolve(workspaceRoot, relativePath));
    // A canvas layer is not listed, so its removal is announced on its own.
    if (isCanvasLayerPath(portablePath)) broadcast({ type: 'deleted', path: portablePath });
    else await broadcastFileList();
  });

  // `tsc --watch` rewrites many files per compile, so the reload is deferred until emission
  // has gone quiet rather than fired per file.
  function watchCompiledOutputForReload(): void {
    compiledOutputWatcher = chokidar.watch(
      [path.join(repoRoot, 'dist', 'client'), path.join(repoRoot, 'dist', 'shared')],
      { ignoreInitial: true },
    );
    const scheduleReload = (): void => {
      if (pendingReload) clearTimeout(pendingReload);
      pendingReload = setTimeout(() => broadcast({ type: 'reload' }), COMPILED_OUTPUT_SETTLE_MS);
    };
    compiledOutputWatcher.on('add', scheduleReload);
    compiledOutputWatcher.on('change', scheduleReload);
  }

  if (developmentMode) watchCompiledOutputForReload();

  async function disposeWatchers(): Promise<void> {
    await watcher.close();
    if (compiledOutputWatcher) await compiledOutputWatcher.close();
  }

  // ws only fires its close callback once every client has disconnected, so
  // shutting down with an editor tab open would otherwise hang forever.
  async function closeSocketServer(): Promise<void> {
    for (const client of socketServer.clients) client.terminate();
    await new Promise<void>((resolve) => socketServer.close(() => resolve()));
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    if (pendingReload) {
      clearTimeout(pendingReload);
      pendingReload = null;
    }
    await disposeWatchers();
    await closeSocketServer();
    await new Promise<void>((resolve) => {
      if (!httpServer.listening) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
    });
    await Promise.allSettled([...fileOperations.values()]);
  }

  try {
    await listenForRequests(httpServer, socketServer, port, host);
  } catch (error) {
    await disposeWatchers();
    await closeSocketServer();
    throw error;
  }

  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : port;
  const displayHost =
    host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const url = `http://${displayHost}:${actualPort}`;
  const mode = developmentMode ? ', live reload on' : '';
  console.log(`Grafd editor running at ${url} (watching ${workspaceRoot}${mode})`);

  return { port: actualPort, host, url, workspaceRoot, close };
}
