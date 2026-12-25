// Putting a picture on the system clipboard. A browser may have no way to, or refuse to, and either
// way the person who asked is told why and what to do instead.

const NO_CLIPBOARD = 'This browser cannot copy images from this page. Download the PNG instead.';
const REFUSED = 'The browser refused to copy the image. Allow this page to use the clipboard, or download the PNG instead.';

// What of the page's globals this uses, handed in so a test can stand in for a browser.
export interface ClipboardAccess {
  clipboard?: Pick<Clipboard, 'write'>;
  ClipboardItem?: typeof ClipboardItem;
}

function pageClipboard(): ClipboardAccess {
  return {
    clipboard: globalThis.navigator?.clipboard,
    ClipboardItem: globalThis.ClipboardItem,
  };
}

// Null once the picture is copied, otherwise why it was not. The picture is handed over while it is
// still being drawn: a browser only copies in answer to the click itself, and drawing first would
// answer it too late.
export async function copyPngToClipboard(png: Promise<Blob>, page: ClipboardAccess = pageClipboard()): Promise<string | null> {
  const { clipboard, ClipboardItem: Item } = page;
  if (!clipboard?.write || !Item) {
    png.catch(() => {});
    return NO_CLIPBOARD;
  }
  try {
    await clipboard.write([new Item({ 'image/png': png })]);
    return null;
  } catch (error) {
    // A picture that could not be drawn is not the clipboard's refusal.
    await png;
    console.error('Copying the image failed', error);
    return REFUSED;
  }
}
