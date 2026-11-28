import type { StaffMember } from '../config/staff.js';
import type { TimeWindow } from '../config/teams.js';
import { addDays, addMinutes, fromLocal, toLocal } from '../shared/time.js';

/**
 * People's duty (shift) intervals from config.staff (people.json). Regular hours and on-call
 * hours both count as on duty; windows that touch (23:00–24:00 then 00:00–07:00) are one shift.
 */
export interface DutyInterval {
  readonly start: Date;
  readonly end: Date;
}

const windowsOn = (member: StaffMember, windows: readonly TimeWindow[], date: string) => {
  const weekday = toLocal(fromLocal(date, '12:00', member.timeZone), member.timeZone).weekday;
  return windows
    .filter((w) => w.days.includes(weekday))
    .map((w) => ({
      start: fromLocal(date, w.from, member.timeZone),
      end:
        w.to === '24:00'
          ? fromLocal(addDays(date, 1), '00:00', member.timeZone)
          : fromLocal(date, w.to, member.timeZone),
    }));
};

/** Merged duty intervals from two days before `around` to three days after it. */
export const dutyIntervals = (member: StaffMember, around: Date): readonly DutyInterval[] => {
  const today = toLocal(around, member.timeZone).date;
  const raw: DutyInterval[] = [];
  for (let d = -2; d <= 3; d++) {
    const date = addDays(today, d);
    raw.push(...windowsOn(member, member.regular, date), ...windowsOn(member, member.onCall, date));
  }
  raw.sort((a, b) => a.start.getTime() - b.start.getTime());
  const merged: DutyInterval[] = [];
  for (const i of raw) {
    const last = merged.at(-1);
    if (last && i.start.getTime() <= last.end.getTime()) {
      if (i.end.getTime() > last.end.getTime()) merged[merged.length - 1] = { ...last, end: i.end };
    } else {
      merged.push(i);
    }
  }
  return merged;
};

export const isOnDuty = (member: StaffMember, at: Date): boolean =>
  dutyIntervals(member, at).some(
    (i) => i.start.getTime() <= at.getTime() && at.getTime() < i.end.getTime(),
  );

/**
 * The shift end to prompt for at `now`: the person goes off duty within `promptMinutes`, or
 * went off duty less than `promptMinutes` ago (so a late tick still prompts). Else null.
 */
export const shiftEndToPrompt = (
  member: StaffMember,
  now: Date,
  promptMinutes: number,
): Date | null => {
  const t = now.getTime();
  const intervals = dutyIntervals(member, now);
  const current = intervals.find((i) => i.start.getTime() <= t && t < i.end.getTime());
  if (current) {
    return t >= addMinutes(current.end, -promptMinutes).getTime() ? current.end : null;
  }
  const ended = intervals.find(
    (i) => i.end.getTime() <= t && t < addMinutes(i.end, promptMinutes).getTime(),
  );
  return ended?.end ?? null;
};
