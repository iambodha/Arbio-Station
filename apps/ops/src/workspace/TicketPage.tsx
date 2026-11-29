import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import type { ActionView, Attachment, ConversationSummary, DecisionRequest, GuestContext, TicketDetail } from '@arbio-station/api-client';
import { ErrorState, Loading } from '@arbio-station/ui';
import { ArrowLeft, Check, FileText, Info, Radio } from 'lucide-react';
import { errorStatus, staff } from '../api';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { TranscriptView } from '../conversations/Transcript';
import { type CardResult, resultsByCard } from '../decisions/decide';
import { StationCards } from '../decisions/DecisionCardView';
import { useInbox } from '../decisions/InboxProvider';
import { useDirectory } from '../data/directory';
import { GuestLinkManager } from '../guest-links/GuestLinks';
import { bytes, dateTime, label, nextActorText, stayRange, teamLabel, timeOnly } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { checkFile, UPLOAD_TYPES } from '../tickets/CreateTicket';
import { DueText } from '../tickets/rows';
import { ago, ticketNo } from '../tickets/TicketTable';
import type { HomeContext } from '../tickets/TicketsHome';
import { AuthImage, useAuthBlobUrl } from '../ui/AuthMedia';
import { PriorityChip, Spinner, StatusChip, textarea } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import { Menu, menuItem } from '../ui/Menu';
import { Ownership } from './Commands';
import { Timeline } from './Timeline';
import { type TicketDetailState, useTicketDetail } from './useTicketDetail';

export const MAX_NOTE = 4000;

const quietLink = 'ark-focusable rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:text-[var(--ark-text-default)]';
const pill = 'ark-focusable inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)] disabled:cursor-not-allowed disabled:opacity-50';
const muted = 'text-[var(--ark-text-subtle)]';

/** Back to the list (only shown on narrow screens, where the ticket is a full page). */
function BackToList() {
  const t = useT();
  const nav = useNavigate();
  const { search } = useLocation();
  return (
    <button type="button" onClick={() => nav(`/${search}`)} className="ark-focusable -ml-1 inline-flex items-center gap-1.5 rounded-full py-1 pr-2 text-[13px] text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)] lg:hidden">
      <ArrowLeft size={14} aria-hidden /> {t('nav.tickets')}
    </button>
  );
}

/** Close the side panel (wide screens, where the ticket sits next to the table). */
function ClosePanel() {
  const t = useT();
  const nav = useNavigate();
  const { search } = useLocation();
  return (
    <button type="button" onClick={() => nav(`/${search}`)} aria-label={t('common.close')} title={`${t('common.close')} (Esc)`} className="ark-focusable absolute right-0 top-0 grid h-8 w-8 place-items-center rounded-full text-[18px] leading-none text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)] max-lg:hidden">
      ×
    </button>
  );
}

/** "#1042 · Copy link": the number staff quote on the phone, and a link to share the ticket. */
function TicketRef({ row }: { row: TicketDetail['row'] }) {
  const t = useT();
  const [copied, setCopied] = useState<'no' | 'num' | 'link'>('no');
  const copy = (what: 'num' | 'link') => {
    const text = what === 'num' ? ticketNo(row) : `${window.location.origin}/ops/t/${encodeURIComponent(row.ticketId)}`;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied('no'), 1500);
    });
  };
  const link = 'ark-focusable rounded-sm underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:text-[var(--ark-text-default)]';
  return (
    <p className={`m-0 flex items-center gap-2 text-[12px] ${muted}`}>
      <button type="button" onClick={() => copy('num')} title={t('page.copyNumber')} className="ark-focusable rounded-md bg-[var(--ark-background-tint)] px-1.5 py-0.5 font-mono tabular-nums text-[var(--ark-text-default)] hover:bg-[var(--ark-divider)]">
        {copied === 'num' ? t('page.copied') : ticketNo(row)}
      </button>
      <button type="button" onClick={() => copy('link')} className={link}>
        {copied === 'link' ? t('page.copied') : t('page.copyLink')}
      </button>
    </p>
  );
}

/** "Why this priority" as a small "i" next to the chip. */
function PriorityInfo({ reasons, priority }: { reasons: readonly string[]; priority: string }) {
  const t = useT();
  return (
    <Menu
      label={t('page.whyPriority', { priority })}
      align="left"
      width="w-[320px]"
      triggerClass="ark-focusable grid h-5 w-5 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]"
      trigger={<Info size={14} aria-hidden />}
    >
      {() => (
        <div className="flex flex-col gap-1.5 p-2 text-[13px]">
          <p className="m-0 font-medium">{t('page.whyPriority', { priority })}</p>
          {reasons.length > 0 ? (
            <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
              {reasons.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <p className={`m-0 ${muted}`}>{t('case.noReasons')}</p>
          )}
        </div>
      )}
    </Menu>
  );
}

function Header({ detail, now }: { detail: TicketDetail; now: Date }) {
  const t = useT();
  const loc = useLocale();
  const r = detail.row;
  const g = detail.guests[0];
  const line = [r.unitName ?? g?.unitName, g?.guestName ?? r.guestName, g ? stayRange(g.checkIn, g.checkOut, loc) : null].filter(Boolean).join(' · ');
  return (
    <header className="relative flex flex-col gap-2">
      <BackToList />
      <ClosePanel />
      <TicketRef row={r} />
      <h1 className="ark-t-display-24 m-0 text-balance lg:pr-10">{r.title}</h1>
      {line && <p className={`m-0 text-[14px] ${muted}`}>{line}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <span className="inline-flex items-center gap-1">
          <PriorityChip p={r.priority} />
          <PriorityInfo reasons={r.priorityReasons} priority={label(t, 'priority', r.priority)} />
        </span>
        <StatusChip s={r.status} />
        {r.dueAt && (
          <span className="inline-flex items-center gap-1.5">
            <span className={muted}>{t('page.due')}</span>
            <DueText dueAt={r.dueAt} now={now} />
          </span>
        )}
      </div>
      <p className={`m-0 text-[12px] ${muted}`}>
        {t('page.opened', { when: dateTime(r.createdAt, loc), channel: label(t, 'channel', r.channel) })}
        {' · '}
        {label(t, 'category', r.category)}
        {r.updatedAt !== r.createdAt && <> · {t('page.updated', { ago: ago(t, r.updatedAt, now) })}</>}
      </p>
    </header>
  );
}

/** Station's suggestion first; otherwise one calm line about who is on it. */
function Suggestion({ detail, state, rejectTick }: { detail: TicketDetail; state: TicketDetailState; rejectTick: number }) {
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
  if (cards.length > 0) return <StationCards cards={cards} results={results} rejectTick={rejectTick} onDecide={decide} />;
  const a = detail.row.nextActor;
  const closed = ['closed', 'cancelled', 'merged'].includes(detail.row.status);
  const text = closed
    ? t('page.closedLine')
    : a
      ? t(a.dueAt ? 'page.calmBy' : 'page.calm', { who: nextActorText(t, a, dir.names), what: a.reason, when: timeOnly(a.dueAt, loc) })
      : t('page.calmStation');
  return (
    <section aria-label={t('page.suggestion')} className="flex items-start gap-3 rounded-[16px] bg-[var(--ark-background-tint)] px-4 py-3.5">
      <StationMark size={18} />
      <p className="m-0 text-[14px] leading-[1.5]">{text}</p>
    </section>
  );
}

const DONE = new Set(['done', 'cancelled', 'closed', 'fix_reported']);

function Steps({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  const executable = detail.actions.filter((a: ActionView) => a.executable);
  if (detail.children.length === 0 && executable.length === 0) return <p className={`m-0 text-[14px] ${muted}`}>{t('page.noSteps')}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {detail.children.map((c) => {
        const done = DONE.has(c.status);
        return (
          <li key={c.ticketId} className="flex items-start gap-3 py-1.5 text-[14px]">
            <span aria-hidden className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border ${done ? 'border-[var(--ark-text-default)] bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'border-[var(--ark-divider-strong)]'}`}>
              {done && <Check size={12} strokeWidth={3} />}
            </span>
            <div className="min-w-0 flex-1">
              <span className={done ? `${muted} line-through decoration-[var(--ark-divider-strong)]` : ''}>{c.title}</span>
              <span className={`block text-[13px] ${muted}`}>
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
              {a.amountEur !== null && <span className={muted}> · {new Intl.NumberFormat(loc === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(a.amountEur)}</span>}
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
  );
}

/** The internal note box at the bottom of Activity. */
function NoteBox({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const [text, setText] = useState('');
  const busy = state.pending.has('note');
  const trimmed = text.trim();
  return (
    <form
      className="mt-4 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed || busy) return;
        void state.run('note', () => staff().addNote(detail.row.ticketId, { text: trimmed })).then((ok) => ok && setText(''));
      }}
    >
      <textarea
        id="note-composer"
        className={`${textarea} rounded-[12px] border-[var(--ark-divider-medium)] px-3 py-2 text-[14px]`}
        rows={text ? 3 : 1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MAX_NOTE}
        aria-label={t('case.noteLabel')}
        placeholder={t('page.addNote')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          if (e.key === 'Escape') {
            e.stopPropagation();
            setText('');
            e.currentTarget.blur();
          }
        }}
      />
      {text && (
        <div className={`flex items-center gap-3 text-[12px] ${muted}`}>
          <button type="submit" className={pill} disabled={!trimmed || busy}>
            {busy && <Spinner />}
            {t('case.addNote')}
          </button>
          <span>{t('case.notePlaceholder')}</span>
          <span className="ml-auto">{t('case.noteHint')}</span>
        </div>
      )}
      {state.errors.note ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, state.errors.note)}</p> : null}
    </form>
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
      <FileText size={13} aria-hidden /> <span className="truncate">{a.fileName ?? t('page.file')}</span> <span className={muted}>{bytes(a.sizeBytes)}</span>
      {open && s.kind === 'error' && <span className="text-[var(--ark-red)]">{t('media.failed')}</span>}
    </button>
  );
}

const convoLabel = (t: ReturnType<typeof useT>, c: ConversationSummary): string => (c.channel === 'voice' ? t('page.voiceCall') : t('page.chat'));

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
    <div>
      {detail.conversations.length === 0 && photos.length === 0 && files.length === 0 && <p className={`m-0 text-[14px] ${muted}`}>{t('page.noConversation')}</p>}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {detail.conversations.map((c) => (
          <li key={c.conversationId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px]">
            <span>{convoLabel(t, c)}</span>
            <span className={muted}>· {timeOnly(c.startedAt, loc)}</span>
            {c.status === 'active' && <span className="rounded-full bg-[var(--ark-brand)] px-2 text-[12px] text-[var(--ark-dark-100)]">{t('live.active')}</span>}
            <span className="flex-1" />
            <button type="button" className={quietLink} onClick={() => setReading(c.conversationId)}>{t('evidence.readTranscript')}</button>
            {c.status === 'active' && (
              <Link to={`/live/${encodeURIComponent(c.conversationId)}`} className={`${quietLink} inline-flex items-center gap-1`}>
                <Radio size={12} aria-hidden /> {t('evidence.watchLive')}
              </Link>
            )}
            {c.summary && <p className={`m-0 basis-full text-[13px] ${muted}`}>{c.summary}</p>}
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
          <p className={`mt-2 text-xs ${muted}`}>{t('evidence.uploaded', { who: photo.uploadedBy.name, when: dateTime(photo.uploadedAt, loc), size: bytes(photo.sizeBytes) })}</p>
        </Dialog>
      )}
    </div>
  );
}

function GuestBlock({ g, onLinks }: { g: GuestContext; onLinks(): void }) {
  const t = useT();
  const loc = useLocale();
  const [contact, setContact] = useState(false);
  const rows: [string, ReactNode][] = [
    [t('page.stay'), stayRange(g.checkIn, g.checkOut, loc)],
    [t('page.language'), g.language.toUpperCase()],
    ...(g.unitName ? [[t('buildings.unit'), g.unitName] as [string, ReactNode]] : []),
  ];
  return (
    <li className="flex flex-col gap-3">
      <p className="ark-t-display-18 m-0">{g.guestName}</p>
      <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className={muted}>{k}</dt>
            <dd className="m-0">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {(g.email || g.phone) && (
          <button type="button" className={pill} aria-expanded={contact} onClick={() => setContact((v) => !v)}>
            {contact ? t('page.hideContact') : t('page.showContact')}
          </button>
        )}
        <button type="button" className={pill} onClick={onLinks}>{t('nav.links')}</button>
      </div>
      {contact && (
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[14px]">
          {g.email && <a className="ark-focusable underline underline-offset-4" href={`mailto:${g.email}`}>{g.email}</a>}
          {g.phone && <a className="ark-focusable underline underline-offset-4" href={`tel:${g.phone}`}>{g.phone}</a>}
          <span className={`text-[13px] ${muted}`}>{t('guest.contactPrivate')}</span>
        </p>
      )}
    </li>
  );
}

function Guest({ detail, onLinks }: { detail: TicketDetail; onLinks(g: GuestContext): void }) {
  const t = useT();
  const loc = useLocale();
  const r = detail.row;
  return (
    <div className="flex flex-col gap-6">
      {detail.guests.length === 0 ? (
        <p className={`m-0 text-[14px] ${muted}`}>{t('guest.noneBody')}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-6 p-0">
          {detail.guests.map((g) => (
            <GuestBlock key={g.reservationId} g={g} onLinks={() => onLinks(g)} />
          ))}
        </ul>
      )}
      <p className={`m-0 text-[13px] ${muted}`}>
        {label(t, 'category', r.category)} · {label(t, 'channel', r.channel)} · {t('case.created', { when: dateTime(r.createdAt, loc) })}
      </p>
    </div>
  );
}

type Tab = 'activity' | 'steps' | 'conversation' | 'guest';
const TABS: { id: Tab; key: MessageKey }[] = [
  { id: 'activity', key: 'tab.activity' },
  { id: 'steps', key: 'tab.steps' },
  { id: 'conversation', key: 'tab.conversation' },
  { id: 'guest', key: 'tab.guest' },
];

function Tabs({ value, onChange, counts }: { value: Tab; onChange(t: Tab): void; counts: Partial<Record<Tab, number>> }) {
  const t = useT();
  return (
    <div role="tablist" aria-label={t('tab.label')} className="flex gap-5 border-b border-[var(--ark-divider)]">
      {TABS.map((x) => {
        const on = x.id === value;
        const n = counts[x.id];
        return (
          <button
            key={x.id}
            id={`tab-${x.id}`}
            role="tab"
            type="button"
            aria-selected={on}
            aria-controls={`panel-${x.id}`}
            onClick={() => onChange(x.id)}
            className={`ark-focusable -mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-[14px] transition-colors ${on ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]'}`}
          >
            {t(x.key)}
            {n ? <span className="text-[12px] tabular-nums opacity-60">{n}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function TicketDetailView({ detail, state, rejectTick = 0, now }: { detail: TicketDetail; state: TicketDetailState; rejectTick?: number; now: Date }) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('activity');
  const [linksFor, setLinksFor] = useState<GuestContext | null>(null);
  const [copied, setCopied] = useState(false);
  const r = detail.row;
  const openSteps = detail.children.filter((c) => !DONE.has(c.status)).length + detail.actions.filter((a) => a.executable).length;
  const copyId = () => {
    void navigator.clipboard?.writeText(r.ticketId).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <article aria-label={r.title} className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
      <Header detail={detail} now={now} />
      {state.error ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{t('workspace.refreshFailed', { reason: errorMessage(t, state.error) })}</p> : null}
      <Suggestion detail={detail} state={state} rejectTick={rejectTick} />
      <Ownership
        detail={detail}
        state={state}
        menuExtra={(close) => (
          <>
            {detail.guests.map((g) => (
              <button
                key={g.reservationId}
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={() => {
                  close();
                  setLinksFor(g);
                }}
              >
                {detail.guests.length > 1 ? t('page.guestLinkFor', { name: g.guestName }) : t('nav.links')}
              </button>
            ))}
            {detail.parentId && (
              <Link role="menuitem" className={menuItem} to={`/t/${encodeURIComponent(detail.parentId)}`} onClick={close}>
                {t('page.openParent')}
              </Link>
            )}
            <button type="button" role="menuitem" className={menuItem} onClick={copyId}>
              {copied ? t('links.copied') : t('page.copyId')}
            </button>
          </>
        )}
      />
      <div className="flex flex-col gap-4">
        <Tabs value={tab} onChange={setTab} counts={{ steps: openSteps, conversation: detail.conversations.length + detail.attachments.length }} />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'activity' && (
            <>
              {detail.summary && <p className="m-0 mb-3 max-w-[68ch] text-[14px] leading-[1.55]">{detail.summary}</p>}
              <Timeline entries={detail.timeline} />
              {detail.allowedCommands.includes('note') && <NoteBox detail={detail} state={state} />}
            </>
          )}
          {tab === 'steps' && <Steps detail={detail} state={state} />}
          {tab === 'conversation' && <Conversation detail={detail} state={state} />}
          {tab === 'guest' && <Guest detail={detail} onLinks={setLinksFor} />}
        </div>
      </div>
      {linksFor && (
        <Dialog title={t('page.guestLinkFor', { name: linksFor.guestName })} onClose={() => setLinksFor(null)}>
          <GuestLinkManager reservationId={linksFor.reservationId} />
        </Dialog>
      )}
    </article>
  );
}

/** The right pane (or the full page on narrow screens) for `/t/:ticketId`. */
export default function TicketPane() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const ctx = useOutletContext<HomeContext | undefined>();
  const state = useTicketDetail(ticketId);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (ctx) return;
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, [ctx]);
  useEffect(() => {
    if (state.detail) document.title = `${ticketNo(state.detail.row)} ${state.detail.row.title} · ${t('app.title')}`;
  }, [state.detail, t]);

  if (state.error && !state.detail) {
    if (errorStatus(state.error) === 404)
      return (
        <div className="mx-auto w-full max-w-[760px] px-8 py-8">
          <BackToList />
          <h1 className="ark-t-display-24 mb-2 mt-4">{t('workspace.notFound')}</h1>
          <p className={`m-0 ${muted}`}>{t('workspace.notFoundBody')}</p>
        </div>
      );
    return <ErrorState message={errorMessage(t, state.error)} onRetry={() => void state.reload()} />;
  }
  if (!state.detail || state.detail.row.ticketId !== ticketId) return <Loading label={t('workspace.loading')} />;
  return <TicketDetailView key={ticketId} detail={state.detail} state={state} rejectTick={ctx?.rejectTick ?? 0} now={ctx?.now ?? now} />;
}
