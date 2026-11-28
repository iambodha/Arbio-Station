import type { CaseCategory } from '@arbio-station/voice-contracts';
import type { GuestStage } from '../domain/stage';

export type UploadRef = { id: string; url: string; kind: 'image' | 'video'; name: string };
export type GuestQuestion = {
  id: string; kind: 'allow_entry' | 'confirm_fixed' | 'accept_move' | 'accept_compensation' | 'pick_slot' | 'pay';
  prompt: string; detail?: string; options: { id: string; label: string; primary?: boolean; kind?: 'accept' | 'decline' | 'other' }[];
  proposed: boolean; answeredOptionId?: string; answeredAt?: string;
  /** The window the guest proposed with an 'other' option (local day + HH:mm in the unit's zone). */
  answeredWindow?: GuestWindow;
};
export type GuestWindow = { day: string; from: string; to: string };
export type GuestCaseView = {
  id: string; reservationId: string; title: string; category: CaseCategory; stage: GuestStage;
  ownerLabel: string; nextMoment: { text: string; at?: string } | null; createdAt: string; updatedAt: string;
  updates: { at: string; text: string }[]; photos: UploadRef[]; question: GuestQuestion | null; urgent: boolean;
};
export type GuestAction = { questionId: string; optionId: string; note?: string; window?: GuestWindow };
export type NewCaseInput = {
  reservationId: string; category: CaseCategory; description: string; photos: UploadRef[];
  urgency: 'emergency' | 'urgent' | 'today' | 'can_wait'; selfFixTried: string[];
};
export type Notice = {
  id: string; scope: 'unit' | 'building' | 'property' | 'city'; severity: 'info' | 'disruption' | 'safety';
  title: string; whatToDo: string; startsAt: string; expectedEnd: string | null; updatedAt: string;
};
export type StayRequestKind = 'late_checkout' | 'early_checkin' | 'extend' | 'parking' | 'item' | 'pet' | 'luggage' | 'invoice' | 'change_booking';
export type StayRequest = {
  id: string; reservationId: string; kind: StayRequestKind; title: string;
  status: 'draft' | 'requested' | 'available' | 'unavailable' | 'awaiting_payment' | 'confirmed' | 'declined';
  price: { amount: number; currency: 'EUR'; proposed: boolean } | null; detail: string; payload: Record<string, unknown>; updatedAt: string;
};
export type HistoryEntry = { id: string; at: string; type: 'issue' | 'request' | 'decision' | 'notice' | 'code' | 'conversation' | 'photo'; title: string; detail?: string; link?: string };
export type AppNotification = { id: string; at: string; title: string; body: string; link: string; read: boolean; kind: 'stage' | 'action' | 'notice' | 'code' | 'reply' };
export type DeviceStatus = {
  online: boolean; micMuted: boolean; lastSeenAt: string; temperatureC?: number; humidityPct?: number; loudnessDb?: number;
  quietHours: { from: '22:00'; to: '07:00' }; backupKey?: { state: 'in_place' | 'taken' | 'returned'; at: string };
};

export interface TicketServiceClient {
  listCases(reservationId: string): Promise<GuestCaseView[]>;
  getCase(caseId: string): Promise<GuestCaseView | null>;
  submitGuestAction(caseId: string, action: GuestAction): Promise<GuestCaseView>;
  createCase(input: NewCaseInput): Promise<GuestCaseView>;
  reopenCase(caseId: string, note: string): Promise<GuestCaseView>;
}
export interface RequestsClient {
  list(reservationId: string): Promise<StayRequest[]>;
  create(reservationId: string, kind: StayRequestKind, payload: Record<string, unknown>): Promise<StayRequest>;
  respond(requestId: string, response: 'accept' | 'decline' | 'pay'): Promise<StayRequest>;
}
export interface NoticesClient { listForReservation(reservationId: string): Promise<Notice[]> }
export interface HistoryClient { list(reservationId: string): Promise<HistoryEntry[]> }
export interface DeviceClient { getStatus(unitId: string): Promise<DeviceStatus | null> } // null = no device in this unit
export interface UploadClient { upload(file: File): Promise<UploadRef> }
export interface NotificationClient {
  list(reservationId: string): Promise<AppNotification[]>;
  markRead(id: string): Promise<void>;
  subscribe(cb: () => void): () => void;
}
