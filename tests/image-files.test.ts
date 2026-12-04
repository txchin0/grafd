// A picture is kept as a file in the workspace's image folder, named by its bytes, and the layer
// holds only its path (shared/canvas-image.ts). These hold the pieces of that together: the name a
// picture is given, what the linter says of a path, what the export carries, and what the editor
// writes when a picture is pasted — into the folder when it can, inline when it cannot.

import { afterEach, describe, expect, it } from 'vitest';
import {
  IMAGE_FOLDER,
  decodedInlineImage,
  imageDrawingOf,
  imageFilePathFor,
  imageFilePathsIn,
  inlineImageSourceOf,
  isImageFilePath,
  isImageSource,
  isPictureNamedBy,
  mimeTypeOfImageFile,
} from '../src/shared/canvas-image.js';
import { lintCanvasLayer } from '../src/shared/canvas-layer-lint.js';
import { canvasLayerPathOf, parseCanvasLayer } from '../src/shared/canvas-layer.js';
import { lintWorkspace } from '../src/shared/flow-lint-workspace.js';
import { crc32, createZipArchive } from '../src/client/zip.js';
import { workspaceEntriesOf } from '../src/client/export.js';
import { MANIFEST_FILE_NAME, emptyManifest } from '../src/shared/manifest.js';
import { MemoryWorkspace, createHeadlessEditor, disposeHeadlessEditor } from './editor-harness.js';

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const ANOTHER_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const A_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const FILED = `${IMAGE_FOLDER}/0123456789abcdef0123456789abcdef.png`;

const FLOW = `---
name: Pictures
---

Start
  id: start-1
  pos: 0, 0, 180, 80
`;
const FLOW_PATH = 'pictures.flow';

function layerWithImage(src: string): string {
  return JSON.stringify({ format: 'grafd-canvas/1', drawings: [{ id: 'i1', kind: 'image', box: [0, 0, 40, 30], src }] });
}

describe('a picture in the image folder', () => {
  it('is named by its bytes, with the extension of its type', async () => {
    const path = (await imageFilePathFor(ONE_PIXEL_PNG))!;
    expect(isImageFilePath(path)).toBe(true);
    expect(path.endsWith('.png')).toBe(true);
    expect(await imageFilePathFor(ONE_PIXEL_PNG)).toBe(path);
    expect(await imageFilePathFor(ANOTHER_PNG)).not.toBe(path);
    expect((await imageFilePathFor(A_JPEG))!.endsWith('.jpg')).toBe(true);
    expect(mimeTypeOfImageFile(path)).toBe('image/png');
  });

  it('is the picture its path names only when its bytes give that name', async () => {
    const path = (await imageFilePathFor(ONE_PIXEL_PNG))!;
    const bytes = decodedInlineImage(ONE_PIXEL_PNG)!.bytes;
    expect(await isPictureNamedBy(path, bytes)).toBe(true);
    expect(await isPictureNamedBy(path, bytes.subarray(0, bytes.length - 1))).toBe(false);
    expect(await isPictureNamedBy(path, decodedInlineImage(ANOTHER_PNG)!.bytes)).toBe(false);
    expect(await isPictureNamedBy(FILED, bytes)).toBe(false);
    expect(await isPictureNamedBy('main.flow', bytes)).toBe(false);
  });

  it('is not named when the source is not a picture', async () => {
    expect(await imageFilePathFor('https://example.com/picture.png')).toBeNull();
    expect(await imageFilePathFor(FILED)).toBeNull();
  });

  it('is reached only by a path of the one shape the editor writes', () => {
    expect(isImageFilePath(FILED)).toBe(true);
    expect(isImageFilePath(`${IMAGE_FOLDER}/../main.flow`)).toBe(false);
    expect(isImageFilePath(`${IMAGE_FOLDER}/0123456789abcdef0123456789abcdef.svg`)).toBe(false);
    expect(isImageFilePath(`${IMAGE_FOLDER}/picture.png`)).toBe(false);
    expect(isImageFilePath(`other/0123456789abcdef0123456789abcdef.png`)).toBe(false);
    expect(isImageFilePath(`/${FILED}`)).toBe(false);
    expect(isImageFilePath(`${FILED}?x=1`)).toBe(false);
  });

  it('turns into its bytes and back', () => {
    const { mimeType, bytes } = decodedInlineImage(ONE_PIXEL_PNG)!;
    expect(mimeType).toBe('image/png');
    expect([...bytes.slice(1, 4)].map((byte) => String.fromCharCode(byte)).join('')).toBe('PNG');
    expect(inlineImageSourceOf(bytes, mimeType)).toBe(ONE_PIXEL_PNG);
    expect(decodedInlineImage(FILED)).toBeNull();
  });

  it('is a source an image may be drawn from, beside an inline one', () => {
    expect(isImageSource(FILED)).toBe(true);
    expect(imageDrawingOf({ id: 'i', kind: 'image', src: FILED, box: [0, 0, 10, 10] })).toMatchObject({ src: FILED });
    expect(imageFilePathsIn(parseCanvasLayer(layerWithImage(FILED)).drawings)).toEqual([FILED]);
    expect(imageFilePathsIn(parseCanvasLayer(layerWithImage(ONE_PIXEL_PNG)).drawings)).toEqual([]);
  });
});

describe('the linter, of an image drawn from a file', () => {
  const rulesOf = (layerText: string, imageFiles: ReadonlySet<string> | null) =>
    lintCanvasLayer(layerText, FLOW, imageFiles).map((diagnostic) => `${diagnostic.severity} ${diagnostic.rule}`);

  it('says nothing when the file is there, or when it has no list of files to check', () => {
    expect(rulesOf(layerWithImage(FILED), new Set([FILED]))).toEqual([]);
    expect(rulesOf(layerWithImage(FILED), null)).toEqual([]);
  });

  it('warns that the image draws empty when its file is gone', () => {
    expect(rulesOf(layerWithImage(FILED), new Set())).toEqual(['warning missing-image-file']);
  });

  it('never looks for a file for an inline image', () => {
    expect(rulesOf(layerWithImage(ONE_PIXEL_PNG), new Set())).toEqual([]);
  });

  it('refuses a path that is not into the image folder', () => {
    expect(rulesOf(layerWithImage('main.flow'), new Set())).toEqual(['warning invalid-image']);
  });

  it('checks every layer of a workspace against the files it is given', () => {
    const results = lintWorkspace({
      files: [{ path: FLOW_PATH, text: FLOW }],
      canvasLayers: [{ path: canvasLayerPathOf(FLOW_PATH), text: layerWithImage(FILED) }],
      imageFiles: [],
    });
    const layerRules = results.find((result) => result.path === canvasLayerPathOf(FLOW_PATH))!.diagnostics.map((diagnostic) => diagnostic.rule);
    expect(layerRules).toEqual(['missing-image-file']);
  });
});

describe('an archive', () => {
  it('stores a picture as its bytes', () => {
    const { bytes } = decodedInlineImage(ONE_PIXEL_PNG)!;
    const archive = createZipArchive([{ path: 'main.flow', text: 'Start\n' }, { path: FILED, bytes }], new Date(2026, 6, 20, 12, 0, 0));
    const nameOffset = offsetOf(archive, new TextEncoder().encode(FILED));
    const dataOffset = nameOffset + FILED.length;
    expect([...archive.subarray(dataOffset, dataOffset + bytes.length)]).toEqual([...bytes]);
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    const headerOffset = nameOffset - LOCAL_HEADER_LENGTH;
    expect(view.getUint32(headerOffset + 14, true)).toBe(crc32(bytes));
    expect(view.getUint32(headerOffset + 18, true)).toBe(bytes.length);
  });
});

// A stored entry is its fixed-length local header, then its name, then its data.
const LOCAL_HEADER_LENGTH = 30;

function offsetOf(haystack: Uint8Array, needle: Uint8Array): number {
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (needle.every((byte, index) => haystack[start + index] === byte)) return start;
  }
  throw new Error('not in the archive');
}

describe('pasting a picture', () => {
  afterEach(() => disposeHeadlessEditor());

  const PASTED = { src: ONE_PIXEL_PNG, width: 120, height: 80 };
  const AT = { x: 400, y: 300 };

  async function layerDrawings(editor: Awaited<ReturnType<typeof createHeadlessEditor>>) {
    return parseCanvasLayer(await editor.workspace.readFile(canvasLayerPathOf(FLOW_PATH))).drawings;
  }

  it('files it in the image folder and leaves the layer only its path', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
    await editor.pasteImage(PASTED, AT);

    const path = (await imageFilePathFor(ONE_PIXEL_PNG))!;
    expect((await layerDrawings(editor)).map((drawing) => drawing.src)).toEqual([path]);
    expect(await editor.workspace.readImage(path)).toBe(ONE_PIXEL_PNG);
    expect(await editor.workspace.readFile(canvasLayerPathOf(FLOW_PATH))).not.toContain('base64');
  });

  it('stores one file however often the same picture is pasted', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
    await editor.pasteImage(PASTED, AT);
    await editor.pasteImage(PASTED, { x: 700, y: 500 });

    expect(await layerDrawings(editor)).toHaveLength(2);
    expect([...editor.workspace.images.keys()]).toEqual([await imageFilePathFor(ONE_PIXEL_PNG)]);
  });

  it('keeps the picture inline when the workspace cannot take the file', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
    editor.workspace.storesImages = false;
    await editor.pasteImage(PASTED, AT);

    expect((await layerDrawings(editor)).map((drawing) => drawing.src)).toEqual([ONE_PIXEL_PNG]);
    expect(editor.workspace.images.size).toBe(0);
  });

  it('leaves the file where it is through an undo, so the redo draws it again', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
    await editor.pasteImage(PASTED, AT);
    const path = (await imageFilePathFor(ONE_PIXEL_PNG))!;

    editor.core.runCommand('undo');
    await editor.settle();
    expect(await editor.workspace.readFile(canvasLayerPathOf(FLOW_PATH))).toBeNull();
    expect(editor.workspace.images.has(path)).toBe(true);

    editor.core.runCommand('redo');
    await editor.settle();
    expect((await layerDrawings(editor)).map((drawing) => drawing.src)).toEqual([path]);
  });

  it('brings a copied picture along into another workspace', async () => {
    const editor = await createHeadlessEditor({ [FLOW_PATH]: FLOW }, { open: FLOW_PATH });
    await editor.pasteImage(PASTED, AT);
    const path = (await imageFilePathFor(ONE_PIXEL_PNG))!;
    editor.core.runCommand('copy');

    const next = new MemoryWorkspace({ [FLOW_PATH]: FLOW });
    await editor.core.switchWorkspace(next, { preferredPath: FLOW_PATH });
    expect(await next.readImage(path)).toBe(ONE_PIXEL_PNG);
  });
});

describe('an export', () => {
  const USED = `${IMAGE_FOLDER}/0123456789abcdef0123456789abcdef.png`;
  const GONE = `${IMAGE_FOLDER}/fedcba9876543210fedcba9876543210.png`;
  const UNUSED = `${IMAGE_FOLDER}/00000000000000000000000000000000.png`;

  it('carries the pictures its layers draw as files, and no others', async () => {
    const files = new Map([
      [FLOW_PATH, FLOW],
      [canvasLayerPathOf(FLOW_PATH), JSON.stringify({
        drawings: [
          { id: 'a', kind: 'image', box: [0, 0, 4, 3], src: USED },
          { id: 'b', kind: 'image', box: [9, 0, 4, 3], src: USED },
          { id: 'c', kind: 'image', box: [0, 9, 4, 3], src: GONE },
          { id: 'd', kind: 'image', box: [9, 9, 4, 3], src: ANOTHER_PNG },
        ],
      })],
    ]);
    const images = new Map([[USED, ONE_PIXEL_PNG], [UNUSED, ANOTHER_PNG]]);
    const entries = await workspaceEntriesOf({
      files: [FLOW_PATH],
      readFile: async (path) => files.get(path) ?? null,
      readImage: async (path) => images.get(path) ?? null,
      manifest: emptyManifest(),
    });

    expect(entries.map((entry) => entry.path)).toEqual([FLOW_PATH, canvasLayerPathOf(FLOW_PATH), USED, MANIFEST_FILE_NAME]);
    const picture = entries.find((entry) => entry.path === USED)!;
    expect('bytes' in picture && [...picture.bytes]).toEqual([...decodedInlineImage(ONE_PIXEL_PNG)!.bytes]);
  });
});
