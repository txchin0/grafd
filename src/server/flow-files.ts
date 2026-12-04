// Filesystem-facing helpers for the .flow editor server: locating .flow files under the
// workspace root, converting between absolute and portable (forward-slash, root-relative)
// paths, and hashing file contents so the watcher can recognize the server's own writes.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { IMAGE_FOLDER, isImageFilePath } from '../shared/canvas-image.js';
import { isCanvasLayerPath, isFlowPath } from '../shared/canvas-layer.js';
import { MANIFEST_FILE_NAME } from '../shared/manifest.js';

export const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', '.claude', 'dist']);

// Only .flow files, their canvas layers and the workspace manifest at the root are readable
// and writable; anything else — other extensions, traversal outside the root, non-string
// input — resolves to null.
export function resolveWorkspacePath(projectRoot: string, relativePath: unknown): string | null {
  if (typeof relativePath !== 'string') return null;
  if (!isWorkspaceFilePath(relativePath)) return null;
  const absolute = path.resolve(projectRoot, relativePath);
  if (!absolute.startsWith(projectRoot + path.sep)) return null;
  return absolute;
}

// A file in the workspace's image folder, which is reached only by a path of the one shape an
// image's `src` may have — so nothing else under the root can be read or written as an image.
export function resolveImagePath(workspaceRoot: string, relativePath: unknown): { imagePath: string; absolute: string } | null {
  if (!isImageFilePath(relativePath)) return null;
  return { imagePath: relativePath, absolute: path.resolve(workspaceRoot, relativePath) };
}

function isWorkspaceFilePath(relativePath: string): boolean {
  return isFlowPath(relativePath) || isCanvasLayerPath(relativePath) || relativePath === MANIFEST_FILE_NAME;
}

export function toPortablePath(projectRoot: string, absolutePath: string): string {
  return path.relative(projectRoot, absolutePath).split(path.sep).join('/');
}

export function listFlowFiles(projectRoot: string): Promise<string[]> {
  return listWorkspaceFiles(projectRoot, isFlowPath);
}

export function listCanvasLayerFiles(projectRoot: string): Promise<string[]> {
  return listWorkspaceFiles(projectRoot, isCanvasLayerPath);
}

// Every picture in the workspace's image folder, by the path a layer names it with.
export async function listImageFiles(workspaceRoot: string): Promise<string[]> {
  const names = await readdir(path.join(workspaceRoot, IMAGE_FOLDER)).catch(() => []);
  return names.map((name) => `${IMAGE_FOLDER}/${name}`).filter(isImageFilePath).sort();
}

async function listWorkspaceFiles(
  projectRoot: string,
  matches: (fileName: string) => boolean,
  directory = projectRoot,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name)) continue;
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listWorkspaceFiles(projectRoot, matches, entryPath)));
    } else if (matches(entry.name)) {
      files.push(toPortablePath(projectRoot, entryPath));
    }
  }
  return files.sort();
}

// A file there but not readable — locked by another process, a directory, not permitted — which a
// writer must never mistake for no file and write over.
export const UNREADABLE_FILE = Symbol('unreadable file');

// A file's text, or null when there is no file at all.
export async function readFileIfPresent(file: string): Promise<string | null | typeof UNREADABLE_FILE> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    return isMissingFileError(error) ? null : UNREADABLE_FILE;
  }
}

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export function contentHash(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}
