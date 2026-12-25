// Choosing paths for .flow files: normalising what the user typed, and picking a free name
// beside the ones already in the workspace. Pure functions over the workspace's flat portable
// paths — no DOM, no workspace I/O.
//
// Every "is this name taken" check is case-insensitive. The file systems Grafd writes to are
// commonly case-insensitive, so a candidate differing only in case would clobber the file it
// was meant to sit beside rather than becoming a new one.

import { flowPathProblem } from '../shared/flow-path-rules.js';

const FLOW_EXTENSION = '.flow';

export function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

// The path from `fromFolder` ('' for the workspace root) to the file `toPath`, e.g.
// from "a/b" to "a/c/d.flow" is "../c/d.flow". Used when a rename changes the relative
// path other files need to spell to reach it.
export function relativizePath(fromFolder: string, toPath: string): string {
  const fromSegments = fromFolder ? fromFolder.split('/') : [];
  const toSegments = toPath.split('/');
  const toFolderDepth = toSegments.length - 1;
  let common = 0;
  while (common < fromSegments.length && common < toFolderDepth && fromSegments[common] === toSegments[common]) {
    common += 1;
  }
  const climbs = fromSegments.length - common;
  const rest = toSegments.slice(common).join('/');
  return climbs === 0 ? rest : `${'../'.repeat(climbs)}${rest}`;
}

function join(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

export function findExistingFile(files: string[], name: string): string | undefined {
  const lowered = name.toLowerCase();
  return files.find((file) => file.toLowerCase() === lowered);
}

// Why a file cannot be given this path in a workspace already holding `files`, or null when it can.
export function newFlowPathProblem(files: string[], path: string): string | null {
  const problem = flowPathProblem(path);
  if (problem) return problem;
  const existing = findExistingFile(files, path);
  if (existing) return `${existing} already exists — pick another name.`;
  const lowered = path.toLowerCase();
  const fileInTheWay = files.find((file) => lowered.startsWith(`${file.toLowerCase()}/`));
  if (fileInTheWay) return `${fileInTheWay} is a file, so nothing can be put inside it.`;
  const isFolder = files.some((file) => file.toLowerCase().startsWith(`${lowered}/`));
  return isFolder ? `${path} is a folder — pick another name.` : null;
}

// A path typed into an existing folder in other capitals goes into that folder, spelled as it is:
// where the file system ignores case the file lands there anyway, and where it does not, a second
// folder differing only in case would not survive being copied to one that does.
export function withExistingFolderSpelling(files: string[], path: string): string {
  const folder = folderOf(path);
  if (!folder) return path;
  const depth = folder.split('/').length;
  for (let kept = depth; kept > 0; kept -= 1) {
    const typed = folder.split('/').slice(0, kept).join('/');
    const existing = files.find((file) => file.toLowerCase().startsWith(`${typed.toLowerCase()}/`));
    if (existing) return existing.slice(0, typed.length) + path.slice(typed.length);
  }
  return path;
}

// Accepts what the user typed in the new-file box: backslashes become separators, a leading slash
// is the top of the workspace, and the extension is implied. Returns '' for a name with nothing in it.
export function normalizeFlowPath(rawName: string): string {
  const name = portableText(rawName).replace(/^\/+/, '');
  if (!name) return '';
  return name.endsWith(FLOW_EXTENSION) ? name : `${name}${FLOW_EXTENSION}`;
}

function portableText(rawName: string): string {
  return rawName.trim().replace(/\\/g, '/');
}

// Whether what was typed says where in the workspace the file goes, rather than only its name.
export function namesAFolder(rawName: string): boolean {
  return portableText(rawName).includes('/');
}

export function nextUntitledFlowName(files: string[]): string {
  for (let index = files.length + 1; ; index += 1) {
    const candidate = `untitled-${index}${FLOW_EXTENSION}`;
    if (!findExistingFile(files, candidate)) return candidate;
  }
}

export function copyFlowPath(files: string[], path: string): string {
  const base = path.replace(/\.flow$/, '');
  let candidate = `${base} copy${FLOW_EXTENSION}`;
  let counter = 2;
  while (findExistingFile(files, candidate)) {
    candidate = `${base} copy ${counter}${FLOW_EXTENSION}`;
    counter += 1;
  }
  return candidate;
}

export function kebabFileName(blockName: string): string {
  const slug = blockName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const name = `${slug || 'subgraph'}${FLOW_EXTENSION}`;
  return flowPathProblem(name) ? `${slug}-graph${FLOW_EXTENSION}` : name;
}

// A subgraph extracted out of a node lands beside the file that owns it, so `expand` links
// inside the moved nodes keep resolving and the parent's new link is a bare file name.
export function extractedFlowPath(files: string[], ownerPath: string, graphName: string): string {
  const folder = folderOf(ownerPath);
  const name = kebabFileName(graphName);
  let candidate = join(folder, name);
  let counter = 2;
  while (findExistingFile(files, candidate)) {
    candidate = join(folder, name.replace(/\.flow$/, `-${counter}${FLOW_EXTENSION}`));
    counter += 1;
  }
  return candidate;
}
