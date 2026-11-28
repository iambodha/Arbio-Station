import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { Language, ProviderHealth, SessionSnapshot } from '@arbio-station/voice-protocol';
import { fetchHealth, fetchUnits } from '@arbio-station/voice-client/lib/api';
import type { UnitCatalogItem } from '@arbio-station/voice-client/lib/protocol';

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
  { value: 'fr', label: 'French' }
];

export const FEATURED_LINDENHOF_UNIT_IDS = [
  'unt-a80ad179fd0b',
  'unt-04d1cfc2733a',
  'unt-6afae923ccc8',
  'unt-f781c5368a2e'
] as const;

export const DEFAULT_UNIT_OPTIONS: UnitCatalogItem[] = [
  {
    unitId: 'unt-a80ad179fd0b',
    name: 'Lindenhof Loft 31',
    city: 'Berlin',
    buildingId: 'bld-lindenhof',
    buildingName: 'Lindenhof',
    propertyName: 'Lindenhof Berlin',
    situationIds: ['S01', 'S04']
  },
  {
    unitId: 'unt-04d1cfc2733a',
    name: 'Lindenhof Studio 11',
    city: 'Berlin',
    buildingId: 'bld-lindenhof',
    buildingName: 'Lindenhof',
    propertyName: 'Lindenhof Berlin',
    situationIds: ['S02']
  },
  {
    unitId: 'unt-6afae923ccc8',
    name: 'Lindenhof Balcony 21',
    city: 'Berlin',
    buildingId: 'bld-lindenhof',
    buildingName: 'Lindenhof',
    propertyName: 'Lindenhof Berlin',
    situationIds: ['S04', 'S08']
  },
  {
    unitId: 'unt-f781c5368a2e',
    name: 'Lindenhof Garden Flat 02',
    city: 'Berlin',
    buildingId: 'bld-lindenhof',
    buildingName: 'Lindenhof',
    propertyName: 'Lindenhof Berlin',
    situationIds: ['S11']
  },
  {
    unitId: 'kastanienhof-3b',
    name: 'Kastanienhof 3B',
    city: 'Berlin',
    buildingId: 'kastanienhof',
    buildingName: 'Kastanienhof',
    situationIds: []
  }
];

export function partitionUnitCatalog(units: UnitCatalogItem[]): {
  featured: UnitCatalogItem[];
  others: UnitCatalogItem[];
} {
  const byId = new Map<string, UnitCatalogItem>();
  for (const unit of units) {
    if (!byId.has(unit.unitId)) byId.set(unit.unitId, unit);
  }
  const featured: UnitCatalogItem[] = [];
  const featuredSet = new Set<string>(FEATURED_LINDENHOF_UNIT_IDS);
  for (const id of FEATURED_LINDENHOF_UNIT_IDS) {
    const unit = byId.get(id);
    if (unit) featured.push(unit);
  }
  const others: UnitCatalogItem[] = [];
  const kastanienhof = byId.get('kastanienhof-3b');
  if (kastanienhof) others.push(kastanienhof);
  for (const unit of byId.values()) {
    if (featuredSet.has(unit.unitId) || unit.unitId === 'kastanienhof-3b') continue;
    others.push(unit);
  }
  return { featured, others };
}

export function formatUnitOptionLabel(unit: UnitCatalogItem): string {
  const parts = [`${unit.name} (${unit.city})`];
  if (unit.activeGuestFirstName) parts.push(`Stay: ${unit.activeGuestFirstName}`);
  if (unit.situationIds.length > 0) parts.push(`[${unit.situationIds.join(', ')}]`);
  return parts.join(' · ');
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
  const [units, setUnits] = useState<UnitCatalogItem[]>(DEFAULT_UNIT_OPTIONS);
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

    fetchUnits()
      .then((response) => {
        if (!cancelled && response.units.length > 0) {
          setUnits(response.units);
        }
      })
      .catch(() => {
        // Silently retain DEFAULT_UNIT_OPTIONS fallback.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const { featured, others } = useMemo(() => partitionUnitCatalog(units), [units]);
  const selectedUnit = useMemo(() => units.find((item) => item.unitId === unitId) ?? null, [units, unitId]);

  const handleUnitChange = (nextUnitId: string): void => {
    setUnitId(nextUnitId);
    const matched = units.find((item) => item.unitId === nextUnitId);
    setReservationId(matched?.activeReservationId ?? '');
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (busy) return;
    const payload: SessionCreationInput = { language, humanLanguage, transport };
    if (unitId) payload.unitId = unitId;
    const trimmedReservation = reservationId.trim();
    if (trimmedReservation) payload.reservationId = trimmedReservation;
    void onSubmit(payload);
  };

  const vonageSelectable = vonageAvailability === 'available' && !busy;

  return (
    <form className="session-create-form" onSubmit={submit}>
      <div className="new-session-grid">
        <label className="unit-picker-field">
          Apartment / Unit
          <select value={unitId} disabled={busy} onChange={(event) => handleUnitChange(event.target.value)}>
            <option value="">Default apartment (Kastanienhof 3B)</option>
            {featured.length > 0 ? (
              <optgroup label="Featured — Lindenhof Berlin">
                {featured.map((unit) => (
                  <option key={unit.unitId} value={unit.unitId}>
                    {formatUnitOptionLabel(unit)}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {others.length > 0 ? (
              <optgroup label="Other Arbio & Demo Units">
                {others.map((unit) => (
                  <option key={unit.unitId} value={unit.unitId}>
                    {formatUnitOptionLabel(unit)}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        <label>
          Reservation ID (optional)
          <input
            type="text"
            value={reservationId}
            disabled={busy}
            maxLength={120}
            placeholder="Auto-filled from active stay"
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
      {selectedUnit ? (
        <p className="unit-picker-meta">
          Selected: <strong>{selectedUnit.name}</strong> ({selectedUnit.unitId})
          {selectedUnit.buildingName ? ` · Building: ${selectedUnit.buildingName}` : ''}
          {selectedUnit.activeReservationId ? ` · Active reservation: ${selectedUnit.activeReservationId}` : ''}
          {selectedUnit.situationIds.length > 0 ? ` · Scenarios: ${selectedUnit.situationIds.join(', ')}` : ''}
        </p>
      ) : null}
      <p className="transport-note" role="status">{availabilityText(vonageAvailability)}</p>
      <button type="submit" className={`button ${submitVariant}`} disabled={busy}>{submitLabel}</button>
      {error ? <p className="status-text error" role="alert">{error}</p> : null}
    </form>
  );
}
