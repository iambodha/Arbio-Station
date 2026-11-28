import type { TeamAvailabilityRule, TimeWindow } from '../config/teams.js';
import type { Priority, TeamId } from '../domain/enums.js';
import { addDays, fromLocal, type TimeZone, toLocal } from '../shared/time.js';

export type AvailabilityMode = 'regular' | 'on_call' | 'off';

interface Interval {
  readonly start: Date;
  readonly end: Date;
}

const windowsOnDate = (
  windows: readonly TimeWindow[],
  date: string,
  tz: TimeZone,
): readonly Interval[] => {
  const weekday = toLocal(fromLocal(date, '12:00', tz), tz).weekday;
  return windows
    .filter((w) => w.days.includes(weekday))
    .map((w) => ({
      start: fromLocal(date, w.from, tz),
      end: w.to === '24:00' ? fromLocal(addDays(date, 1), '00:00', tz) : fromLocal(date, w.to, tz),
    }));
};

const contains = (i: Interval, at: Date): boolean =>
  i.start.getTime() <= at.getTime() && at.getTime() < i.end.getTime();

/** Regular windows from the day before `at` up to `days` days ahead, in time order. */
const upcomingRegularWindows = (
  rule: TeamAvailabilityRule,
  at: Date,
  days = 9,
): readonly Interval[] => {
  const today = toLocal(at, rule.timeZone).date;
  const out: Interval[] = [];
  for (let d = -1; d <= days; d++) {
    out.push(...windowsOnDate(rule.regular, addDays(today, d), rule.timeZone));
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
};

export const availabilityAt = (rule: TeamAvailabilityRule, at: Date): AvailabilityMode => {
  const today = toLocal(at, rule.timeZone).date;
  const check = (windows: readonly TimeWindow[]) =>
    [addDays(today, -1), today].some((d) =>
      windowsOnDate(windows, d, rule.timeZone).some((i) => contains(i, at)),
    );
  if (check(rule.regular)) return 'regular';
  if (check(rule.onCall)) return 'on_call';
  return 'off';
};

/** Can this team take work of this priority right now? On call only takes urgent/high. */
export const canTakeWork = (rule: TeamAvailabilityRule, at: Date, priority: Priority): boolean => {
  const mode = availabilityAt(rule, at);
  return (
    mode === 'regular' || (mode === 'on_call' && (priority === 'urgent' || priority === 'high'))
  );
};

/** Start of the next regular window (or `at` itself when the team is in one). */
export const nextRegularStart = (rule: TeamAvailabilityRule, at: Date): Date => {
  for (const w of upcomingRegularWindows(rule, at)) {
    if (contains(w, at)) return at;
    if (w.start.getTime() > at.getTime()) return w.start;
  }
  throw new Error(`Team ${rule.team} has no regular hours in the next days`);
};

/**
 * "Same working day": the end of the current regular window. Outside working hours,
 * the end of the next regular window (a medium case at 23:30 is due at the end of tomorrow).
 */
export const endOfWorkingDay = (rule: TeamAvailabilityRule, at: Date): Date => {
  for (const w of upcomingRegularWindows(rule, at)) {
    if (contains(w, at) || w.start.getTime() > at.getTime()) return w.end;
  }
  throw new Error(`Team ${rule.team} has no regular hours in the next days`);
};

export const teamRule = (
  teams: Readonly<Record<TeamId, TeamAvailabilityRule>>,
  team: TeamId,
): TeamAvailabilityRule => teams[team];
