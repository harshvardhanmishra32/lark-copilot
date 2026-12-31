import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { trustedRenderer, rendererPermission } from '../electron/rendererPolicy';
import { registerIpcRouter, type IpcRouterDeps } from '../electron/ipcRouter';
import { IPC_CHANNELS } from '../electron/contracts';

const { handlers, saveDialog } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(), saveDialog: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: handlers.set.bind(handlers), on: handlers.set.bind(handlers),
    removeListener: handlers.delete.bind(handlers), removeHandler: handlers.delete.bind(handlers),
    removeAllListeners: handlers.delete.bind(handlers),
  },
  dialog: { showSaveDialog: saveDialog },
}));

it('only accepts the exact renderer entry and its overlay query', () => {
  const root = join(tmpdir(), 'Lark dist');
  expect(trustedRenderer(pathToFileURL(join(root, 'index.html')).href + '?window=overlay', root, null)).toBe(true);
  expect(trustedRenderer(pathToFileURL(join(root, 'asset.js')).href, root, null)).toBe(false);
  expect(trustedRenderer('http://localhost:5173/', root, null)).toBe(false);
  expect(trustedRenderer('http://localhost:5173/?window=overlay', root, 'http://localhost:5173')).toBe(true);
});

it('grants audio and display only in Studio and never requests camera or clipboard read', () => {
  expect(rendererPermission('media', true, ['audio'])).toBe(true);
  expect(rendererPermission('display-capture', true, [])).toBe(true);
  expect(rendererPermission('media', false, ['audio'])).toBe(false);
  expect(rendererPermission('display-capture', false, [])).toBe(false);
  expect(rendererPermission('media', true, ['audio', 'video'])).toBe(false);
  expect(rendererPermission('clipboard-read', true, [])).toBe(false);
  expect(rendererPermission('clipboard-sanitized-write', false, [])).toBe(true);
});

it('checks the frame, limits both overlay snapshot paths, and exports private files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lark-exports-'));
  const frame = {url: pathToFileURL(join(root,'index.html')).href};
  const sender = { mainFrame: frame, isDestroyed: () => false, send: vi.fn() };
  const event = {senderFrame: frame, sender};
  const snapshot = {
    app: {settings: {geminiApiKey:'fixture'}, sessions:['history'], documents:['resume']},
    live: {sessionId:'a'}, dataFilePath:'private',
  };
  const dispose = registerIpcRouter({
    controller: {getSnapshot: () => snapshot}, distDir: root, isValidSender: () => true,
    isOverlaySender: (wc: unknown) => wc === event.sender, getMainWindow: () => null,
  } as unknown as IpcRouterDeps);
  try {
    const get = handlers.get(IPC_CHANNELS.getSnapshot)!;
    expect(() => get({...event, senderFrame:{...frame}})).toThrow(/Unauthorized/);
    const limited = get(event);
    expect(limited).toMatchObject({app:{settings:{geminiApiKey:''},sessions:[],documents:[]},live:snapshot.live,dataFilePath:''});
    handlers.get(IPC_CHANNELS.overlayReady)!(event);
    expect(sender.send).toHaveBeenCalledWith(IPC_CHANNELS.snapshotEvent,limited);
    const studio = {...event,sender:{...sender}};
    expect(get(studio)).toEqual(snapshot);
    const filePath = join(root,'report.json');
    saveDialog.mockResolvedValue({filePath,canceled:false});
    const result = await handlers.get(IPC_CHANNELS.saveJson)!(studio,'report.json','{}');
    expect(result).toMatchObject({saved:true});
    expect(readFileSync(filePath,'utf8')).toEqual('{}');
    if (process.platform !== 'win32') expect(statSync(filePath).mode & 0o777).toBe(0o600);
  } finally {
    dispose();
    rmSync(root,{recursive:true,force:true});
  }
  expect(handlers.size).toBe(0);
});
