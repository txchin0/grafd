// In-place editing of a node's description: a textarea overlaid on the canvas exactly where the
// description is drawn, opened by double-clicking a node anywhere but its title. A description
// may span lines, so Enter starts a new one; Ctrl/Cmd+Enter or losing focus commits, Escape
// reverts. The canvas suppresses its own painted description for the duration so the two never
// show through each other.
//
// The node is held by id and re-resolved on every access, because undo/redo and external
// file updates reparse the document and replace the node objects.

import { tidyDescription, type FlowNode } from '../shared/flow-format.js';
import type { CanvasView } from './canvas/canvas-view.js';
import { positionInlineDescription } from './inline-title-overlay.js';

export interface DescriptionEditorContext {
  view: CanvasView;
  findNode(nodeId: string): FlowNode | null;
  descriptionOf(node: FlowNode): string;
  applyDescriptionEdit(node: FlowNode, text: string): void;
}

export interface DescriptionEditor {
  open(node: FlowNode): void;
  close(options?: { commit?: boolean }): void;
  reposition(): void;
  refreshFromDoc(): void;
  isOpen(): boolean;
}

export function createDescriptionEditor(context: DescriptionEditorContext): DescriptionEditor {
  const textarea = document.getElementById('description-editor') as HTMLTextAreaElement;
  let editingNodeId: string | null = null;

  function editingNode(): FlowNode | null {
    return editingNodeId ? context.findNode(editingNodeId) : null;
  }

  function isOpen(): boolean {
    return editingNodeId != null;
  }

  function open(node: FlowNode): void {
    if (!node.id) return;
    close();
    editingNodeId = node.id;
    context.view.hiddenTitles.descriptionNodeId = node.id;
    textarea.value = context.descriptionOf(node);
    textarea.classList.remove('hidden');
    reposition();
    textarea.focus();
    textarea.select();
    context.view.requestRender();
  }

  // Clearing the editing state before committing keeps the edit's re-render — and the blur it
  // triggers — from re-entering this function. An unchanged description writes nothing, so
  // opening and leaving the editor is not an undo step.
  function close({ commit = true }: { commit?: boolean } = {}): void {
    if (!isOpen()) return;
    const node = editingNode();
    const description = tidyDescription(textarea.value);
    editingNodeId = null;
    context.view.hiddenTitles.descriptionNodeId = null;
    textarea.classList.add('hidden');
    if (commit && node && description !== context.descriptionOf(node)) {
      context.applyDescriptionEdit(node, description);
    }
    context.view.requestRender();
  }

  function reposition(): void {
    const node = editingNode();
    if (!node) return;
    const placement = context.view.descriptionPlacementOf(node);
    if (!placement) {
      close();
      return;
    }
    positionInlineDescription(textarea, context.view, placement);
  }

  function refreshFromDoc(): void {
    if (!isOpen()) return;
    if (!editingNode()) close({ commit: false });
    else reposition();
  }

  textarea.addEventListener('input', reposition);
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      close();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close({ commit: false });
    }
    event.stopPropagation();
  });
  textarea.addEventListener('blur', () => close());
  textarea.addEventListener('pointerdown', (event) => event.stopPropagation());
  textarea.addEventListener('dblclick', (event) => event.stopPropagation());

  return { open, close, reposition, refreshFromDoc, isOpen };
}
