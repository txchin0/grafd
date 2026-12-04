import { describe, expect, it } from 'vitest';
import { refuseEdgeLabelQuotes, refuseReservedNameCharacters } from '../src/client/name-input.js';

// A text field as far as these fields are wired: its value, its caret, and what listens for typing.
function typingInto(refuse: (input: HTMLInputElement) => void) {
  const listeners: Record<string, () => void> = {};
  const field = {
    value: '',
    selectionStart: 0,
    addEventListener: (type: string, listener: () => void) => {
      listeners[type] = listener;
    },
    setSelectionRange: (start: number) => {
      field.selectionStart = start;
    },
  };
  refuse(field as unknown as HTMLInputElement);
  return {
    field,
    type(value: string, caret = value.length): void {
      field.value = value;
      field.selectionStart = caret;
      listeners.input();
    },
  };
}

describe('an edge label field', () => {
  it('refuses a double quote as it is typed, leaving the caret where the typing was', () => {
    const { field, type } = typingInto(refuseEdgeLabelQuotes);
    type('say "hi', 5);
    expect(field.value).toBe('say hi');
    expect(field.selectionStart).toBe(4);
  });

  it('keeps everything else the format gives a meaning elsewhere', () => {
    const { field, type } = typingInto(refuseEdgeLabelQuotes);
    type('# a: b -> {c}');
    expect(field.value).toBe('# a: b -> {c}');
  });
});

describe('a name field', () => {
  it('still refuses a double quote and a leading #', () => {
    const { field, type } = typingInto(refuseReservedNameCharacters);
    type('# say "hi"');
    expect(field.value).toBe(' say hi');
  });
});
