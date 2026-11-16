// A picture on a graph's canvas layer: a drawing of kind `image`, filed under a graph scope like a
// stroke or a text, drawn into its `box` in the scope's own units.
//
// Its pixels come from its `src`, which is one of two things. The editor writes the path of a file
// in the workspace's image folder (`grafd.images/<hash>.<ext>`): the layer then holds a few dozen
// characters per picture, so it is not rewritten megabytes at a time on every edit, nor held whole
// in every undo step. A file is named by a hash of its bytes, so one picture is stored once however
// often it is pasted or copied, a file never changes once written, and renaming or copying a .flow
// needs to move nothing. Or `src` is the picture itself as a base64 `data:` URL, which needs no
// file beside the layer — what the first editors wrote, and what a layer written by hand may use.
//
// Only raster sources are accepted, and never a remote URL: that would make the editor fetch from
// wherever a layer points and taint every export, and an SVG can carry markup of its own.

import type { Drawing } from './canvas-layer.js';
import { drawingBoxOf, storedDrawingBox } from './drawing-geometry.js';
import type { Rect } from './flow-format.js';

export const IMAGE_KIND = 'image';
// At the workspace root, beside grafd.manifest.json.
export const IMAGE_FOLDER = 'grafd.images';

// The raster types an image may be, each with the extension its file is given.
const IMAGE_FILE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const IMAGE_MIME_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(IMAGE_FILE_EXTENSIONS).map(([mimeType, extension]) => [extension, mimeType]),
);

// A file is named by the first 32 hex digits of its bytes' SHA-256: far past any chance of two
// pictures in one workspace sharing a name, and short enough to read in a layer.
const IMAGE_HASH_LENGTH = 32;
const INLINE_IMAGE_SOURCE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_FILE_PATH = new RegExp(`^${IMAGE_FOLDER.replace('.', '\\.')}/([0-9a-f]{${IMAGE_HASH_LENGTH}})\\.(?:png|jpg|webp|gif)$`);

export interface ImageDrawing {
  kind: typeof IMAGE_KIND;
  id: string;
  graph: string | null;
  // The path of a file in the workspace's image folder, or a `data:image/…;base64,` URL.
  src: string;
  box: Rect;
}

// Null for anything that is not a drawable image: without a usable source or box there is
// nothing to draw.
export function imageDrawingOf(drawing: Drawing): ImageDrawing | null {
  if (drawing.kind !== IMAGE_KIND || typeof drawing.id !== 'string' || drawing.id === '') return null;
  if (drawing.graph !== undefined && typeof drawing.graph !== 'string') return null;
  if (!isImageSource(drawing.src)) return null;
  const box = drawingBoxOf(drawing.box);
  if (!box) return null;
  return { kind: IMAGE_KIND, id: drawing.id, graph: drawing.graph ?? null, src: drawing.src, box };
}

export function isImageSource(value: unknown): value is string {
  return isImageFilePath(value) || isInlineImageSource(value);
}

export function isInlineImageSource(value: unknown): value is string {
  return typeof value === 'string' && INLINE_IMAGE_SOURCE.test(value);
}

// The one shape a path into the image folder may have, which is also all a backend will read or
// write there: nothing else can be reached through an image's `src`.
export function isImageFilePath(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_FILE_PATH.test(value);
}

export function mimeTypeOfImageFile(path: string): string {
  return IMAGE_MIME_TYPES[path.slice(path.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
}

// The bytes an inline source holds and their type, or null when it is not one.
export function decodedInlineImage(source: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = INLINE_IMAGE_SOURCE.exec(source);
  if (!match) return null;
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { mimeType: match[1], bytes };
}

// Spread into String.fromCharCode a slice at a time: a whole picture at once overflows the stack.
const BASE64_CHUNK_BYTES = 0x8000;

export function inlineImageSourceOf(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK_BYTES));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

// Where the picture an inline source holds is filed in the image folder. Null when the source is
// not one, or where the page has no hashing to name it with (a page served over plain http from
// another machine has none) — the picture then stays inline, which always works.
export async function imageFilePathFor(inlineSource: string): Promise<string | null> {
  const image = decodedInlineImage(inlineSource);
  const hash = image ? await imageHashOf(image.bytes) : null;
  if (!image || !hash) return null;
  return `${IMAGE_FOLDER}/${hash}.${IMAGE_FILE_EXTENSIONS[image.mimeType]}`;
}

// Whether `bytes` are the picture a path in the image folder names. A file is trusted to hold its
// picture on that alone, and served as never changing, so whatever else turns up at a path — a
// write cut short, bytes sent under another picture's name — is no picture, and is never kept or
// served as one. False also where there is no hashing to tell with.
export async function isPictureNamedBy(path: string, bytes: Uint8Array): Promise<boolean> {
  const named = IMAGE_FILE_PATH.exec(path)?.[1];
  return named != null && named === (await imageHashOf(bytes));
}

// The name a picture's bytes give it: the start of their SHA-256, in hex. Null where the page has
// no hashing.
async function imageHashOf(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as BufferSource));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, IMAGE_HASH_LENGTH);
}

// The image files a layer's drawings are drawn from, each once.
export function imageFilePathsIn(drawings: readonly Drawing[]): string[] {
  const paths = drawings.flatMap((drawing) => (drawing.kind === IMAGE_KIND && isImageFilePath(drawing.src) ? [drawing.src] : []));
  return [...new Set(paths)];
}

// The source is written last: inline it is by far the longest field, and every other field stays
// readable at the start of the drawing's line.
export function imageDrawingRecord(image: ImageDrawing): Drawing {
  const drawing: Drawing = { id: image.id, kind: IMAGE_KIND };
  if (image.graph != null) drawing.graph = image.graph;
  drawing.box = storedDrawingBox(image.box);
  drawing.src = image.src;
  return drawing;
}
