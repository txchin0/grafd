// Workspace export: bundles every .flow file with its canvas layer, the pictures those layers are
// drawn from, the workspace manifest, and SAVE-GUIDE.md (the how-to-read-this-format guide for AI
// agents) into a downloadable .zip. A picture no layer uses any more is left behind. The
// guide is fetched from the app's own static assets so the export always matches the deployed
// editor's format implementation.

import { decodedInlineImage, imageFilePathsIn } from '../shared/canvas-image.js';
import { canvasLayerPathOf, parseCanvasLayer } from '../shared/canvas-layer.js';
import { MANIFEST_FILE_NAME, serializeManifest, type WorkspaceManifest } from '../shared/manifest.js';
import { createZipArchive, type ZipEntry } from './zip.js';
import { downloadBlob, safeFileStem } from './download.js';

export const SAVE_GUIDE_FILE_NAME = 'SAVE-GUIDE.md';

export interface ExportSource {
  // The .flow files; each one's canvas layer is looked up beside it, since listings omit them.
  files: string[];
  readFile(path: string): Promise<string | null>;
  // A URL the image at a path in the workspace's image folder can be fetched from, as
  // `Workspace.readImage` gives it.
  readImage(path: string): Promise<string | null>;
  manifest: WorkspaceManifest;
  workspaceLabel: string;
}

export async function exportWorkspaceAsZip(source: ExportSource): Promise<void> {
  const entries = await workspaceEntriesOf(source);
  entries.push({ path: SAVE_GUIDE_FILE_NAME, text: await fetchSaveGuide() });

  const archive = createZipArchive(entries);
  downloadBlob(new Blob([archive as BlobPart], { type: 'application/zip' }), archiveName(source.workspaceLabel));
}

// Everything of the workspace itself that an export carries: each .flow, its canvas layer, the
// pictures those layers are drawn from, and the manifest.
export async function workspaceEntriesOf(source: Omit<ExportSource, 'workspaceLabel'>): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  const imagePaths = new Set<string>();
  for (const path of source.files) {
    const flowText = await source.readFile(path);
    if (flowText != null) entries.push({ path, text: flowText });
    const layerText = await source.readFile(canvasLayerPathOf(path));
    if (layerText == null) continue;
    entries.push({ path: canvasLayerPathOf(path), text: layerText });
    for (const imagePath of imageFilePathsIn(parseCanvasLayer(layerText).drawings)) imagePaths.add(imagePath);
  }
  for (const imagePath of [...imagePaths].sort()) {
    const bytes = await imageBytesAt(await source.readImage(imagePath));
    if (bytes) entries.push({ path: imagePath, bytes });
  }
  entries.push({ path: MANIFEST_FILE_NAME, text: serializeManifest(source.manifest) });
  return entries;
}

// A backend hands a picture over as whatever URL the page can draw it from: the picture itself
// inline, or an address to fetch. Null when it has no such picture, or it cannot be fetched — the
// export then goes without it, and the editor draws its box empty.
async function imageBytesAt(url: string | null): Promise<Uint8Array | null> {
  if (url == null) return null;
  const inline = decodedInlineImage(url);
  if (inline) return inline.bytes;
  try {
    const response = await fetch(url);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

async function fetchSaveGuide(): Promise<string> {
  const response = await fetch(`./${SAVE_GUIDE_FILE_NAME}`);
  if (!response.ok) throw new Error(`SAVE-GUIDE.md is not available (HTTP ${response.status})`);
  return response.text();
}

function archiveName(workspaceLabel: string): string {
  return `${safeFileStem(workspaceLabel) || 'grafd-workspace'}.flow.zip`;
}
