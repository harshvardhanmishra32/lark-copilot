import type {
  AuthoritativeRuntimeSnapshot,
  CommandAck,
  LiveActionEvent,
  ScreenshotResult,
  SessionCommand,
  ShieldTestResult,
} from './types';

export interface AudioLevels {
  revision: number;
  systemLevel: number;
  micLevel: number;
}

export const IPC_CHANNELS = {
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

export interface PermissionStatusReport {
  microphone: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  screen: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  platform: string;
}

export interface DesktopBridge {
  hosted: (input: Record<string,string>) => Promise<{error?: string; models?: string[]; configured?: boolean; savedValue?: string; copied?: boolean; text?: string}>;
  onProviderChunk: (id: string, cb: (chunk:string)=>void) => () => void;
  isDesktop: true;
  platform: string;
  getSnapshot: () => Promise<AuthoritativeRuntimeSnapshot>;
  sendCommand: (command: SessionCommand) => Promise<CommandAck>;
  onAudioLevels: (cb: (levels: AudioLevels) => void) => () => void;
  onSnapshot: (cb: (snapshot: AuthoritativeRuntimeSnapshot) => void) => () => void;
  onLiveAction: (cb: (event: LiveActionEvent) => void) => () => void;
  captureScreenshot: (displayId?: string) => Promise<ScreenshotResult>;
  testCaptureShield: () => Promise<ShieldTestResult>;
  listDisplays: () => Promise<AuthoritativeRuntimeSnapshot['displays']>;
  getPermissions: () => Promise<PermissionStatusReport>;
  openPermissionSettings: (kind: 'microphone' | 'screen') => Promise<void>;
  setOverlayContentSize: (width: number, height: number) => void;
  notifyOverlayReady: () => void;
  savePdfFile: (fileName: string, base64Pdf: string) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  saveJsonFile: (fileName: string, jsonContent: string) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  openJsonFile: () => Promise<{ opened: boolean; content?: string; filePath?: string; error?: string }>;
  openExternal: (url: string) => Promise<{ opened: boolean; error?: string }>;
  minimizeWindow: () => Promise<void>;
  maximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  setZoomFactor: (factor: number) => Promise<void>;
}

declare global {
  interface Window {
    larkDesktop?: DesktopBridge;
  }
}
