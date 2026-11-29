/**
 * Public interface of the history / memory engine (W1). Route wiring (routes.ts) follows the
 * Express port.
 */
export {
  type ConversationSearch,
  type CreateFeedbackInput,
  createHistoryService,
  type HistoryService,
  type HistoryServiceDeps,
  type RecordResolutionInput,
  type ResolutionSearch,
} from './service.js';
