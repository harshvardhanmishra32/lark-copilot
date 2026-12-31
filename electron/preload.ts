import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  AudioLevels,
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  DisplayDescriptor,
  LiveActionEvent,
  ScreenshotResult,
  ShieldTestResult,
} from './contracts';

// Inlined so sandboxed preload never calls require('./contracts') at runtime.
const IPC_CHANNELS = {
  getSnapshot: 'runtime:get-snapshot',
  command: 'runtime:command',
  snapshotEvent: 'runtime:snapshot',
  audioLevels: 'runtime:audio-levels',
  liveActionEvent: 'runtime:live-action',
  captureScreenshot: 'desktop:capture-screenshot',
  testCaptureShield: 'desktop:test-capture-shield',
  listDisplays: 'desktop:list-displays',
  savePdf: 'dialog:save-pdf',
  saveJson: 'dialog:save-json',
  openJson: 'dialog:open-json',
  openExternal: 'shell:open-external',
  getSystemPermissions: 'desktop:get-permissions',
  openPermissionSettings: 'desktop:open-permission-settings',
  windowMinimize: 'window:minimize',
  windowMaximize: 'window:maximize',
  windowClose: 'window:close',
  zoomSet: 'window:set-zoom',
  setOverlayContentSize: 'overlay:set-content-size',
  overlayReady: 'overlay:ready',
} as const;

const bridge = {
  isDesktop: true as const,
  platform: process.platform,

  hosted: (input: Record<string,string>) => {
    if ((input.action==='showSaved' || input.action==='copySaved') && !navigator.userActivation.isActive)
      return Promise.resolve({error:'Click Show or Copy in Settings.'});
    return ipcRenderer.invoke('provider:hosted', input);
  },
  onProviderChunk: (id: string, cb: (text: string) => void) => {
    const listener = (_: IpcRendererEvent, owner: string, chunk: string) => {
      if (owner === id) cb(chunk);
    };
    ipcRenderer.on('provider:delta', listener);
    return () => { ipcRenderer.removeListener('provider:delta', listener); };
  },
  getSnapshot: (): Promise<AuthoritativeRuntimeSnapshot> =>
    ipcRenderer.invoke(IPC_CHANNELS.getSnapshot),

  sendCommand: (command: unknown): Promise<CommandAck> =>
    ipcRenderer.invoke(IPC_CHANNELS.command, command),

  onAudioLevels: (cb: (levels: AudioLevels) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, levels: AudioLevels) => cb(levels);
    ipcRenderer.on(IPC_CHANNELS.audioLevels, listener);
    return () => { ipcRenderer.removeListener(IPC_CHANNELS.audioLevels, listener); };
  },

  onSnapshot: (cb: (snapshot: AuthoritativeRuntimeSnapshot) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, snapshot: AuthoritativeRuntimeSnapshot) => {
      cb(snapshot);
    };
    ipcRenderer.on(IPC_CHANNELS.snapshotEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.snapshotEvent, listener);
    };
  },

  onLiveAction: (cb: (event: LiveActionEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: LiveActionEvent) => {
      cb(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.liveActionEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.liveActionEvent, listener);
    };
  },

  captureScreenshot: (displayId?: string): Promise<ScreenshotResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.captureScreenshot, displayId),

  testCaptureShield: (): Promise<ShieldTestResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.testCaptureShield),

  listDisplays: (): Promise<DisplayDescriptor[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.listDisplays),

  getPermissions: (): Promise<{
    microphone: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
    screen: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
    platform: string;
  }> => ipcRenderer.invoke(IPC_CHANNELS.getSystemPermissions),

  openPermissionSettings: (kind: 'microphone' | 'screen'): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.openPermissionSettings, kind),

  setOverlayContentSize: (width: number, height: number): void => {
    ipcRenderer.send(IPC_CHANNELS.setOverlayContentSize, width, height);
  },

  notifyOverlayReady: (): void => {
    ipcRenderer.send(IPC_CHANNELS.overlayReady);
  },

  savePdfFile: (
    fileName: string,
    base64Pdf: string
  ): Promise<{ saved: boolean; filePath?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.savePdf, fileName, base64Pdf),

  saveJsonFile: (
    fileName: string,
    jsonContent: string
  ): Promise<{ saved: boolean; filePath?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.saveJson, fileName, jsonContent),

  openJsonFile: (): Promise<{
    opened: boolean;
    content?: string;
    filePath?: string;
    error?: string;
  }> => ipcRenderer.invoke(IPC_CHANNELS.openJson),

  openExternal: (url: string): Promise<{ opened: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),

  minimizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowMinimize),
  maximizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowMaximize),
  closeWindow: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowClose),
  setZoomFactor: (factor: number): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.zoomSet, factor),
};

contextBridge.exposeInMainWorld('larkDesktop', bridge);
