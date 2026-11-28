import { useEffect, useState } from 'react';
import type { BackupCodes } from '@arbio-station/api-client';
import { guestClientFor } from '../../clients/api/tickets';
import { Button } from '@arbio-station/ui';
import { StatusDot } from '@arbio-station/ui';

/**
 * With a guest token: once a person approved it (`backupCodeReady`), the guest can show the backup code.
 * The code lives in component state only: never stored, logged or sent anywhere.
 */
export function BackupCode({ reservationId }: { reservationId: string }) {
  const [ready, setReady] = useState(false);
  const [codes, setCodes] = useState<BackupCodes['codes'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const client = guestClientFor(reservationId);
    if (!client) return;
    let live = true;
    const load = () => client.status().then(s => { if (live) setReady(s.backupCodeReady); }, () => undefined);
    void load();
    const id = setInterval(() => void load(), 5000);
    return () => { live = false; clearInterval(id); };
  }, [reservationId]);

  if (!ready && !codes) return null;
  const show = () => {
    const client = guestClientFor(reservationId);
    if (!client || busy) return;
    setBusy(true); setError(null);
    client.backupCode().then(r => setCodes(r.codes), (e: unknown) => setError(e instanceof Error ? e.message : 'Could not get the code')).finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col items-start gap-3 sm:items-center sm:text-center">
      <p className="ark-t-display-16 flex items-center gap-2.5"><StatusDot tone="lime" halo />Your backup door code is ready.</p>
      {codes ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {codes.map(c => (
            <li key={`${c.kind}:${c.resourceId}`} className="ark-t-display-24 tracking-widest" aria-label="Backup code">
              {c.code}{c.validUntil && <> <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">valid until {new Date(c.validUntil).toLocaleString()}</span></>}
            </li>
          ))}
          {codes.length === 0 && <li className="ark-t-display-14 text-[var(--ark-text-subtle)]">No code is valid right now. Please call us.</li>}
        </ul>
      ) : (
        <Button onClick={show} disabled={busy}>{busy ? 'Loading' : 'Show code'}</Button>
      )}
      {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
    </div>
  );
}
