import type { Conversation, ConversationTurn, TimelineItem } from '@arbio-station/contracts';

const SPEAKER: Readonly<Record<ConversationTurn['speaker'], string>> = {
  guest: 'Guest',
  assistant: 'Station',
  staff: 'Staff',
  system: 'System',
};

/**
 * Transcript turns as `message` items of the staff case timeline (refs.turnId points into the
 * workspace's recentTurns; the text is the scrubbed original, the translation stays separate).
 */
export const caseTranscriptItems = (
  conversations: readonly Conversation[],
  turns: readonly ConversationTurn[],
): TimelineItem[] => {
  const channelOf = new Map(conversations.map((c) => [c.id, c.channel]));
  return turns
    .filter((t) => t.final)
    .map((t) => ({
      id: `${t.id}.${t.revision}`,
      at: t.acceptedAt,
      kind: 'message' as const,
      actor: t.speakerRef,
      onBehalfOf: null,
      title: `${SPEAKER[t.speaker]} (${(channelOf.get(t.conversationId) ?? 'conversation').replace('_', ' ')})`,
      detail: t.text.original.slice(0, 4000),
      refs: {
        eventType: null,
        turnId: t.id,
        actionId: null,
        approvalId: null,
        runId: null,
        evidenceIds: [],
      },
    }));
};
