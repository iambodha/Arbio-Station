import type { Role, SessionSnapshot } from '@arbio-station/voice-contracts';
import type { PlaybackController } from '../media/playback';
import { generatedOutputItemIds } from './postStopSuppression';

/**
 * Conservative blackout accounting for generated output. The socket has no replay or
 * per-item audio sequence, so a reconnect cannot prove that an already visible generated
 * item was unaffected merely because no chunk had reached this client before the drop.
 */
export function markPlaybackTransportLoss(
  playback: PlaybackController,
  snapshot: SessionSnapshot | null,
  role: Role
): void {
  playback.noteTransportLoss();
  if (!snapshot || (role !== 'guest' && role !== 'human')) return;
  for (const itemId of generatedOutputItemIds(snapshot, role)) playback.noteItemTransportLoss(itemId);
}
