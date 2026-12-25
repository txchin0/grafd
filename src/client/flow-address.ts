// The browser's address and history as a record of which flow was on screen: `#auth/login.flow`.
// Opening a flow adds an entry, Back and Forward open the flow an entry names, and a reload lands
// on it again. The address follows the canvas and never the other way round except when the user
// moves through history or edits it, so the two cannot chase each other.

export interface FlowAddressOptions {
  // The browser's own objects, handed in so that a test can stand in for them.
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
  history: Pick<History, 'pushState' | 'replaceState'>;
  onMovedThroughHistory(listener: () => void): void;
  fileExists(path: string): boolean;
  openPath(): string | null;
  // Resolves once the flow is open, or could not be opened.
  openFlow(path: string): Promise<void>;
}

export interface FlowAddress {
  path(): string | null;
  // A flow is on screen under this path. Null for none: the workspace is empty.
  show(path: string | null): void;
}

export function createFlowAddress(options: FlowAddressOptions): FlowAddress {
  const { location, history } = options;
  let latestMove = 0;

  function path(): string | null {
    const encoded = location.hash.replace(/^#/, '');
    if (!encoded) return null;
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Typed by hand, or left by a version that did not encode a `%` in a name.
      return encoded;
    }
  }

  function addressOf(shown: string | null): string {
    const pageAddress = `${location.pathname}${location.search}`;
    return shown == null ? pageAddress : `${pageAddress}#${shown.split('/').map(encodeURIComponent).join('/')}`;
  }

  // An entry naming a flow that is not there — renamed, deleted, or never was — is not somewhere to
  // come back to, so the flow now on screen takes its place.
  function show(shown: string | null): void {
    const current = path();
    if (current === shown) return;
    const isWorthReturningTo = current != null && options.fileExists(current);
    if (shown != null && isWorthReturningTo) history.pushState(null, '', addressOf(shown));
    else history.replaceState(null, '', addressOf(shown));
  }

  async function followAddress(): Promise<void> {
    const move = ++latestMove;
    const asked = path();
    if (asked != null && asked !== options.openPath()) await options.openFlow(asked);
    if (move !== latestMove) return;
    if (path() !== options.openPath()) history.replaceState(null, '', addressOf(options.openPath()));
  }

  options.onMovedThroughHistory(() => void followAddress());

  return { path, show };
}
