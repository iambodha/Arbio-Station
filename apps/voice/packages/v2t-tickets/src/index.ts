export * from './types.js';
export { STORE_FILE_NAME, TicketStore } from './store.js';
export {
  BUILDING_CORRELATABLE_CATEGORIES,
  extractCaseSupplier,
  findCorrelatedTicket,
  getTicketLinkedCases,
  getTicketUnitIds,
  inferTicketCategory,
  isTicketOpen
} from './correlator.js';
export { replayNextSituationEvent } from './replay.js';
export {
  buildAutoKbProposalFromTicket,
  draftKbUpdateFromTicket,
  evaluateKbQualityDeterministic,
  inferTargetLayerFromScope,
  type DeterministicKbGateResult
} from './kb-loop.js';
export {
  createTicketService,
  TicketService,
  type TicketServiceOptions
} from './service.js';
