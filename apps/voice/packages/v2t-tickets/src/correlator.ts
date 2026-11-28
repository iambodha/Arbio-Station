import {
  caseCategorySchema,
  type CaseCategory,
  type GuestCase,
  type ParentTicket
} from '@arbio-station/voice-contracts';
import type { CorrelationMatch, CorrelatorLookupOptions } from './types.js';

export const BUILDING_CORRELATABLE_CATEGORIES: ReadonlySet<CaseCategory> = new Set<CaseCategory>([
  'heating-hot-water',
  'water-leak',
  'electricity',
  'internet-tv',
  'noise-neighbours',
  'pests',
  'safety'
]);

const SUPPLIER_FACT_KEYS = new Set(['supplier', 'provider', 'isp', 'vendor', 'carrier', 'utility']);

const CATEGORY_KEYWORDS: ReadonlyArray<[CaseCategory, RegExp]> = [
  ['heating-hot-water', /\b(heat(?:ing)?|hot\s*water|boiler|radiator|f\.?28|cold\s*shower|thermostat)\b/i],
  ['water-leak', /\b(water\s*leak|leak(?:ing|age)?|flood(?:ing)?|drip(?:ping)?|pipe\s*burst)\b/i],
  ['electricity', /\b(electric(?:ity|al)?|power\s*(?:out|cut|loss)|breaker|fuse\s*box|blackout)\b/i],
  ['internet-tv', /\b(wi-?fi|internet|router|fritz!?box|vodafone|fiber|outage|tv|broadband|modem)\b/i],
  ['noise-neighbours', /\b(noise|loud\s*music|party|neighbou?r|police|quiet\s*hours)\b/i],
  ['pests', /\b(pest|bed\s*bug|bedbug|cockroach|insect|bite|vermin|rodent)\b/i],
  ['safety', /\b(smoke\s*(?:alarm|detector)|gas\s*smell|fire|carbon\s*monoxide|injury|emergency)\b/i],
  ['access', /\b(lock(?:ed)?\s*out|smart\s*lock|key\s*box|keypad|door\s*code|access\s*code|check-?in\s*code)\b/i],
  ['cleanliness', /\b(clean(?:ing|er|liness)?|mould|mold|dirty|towel|trash|beds?\s*not\s*made|linen)\b/i],
  ['supplies', /\b(suppl(?:y|ies)|toilet\s*paper|coffee|soap|shampoo|cot|high\s*chair)\b/i],
  ['appliance', /\b(washing\s*machine|dishwasher|fridge|oven|stove|dryer|microwave|appliance|defekt)\b/i],
  ['booking', /\b(check-?out|check-?in|extend|extension|booking|double\s*book|pet|dog|cancel)\b/i],
  ['billing', /\b(refund|invoice|compensation|billing|charge|receipt|payment)\b/i],
  ['information', /\b(question|how\s*to|where\s*is|house\s*rules|parking|transport)\b/i]
];

const CATEGORY_TAG_RE = /\[category:([a-z-]+)\]/i;

export function isTicketOpen(ticket: ParentTicket): boolean {
  return ticket.status !== 'resolved' && ticket.status !== 'closed';
}

function lookupCase(caseId: string, options?: CorrelatorLookupOptions): GuestCase | undefined {
  if (options?.getCaseById) return options.getCaseById(caseId);
  if (options?.casesById) return options.casesById.get(caseId);
  return undefined;
}

export function getTicketLinkedCases(
  ticket: ParentTicket,
  options?: CorrelatorLookupOptions
): GuestCase[] {
  const result: GuestCase[] = [];
  for (const id of ticket.caseIds) {
    const found = lookupCase(id, options);
    if (found) result.push(found);
  }
  return result;
}

export function getTicketUnitIds(
  ticket: ParentTicket,
  options?: CorrelatorLookupOptions
): Set<string> {
  const units = new Set<string>([ticket.unitId]);
  for (const linkedCase of getTicketLinkedCases(ticket, options)) {
    units.add(linkedCase.unitId);
  }
  return units;
}

export function inferTicketCategory(
  ticket: ParentTicket,
  options?: CorrelatorLookupOptions
): CaseCategory | undefined {
  const linkedCases = getTicketLinkedCases(ticket, options);
  if (linkedCases.length > 0 && linkedCases[0]) {
    return linkedCases[0].category;
  }

  // Check explicit internal metadata tag emitted by TicketService on ticket creation.
  for (const event of ticket.timeline) {
    const match = CATEGORY_TAG_RE.exec(event.text);
    if (match?.[1]) {
      const parsed = caseCategorySchema.safeParse(match[1].toLowerCase());
      if (parsed.success) return parsed.data;
    }
  }

  // Fallback keyword classification for standalone tickets without stored GuestCases.
  const corpus = [
    ticket.title,
    ...ticket.subTickets.map((s) => `${s.title} ${s.summary}`),
    ...ticket.timeline.slice(0, 5).map((e) => e.text)
  ].join(' ');

  for (const [category, pattern] of CATEGORY_KEYWORDS) {
    if (pattern.test(corpus)) return category;
  }

  return undefined;
}

export function extractCaseSupplier(guestCase: GuestCase): string | undefined {
  for (const fact of guestCase.facts) {
    if (SUPPLIER_FACT_KEYS.has(fact.key.trim().toLowerCase())) {
      const normalized = fact.value.trim().toLowerCase();
      if (normalized.length > 0) return normalized;
    }
  }
  return undefined;
}

function getTicketSuppliers(ticket: ParentTicket, options?: CorrelatorLookupOptions): Set<string> {
  const suppliers = new Set<string>();
  for (const linkedCase of getTicketLinkedCases(ticket, options)) {
    const s = extractCaseSupplier(linkedCase);
    if (s) suppliers.add(s);
  }
  return suppliers;
}

function normalizeCity(city: string): string {
  return city.trim().toLowerCase();
}

function sortByRecentUpdate(tickets: ParentTicket[]): ParentTicket[] {
  return [...tickets].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Finds an existing open Parent Ticket that correlates with an incoming GuestCase:
 *  1. Same unitId + same category -> 'update-unit' (prevents duplicate tickets on callback)
 *  2. Different unitId in same buildingId + same building-level category -> 'widen-to-building'
 *  3. Same city + different unitId + shared supplier or internet-tv outage -> 'widen-to-supplier'
 */
export function findCorrelatedTicket(
  existingTickets: readonly ParentTicket[],
  incomingCase: GuestCase,
  incomingBuildingId?: string,
  options?: CorrelatorLookupOptions
): CorrelationMatch | null {
  const openTickets = sortByRecentUpdate(existingTickets.filter(isTicketOpen));
  if (openTickets.length === 0) return null;

  // Priority 1: Exact same unit + same category
  for (const ticket of openTickets) {
    const ticketUnits = getTicketUnitIds(ticket, options);
    const ticketCategory = inferTicketCategory(ticket, options);
    if (ticketUnits.has(incomingCase.unitId) && ticketCategory === incomingCase.category) {
      return {
        match: ticket,
        action: 'update-unit',
        reason: `Open ticket ${ticket.id} already tracks ${incomingCase.category} for unit ${incomingCase.unitId}`
      };
    }
  }

  // Priority 2: Different unit in the SAME building + same building-correlatable category
  if (incomingBuildingId && BUILDING_CORRELATABLE_CATEGORIES.has(incomingCase.category)) {
    for (const ticket of openTickets) {
      const ticketBuildingId = ticket.buildingOccupancy?.buildingId;
      if (!ticketBuildingId || ticketBuildingId !== incomingBuildingId) continue;

      const ticketUnits = getTicketUnitIds(ticket, options);
      if (ticketUnits.has(incomingCase.unitId)) continue;

      const ticketCategory = inferTicketCategory(ticket, options);
      if (ticketCategory === incomingCase.category) {
        return {
          match: ticket,
          action: 'widen-to-building',
          reason: `Second unit (${incomingCase.unitId}) in building ${incomingBuildingId} reported ${incomingCase.category} while ticket ${ticket.id} is open`
        };
      }
    }
  }

  // Priority 3: Same city + different unit + supplier / internet-tv multi-unit issue
  const incomingCity = normalizeCity(incomingCase.city);
  const incomingSupplier = extractCaseSupplier(incomingCase);

  for (const ticket of openTickets) {
    if (normalizeCity(ticket.city) !== incomingCity) continue;

    const ticketUnits = getTicketUnitIds(ticket, options);
    if (ticketUnits.has(incomingCase.unitId)) continue;

    const ticketCategory = inferTicketCategory(ticket, options);
    const ticketSuppliers = getTicketSuppliers(ticket, options);

    const sameInternetOutage =
      incomingCase.category === 'internet-tv' && ticketCategory === 'internet-tv';

    const sharedSupplierFact =
      incomingSupplier !== undefined && ticketSuppliers.has(incomingSupplier);

    const explicitSupplierScope =
      (incomingCase.scope === 'supplier' || ticket.scope === 'supplier') &&
      ticketCategory === incomingCase.category;

    if (sameInternetOutage || sharedSupplierFact || explicitSupplierScope) {
      return {
        match: ticket,
        action: 'widen-to-supplier',
        reason: `Multi-unit ${sharedSupplierFact ? `supplier (${incomingSupplier})` : incomingCase.category} issue across ${incomingCase.city} (${ticket.unitId} and ${incomingCase.unitId})`
      };
    }
  }

  return null;
}
