import { z } from 'zod';
import type { JobRecord } from '../data/schemas.js';
import { PrioritySchema } from '../domain/enums.js';

/** Closest standard job types in the cleaning and repair plan (HOW_WE_WORK §7.2). */
export const StandardJobTypeSchema = z.enum([
  'departure_cleaning',
  'extra_cleaning',
  'repair',
  'lock_batteries',
  'deliver_item',
  'inspection',
]);
export type StandardJobType = z.infer<typeof StandardJobTypeSchema>;

/** A job in the cleaning and repair plan, as the core sees it. */
export const JobSchema = z.object({
  jobId: z.number().int(),
  unitId: z.string(),
  reservationId: z.string().nullable(),
  name: z.string(),
  type: StandardJobTypeSchema,
  department: z.enum(['housekeeping', 'maintenance']),
  /** 'cancelled' does not exist in the pack's plan; our plan adds it so removals stay visible. */
  status: z.enum(['not_started', 'finished', 'cancelled']),
  scheduledDate: z.iso.date().nullable(),
  scheduledTime: z.string().nullable(),
  finishedAt: z.string().nullable(),
  assignees: z.array(z.string()),
  notes: z.string().nullable(),
  priority: PrioritySchema.nullable(),
  dueDate: z.iso.date().nullable(),
});
export type Job = z.infer<typeof JobSchema>;

export const DEPARTMENT_OF: Readonly<Record<StandardJobType, Job['department']>> = {
  departure_cleaning: 'housekeeping',
  extra_cleaning: 'housekeeping',
  repair: 'maintenance',
  lock_batteries: 'maintenance',
  deliver_item: 'maintenance',
  inspection: 'maintenance',
};

/** The pack has no job type field; we infer the closest standard type from name and department. */
export const inferJobType = (record: Pick<JobRecord, 'name' | 'department'>): StandardJobType => {
  const name = record.name.toLowerCase();
  if (name.startsWith('departure clean')) return 'departure_cleaning';
  if (record.department === 'housekeeping') return 'extra_cleaning';
  if (name.includes('batter')) return 'lock_batteries';
  if (name.startsWith('bring') || name.startsWith('deliver')) return 'deliver_item';
  return 'repair';
};

export const jobFromRecord = (record: JobRecord): Job => ({
  jobId: record.jobId,
  unitId: record.unitResourceId,
  reservationId: record.reservationResourceId,
  name: record.name,
  type: inferJobType(record),
  department: record.department,
  status: record.status,
  scheduledDate: record.scheduledDate,
  scheduledTime: record.scheduledTime,
  finishedAt: record.finishedAt,
  assignees: [...record.assignees],
  notes: record.notes,
  priority: null,
  dueDate: null,
});
