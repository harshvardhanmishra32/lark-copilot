import { migrateStateSnapshot } from './migrations';
import type { AppStateSnapshot } from './types';

const STORAGE_KEY = 'lark_copilot_state_v2';
const LEGACY_STORAGE_KEY = 'lark_copilot_state_v1';

const sessionOnlyCredentials = {
  geminiApiKey: '', apiKeyStatus: 'unverified',
  apiKeyLastError: undefined, apiKeyLastVerifiedAt: undefined,
};

export function normalizeState(raw?: unknown): AppStateSnapshot {
  return migrateStateSnapshot(raw);
}

export function loadBrowserState(): AppStateSnapshot {
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return normalizeState();
    const state = normalizeState(JSON.parse(raw));
    // Keep older profiles intact while scrubbing previously persisted secrets.
    for (const key of [STORAGE_KEY, LEGACY_STORAGE_KEY]) {
      try {
        const data = JSON.parse(window.localStorage.getItem(key) ?? 'null');
        if (data?.settings?.geminiApiKey) {
          data.settings = { ...data.settings, ...sessionOnlyCredentials };
          window.localStorage.setItem(key, JSON.stringify(data));
        }
      } catch {
        // An unreadable backup or read-only storage must not reset the loaded state.
      }
    }
    return state;
  } catch {
    return normalizeState();
  }
}

export function persistBrowserState(state: AppStateSnapshot): { ok: boolean; error?: string } {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...state,
      settings: { ...state.settings, ...sessionOnlyCredentials },
    }));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to save to browser storage.',
    };
  }
}

export function createId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
