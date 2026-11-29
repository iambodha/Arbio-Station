import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { ActionView, Attachment, ConversationSummary, DecisionRequest, GuestContext, TicketDetail } from '@arbio-station/api-client';
import { ErrorState, Loading } from '@arbio-station/ui';
import { ArrowLeft, Check, ChevronRight, FileText, Radio } from 'lucide-react';
import { errorStatus, staff } from '../api';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { TranscriptView } from '../conversations/Transcript';
import { type CardResult, resultsByCard } from '../decisions/decide';
import { DecisionCardView } from '../decisions/DecisionCardView';
import { useInbox } from '../decisions/InboxProvider';
import { useDirectory } from '../data/directory';
import { GuestLinkManager } from '../guest-links/GuestLinks';
import { bytes, dateTime, label, nextActorText, stayRange, teamLabel, timeOnly } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { useHotkeys } from '../shell/hotkeys';
import { checkFile, UPLOAD_TYPES } from '../tickets/CreateTicket';
import { DueCell } from '../tickets/TicketSheet';
import { AuthImage, useAuthBlobUrl } from '../ui/AuthMedia';
import { PriorityChip, Spinner, StatusChip, textarea } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import { Ownership } from './Commands';
import { Timeline } from './Timeline';
import { type TicketDetailState, useTicketDetail } from './useTicketDetail';

export const MAX_NOTE = 4000;

const sectionTitle = 'ark-t-mono-11uc m-0 mb-3 text-[var(--ark-text-subtle)]';
const quietLink = 'ark-focusable rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:text-[var(--ark-text-default)]';
const pill = 'ark-focusable inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--ark-divider-strong)] px-3.5 text-[13px] disabled:cursor-not-allowed disabled:opacity-50';

export function useBack(selected?: string) {
  const nav = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  return () => nav(state?.from ?? '/tickets', { state: { selected } });
}

export function BackButton({ selected }: { selected?: string }) {
  const t = useT();
  const back = useBack(selected);
  return (
    <button type="button" onClick={back} className="ark-focusable inline-flex items-center gap-1.5 rounded-full py-1 pr-2 text-[13px] text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]">
      <ArrowLeft size={14} aria-hidden /> {t('common.back')}
    </button>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-[var(--ark-divider)] py-6">
      <h2 id={id} className={sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

/** A collapsed row: one line, opens on click. */
function Disclosure({ summary, children, defaultOpen = false }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group border-t border-[var(--ark-divider)] py-4">
      <summary className="ark-focusable flex cursor-pointer list-none items-center gap-2 rounded-sm text-[14px] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={15} aria-hidden className="shrink-0 text-[var(--ark-text-subtle)] transition-transform group-open:rotate-90" />
        {summary}
      </summary>
      <div className="mt-3 pl-[23px]">{children}</div>
    </details>
  );
}

function Header({ detail }: { detail: TicketDetail }) {
  const t = useT();
  const loc = useLocale();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const r = detail.row;
  const g = detail.guests[0];
  const line = [r.unitName ?? g?.unitName, g?.guestName ?? r.guestName, g ? stayRange(g.checkIn, g.checkOut, loc) : null].filter(Boolean).join(' · ');
  return (
    <header className="flex flex-col gap-3 pb-6">
      <div>
        <BackButton selected={r.ticketId} />
      </div>
      <h1 className="ark-t-display-24 m-0 text-balance">{r.title}</h1>
      {line && <p className="ark-t-display-14 m-0 text-[var(--ark-text-subtle)]">{line}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <PriorityChip p={r.priority} />
        <StatusChip s={r.status} />
        {r.dueAt && (
          <span className="inline-flex items-center gap-1.5">
            <span className="text-[var(--ark-text-subtle)]">{t('page.due')}</span>
            <DueCell dueAt={r.dueAt} now={now} />
          </span>
        )}
      </div>
      {detail.summary && <p className="m-0 line-clamp-3 max-w-[68ch] text-[14px] leading-[1.55]" title={detail.summary}>{detail.summary}</p>}
    </header>
  );
}

/** Station's suggestion first: every open decision as the same card as the inbox. */
function Suggestion({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  const dir = useDirectory();
  const inbox = useInbox();
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const decide = async (d: DecisionRequest) => {
    try {
      const m = resultsByCard((await staff().decide(d)).results);
      setResults((p) => new Map([...p, ...m]));
    } catch (e) {
      setResults((p) => new Map([...p, [d.cardId, { ok: false, message: errorMessage(t, e) }]]));
    }
    void inbox.reload();
    void state.reload();
  };
  const cards = detail.decisions as readonly AgentCard[];
  if (cards.length > 0)
    return (
      <section aria-label={t('page.suggestion')} className="flex flex-col gap-3 pb-6">
        {cards.map((c) => (
          <DecisionCardView key={c.id} card={c} result={results.get(c.id)} onDecide={decide} />
        ))}
      </section>
    );
  const a = detail.row.nextActor;
  const closed = ['closed', 'cancelled', 'merged'].includes(detail.row.status);
  const text = closed
    ? t('page.closedLine')
    : a
      ? t(a.dueAt ? 'page.nextBy' : 'page.next', { who: nextActorText(t, a, dir.names), what: a.reason, when: timeOnly(a.dueAt, loc) })
      : t('page.stationHandling');
  return (
    <section aria-label={t('page.suggestion')} className="pb-6">
      <div className="flex items-start gap-3 rounded-[20px] bg-[var(--ark-background-secondary)] px-5 py-4">
        <StationMark size={20} />
        <p className="m-0 text-[14px] leading-[1.5]">
          {!closed && a && <span className="text-[var(--ark-text-subtle)]">{t('page.nothingNeedsYou')} </span>}
          {text}
        </p>
      </div>
    </section>
  );
}

const DONE = new Set(['done', 'cancelled', 'closed', 'fix_reported']);

function Steps({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  const executable = detail.actions.filter((a: ActionView) => a.executable);
  if (detail.children.length === 0 && executable.length === 0) return null;
  return (
    <Section id="steps-title" title={t('page.steps')}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {detail.children.map((c) => {
          const done = DONE.has(c.status);
          return (
            <li key={c.ticketId} className="flex items-start gap-3 py-1.5 text-[14px]">
              <span aria-hidden className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border ${done ? 'border-[var(--ark-text-default)] bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'border-[var(--ark-divider-strong)]'}`}>
                {done && <Check size={12} strokeWidth={3} />}
              </span>
              <div className="min-w-0 flex-1">
                <span className={done ? 'text-[var(--ark-text-subtle)] line-through decoration-[var(--ark-divider-strong)]' : ''}>{c.title}</span>
                <span className="block text-[12px] text-[var(--ark-text-subtle)]">
                  {teamLabel(t, c.owningTeam)}
                  {c.assignee ? ` · ${c.assignee.name}` : ''} · {label(t, 'status', c.status)}
                  {c.dueAt && !done ? ` · ${t('page.dueAt', { when: dateTime(c.dueAt, loc) })}` : ''}
                </span>
              </div>
            </li>
          );
        })}
        {executable.map((a) => {
          const key = `action:${a.actionId}`;
          return (
            <li key={a.actionId} className="flex flex-wrap items-center gap-3 py-1.5 text-[14px]">
              <span aria-hidden className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border border-[var(--ark-divider-strong)]" />
              <span className="min-w-0 flex-1">
                {a.label}
                {a.amountEur !== null && <span className="text-[var(--ark-text-subtle)]"> · {new Intl.NumberFormat(loc === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(a.amountEur)}</span>}
              </span>
              <button type="button" className={pill} disabled={state.pending.has(key)} onClick={() => void state.run(key, () => staff().executeAction(detail.row.ticketId, a.actionId))}>
                {state.pending.has(key) && <Spinner />}
                {t('page.markDone')}
              </button>
              {state.errors[key] ? <p role="alert" className="m-0 basis-full text-[13px] text-[var(--ark-red)]">{errorMessage(t, state.errors[key])}</p> : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function NoteComposer({ detail, state, onDone }: { detail: TicketDetail; state: TicketDetailState; onDone(): void }) {
  const t = useT();
  const [text, setText] = useState('');
  const busy = state.pending.has('note');
  const trimmed = text.trim();
  return (
    <form
      className="mt-3 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed || busy) return;
        void state.run('note', () => staff().addNote(detail.row.ticketId, { text: trimmed })).then((ok) => {
          if (ok) {
            setText('');
            onDone();
          }
        });
      }}
    >
      <textarea
        id="note-composer"
        className={`${textarea} rounded-[12px] px-3 py-2 text-[14px]`}
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MAX_NOTE}
        aria-label={t('case.noteLabel')}
        placeholder={t('case.notePlaceholder')}
        // biome-ignore lint/a11y/noAutofocus: the composer opens on request.
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          if (e.key === 'Escape') onDone();
        }}
      />
      <div className="flex items-center gap-3 text-[12px] text-[var(--ark-text-subtle)]">
        <button type="submit" className={pill} disabled={!trimmed || busy}>
          {busy && <Spinner />}
          {t('case.addNote')}
        </button>
        <button type="button" className={quietLink} onClick={onDone}>{t('common.cancel')}</button>
        <span className="ml-auto">{t('case.noteHint')}</span>
      </div>
      {state.errors.note ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, state.errors.note)}</p> : null}
    </form>
  );
}

function WhoDidWhat({ detail, state, noting, setNoting }: { detail: TicketDetail; state: TicketDetailState; noting: boolean; setNoting(v: boolean): void }) {
  const t = useT();
  return (
    <Section id="who-title" title={t('page.whoDidWhat')}>
      <Timeline entries={detail.timeline} />
      {detail.allowedCommands.includes('note') &&
        (noting ? (
          <NoteComposer detail={detail} state={state} onDone={() => setNoting(false)} />
        ) : (
          <button type="button" className={`${quietLink} mt-3 block`} onClick={() => setNoting(true)}>
            {t('page.addNote')}
          </button>
        ))}
    </Section>
  );
}

function FileLink({ a }: { a: Attachment }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const s = useAuthBlobUrl(open ? a.url : null);
  if (open && s.kind === 'ready') {
    return (
      <a href={s.url} download={a.fileName ?? 'file'} className="ark-focusable text-[13px] underline underline-offset-4">
        {t('evidence.download', { name: a.fileName ?? t('page.file') })}
      </a>
    );
  }
  return (
    <button type="button" className={`${pill} max-w-full`} onClick={() => setOpen(true)} disabled={open && s.kind === 'loading'}>
      <FileText size={13} aria-hidden /> <span className="truncate">{a.fileName ?? t('page.file')}</span> <span className="text-[var(--ark-text-subtle)]">{bytes(a.sizeBytes)}</span>
      {open && s.kind === 'error' && <span className="text-[var(--ark-red)]">{t('media.failed')}</span>}
    </button>
  );
}

function convoLabel(t: ReturnType<typeof useT>, c: ConversationSummary): string {
  return c.channel === 'voice' ? t('page.voiceCall') : t('page.chat');
}

function Conversation({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  const [reading, setReading] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Attachment | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const photos = detail.attachments.filter((a) => a.kind === 'photo');
  const files = detail.attachments.filter((a) => a.kind !== 'photo');
  const uploading = state.pending.has('upload');
  return (
    <Section id="convo-title" title={t('page.conversation')}>
      {detail.conversations.length === 0 && photos.length === 0 && files.length === 0 && <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('page.noConversation')}</p>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {detail.conversations.map((c) => (
          <li key={c.conversationId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
            <span>{convoLabel(t, c)}</span>
            <span className="text-[var(--ark-text-subtle)]">· {timeOnly(c.startedAt, loc)}</span>
            {c.status === 'active' && <span className="rounded-full bg-[var(--ark-brand)] px-2 text-[11px] text-[var(--ark-dark-100)]">{t('live.active')}</span>}
            <span className="text-[var(--ark-text-subtle)]">·</span>
            <button type="button" className={quietLink} onClick={() => setReading(c.conversationId)}>{t('evidence.readTranscript')}</button>
            {c.status === 'active' && (
              <Link to={`/live/${encodeURIComponent(c.conversationId)}`} className={`${quietLink} inline-flex items-center gap-1`}>
                <Radio size={12} aria-hidden /> {t('evidence.watchLive')}
              </Link>
            )}
            {c.summary && <p className="m-0 basis-full text-[13px] text-[var(--ark-text-subtle)]">{c.summary}</p>}
          </li>
        ))}
      </ul>
      {photos.length > 0 && (
        <ul className="m-0 mt-4 flex list-none flex-wrap gap-2 p-0">
          {photos.map((a) => (
            <li key={a.attachmentId}>
              <button type="button" className="ark-focusable block h-20 w-20 overflow-hidden rounded-[12px]" onClick={() => setPhoto(a)} aria-label={t('page.openPhoto', { who: a.uploadedBy.name })}>
                <AuthImage path={a.url} alt="" className="h-20 w-20" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {files.map((a) => (
            <FileLink key={a.attachmentId} a={a} />
          ))}
        </div>
      )}
      <label className={`${quietLink} mt-4 inline-flex cursor-pointer items-center gap-1.5 no-underline ${uploading ? 'opacity-60' : ''}`}>
        {uploading && <Spinner />}
        <span className="underline underline-offset-4">{t('evidence.addPhoto')}</span>
        <input
          type="file"
          className="sr-only"
          accept={UPLOAD_TYPES.join(',')}
          disabled={uploading}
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
            void state.run('upload', () => staff().uploadAttachment(detail.row.ticketId, f, f.type, f.name));
          }}
        />
      </label>
      {problem && <p role="alert" className="m-0 mt-1 text-[12px] text-[var(--ark-red)]">{problem}</p>}
      {state.errors.upload ? <p role="alert" className="m-0 mt-1 text-[12px] text-[var(--ark-red)]">{errorMessage(t, state.errors.upload)}</p> : null}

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
    </Section>
  );
}

const shortRef = (ref: string) => (ref.length > 8 ? `${ref.slice(0, 4)}…` : ref);

function GuestLine({ g }: { g: GuestContext }) {
  const t = useT();
  const loc = useLocale();
  const [contact, setContact] = useState(false);
  const [links, setLinks] = useState(false);
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
        <span className="font-medium">{g.guestName}</span>
        <span className="text-[var(--ark-text-subtle)]">
          · {g.language.toUpperCase()} · {stayRange(g.checkIn, g.checkOut, loc)}
          {g.bookingRef && <span title={g.bookingRef}> · {t('page.booking', { ref: shortRef(g.bookingRef) })}</span>}
        </span>
        <span className="flex-1" />
        {(g.email || g.phone) && (
          <button type="button" className={quietLink} aria-expanded={contact} onClick={() => setContact((v) => !v)}>
            {contact ? t('page.hideContact') : t('page.showContact')}
          </button>
        )}
        <button type="button" className={quietLink} onClick={() => setLinks(true)}>{t('nav.links')}</button>
      </div>
      {contact && (
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          {g.email && <a className="ark-focusable underline underline-offset-4" href={`mailto:${g.email}`}>{g.email}</a>}
          {g.phone && <a className="ark-focusable underline underline-offset-4" href={`tel:${g.phone}`}>{g.phone}</a>}
          <span className="text-[var(--ark-text-subtle)]">{t('guest.contactPrivate')}</span>
        </p>
      )}
      {links && (
        <Dialog title={t('page.guestLinkFor', { name: g.guestName })} onClose={() => setLinks(false)}>
          <GuestLinkManager reservationId={g.reservationId} />
        </Dialog>
      )}
    </li>
  );
}

function Details({ detail }: { detail: TicketDetail }) {
  const t = useT();
  const loc = useLocale();
  const r = detail.row;
  const rows: [string, ReactNode][] = [
    [t('case.category'), `${label(t, 'category', r.category)} · ${label(t, 'kind', r.kind)}`],
    [t('case.source'), `${label(t, 'channel', r.channel)} · ${t('case.created', { when: dateTime(r.createdAt, loc) })}`],
    ...(detail.parentId
      ? [[t('case.parent'), <Link key="p" className="ark-focusable underline underline-offset-4" to={`/tickets/${encodeURIComponent(detail.parentId)}`}>{t('page.openParent')}</Link>] as [string, ReactNode]]
      : []),
    [t('page.ticketId'), <span key="id" className="font-mono text-[12px] text-[var(--ark-text-subtle)]">{r.ticketId}</span>],
  ];
  return (
    <Disclosure summary={<span className="text-[var(--ark-text-subtle)]">{t('page.details')}</span>}>
      <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-[var(--ark-text-subtle)]">{k}</dt>
            <dd className="m-0">{v}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}

export function TicketView({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const [noting, setNoting] = useState(false);
  useHotkeys({
    n: () => {
      if (!detail.allowedCommands.includes('note')) return false;
      setNoting(true);
    },
  });
  const r = detail.row;
  return (
    <article aria-label={r.title} className="mx-auto w-full max-w-[880px] px-4 py-6 sm:px-6 sm:py-8">
      <Header detail={detail} />
      {state.error ? <p role="alert" className="m-0 mb-4 text-[13px] text-[var(--ark-red)]">{t('workspace.refreshFailed', { reason: errorMessage(t, state.error) })}</p> : null}
      <Suggestion detail={detail} state={state} />
      <div className="border-t border-[var(--ark-divider)] py-5">
        <Ownership detail={detail} state={state} />
      </div>
      <Disclosure summary={<span>{t('page.whyPriority', { priority: label(t, 'priority', r.priority) })}</span>}>
        {r.priorityReasons.length > 0 ? (
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[14px]">
            {r.priorityReasons.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('case.noReasons')}</p>
        )}
      </Disclosure>
      <Steps detail={detail} state={state} />
      <WhoDidWhat detail={detail} state={state} noting={noting} setNoting={setNoting} />
      <Conversation detail={detail} state={state} />
      <Section id="guest-title" title={t('page.guest')}>
        {detail.guests.length === 0 ? (
          <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('guest.noneBody')}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {detail.guests.map((g) => (
              <GuestLine key={g.reservationId} g={g} />
            ))}
          </ul>
        )}
      </Section>
      <Details detail={detail} />
    </article>
  );
}

/** One ticket, one column: Station's suggestion first, everything else calm and collapsed. */
export default function TicketPage() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const state = useTicketDetail(ticketId);
  const back = useBack(ticketId);
  useHotkeys({
    Escape: () => {
      back();
    },
  });
  useEffect(() => {
    if (state.detail) document.title = `${state.detail.row.title} · ${t('app.title')}`;
  }, [state.detail, t]);

  if (state.error && !state.detail) {
    if (errorStatus(state.error) === 404)
      return (
        <div className="mx-auto w-full max-w-[880px] px-6 py-8">
          <BackButton />
          <h1 className="ark-t-display-24 mb-2 mt-4">{t('workspace.notFound')}</h1>
          <p className="m-0 text-[var(--ark-text-subtle)]">{t('workspace.notFoundBody')}</p>
        </div>
      );
    return <ErrorState message={errorMessage(t, state.error)} onRetry={() => void state.reload()} />;
  }
  if (!state.detail) return <Loading label={t('workspace.loading')} />;
  return <TicketView detail={state.detail} state={state} />;
}
