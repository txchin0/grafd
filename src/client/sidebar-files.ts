// The sidebar's file tree and its inline "new flow" form. Presentation only: it renders the
// workspace's paths as a collapsible tree, owns which folders are collapsed and the dragging of a
// file onto a folder, and reports what the user chose through the callbacks it was
// built with. It never reads or writes a .flow file itself.
//
// Neither the new-file form nor the delete confirmation uses `prompt`/`confirm`: dialog boxes
// are suppressed in several embedded browser hosts, where they made the buttons appear dead.
// The name box is an inline input and deleting is confirmed in the context menu, which says what
// links to the file, however the delete was asked for.

import { buildFileTree, type TreeFile, type TreeFolder } from './file-tree.js';
import { folderOf, nextUntitledFlowName, normalizeFlowPath } from './flow-paths.js';
import type { ContextMenu, MenuItem } from './context-menu.js';

const ROW_INDENT_PX = 14;
const ROW_BASE_PADDING_PX = 10;
const LINKING_FLOWS_NAMED = 3;

export interface SidebarFilesOptions {
  fileList: HTMLUListElement;
  newFileButton: HTMLButtonElement;
  newFileInput: HTMLInputElement;
  newFileError: HTMLParagraphElement;
  contextMenu: ContextMenu;
  files(): string[];
  activePath(): string | null;
  openFile(path: string): void;
  // The flows whose links would break if the file were deleted.
  flowsLinkingTo(path: string): Promise<string[]>;
  deleteFile(path: string): void;
  // Moves a file into another folder, '' being the top of the workspace.
  moveFile(path: string, folder: string): void;
  duplicateFile(path: string): void;
  // Renames a file, or moves it when given a path. Resolves to null when the editor should close (a valid rename
  // or an unchanged no-op), otherwise why the rename cannot happen — shown beneath the name
  // box. The promise settles only once the backend confirms the move, so a refused rename
  // keeps the editor open with its error.
  renameFile(path: string, requested: string): Promise<string | null>;
  // Null when the flow was created, otherwise why it was not — shown beneath the name box.
  createFile(path: string): string | null;
}

export interface SidebarFiles {
  render(): void;
}

// "Used by main.flow, shop.flow and 2 more", or null for a file nothing links to.
export function usedByLabel(linkingFlows: readonly string[]): string | null {
  if (linkingFlows.length === 0) return null;
  const named = linkingFlows.slice(0, LINKING_FLOWS_NAMED).join(', ');
  const unnamed = linkingFlows.length - LINKING_FLOWS_NAMED;
  return `Used by ${named}${unnamed > 0 ? ` and ${unnamed} more` : ''}`;
}

export function createSidebarFiles(options: SidebarFilesOptions): SidebarFiles {
  const { fileList, newFileButton, newFileInput, newFileError, contextMenu } = options;
  const collapsedFolders = new Set<string>();
  let renameEditor: { path: string; input: HTMLInputElement; error: HTMLSpanElement } | null = null;
  let renamePending = false;
  let draggedPath: string | null = null;
  let deleteAskedFor = 0;

  function render(): void {
    // Any re-render (our own after a rename, or a filesChanged from another tab) replaces the
    // live row, so an open rename editor must be closed before the tree is rebuilt.
    cancelRenameEditor(false);
    endFileDrag();
    const rows: HTMLElement[] = [];
    appendFolderRows(buildFileTree(options.files()), 0, rows);
    fileList.replaceChildren(...rows);
  }

  function appendFolderRows(folder: TreeFolder, depth: number, rows: HTMLElement[]): void {
    for (const child of folder.folders) {
      rows.push(folderRow(child, depth));
      if (!collapsedFolders.has(child.path)) appendFolderRows(child, depth + 1, rows);
    }
    for (const file of folder.files) rows.push(fileRow(file, depth));
  }

  function applyTreeIndent(row: HTMLElement, depth: number): void {
    row.style.paddingLeft = `${ROW_BASE_PADDING_PX + depth * ROW_INDENT_PX}px`;
  }

  function folderRow(folder: TreeFolder, depth: number): HTMLElement {
    const row = document.createElement('li');
    row.className = 'folder-row';
    row.title = folder.path;
    applyTreeIndent(row, depth);
    const caret = document.createElement('span');
    caret.className = 'folder-caret';
    caret.textContent = collapsedFolders.has(folder.path) ? '▸' : '▾';
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = folder.name;
    row.append(caret, name);
    acceptFilesInto(folder.path, row);
    row.addEventListener('click', () => {
      if (collapsedFolders.has(folder.path)) collapsedFolders.delete(folder.path);
      else collapsedFolders.add(folder.path);
      render();
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      contextMenu.open([
        { label: 'New flow here', onSelect: () => promptForNewFile(`${folder.path}/`) },
      ], { x: event.clientX, y: event.clientY });
    });
    return row;
  }

  function fileRow(file: TreeFile, depth: number): HTMLElement {
    const row = document.createElement('li');
    row.className = 'file-row';
    row.title = file.path;
    row.classList.toggle('active', file.path === options.activePath());
    applyTreeIndent(row, depth);
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    row.append(name, deleteButtonFor(file));
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      draggedPath = file.path;
      event.dataTransfer?.setData('text/plain', file.path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', endFileDrag);
    acceptFilesInto(folderOf(file.path), row);
    row.addEventListener('click', () => options.openFile(file.path));
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const at = { x: event.clientX, y: event.clientY };
      contextMenu.open(fileMenuItems(file, row, at), at);
    });
    return row;
  }

  // A row takes files for its folder: a folder's own, or the one a file sits in — so everywhere
  // among the files at the top of the workspace, and the space below them, is the top.
  function acceptFilesInto(folder: string, target: HTMLElement): void {
    const wouldMove = (): boolean => draggedPath != null && folderOf(draggedPath) !== folder;
    target.addEventListener('dragover', (event) => {
      if (draggedPath == null) return;
      event.stopPropagation();
      markDropTarget(wouldMove() ? target : null);
      if (!wouldMove()) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    target.addEventListener('drop', (event) => {
      if (draggedPath == null) return;
      event.preventDefault();
      event.stopPropagation();
      const path = draggedPath;
      const moves = wouldMove();
      endFileDrag();
      if (moves) options.moveFile(path, folder);
    });
  }

  function markDropTarget(target: HTMLElement | null): void {
    for (const marked of fileList.parentElement?.querySelectorAll('.drop-target') ?? []) {
      if (marked !== target) marked.classList.remove('drop-target');
    }
    target?.classList.add('drop-target');
  }

  function endFileDrag(): void {
    draggedPath = null;
    markDropTarget(null);
  }

  function fileMenuItems(file: TreeFile, row: HTMLElement, at: { x: number; y: number }): MenuItem[] {
    const folder = folderOf(file.path);
    return [
      { label: 'Open', onSelect: () => options.openFile(file.path) },
      { label: 'Rename', disabled: renamePending, onSelect: () => startRename(file, row) },
      { label: 'New flow here', onSelect: () => promptForNewFile(folder ? `${folder}/` : undefined) },
      { label: 'Duplicate', onSelect: () => options.duplicateFile(file.path) },
      { separator: true },
      { label: 'Delete', danger: true, onSelect: () => void confirmDelete(file, at) },
    ];
  }

  // The row's name span becomes an input prefilled with the basename. Enter commits, Escape
  // cancels, and blur commits too — a rejected name keeps the box open with its error and
  // refocuses the input, the same inline discipline as the new-file form, which is why no
  // `prompt` dialog is involved.
  function startRename(file: TreeFile, row: HTMLElement): void {
    // A rename is still in flight; opening another editor would let that rename's result
    // close or error the new one. The menu item is disabled too — this is the second guard.
    if (renamePending) return;
    cancelRenameEditor();
    hideInput();
    // Cancelling an editor on another row rebuilt the tree, which detached this row — find
    // its replacement by the path the row carries in its title.
    const liveRow = row.isConnected
      ? row
      : ([...fileList.children] as HTMLElement[]).find((child) => child.title === file.path);
    if (!liveRow) return;
    const input = document.createElement('input');
    input.className = 'file-rename-input';
    input.value = file.name;
    input.title = 'Rename — Enter to save, Escape to cancel. Type a path (folder/name) to move it, /name for the top';
    input.spellcheck = false;
    input.autocomplete = 'off';
    const error = document.createElement('span');
    error.className = 'file-rename-error hidden';
    renameEditor = { path: file.path, input, error };
    liveRow.classList.add('editing');
    // Dragging inside the box selects text rather than picking up the row.
    liveRow.draggable = false;
    liveRow.replaceChildren(input, error);
    input.focus();
    input.select();
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submitRename();
      else if (event.key === 'Escape') cancelRenameEditor();
      else clearRenameError();
      event.stopPropagation();
    });
    input.addEventListener('blur', () => void submitRename());
  }

  async function submitRename(): Promise<void> {
    const editor = renameEditor;
    if (!editor || renamePending) return;
    renamePending = true;
    try {
      let error: string | null;
      try {
        error = await options.renameFile(editor.path, editor.input.value);
      } catch {
        error = 'Rename failed unexpectedly.';
      }
      // The editor may have been cancelled or replaced while the backend answered; the
      // result belongs to the editor that asked, not to whatever is open now.
      if (renameEditor !== editor) return;
      if (error) showRenameError(error);
      else cancelRenameEditor();
    } finally {
      renamePending = false;
    }
  }

  function cancelRenameEditor(rebuild = true): void {
    if (!renameEditor) return;
    renameEditor = null;
    clearRenameError();
    if (rebuild) render();
  }

  function showRenameError(message: string): void {
    const editor = renameEditor;
    if (!editor) return;
    editor.error.textContent = message;
    editor.error.classList.remove('hidden');
    editor.input.classList.add('invalid');
    editor.input.focus();
  }

  function clearRenameError(): void {
    const editor = renameEditor;
    editor?.error.classList.add('hidden');
    editor?.input.classList.remove('invalid');
  }

  // Asked in the menu rather than deleting on first click, once it is known what links to the file:
  // that has to be read out of every flow, so only the latest file asked about is answered for.
  async function confirmDelete(file: TreeFile, at: { x: number; y: number }): Promise<void> {
    const asked = ++deleteAskedFor;
    const usedBy = usedByLabel(await options.flowsLinkingTo(file.path).catch(() => []));
    if (asked !== deleteAskedFor) return;
    contextMenu.open([
      ...(usedBy ? [{ label: usedBy, disabled: true, explains: true, onSelect: () => {} }] : []),
      { label: `Delete ${file.name}?`, danger: true, onSelect: () => options.deleteFile(file.path) },
      { label: 'Cancel', onSelect: () => {} },
    ], at);
  }

  function deleteButtonFor(file: TreeFile): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'file-delete';
    button.textContent = '✕';
    button.title = `Delete ${file.path}`;
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const { left, bottom } = button.getBoundingClientRect();
      void confirmDelete(file, { x: left, y: bottom });
    });
    return button;
  }

  // A folder prefix (e.g. "auth/") seeds "New flow here" so the file lands inside the
  // right-clicked folder, with the caret left after the slash rather than selecting it.
  function promptForNewFile(prefill?: string): void {
    cancelRenameEditor();
    const value = prefill ?? nextUntitledFlowName(options.files());
    clearError();
    newFileButton.classList.add('hidden');
    newFileInput.classList.remove('hidden');
    newFileInput.value = value;
    newFileInput.focus();
    if (value.endsWith('/')) newFileInput.setSelectionRange(value.length, value.length);
    else newFileInput.select();
  }

  function hideInput(): void {
    newFileInput.classList.add('hidden');
    newFileButton.classList.remove('hidden');
    clearError();
  }

  function hasError(): boolean {
    return !newFileError.classList.contains('hidden');
  }

  function clearError(): void {
    newFileError.classList.add('hidden');
    newFileError.textContent = '';
    newFileInput.classList.remove('invalid');
  }

  function showError(message: string): void {
    newFileError.textContent = message;
    newFileError.classList.remove('hidden');
    newFileInput.classList.add('invalid');
    newFileInput.focus();
    newFileInput.select();
  }

  function submitNewFile(): void {
    // An empty box is nothing to do rather than something to complain about: the form stays
    // open and silent, and the blur that follows closes it.
    const path = normalizeFlowPath(newFileInput.value);
    if (!path) return;
    const error = options.createFile(path);
    if (error) showError(error);
    else hideInput();
  }

  acceptFilesInto('', fileList);
  fileList.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node) || !fileList.contains(event.relatedTarget)) markDropTarget(null);
  });
  newFileButton.addEventListener('click', () => promptForNewFile());
  newFileInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitNewFile();
    else if (event.key === 'Escape') hideInput();
    else clearError();
    event.stopPropagation();
  });
  // A rejected name keeps the input open and focused, so blur must not hide it.
  newFileInput.addEventListener('blur', () => {
    if (!hasError()) hideInput();
  });

  return { render };
}
