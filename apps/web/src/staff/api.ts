import { ApiClientError, createStaffClient, type StaffClient } from '@arbio-station/api-client';
import { API_URL } from '../clients/api/config';

export const staff: StaffClient = createStaffClient({ baseUrl: API_URL });

export const errorText = (e: unknown): string =>
  e instanceof ApiClientError ? e.message || e.code : e instanceof Error ? e.message : String(e);
export const errorCode = (e: unknown): string | null => (e instanceof ApiClientError ? e.code : null);
export const errorStatus = (e: unknown): number | null => (e instanceof ApiClientError ? e.status : null);

export const isLead = (roles: readonly string[] | undefined) => !!roles?.includes('lead');

export const TEAM_LABEL: Record<string, string> = {
  guest_comm_de_at: 'Guest Communication DE/AT', property_management_de: 'Property Management DE',
  property_management_at: 'Property Management AT', guest_experience: 'Guest Experience', central_ops: 'Central Ops', finops: 'FinOps',
};
export const teamLabel = (t: string | null | undefined) => (t ? TEAM_LABEL[t] ?? t : '—');

const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
export const when = (iso: string | null | undefined) => (iso ? fmt.format(new Date(iso)) : '—');

/** Demo presets (Europe/Berlin, CET = UTC+1 on 28 Nov 2026). */
export const DEMO_PRESETS: readonly { label: string; until: string }[] = [
  { label: '10:40', until: '2026-11-28T10:40:00+01:00' },
  { label: '12:00', until: '2026-11-28T12:00:00+01:00' },
  { label: '18:30', until: '2026-11-28T18:30:00+01:00' },
  { label: '23:40', until: '2026-11-28T23:40:00+01:00' },
];
/** `<input type="datetime-local">` value (Berlin wall time) → ISO with the Berlin offset in late November. */
export const berlinLocalToIso = (local: string) => `${local.length === 16 ? `${local}:00` : local}+01:00`;
