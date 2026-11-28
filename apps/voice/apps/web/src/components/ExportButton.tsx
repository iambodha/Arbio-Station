import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadTranscriptExport } from '@arbio-station/voice-client/lib/api';

export function ExportTranscriptButton({ sessionId, token }: { sessionId: string; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  const exportTranscript = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await downloadTranscriptExport(sessionId, token);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const url = URL.createObjectURL(result.blob);
      objectUrlRef.current = url;
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch {
      setError('Transcript export failed. Existing session data was not changed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="export-control">
      <button type="button" className="button secondary" onClick={() => void exportTranscript()} disabled={busy}>
        <Download aria-hidden="true" size={16} />
        {busy ? 'Preparing export…' : 'Export transcript evidence'}
      </button>
      {error ? <span className="status-text warning" role="status">{error}</span> : null}
    </div>
  );
}
