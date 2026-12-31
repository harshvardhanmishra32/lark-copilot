import {
  BrowserWindow,
  dialog,
  nativeTheme,
  screen,
  shell,
  app,
  type Display,
  type WebContents,
} from 'electron';
import path from 'node:path';
import { trustedRenderer } from './rendererPolicy';
import type {
  DisplayDescriptor,
  OverlayBounds,
  OverlayRuntimeState,
  ThemeMode,
} from './contracts';

const isMac = process.platform === 'darwin';
const DEFAULT_STUDIO_WIDTH = 1180;
const DEFAULT_STUDIO_HEIGHT = 780;
const MIN_STUDIO_WIDTH = 940;
const MIN_STUDIO_HEIGHT = 640;

const DEFAULT_OVERLAY_WIDTH = 740;
const DEFAULT_OVERLAY_HEIGHT = 52;
const MIN_OVERLAY_WIDTH = 140;
const MIN_OVERLAY_HEIGHT = 36;
const MAX_OVERLAY_WIDTH = 1400;
const MAX_OVERLAY_HEIGHT = 1000;
const TOP_MARGIN_PX = 12;

export interface PrivacySyncState {
  privateMode: boolean;
  screenCaptureExclusion: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  windowOpacity: number;
  hideFromDockOrTaskbar: boolean;
  theme?: ThemeMode;
  rememberOverlayPosition?: boolean;
  rememberOverlaySize?: boolean;
  overlayBoundsByDisplay?: Record<string, OverlayBounds>;
  selectedDisplayId?: string;
}

export interface WindowManagerOptions {
  devServerUrl: string;
  initialPrivacy: PrivacySyncState;
  onDisplaysChanged?: (displays: DisplayDescriptor[]) => void;
  onOverlayBoundsChanged?: (bounds: OverlayBounds, displayId: string) => void;
  onOverlayStateChanged?: (patch: Partial<Pick<OverlayRuntimeState, 'isOpen' | 'isMainVisible' | 'activeDisplayId' | 'bounds' | 'alwaysOnTop' | 'clickThrough' | 'nativeContentProtection'>>) => void;
}

function toDisplayDescriptor(display: Display, primaryId: number): DisplayDescriptor {
  return {
    id: String(display.id),
    label: display.label || (display.id === primaryId ? 'Primary Display' : `Display ${display.id}`),
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    scaleFactor: display.scaleFactor || 1,
    isPrimary: display.id === primaryId,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function normalizeUrlOrigin(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

export class WindowManager {
  private studioWindow: BrowserWindow | null = null;
  private reopenAfter = 0;
  private pendingHide: ReturnType<typeof setTimeout> | null = null;
  private overlayWindow: BrowserWindow | null = null;
  private readonly devServerUrl: string;
  private readonly devServerOrigin: string | null;
  private readonly preloadPath: string;
  private readonly distIndexPath: string;
  private isQuitting = false;
  private isDestroying = false;
  private privacy: PrivacySyncState;
  private boundsByDisplay: Record<string, OverlayBounds>;
  private activeDisplayId = '';
  private suppressBoundsEvents = false;
  private suppressBoundsTimer: ReturnType<typeof setTimeout> | null = null;
  private boundsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onDisplaysChanged?: WindowManagerOptions['onDisplaysChanged'];
  private readonly onOverlayBoundsChanged?: WindowManagerOptions['onOverlayBoundsChanged'];
  private readonly onOverlayStateChanged?: WindowManagerOptions['onOverlayStateChanged'];
  private readonly displayListeners: Array<{ event: 'display-added' | 'display-removed' | 'display-metrics-changed'; handler: () => void }> = [];
  private readonly themeListener: () => void;

  constructor(options: WindowManagerOptions) {
    this.devServerUrl = options.devServerUrl.trim();
    this.devServerOrigin = this.devServerUrl ? normalizeUrlOrigin(this.devServerUrl) : null;
    this.preloadPath = path.join(__dirname, 'preload.js');
    this.distIndexPath = path.join(__dirname, '..', 'dist', 'index.html');
    this.privacy = {
      ...options.initialPrivacy,
      windowOpacity: clamp(
        typeof options.initialPrivacy.windowOpacity === 'number'
          ? options.initialPrivacy.windowOpacity
          : 1.0,
        0.5,
        1.0
      ),
    };
    this.boundsByDisplay = { ...(options.initialPrivacy.overlayBoundsByDisplay || {}) };
    this.activeDisplayId = options.initialPrivacy.selectedDisplayId || '';
    this.onDisplaysChanged = options.onDisplaysChanged;
    this.onOverlayBoundsChanged = options.onOverlayBoundsChanged;
    this.onOverlayStateChanged = options.onOverlayStateChanged;

    const handleDisplayChange = () => {
      this.handleDisplayTopologyChanged();
    };
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);
    this.displayListeners.push(
      { event: 'display-added', handler: handleDisplayChange },
      { event: 'display-removed', handler: handleDisplayChange },
      { event: 'display-metrics-changed', handler: handleDisplayChange }
    );

    this.themeListener = () => {
      this.updateStudioBackground();
    };
    nativeTheme.on('updated', this.themeListener);
  }

  private getStudioBackgroundColor(): string {
    const theme = this.privacy.theme || 'system';
    const isDark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors);
    return isDark ? '#0f1012' : '#f6f7f9';
  }

  private updateStudioBackground(): void {
    if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      this.studioWindow.setBackgroundColor(this.getStudioBackgroundColor());
    }
  }

  public getNativeContentProtection(): boolean {
    return Boolean(this.privacy.privateMode || this.privacy.screenCaptureExclusion);
  }

  public listDisplays(): DisplayDescriptor[] {
    const all = screen.getAllDisplays();
    if (all.length === 0) return [];
    const primary = screen.getPrimaryDisplay();
    return all.map((d) => toDisplayDescriptor(d, primary.id));
  }

  private getTargetDisplay(preferredId?: string): Display | null {
    const all = screen.getAllDisplays();
    if (all.length === 0) return null;
    const idToFind = preferredId || this.activeDisplayId || this.privacy.selectedDisplayId || '';
    if (idToFind) {
      const matched = all.find((d) => String(d.id) === idToFind);
      if (matched) return matched;
    }
    try {
      return screen.getPrimaryDisplay();
    } catch {
      return all[0] ?? null;
    }
  }

  private clampBoundsToDisplay(bounds: OverlayBounds, display: Display): OverlayBounds {
    const wa = display.workArea;
    const width = clamp(Math.round(bounds.width), MIN_OVERLAY_WIDTH, Math.min(MAX_OVERLAY_WIDTH, wa.width));
    const height = clamp(Math.round(bounds.height), MIN_OVERLAY_HEIGHT, Math.min(MAX_OVERLAY_HEIGHT, wa.height));
    const x = clamp(Math.round(bounds.x), wa.x, wa.x + wa.width - width);
    const y = clamp(Math.round(bounds.y), wa.y, wa.y + wa.height - height);
    return { x, y, width, height };
  }

  private getDefaultBoundsForDisplay(display: Display, width = DEFAULT_OVERLAY_WIDTH, height = DEFAULT_OVERLAY_HEIGHT): OverlayBounds {
    const wa = display.workArea;
    const clampedWidth = clamp(Math.round(width), MIN_OVERLAY_WIDTH, Math.min(MAX_OVERLAY_WIDTH, wa.width));
    const clampedHeight = clamp(Math.round(height), MIN_OVERLAY_HEIGHT, Math.min(MAX_OVERLAY_HEIGHT, wa.height));
    return {
      x: Math.round(wa.x + (wa.width - clampedWidth) / 2),
      y: Math.round(wa.y + TOP_MARGIN_PX),
      width: clampedWidth,
      height: clampedHeight,
    };
  }

  private resolveInitialOverlayBounds(display: Display): OverlayBounds {
    const saved = this.boundsByDisplay[String(display.id)];
    const rememberPos = this.privacy.rememberOverlayPosition !== false;
    const rememberSize = this.privacy.rememberOverlaySize !== false;

    if (!saved) {
      return this.getDefaultBoundsForDisplay(display);
    }

    const width = rememberSize ? saved.width : DEFAULT_OVERLAY_WIDTH;
    const height = DEFAULT_OVERLAY_HEIGHT;
    const base = rememberPos
      ? { x: saved.x, y: saved.y, width, height }
      : this.getDefaultBoundsForDisplay(display, width, height);

    return this.clampBoundsToDisplay(base, display);
  }

  private isAllowedNavigationUrl(targetUrl: string): boolean {
    return trustedRenderer(targetUrl, path.dirname(this.distIndexPath), this.devServerOrigin);
  }

  private attachSecurityGuards(win: BrowserWindow): void {
    const { webContents } = win;

    webContents.on('will-navigate', (event, url) => {
      if (!this.isAllowedNavigationUrl(url)) {
        event.preventDefault();
        if (url.startsWith('https://')) {
          void shell.openExternal(url).catch(() => {});
        }
      }
    });

    webContents.on('will-redirect', (event, url) => {
      if (!this.isAllowedNavigationUrl(url)) {
        event.preventDefault();
      }
    });

    webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) {
        void shell.openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    });
  }

  private attachRendererLifecycleHandlers(win: BrowserWindow, kind: 'studio' | 'overlay'): void {
    const { webContents } = win;

    webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || this.isQuitting || this.isDestroying) return;
      console.error(`[${kind}] did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`);
      if (kind === 'studio') {
        if (!win.isDestroyed()) {
          win.show();
          dialog.showErrorBox(
            'Lark Copilot Failed to Load',
            `The Studio window could not load (${errorDescription || `code ${errorCode}`}).\n\nURL: ${validatedURL || 'unknown'}`
          );
        }
      } else {
        // A hidden failed document cannot process a future show command.
        if (this.overlayWindow === win && !win.isDestroyed()) win.destroy();
      }
    });

    webContents.on('render-process-gone', (_event, details) => {
      if (this.isQuitting || this.isDestroying || details.reason === 'clean-exit') return;
      console.error(`[${kind}] render-process-gone: ${details.reason} (exitCode=${details.exitCode})`);
      if (kind === 'overlay') {
        if (this.overlayWindow === win) {
          this.cancelOverlayHide();
          this.overlayWindow = null;
        }
        if (!win.isDestroyed()) {
          win.hide();
          win.destroy();
        }
        this.emitOverlayState();
        return;
      }

      if (!win.isDestroyed()) {
        win.show();
        void dialog
          .showMessageBox(win, {
            type: 'error',
            title: 'Lark Copilot',
            message: 'The Studio window stopped unexpectedly.',
            detail: `Reason: ${details.reason} (exit code ${details.exitCode}).`,
            buttons: ['Reload', 'Hide'],
            defaultId: 0,
          })
          .then(({ response }) => {
            if (response === 0 && !win.isDestroyed() && !this.isDestroying) {
              this.loadRenderer(win, undefined, 'studio');
            }
          })
          .catch(() => {});
      }
    });

    webContents.on('unresponsive', () => {
      if (this.isQuitting || this.isDestroying) return;
      console.warn(`[${kind}] Renderer became unresponsive.`);
    });
  }

  private loadRenderer(
    win: BrowserWindow,
    query?: Record<string, string>,
    kind: 'studio' | 'overlay' = 'studio'
  ): void {
    const handleLoadError = (err: unknown) => {
      if (this.isQuitting || this.isDestroying) return;
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[${kind}] load failed:`, detail);
      if (kind === 'studio') {
        if (!win.isDestroyed()) {
          win.show();
          dialog.showErrorBox(
            'Lark Copilot Failed to Load',
            `Could not load the Studio interface.\n\n${detail}`
          );
        }
      } else {
        // A hidden failed document cannot process a future show command.
        if (this.overlayWindow === win && !win.isDestroyed()) win.destroy();
      }
    };

    if (this.devServerUrl) {
      const url = new URL(this.devServerUrl);
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          url.searchParams.set(k, v);
        }
      }
      void win.loadURL(url.toString()).catch(handleLoadError);
    } else {
      void win.loadFile(this.distIndexPath, query ? { query } : undefined).catch(handleLoadError);
    }
  }

  private applyOverlayWindowFlags(win: BrowserWindow): void {
    const protect = this.getNativeContentProtection();
    win.setContentProtection(protect);
    win.setOpacity(this.pendingHide ? 0 : clamp(this.privacy.windowOpacity, 0.5, 1.0));
    win.setIgnoreMouseEvents(Boolean(this.pendingHide || this.privacy.clickThrough), { forward: !this.pendingHide });

    const onTop = Boolean(this.privacy.alwaysOnTop);
    win.setAlwaysOnTop(onTop, isMac ? 'screen-saver' : 'floating');
    if (isMac) {
      win.setVisibleOnAllWorkspaces(onTop, {
        visibleOnFullScreen: onTop,
        ...(this.privacy.hideFromDockOrTaskbar ? {} : { skipTransformProcessType: true }),
      });
    } else {
      win.setVisibleOnAllWorkspaces(onTop, { visibleOnFullScreen: onTop });
    }
  }

  private applyDockOrTaskbarVisibility(): void {
    const hide = Boolean(this.privacy.hideFromDockOrTaskbar);
    if (isMac && app.dock) {
      if (hide) {
        app.dock.hide();
      } else {
        void app.dock.show();
      }
    } else if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      this.studioWindow.setSkipTaskbar(hide);
    }
  }

  private emitOverlayState(): void {
    if (this.isDestroying) return;
    const win = this.overlayWindow;
    const isOpen = this.isOverlayVisible();
    const bounds = win && !win.isDestroyed() ? win.getBounds() : null;
    this.onOverlayStateChanged?.({
      isOpen,
      isMainVisible: this.isMainVisible(),
      activeDisplayId: this.activeDisplayId,
      bounds,
      alwaysOnTop: Boolean(this.privacy.alwaysOnTop),
      clickThrough: Boolean(this.privacy.clickThrough),
      nativeContentProtection: this.getNativeContentProtection(),
    });
  }

  private scheduleBoundsPersist(bounds: OverlayBounds, displayId: string): void {
    this.boundsByDisplay[displayId] = { ...bounds };
    this.activeDisplayId = displayId;
    if (this.boundsDebounceTimer) {
      clearTimeout(this.boundsDebounceTimer);
    }
    this.boundsDebounceTimer = setTimeout(() => {
      this.boundsDebounceTimer = null;
      this.onOverlayBoundsChanged?.({ ...bounds }, displayId);
      this.emitOverlayState();
    }, 150);
  }

  private handleDisplayTopologyChanged(): void {
    const allDisplays = screen.getAllDisplays();
    if (allDisplays.length === 0) return;

    const primary = screen.getPrimaryDisplay();
    const displays = allDisplays.map((d) => toDisplayDescriptor(d, primary.id));
    this.onDisplaysChanged?.(displays);

    // Validate activeDisplayId even when the overlay window is not currently created
    const removed = Boolean(this.activeDisplayId && !displays.some((d) => d.id === this.activeDisplayId));
    if (removed) {
      this.cancelPendingBounds();
      this.activeDisplayId = String(primary.id);
    }

    // Recover offscreen Studio window onto primary display workArea
    if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      const studioBounds = this.studioWindow.getBounds();
      const hasVisibleOverlap = allDisplays.some((d) => {
        const wa = d.workArea;
        const overlapX = Math.min(studioBounds.x + studioBounds.width, wa.x + wa.width) - Math.max(studioBounds.x, wa.x);
        const overlapY = Math.min(studioBounds.y + studioBounds.height, wa.y + wa.height) - Math.max(studioBounds.y, wa.y);
        return overlapX >= 80 && overlapY >= 40;
      });
      if (!hasVisibleOverlap) {
        const wa = primary.workArea;
        const width = clamp(studioBounds.width, Math.min(MIN_STUDIO_WIDTH, wa.width), wa.width);
        const height = clamp(studioBounds.height, Math.min(MIN_STUDIO_HEIGHT, wa.height), wa.height);
        const x = Math.round(wa.x + (wa.width - width) / 2);
        const y = Math.round(wa.y + (wa.height - height) / 2);
        this.studioWindow.setBounds({ x, y, width, height });
      }
    }

    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      const current = this.overlayWindow.getBounds();
      const target = removed ? primary : screen.getDisplayMatching(current);
      const saved = removed && this.privacy.rememberOverlayPosition && this.boundsByDisplay[String(target.id)];
      const clamped = this.clampBoundsToDisplay(
        saved ? { ...current, x: saved.x, y: saved.y } : current, target
      );
      if (
        clamped.x !== current.x ||
        clamped.y !== current.y ||
        clamped.width !== current.width ||
        clamped.height !== current.height
      ) {
        // Do not overwrite primary display's saved bounds when relocating off a removed display
        this.applyOverlayBounds(clamped, String(target.id), !removed);
      } else {
        this.activeDisplayId = String(target.id);
        this.emitOverlayState();
      }
    } else {
      this.emitOverlayState();
    }
  }

  public refreshDisplaysAndBounds(): void {
    this.handleDisplayTopologyChanged();
  }

  private cancelPendingBounds(): void {
    if (this.boundsDebounceTimer) {
      clearTimeout(this.boundsDebounceTimer);
      this.boundsDebounceTimer = null;
    }
  }

  private applyOverlayBounds(bounds: OverlayBounds, displayId: string, persist = true): void {
    const win = this.overlayWindow;
    if (!win || win.isDestroyed()) return;
    if (this.suppressBoundsTimer) {
      clearTimeout(this.suppressBoundsTimer);
      this.suppressBoundsTimer = null;
    }
    this.suppressBoundsEvents = true;
    try {
      win.setBounds(bounds, false);
    } finally {
      this.suppressBoundsTimer = setTimeout(() => {
        this.suppressBoundsTimer = null;
        this.suppressBoundsEvents = false;
      }, 60);
    }
    this.activeDisplayId = displayId;
    if (persist) {
      this.cancelPendingBounds();
      this.boundsByDisplay[displayId] = { ...bounds };
      this.onOverlayBoundsChanged?.({ ...bounds }, displayId);
    }
    this.emitOverlayState();
  }

  public createStudioWindow(startHidden = false): BrowserWindow {
    if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      return this.studioWindow;
    }

    const win = new BrowserWindow({
      width: DEFAULT_STUDIO_WIDTH,
      height: DEFAULT_STUDIO_HEIGHT,
      minWidth: MIN_STUDIO_WIDTH,
      minHeight: MIN_STUDIO_HEIGHT,
      show: false,
      title: 'Lark Copilot',
      backgroundColor: this.getStudioBackgroundColor(),
      frame: isMac,
      titleBarStyle: isMac ? 'hiddenInset' : undefined,
      trafficLightPosition: isMac ? { x: 16, y: 15 } : undefined,
      skipTaskbar: !isMac && Boolean(this.privacy.hideFromDockOrTaskbar),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    win.setContentProtection(this.getNativeContentProtection());
    this.attachSecurityGuards(win);
    this.attachRendererLifecycleHandlers(win, 'studio');

    win.once('ready-to-show', () => {
      if (!startHidden && !win.isDestroyed()) {
        win.show();
      }
      this.emitOverlayState();
    });

    win.on('show', () => this.emitOverlayState());
    win.on('hide', () => this.emitOverlayState());

    win.on('close', (event) => {
      if (!this.isQuitting) {
        event.preventDefault();
        win.hide();
        this.emitOverlayState();
      }
    });

    win.on('closed', () => {
      this.studioWindow = null;
      if (!this.isDestroying) {
        this.emitOverlayState();
      }
    });

    this.studioWindow = win;
    if (this.privacy.hideFromDockOrTaskbar) this.applyDockOrTaskbarVisibility();
    this.loadRenderer(win, undefined, 'studio');
    return win;
  }

  public createOverlayWindow(): BrowserWindow {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      return this.overlayWindow;
    }

    const targetDisplay = this.getTargetDisplay();
    const initialBounds: OverlayBounds = targetDisplay
      ? this.resolveInitialOverlayBounds(targetDisplay)
      : {
          x: 0,
          y: TOP_MARGIN_PX,
          width: DEFAULT_OVERLAY_WIDTH,
          height: DEFAULT_OVERLAY_HEIGHT,
        };
    if (targetDisplay) {
      this.activeDisplayId = String(targetDisplay.id);
    }

    const win = new BrowserWindow({
      x: initialBounds.x,
      y: initialBounds.y,
      width: initialBounds.width,
      height: initialBounds.height,
      minWidth: MIN_OVERLAY_WIDTH,
      minHeight: MIN_OVERLAY_HEIGHT,
      type: isMac ? 'panel' : undefined,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: true,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    this.applyOverlayWindowFlags(win);
    this.attachSecurityGuards(win);
    this.attachRendererLifecycleHandlers(win, 'overlay');

    const handleMovedOrResized = () => {
      if (this.suppressBoundsEvents || win.isDestroyed()) return;
      const bounds = win.getBounds();
      const display = screen.getDisplayMatching(bounds);
      this.scheduleBoundsPersist(bounds, String(display.id));
    };

    win.on('moved', handleMovedOrResized);
    win.on('resized', handleMovedOrResized);
    win.on('show', () => this.emitOverlayState());
    win.on('hide', () => this.emitOverlayState());
    win.on('closed', () => {
      if (this.overlayWindow !== win) return;
      this.cancelOverlayHide();
      this.overlayWindow = null;
      if (!this.isDestroying) {
        this.emitOverlayState();
      }
    });

    this.overlayWindow = win;
    this.loadRenderer(win, { window: 'overlay' }, 'overlay');
    this.emitOverlayState();
    return win;
  }

  public overlayReopenDelay(): number {
    return Math.max(0, Math.ceil(this.reopenAfter - performance.now()));
  }

  private cancelOverlayHide(): void {
    if (this.pendingHide) clearTimeout(this.pendingHide);
    this.pendingHide = null;
  }

  private restoreOverlay(win: BrowserWindow): void {
    this.cancelOverlayHide();
    win.setIgnoreMouseEvents(Boolean(this.privacy.clickThrough), { forward: true });
    win.setOpacity(clamp(this.privacy.windowOpacity, 0.5, 1));
  }

  public setOverlayOpen(open: boolean): boolean {
    if (open) {
      const win = this.createOverlayWindow();
      if (isMac) this.restoreOverlay(win);
      if (!win.isVisible()) {
        // showInactive ensures we never steal focus from Zoom / VS Code / browser
        win.showInactive();
      }
      this.emitOverlayState();
      return true;
    }
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      const win = this.overlayWindow;
      if (isMac && win.isVisible()) {
        // AppKit can block window ordering for 500 ms on rapid reversals.
        // Hide immediately and only order out once the burst settles.
        if (this.pendingHide) return false;
        this.pendingHide = setTimeout(() => {
          if (this.overlayWindow === win && !win.isDestroyed()) {
            win.hide();
            // Let AppKit commit the order-out before reversing it.
            this.reopenAfter = performance.now() + 35;
          }
          this.pendingHide = null;
        }, 120);
        win.setIgnoreMouseEvents(true);
        win.setOpacity(0);
        if (win.isFocused()) win.blur();
      } else {
        win.hide();
      }
      this.emitOverlayState();
    }
    return false;
  }

  public toggleOverlay(): boolean {
    return this.setOverlayOpen(!this.isOverlayVisible());
  }

  public focusOverlay(): void {
    const win = this.createOverlayWindow();
    if (isMac) this.restoreOverlay(win);
    // Keyboard focus is independent of the user's mouse pass-through setting.
    if (!win.isVisible()) {
      win.show();
    }
    win.focus();
    this.emitOverlayState();
  }

  public setOverlayContentSize(width: number, height: number): void {
    const win = this.overlayWindow;
    if (!win || win.isDestroyed()) return;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;

    const current = win.getBounds();
    const display = screen.getDisplayMatching(current);
    const wa = display.workArea;

    const targetW = clamp(Math.round(width), MIN_OVERLAY_WIDTH, Math.min(MAX_OVERLAY_WIDTH, wa.width));
    const targetH = clamp(Math.round(height), MIN_OVERLAY_HEIGHT, Math.min(MAX_OVERLAY_HEIGHT, wa.height));

    // Anchor at top-center edge so hidden panels leave zero click-blocking invisible area
    const centeredX = Math.round(current.x + (current.width - targetW) / 2);
    const clampedX = clamp(centeredX, wa.x, wa.x + wa.width - targetW);
    const clampedY = clamp(current.y, wa.y, wa.y + wa.height - targetH);

    if (
      clampedX === current.x &&
      clampedY === current.y &&
      targetW === current.width &&
      targetH === current.height
    ) {
      return;
    }

    this.applyOverlayBounds(
      { x: clampedX, y: clampedY, width: targetW, height: targetH },
      String(display.id),
      false
    );
  }

  public nudgeOverlay(dx: number, dy: number): void {
    const win = this.overlayWindow;
    if (!win || win.isDestroyed()) return;
    const current = win.getBounds();
    const proposed: OverlayBounds = {
      x: current.x + Math.round(dx),
      y: current.y + Math.round(dy),
      width: current.width,
      height: current.height,
    };
    const display = screen.getDisplayNearestPoint({
      x: proposed.x + Math.round(proposed.width / 2),
      y: proposed.y + Math.round(proposed.height / 2),
    });
    const clamped = this.clampBoundsToDisplay(proposed, display);
    this.applyOverlayBounds(clamped, String(display.id), true);
  }

  public nextDisplay(): void {
    const all = screen.getAllDisplays();
    if (all.length === 0) return;
    const currentId = this.activeDisplayId || String(screen.getPrimaryDisplay().id);
    const idx = all.findIndex((d) => String(d.id) === currentId);
    const next = all[(idx + 1) % all.length];
    this.selectDisplay(String(next.id));
  }

  public selectDisplay(displayId: string): void {
    const all = screen.getAllDisplays();
    const target = all.find((d) => String(d.id) === displayId);
    if (!target) return;
    const id = String(target.id);
    this.activeDisplayId = id;

    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      const current = this.overlayWindow.getBounds();
      const saved = this.boundsByDisplay[id];
      const base = saved && this.privacy.rememberOverlayPosition !== false
        ? { x: saved.x, y: saved.y, width: current.width, height: current.height }
        : this.getDefaultBoundsForDisplay(target, current.width, current.height);
      const clamped = this.clampBoundsToDisplay(base, target);
      this.applyOverlayBounds(clamped, id, true);
    } else {
      this.emitOverlayState();
    }
  }

  public resetOverlayPosition(): void {
    const display = this.getTargetDisplay(this.activeDisplayId);
    if (!display) return;
    const id = String(display.id);
    const current = this.getOverlayBounds();
    const defaults = this.clampBoundsToDisplay(
      this.getDefaultBoundsForDisplay(display, current?.width, current?.height), display
    );
    delete this.boundsByDisplay[id];
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.applyOverlayBounds(defaults, id, true);
    } else {
      this.emitOverlayState();
    }
  }

  public focusMainWindow(): void {
    const win = this.createStudioWindow(false);
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    this.emitOverlayState();
  }

  public hideMainWindow(): void {
    if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      this.studioWindow.hide();
      this.emitOverlayState();
    }
  }

  public applyPrivacy(patch: Partial<PrivacySyncState>): void {
    const prevHide = Boolean(this.privacy.hideFromDockOrTaskbar);
    this.privacy = {
      ...this.privacy,
      ...patch,
    };
    this.privacy.windowOpacity = clamp(
      typeof this.privacy.windowOpacity === 'number' ? this.privacy.windowOpacity : 1.0,
      0.5,
      1.0
    );
    if (patch.overlayBoundsByDisplay) {
      this.boundsByDisplay = { ...patch.overlayBoundsByDisplay };
    }
    if (!this.overlayWindow && patch.selectedDisplayId && this.listDisplays().some(d => d.id === patch.selectedDisplayId)) {
      this.activeDisplayId = patch.selectedDisplayId;
    }

    const protect = this.getNativeContentProtection();
    if (this.studioWindow && !this.studioWindow.isDestroyed()) {
      this.studioWindow.setContentProtection(protect);
      this.updateStudioBackground();
    }
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.applyOverlayWindowFlags(this.overlayWindow);
    }
    if (Boolean(this.privacy.hideFromDockOrTaskbar) !== prevHide) {
      this.applyDockOrTaskbarVisibility();
    }
    this.emitOverlayState();
  }

  public setTheme(theme: ThemeMode): void {
    this.privacy.theme = theme;
    this.updateStudioBackground();
  }

  public isOverlayVisible(): boolean {
    return Boolean(
      !this.pendingHide && this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible()
    );
  }

  public isMainVisible(): boolean {
    return Boolean(
      this.studioWindow && !this.studioWindow.isDestroyed() && this.studioWindow.isVisible()
    );
  }

  public getActiveDisplayId(): string {
    if (this.activeDisplayId) return this.activeDisplayId;
    const all = screen.getAllDisplays();
    if (all.length === 0) return '';
    return String(screen.getPrimaryDisplay().id);
  }

  public getOverlayBounds(): OverlayBounds | null {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return null;
    return this.overlayWindow.getBounds();
  }

  public getStudioWindow(): BrowserWindow | null {
    return this.studioWindow && !this.studioWindow.isDestroyed() ? this.studioWindow : null;
  }

  public getOverlayWindow(): BrowserWindow | null {
    return this.overlayWindow && !this.overlayWindow.isDestroyed() ? this.overlayWindow : null;
  }

  public getAllWindows(): BrowserWindow[] {
    return [this.studioWindow, this.overlayWindow].filter(
      (w): w is BrowserWindow => Boolean(w && !w.isDestroyed())
    );
  }

  public sendToWindow(win: BrowserWindow | null, channel: string, payload: unknown): void {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }

  public sendToAll(channel: string, payload: unknown): void {
    for (const win of this.getAllWindows()) {
      this.sendToWindow(win, channel, payload);
    }
  }

  public isValidSender(wc: WebContents): boolean {
    if (!wc || wc.isDestroyed()) return false;
    return this.getAllWindows().some((win) => win.webContents.id === wc.id);
  }

  public setQuitting(value: boolean): void {
    this.isQuitting = value;
  }

  public destroyAll(): void {
    this.isDestroying = true;
    this.cancelOverlayHide();
    this.cancelPendingBounds();
    if (this.suppressBoundsTimer) {
      clearTimeout(this.suppressBoundsTimer);
      this.suppressBoundsTimer = null;
    }
    for (const { event, handler } of this.displayListeners) {
      if (event === 'display-added') screen.removeListener('display-added', handler);
      else if (event === 'display-removed') screen.removeListener('display-removed', handler);
      else screen.removeListener('display-metrics-changed', handler);
    }
    this.displayListeners.length = 0;
    nativeTheme.removeListener('updated', this.themeListener);

    for (const win of this.getAllWindows()) {
      win.removeAllListeners('close');
      win.destroy();
    }
    this.studioWindow = null;
    this.overlayWindow = null;
  }
}
