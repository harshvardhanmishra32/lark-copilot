import {importProjectKeys} from './projectKeys';
import {
  app,
  desktopCapturer,
  dialog,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  session,
  Tray,
  type NativeImage,
} from 'electron';
import zlib from 'node:zlib';
import path from 'node:path';
import { overlaySnapshot, rendererPermission, trustedRenderer } from './rendererPolicy';
import {
  IPC_CHANNELS,
  type AuthoritativeRuntimeSnapshot,
  type ShortcutId,
} from './contracts';
import { StateStore } from './store';
import { SessionController, type OverlayBoundsCommand } from './sessionController';
import { WindowManager } from './windowManager';
import { ShortcutManager } from './shortcutManager';
import { CaptureManager } from './captureManager';
import { registerIpcRouter } from './ipcRouter';

const isMac = process.platform === 'darwin';
const devServerUrl = app.isPackaged ? '' : process.env.VITE_DEV_SERVER_URL?.trim() || '';

let tray: Tray | null = null;
let lastTrayMenuKey = '';
let appStore: StateStore | null = null;
let controller: SessionController | null = null;
let windowManager: WindowManager | null = null;
let shortcutManager: ShortcutManager | null = null;
let captureManager: CaptureManager | null = null;
let unregisterIpc: (() => void) | null = null;
let powerSuspendHandler: (() => void) | null = null;
let powerResumeHandler: (() => void) | null = null;

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createTrayIcon(): NativeImage {
  const width = 32;
  const height = 32;
  const raw = Buffer.alloc(height * (1 + width * 4));
  const cx = 16;
  const cy = 16;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);

      const onRing = dist >= 10.6 && dist <= 13.0;
      const manhattan = Math.abs(dx) + Math.abs(dy);
      const inInnerWing = manhattan <= 6.2 && dy <= 4.5 && !(dx < -1.5 && dy < -1.5);
      const inDot = Math.hypot(dx - 3.0, dy + 2.6) <= 1.7;

      if (onRing || inInnerWing || inDot) {
        if (isMac) {
          raw[px] = 0;
          raw[px + 1] = 0;
          raw[px + 2] = 0;
          raw[px + 3] = onRing ? 225 : 255;
        } else {
          raw[px] = 16;
          raw[px + 1] = 185;
          raw[px + 2] = 129;
          raw[px + 3] = 255;
        }
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  const img = nativeImage.createFromBuffer(png, { scaleFactor: 2 });
  if (isMac) {
    img.setTemplateImage(true);
  }
  return img;
}

function buildCspHeader(): string {
  if (devServerUrl) {
    let devOrigin = 'http://localhost:5173';
    let devWs = 'ws://localhost:5173';
    try {
      const parsed = new URL(devServerUrl);
      devOrigin = parsed.origin;
      devWs = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
    } catch {
      // Keep default Vite origin
    }
    return [
      "default-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
      `script-src 'self' 'unsafe-inline' ${devOrigin}`,
      `style-src 'self' 'unsafe-inline' ${devOrigin}`,
      `img-src 'self' data: blob: ${devOrigin}`,
      "font-src 'self' data:",
      "media-src 'self' blob:",
      `connect-src 'self' ${devOrigin} ${devWs} https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com`,
      `worker-src 'self' blob: ${devOrigin}`,
    ].join('; ');
  }

  return [
    "default-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self' https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com",
    "worker-src 'self' blob:",
  ].join('; ');
}

function isTrustedAppOrigin(rawUrl: string): boolean {
  try {
    const devOrigin = devServerUrl ? new URL(devServerUrl).origin : null;
    return trustedRenderer(rawUrl, path.join(__dirname, '..', 'dist'), devOrigin);
  } catch {
    return false;
  }
}

function installSecurityPolicies(): void {
  const csp = buildCspHeader();

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(details.responseHeaders || {})) {
      if (key.toLowerCase() === 'content-security-policy') continue;
      responseHeaders[key] = value;
    }
    responseHeaders['Content-Security-Policy'] = [csp];
    callback({ responseHeaders });
  });

  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => {
    if (!wc || !windowManager?.isValidSender(wc) || !details.isMainFrame ||
        !isTrustedAppOrigin(details.requestingUrl || wc.getURL())) return false;
    return rendererPermission(permission, wc === windowManager.getStudioWindow()?.webContents,
      details.mediaType ? [details.mediaType] : []);
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const trusted = windowManager?.isValidSender(wc) && details.isMainFrame &&
      isTrustedAppOrigin(details.requestingUrl || wc.getURL());
    const media = 'mediaTypes' in details ? details.mediaTypes ?? [] : [];
    callback(Boolean(trusted && rendererPermission(permission,
      wc === windowManager?.getStudioWindow()?.webContents, media)));
  });

  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const validRequest = () => request.audioRequested && request.frame &&
          request.frame === windowManager?.getStudioWindow()?.webContents.mainFrame &&
          isTrustedAppOrigin(request.frame.url);
        if (!validRequest()) return callback({});
        const snapshot = controller?.getSnapshot();
        const allDisplays = screen.getAllDisplays();
        const primaryDisplayId =
          allDisplays.length > 0 ? String(screen.getPrimaryDisplay().id) : '';
        const preferredDisplayId =
          snapshot?.app.settings.selectedDisplayId ||
          windowManager?.getActiveDisplayId() ||
          primaryDisplayId;

        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1, height: 1 },
        });

        const selected =
          sources.find((s) => s.display_id && String(s.display_id) === preferredDisplayId) ||
          (primaryDisplayId
            ? sources.find((s) => s.display_id && String(s.display_id) === primaryDisplayId)
            : undefined) ||
          sources[0];

        if (!selected || !validRequest()) {
          callback({});
          return;
        }

        if (request.audioRequested) {
          try {
            callback({ video: selected, audio: 'loopback' });
          } catch (loopbackErr) {
            console.warn('Loopback audio unsupported; falling back to video-only:', loopbackErr);
            callback({ video: selected });
          }
        } else {
          callback({ video: selected });
        }
      } catch (err) {
        console.warn('Display media request failed:', err);
        callback({});
      }
    },
    { useSystemPicker: false }
  );
}

function updateTrayMenu(snapshot?: AuthoritativeRuntimeSnapshot): void {
  if (!tray || tray.isDestroyed()) return;
  const current = snapshot || controller?.getSnapshot();
  const isOverlayOpen = Boolean(current?.overlay.isOpen ?? windowManager?.isOverlayVisible());
  const isCollapsed = Boolean(current?.overlay.isCollapsed);
  const clickThrough = Boolean(current?.app.settings.clickThrough);
  const privacyActive = Boolean(
    current
      ? current.app.settings.privateMode || current.app.settings.screenCaptureExclusion
      : windowManager?.getNativeContentProtection()
  );

  const menuKey = `${isOverlayOpen}:${isCollapsed}:${clickThrough}:${privacyActive}`;
  if (menuKey === lastTrayMenuKey) return;
  lastTrayMenuKey = menuKey;

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Studio',
      click: () => windowManager?.focusMainWindow(),
    },
    {
      label: isOverlayOpen ? 'Hide Overlay' : 'Show Overlay',
      click: () => {
        controller?.handleCommand({ type: 'overlay:toggleOpen' });
      },
    },
    {
      label: isCollapsed ? 'Expand Overlay' : 'Collapse Overlay',
      enabled: isOverlayOpen,
      click: () => {
        controller?.handleCommand({ type: 'overlay:toggleCollapse' });
      },
    },
    { type: 'separator' },
    {
      label: clickThrough ? 'Disable Click-Through' : 'Enable Click-Through',
      type: 'checkbox',
      checked: clickThrough,
      click: () => {
        controller?.handleCommand({ type: 'privacy:toggleClickThrough' });
      },
    },
    {
      label: 'Privacy Protection',
      type: 'checkbox',
      checked: privacyActive,
      click: () => {
        controller?.handleCommand({ type: 'privacy:togglePrivate' });
      },
    },
    { type: 'separator' },
    {
      label: 'Test Capture Shield',
      click: async () => {
        if (!captureManager || !windowManager) return;
        const rawParent = windowManager.getStudioWindow();
        const parent = rawParent && rawParent.isVisible() ? rawParent : undefined;
        try {
          const preferredDisplayId =
            controller?.getSnapshot().app.settings.selectedDisplayId || undefined;
          const result = await captureManager.testCaptureShield(windowManager, preferredDisplayId);
          const title = 'Screen Capture Shield Test';
          const message =
            result.overlayDetectedInCapture === 'possibly-visible'
              ? 'Protection is OFF — overlay may be visible'
              : result.overlayDetectedInCapture === 'excluded'
                ? 'Overlay excluded from test capture'
                : 'Protection check inconclusive';
          const options = {
            type: 'info' as const,
            title,
            message,
            detail: result.note,
            buttons: ['OK'],
          };
          if (parent) {
            await dialog.showMessageBox(parent, options);
          } else {
            await dialog.showMessageBox(options);
          }
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          console.warn('Tray capture shield test failed:', detail);
          const options = {
            type: 'warning' as const,
            title: 'Screen Capture Shield Test',
            message: 'Capture shield test failed',
            detail,
            buttons: ['OK'],
          };
          if (parent) {
            await dialog.showMessageBox(parent, options);
          } else {
            await dialog.showMessageBox(options);
          }
        }
      },
    },
    {
      label: 'Analyze Screen',
      click: () => {
        void controller?.dispatchShortcutAction('analyzeScreen').catch((err) => {
          console.warn('Tray analyze screen action failed:', err);
        });
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Lark Copilot',
      click: () => {
        windowManager?.setQuitting(true);
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray(): void {
  if (tray) return;
  try {
    tray = new Tray(createTrayIcon());
    tray.setToolTip('Lark Copilot');
    lastTrayMenuKey = '';
    // Intentionally avoid attaching a macOS 'click' listener so native setContextMenu works cleanly
    updateTrayMenu();
  } catch (err) {
    tray = null;
    console.warn('Failed to create system tray:', err);
  }
}

function bootstrap(): void {
  app.setName('Lark Copilot');

  appStore = new StateStore();
  const loaded = appStore.load();
  if (!loaded.error && !loaded.recoveredFromCorruption) {
    // Custom profiles (including tests) must never import from the user's project.
    const root=app.commandLine.hasSwitch('user-data-dir') ? app.getPath('userData')
      : app.isPackaged ? path.join(app.getPath('home'),'Documents','My Project') : app.getAppPath();
    try {
      importProjectKeys(path.join(root,'.env'),appStore,loaded.state);
    } catch {
      void dialog.showMessageBox({
        type:'warning',title:'Lark Copilot',message:'Could not finish .env key import.',
        detail:'Some keys may already be saved. Check the template header, duplicate entries, file access and keychain. Values left in .env are plaintext. Correct the file and restart Lark.',
        buttons:['OK'],
      });
    }
  }
  // Never start with click-through enabled across restarts
  loaded.state.settings.clickThrough = false;

  if (loaded.recoveredFromCorruption) {
    const backupNote = loaded.backupPath ? `\n\nA backup was saved to:\n${loaded.backupPath}` : '';
    dialog.showErrorBox(
      'Lark Copilot Recovered Data',
      `Your local data file was unreadable and has been reset safely so the app can start.${backupNote}`
    );
  } else if (loaded.error) {
    void dialog.showMessageBox({
      type: 'warning',
      title: 'Lark Copilot Data Load Warning',
      message: 'Could not read saved application state.',
      detail: loaded.error,
      buttons: ['OK'],
    });
  }

  captureManager = new CaptureManager();

  shortcutManager = new ShortcutManager((shortcutId: ShortcutId) => {
    void controller?.dispatchShortcutAction(shortcutId).then(() => {
      if (shortcutId === 'openChat') windowManager?.focusOverlay();
    }).catch(() => console.warn('Shortcut dispatch failed', shortcutId));
  });

  let syncingShortcuts = false;

  const initialSettings = loaded.state.settings;
  windowManager = new WindowManager({
    devServerUrl,
    initialPrivacy: {
      privateMode: initialSettings.privateMode,
      screenCaptureExclusion: initialSettings.screenCaptureExclusion,
      alwaysOnTop: initialSettings.alwaysOnTop,
      clickThrough: initialSettings.clickThrough,
      windowOpacity: initialSettings.windowOpacity,
      hideFromDockOrTaskbar: initialSettings.hideFromDockOrTaskbar,
      theme: initialSettings.theme,
      rememberOverlayPosition: initialSettings.rememberOverlayPosition,
      rememberOverlaySize: initialSettings.rememberOverlaySize,
      overlayBoundsByDisplay: initialSettings.overlayBoundsByDisplay,
      selectedDisplayId: initialSettings.selectedDisplayId,
    },
    onDisplaysChanged: (displays) => {
      controller?.setDisplays(displays);
    },
    onOverlayBoundsChanged: (bounds, displayId) => {
      controller?.setOverlayBounds(bounds, displayId, true);
    },
    onOverlayStateChanged: (patch) => {
      if (typeof patch.isMainVisible === 'boolean') {
        controller?.setMainVisible(patch.isMainVisible);
      }
      if (typeof patch.isOpen === 'boolean') {
        controller?.setOverlayOpenFromWindow(patch.isOpen);
      }
      if (patch.bounds && patch.activeDisplayId) {
        controller?.setOverlayBounds(patch.bounds, patch.activeDisplayId, false);
      }
      updateTrayMenu();
    },
  });

  const initialDisplays = windowManager.listDisplays();

  controller = new SessionController(
    appStore,
    loaded.state,
    {
      onAudioLevels: (levels) => {
        windowManager?.sendToAll(IPC_CHANNELS.audioLevels, levels);
      },
      onSnapshot: (snapshot) => {
        if (windowManager) {
          windowManager.sendToWindow(windowManager.getStudioWindow(), IPC_CHANNELS.snapshotEvent, snapshot);
          windowManager.sendToWindow(windowManager.getOverlayWindow(), IPC_CHANNELS.snapshotEvent, overlaySnapshot(snapshot));
        }
        updateTrayMenu(snapshot);
      },
      onLiveAction: (event) => {
        windowManager?.sendToAll(IPC_CHANNELS.liveActionEvent, event);
      },
      onPrivacySync: (settings) => {
        const cur = controller?.getSnapshot().app.settings;
        windowManager?.applyPrivacy({
          privateMode: settings.privateMode,
          screenCaptureExclusion: settings.screenCaptureExclusion,
          alwaysOnTop: settings.alwaysOnTop,
          clickThrough: settings.clickThrough,
          windowOpacity: settings.windowOpacity,
          hideFromDockOrTaskbar: settings.hideFromDockOrTaskbar,
          theme: cur?.theme,
          rememberOverlayPosition: cur?.rememberOverlayPosition,
          rememberOverlaySize: cur?.rememberOverlaySize,
          overlayBoundsByDisplay: cur?.overlayBoundsByDisplay,
          selectedDisplayId: cur?.selectedDisplayId,
        });
        updateTrayMenu();
      },
      onShortcutsSync: (shortcuts) => {
        if (syncingShortcuts || !shortcutManager) return;
        syncingShortcuts = true;
        try {
          return shortcutManager.sync(shortcuts);
        } finally {
          syncingShortcuts = false;
        }
      },
      overlayReopenDelay: () => windowManager?.overlayReopenDelay() ?? 0,
      onOverlayBoundsCmd: (cmd: OverlayBoundsCommand) => {
        switch (cmd.type) {
          case 'setOpen':
            windowManager?.setOverlayOpen(cmd.isOpen);
            break;
          case 'move':
            windowManager?.nudgeOverlay(cmd.dx, cmd.dy);
            break;
          case 'resize':
            windowManager?.setOverlayContentSize(cmd.width, cmd.height);
            break;
          case 'nextDisplay':
            windowManager?.nextDisplay();
            break;
          case 'selectDisplay':
            windowManager?.selectDisplay(cmd.displayId);
            break;
          case 'resetPosition':
            windowManager?.resetOverlayPosition();
            break;
        }
      },
      onFocusMain: () => {
        windowManager?.focusMainWindow();
      },
      onHideMain: () => {
        windowManager?.hideMainWindow();
      },
    },
    initialDisplays
  );

  installSecurityPolicies();

  unregisterIpc = registerIpcRouter({
    controller,
    distDir: path.join(__dirname, '..', 'dist'),
    devServerUrl,
    getMainWindow: () => windowManager?.getStudioWindow() ?? null,
    captureScreenshot: (displayId) => {
      if (!captureManager) {
        return Promise.reject(new Error('Capture manager not initialized.'));
      }
      return captureManager.captureDisplay(displayId);
    },
    testCaptureShield: () => {
      if (!captureManager || !windowManager) {
        return Promise.reject(new Error('Capture manager not initialized.'));
      }
      const preferredDisplayId = controller?.getSnapshot().app.settings.selectedDisplayId || undefined;
      return captureManager.testCaptureShield(windowManager, preferredDisplayId);
    },
    listDisplays: () => windowManager?.listDisplays() ?? [],
    getPermissions: () =>
      captureManager?.getPermissions() ?? {
        microphone: 'unknown',
        screen: 'unknown',
        platform: process.platform,
      },
    openPermissionSettings: (kind) => {
      return captureManager?.openPermissionSettings(kind);
    },
    setOverlayContentSize: (width, height) => {
      windowManager?.setOverlayContentSize(width, height);
    },
    onOverlayReady: () => {
      // Snapshot is already pushed by ipcRouter handleOverlayReady.
    },
    closeWindow: (win) => {
      if (win === windowManager?.getOverlayWindow()) {
        controller?.handleCommand({ type: 'overlay:set', patch: { isOpen: false } });
      } else {
        win.close();
      }
    },
    isValidSender: (wc) => Boolean(windowManager?.isValidSender(wc)),
    isOverlaySender: (wc) => {
      const overlay = windowManager?.getOverlayWindow();
      return Boolean(overlay && !wc.isDestroyed() && overlay.webContents.id === wc.id);
    },
  });

  // Sync initial displays & global shortcuts
  controller.setDisplays(initialDisplays);
  const initialShortcutReport = shortcutManager.sync(initialSettings.shortcuts);
  controller.setShortcutsReport(initialShortcutReport);

  windowManager.createStudioWindow(Boolean(initialSettings.startMinimized));
  createTray();

  powerSuspendHandler = () => {
    captureManager?.resetInFlight();
    if (!controller) return;
    controller.emitStopAudioAndCancel();
    const snap = controller.getSnapshot();
    if (snap.live.status === 'active') {
      void controller.handleCommand({ type: 'session:pause' });
    }
  };

  powerResumeHandler = () => {
    windowManager?.refreshDisplaysAndBounds();
  };

  powerMonitor.on('suspend', powerSuspendHandler);
  powerMonitor.on('resume', powerResumeHandler);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    windowManager?.focusMainWindow();
  });

  app.whenReady().then(() => {
    bootstrap();

    app.on('activate', () => {
      windowManager?.focusMainWindow();
    });
  });

  app.on('before-quit', () => {
    windowManager?.setQuitting(true);
  });

  app.on('will-quit', () => {
    if (powerSuspendHandler) {
      powerMonitor.removeListener('suspend', powerSuspendHandler);
      powerSuspendHandler = null;
    }
    if (powerResumeHandler) {
      powerMonitor.removeListener('resume', powerResumeHandler);
      powerResumeHandler = null;
    }
    controller?.flushLiveSessionSync();
    unregisterIpc?.();
    unregisterIpc = null;
    shortcutManager?.unregisterAll();
    if (tray) {
      tray.destroy();
      tray = null;
    }
    lastTrayMenuKey = '';
    windowManager?.destroyAll();
    windowManager = null;
    controller?.destroy();
    controller = null;
  });

  app.on('window-all-closed', () => {
    // Keep app running in tray on macOS and Windows; user exits explicitly via Tray -> Quit
    if (!isMac && !tray) {
      app.quit();
    }
  });
}
