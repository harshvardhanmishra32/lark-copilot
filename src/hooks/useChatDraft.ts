import { useState } from 'react';
import type { AuthoritativeRuntimeSnapshot, CommandAck, SessionCommand } from '../shared/types';

// Keep typing responsive while each window waits for its own last edit to
// round-trip. Earlier snapshots must not overwrite a newer local keystroke.
export function useChatDraft(
  snapshot: AuthoritativeRuntimeSnapshot | null,
  sendCommand: (cmd: SessionCommand) => Promise<CommandAck>,
  onError: (message: string) => void
) {
  const [edit, setEdit] = useState<{sessionId: string | null; text: string; revision: number}>();
  const sessionId = snapshot?.live.sessionId ?? null;
  const pending = edit && edit.sessionId === sessionId && edit.revision > (snapshot?.revision ?? 0);
  const chatDraft = pending ? edit.text : snapshot?.overlay.chatDraft ?? '';
  function setChatDraft(text: string) {
    const next = {sessionId, text, revision: Infinity};
    setEdit(next);
    void sendCommand({ type: 'overlay:set', patch: { chatDraft: text } }).then(ack => {
      if (!ack.ok) {
        onError(ack.error || 'Unable to synchronize the chat draft.');
        return;
      }
      setEdit(current => current === next ? { ...next, revision: ack.revision } : current);
    }).catch(() => onError('Unable to synchronize the chat draft.'));
  }
  return { chatDraft, setChatDraft };
}
