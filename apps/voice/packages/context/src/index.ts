/** Public-web concierge lookups (Tavily). Apartment facts come from the Arbio API, never from here. */
export {
  assertPublicQuery,
  clearTavilyCache,
  extractPublicPage,
  extractPublicPageWithFetch,
  safePublicHttpUrl,
  searchPublicWeb,
  searchPublicWebWithFetch
} from './adapters/tavily.js';
export type {
  FetchLike,
  PublicPageExtractOptions,
  PublicWebSearchOptions
} from './adapters/tavily.js';
export { ContextRepositoryError, isContextRepositoryError } from './errors.js';
export type { ContextErrorCode } from './errors.js';
