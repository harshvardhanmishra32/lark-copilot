import { serialize } from 'node:v8';
import { expect, it, vi } from 'vitest';
import { SessionController } from '../electron/sessionController';
import { DEFAULT_SETTINGS, type AudioLevels } from '../electron/contracts';
import type { StateStore } from '../electron/store';

it('delivers compact, ordered audio levels without rebroadcasting the document library', async () => {
  const onSnapshot = vi.fn();
  const packets: AudioLevels[] = [];
  const controller = new SessionController(
    { getFilePath: () => '', isSafeStorageAvailable: () => false } as StateStore,
    {
      schemaVersion: 2, settings: DEFAULT_SETTINGS, sessions: [],
      documents: [{ id: 'r', kind: 'resume', name: 'test.pdf', textContent: '', sizeBytes: 3145728,
        mimeType: 'application/pdf', uploadedAt: 1, base64Data: 'A'.repeat(4 * 1024 * 1024) }],
    },
    {
      onSnapshot, onAudioLevels: levels => packets.push(levels), onFocusMain() {}, onHideMain() {},
      onOverlayBoundsCmd() {}, onShortcutsSync() {}, onPrivacySync() {}, onLiveAction() {},
    },
  );
  try {
    const initial = controller.getSnapshot();
    for (let i = 0; i < 30; i++) {
      const ack = await controller.handleCommand({ type: 'audio:state', patch: { micLevel: i / 30 } });
      expect(ack.ok).toBe(true);
      expect(packets[i]).toEqual({ revision: initial.revision + i + 1, micLevel: i / 30, systemLevel: 0 });
    }
    expect(onSnapshot).not.toHaveBeenCalled();
    const bytes = packets.reduce((sum, event) => sum + serialize(event).byteLength, 0);
    console.log('30 meter events, V8 serialized bytes', bytes);
    expect(bytes).toBeLessThan(4096);
    expect(controller.getSnapshot().audio.micLevel).toBe(29 / 30);
    await controller.handleCommand({ type: 'audio:state', patch: { mic: 'off', micLevel: 0 } });
    expect(onSnapshot).toHaveBeenCalledTimes(1);
    expect(onSnapshot.mock.calls[0][0].audio).toMatchObject({ mic: 'off', micLevel: 0 });
  } finally {
    controller.destroy();
  }
});
