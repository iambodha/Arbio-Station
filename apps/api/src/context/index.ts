/**
 * Public interface of the context engine (W1). Route wiring (routes.ts) follows the Express port.
 */
export {
  type Audience,
  audienceOf,
  requireScopes,
  sourceAccessFilter,
  sourceExpired,
  visibilityFilter,
} from './audience.js';
export { EvidenceServiceError } from './errors.js';
export {
  type Anchors,
  type CaseAnchorResolver,
  type CaseAnchors,
  type CaseAuthorizer,
  type ContextService,
  type ContextServiceDeps,
  createContextService,
  type EvidenceKind,
  kindOfSourceType,
  type LinkEvidenceInput,
  legacyTicketTreeAnchors,
  noCaseAnchors,
  type PageOptions,
  type RankTarget,
  type RetrievalHit,
  type RetrievalQuery,
  type RetrievalSignals,
} from './service.js';
export {
  loadPackFromSql,
  loadSqlArbioDataSource,
  SqlDataSourceError,
  type SqlDataSourceOptions,
} from './sql-data-source.js';
export { matchedTerms, queryTerms, tsQueryText } from './text-query.js';
