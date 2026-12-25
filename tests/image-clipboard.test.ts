import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyPngToClipboard, type ClipboardAccess } from '../src/client/image-clipboard.js';

const PNG = new Blob(['png'], { type: 'image/png' });

class StandInItem {
  constructor(readonly parts: Record<string, Promise<Blob>>) {}
}

function pageWith(write: (items: ClipboardItems) => Promise<void>): ClipboardAccess {
  return { clipboard: { write }, ClipboardItem: StandInItem as unknown as typeof ClipboardItem };
}

afterEach(() => vi.restoreAllMocks());

describe('copying an image', () => {
  it('hands the clipboard the picture while it is still being drawn', async () => {
    let drawn = false;
    const png = Promise.resolve().then(() => { drawn = true; return PNG; });
    let startedBeforeDrawn = false;
    const refusal = await copyPngToClipboard(png, pageWith(async ([item]) => {
      startedBeforeDrawn = !drawn;
      expect(await (item as unknown as StandInItem).parts['image/png']).toBe(PNG);
    }));
    expect(refusal).toBeNull();
    expect(startedBeforeDrawn).toBe(true);
  });

  it('says what to do when the browser refuses, or has no clipboard for images', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = await copyPngToClipboard(Promise.resolve(PNG), pageWith(async () => { throw new Error('NotAllowedError'); }));
    expect(refused).toContain('refused');
    expect(refused).toContain('download the PNG');
    expect(await copyPngToClipboard(Promise.resolve(PNG), {})).toContain('cannot copy images');
  });

  it('does not blame the clipboard for a picture that could not be drawn', async () => {
    const failed = Promise.reject(new Error('too large'));
    await expect(copyPngToClipboard(failed, pageWith(async ([item]) => {
      await (item as unknown as StandInItem).parts['image/png'];
    }))).rejects.toThrow('too large');
  });
});
