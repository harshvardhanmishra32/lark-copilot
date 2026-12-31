import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthoritativeRuntimeSnapshot } from './contracts';

export function trustedRenderer(url: string, dist: string, devOrigin: string | null): boolean {
  try {
    const parsed = new URL(url);
    if (devOrigin) {
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.origin === devOrigin && (parsed.pathname === '/' || parsed.pathname === '/index.html');
    }
    return parsed.protocol === 'file:' &&
      path.relative(path.resolve(dist, 'index.html'), fileURLToPath(parsed)) === '';
  } catch {
    return false;
  }
}

export function overlaySnapshot(snapshot: AuthoritativeRuntimeSnapshot): AuthoritativeRuntimeSnapshot {
  return {
    ...snapshot,
    dataFilePath: '',
    app: {
      ...snapshot.app,
      sessions: [],
      documents: [],
      settings: { ...snapshot.app.settings, geminiApiKey: '' },
    },
  };
}

// Only Studio acquires audio. Overlay controls send commands to Studio.
export function rendererPermission(permission: string, studio: boolean, media: string[]): boolean {
  if (permission === 'clipboard-sanitized-write') return true;
  if (!studio) return false;
  return permission === 'display-capture' ||
    (permission === 'media' && media.length > 0 && media.every(type => type === 'audio'));
}
