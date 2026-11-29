import { useState } from 'react';
import { Link } from 'react-router';
import type { Attachment, ConversationSummary, EvidenceItem, TicketDetail } from '@arbio-station/api-client';
import { FileText, Radio } from 'lucide-react';
import { staff } from '../api';
import { TranscriptView } from '../conversations/Transcript';
import { bytes, dateTime, label } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { checkFile, UPLOAD_TYPES } from '../tickets/CreateTicket';
import { AuthImage, useAuthBlobUrl } from '../ui/AuthMedia';
import { btn, h2, Spinner } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import type { TicketDetailState } from './useTicketDetail';

const card = 'mx-2.5 my-2 rounded-[10px] border border-[var(--ark-divider)] px-3 py-2.5';

function ConversationCard({ c, onRead }: { c: ConversationSummary; onRead(): void }) {
  const t = useT();
  const loc = useLocale();
  return (
    <article className={card}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="rounded border border-[var(--ark-divider-medium)] px-1.5 py-[2px] font-mono text-[10px] uppercase tracking-[0.03em] text-[var(--ark-text-subtle)]">
          {label(t, 'channel', c.channel)} · {c.status === 'active' ? t('live.active') : t('live.ended')}
        </span>
        <time className="font-mono text-[11px] text-[var(--ark-text-subtle)]" dateTime={c.startedAt}>{dateTime(c.startedAt, loc)}</time>
      </div>
      <p className="m-0 text-[12px] leading-[1.4] text-[var(--ark-text-subtle)]">{c.summary ?? t('evidence.noSummary')}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={onRead}>{t('evidence.readTranscript')}</button>
        {c.status === 'active' && (
          <Link to={`/live/${encodeURIComponent(c.conversationId)}`} className={btn}>
            <Radio size={13} aria-hidden /> {t('evidence.watchLive')}
          </Link>
        )}
      </div>
    </article>
  );
}

function FileLink({ a }: { a: Attachment }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const s = useAuthBlobUrl(open ? a.url : null);
  if (open && s.kind === 'ready') {
    return (
      <a href={s.url} download={a.fileName ?? a.attachmentId} className="ark-focusable text-[13px] underline underline-offset-4">
        {t('evidence.download', { name: a.fileName ?? a.attachmentId })}
      </a>
    );
  }
  return (
    <button type="button" className={`${btn} max-w-full`} onClick={() => setOpen(true)} disabled={open && s.kind === 'loading'}>
      <FileText size={13} aria-hidden /> <span className="truncate">{a.fileName ?? a.attachmentId}</span> <span className="text-[var(--ark-text-subtle)]">{bytes(a.sizeBytes)}</span>
      {open && s.kind === 'error' && <span className="text-[var(--ark-red)]">{t('media.failed')}</span>}
    </button>
  );
}

function Uploader({ ticketId, state }: { ticketId: string; state: TicketDetailState }) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  const busy = state.pending.has('upload');
  return (
    <div className="mx-2.5 my-2">
      <label className={`${btn} ${busy ? 'opacity-60' : ''}`}>
        {busy && <Spinner />}
        {t('evidence.addPhoto')}
        <input
          type="file"
          className="sr-only"
          accept={UPLOAD_TYPES.join(',')}
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            const why = checkFile(f);
            if (why) {
              setProblem(t(why === 'type' ? 'create.fileType' : 'create.fileSize', { name: f.name }));
              return;
            }
            setProblem(null);
            void state.run('upload', () => staff().uploadAttachment(ticketId, f, f.type, f.name));
          }}
        />
      </label>
      {problem && <p role="alert" className="m-0 mt-1 text-[12px] text-[var(--ark-red)]">{problem}</p>}
      {state.errors.upload ? <p role="alert" className="m-0 mt-1 text-[12px] text-[var(--ark-red)]">{errorMessage(t, state.errors.upload)}</p> : null}
    </div>
  );
}

/** Left panel: what the case rests on. Conversations, photos and files, and the planner's sources. */
export function EvidencePanel({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  const [reading, setReading] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Attachment | null>(null);
  const photos = detail.attachments.filter((a) => a.kind === 'photo');
  const files = detail.attachments.filter((a) => a.kind !== 'photo');
  const openRef = (e: EvidenceItem) => {
    if (e.kind === 'conversation') setReading(e.ref);
    else if (e.kind === 'attachment') {
      const a = detail.attachments.find((x) => x.attachmentId === e.ref);
      if (a) setPhoto(a);
    }
  };

  return (
    <aside aria-label={t('evidence.label')} className="pb-8">
      <div className="sticky top-0 z-[1] flex items-center justify-between border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-3.5 py-2.5">
        <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--ark-text-subtle)]">{t('evidence.title')}</span>
        <span className="text-[12px] text-[var(--ark-text-subtle)]">{t('evidence.count', { n: detail.evidence.length + detail.conversations.length + detail.attachments.length })}</span>
      </div>

      <h3 className={`${h2} mx-3.5 mt-3`}>{t('evidence.conversations', { n: detail.conversations.length })}</h3>
      {detail.conversations.length === 0 && <p className="mx-3.5 text-[12px] text-[var(--ark-text-subtle)]">{t('evidence.noConversations')}</p>}
      {detail.conversations.map((c) => (
        <ConversationCard key={c.conversationId} c={c} onRead={() => setReading(c.conversationId)} />
      ))}

      <h3 className={`${h2} mx-3.5 mt-4`}>{t('evidence.photos', { n: detail.attachments.length })}</h3>
      {detail.attachments.length === 0 && <p className="mx-3.5 text-[12px] text-[var(--ark-text-subtle)]">{t('evidence.noPhotos')}</p>}
      {photos.length > 0 && (
        <ul className="mx-2.5 my-2 grid list-none grid-cols-3 gap-1.5 p-0">
          {photos.map((a) => (
            <li key={a.attachmentId}>
              <button type="button" className="ark-focusable block w-full overflow-hidden rounded-md" onClick={() => setPhoto(a)} aria-label={t('evidence.openPhoto', { name: a.fileName ?? a.attachmentId, who: a.uploadedBy.name })}>
                <AuthImage path={a.url} alt="" className="aspect-square w-full" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.map((a) => (
        <div key={a.attachmentId} className="mx-2.5 my-1.5"><FileLink a={a} /></div>
      ))}
      <Uploader ticketId={detail.row.ticketId} state={state} />

      <h3 className={`${h2} mx-3.5 mt-4`}>{t('evidence.sources', { n: detail.evidence.length })}</h3>
      {detail.evidence.length === 0 && <p className="mx-3.5 text-[12px] text-[var(--ark-text-subtle)]">{t('evidence.noSources')}</p>}
      {detail.evidence.map((e) => {
        const openable = e.kind === 'conversation' || (e.kind === 'attachment' && detail.attachments.some((a) => a.attachmentId === e.ref));
        return (
          <article key={e.id} className={card}>
            <span className="rounded border border-[var(--ark-divider-medium)] px-1.5 py-[2px] font-mono text-[10px] uppercase tracking-[0.03em] text-[var(--ark-text-subtle)]">{label(t, 'evidenceKind', e.kind)}</span>
            <h4 className="m-0 mb-1 mt-1.5 text-[13px] font-medium">{e.title}</h4>
            {e.excerpt && <p className="m-0 text-[12px] leading-[1.4] text-[var(--ark-text-subtle)]">{e.excerpt}</p>}
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[10px] text-[var(--ark-text-subtle)]">{e.ref}</span>
              {openable && <button type="button" className="ark-focusable text-[12px] underline underline-offset-4" onClick={() => openRef(e)}>{t('evidence.open')}</button>}
            </div>
          </article>
        );
      })}

      {reading && (
        <Dialog title={t('evidence.transcriptTitle')} onClose={() => setReading(null)} wide>
          <TranscriptView conversationId={reading} />
        </Dialog>
      )}
      {photo && (
        <Dialog title={photo.fileName ?? t('evidence.photo')} onClose={() => setPhoto(null)} wide>
          <AuthImage path={photo.url} alt={photo.fileName ?? t('evidence.photo')} className="max-h-[70dvh] w-full object-contain" />
          <p className="mt-2 text-xs text-[var(--ark-text-subtle)]">{t('evidence.uploaded', { who: photo.uploadedBy.name, when: dateTime(photo.uploadedAt, loc), size: bytes(photo.sizeBytes) })}</p>
        </Dialog>
      )}
    </aside>
  );
}
