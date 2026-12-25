// A stand-in for the browser's history: a list of addresses and a place in it.

import { describe, expect, it } from 'vitest';
import { createFlowAddress } from '../src/client/flow-address.js';

function browserAt(hash: string, files: string[]) {
  const entries = [hash];
  let index = 0;
  let moved = () => {};
  let open: string | null = null;
  const location = { get hash() { return entries[index]; }, pathname: '/', search: '' };
  const hashOf = (url: string | URL | null | undefined) => String(url).replace(/^[^#]*/, '');
  const history = {
    pushState: (_state: unknown, _title: string, url?: string | URL | null) => {
      entries.splice(index + 1, entries.length, hashOf(url));
      index += 1;
    },
    replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
      entries[index] = hashOf(url);
    },
  };
  const address = createFlowAddress({
    location,
    history,
    onMovedThroughHistory: (listener) => { moved = listener; },
    fileExists: (path) => files.includes(path),
    openPath: () => open,
    openFlow: async (path) => {
      if (files.includes(path)) show(path);
    },
  });
  function show(path: string): void {
    open = path;
    address.show(path);
  }
  async function go(by: number): Promise<void> {
    index += by;
    moved();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { address, show, go, entries, open: () => open, index: () => index };
}

describe('the flow address', () => {
  it('opens the flow Back and Forward name, adding no entries of its own', async () => {
    const browser = browserAt('', ['main.flow', 'auth/log in.flow']);
    browser.show('main.flow');
    browser.show('auth/log in.flow');
    expect(browser.entries).toEqual(['#main.flow', '#auth/log%20in.flow']);

    await browser.go(-1);
    expect(browser.open()).toBe('main.flow');
    await browser.go(1);
    expect(browser.open()).toBe('auth/log in.flow');
    expect(browser.entries).toEqual(['#main.flow', '#auth/log%20in.flow']);
  });

  it('adds no entry for the flow already shown', () => {
    const browser = browserAt('', ['main.flow']);
    browser.show('main.flow');
    browser.show('main.flow');
    expect(browser.entries).toEqual(['#main.flow']);
  });

  it('puts the address right when it names a flow that is not there', async () => {
    const files = ['main.flow', 'gone.flow'];
    const browser = browserAt('', files);
    browser.show('gone.flow');
    browser.show('main.flow');
    files.pop();
    await browser.go(-1);
    expect(browser.open()).toBe('main.flow');
    expect(browser.address.path()).toBe('main.flow');
  });

  it('replaces an entry for a flow that was renamed away rather than keeping it to come back to', () => {
    const files = ['old.flow'];
    const browser = browserAt('', files);
    browser.show('old.flow');
    files[0] = 'new.flow';
    browser.show('new.flow');
    expect(browser.entries).toEqual(['#new.flow']);
  });

  it('reads an address with a stray percent sign rather than failing on it', () => {
    expect(browserAt('#100%.flow', []).address.path()).toBe('100%.flow');
    expect(browserAt('', []).address.path()).toBeNull();
  });
});
