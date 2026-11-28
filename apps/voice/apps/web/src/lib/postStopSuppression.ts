import type { ServerEvent, SessionSnapshot } from '@arbio-station/voice-contracts';

type AudioEvent = Extract<ServerEvent, { type: 'audio' }>;
type Recipient = 'guest' | 'human';

export type PostStopAdmission =
  | { suppress: false }
  | { suppress: true; reason: 'known-interrupted-item' | 'ambiguous-before-server-boundary' };

/** Output item IDs already visible to this recipient in the interrupted mode epoch. Item IDs are not reused for a newer turn. */
export function generatedOutputItemIds(snapshot: SessionSnapshot, recipient: Recipient): string[] {
  return snapshot.transcript
    .filter((item) =>
      item.modeEpoch === snapshot.modeEpoch
      && item.recipient === recipient
      && (item.kind === 'assistant' || item.kind === 'translation'))
    .map((item) => item.id);
}

/**
 * Narrow post-stop admission state.
 *
 * The server emits `stopped` only after it has interrupted provider output. Until that
 * ordered boundary arrives, an audio chunk with an unknown item ID is ambiguous: snapshot
 * pacing can mean the transcript item for an old in-flight turn simply has not reached this
 * client yet. Time alone is therefore not enough to admit unknown output; doing so could
 * unmute trailing audio from the interrupted generation. During only the pre-boundary
 * window, unknown output is suppressed and accounted as interrupted rather than silently
 * dropped. Once the server boundary is observed, audio for a not-previously-seen item is
 * admitted immediately; known interrupted item IDs remain suppressed because item IDs are
 * not reused.
 */
export class PostStopSuppression {
  private readonly interruptedItemIds = new Set<string>();
  private serverBoundarySeen = false;

  constructor(readonly input: {
    modeEpoch: number;
    recipient: Recipient;
    itemIds: Iterable<string>;
  }) {
    for (const itemId of input.itemIds) this.interruptedItemIds.add(itemId);
  }

  get modeEpoch(): number {
    return this.input.modeEpoch;
  }

  get recipient(): Recipient {
    return this.input.recipient;
  }

  get boundaryPending(): boolean {
    return !this.serverBoundarySeen;
  }

  /** The ordered server stop boundary: later audio was emitted after stop handling. */
  markServerStopped(): void {
    this.serverBoundarySeen = true;
  }

  admissionFor(event: AudioEvent): PostStopAdmission {
    if (event.modeEpoch !== this.modeEpoch || event.recipient !== this.recipient) return { suppress: false };

    if (event.itemId && this.interruptedItemIds.has(event.itemId)) {
      return { suppress: true, reason: 'known-interrupted-item' };
    }

    if (!this.serverBoundarySeen) {
      // If this really is a new response racing the stop acknowledgement, suppressing it is
      // a deliberate local interruption; the caller acknowledges that instead of leaving a
      // silent gap. Remember the ID so the item is not half-admitted after the boundary.
      if (event.itemId) this.interruptedItemIds.add(event.itemId);
      return { suppress: true, reason: 'ambiguous-before-server-boundary' };
    }

    return { suppress: false };
  }
}

/**
 * Resolves post-stop state without creating a boundary wait the server can never satisfy.
 * A failed send installs nothing; repeated clicks preserve a pending same-recipient/epoch
 * suppression rather than resetting or replacing its accounting.
 */
export function resolvePostStopSuppression(input: {
  sendSucceeded: boolean;
  snapshot: SessionSnapshot | null;
  recipient: Recipient;
  playbackItemIds: Iterable<string>;
  existing: PostStopSuppression | null;
}): PostStopSuppression | null {
  if (!input.sendSucceeded || !input.snapshot) return null;
  if (input.existing
    && input.existing.modeEpoch === input.snapshot.modeEpoch
    && input.existing.recipient === input.recipient
    && input.existing.boundaryPending) return input.existing;
  const itemIds = new Set(generatedOutputItemIds(input.snapshot, input.recipient));
  for (const itemId of input.playbackItemIds) itemIds.add(itemId);
  return new PostStopSuppression({ modeEpoch: input.snapshot.modeEpoch, recipient: input.recipient, itemIds });
}
