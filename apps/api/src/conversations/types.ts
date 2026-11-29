import type {
  ConversationCreatedSchema,
  ConversationStatusSchema,
  CreateConversationRequestSchema,
  DeliveryEventsAckSchema,
  EndConversationRequestSchema,
  IdentityChallengeRequestSchema,
  IdentityChallengeResultSchema,
  RecordDeliveryEventsRequestSchema,
  RequestHandoffRequestSchema,
  SubmitTurnRequestSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import type { z } from 'zod';

/** Request/response bodies of the conversations operations (contract api/bodies.ts). */
export type CreateConversationRequest = z.infer<typeof CreateConversationRequestSchema>;
export type ConversationCreated = z.infer<typeof ConversationCreatedSchema>;
export type SubmitTurnRequest = z.infer<typeof SubmitTurnRequestSchema>;
export type TurnAck = z.infer<typeof TurnAckSchema>;
export type ConversationStatus = z.infer<typeof ConversationStatusSchema>;
export type IdentityChallengeRequest = z.infer<typeof IdentityChallengeRequestSchema>;
export type IdentityChallengeResult = z.infer<typeof IdentityChallengeResultSchema>;
export type RecordDeliveryEventsRequest = z.infer<typeof RecordDeliveryEventsRequestSchema>;
export type DeliveryEventsAck = z.infer<typeof DeliveryEventsAckSchema>;
export type RequestHandoffRequest = z.infer<typeof RequestHandoffRequestSchema>;
export type EndConversationRequest = z.infer<typeof EndConversationRequestSchema>;
