// The editor's keyboard commands as data: every command a shortcut runs, and the keys bound to
// it. The page's keyboard handler (main.ts) and the random test sessions both go through this
// list, so a shortcut added here is one the sessions press too. What each command does lives in
// the editor core (`runCommand`); shortcuts that only touch the page — the sidebar, the tool
// keys, the shortcuts — stay in main.ts.

import { CANVAS_SNAP } from '../shared/rect-math.js';
import type { Point } from './geometry.js';

export const EDITOR_COMMANDS = [
  'undo',
  'redo',
  'select-all',
  'copy',
  'cut',
  'paste',
  'duplicate',
  'group',
  'ungroup',
  'delete',
  'fit',
  'zoom-in',
  'zoom-out',
  'escape',
  'arrange',
  'nudge-left',
  'nudge-right',
  'nudge-up',
  'nudge-down',
  'nudge-far-left',
  'nudge-far-right',
  'nudge-far-up',
  'nudge-far-down',
] as const;
export type EditorCommand = (typeof EDITOR_COMMANDS)[number];

// An arrow key moves the selection one step of the grid nodes land on; with Shift, a longer one.
const NUDGE_STEP = CANVAS_SNAP;
const FAR_NUDGE_STEP = 5 * CANVAS_SNAP;

export type NudgeCommand = Extract<EditorCommand, `nudge-${string}`>;

export const NUDGES: Readonly<Record<NudgeCommand, Point>> = {
  'nudge-left': { x: -NUDGE_STEP, y: 0 },
  'nudge-right': { x: NUDGE_STEP, y: 0 },
  'nudge-up': { x: 0, y: -NUDGE_STEP },
  'nudge-down': { x: 0, y: NUDGE_STEP },
  'nudge-far-left': { x: -FAR_NUDGE_STEP, y: 0 },
  'nudge-far-right': { x: FAR_NUDGE_STEP, y: 0 },
  'nudge-far-up': { x: 0, y: -FAR_NUDGE_STEP },
  'nudge-far-down': { x: 0, y: FAR_NUDGE_STEP },
};

export function isNudgeCommand(command: EditorCommand): command is NudgeCommand {
  return command in NUDGES;
}

// The commands whose keys belong to a control that has focus — a list, a slider, a button in a
// row of them — which uses the arrow keys for itself.
export const COMMANDS_LEFT_TO_CONTROLS: ReadonlySet<EditorCommand> = new Set(EDITOR_COMMANDS.filter(isNudgeCommand));

// The commands a floating editor lets through to the canvas while focus sits on one of its
// controls rather than in a text field — a shape button just clicked, say. The edit that button
// made must be undoable from there, and select-all is about the canvas wherever focus is.
export const COMMANDS_PAST_EDITOR_CONTROLS: ReadonlySet<EditorCommand> = new Set(['undo', 'redo', 'select-all']);

// The commands the page runs from the browser's own copy, cut and paste events rather than from
// the key. Those events carry the system clipboard — an image copied in another program, say — and
// handling the key would cancel them before they fire.
export const CLIPBOARD_EVENT_COMMANDS: ReadonlySet<EditorCommand> = new Set(['copy', 'cut', 'paste']);

// `key` is compared lowercased. A modifier left out matches either way.
interface KeyBinding {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  command: EditorCommand;
}

// Alt+Left is the browser's own way back, and Ctrl with an arrow the system's, so a nudge is an
// arrow key alone or with Shift.
function nudgeBinding(key: string, shift: boolean, command: EditorCommand): KeyBinding {
  return { key, ctrl: false, alt: false, shift, command };
}

const KEY_BINDINGS: readonly KeyBinding[] = [
  { key: 'z', ctrl: true, shift: false, command: 'undo' },
  { key: 'z', ctrl: true, shift: true, command: 'redo' },
  { key: 'y', ctrl: true, command: 'redo' },
  { key: 'a', ctrl: true, command: 'select-all' },
  { key: 'c', ctrl: true, command: 'copy' },
  { key: 'x', ctrl: true, command: 'cut' },
  { key: 'v', ctrl: true, command: 'paste' },
  { key: 'd', ctrl: true, command: 'duplicate' },
  { key: 'g', ctrl: true, shift: false, command: 'group' },
  { key: 'g', ctrl: true, shift: true, command: 'ungroup' },
  { key: 'delete', command: 'delete' },
  { key: 'backspace', command: 'delete' },
  { key: '0', ctrl: true, command: 'fit' },
  { key: '=', ctrl: true, command: 'zoom-in' },
  { key: '+', ctrl: true, command: 'zoom-in' },
  { key: '-', ctrl: true, command: 'zoom-out' },
  { key: 'escape', command: 'escape' },
  { key: 'l', ctrl: true, shift: true, command: 'arrange' },
  nudgeBinding('arrowleft', false, 'nudge-left'),
  nudgeBinding('arrowright', false, 'nudge-right'),
  nudgeBinding('arrowup', false, 'nudge-up'),
  nudgeBinding('arrowdown', false, 'nudge-down'),
  nudgeBinding('arrowleft', true, 'nudge-far-left'),
  nudgeBinding('arrowright', true, 'nudge-far-right'),
  nudgeBinding('arrowup', true, 'nudge-far-up'),
  nudgeBinding('arrowdown', true, 'nudge-far-down'),
];

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
}

// Command on macOS is Ctrl everywhere else.
export function commandForKey(press: KeyPress): EditorCommand | null {
  const key = press.key.toLowerCase();
  const ctrl = press.ctrlKey || press.metaKey;
  const binding = KEY_BINDINGS.find((candidate) => candidate.key === key
    && (candidate.ctrl === undefined || candidate.ctrl === ctrl)
    && (candidate.alt === undefined || candidate.alt === (press.altKey ?? false))
    && (candidate.shift === undefined || candidate.shift === press.shiftKey));
  return binding?.command ?? null;
}
