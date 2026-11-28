import type { ConversationMode, Role, ServerEvent, SessionSnapshot } from '@arbio-station/voice-contracts';

export function canControlMode(role: Role): boolean {
  return role === 'operator';
}

export function canViewPrivateGuidance(role: Role): boolean {
  return role === 'human' || role === 'operator';
}

export function canViewDocuments(role: Role): boolean {
  return role === 'human' || role === 'operator';
}

export function canManageDocuments(role: Role): boolean {
  return role === 'operator';
}

export function canExportTranscript(role: Role): boolean {
  return role === 'human' || role === 'operator';
}

export function canUseMicrophone(role: Role): boolean {
  return role === 'guest' || role === 'human';
}

export function canParticipateInOriginalPeer(role: Role): boolean {
  return role === 'guest' || role === 'human';
}

export function oppositeConversationRole(role: 'guest' | 'human'): 'guest' | 'human' {
  return role === 'guest' ? 'human' : 'guest';
}

/** Signal relay is deliberately limited to the two original-speech roles. */
export function isSignalPermitted(role: Role, target: 'guest' | 'human'): boolean {
  if (role !== 'guest' && role !== 'human') return false;
  return target === oppositeConversationRole(role);
}

/** Never self-monitor originals. Direct mode renders originals; translated mode makes them explicit and optional. */
export function shouldRenderOriginalAudio(input: {
  mode: ConversationMode;
  listenerRole: Role;
  sourceRole: Role;
  originalsEnabled: boolean;
}): boolean {
  const { mode, listenerRole, sourceRole, originalsEnabled } = input;
  if (listenerRole !== 'guest' && listenerRole !== 'human') return false;
  if (sourceRole !== 'guest' && sourceRole !== 'human') return false;
  if (listenerRole === sourceRole) return false;
  if (mode === 'direct') return true;
  if (mode === 'translated') return originalsEnabled;
  return false;
}

/** Generated audio is valid only for its exact recipient and the current mode epoch. */
export function shouldAcceptGeneratedAudio(input: {
  role: Role;
  event: Extract<ServerEvent, { type: 'audio' }>;
  currentModeEpoch: number;
  sessionActive: boolean;
}): boolean {
  const { role, event, currentModeEpoch, sessionActive } = input;
  if (!sessionActive) return false;
  if (role !== 'guest' && role !== 'human') return false;
  if (event.recipient !== role) return false;
  return event.modeEpoch === currentModeEpoch;
}

export function shouldCancelPlaybackForEpoch(eventEpoch: number, activeEpoch: number): boolean {
  return eventEpoch === activeEpoch;
}

/** Snapshots contain connected participants only; mode selection alone is not presence. */
export function isParticipantPresent(snapshot: SessionSnapshot, role: Role): boolean {
  return snapshot.participants.some((participant) => participant.role === role);
}

/** Human microphones are out of conversation in AI mode; guest capture continues to Arbio Station/STT. */
export function shouldSendCapturedAudio(role: Role, mode: ConversationMode): boolean {
  if (role === 'guest') return true;
  if (role === 'human') return mode !== 'ai';
  return false;
}

/** Native S2S interpretation has no useful same-language stream; same-language rooms must use direct originals. */
export function translatedModeAvailable(guestLanguage: string, humanLanguage: string): boolean {
  return guestLanguage !== humanLanguage;
}

/** Truthful guest copy for human modes; selecting a mode never itself means a human joined. */
export function guestHumanPresenceCopy(snapshot: SessionSnapshot): string | null {
  const humanPresent = isParticipantPresent(snapshot, 'human');
  if (snapshot.mode === 'direct') {
    return humanPresent
      ? 'A human support participant is connected directly. Arbio Station is not answering while this mode is selected.'
      : 'Direct human mode is selected, but no human support participant has joined yet. Arbio Station is not answering while you wait.';
  }
  if (snapshot.mode === 'translated') {
    return humanPresent
      ? 'A human support participant is connected. You should hear translated speech by default.'
      : 'Translated human mode is selected, but no human support participant has joined yet. Translation can start after they join.';
  }
  return null;
}

export function participantLabel(role: Role | 'arbio-station' | 'system'): string {
  if (role === 'guest') return 'Guest';
  if (role === 'human') return 'Human support';
  if (role === 'operator') return 'Operator';
  if (role === 'arbio-station') return 'Arbio Station';
  return 'System';
}
