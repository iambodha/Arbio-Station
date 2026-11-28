import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Camera, CheckCircle2, ClipboardList, Clock, Plus, Send, Trash2 } from 'lucide-react';
import type { CaseDraftSnapshot, GuestTicketStatusView, TicketStatus, UrgencyLevel } from '@arbio-station/voice-protocol';
import type { CaseFact, CasePhoto, CaseSubmitResponse } from '@arbio-station/voice-client/lib/protocol';

export const MAX_CASE_PHOTO_BYTES = 1024 * 1024;
const ALLOWED_PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_PHOTO_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

export interface GuestSafePhoto {
  id: string;
  caption: string;
}

/** Strips any staff-only AI vision observation before guest rendering. */
export function projectGuestSafePhotos(photos: CasePhoto[]): GuestSafePhoto[] {
  return photos.map((photo) => ({ id: photo.id, caption: photo.caption }));
}

/** Defence in depth: render only events explicitly marked guestVisible. */
export function filterGuestVisibleEvents(
  events: GuestTicketStatusView['visibleEvents']
): GuestTicketStatusView['visibleEvents'] {
  return events.filter((event) => event.guestVisible);
}

export function validateCasePhotoFile(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const validType = ALLOWED_PHOTO_MIME_TYPES.has(file.type.toLowerCase()) || ALLOWED_PHOTO_EXTENSIONS.test(file.name);
  if (!validType) return 'Please choose a JPEG, PNG, or WebP photo.';
  if (file.size > MAX_CASE_PHOTO_BYTES) return 'Photo must be 1 MB or smaller.';
  return null;
}

export function formatGuestTicketStatus(status: TicketStatus): string {
  switch (status) {
    case 'new':
      return 'Received';
    case 'triaged':
      return 'Being reviewed';
    case 'assigned':
      return 'Team assigned';
    case 'in-progress':
      return 'In progress';
    case 'waiting':
      return 'Waiting for update';
    case 'resolved':
      return 'Resolved';
    case 'closed':
      return 'Closed';
  }
}

export function formatGuestUrgencyBadge(level: UrgencyLevel): { label: string; className: string } {
  switch (level) {
    case 'P0':
      return { label: 'Urgent · P0', className: 'urgency-p0' };
    case 'P1':
      return { label: 'High · P1', className: 'urgency-p1' };
    case 'P2':
      return { label: 'Standard · P2', className: 'urgency-p2' };
    case 'P3':
      return { label: 'Low · P3', className: 'urgency-p3' };
  }
}

function formatFactKeyLabel(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (char) => char.toUpperCase());
}

function formatShortTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export interface CaseReviewCardProps {
  draft: CaseDraftSnapshot | null;
  guestTickets: GuestTicketStatusView[];
  disabled?: boolean;
  onUpdateDraft: (patch: {
    summary?: string;
    facts?: CaseFact[];
    attemptedSteps?: string[];
    replaceFacts?: boolean;
  }) => Promise<CaseDraftSnapshot>;
  onUploadPhoto: (file: File, caption: string) => Promise<CasePhoto>;
  onSubmitDraft: (input?: {
    summary?: string;
    facts?: CaseFact[];
    attemptedSteps?: string[];
    replaceFacts?: boolean;
  }) => Promise<CaseSubmitResponse>;
}

/**
 * Guest-facing editable summary card ("Here's what I've got") and live status timeline.
 * Strictly excludes all staff-private metadata (conflictWarnings, buildingOccupancy,
 * aiObservation, Baby Tickets, and owner/cost thresholds).
 */
export function CaseReviewCard({
  draft,
  guestTickets,
  disabled = false,
  onUpdateDraft,
  onUploadPhoto,
  onSubmitDraft
}: CaseReviewCardProps) {
  const [summary, setSummary] = useState(draft?.summary ?? '');
  const [facts, setFacts] = useState<CaseFact[]>(draft?.facts ?? []);
  const [dirtySummary, setDirtySummary] = useState(false);
  const [dirtyFacts, setDirtyFacts] = useState(false);
  const [newFactKey, setNewFactKey] = useState('');
  const [newFactValue, setNewFactValue] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoCaption, setPhotoCaption] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [submittedConfirmation, setSubmittedConfirmation] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!draft) return;
    if (!dirtySummary) setSummary(draft.summary);
    if (!dirtyFacts) setFacts(draft.facts);
    if (draft.status === 'submitted' && draft.submittedTicketId) {
      setSubmittedConfirmation(draft.submittedTicketId);
    }
  }, [draft, dirtySummary, dirtyFacts]);

  const safePhotos = projectGuestSafePhotos(draft?.photos ?? []);
  const attemptedSteps = draft?.attemptedSteps ?? [];
  const isSubmitted = draft?.status === 'submitted' || submittedConfirmation !== null;
  const isDirty = dirtySummary || dirtyFacts;
  const canSubmit = !disabled && !submitting && (summary.trim().length > 0 || facts.length > 0);

  const handleFactValueChange = (index: number, nextValue: string): void => {
    setDirtyFacts(true);
    setFacts((current) =>
      current.map((fact, idx) =>
        idx === index ? { ...fact, value: nextValue, source: 'guest-said' } : fact
      )
    );
  };

  const handleRemoveFact = (index: number): void => {
    setDirtyFacts(true);
    setFacts((current) => current.filter((_, idx) => idx !== index));
  };

  const handleAddFact = (): void => {
    const key = newFactKey.trim();
    const value = newFactValue.trim();
    if (!key || !value) return;
    setDirtyFacts(true);
    setFacts((current) => {
      const normalizedKey = key.toLowerCase().replace(/\s+/g, '_').slice(0, 60);
      const existingIndex = current.findIndex((item) => item.key.toLowerCase() === normalizedKey);
      const nextFact: CaseFact = { key: normalizedKey, value: value.slice(0, 500), source: 'guest-said' };
      if (existingIndex >= 0) {
        return current.map((item, idx) => (idx === existingIndex ? nextFact : item));
      }
      return [...current, nextFact];
    });
    setNewFactKey('');
    setNewFactValue('');
  };

  const handleSaveEdits = async (): Promise<void> => {
    if (disabled || saving || !isDirty) return;
    setSaving(true);
    setFeedback(null);
    try {
      const cleanedFacts = facts.filter((fact) => fact.key.trim().length > 0 && fact.value.trim().length > 0);
      await onUpdateDraft({
        summary: summary.trim(),
        facts: cleanedFacts,
        attemptedSteps,
        replaceFacts: true
      });
      setDirtySummary(false);
      setDirtyFacts(false);
      setFeedback({ kind: 'success', text: 'Your edits are saved.' });
    } catch (error: unknown) {
      setFeedback({ kind: 'error', text: errorText(error, 'Could not save your edits right now.') });
    } finally {
      setSaving(false);
    }
  };

  const handleChoosePhoto = (file: File | null): void => {
    setFeedback(null);
    if (!file) {
      setPhotoFile(null);
      return;
    }
    const validationError = validateCasePhotoFile(file);
    if (validationError) {
      setPhotoFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setFeedback({ kind: 'error', text: validationError });
      return;
    }
    setPhotoFile(file);
    if (!photoCaption.trim()) {
      setPhotoCaption(file.name.replace(/\.(jpe?g|png|webp)$/i, ''));
    }
  };

  const handleUploadPhoto = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (disabled || uploading || !photoFile) return;
    setUploading(true);
    setFeedback(null);
    try {
      const caption = photoCaption.trim() || 'Guest photo';
      await onUploadPhoto(photoFile, caption);
      setPhotoFile(null);
      setPhotoCaption('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setFeedback({ kind: 'success', text: 'Photo attached to your request.' });
    } catch (error: unknown) {
      setFeedback({ kind: 'error', text: errorText(error, 'The photo could not be uploaded.') });
    } finally {
      setUploading(false);
    }
  };

  const handleSubmitCase = async (): Promise<void> => {
    if (!canSubmit) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const cleanedFacts = facts.filter((fact) => fact.key.trim().length > 0 && fact.value.trim().length > 0);
      const response = await onSubmitDraft({
        summary: summary.trim() || undefined,
        facts: cleanedFacts,
        attemptedSteps,
        replaceFacts: true
      });
      setDirtySummary(false);
      setDirtyFacts(false);
      setSubmittedConfirmation(response.guestTicket.ticketId);
      setFeedback({ kind: 'success', text: 'Sent to our team. Live updates will appear below.' });
    } catch (error: unknown) {
      setFeedback({ kind: 'error', text: errorText(error, 'Could not send your request right now. Please try again.') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="case-review-stack">
      <section className="panel case-review-card" aria-labelledby="case-review-title">
        <div className="panel-heading case-review-heading">
          <div>
            <h2 id="case-review-title" className="case-review-title">
              <ClipboardList aria-hidden="true" size={18} />
              Here&apos;s what I&apos;ve got
            </h2>
            <p className="muted-text">
              Review or edit any detail below without repeating yourself, attach an optional photo, and send it straight to our team.
            </p>
          </div>
          {isSubmitted ? (
            <span className="approval-badge approved">Submitted</span>
          ) : draft?.status === 'ready-for-review' ? (
            <span className="preview-badge">Ready to send</span>
          ) : null}
        </div>

        {isSubmitted ? (
          <div className="case-submitted-banner" role="status">
            <CheckCircle2 aria-hidden="true" size={18} />
            <div>
              <strong>Sent to our team</strong>
              <p className="muted-text">
                {submittedConfirmation ? `Reference ${submittedConfirmation}. ` : ''}
                We&apos;ll post live updates below as soon as our team acts.
              </p>
            </div>
          </div>
        ) : null}

        <div className="case-review-section">
          <label htmlFor="guest-case-summary">
            Issue summary
            <textarea
              id="guest-case-summary"
              value={summary}
              disabled={disabled || submitting}
              maxLength={4000}
              rows={3}
              placeholder="As you speak or type, Arbio Station captures your summary here — or edit it directly."
              onChange={(event) => {
                setDirtySummary(true);
                setSummary(event.target.value);
              }}
            />
          </label>
        </div>

        <div className="case-review-section">
          <h3 className="case-subsection-heading">Captured details</h3>
          {facts.length === 0 ? (
            <p className="muted-text">No specific details captured yet. Add one below if helpful (e.g. room, error code, best time to visit).</p>
          ) : (
            <ul className="case-fact-list">
              {facts.map((fact, index) => (
                <li key={`${fact.key}-${index}`} className="case-fact-row">
                  <span className="case-fact-key">{formatFactKeyLabel(fact.key)}</span>
                  <input
                    type="text"
                    aria-label={`Detail ${formatFactKeyLabel(fact.key)}`}
                    value={fact.value}
                    disabled={disabled || submitting}
                    maxLength={500}
                    onChange={(event) => handleFactValueChange(index, event.target.value)}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    disabled={disabled || submitting}
                    aria-label={`Remove ${formatFactKeyLabel(fact.key)}`}
                    onClick={() => handleRemoveFact(index)}
                  >
                    <Trash2 aria-hidden="true" size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="case-add-fact-row">
            <input
              type="text"
              aria-label="Detail label"
              placeholder="Detail (e.g. Error code)"
              value={newFactKey}
              disabled={disabled || submitting}
              maxLength={60}
              onChange={(event) => setNewFactKey(event.target.value)}
            />
            <input
              type="text"
              aria-label="Detail value"
              placeholder="Value (e.g. F.28)"
              value={newFactValue}
              disabled={disabled || submitting}
              maxLength={500}
              onChange={(event) => setNewFactValue(event.target.value)}
            />
            <button
              type="button"
              className="button secondary small-button"
              disabled={disabled || submitting || !newFactKey.trim() || !newFactValue.trim()}
              onClick={handleAddFact}
            >
              <Plus aria-hidden="true" size={15} />
              Add
            </button>
          </div>
        </div>

        {attemptedSteps.length > 0 ? (
          <div className="case-review-section">
            <h3 className="case-subsection-heading">Already tried</h3>
            <ul className="case-steps-list">
              {attemptedSteps.map((step, index) => (
                <li key={`${step}-${index}`}>{step}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <form className="case-photo-form" onSubmit={(event) => void handleUploadPhoto(event)}>
          <h3 className="case-subsection-heading">
            <Camera aria-hidden="true" size={15} />
            Optional photo (up to 1 MB)
          </h3>
          <div className="case-photo-fields">
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Attach a photo"
              accept="image/jpeg,image/png,image/webp"
              disabled={disabled || uploading}
              onChange={(event) => handleChoosePhoto(event.target.files?.[0] ?? null)}
            />
            <input
              type="text"
              aria-label="Photo caption"
              placeholder="Short caption (e.g. Boiler display)"
              value={photoCaption}
              maxLength={200}
              disabled={disabled || uploading}
              onChange={(event) => setPhotoCaption(event.target.value)}
            />
            <button
              type="submit"
              className="button secondary small-button"
              disabled={disabled || uploading || !photoFile}
            >
              {uploading ? 'Attaching…' : 'Attach photo'}
            </button>
          </div>
          {safePhotos.length > 0 ? (
            <ul className="case-photo-list">
              {safePhotos.map((photo) => (
                <li key={photo.id} className="case-photo-chip">
                  <Camera aria-hidden="true" size={14} />
                  <span>{photo.caption}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </form>

        <div className="button-row case-review-actions">
          {isDirty ? (
            <button
              type="button"
              className="button secondary"
              disabled={disabled || saving || submitting}
              onClick={() => void handleSaveEdits()}
            >
              {saving ? 'Saving…' : 'Save edits'}
            </button>
          ) : null}
          <button
            type="button"
            className="button primary"
            disabled={!canSubmit}
            onClick={() => void handleSubmitCase()}
          >
            <Send aria-hidden="true" size={16} />
            {submitting ? 'Sending…' : isSubmitted ? 'Send update to team' : 'Send to team'}
          </button>
        </div>

        {feedback ? (
          <p
            className={`status-text inline-status ${feedback.kind === 'error' ? 'error' : feedback.kind === 'success' ? 'success' : ''}`}
            role="status"
          >
            {feedback.text}
          </p>
        ) : null}
      </section>

      {guestTickets.length > 0 ? (
        <section className="panel guest-ticket-status-panel" aria-labelledby="guest-request-status-title">
          <h2 id="guest-request-status-title">Your request status</h2>
          <ol className="guest-ticket-list">
            {guestTickets.map((ticket) => {
              const urgency = formatGuestUrgencyBadge(ticket.urgencyLevel);
              const visibleEvents = filterGuestVisibleEvents(ticket.visibleEvents);
              return (
                <li key={ticket.ticketId} className="guest-ticket-card">
                  <div className="guest-ticket-header">
                    <h3>{ticket.title}</h3>
                    <div className="badge-cluster">
                      <span className={`urgency-badge ${urgency.className}`}>{urgency.label}</span>
                      <span className="ticket-status-pill">{formatGuestTicketStatus(ticket.status)}</span>
                    </div>
                  </div>
                  <p className="guest-ticket-status-copy">{ticket.guestStatus}</p>
                  {ticket.dueBy ? (
                    <p className="guest-ticket-meta">
                      <Clock aria-hidden="true" size={14} />
                      Target update by {formatShortTime(ticket.dueBy)}
                    </p>
                  ) : null}
                  {visibleEvents.length > 0 ? (
                    <ol className="guest-timeline">
                      {visibleEvents.map((event, idx) => (
                        <li key={`${ticket.ticketId}-ev-${idx}`} className="guest-timeline-item">
                          <span className="guest-timeline-time">{formatShortTime(event.at)}</span>
                          <span>{event.text}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
