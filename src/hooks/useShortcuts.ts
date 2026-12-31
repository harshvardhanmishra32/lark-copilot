import { useEffect, useRef } from 'react';
import type { ShortcutBinding, ShortcutId } from '../shared/types';

export function formatAcceleratorForDisplay(accelerator: string, platform?: string): string {
  if (!accelerator) return '';
  const isMac =
    platform ? platform.toLowerCase().includes('darwin') || platform.toLowerCase().includes('mac') :
    typeof navigator !== 'undefined' && /mac|darwin/i.test(navigator.platform || navigator.userAgent);

  const parts = accelerator.split('+').map((p) => p.trim()).filter(Boolean);
  const mapped = parts.map((part) => {
    const low = part.toLowerCase();
    if (low === 'commandorcontrol' || low === 'cmdorctrl') return isMac ? '⌘' : 'Ctrl';
    if (low === 'command' || low === 'cmd') return isMac ? '⌘' : 'Meta';
    if (low === 'control' || low === 'ctrl') return isMac ? '⌃' : 'Ctrl';
    if (low === 'shift') return isMac ? '⇧' : 'Shift';
    if (low === 'alt' || low === 'option') return isMac ? '⌥' : 'Alt';
    if (low === 'enter' || low === 'return') return isMac ? '↩' : 'Enter';
    if (low === 'backspace') return isMac ? '⌫' : 'Backspace';
    if (low === 'escape' || low === 'esc') return 'Esc';
    if (low === 'up') return '↑';
    if (low === 'down') return '↓';
    if (low === 'left') return '←';
    if (low === 'right') return '→';
    return part.length === 1 ? part.toUpperCase() : part;
  });

  return isMac ? mapped.join('') : mapped.join('+');
}

const CODE_TO_KEY_NAME: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Escape: 'Escape',
  Space: 'Space',
};

function normalizeKeyFromEvent(e: KeyboardEvent): string | null {
  if (CODE_TO_KEY_NAME[e.code]) return CODE_TO_KEY_NAME[e.code];
  if (e.code.startsWith('Key') && e.code.length === 4) return e.code.slice(3).toUpperCase();
  if (e.code.startsWith('Digit') && e.code.length === 6) return e.code.slice(5);
  if (/^F([1-9]|1[0-2])$/i.test(e.key)) return e.key.toUpperCase();
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.key;
}

export function keyboardEventToAccelerator(e: KeyboardEvent): string | null {
  const key = normalizeKeyFromEvent(e);
  if (!key) return null;

  const isMac =
    typeof navigator !== 'undefined' && /mac|darwin/i.test(navigator.platform || navigator.userAgent);

  const mods: string[] = [];
  if (isMac) {
    if (e.metaKey) mods.push('CommandOrControl');
    if (e.ctrlKey) mods.push('Control');
  } else if (e.metaKey || e.ctrlKey) {
    mods.push('CommandOrControl');
  }
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  if (mods.length === 0 && key !== 'Escape' && !/^F([1-9]|1[0-2])$/.test(key)) {
    return null;
  }
  return [...mods, key].join('+');
}

export function eventMatchesAccelerator(e: KeyboardEvent, accelerator: string): boolean {
  if (!accelerator) return false;
  const isMac =
    typeof navigator !== 'undefined' && /mac|darwin/i.test(navigator.platform || navigator.userAgent);

  const tokens = accelerator.split('+').map((t) => t.trim()).filter(Boolean);
  let wantCmdOrCtrl = false;
  let wantCmd = false;
  let wantCtrl = false;
  let wantAlt = false;
  let wantShift = false;
  let targetKey = '';

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === 'commandorcontrol' || low === 'cmdorctrl') wantCmdOrCtrl = true;
    else if (low === 'command' || low === 'cmd') wantCmd = true;
    else if (low === 'control' || low === 'ctrl') wantCtrl = true;
    else if (low === 'alt' || low === 'option') wantAlt = true;
    else if (low === 'shift') wantShift = true;
    else targetKey = tok;
  }

  const expectMeta = isMac ? wantCmdOrCtrl || wantCmd : wantCmd;
  const expectCtrl = isMac ? wantCtrl : wantCmdOrCtrl || wantCtrl;

  if (expectMeta !== e.metaKey) return false;
  if (expectCtrl !== e.ctrlKey) return false;
  if (wantAlt !== e.altKey) return false;
  if (wantShift !== e.shiftKey) return false;

  const eventKey = normalizeKeyFromEvent(e);
  if (!eventKey || !targetKey) return false;
  return eventKey.toLowerCase() === targetKey.toLowerCase();
}

export function findShortcutConflicts(
  shortcuts: ShortcutBinding[]
): Array<{ accelerator: string; ids: ShortcutId[] }> {
  const map = new Map<string, ShortcutId[]>();
  for (const s of shortcuts) {
    if (!s.enabled || !s.accelerator.trim()) continue;
    const norm = s.accelerator.trim().toLowerCase();
    const list = map.get(norm) ?? [];
    list.push(s.id);
    map.set(norm, list);
  }
  const conflicts: Array<{ accelerator: string; ids: ShortcutId[] }> = [];
  for (const [acc, ids] of map.entries()) {
    if (ids.length > 1) conflicts.push({ accelerator: acc, ids });
  }
  return conflicts;
}

export function useShortcuts(
  shortcuts: ShortcutBinding[],
  handlers: Partial<Record<ShortcutId, () => void>>,
  options?: { paused?: boolean; isSessionActive?: boolean }
): void {
  const handlersRef = useRef(handlers);
  const shortcutsRef = useRef(shortcuts);
  const optsRef = useRef(options);
  handlersRef.current = handlers;
  shortcutsRef.current = shortcuts;
  optsRef.current = options;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (optsRef.current?.paused) return;
      if (e.isComposing || e.repeat) return;
      const target = e.target as HTMLElement | null;
      const isEditing =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT' ||
          target!.isContentEditable);
      const isTextarea = target?.tagName === 'TEXTAREA';
      const isOverlayWindow =
        typeof window !== 'undefined' &&
        (window.location.hash.includes('overlay') || window.location.search.includes('overlay'));

      for (const binding of shortcutsRef.current) {
        if (!binding.enabled || !binding.accelerator) continue;
        // Skip session-only destructive shortcuts outside active sessions or while editing text
        if (binding.scope === 'session' && !optsRef.current?.isSessionActive) continue;
        // Let focused textareas handle Escape (e.g. closing chat box) before cancelling stream.
        if (binding.id === 'cancelGeneration' && isTextarea) {
          continue;
        }
        // Do not hijack Cmd/Ctrl+Enter inside textareas outside Live/Overlay (e.g. Mock Interview).
        if (
          binding.id === 'aiAnswer' &&
          isTextarea &&
          !isOverlayWindow &&
          !target?.closest('[data-lark-live], [data-lark-overlay]')
        ) {
          continue;
        }
        if (
          isEditing &&
          (binding.id === 'prevAnswer' ||
            binding.id === 'nextAnswer' ||
            binding.id === 'clearAnswers' ||
            binding.id === 'clearTranscript' ||
            binding.id === 'moveOverlayUp' ||
            binding.id === 'moveOverlayDown' ||
            binding.id === 'moveOverlayLeft' ||
            binding.id === 'moveOverlayRight')
        ) {
          continue;
        }
        if (eventMatchesAccelerator(e, binding.accelerator)) {
          const handler = handlersRef.current[binding.id];
          if (handler) {
            e.preventDefault();
            e.stopPropagation();
            handler();
            return;
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
