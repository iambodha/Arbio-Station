import type { Composition } from '../composition.js';
import { createGuestService, type GuestServiceDeps } from './service.js';

/** Reuse the application's authoritative case/context services; never create a second core. */
export const createGuestServiceFromCore = (
  core: Pick<Composition, 'cases' | 'context'>,
  deps: Omit<GuestServiceDeps, 'cases' | 'context'>,
) => createGuestService({ ...deps, cases: core.cases, context: core.context });
