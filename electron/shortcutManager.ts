import { globalShortcut } from 'electron';
import type {
  ShortcutBinding,
  ShortcutId,
  ShortcutRegistrationReport,
} from './contracts';

// App-local / session-local bare keys that must NEVER be hijacked globally
const NEVER_GLOBAL_ACCELERATORS = new Set<string>([
  'escape',
  'commandorcontrol+q',
  'commandorcontrol+w',
  'commandorcontrol+c',
  'commandorcontrol+v',
  'commandorcontrol+x',
  'commandorcontrol+z',
  'commandorcontrol+a',
  'commandorcontrol+h',
  'commandorcontrol+s',
  'commandorcontrol+,',
  'commandorcontrol+left',
  'commandorcontrol+right',
  'commandorcontrol+backspace',
  'commandorcontrol+enter',
]);

const MODIFIER_TOKENS = new Set<string>([
  'commandorcontrol',
  'alt',
  'shift',
  'super',
  'meta',
  'control',
  'command',
]);

function normalizeAccelerator(raw: string): string {
  const parts = raw
    .trim()
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return '';

  const isMac = process.platform === 'darwin';
  const modifiers: string[] = [];
  const keys: string[] = [];

  for (const rawPart of parts) {
    let token = rawPart;
    if (token === 'cmdorctrl' || token === 'commandorcontrol') {
      token = 'commandorcontrol';
    } else if (token === 'cmd' || token === 'command') {
      token = isMac ? 'commandorcontrol' : 'super';
    } else if (token === 'ctrl' || token === 'control') {
      token = isMac ? 'control' : 'commandorcontrol';
    } else if (token === 'option') {
      token = 'alt';
    } else if (token === 'return') {
      token = 'enter';
    }

    if (MODIFIER_TOKENS.has(token)) {
      if (!modifiers.includes(token)) {
        modifiers.push(token);
      }
    } else {
      keys.push(token);
    }
  }

  modifiers.sort();
  return [...modifiers, ...keys].join('+');
}

export class ShortcutManager {
  private readonly registeredById = new Map<ShortcutId, string>();
  private lastReport: ShortcutRegistrationReport = {
    registered: {},
    failed: {},
    conflicts: [],
  };
  private readonly onTrigger: (id: ShortcutId) => void;

  constructor(onTrigger: (id: ShortcutId) => void) {
    this.onTrigger = onTrigger;
  }

  public getReport(): ShortcutRegistrationReport {
    return {
      registered: { ...this.lastReport.registered },
      failed: { ...this.lastReport.failed },
      conflicts: this.lastReport.conflicts.map((c) => ({
        accelerator: c.accelerator,
        ids: [...c.ids],
      })),
    };
  }

  public sync(bindings: ShortcutBinding[]): ShortcutRegistrationReport {
    const failed: Record<string, string> = {};
    const conflicts: Array<{ accelerator: string; ids: ShortcutId[] }> = [];

    // 1. Collect eligible global shortcuts
    const eligibleGlobal: ShortcutBinding[] = [];
    const accelGroups = new Map<string, ShortcutBinding[]>();

    for (const binding of bindings) {
      if (!binding || !binding.enabled) continue;
      if (binding.scope !== 'global') continue;

      const accel = (binding.accelerator || '').trim();
      if (!accel) continue;

      const normalized = normalizeAccelerator(accel);
      if (NEVER_GLOBAL_ACCELERATORS.has(normalized)) {
        failed[binding.id] = `Shortcut "${accel}" is reserved for in-app use and cannot be registered globally.`;
        continue;
      }

      const group = accelGroups.get(normalized) || [];
      group.push(binding);
      accelGroups.set(normalized, group);
      eligibleGlobal.push(binding);
    }

    // 2. Detect internal duplicate/conflicting accelerators BEFORE registering
    const conflictedNormalized = new Set<string>();
    for (const [normalized, group] of accelGroups.entries()) {
      if (group.length > 1) {
        conflictedNormalized.add(normalized);
        const ids = group.map((g) => g.id);
        conflicts.push({
          accelerator: group[0].accelerator.trim(),
          ids,
        });
        for (const item of group) {
          failed[item.id] = `Conflicts with another global shortcut using "${item.accelerator.trim()}".`;
        }
      }
    }

    const desiredById = new Map<ShortcutId, string>();
    for (const binding of eligibleGlobal) {
      const normalized = normalizeAccelerator(binding.accelerator);
      if (conflictedNormalized.has(normalized)) continue;
      desiredById.set(binding.id, binding.accelerator.trim());
    }

    // 3. Unregister ALL removed, disabled, or changed bindings BEFORE registering new ones
    // so swapping accelerators between two shortcuts succeeds cleanly.
    for (const [id, currentAccel] of Array.from(this.registeredById.entries())) {
      const desiredAccel = desiredById.get(id);
      if (
        !desiredAccel ||
        normalizeAccelerator(desiredAccel) !== normalizeAccelerator(currentAccel)
      ) {
        this.safeUnregister(currentAccel);
        this.registeredById.delete(id);
      }
    }

    // 4. Register desired bindings that are not currently registered
    for (const [id, desiredAccel] of desiredById.entries()) {
      if (this.registeredById.has(id)) continue;
      const ok = this.tryRegister(desiredAccel, id);
      if (ok) {
        this.registeredById.set(id, desiredAccel);
      } else {
        failed[id] = `Could not register "${desiredAccel}" (likely reserved by the OS or another app).`;
      }
    }

    const registered: Record<string, string> = {};
    for (const [id, accel] of this.registeredById.entries()) {
      registered[id] = accel;
    }

    this.lastReport = { registered, failed, conflicts };
    return this.getReport();
  }

  private tryRegister(accelerator: string, id: ShortcutId): boolean {
    try {
      const ok = globalShortcut.register(accelerator, () => {
        this.onTrigger(id);
      });
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  private safeUnregister(accelerator: string): void {
    try {
      if (globalShortcut.isRegistered(accelerator)) {
        globalShortcut.unregister(accelerator);
      }
    } catch {
      // Ignore teardown errors during quit or display sleep transitions
    }
  }

  public unregisterAll(): void {
    for (const accel of this.registeredById.values()) {
      this.safeUnregister(accel);
    }
    this.registeredById.clear();
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Ignore
    }
  }
}
