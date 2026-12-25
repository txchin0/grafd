// A line of text at the foot of the canvas that says what just happened and may offer one thing to
// do about it — "Deleted login.flow · Undo". One is shown at a time, the newest. It goes away by
// itself, but never while the pointer or the keyboard is on it, so reaching for the button never
// loses it. A message with nothing to act on that belongs where the user is looking is the canvas's
// own notice instead (`view.flashNotice`).

const NOTICE_MS = 5000;
const ACTIONABLE_NOTICE_MS = 12000;

export interface Notice {
  text: string;
  action?: { label: string; onSelect: () => void };
}

export interface NoticeBar {
  show(notice: Notice): void;
  hide(): void;
}

export function createNoticeBar(root: HTMLElement): NoticeBar {
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let shownFor = NOTICE_MS;

  function hide(): void {
    clearTimeout(hideTimer);
    root.classList.add('hidden');
    root.replaceChildren();
  }

  function hideLater(): void {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, shownFor);
  }

  function holdOpen(): void {
    clearTimeout(hideTimer);
  }

  function button(label: string, className: string, onSelect: () => void): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.addEventListener('click', () => {
      hide();
      onSelect();
    });
    return element;
  }

  function show({ text, action }: Notice): void {
    const message = document.createElement('span');
    message.className = 'notice-text';
    message.textContent = text;
    const dismiss = button('✕', 'quiet-button', () => {});
    dismiss.setAttribute('aria-label', 'Dismiss');
    root.replaceChildren(message, ...(action ? [button(action.label, 'notice-action', action.onSelect)] : []), dismiss);
    root.classList.remove('hidden');
    shownFor = action ? ACTIONABLE_NOTICE_MS : NOTICE_MS;
    hideLater();
  }

  root.addEventListener('pointerenter', holdOpen);
  root.addEventListener('pointerleave', hideLater);
  root.addEventListener('focusin', holdOpen);
  root.addEventListener('focusout', hideLater);

  return { show, hide };
}
