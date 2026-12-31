import { ProviderSettings } from '../components/ProviderSettings';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Keyboard,
  Layers,
  Loader2,
  Mic,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Keycap } from '../components/Keycap';
import {
  findShortcutConflicts,
  formatAcceleratorForDisplay,
  keyboardEventToAccelerator,
} from '../hooks/useShortcuts';
import { testApiKey } from '../services/geminiService';
import type { PermissionStatusReport } from '../shared/ipc';
import { GEMINI_MODELS } from '../shared/models';
import {
  DEFAULT_SHORTCUTS,
  SUPPORTED_LANGUAGES,
  type AnswerMode,
  type AppSettings,
  type AuthoritativeRuntimeSnapshot,
  type CommandAck,
  type SessionCommand,
  type ShieldTestResult,
  type ShortcutId,
  type SpeechEngineMode,
  type ThemeMode,
} from '../shared/types';

export interface SettingsViewProps {
  snapshot: AuthoritativeRuntimeSnapshot;
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>;
  isDesktop: boolean;
  onNotify: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

type SettingsTab = 'general' | 'ai' | 'audio' | 'overlay' | 'shortcuts' | 'privacy' | 'about';

const TABS: Array<{ id: SettingsTab; label: string; icon: typeof Sliders }> = [
  { id: 'general', label: 'General', icon: Sliders },
  { id: 'ai', label: 'AI', icon: Cpu },
  { id: 'audio', label: 'Audio', icon: Mic },
  { id: 'overlay', label: 'Overlay', icon: Layers },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard },
  { id: 'privacy', label: 'Privacy & storage', icon: Shield },
  { id: 'about', label: 'About', icon: Info },
];

const ANSWER_MODES: Array<{ value: AnswerMode; label: string }> = [
  { value: 'short', label: 'Short' },
  { value: 'bullets', label: 'Bullets' },
  { value: 'detailed', label: 'Detailed' },
  { value: 'coding', label: 'Coding' },
];

const SPEECH_ENGINES: Array<{ value: SpeechEngineMode; label: string; description: string }> = [
  {
    value: 'gemini-live',
    label: 'Gemini Live',
    description: 'Streams audio to Google and falls back to Gemini chunked transcription.',
  },
  {
    value: 'hybrid',
    label: 'Hybrid',
    description: 'Allows Gemini Live, Web Speech for the microphone and Gemini chunked fallback.',
  },
  {
    value: 'web-speech',
    label: 'Web Speech',
    description: 'Browser/OS speech recognition for microphone input only.',
  },
  {
    value: 'gemini-chunked',
    label: 'Gemini chunked',
    description: 'Sends short audio chunks to Gemini Transcribe for high accuracy.',
  },
];

function ToggleRow({
  id,
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-[13px] font-medium text-[var(--ink)]">
          {label}
        </label>
        {description && (
          <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
            {description}
          </p>
        )}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 ${
          checked
            ? 'border-[var(--accent)] bg-[var(--accent)]'
            : 'border-[var(--border)] bg-[var(--surface-raised)]'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform ${
            checked ? 'translate-x-[18px] bg-[var(--accent-ink)]' : 'translate-x-[2px] bg-[var(--ink-secondary)]'
          }`}
        />
      </button>
    </div>
  );
}

function DebouncedRange({
  id,
  label,
  min,
  max,
  step,
  value,
  disabled,
  hint,
  onCommit,
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  hint?: string;
  onCommit: (next: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const timerRef = useRef<number | null>(null);
  const latestDraftRef = useRef(value);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(value);
      latestDraftRef.current = value;
    }
  }, [value]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const flush = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dirtyRef.current) {
      dirtyRef.current = false;
      onCommit(latestDraftRef.current);
    }
  };

  return (
    <div className={disabled ? 'opacity-60' : ''}>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={id} className="text-[13px] font-medium text-[var(--ink)]">
          {label}
        </label>
        <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
          {Math.round(draft * 100)}%
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(e) => {
          const next = Number(e.target.value);
          setDraft(next);
          latestDraftRef.current = next;
          dirtyRef.current = true;
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            dirtyRef.current = false;
            onCommit(latestDraftRef.current);
          }, 120);
        }}
        onPointerUp={flush}
        onKeyUp={flush}
        onBlur={flush}
        className="w-full cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
      />
      {hint && <p className="mt-1 text-[12px] text-[var(--ink-muted)]">{hint}</p>}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="border-b border-[var(--border)] pb-6 last:border-b-0 last:pb-0">
      <div className="mb-3">
        <h2 className="text-[14px] font-semibold text-[var(--ink)]">{title}</h2>
        {description && (
          <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

function permissionBadge(status: PermissionStatusReport['microphone']) {
  switch (status) {
    case 'granted':
      return { label: 'Granted', className: 'text-[var(--ok)]' };
    case 'denied':
    case 'restricted':
      return { label: status === 'denied' ? 'Denied' : 'Restricted', className: 'text-[var(--err)]' };
    case 'not-determined':
      return { label: 'Not requested', className: 'text-[var(--warn)]' };
    default:
      return { label: 'Unknown', className: 'text-[var(--ink-muted)]' };
  }
}

export function SettingsView({ snapshot, sendCommand, isDesktop, onNotify }: SettingsViewProps) {
  const settings = snapshot.app.settings;
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');

  // AI tab local drafts
  const [apiKeyDraft, setApiKeyDraft] = useState(settings.geminiApiKey);
  const [showKey, setShowKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [testLatencyMs, setTestLatencyMs] = useState<number | null>(null);
  const [instructionsDraft, setInstructionsDraft] = useState(settings.customInstructions);

  // Audio tab
  const [micDevices, setMicDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [permissions, setPermissions] = useState<PermissionStatusReport | null>(null);
  const [loadingPerms, setLoadingPerms] = useState(false);

  // Shortcuts tab
  const [rebindingId, setRebindingId] = useState<ShortcutId | null>(null);

  // Privacy tab
  const [testingShield, setTestingShield] = useState(false);
  const [shieldResult, setShieldResult] = useState<ShieldTestResult | null>(null);
  const [exportWarnOpen, setExportWarnOpen] = useState(false);
  const [resetSettingsConfirmOpen, setResetSettingsConfirmOpen] = useState(false);
  const [wipeAllConfirmOpen, setWipeAllConfirmOpen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const testConnectionBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setApiKeyDraft(settings.geminiApiKey);
  }, [settings.geminiApiKey]);

  useEffect(() => {
    setInstructionsDraft(settings.customInstructions);
  }, [settings.customInstructions]);

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>, successMsg?: string) => {
      const ack = await sendCommand({ type: 'settings:update', patch });
      if (ack.ok) {
        if (successMsg) onNotify(successMsg, 'ok');
      } else {
        onNotify(ack.error || 'Failed to update setting', 'err');
      }
      return ack;
    },
    [sendCommand, onNotify]
  );

  const loadDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${idx + 1}`,
        }));
      setMicDevices(audioInputs);
    } catch {
      // Ignore permission restrictions while listing devices
    }
  }, []);

  const loadPermissions = useCallback(async () => {
    if (!isDesktop || !window.larkDesktop?.getPermissions) return;
    setLoadingPerms(true);
    try {
      const report = await window.larkDesktop.getPermissions();
      setPermissions(report);
    } catch {
      // Ignore errors
    } finally {
      setLoadingPerms(false);
    }
  }, [isDesktop]);

  useEffect(() => {
    if (activeTab === 'audio') {
      void loadDevices();
      void loadPermissions();
    }
  }, [activeTab, loadDevices, loadPermissions]);

  // Capture-phase shortcut rebinding so useShortcuts does not fire
  useEffect(() => {
    if (!rebindingId) return;

    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRebindingId(null);
        return;
      }

      const accelerator = keyboardEventToAccelerator(e);
      if (!accelerator) return;

      const nextShortcuts = settings.shortcuts.map((s) =>
        s.id === rebindingId ? { ...s, accelerator } : s
      );
      setRebindingId(null);
      if (findShortcutConflicts(nextShortcuts).some(c => c.ids.includes(rebindingId))) {
        onNotify('Shortcut already in use. Choose another combination.', 'err');
        return;
      }
      // A successful settings write does not imply successful OS registration.
      void updateSettings({ shortcuts: nextShortcuts }).then(async ack => {
        if (!ack.ok) return;
        const binding = nextShortcuts.find(s => s.id === rebindingId);
        if (binding?.enabled && binding.scope === 'global' && isDesktop) {
          const current = await window.larkDesktop?.getSnapshot();
          if (!current || current.app.settings.shortcuts.find(s => s.id === rebindingId)?.accelerator !== accelerator) return;
          if (!current.shortcuts.registered[rebindingId]) {
            onNotify(current.shortcuts.failed[rebindingId] || 'Shortcut unavailable. Choose another combination.', 'err');
            return;
          }
        }
        onNotify('Shortcut updated', 'ok');
      }).catch(() => onNotify('Could not verify the shortcut. Check its registration status.', 'warn'));
    };

    window.addEventListener('keydown', onCaptureKey, true);
    return () => window.removeEventListener('keydown', onCaptureKey, true);
  }, [rebindingId, settings.shortcuts, updateSettings, onNotify, isDesktop]);

  const conflicts = useMemo(() => findShortcutConflicts(settings.shortcuts), [settings.shortcuts]);
  const conflictingIds = useMemo(() => {
    const set = new Set<ShortcutId>();
    for (const c of conflicts) {
      for (const id of c.ids) set.add(id);
    }
    return set;
  }, [conflicts]);

  const probeId = useRef(0);
  useEffect(() => () => { probeId.current++; }, []);
  const resetProbe = () => {
    probeId.current++;
    setTestingKey(false);
    setTestLatencyMs(null);
  };

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyDraft.trim();
    const changed = trimmed !== settings.geminiApiKey;
    await updateSettings(
      {
        geminiApiKey: trimmed,
        ...(changed
          ? {
              apiKeyStatus: 'unverified',
              apiKeyLastError: undefined,
            }
          : {}),
      },
      snapshot.safeStorageAvailable ? 'API key saved' : 'API key updated for this session'
    );
  };

  const handleTestConnection = async (explicitKey?: string) => {
    const key = (explicitKey ?? apiKeyDraft).trim();
    if (!key) {
      onNotify('Enter a Gemini API key first', 'warn');
      return;
    }

    const id = ++probeId.current;
    setTestingKey(true);
    setTestLatencyMs(null);
    try {
      const saved = await updateSettings({
        geminiApiKey: key,
        apiKeyStatus: 'unverified',
        apiKeyLastError: undefined,
        apiKeyLastVerifiedAt: undefined,
      });
      if (!saved.ok || id !== probeId.current) return;
      const result = await testApiKey(key, settings.selectedModel);
      if (id !== probeId.current) return;
      const ack = await updateSettings({
        apiKeyStatus: result.ok ? 'verified' : result.errorKind === 'invalid-key' ? 'invalid' : 'unverified',
        apiKeyLastVerifiedAt: result.ok ? Date.now() : undefined,
        apiKeyLastError: result.ok ? undefined : result.error || 'Connection failed',
      });
      if (!ack.ok || id !== probeId.current) return;
      setTestLatencyMs(result.latencyMs);
      if (result.ok) onNotify(`Connected in ${result.latencyMs} ms`, 'ok');
      else onNotify(result.error || 'Connection failed', 'err');
    } finally {
      if (id === probeId.current) setTestingKey(false);
    }
  };

  const handleTestCaptureShield = async () => {
    if (!isDesktop || !window.larkDesktop?.testCaptureShield) {
      onNotify('Capture shield test requires the desktop app', 'warn');
      return;
    }
    setTestingShield(true);
    try {
      const res = await window.larkDesktop.testCaptureShield();
      setShieldResult(res);
      onNotify('Capture shield test complete', 'ok');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Capture shield test failed', 'err');
    } finally {
      setTestingShield(false);
    }
  };

  const performExportAllData = async () => {
    setExportWarnOpen(false);
    const payload = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        schemaVersion: snapshot.app.schemaVersion,
        documents: snapshot.app.documents,
        sessions: snapshot.app.sessions,
      },
      null,
      2
    );
    const fileName = `lark-copilot-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (window.larkDesktop?.saveJsonFile) {
      const res = await window.larkDesktop.saveJsonFile(fileName, payload);
      if (res.saved) onNotify('Backup exported', 'ok');
      else if (res.error) onNotify(res.error, 'err');
    } else {
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify('Backup exported', 'ok');
    }
  };

  const handleResetSettings = async () => {
    setResetSettingsConfirmOpen(false);
    const ack = await sendCommand({ type: 'settings:reset' });
    if (ack.ok) {
      onNotify('Settings reset to defaults (sessions & documents preserved)', 'ok');
    } else {
      onNotify(ack.error || 'Failed to reset settings', 'err');
    }
  };

  const handleWipeAllData = async () => {
    setWipeAllConfirmOpen(false);
    const ack = await sendCommand({ type: 'data:wipeAll' } as SessionCommand);
    if (ack.ok) {
      onNotify('All local data deleted', 'ok');
    } else {
      onNotify(ack.error || 'Failed to delete local data', 'err');
    }
  };

  const handleCopyDataPath = async () => {
    try {
      await navigator.clipboard.writeText(snapshot.dataFilePath || '');
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1500);
    } catch {
      onNotify('Unable to copy path', 'warn');
    }
  };

  const hasSensitiveData = snapshot.app.sessions.some(
    (s) => s.transcript.length > 0 || s.qaList.some((qa) => Boolean(qa.imagePreview))
  );

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* Category Sidebar */}
      <nav
        aria-label="Settings categories"
        className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)] px-3 py-3 md:w-56 md:flex-col md:border-b-0 md:border-r md:px-3 md:py-5"
      >
        <div className="mb-2 hidden px-3 text-[12px] font-medium text-[var(--ink-muted)] md:block">
          Settings
        </div>
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setRebindingId(null);
                if (tab.id !== 'ai') {
                  resetProbe();
                  setShowKey(false);
                }
                setActiveTab(tab.id);
              }}
              className={`flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-[var(--surface-raised)] text-[var(--ink)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)]/60 hover:text-[var(--ink)]'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.6} />
              <span className="whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-8">
        <div className="mx-auto max-w-2xl space-y-6">
          {/* 1. GENERAL */}
          {activeTab === 'general' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  General
                </h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Appearance, startup behavior, and default session language settings.
                </p>
              </div>

              <Section title="Appearance">
                <div className="grid grid-cols-3 gap-2">
                  {(['system', 'dark', 'light'] as ThemeMode[]).map((mode) => {
                    const selected = settings.theme === mode;
                    const label = mode === 'system' ? 'System' : mode === 'dark' ? 'Dark' : 'Light';
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => void updateSettings({ theme: mode })}
                        className={`rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors ${
                          selected
                            ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-start-minimized"
                    label="Start minimized"
                    description={
                      isDesktop
                        ? 'Launch quietly to the menu bar or system tray.'
                        : 'Desktop app only — not available in browser preview.'
                    }
                    checked={settings.startMinimized}
                    disabled={!isDesktop}
                    onChange={(v) => void updateSettings({ startMinimized: v })}
                  />
                </div>
              </Section>

              <Section title="Languages">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="set-interview-lang" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                      Interview language
                    </label>
                    <select
                      id="set-interview-lang"
                      value={settings.interviewLanguage}
                      onChange={(e) => void updateSettings({ interviewLanguage: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="set-answer-lang" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                      Answer language
                    </label>
                    <select
                      id="set-answer-lang"
                      value={settings.answerLanguage}
                      onChange={(e) => void updateSettings({ answerLanguage: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="mt-3">
                  <ToggleRow
                    id="set-simple-lang"
                    label="Simple language"
                    description="Prefer clear everyday phrasing over dense jargon."
                    checked={settings.simpleLanguage}
                    onChange={(v) => void updateSettings({ simpleLanguage: v })}
                  />
                </div>
              </Section>

              <Section title="Default answer mode">
                <div className="flex flex-wrap gap-2">
                  {ANSWER_MODES.map((m) => {
                    const selected = settings.answerMode === m.value;
                    return (
                      <button
                        key={m.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => void updateSettings({ answerMode: m.value })}
                        className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                          selected
                            ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </Section>
            </>
          )}

          {/* 2. AI */}
          {activeTab === 'ai' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">Providers / API Keys and Models</h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Choose where live questions go and manage credentials on this device.
                </p>
              </div>

              <Section title="Live answers">
                <ProviderSettings settings={settings} save={updateSettings} secure={snapshot.safeStorageAvailable} />
              </Section>
              <Section
                title={settings.defaultExternalAnswer || settings.defaultNvidiaModel ? 'Optional Gemini key for transcription' : 'Gemini API key'}
                description={
                  snapshot.safeStorageAvailable
                    ? 'Encrypted on disk with your OS keychain via Electron safeStorage.'
                    : 'Session only — keychain unavailable.'
                }
              >
                <div className="space-y-3">
                  <div>
                    <label htmlFor="set-gemini-key" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                      API key
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          id="set-gemini-key"
                          type={showKey ? 'text' : 'password'}
                          value={apiKeyDraft}
                          onChange={(e) => { resetProbe(); setApiKeyDraft(e.target.value); }}
                          onBlur={(e) => {
                            if (e.relatedTarget === testConnectionBtnRef.current) return;
                            if (apiKeyDraft.trim() !== settings.geminiApiKey) {
                              void handleSaveApiKey();
                            }
                          }}
                          placeholder="AIza..."
                          autoComplete="off"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-2 pl-3 pr-10 font-mono text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          aria-label={showKey ? 'Hide API key' : 'Show API key'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink)]"
                        >
                          {showKey ? (
                            <EyeOff className="h-4 w-4" strokeWidth={1.6} />
                          ) : (
                            <Eye className="h-4 w-4" strokeWidth={1.6} />
                          )}
                        </button>
                      </div>

                      <button
                        ref={testConnectionBtnRef}
                        type="button"
                        onClick={() => void handleTestConnection(apiKeyDraft)}
                        disabled={testingKey || !apiKeyDraft.trim()}
                        className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-[var(--ink)] px-3.5 py-2 text-[13px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {testingKey && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />}
                        <span>{testingKey ? 'Testing...' : 'Test connection'}</span>
                      </button>
                    </div>
                  </div>

                  <button type="button" className="text-[12px] text-[var(--err)]" onClick={()=>{
                    resetProbe(); setApiKeyDraft(''); setShowKey(false);
                    void updateSettings({geminiApiKey:'',apiKeyStatus:'unverified',apiKeyLastError:undefined,apiKeyLastVerifiedAt:undefined});
                  }}>Remove Gemini key</button>
                  <div className="flex flex-wrap items-center gap-3 text-[12px]">
                    <span
                      className={`inline-flex items-center gap-1.5 font-medium ${
                        settings.apiKeyStatus === 'verified'
                          ? 'text-[var(--ok)]'
                          : settings.apiKeyStatus === 'invalid'
                            ? 'text-[var(--err)]'
                            : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: 'currentColor' }}
                        aria-hidden="true"
                      />
                      <span>
                        {settings.apiKeyStatus === 'verified'
                          ? 'Verified'
                          : settings.apiKeyStatus === 'invalid'
                            ? 'Invalid'
                            : testingKey
                              ? 'Checking...'
                              : 'Unverified'}
                      </span>
                    </span>

                    {testLatencyMs !== null && (
                      <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                        {testLatencyMs} ms
                      </span>
                    )}

                    {settings.apiKeyLastVerifiedAt && settings.apiKeyStatus === 'verified' && (
                      <span className="text-[var(--ink-muted)]">
                        Last checked {new Date(settings.apiKeyLastVerifiedAt).toLocaleString()}
                      </span>
                    )}

                    {settings.apiKeyLastError && settings.apiKeyStatus !== 'verified' && (
                      <span className="text-[var(--err)]">{settings.apiKeyLastError}</span>
                    )}
                  </div>
                </div>
              </Section>

              <Section title="Gemini models · select to use Gemini for Live and Mock">
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  {GEMINI_MODELS.map((model) => {
                    const selected = !settings.defaultExternalAnswer && !settings.defaultNvidiaModel && settings.selectedModel === model.id;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          if (selected) return;
                          resetProbe();
                          void updateSettings({ defaultNvidiaModel:'', selectedModel: model.id, apiKeyStatus: 'unverified', apiKeyLastError: undefined });
                        }}
                        className={`flex w-full items-start justify-between gap-4 px-4 py-3 text-left transition-colors ${
                          selected
                            ? 'bg-[var(--accent-soft)]'
                            : 'hover:bg-[var(--surface-raised)]/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-medium text-[var(--ink)]">
                              {model.label}
                            </span>
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              {model.tier}
                            </span>
                            <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                              {model.contextWindow}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
                            {model.description}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                            {model.bestFor}
                          </p>
                        </div>
                        <span
                          className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                              : 'border-[var(--border)]'
                          }`}
                        >
                          {selected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Section>

              <Section title="Behavior">
                <div className="divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-decision-model"
                    label="Use gemini-decision-2 (Gemini sessions only)"
                    description="Improves question detection and mock rubric calibration."
                    checked={settings.useDecisionModel}
                    onChange={(v) => void updateSettings({ useDecisionModel: v })}
                  />
                  <ToggleRow
                    id="set-auto-answer"
                    label="Auto-answer"
                    description="Automatically generate answers when an interview question is detected."
                    checked={settings.autoAnswer}
                    onChange={(v) => void updateSettings({ autoAnswer: v })}
                  />
                  <ToggleRow
                    id="set-natural-tone"
                    label="Natural spoken tone"
                    description="Write direct, conversational first-person answers without clichés."
                    checked={settings.naturalTone}
                    onChange={(v) => void updateSettings({ naturalTone: v })}
                  />
                </div>

                <div className="mt-4">
                  <label htmlFor="set-custom-instructions" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                    Custom instructions
                  </label>
                  <textarea
                    id="set-custom-instructions"
                    rows={4}
                    value={instructionsDraft}
                    onChange={(e) => setInstructionsDraft(e.target.value)}
                    onBlur={() => {
                      if (instructionsDraft !== settings.customInstructions) {
                        void updateSettings({ customInstructions: instructionsDraft });
                      }
                    }}
                    placeholder="Guide tone, level of detail, or domain focus"
                    className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </Section>
            </>
          )}

          {/* 3. AUDIO */}
          {activeTab === 'audio' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  Audio
                </h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Speech recognition engine, input devices, and system permissions.
                </p>
              </div>

              <Section title="Speech engine">
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  {SPEECH_ENGINES.map((engine) => {
                    const selected = settings.speechEngine === engine.value;
                    return (
                      <button
                        key={engine.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => void updateSettings({ speechEngine: engine.value })}
                        className={`flex w-full items-start justify-between gap-4 px-4 py-3 text-left transition-colors ${
                          selected
                            ? 'bg-[var(--accent-soft)]'
                            : 'hover:bg-[var(--surface-raised)]/60'
                        }`}
                      >
                        <div>
                          <div className="text-[13px] font-medium text-[var(--ink)]">
                            {engine.label}
                          </div>
                          <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
                            {engine.description}
                          </p>
                        </div>
                        <span
                          className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                              : 'border-[var(--border)]'
                          }`}
                        >
                          {selected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Section>

              <Section title="Default sources">
                <div className="divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-default-system-audio"
                    label="Default system audio"
                    description="Capture interviewer audio from your call when a session starts."
                    checked={settings.defaultSystemAudio}
                    onChange={(v) => void updateSettings({ defaultSystemAudio: v })}
                  />
                  <ToggleRow
                    id="set-default-mic"
                    label="Default microphone"
                    description="Keep your microphone off by default unless you want self-transcript."
                    checked={settings.defaultMic}
                    onChange={(v) => void updateSettings({ defaultMic: v })}
                  />
                  <ToggleRow
                    id="set-auto-answer-mic"
                    label="Auto-answer from microphone"
                    description="Off by default so your own speech does not trigger answers."
                    checked={settings.autoAnswerFromMic}
                    onChange={(v) => void updateSettings({ autoAnswerFromMic: v })}
                  />
                </div>
              </Section>

              <Section title="Microphone device">
                <div className="flex items-center gap-2">
                  <label htmlFor="set-mic-device" className="sr-only">
                    Microphone device
                  </label>
                  <select
                    id="set-mic-device"
                    value={settings.selectedMicDeviceId}
                    onChange={(e) => void updateSettings({ selectedMicDeviceId: e.target.value })}
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="">System default microphone</option>
                    {micDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadDevices()}
                    aria-label="Refresh microphone devices"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                  >
                    <RefreshCw className="h-4 w-4" strokeWidth={1.6} />
                  </button>
                </div>
              </Section>

              <Section title="System permissions">
                {isDesktop ? (
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--ink)]">Microphone</div>
                        <div className={`text-[12px] ${permissionBadge(permissions?.microphone ?? 'unknown').className}`}>
                          {loadingPerms ? 'Checking...' : permissionBadge(permissions?.microphone ?? 'unknown').label}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void window.larkDesktop
                            ?.openPermissionSettings('microphone')
                            .catch((err) =>
                              onNotify(
                                err instanceof Error
                                  ? err.message
                                  : 'Could not open microphone permission settings',
                                'err'
                              )
                            );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <span>Open settings</span>
                        <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--ink)]">Screen & system audio</div>
                        <div className={`text-[12px] ${permissionBadge(permissions?.screen ?? 'unknown').className}`}>
                          {loadingPerms ? 'Checking...' : permissionBadge(permissions?.screen ?? 'unknown').label}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void window.larkDesktop
                            ?.openPermissionSettings('screen')
                            .catch((err) =>
                              onNotify(
                                err instanceof Error
                                  ? err.message
                                  : 'Could not open screen permission settings',
                                'err'
                              )
                            );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                      >
                        <span>Open settings</span>
                        <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[12px] text-[var(--ink-muted)]">
                    Browser permissions are managed by your browser address bar. OS permission status is available in the desktop app.
                  </p>
                )}
              </Section>
            </>
          )}

          {/* 4. OVERLAY */}
          {activeTab === 'overlay' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  Overlay
                </h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Positioning, glass transparency, and interaction recovery for the floating window.
                </p>
              </div>

              <Section title="Window behavior">
                <div className="divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-always-on-top"
                    label="Always on top"
                    description={
                      isDesktop
                        ? 'Keep the overlay visible above full-screen or meeting windows.'
                        : 'Desktop app only — not available in browser preview.'
                    }
                    checked={settings.alwaysOnTop}
                    disabled={!isDesktop}
                    onChange={(v) => void updateSettings({ alwaysOnTop: v })}
                  />
                  <ToggleRow
                    id="set-click-through"
                    label="Click-through"
                    description={
                      isDesktop
                        ? 'Let mouse clicks pass straight through the overlay.'
                        : 'Desktop app only — not available in browser preview.'
                    }
                    checked={settings.clickThrough}
                    disabled={!isDesktop}
                    onChange={(v) => void updateSettings({ clickThrough: v })}
                  />
                  <div className="py-2.5 text-[12px] text-[var(--ink-muted)]">
                    To recover interaction while click-through is enabled,{' '}
                    {snapshot.shortcuts.registered.toggleClickThrough && (
                      <>press <Keycap>
                        {formatAcceleratorForDisplay(snapshot.shortcuts.registered.toggleClickThrough, snapshot.overlay.platform)}
                      </Keycap> or </>
                    )}
                    use the Lark Copilot tray icon.
                  </div>
                  <ToggleRow
                    id="set-hide-dock"
                    label="Hide from Dock or taskbar"
                    description={
                      isDesktop
                        ? 'Keep Lark Copilot accessible via the menu bar or tray icon.'
                        : 'Desktop app only — not available in browser preview.'
                    }
                    checked={settings.hideFromDockOrTaskbar}
                    disabled={!isDesktop}
                    onChange={(v) => void updateSettings({ hideFromDockOrTaskbar: v })}
                  />
                </div>
              </Section>

              <Section title="Transparency & scale">
                <div className="space-y-5">
                  <DebouncedRange
                    id="set-bg-opacity"
                    label="Background opacity"
                    min={0.25}
                    max={1}
                    step={0.05}
                    value={settings.backgroundOpacity}
                    hint="Fades only the overlay backdrop so text stays crisp and readable."
                    onCommit={(v) => void updateSettings({ backgroundOpacity: v })}
                  />

                  <DebouncedRange
                    id="set-window-opacity"
                    label="Window dim"
                    min={0.5}
                    max={1}
                    step={0.05}
                    value={settings.windowOpacity}
                    disabled={!isDesktop}
                    hint={
                      isDesktop
                        ? 'Optional full-window opacity dim. Keep at 100% for maximum legibility.'
                        : 'Desktop app only — not available in browser preview.'
                    }
                    onCommit={(v) => void updateSettings({ windowOpacity: v })}
                  />

                  <DebouncedRange
                    id="set-font-scale"
                    label="Font scale"
                    min={0.85}
                    max={1.35}
                    step={0.05}
                    value={settings.overlayFontScale}
                    onCommit={(v) => void updateSettings({ overlayFontScale: v })}
                  />

                  <DebouncedRange
                    id="set-toolbar-scale"
                    label="Toolbar scale"
                    min={0.9}
                    max={1.2}
                    step={0.05}
                    value={settings.overlayToolbarScale}
                    onCommit={(v) => void updateSettings({ overlayToolbarScale: v })}
                  />
                </div>
              </Section>

              <Section title="Display & bounds">
                <div className="space-y-4">
                  <div>
                    <label htmlFor="set-display" className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
                      Target display
                    </label>
                    <select
                      id="set-display"
                      value={settings.selectedDisplayId}
                      onChange={(e) => {
                        const displayId = e.target.value;
                        void updateSettings({ selectedDisplayId: displayId });
                        if (displayId) {
                          void sendCommand({ type: 'overlay:selectDisplay', displayId });
                        }
                      }}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="">Primary display</option>
                      {snapshot.displays.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.label} ({d.bounds.width}×{d.bounds.height})
                          {d.isPrimary ? ' — Primary' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="divide-y divide-[var(--border)]">
                    <ToggleRow
                      id="set-remember-pos"
                      label="Remember overlay position"
                      checked={settings.rememberOverlayPosition}
                      onChange={(v) => void updateSettings({ rememberOverlayPosition: v })}
                    />
                    <ToggleRow
                      id="set-remember-size"
                      label="Remember overlay size"
                      checked={settings.rememberOverlaySize}
                      onChange={(v) => void updateSettings({ rememberOverlaySize: v })}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => void sendCommand({ type: 'overlay:resetPosition' }).then((ack) => {
                      if (ack.ok) onNotify('Overlay position reset', 'ok');
                    })}
                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Reset position</span>
                  </button>
                </div>
              </Section>
            </>
          )}

          {/* 5. KEYBOARD SHORTCUTS */}
          {activeTab === 'shortcuts' && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                    Keyboard shortcuts
                  </h1>
                  <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                    Click a keycap to rebind. Press Escape to cancel rebinding.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setRebindingId(null);
                    void updateSettings(
                      { shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })) },
                      'Shortcuts reset to defaults'
                    );
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>Reset defaults</span>
                </button>
              </div>

              {conflicts.length > 0 && (
                <div className="rounded-lg border border-[var(--err)]/30 bg-[var(--surface)] px-4 py-3 text-[12px] text-[var(--err)]">
                  Conflicting shortcuts detected ({conflicts.length}). Rebind or disable duplicates so every action fires reliably.
                </div>
              )}

              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                {settings.shortcuts.map((binding) => {
                  const isRebinding = rebindingId === binding.id;
                  const isConflict = conflictingIds.has(binding.id);
                  const isRegistered = Boolean(snapshot.shortcuts.registered[binding.id]);
                  const failReason = snapshot.shortcuts.failed[binding.id];

                  let statusText = 'In-app';
                  let statusClass = 'text-[var(--ink-muted)]';
                  if (!binding.enabled) {
                    statusText = 'Disabled';
                    statusClass = 'text-[var(--ink-muted)]';
                  } else if (isConflict) {
                    statusText = 'Conflict';
                    statusClass = 'text-[var(--err)]';
                  } else if (binding.scope === 'global') {
                    if (isRegistered) {
                      statusText = 'Registered';
                      statusClass = 'text-[var(--ok)]';
                    } else if (failReason) {
                      statusText = 'Failed';
                      statusClass = 'text-[var(--err)]';
                    } else {
                      statusText = isDesktop ? 'Pending' : 'In-app';
                    }
                  }

                  return (
                    <div key={binding.id} className="flex items-center justify-between gap-4 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-[var(--ink)]">
                            {binding.label}
                          </span>
                          <span
                            title={failReason}
                            className={`text-[11px] font-medium ${statusClass}`}
                          >
                            {statusText}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                          {binding.description}
                        </p>
                        {failReason && binding.enabled && !isConflict && (
                          <p className="mt-1 text-[11px] text-[var(--err)]">{failReason}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setRebindingId(isRebinding ? null : binding.id)}
                          aria-label={`Rebind ${binding.label}`}
                          className={`rounded-md px-2 py-1 text-[12px] transition-colors ${
                            isRebinding
                              ? 'border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : isConflict
                                ? 'border border-[var(--err)]/40 text-[var(--err)]'
                                : 'hover:bg-[var(--surface-raised)]'
                          }`}
                        >
                          {isRebinding ? (
                            <span className="font-medium">Press keys...</span>
                          ) : (
                            <Keycap>
                              {formatAcceleratorForDisplay(binding.accelerator, snapshot.overlay.platform)}
                            </Keycap>
                          )}
                        </button>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={binding.enabled}
                          aria-label={`Enable ${binding.label}`}
                          onClick={() => {
                            const nextShortcuts = settings.shortcuts.map((s) =>
                              s.id === binding.id ? { ...s, enabled: !s.enabled } : s
                            );
                            void updateSettings({ shortcuts: nextShortcuts });
                          }}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                            binding.enabled
                              ? 'border-[var(--accent)] bg-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--surface-raised)]'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform ${
                              binding.enabled ? 'translate-x-[18px] bg-[var(--accent-ink)]' : 'translate-x-[2px] bg-[var(--ink-secondary)]'
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* 6. PRIVACY & STORAGE */}
          {activeTab === 'privacy' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  Privacy & storage
                </h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Screen-capture exclusion status, retention controls, and local data backup.
                </p>
              </div>

              <Section title="Privacy shield">
                <div className="divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-private-mode"
                    label="Screen capture exclusion"
                    description="Ask the operating system to exclude Lark windows from capture. Some sharing apps may still show them."
                    checked={settings.privateMode || settings.screenCaptureExclusion}
                    disabled={!isDesktop}
                    onChange={(v) => void updateSettings({ privateMode: v, screenCaptureExclusion: v })}
                  />
                </div>

                <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[12px] text-[var(--ink-muted)]">
                        OS content protection status
                      </div>
                      <div
                        className={`mt-0.5 text-[13px] font-medium ${
                          snapshot.overlay.nativeContentProtection
                            ? 'text-[var(--ok)]'
                            : 'text-[var(--warn)]'
                        }`}
                      >
                        {isDesktop
                          ? snapshot.overlay.nativeContentProtection
                            ? 'Requested on overlay window (OS/capture-API dependent)'
                            : 'Not active on overlay window'
                          : 'Desktop app required for OS capture protection'}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleTestCaptureShield()}
                      disabled={!isDesktop || testingShield}
                      className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)] disabled:opacity-40"
                    >
                      {testingShield && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.6} />}
                      <span>{testingShield ? 'Testing...' : 'Test capture shield'}</span>
                    </button>
                  </div>

                  {shieldResult && (
                    <div className="mt-3 border-t border-[var(--border)] pt-3 text-[12px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`font-medium ${
                            shieldResult.overlayDetectedInCapture === 'excluded'
                              ? 'text-[var(--ok)]'
                              : shieldResult.overlayDetectedInCapture === 'possibly-visible'
                                ? 'text-[var(--err)]'
                                : 'text-[var(--warn)]'
                          }`}
                        >
                          {shieldResult.overlayDetectedInCapture === 'excluded'
                            ? 'Excluded from capture'
                            : shieldResult.overlayDetectedInCapture === 'possibly-visible'
                              ? 'Possibly visible in capture'
                              : 'Inconclusive'}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          · {shieldResult.displayName} · {new Date(shieldResult.testedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="mt-1 text-[var(--ink-secondary)]">{shieldResult.note}</p>
                    </div>
                  )}

                  <p className="mt-3 border-t border-[var(--border)] pt-3 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    Zoom tip: open Zoom Settings → Share Screen → Advanced and select{' '}
                    <span className="text-[var(--ink-secondary)]">
                      Advanced capture with window filtering
                    </span>{' '}
                    for reliable OS window exclusion.
                  </p>
                </div>
              </Section>

              <Section title="Retention">
                <div className="divide-y divide-[var(--border)]">
                  <ToggleRow
                    id="set-save-transcript"
                    label="Save transcript"
                    description="Store live transcript segments inside saved sessions and PDF exports."
                    checked={settings.saveTranscript}
                    onChange={(v) => void updateSettings({ saveTranscript: v })}
                  />
                  <ToggleRow
                    id="set-save-answer-history"
                    label="Save answer history"
                    description="Persist generated answers locally for review in History."
                    checked={settings.saveAnswerHistory}
                    onChange={(v) => void updateSettings({ saveAnswerHistory: v })}
                  />
                  <ToggleRow
                    id="set-retain-screenshots"
                    label="Retain screenshots"
                    description="Keep screenshot previews attached to Q&A entries in saved sessions."
                    checked={settings.retainScreenshots}
                    onChange={(v) => void updateSettings({ retainScreenshots: v })}
                  />
                </div>
              </Section>

              <Section title="Local data">
                <div className="space-y-4">
                  <div>
                    <div className="mb-1 text-[12px] font-medium text-[var(--ink-secondary)]">
                      Data file path
                    </div>
                    <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                      <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--ink)]">
                        {snapshot.dataFilePath || 'Browser localStorage'}
                      </code>
                      {snapshot.dataFilePath && (
                        <button
                          type="button"
                          onClick={() => void handleCopyDataPath()}
                          aria-label="Copy data file path"
                          className="shrink-0 rounded p-1 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink)]"
                        >
                          {copiedPath ? (
                            <Check className="h-3.5 w-3.5 text-[var(--ok)]" strokeWidth={1.6} />
                          ) : (
                            <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (hasSensitiveData) {
                          setExportWarnOpen(true);
                        } else {
                          void performExportAllData();
                        }
                      }}
                      className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
                    >
                      <Download className="h-4 w-4" strokeWidth={1.6} />
                      <span>Export local backup</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setResetSettingsConfirmOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-raised)]"
                    >
                      <RotateCcw className="h-4 w-4" strokeWidth={1.6} />
                      <span>Reset settings</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setWipeAllConfirmOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg border border-[var(--err)]/40 bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--err)] transition-colors hover:bg-[var(--surface-raised)]"
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={1.6} />
                      <span>Delete all local data</span>
                    </button>
                  </div>
                </div>
              </Section>
            </>
          )}

          {/* 7. ABOUT */}
          {activeTab === 'about' && (
            <>
              <div>
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  About
                </h1>
                <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
                  Lark Copilot is a local-first interview and meeting assistant.
                </p>
              </div>

              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                {[
                  { label: 'Version', value: '1.0.0' },
                  { label: 'Runtime', value: isDesktop ? 'Electron desktop' : 'Browser preview' },
                  { label: 'Platform', value: snapshot.overlay.platform || 'unknown' },
                  {
                    label: 'Key storage',
                    value: snapshot.safeStorageAvailable ? 'OS keychain (safeStorage)' : 'Session only — keychain unavailable',
                  },
                  {
                    label: 'Stored sessions',
                    value: String(snapshot.app.sessions.length),
                  },
                  {
                    label: 'Stored documents',
                    value: String(snapshot.app.documents.length),
                  },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-4 px-4 py-3 text-[13px]">
                    <span className="text-[var(--ink-secondary)]">{row.label}</span>
                    <span className="font-mono text-[12px] text-[var(--ink)] tabular-nums">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>

              <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                Sessions are stored locally. Live prompts and context go to the selected answer provider. Mock questions and scoring use your selected provider. Gemini transcription is separate. Web Speech uses the system speech service.
              </p>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={exportWarnOpen}
        title="Export unencrypted backup"
        description="This backup contains saved transcripts and/or screenshots in plain text on disk. Store it securely."
        confirmLabel="Export JSON"
        onConfirm={() => void performExportAllData()}
        onCancel={() => setExportWarnOpen(false)}
      />

      <ConfirmDialog
        open={resetSettingsConfirmOpen}
        title="Reset settings"
        description="Reset all settings to defaults? Your API keys and preferences will be cleared locally, while saved sessions and documents will be preserved."
        confirmLabel="Reset settings"
        danger
        onConfirm={() => void handleResetSettings()}
        onCancel={() => setResetSettingsConfirmOpen(false)}
      />

      <ConfirmDialog
        open={wipeAllConfirmOpen}
        title="Delete all local data"
        description="Permanently delete ALL saved sessions, transcripts, uploaded documents, your API keys, and every setting from this device? This cannot be undone."
        confirmLabel="Delete everything"
        danger
        onConfirm={() => void handleWipeAllData()}
        onCancel={() => setWipeAllConfirmOpen(false)}
      />
    </div>
  );
}
