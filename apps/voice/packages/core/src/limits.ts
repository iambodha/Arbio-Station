/** Hard bounds used by the store, runtime and server. Kept in one place so tests can reason about them. */
export const LIMITS = {
  maxActiveSessions: 50,
  maxStoredSessions: 200,
  maxTranscriptItems: 5_000,
  maxSnapshotTranscript: 300,
  maxEvents: 2_000,
  maxGuidance: 500,
  maxCards: 50,
  maxGaps: 500,
  maxTextLength: 8_000,
  maxGuidanceText: 2_000,
  maxUncertainties: 10,
  maxSourceIdsPerItem: 20,
  /** Decoded PCM bytes per frame (24 kHz * 2 bytes * 1.5 s). */
  maxFrameBytes: 72_000,
  /** Decoded PCM bytes per second per participant (~2.6x real-time at 24 kHz mono PCM16). */
  maxAudioBytesPerSecond: 128_000,
  maxAudioFramesPerSecond: 100,
  sessionTtlMs: 4 * 60 * 60 * 1000,
  inactivityMs: 30 * 60 * 1000,
  providerConnectTimeoutMs: 10_000,
  providerCloseTimeoutMs: 2_000,
  supervisorTimeoutMs: 15_000,
  /**
   * After a participant stop, an interrupted output stream stays halted while its audio keeps
   * arriving contiguously (each dropped chunk extends the halt by this much), and until a new
   * output item begins at least this long after the stop.
   */
  stopSuppressMs: 750,
  /** Upper bound on one halt, so a provider that never pauses cannot be muted indefinitely. */
  stopHaltMaxMs: 10_000,
  stopThrottleMs: 300,
  /** Automatic reconnects per provider path before waiting for an operator/lifecycle action. */
  providerRetryMax: 3,
  providerRetryBaseMs: 1_000,
  /** A connection that lived this long resets its reconnect budget when it later drops. */
  providerStableMs: 30_000,
  maxSignalBytes: 64_000,
  /** Per-session byte budget for transcript text (characters across all revisions). */
  maxSessionTextChars: 1_000_000,
  textWindowMs: 10_000,
  maxTextMessagesPerWindow: 10,
  maxTextCharsPerWindow: 20_000,
  /** Lifecycle/authority events keep this many slots that noisy events cannot consume. */
  reservedEvents: 500,
  /** Coalescing window for repetitive control/telemetry events. */
  eventCoalesceMs: 2_000,
  reservedGaps: 100,
  noisyGapIntervalMs: 2_000,
  /** Largest single per-session persistence file accepted on load. */
  maxSessionFileBytes: 16 * 1024 * 1024
} as const;
