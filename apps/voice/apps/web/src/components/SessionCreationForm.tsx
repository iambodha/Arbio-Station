import { useEffect, useState, type FormEvent } from 'react';
import { unitIdParamSchema, type Language, type ProviderHealth, type SessionSnapshot } from '@arbio-station/voice-contracts';
import { fetchHealth } from '../lib/api';

export interface SessionCreationInput {
  language: Language;
  humanLanguage: Language;
  transport: SessionSnapshot['transport'];
  unitId?: string;
  reservationId?: string;
}

export const sessionLanguageOptions: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'de', label: 'German' },
  { value: 'fr', label: 'French' },
  { value: 'it', label: 'Italian' }
];

export type UnitIdInputResult = { ok: true; unitId?: string } | { ok: false; message: string };

/**
 * The optional free-text unit id. Blank means "server default apartment"; anything else
 * must satisfy the shared `unitIdParamSchema` so the server never sees a malformed id.
 */
export function parseUnitIdInput(raw: string): UnitIdInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  const parsed = unitIdParamSchema.safeParse(trimmed);
  if (!parsed.success) {
    return { ok: false, message: 'Unit ID may only contain letters, digits, ".", "_" and "-" (max 80 characters).' };
  }
  return { ok: true, unitId: parsed.data };
}

export function vonageConfigured(providers: ProviderHealth[]): boolean {
  return providers.some((provider) => provider.id === 'vonage-room' && provider.configured);
}

type VonageAvailability = 'loading' | 'available' | 'unavailable' | 'unknown';

function availabilityText(availability: VonageAvailability): string {
  if (availability === 'loading') return 'Checking whether Vonage is configured on the local API…';
  if (availability === 'available') return 'Vonage is configured. Configuration is not proof of live room media success.';
  if (availability === 'unavailable') return 'Vonage is not configured on the local API. Local WebRTC remains available.';
  return 'Vonage availability could not be checked. Choose local WebRTC unless the operator verifies configuration.';
}

/**
 * Explicit room setup shared by initial creation and replacement sessions.
 * Local WebRTC is the always available baseline; Vonage is selectable only when
 * static server health says the room adapter is configured.
 */
export function SessionCreationForm({
  busy,
  error,
  submitLabel,
  submitVariant = 'primary',
  onSubmit
}: {
  busy: boolean;
  error: string | null;
  submitLabel: string;
  submitVariant?: 'primary' | 'secondary';
  onSubmit: (input: SessionCreationInput) => void | Promise<void>;
}) {
  const [language, setLanguage] = useState<Language>('en');
  const [humanLanguage, setHumanLanguage] = useState<Language>('de');
  const [transport, setTransport] = useState<SessionSnapshot['transport']>('local');
  const [unitId, setUnitId] = useState<string>('');
  const [reservationId, setReservationId] = useState<string>('');
  const [vonageAvailability, setVonageAvailability] = useState<VonageAvailability>('loading');

  useEffect(() => {
    let cancelled = false;
    fetchHealth()
      .then((health) => {
        if (!cancelled) setVonageAvailability(vonageConfigured(health.providers) ? 'available' : 'unavailable');
      })
      .catch(() => {
        if (!cancelled) setVonageAvailability('unknown');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const unitIdResult = parseUnitIdInput(unitId);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (busy || !unitIdResult.ok) return;
    const payload: SessionCreationInput = { language, humanLanguage, transport };
    if (unitIdResult.unitId) payload.unitId = unitIdResult.unitId;
    const trimmedReservation = reservationId.trim();
    if (trimmedReservation) payload.reservationId = trimmedReservation;
    void onSubmit(payload);
  };

  const vonageSelectable = vonageAvailability === 'available' && !busy;

  return (
    <form className="session-create-form" onSubmit={submit}>
      <div className="new-session-grid">
        <label>
          Unit ID (optional)
          <input
            type="text"
            value={unitId}
            disabled={busy}
            maxLength={80}
            placeholder="Default apartment"
            aria-invalid={!unitIdResult.ok}
            onChange={(event) => setUnitId(event.target.value)}
          />
        </label>
        <label>
          Reservation ID (optional)
          <input
            type="text"
            value={reservationId}
            disabled={busy}
            maxLength={120}
            onChange={(event) => setReservationId(event.target.value)}
          />
        </label>
        <label>
          Guest language
          <select value={language} disabled={busy} onChange={(event) => setLanguage(event.target.value as Language)}>
            {sessionLanguageOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>
          Human support language
          <select value={humanLanguage} disabled={busy} onChange={(event) => setHumanLanguage(event.target.value as Language)}>
            {sessionLanguageOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>
          Original-audio transport
          <select
            value={transport}
            disabled={busy}
            onChange={(event) => setTransport(event.target.value === 'vonage' ? 'vonage' : 'local')}
          >
            <option value="local">Local WebRTC</option>
            <option value="vonage" disabled={!vonageSelectable}>Vonage audio room</option>
          </select>
        </label>
      </div>
      {!unitIdResult.ok ? <p className="status-text error" role="alert">{unitIdResult.message}</p> : null}
      <p className="transport-note" role="status">{availabilityText(vonageAvailability)}</p>
      <button type="submit" className={`button ${submitVariant}`} disabled={busy || !unitIdResult.ok}>{submitLabel}</button>
      {error ? <p className="status-text error" role="alert">{error}</p> : null}
    </form>
  );
}
