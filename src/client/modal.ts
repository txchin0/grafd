// The scrim-and-panel shell every full-screen dialog shares: the export dialog, the preferences
// dialog and the shortcuts differ only in what their panel contains. A press on the scrim closes
// it. While one is up the page behind it is inert, and focus goes back where it was afterwards.

export interface Modal {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export function createModal(modalId: string, panelId: string): Modal {
  const scrim = document.getElementById(modalId) as HTMLDivElement;
  const panel = document.getElementById(panelId) as HTMLDivElement;
  let focusedBefore: Element | null = null;

  function isOpen(): boolean {
    return !scrim.classList.contains('hidden');
  }

  function open(): void {
    if (isOpen()) return;
    focusedBefore = document.activeElement;
    scrim.classList.remove('hidden');
    setPageBehindInert(true);
    panel.focus();
  }

  function close(): void {
    if (!isOpen()) return;
    scrim.classList.add('hidden');
    setPageBehindInert(false);
    if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected) focusedBefore.focus();
    focusedBefore = null;
  }

  function setPageBehindInert(inert: boolean): void {
    for (const sibling of scrim.parentElement!.children) {
      if (!sibling.classList.contains('modal')) (sibling as HTMLElement).inert = inert;
    }
  }

  panel.tabIndex = -1;
  // Clicks inside the panel must not reach the scrim's dismiss handler.
  panel.addEventListener('click', (event) => event.stopPropagation());
  scrim.addEventListener('click', close);

  return { open, close, isOpen };
}
