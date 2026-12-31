import { afterEach, expect, it, vi } from 'vitest';
import { loadBrowserState, persistBrowserState } from '../src/shared/storage';

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['v1','v2'])('keeps a migrated %s credential only for this session', version => {
  const data = new Map([['lark_copilot_state_' + version, JSON.stringify({
    settings: { geminiApiKey: 'fixture-only', apiKeyStatus: 'verified', theme: 'dark' }
  })]]);
  vi.stubGlobal('window', { localStorage: {
    getItem: (k:string) => data.get(k) ?? null,
    setItem: (k:string,v:string) => data.set(k,v),
    removeItem: (k:string) => data.delete(k),
  } });
  const state = loadBrowserState();
  expect(state.settings.geminiApiKey).toBe('fixture-only');
  expect([...data.values()].join()).not.toContain('fixture-only');
  expect(persistBrowserState(state).ok).toBe(true);
  expect(loadBrowserState().settings).toMatchObject({
    theme: 'dark', geminiApiKey: '', apiKeyStatus: 'unverified'
  });
});
