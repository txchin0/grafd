// A text field that edits a name or an edge's label. The characters the format cannot hold there
// are refused as they are typed or pasted, so what the field shows is what will be saved.

import { withoutEdgeLabelQuotes, withoutReservedNameCharacters } from '../shared/flow-format.js';

export function refuseReservedNameCharacters(input: HTMLInputElement): void {
  refuseAsTyped(input, withoutReservedNameCharacters);
}

export function refuseEdgeLabelQuotes(input: HTMLInputElement): void {
  refuseAsTyped(input, withoutEdgeLabelQuotes);
}

function refuseAsTyped(input: HTMLInputElement, withoutRefused: (typed: string) => string): void {
  input.addEventListener('input', () => {
    const typed = input.value;
    const kept = withoutRefused(typed);
    if (kept === typed) return;
    const caret = Math.max(0, (input.selectionStart ?? typed.length) - (typed.length - kept.length));
    input.value = kept;
    input.setSelectionRange(caret, caret);
  });
}
