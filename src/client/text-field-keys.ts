// What the finishing keys mean in every text field of the page. Text that may span lines is never
// lost: Escape, Ctrl/Cmd+Enter and leaving it all save. A one-line title, name or label saves on
// Enter or when left, and Escape puts back what it held before.

type FinishingKey = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'target'>;

// A checkbox or slider with focus types nothing, so keys pressed there are still the app's.
const TEXT_ENTRY_INPUT_TYPES: ReadonlySet<string> = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

export function isOneLineTextField(element: EventTarget | null): element is HTMLInputElement {
  return element instanceof HTMLInputElement && TEXT_ENTRY_INPUT_TYPES.has(element.type);
}

export function isTextField(element: EventTarget | null): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLTextAreaElement || isOneLineTextField(element);
}

export function isCtrlEnter(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>): boolean {
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey);
}

// Ctrl/Cmd+Enter in a text area, where Enter alone starts a new line.
export function finishesMultilineText(event: FinishingKey): boolean {
  return isCtrlEnter(event) && event.target instanceof HTMLTextAreaElement;
}

// Makes Escape put back what a one-line field of `container` held when it was entered, or since it
// was last saved. It leaves the key to whatever then closes or leaves the field, which finds
// nothing changed to save.
export function revertOneLineFieldsOnEscape(container: HTMLElement): void {
  let saved: { field: EventTarget; value: string } | null = null;

  function rememberValueOf(field: EventTarget | null): void {
    if (isOneLineTextField(field)) saved = { field, value: field.value };
  }

  container.addEventListener('focusin', (event) => rememberValueOf(event.target));
  // Heard after the field's own handler, which may have saved something other than what was typed.
  container.addEventListener('change', (event) => rememberValueOf(event.target));
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOneLineTextField(event.target)) return;
    if (saved?.field === event.target) event.target.value = saved.value;
  });
}
