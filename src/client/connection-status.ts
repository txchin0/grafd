// Says whether what is edited is reaching the place it is kept: the dot at the foot of the sidebar,
// and a banner over the canvas for as long as it is not.

import type { WorkspaceKind } from './workspace.js';

export interface ConnectionStatusElements {
  dot: HTMLElement;
  banner: HTMLElement;
}

interface ConnectionWording {
  connected: string;
  disconnected: string;
}

const WORDING: Record<WorkspaceKind, ConnectionWording> = {
  server: {
    connected: 'Connected to the server: changes are saved as you make them',
    disconnected: 'Disconnected: changes are kept in this tab and saved when the server is back',
  },
  browser: {
    connected: 'Changes are saved in this browser as you make them',
    disconnected: 'This browser’s storage is not answering: changes are only in this tab',
  },
  folder: {
    connected: 'Connected to the folder: changes are saved as you make them',
    disconnected: 'The folder cannot be read: changes that could not be saved are kept in this tab until it can',
  },
};

export function connectionWording(kind: WorkspaceKind, connected: boolean): string {
  return WORDING[kind][connected ? 'connected' : 'disconnected'];
}

export function showConnection({ dot, banner }: ConnectionStatusElements, kind: WorkspaceKind, connected: boolean): void {
  const wording = connectionWording(kind, connected);
  dot.classList.toggle('connected', connected);
  dot.title = wording;
  dot.setAttribute('aria-label', wording);
  banner.classList.toggle('hidden', connected);
  // Rewritten only when it changes: a screen reader reads a live region out each time it is.
  if (!connected && banner.textContent !== wording) banner.textContent = wording;
}
