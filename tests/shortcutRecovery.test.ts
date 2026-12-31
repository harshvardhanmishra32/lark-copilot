import { expect, it, vi } from 'vitest';
import { globalShortcut } from 'electron';
import { DEFAULT_SHORTCUTS } from '../electron/contracts';
import { ShortcutManager } from '../electron/shortcutManager';
import { findShortcutConflicts } from '../src/hooks/useShortcuts';

vi.mock('electron', () => ({
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn(), isRegistered: () => true },
}));

it('does not advertise a disabled, unavailable or conflicting recovery binding', () => {
  const manager = new ShortcutManager(vi.fn());
  const recover = DEFAULT_SHORTCUTS.find(s => s.id === 'toggleClickThrough')!;
  const toggle = DEFAULT_SHORTCUTS.find(s => s.id === 'toggleOverlay')!;
  expect(manager.sync([recover]).registered.toggleClickThrough).toBe(recover.accelerator);
  expect(manager.sync([{ ...recover, enabled: false }]).registered).toEqual({});
  expect(globalShortcut.unregister).toHaveBeenCalledWith(recover.accelerator);
  vi.mocked(globalShortcut.register).mockReturnValueOnce(false);
  expect(manager.sync([recover]).failed.toggleClickThrough).toMatch(/Could not register/);
  expect(manager.getReport().registered).toEqual({});
  const duplicate = [toggle, { ...recover, accelerator: toggle.accelerator }];
  expect(findShortcutConflicts(duplicate)[0].ids).toContain(recover.id);
  expect(manager.sync(duplicate).registered).toEqual({});
  expect(manager.sync([recover]).registered.toggleClickThrough).toBe(recover.accelerator);
});
