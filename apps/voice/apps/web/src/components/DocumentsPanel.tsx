import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { FileCheck, FileUp, RefreshCw } from 'lucide-react';
import type { DocumentDisclosure, KnowledgeDocument } from '@arbio-station/voice-protocol';
import { approveDocument, fetchDocuments, uploadDocument } from '@arbio-station/voice-client/lib/api';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

const PRIVATE_DISCLOSURE: DocumentDisclosure = { maySpeak: false, mayDisplay: false };

function disclosureSummary(document: KnowledgeDocument): string {
  const disclosure = document.disclosure ?? PRIVATE_DISCLOSURE;
  const speech = disclosure.maySpeak ? 'Arbio Station may speak' : 'not permitted for Arbio Station speech';
  const cards = disclosure.mayDisplay ? 'guests may see source cards' : 'source cards hidden from guests';
  const implicit = document.disclosure ? '' : ' · no explicit disclosure recorded, so the staff-private default applies';
  return `${speech} · ${cards}${implicit}`;
}

export function DocumentsPanel({
  sessionId,
  token,
  canManage
}: {
  sessionId: string;
  token: string;
  canManage: boolean;
}) {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [disclosureDrafts, setDisclosureDrafts] = useState<Record<string, DocumentDisclosure>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchDocuments(sessionId, token);
      setDocuments(result.documents);
      setDisclosureDrafts((current) => {
        const next: Record<string, DocumentDisclosure> = {};
        for (const document of result.documents) {
          const draft = current[document.id];
          if (!document.approved && draft) next[document.id] = draft;
        }
        return next;
      });
    } catch (loadError: unknown) {
      setError(errorText(loadError, 'Documents could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [sessionId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const chooseFile = (file: File | null): void => {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const looksPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!looksPdf) {
      setSelectedFile(null);
      setError('Only PDF files can be uploaded.');
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setSelectedFile(null);
      setError('The PDF is larger than the 10 MB review limit.');
      return;
    }
    setSelectedFile(file);
    if (!title) setTitle(file.name.replace(/\.pdf$/i, ''));
  };

  const submitUpload = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!canManage || !selectedFile || !title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const document = await uploadDocument(sessionId, token, title.trim(), selectedFile);
      setDocuments((current) => [document, ...current.filter((item) => item.id !== document.id)]);
      setTitle('');
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (uploadError: unknown) {
      setError(errorText(uploadError, 'The PDF upload failed.'));
    } finally {
      setBusy(false);
    }
  };

  const setDisclosureDraft = (documentId: string, key: keyof DocumentDisclosure, value: boolean): void => {
    setDisclosureDrafts((current) => ({
      ...current,
      [documentId]: { ...(current[documentId] ?? PRIVATE_DISCLOSURE), [key]: value }
    }));
  };

  const approve = async (documentId: string): Promise<void> => {
    if (!canManage || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Always serialise the operator's explicit two-flag decision. Unchecked boxes
      // are a deliberate staff-private approval, not an omitted/ambiguous permission.
      const disclosure = disclosureDrafts[documentId] ?? PRIVATE_DISCLOSURE;
      const document = await approveDocument(sessionId, token, documentId, disclosure);
      setDocuments((current) => current.map((item) => (item.id === document.id ? document : item)));
      setDisclosureDrafts((current) => {
        const next = { ...current };
        delete next[documentId];
        return next;
      });
    } catch (approveError: unknown) {
      setError(errorText(approveError, 'The document approval failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="documents-title">
      <div className="panel-heading">
        <div>
          <h2 id="documents-title">PDF context review</h2>
          <p className="muted-text">Uploaded house PDFs remain unapproved and staff-private until restricted operator review. Page text is shown as extracted evidence, never as HTML.</p>
        </div>
        <button type="button" className="icon-button" onClick={() => void load()} aria-label="Refresh documents">
          <RefreshCw aria-hidden="true" size={17} />
        </button>
      </div>

      {canManage ? (
        <form className="upload-form" onSubmit={(event) => void submitUpload(event)}>
          <div className="field-row">
            <label>
              Document title
              <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="House guide" />
            </label>
            <label>
              PDF file
              <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} />
            </label>
          </div>
          <button type="submit" className="button secondary" disabled={!selectedFile || !title.trim() || busy}>
            <FileUp aria-hidden="true" size={16} />
            {busy ? 'Uploading…' : 'Upload for review'}
          </button>
        </form>
      ) : null}

      {error ? <p className="status-text error" role="alert">{error}</p> : null}
      {loading ? <div className="empty-state small">Loading documents…</div> : null}
      {!loading && documents.length === 0 ? <div className="empty-state small">No PDF context has been uploaded for this session.</div> : null}

      {!loading && documents.length > 0 ? (
        <ol className="document-list">
          {documents.map((document) => {
            const draft = disclosureDrafts[document.id] ?? PRIVATE_DISCLOSURE;
            return (
              <li key={document.id} className="document-row">
                <div className="document-heading">
                  <div>
                    <h3>{document.title}</h3>
                    <p className="muted-text">{document.kind} · {document.pages.length} page{document.pages.length === 1 ? '' : 's'} · version {document.version}</p>
                  </div>
                  <span className={document.approved ? 'approval-badge approved' : 'approval-badge unapproved'}>
                    {document.approved ? 'approved' : 'unapproved'}
                  </span>
                </div>

                <p className="disclosure-summary"><strong>Audience:</strong> {disclosureSummary(document)}</p>

                {canManage && !document.approved ? (
                  <fieldset className="disclosure-review">
                    <legend>Guest disclosure decision</legend>
                    <p className="muted-text">Default: staff-private. Neither permission is granted unless you explicitly select it during approval.</p>
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={draft.maySpeak}
                        disabled={busy}
                        onChange={(event) => setDisclosureDraft(document.id, 'maySpeak', event.target.checked)}
                      />
                      Arbio Station may speak these instructions
                    </label>
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={draft.mayDisplay}
                        disabled={busy}
                        onChange={(event) => setDisclosureDraft(document.id, 'mayDisplay', event.target.checked)}
                      />
                      Guests may see source cards
                    </label>
                    <button type="button" className="button secondary" disabled={busy} onClick={() => void approve(document.id)}>
                      <FileCheck aria-hidden="true" size={16} />
                      Approve after review
                    </button>
                  </fieldset>
                ) : null}
                {!canManage ? <p className="muted-text">Only the restricted operator inspector can approve PDFs or change guest disclosure.</p> : null}
                <details>
                  <summary>Review extracted page text</summary>
                  <ol className="page-list">
                    {document.pages.map((page) => (
                      <li key={page.page}>
                        <strong>Page {page.page}</strong>
                        <p>{page.text || 'No extractable text. OCR-required or empty pages must not be treated as house facts.'}</p>
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
