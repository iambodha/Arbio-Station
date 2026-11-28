import type { CoreConfig } from '../config/index.js';
import type { Priority, TeamId } from '../domain/enums.js';
import { addMinutes } from '../shared/time.js';
import { endOfWorkingDay } from './availability.js';

/**
 * HOW_WE_WORK "How fast": urgent at once (5 min), high within 2 h, medium the same working
 * day of the team (end of its next working day when reported outside its hours), low 24 h.
 */
export const computeDueAt = (
  priority: Priority,
  from: Date,
  team: TeamId,
  config: CoreConfig,
): Date => {
  const rule = config.sla[priority];
  switch (rule.kind) {
    case 'minutes':
      return addMinutes(from, rule.minutes);
    case 'end_of_working_day':
      return endOfWorkingDay(config.teams[team], from);
  }
};
