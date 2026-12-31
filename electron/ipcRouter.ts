import {
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { HostedProvider, savedNvidiaKey } from './hosted';
import {ids,choice,defaultChoice} from './providers';
import fs from 'node:fs';
import path from 'node:path';
import { overlaySnapshot, trustedRenderer } from './rendererPolicy';
import {
  IPC_CHANNELS,
  type DisplayDescriptor,
  type ScreenshotResult,
  type ShieldTestResult,
} from './contracts';
import type { SessionController } from './sessionController';

const MAX_JSON_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

export interface PermissionStatusReport {
  microphone: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  screen: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  platform: string;
}

export interface IpcRouterDeps {
  controller: SessionController;
  distDir: string;
  devServerUrl?: string;
  getMainWindow: () => BrowserWindow | null;
  captureScreenshot: (displayId?: string) => Promise<ScreenshotResult>;
  testCaptureShield: () => Promise<ShieldTestResult>;
  listDisplays: () => DisplayDescriptor[] | Promise<DisplayDescriptor[]>;
  getPermissions: () => PermissionStatusReport | Promise<PermissionStatusReport>;
  openPermissionSettings: (kind: 'microphone' | 'screen') => void | Promise<void>;
  setOverlayContentSize: (width: number, height: number) => void;
  onOverlayReady?: (sender: WebContents) => void;
  closeWindow?: (win: BrowserWindow) => void;
  isValidSender?: (wc: WebContents) => boolean;
  isOverlaySender?: (wc: WebContents) => boolean;
}

let dialogTempSeq = 0;

async function writeFileAtomic(
  filePath: string,
  data: Buffer | string,
  encoding?: BufferEncoding
): Promise<void> {
  const dir = path.dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${++dialogTempSeq}.tmp`;
  let created = false;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    const file = await fs.promises.open(tempPath, 'wx', 0o600);
    created = true;
    try {
      await file.writeFile(data, { encoding: encoding ?? 'utf-8' });
    } finally {
      await file.close();
    }
    await fs.promises.rename(tempPath, filePath);
  } catch (err) {
    try {
      if (created) await fs.promises.unlink(tempPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeDialogFilename(rawName: unknown, fallback: string, requiredExt: string): string {
  if (typeof rawName !== 'string' || !rawName.trim()) {
    return fallback;
  }
  const base = path
    .basename(rawName.trim())
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();
  if (!base || base === '.' || base === '..') {
    return fallback;
  }
  return base.toLowerCase().endsWith(requiredExt) ? base : `${base}${requiredExt}`;
}

function isTrustedSender(
  event: IpcMainInvokeEvent | IpcMainEvent,
  resolvedDistDir: string,
  allowedDevOrigin: string | null,
  isValidSender?: (wc: WebContents) => boolean
): boolean {
  if (!event.sender || event.sender.isDestroyed()) {
    return false;
  }
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || typeof frame.url !== 'string' || !frame.url) {
    return false;
  }
  if (isValidSender && !isValidSender(event.sender)) {
    return false;
  }

  return trustedRenderer(frame.url, resolvedDistDir, allowedDevOrigin);
}

function getDialogParent(getMainWindow: () => BrowserWindow | null): BrowserWindow | undefined {
  const win = getMainWindow();
  return win && !win.isDestroyed() && win.isVisible() ? win : undefined;
}

export function registerIpcRouter(deps: IpcRouterDeps): () => void {
  const resolvedDistDir = path.resolve(deps.distDir);
  const rawDevUrl = (deps.devServerUrl ?? '').trim();
  let allowedDevOrigin: string | null = null;
  if (rawDevUrl) {
    try {
      const parsedDev = new URL(rawDevUrl);
      if (parsedDev.protocol === 'http:' || parsedDev.protocol === 'https:') {
        allowedDevOrigin = parsedDev.origin;
      }
    } catch {
      allowedDevOrigin = null;
    }
  }

  const assertTrusted = (event: IpcMainInvokeEvent | IpcMainEvent): boolean =>
    isTrustedSender(event, resolvedDistDir, allowedDevOrigin, deps.isValidSender);

  const clients = new Map(ids.map(id=>[id,new HostedProvider(id)]));
  const invokeChannels: string[] = [
    'provider:hosted',
    IPC_CHANNELS.getSnapshot,
    IPC_CHANNELS.command,
    IPC_CHANNELS.captureScreenshot,
    IPC_CHANNELS.testCaptureShield,
    IPC_CHANNELS.listDisplays,
    IPC_CHANNELS.savePdf,
    IPC_CHANNELS.saveJson,
    IPC_CHANNELS.openJson,
    IPC_CHANNELS.openExternal,
    IPC_CHANNELS.getSystemPermissions,
    IPC_CHANNELS.openPermissionSettings,
    IPC_CHANNELS.windowMinimize,
    IPC_CHANNELS.windowMaximize,
    IPC_CHANNELS.windowClose,
    IPC_CHANNELS.zoomSet,
  ];

  for (const ch of invokeChannels) {
    ipcMain.removeHandler(ch);
  }
  ipcMain.removeAllListeners(IPC_CHANNELS.setOverlayContentSize);
  ipcMain.removeAllListeners(IPC_CHANNELS.overlayReady);

  ipcMain.handle('provider:hosted', async (event, input) => {
    if (!assertTrusted(event) || deps.getMainWindow()?.webContents !== event.sender ||
        !input || typeof input !== 'object') return { error: 'Studio required.' };
    const client=clients.get(input.provider);
    if (!client) return {error:'Unsupported provider.'};
    if (input.action === 'showSaved' || input.action === 'copySaved') {
      if (input.provider !== 'nvidia' || !deps.getMainWindow()?.isFocused() ||
          event.senderFrame !== event.sender.mainFrame) return {error:'Focus Lark Studio and try again.'};
      try {
        const key=savedNvidiaKey();
        if (input.action === 'showSaved') return {savedValue:key};
        clipboard.writeText(key);
        return {copied:true};
      } catch {
        return {error:'Cannot access the saved NVIDIA key. Unlock your keychain and try again.'};
      }
    }
    if (input.action === 'mock') {
      const selected=defaultChoice(deps.controller.getSnapshot().app.settings);
      if (!selected || selected.provider!==input.provider || selected.model!==input.model)
        return {error:'Provider changed. Restart the mock to use the new selection.'};
      return client.handle({...input,action:'answer'},()=>{});
    }
    if (input.action === 'answer') {
      const { live } = deps.controller.getSnapshot();
      if (live.status !== 'active' || live.sessionId !== input.sessionId ||
          choice(live.config)?.provider !== input.provider || choice(live.config)?.model !== input.model ||
          live.streaming?.requestId !== input.id) return { error: 'Inactive session or model mismatch.' };
    }
    return client.handle(input, chunk => {
      if (!event.sender.isDestroyed()) event.sender.send('provider:delta',input.id,chunk);
    });
  });

  ipcMain.handle(IPC_CHANNELS.getSnapshot, (event) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    const state = deps.controller.getSnapshot();
    return deps.isOverlaySender?.(event.sender) ? overlaySnapshot(state) : state;
  });

  ipcMain.handle(IPC_CHANNELS.command, async (event, rawCmd: unknown) => {
    if (!assertTrusted(event)) {
      return { ok: false, revision: 0, error: 'Unauthorized IPC sender.' };
    }
    if (!rawCmd || typeof rawCmd !== 'object' || Array.isArray(rawCmd)) {
      return {
        ok: false,
        revision: deps.controller.getSnapshot().revision,
        error: 'Command must be a non-null object.',
      };
    }
    const ack = await deps.controller.handleCommand(rawCmd);
    if (ack.ok && ['settings:reset','data:wipeAll'].includes((rawCmd as {type:string}).type)) {
      const results = await Promise.all([...clients.values()].map(client=>client.handle({action:'remove'}, () => {})));
      for (const result of results)
      if ('error' in result && result.error) return { ...ack, ok:false, error:result.error };
    }
    return ack;
  });

  ipcMain.handle(IPC_CHANNELS.captureScreenshot, async (event, displayId?: unknown) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (deps.isOverlaySender?.(event.sender)) throw new Error('Screenshots require Studio.');
    if (displayId !== undefined && typeof displayId !== 'string') {
      throw new Error('displayId must be a string.');
    }
    return deps.captureScreenshot(displayId && displayId.trim() ? displayId.trim() : undefined);
  });

  ipcMain.handle(IPC_CHANNELS.testCaptureShield, async (event) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return deps.testCaptureShield();
  });

  ipcMain.handle(IPC_CHANNELS.listDisplays, async (event) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return deps.listDisplays();
  });

  ipcMain.handle(IPC_CHANNELS.savePdf, async (event, fileName: unknown, base64Pdf: unknown) => {
    if (!assertTrusted(event)) {
      return { saved: false, error: 'Unauthorized IPC sender.' };
    }
    if (typeof base64Pdf !== 'string' || !base64Pdf.trim()) {
      return { saved: false, error: 'PDF data must be a non-empty base64 string.' };
    }

    const stripped = base64Pdf
      .replace(/^data:application\/pdf;base64,/i, '')
      .replace(/\s+/g, '');
    if (!stripped) {
      return { saved: false, error: 'PDF payload is empty or invalid base64.' };
    }
    const maxEncodedLen = Math.ceil((MAX_PDF_BYTES * 4) / 3) + 64;
    if (stripped.length > maxEncodedLen) {
      return { saved: false, error: 'PDF exceeds maximum allowed size of 50 MB.' };
    }
    if (stripped.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) {
      return { saved: false, error: 'PDF payload is not valid base64.' };
    }

    const buffer = Buffer.from(stripped, 'base64');
    if (buffer.byteLength === 0) {
      return { saved: false, error: 'PDF payload is empty or invalid base64.' };
    }
    if (buffer.byteLength > MAX_PDF_BYTES) {
      return { saved: false, error: 'PDF exceeds maximum allowed size of 50 MB.' };
    }

    const safeName = sanitizeDialogFilename(fileName, 'lark-copilot-report.pdf', '.pdf');
    const targetWin = getDialogParent(deps.getMainWindow);
    const options: Electron.SaveDialogOptions = {
      defaultPath: safeName,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    };

    try {
      const result = targetWin
        ? await dialog.showSaveDialog(targetWin, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      await writeFileAtomic(result.filePath, buffer);
      return { saved: true, filePath: result.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.saveJson, async (event, fileName: unknown, jsonContent: unknown) => {
    if (!assertTrusted(event)) {
      return { saved: false, error: 'Unauthorized IPC sender.' };
    }
    if (typeof jsonContent !== 'string') {
      return { saved: false, error: 'JSON content must be a string.' };
    }
    if (Buffer.byteLength(jsonContent, 'utf-8') > MAX_JSON_BYTES) {
      return { saved: false, error: 'JSON content exceeds maximum allowed size of 25 MB.' };
    }

    const safeName = sanitizeDialogFilename(fileName, 'lark-copilot-sessions.json', '.json');
    const targetWin = getDialogParent(deps.getMainWindow);
    const options: Electron.SaveDialogOptions = {
      defaultPath: safeName,
      filters: [{ name: 'JSON File', extensions: ['json'] }],
    };

    try {
      const result = targetWin
        ? await dialog.showSaveDialog(targetWin, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      await writeFileAtomic(result.filePath, jsonContent, 'utf-8');
      return { saved: true, filePath: result.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.openJson, async (event) => {
    if (!assertTrusted(event)) {
      return { opened: false, error: 'Unauthorized IPC sender.' };
    }
    const targetWin = getDialogParent(deps.getMainWindow);
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'JSON File', extensions: ['json'] }],
    };

    try {
      const result = targetWin
        ? await dialog.showOpenDialog(targetWin, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) {
        return { opened: false };
      }

      const filePath = result.filePaths[0];
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) {
        return { opened: false, error: 'Selected path is not a regular file.' };
      }
      if (stat.size > MAX_JSON_BYTES) {
        return { opened: false, error: 'JSON file exceeds maximum allowed size of 25 MB.' };
      }

      const content = await fs.promises.readFile(filePath, 'utf-8');
      return { opened: true, content, filePath };
    } catch (err) {
      return { opened: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.openExternal, async (event, rawUrl: unknown) => {
    if (!assertTrusted(event)) {
      return { opened: false, error: 'Unauthorized IPC sender.' };
    }
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { opened: false, error: 'URL must be a non-empty string.' };
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return { opened: false, error: 'Invalid URL.' };
    }

    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return {
        opened: false,
        error: `Blocked external URL protocol: ${parsed.protocol}`,
      };
    }

    try {
      await shell.openExternal(parsed.toString());
      return { opened: true };
    } catch (err) {
      return { opened: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.getSystemPermissions, async (event) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    return deps.getPermissions();
  });

  ipcMain.handle(IPC_CHANNELS.openPermissionSettings, async (event, kind: unknown) => {
    if (!assertTrusted(event)) {
      throw new Error('Unauthorized IPC sender.');
    }
    if (kind !== 'microphone' && kind !== 'screen') {
      throw new Error('Permission kind must be "microphone" or "screen".');
    }
    await deps.openPermissionSettings(kind);
  });

  ipcMain.handle(IPC_CHANNELS.windowMinimize, (event) => {
    if (!assertTrusted(event)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed() && win.isMinimizable()) {
      win.minimize();
    }
  });

  ipcMain.handle(IPC_CHANNELS.windowMaximize, (event) => {
    if (!assertTrusted(event)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || !win.isMaximizable()) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle(IPC_CHANNELS.windowClose, (event) => {
    if (!assertTrusted(event)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    if (deps.closeWindow) {
      deps.closeWindow(win);
      return;
    }
    win.close();
  });

  ipcMain.handle(IPC_CHANNELS.zoomSet, (event, rawFactor: unknown) => {
    if (!assertTrusted(event)) return;
    if (typeof rawFactor !== 'number' || !Number.isFinite(rawFactor)) return;
    const factor = clamp(rawFactor, 0.7, 1.5);
    if (!event.sender.isDestroyed()) {
      event.sender.setZoomFactor(factor);
    }
  });

  const handleSetOverlayContentSize = (
    event: IpcMainEvent,
    rawWidth: unknown,
    rawHeight: unknown
  ): void => {
    if (!assertTrusted(event)) return;
    if (deps.isOverlaySender && !deps.isOverlaySender(event.sender)) return;
    if (
      typeof rawWidth !== 'number' ||
      !Number.isFinite(rawWidth) ||
      typeof rawHeight !== 'number' ||
      !Number.isFinite(rawHeight)
    ) {
      return;
    }
    const width = clamp(Math.round(rawWidth), 140, 1400);
    const height = clamp(Math.round(rawHeight), 36, 1000);
    deps.setOverlayContentSize(width, height);
  };

  const handleOverlayReady = (event: IpcMainEvent): void => {
    if (!assertTrusted(event)) return;
    if (!event.sender.isDestroyed()) {
      if (!deps.isOverlaySender?.(event.sender)) return;
      event.sender.send(IPC_CHANNELS.snapshotEvent, overlaySnapshot(deps.controller.getSnapshot()));
    }
    deps.onOverlayReady?.(event.sender);
  };

  ipcMain.on(IPC_CHANNELS.setOverlayContentSize, handleSetOverlayContentSize);
  ipcMain.on(IPC_CHANNELS.overlayReady, handleOverlayReady);

  return () => {
    for (const client of clients.values()) client.cancelAll();
    for (const ch of invokeChannels) {
      ipcMain.removeHandler(ch);
    }
    ipcMain.removeListener(IPC_CHANNELS.setOverlayContentSize, handleSetOverlayContentSize);
    ipcMain.removeListener(IPC_CHANNELS.overlayReady, handleOverlayReady);
  };
}
