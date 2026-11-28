import type { Actor } from '../src/domain/common.js';

/** More staff actors (people.json via config/staff.ts), as the API would build them. */
export const tomas: Actor = {
  source: 'staff',
  staffId: 'tomas.ribeiro',
  team: 'guest_comm_de_at',
  roles: [],
};

export const aylin: Actor = {
  source: 'staff',
  staffId: 'aylin.demir',
  team: 'guest_comm_de_at',
  roles: [],
};

export const stefan: Actor = {
  source: 'staff',
  staffId: 'stefan.huber',
  team: 'property_management_at',
  roles: [],
};

/** A second Property Management Berlin member (demo account, not in people.json). */
export const pmColleague: Actor = {
  source: 'staff',
  staffId: 'pm.colleague',
  team: 'property_management_de',
  roles: [],
};

/** A Guest Communication lead (people.json has none; demo account for lead-only rules). */
export const gcLead: Actor = {
  source: 'staff',
  staffId: 'gc.lead',
  team: 'guest_comm_de_at',
  roles: ['lead'],
};
