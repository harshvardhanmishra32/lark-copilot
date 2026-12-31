import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { screen } from 'electron';
import { WindowManager } from '../electron/windowManager';
import { SessionController } from '../electron/sessionController';
import { DEFAULT_SETTINGS, type OverlayBounds, type DisplayDescriptor } from '../electron/contracts';
import type { StateStore } from '../electron/store';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
    setIgnoreMouseEvents = vi.fn();
    bounds: OverlayBounds;
    constructor({ x, y, width, height }: OverlayBounds) {
      super();
      this.bounds = { x, y, width, height };
    }
    setBounds(bounds: OverlayBounds) { this.bounds = bounds; }
    getBounds() { return this.bounds; }
    isDestroyed() { return false; }
    isVisible() { return true; }
    setOpacity() {}
    setAlwaysOnTop() {}
    setContentProtection() {}
    setVisibleOnAllWorkspaces() {}
    focus() {}
    destroy() { this.emit('closed'); }
    async loadFile() {}
  }
  return {
    BrowserWindow: Window,
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: vi.fn(), getPrimaryDisplay: vi.fn(), getDisplayMatching: vi.fn(),
    }),
    nativeTheme: new EventEmitter(),
  };
});

let manager: WindowManager;
const primary = { id: 1, workArea: { x: 0, y: 30, width: 1200, height: 800 } };
const second = { id: 2, workArea: { x: 1200, y: 0, width: 1200, height: 800 } };
const saved = { x: 50, y: 50, width: 960, height: 52 };

function setup() {
  vi.useFakeTimers();
  vi.mocked(screen.getPrimaryDisplay).mockReturnValue(primary as Electron.Display);
  vi.mocked(screen.getAllDisplays).mockReturnValue([primary, second] as Electron.Display[]);
  vi.mocked(screen.getDisplayMatching).mockReturnValue(second as Electron.Display);
  const persisted = vi.fn();
  const status = vi.fn();
  manager = new WindowManager({
    devServerUrl: '',
    initialPrivacy: {
      ...DEFAULT_SETTINGS, selectedDisplayId: '2', clickThrough: true, overlayBoundsByDisplay: { 1: saved },
    },
    onOverlayBoundsChanged: persisted,
    onOverlayStateChanged: status,
  });
  return { win: manager.createOverlayWindow(), persisted, status };
}

afterEach(() => {
  manager?.destroyAll();
  vi.useRealTimers();
});

it('keeps mouse pass-through in sync while focusing chat and permits recovery', () => {
  const { win, status } = setup();
  manager.focusOverlay();
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
  expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ clickThrough: true }));
  manager.applyPrivacy({ clickThrough: false });
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
  expect(manager.getAllWindows()).toEqual([win]);
});

it('resets position without clipping expanded panels or replaying an earlier drag', () => {
  const { win, persisted } = setup();
  (win as unknown as EventEmitter).emit('moved');
  manager.setOverlayContentSize(800, 420);
  manager.resetOverlayPosition();
  vi.advanceTimersByTime(300);
  const expected = { x: 1400, y: 12, width: 800, height: 420 };
  expect(win.getBounds()).toEqual(expected);
  expect(persisted.mock.calls).toEqual([[expected, '2']]);
});

it('restores the surviving display position without overwriting it after disconnect', () => {
  const { win, persisted } = setup();
  vi.mocked(screen.getAllDisplays).mockReturnValue([primary] as Electron.Display[]);
  vi.mocked(screen.getDisplayMatching).mockReturnValue(primary as Electron.Display);
  manager.refreshDisplaysAndBounds();
  expect(win.getBounds()).toMatchObject({ x: 50, y: 50 });
  expect(manager.getActiveDisplayId()).toBe('1');
  expect(persisted).not.toHaveBeenCalled();
});

it('restores zoomed logical width and keeps it stable over repeated movement and collapse', async () => {
  const controller = new SessionController(
    { save: async () => ({ ok: true }), getFilePath: () => '', isSafeStorageAvailable: () => false } as unknown as StateStore,
    { schemaVersion: 2, settings: { ...DEFAULT_SETTINGS, overlayToolbarScale: 1.2, overlayBoundsByDisplay: { 1: saved } }, sessions: [], documents: [] },
    { onSnapshot() {}, onLiveAction() {}, onPrivacySync() {}, onShortcutsSync() {}, onOverlayBoundsCmd() {}, onFocusMain() {}, onHideMain() {} },
    [{ id: '1', isPrimary: true } as DisplayDescriptor],
  );
  expect(controller.getSnapshot().overlay.overlayWidth).toBe(800);
  for (let x = 0; x < 5; x++) {
    controller.setOverlayBounds({ ...saved, x }, '1', true);
    expect(controller.getSnapshot().overlay.overlayWidth).toBe(800);
  }
  await controller.handleCommand({ type: 'overlay:toggleCollapse' });
  controller.setOverlayBounds({ ...saved, width: 200 }, '1', true);
  expect(controller.getSnapshot().app.settings.overlayBoundsByDisplay[1].width).toBe(960);
  controller.destroy();
});

it('discards an overlay that fails to load so a retry creates a fresh renderer', () => {
 const {win}=setup();
 Object.assign(win,{hide:vi.fn()});
 const error=vi.spyOn(console,'error').mockImplementation(()=>{});
 try {
  (win.webContents as unknown as EventEmitter).emit('did-fail-load',{},-6,'missing fixture','file:///index.html',true);
  expect(error).toHaveBeenCalled();
  expect(manager.getOverlayWindow()).toBeNull();
  const fresh=manager.createOverlayWindow();
  expect(fresh).not.toBe(win);
  expect(manager.getAllWindows()).toEqual([fresh]);
 } finally { error.mockRestore(); }
});
