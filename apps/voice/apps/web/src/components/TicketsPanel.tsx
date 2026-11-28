import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  FastForward,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
  Zap
} from 'lucide-react';
import type {
  BuildingOccupancy,
  KbUpdateDraft,
  ParentTicket,
  ProactiveSignal,
  ProposedAction,
  SubTicket,
  SubTicketStatus,
  TriageProvenance,
  UrgencyLevel
} from '@arbio-station/voice-protocol';
import {
  approveKbDraft,
  approveTicketAction,
  fetchSituations,
  fetchTickets,
  rejectKbDraft,
  rejectTicketAction,
  replayTicketEvent,
  resolveTicket,
  scanProactiveSignals,
  triggerProactiveTicket,
  updateSubTicketStatus
} from '@arbio-station/voice-client/lib/api';
import type { SituationSummary } from '@arbio-station/voice-client/lib/protocol';

export const DEFAULT_ARBIO_SCENARIOS: SituationSummary[] = [
  {
    id: 'S01',
    title: 'Boiler F.28 + Building Full',
    whatIsGoingOn: 'Heating boiler error F.28 in Lindenhof Loft 31 while all building units are occupied.',
    whatCanStillHappenCount: 3,
    unitIds: ['unt-a80ad179fd0b']
  },
  {
    id: 'S02',
    title: '9% Lock Battery + Keybox Conflict',
    whatIsGoingOn: 'Smart lock battery critically low with conflicting keybox codes between live units data and stale KB.',
    whatCanStillHappenCount: 3,
    unitIds: ['unt-04d1cfc2733a']
  },
  {
    id: 'S04',
    title: 'Vorderhaus Heating Pump Swap',
    whatIsGoingOn: 'Building-wide heating outage affecting multiple Lindenhof units.',
    whatCanStillHappenCount: 3,
    unitIds: ['unt-a80ad179fd0b', 'unt-6afae923ccc8']
  },
  {
    id: 'S08',
    title: 'Silent Double Booking',
    whatIsGoingOn: 'Overlapping reservations detected on Kanalblick 1.2 before guest arrival.',
    whatCanStillHappenCount: 5,
    unitIds: ['unt-467bd4d4d64f']
  },
  {
    id: 'S11',
    title: 'Bed Bugs + Owner Veto',
    whatIsGoingOn: 'Pest report in Stadtbahn Studio requiring specialist dispatch, calendar block, and owner approval gate.',
    whatCanStillHappenCount: 5,
    unitIds: ['unt-cab3955b7c25']
  }
];

const SUB_TICKET_STATUS_OPTIONS: SubTicketStatus[] = [
  'open',
  'blocked',
  'assigned',
  'in-progress',
  'waiting',
  'resolved',
  'cancelled'
];

export interface UrgencyBadgeMeta {
  label: string;
  shortLabel: string;
  tone: 'critical' | 'high' | 'medium' | 'low';
  className: string;
}

export function urgencyBadgeMeta(level: UrgencyLevel): UrgencyBadgeMeta {
  switch (level) {
    case 'P0':
      return { label: 'P0 · Critical', shortLabel: 'P0', tone: 'critical', className: 'urgency-p0' };
    case 'P1':
      return { label: 'P1 · High', shortLabel: 'P1', tone: 'high', className: 'urgency-p1' };
    case 'P2':
      return { label: 'P2 · Medium', shortLabel: 'P2', tone: 'medium', className: 'urgency-p2' };
    case 'P3':
      return { label: 'P3 · Low', shortLabel: 'P3', tone: 'low', className: 'urgency-p3' };
  }
}

export interface ProvenanceBadgeMeta {
  label: string;
  live: boolean;
  detail: string;
}

/** Honest provenance badge: never labels deterministic fallback output as live model output. */
export function formatProvenanceBadge(provenance?: TriageProvenance): ProvenanceBadgeMeta {
  if (!provenance) {
    return {
      label: 'Deterministic Fallback',
      live: false,
      detail: 'No live LLM or OpenJev telemetry recorded.'
    };
  }

  if (!provenance.live) {
    return {
      label: `Deterministic Fallback · ${provenance.engine}`,
      live: false,
      detail: provenance.note ?? 'Deterministic playbook & rule engine (live: false).'
    };
  }

  const normalized = provenance.engine.toLowerCase();
  const baseLabel = normalized.includes('gemini')
    ? 'Live Gemini'
    : normalized.includes('jev') || normalized.includes('systemone')
      ? 'Live OpenJev'
      : `Live ${provenance.engine}`;
  const label = provenance.model ? `${baseLabel} · ${provenance.model}` : baseLabel;
  const latencyText = provenance.latencyMs !== undefined ? `${Math.round(provenance.latencyMs)} ms` : '';
  const detailParts = [latencyText, provenance.note ?? ''].filter(Boolean);
  return {
    label,
    live: true,
    detail: detailParts.join(' · ') || 'Live model triage response'
  };
}

export interface OccupancyBannerMeta {
  tone: 'critical' | 'available';
  headline: string;
  detail: string;
}

export function formatBuildingOccupancyBanner(occupancy: BuildingOccupancy): OccupancyBannerMeta {
  const buildingLabel = occupancy.buildingName ?? occupancy.buildingId;
  if (occupancy.buildingFullNoRelocation) {
    const cityFallback = occupancy.freeSameCityUnits.length > 0
      ? ` ${occupancy.freeSameCityUnits.length} same-city unit${occupancy.freeSameCityUnits.length === 1 ? '' : 's'} available if needed.`
      : '';
    return {
      tone: 'critical',
      headline: `Building Full (${occupancy.occupiedUnits}/${occupancy.totalUnits} occupied) — No in-building relocation, escalated repair`,
      detail: `${buildingLabel} (${occupancy.city}, ${occupancy.windowFrom} → ${occupancy.windowTo}): ${occupancy.reason}.${cityFallback}`
    };
  }

  return {
    tone: 'available',
    headline: `Spare room in building (${occupancy.freeSameBuildingUnits.length} free of ${occupancy.totalUnits}) — Relocation proposed`,
    detail: `${buildingLabel} (${occupancy.city}): spare unit${occupancy.freeSameBuildingUnits.length === 1 ? '' : 's'} ${occupancy.freeSameBuildingUnits.join(', ')}. ${occupancy.reason}`
  };
}

export function isSubTicketBlocked(
  subTicket: Pick<SubTicket, 'status' | 'blockedByIds'>,
  ticket?: Pick<ParentTicket, 'subTickets'>
): boolean {
  if (subTicket.status === 'resolved' || subTicket.status === 'cancelled') return false;
  if (subTicket.status === 'blocked') return true;
  if (!ticket || subTicket.blockedByIds.length === 0) return false;
  return subTicket.blockedByIds.some((blockerId) => {
    const blocker = ticket.subTickets.find((candidate) => candidate.id === blockerId);
    return blocker !== undefined && blocker.status !== 'resolved' && blocker.status !== 'cancelled';
  });
}

export interface ActionApprovalState {
  allowed: boolean;
  label: string;
  reason?: string;
}

export function getActionApprovalState(
  action: Pick<ProposedAction, 'status' | 'risk'>,
  subTicketBlocked = false
): ActionApprovalState {
  if (action.status !== 'proposed') {
    return { allowed: false, label: action.status, reason: `Action is already ${action.status}.` };
  }
  if (action.risk === 'human-only') {
    return {
      allowed: false,
      label: 'Manual human-only action',
      reason: 'Manual human-only action — handle directly outside one-click execution.'
    };
  }
  if (subTicketBlocked) {
    return {
      allowed: false,
      label: 'Blocked — await owner approval',
      reason: 'This Baby Ticket is blocked pending prerequisite approval.'
    };
  }
  return { allowed: true, label: 'Approve & Execute' };
}

export function formatOwnerShiftLabel(owner?: string, shift?: SubTicket['ownerShiftStatus']): string {
  if (!owner) return 'Unassigned';
  if (!shift || shift === 'unknown') return owner;
  return `${owner} · ${shift}`;
}

export function canApproveKbDraft(canApproveKb: boolean, draft: Pick<KbUpdateDraft, 'status' | 'qualityGate'>): boolean {
  return canApproveKb && draft.status === 'pending-approval' && draft.qualityGate.passed && draft.qualityGate.piiClean;
}

export function canRejectKbDraft(canApproveKb: boolean, draft: Pick<KbUpdateDraft, 'status'>): boolean {
  return canApproveKb && draft.status === 'pending-approval';
}

function formatDateTime(iso?: string): string {
  if (!iso) return '';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatSignalKind(kind: ProactiveSignal['kind']): string {
  return kind.replace(/-/g, ' ');
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function upsertTicket(list: ParentTicket[], next: ParentTicket): ParentTicket[] {
  const exists = list.some((item) => item.id === next.id);
  if (exists) return list.map((item) => (item.id === next.id ? next : item));
  return [next, ...list];
}

function upsertKbDraft(list: KbUpdateDraft[], next: KbUpdateDraft): KbUpdateDraft[] {
  const exists = list.some((item) => item.id === next.id);
  if (exists) return list.map((item) => (item.id === next.id ? next : item));
  return [next, ...list];
}

interface ProposedActionItemProps {
  action: ProposedAction;
  draftKey: string;
  draftValue: string;
  busy: boolean;
  subTicketBlocked?: boolean;
  onDraftChange: (key: string, value: string) => void;
  onApprove: () => void;
  onReject: () => void;
}

function ProposedActionItem({
  action,
  draftKey,
  draftValue,
  busy,
  subTicketBlocked = false,
  onDraftChange,
  onApprove,
  onReject
}: ProposedActionItemProps) {
  const pending = action.status === 'proposed';
  const approval = getActionApprovalState(action, subTicketBlocked);

  return (
    <li className={`proposed-action-row status-${action.status}`}>
      <div className="proposed-action-top">
        <div className="proposed-action-title">
          <strong>{action.label}</strong>
          <div className="badge-cluster">
            <span className="meta-pill">{action.type}</span>
            <span className={`meta-pill risk-${action.risk}`}>{action.risk}</span>
            <span className={`meta-pill action-status-${action.status}`}>{action.status}</span>
          </div>
        </div>
      </div>

      {pending ? (
        <div className="proposed-action-editor">
          <label>
            Editable localized draft
            <textarea
              rows={2}
              value={draftValue}
              disabled={busy || !approval.allowed}
              maxLength={4000}
              placeholder="Optional message or dispatch instruction…"
              onChange={(event) => onDraftChange(draftKey, event.target.value)}
            />
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button primary small-button"
              disabled={busy || !approval.allowed}
              title={approval.reason}
              onClick={onApprove}
            >
              <Check aria-hidden="true" size={14} />
              {approval.label}
            </button>
            <button type="button" className="button secondary small-button" disabled={busy} onClick={onReject}>
              <X aria-hidden="true" size={14} />
              Reject
            </button>
          </div>
        </div>
      ) : (
        <div className="proposed-action-decided">
          {action.draft ? <p className="action-draft-preview">{action.draft}</p> : null}
          {action.approvedBy || action.decidedAt ? (
            <p className="muted-text">
              {action.approvedBy ? `Decided by ${action.approvedBy}` : 'Decision recorded'}
              {action.decidedAt ? ` · ${formatDateTime(action.decidedAt)}` : ''}
            </p>
          ) : null}
        </div>
      )}
    </li>
  );
}

export interface TicketsPanelProps {
  sessionId: string;
  token: string;
  canApproveKb: boolean;
  /** Increments when live WS trace receives ticket-intake/human-action updates to auto-refresh tickets. */
  liveSignal?: number;
}

export function TicketsPanel({ sessionId, token, canApproveKb, liveSignal = 0 }: TicketsPanelProps) {
  const [tickets, setTickets] = useState<ParentTicket[]>([]);
  const [kbDrafts, setKbDrafts] = useState<KbUpdateDraft[]>([]);
  const [situations, setSituations] = useState<SituationSummary[]>(DEFAULT_ARBIO_SCENARIOS);
  const [selectedSituationId, setSelectedSituationId] = useState<string>(DEFAULT_ARBIO_SCENARIOS[0]?.id ?? 'S01');
  const [signals, setSignals] = useState<ProactiveSignal[]>([]);
  const [scanExecuted, setScanExecuted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [actionDraftEdits, setActionDraftEdits] = useState<Record<string, string>>({});
  const [subStatusDrafts, setSubStatusDrafts] = useState<Record<string, SubTicketStatus>>({});
  const [subNoteDrafts, setSubNoteDrafts] = useState<Record<string, string>>({});
  const [resolveSummaries, setResolveSummaries] = useState<Record<string, string>>({});
  const [resolveGuestMessages, setResolveGuestMessages] = useState<Record<string, string>>({});
  const [resolveAutoKb, setResolveAutoKb] = useState<Record<string, boolean>>({});
  const [replayNotes, setReplayNotes] = useState<Record<string, { event: string; remaining: number }>>({});

  const loadWorkspace = useCallback(async (silent = false): Promise<void> => {
    setLoading(true);
    try {
      const [ticketResult, situationResult] = await Promise.allSettled([
        fetchTickets(sessionId, token),
        fetchSituations(sessionId, token)
      ]);

      if (ticketResult.status === 'fulfilled') {
        setTickets(ticketResult.value.tickets);
        setKbDrafts(ticketResult.value.kbDrafts);
      } else if (!silent) {
        setStatusNotice({ kind: 'error', text: errorText(ticketResult.reason, 'Tickets could not be loaded.') });
      }

      if (situationResult.status === 'fulfilled' && situationResult.value.situations.length > 0) {
        setSituations(situationResult.value.situations);
        setSelectedSituationId((current) =>
          situationResult.value.situations.some((item) => item.id === current)
            ? current
            : situationResult.value.situations[0]?.id ?? current
        );
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId, token]);

  useEffect(() => {
    void loadWorkspace(true);
  }, [loadWorkspace, liveSignal]);

  const getDraftValue = (key: string, initial?: string): string => {
    const edited = actionDraftEdits[key];
    return edited !== undefined ? edited : (initial ?? '');
  };

  const setDraftValue = (key: string, value: string): void => {
    setActionDraftEdits((current) => ({ ...current, [key]: value }));
  };

  const handleScanProactive = async (): Promise<void> => {
    setBusyKey('scan');
    setStatusNotice(null);
    try {
      const response = await scanProactiveSignals(sessionId, token);
      setSignals(response.signals);
      setScanExecuted(true);
      setStatusNotice({
        kind: 'info',
        text: response.signals.length > 0
          ? `Proactive scan detected ${response.signals.length} anomaly signal${response.signals.length === 1 ? '' : 's'}.`
          : 'Proactive scan completed — no new anomalies detected.'
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Proactive scan failed.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTriggerScenario = async (input: { signalId?: string; situationId?: string }, key: string): Promise<void> => {
    setBusyKey(key);
    setStatusNotice(null);
    try {
      const response = await triggerProactiveTicket(sessionId, token, input);
      setTickets((current) => upsertTicket(current, response.ticket));
      setStatusNotice({
        kind: 'success',
        text: response.deduplicated
          ? `Linked to existing active ticket ${response.ticket.id} (deduplicated).`
          : `Opened parent ticket ${response.ticket.id} with ${response.ticket.subTickets.length} Baby Ticket${response.ticket.subTickets.length === 1 ? '' : 's'}.`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Could not trigger scenario ticket.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveAction = async (ticketId: string, action: ProposedAction, subTicketId?: string): Promise<void> => {
    const draftKey = subTicketId ? `${ticketId}:${subTicketId}:${action.id}` : `${ticketId}:${action.id}`;
    setBusyKey(`approve:${draftKey}`);
    setStatusNotice(null);
    try {
      const editedDraft = getDraftValue(draftKey, action.draft).trim();
      const response = await approveTicketAction(sessionId, token, ticketId, action.id, {
        ...(editedDraft ? { editedDraft } : {}),
        ...(subTicketId ? { subTicketId } : {})
      });
      setTickets((current) => upsertTicket(current, response.ticket));
      const unblockedNote = response.unblockedSubTicketIds.length > 0
        ? ` Unblocked Baby Tickets: ${response.unblockedSubTicketIds.join(', ')}.`
        : '';
      setStatusNotice({
        kind: 'success',
        text: `Approved & executed "${response.action.label}".${unblockedNote}`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Action approval failed.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRejectAction = async (ticketId: string, action: ProposedAction, subTicketId?: string): Promise<void> => {
    const draftKey = subTicketId ? `${ticketId}:${subTicketId}:${action.id}` : `${ticketId}:${action.id}`;
    setBusyKey(`reject:${draftKey}`);
    setStatusNotice(null);
    try {
      const response = await rejectTicketAction(sessionId, token, ticketId, action.id, {
        reason: 'Rejected by staff in ticket workspace',
        ...(subTicketId ? { subTicketId } : {})
      });
      setTickets((current) => upsertTicket(current, response.ticket));
      setStatusNotice({ kind: 'info', text: `Rejected "${response.action.label}".` });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Action rejection failed.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateSubTicket = async (
    ticketId: string,
    subTicket: SubTicket,
    forceUnblock = false
  ): Promise<void> => {
    const key = `sub:${ticketId}:${subTicket.id}`;
    setBusyKey(key);
    setStatusNotice(null);
    try {
      const nextStatus = subStatusDrafts[subTicket.id] ?? subTicket.status;
      const note = subNoteDrafts[subTicket.id]?.trim();
      const response = await updateSubTicketStatus(sessionId, token, ticketId, subTicket.id, {
        status: forceUnblock && nextStatus === 'blocked' ? 'open' : nextStatus,
        ...(note ? { note } : {}),
        ...(forceUnblock ? { forceUnblock: true } : {})
      });
      setTickets((current) => upsertTicket(current, response.ticket));
      setSubNoteDrafts((current) => ({ ...current, [subTicket.id]: '' }));
      const unblockedNote = response.unblockedSubTicketIds.length > 0
        ? ` Unblocked: ${response.unblockedSubTicketIds.join(', ')}.`
        : '';
      setStatusNotice({
        kind: 'success',
        text: `Updated Baby Ticket "${response.subTicket.title}" → ${response.subTicket.status}.${unblockedNote}`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Baby Ticket update failed.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleReplayEvent = async (ticket: ParentTicket): Promise<void> => {
    setBusyKey(`replay:${ticket.id}`);
    setStatusNotice(null);
    try {
      const response = await replayTicketEvent(
        sessionId,
        token,
        ticket.id,
        ticket.situationId ? { situationId: ticket.situationId } : {}
      );
      setTickets((current) => upsertTicket(current, response.ticket));
      setReplayNotes((current) => ({
        ...current,
        [ticket.id]: { event: response.replayedEvent, remaining: response.remainingEvents }
      }));
      setStatusNotice({
        kind: 'info',
        text: `Replayed follow-up event (${response.remainingEvents} remaining): ${response.replayedEvent}`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'No follow-up event could be replayed.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveTicket = async (ticket: ParentTicket): Promise<void> => {
    const resolutionSummary = (resolveSummaries[ticket.id] ?? '').trim();
    if (!resolutionSummary) {
      setStatusNotice({ kind: 'error', text: 'Enter a brief resolution summary before resolving.' });
      return;
    }
    setBusyKey(`resolve:${ticket.id}`);
    setStatusNotice(null);
    try {
      const guestMessage = (resolveGuestMessages[ticket.id] ?? '').trim();
      const autoDraftKb = resolveAutoKb[ticket.id] ?? true;
      const response = await resolveTicket(sessionId, token, ticket.id, {
        resolutionSummary,
        ...(guestMessage ? { guestMessage } : {}),
        autoDraftKb
      });
      setTickets((current) => upsertTicket(current, response.ticket));
      if (response.kbDraft) {
        setKbDrafts((current) => upsertKbDraft(current, response.kbDraft!));
      }
      setResolveSummaries((current) => ({ ...current, [ticket.id]: '' }));
      setResolveGuestMessages((current) => ({ ...current, [ticket.id]: '' }));
      setStatusNotice({
        kind: 'success',
        text: response.kbDraft
          ? `Ticket ${ticket.id} resolved and KB update draft "${response.kbDraft.title}" queued for operator review.`
          : `Ticket ${ticket.id} resolved.`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'Could not resolve ticket.') });
    } finally {
      setBusyKey(null);
    }
  };

  const handleKbDecision = async (draft: KbUpdateDraft, approve: boolean): Promise<void> => {
    if (!canApproveKb) return;
    setBusyKey(`kb:${draft.id}`);
    setStatusNotice(null);
    try {
      const response = approve
        ? await approveKbDraft(sessionId, token, draft.id)
        : await rejectKbDraft(sessionId, token, draft.id, 'Rejected by operator during KB write-back review');
      setKbDrafts((current) => upsertKbDraft(current, response.kbDraft));
      setStatusNotice({
        kind: approve ? 'success' : 'info',
        text: approve
          ? `Approved KB update "${response.kbDraft.title}" for ${response.kbDraft.targetLayer} layer.`
          : `Rejected KB update "${response.kbDraft.title}".`
      });
    } catch (error: unknown) {
      setStatusNotice({ kind: 'error', text: errorText(error, 'KB draft decision failed.') });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="panel tickets-workspace" aria-labelledby="tickets-workspace-title">
      <div className="panel-heading tickets-workspace-header">
        <div>
          <h2 id="tickets-workspace-title">Agentic ticket workspace</h2>
          <p className="muted-text">
            Parent tickets, per-team Baby Tickets with dependency gates, building occupancy checks, live event replay, and human-gated KB write-back.
          </p>
        </div>
        <div className="tickets-toolbar">
          <button
            type="button"
            className="button secondary small-button"
            disabled={busyKey !== null}
            onClick={() => void loadWorkspace(false)}
          >
            <RefreshCw aria-hidden="true" size={15} />
            Refresh
          </button>
          <button
            type="button"
            className="button secondary small-button"
            disabled={busyKey !== null}
            onClick={() => void handleScanProactive()}
          >
            <BellRing aria-hidden="true" size={15} />
            {busyKey === 'scan' ? 'Scanning…' : 'Scan Proactive Alerts'}
          </button>
        </div>
      </div>

      <div className="scenario-trigger-bar">
        <label className="scenario-select-label">
          Trigger Arbio Scenario
          <select
            aria-label="Trigger Arbio Scenario"
            value={selectedSituationId}
            disabled={busyKey !== null}
            onChange={(event) => setSelectedSituationId(event.target.value)}
          >
            {situations.map((situation) => (
              <option key={situation.id} value={situation.id}>
                {situation.id} — {situation.title} ({situation.whatCanStillHappenCount} follow-up{situation.whatCanStillHappenCount === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="button primary small-button"
          disabled={busyKey !== null || !selectedSituationId}
          onClick={() => void handleTriggerScenario({ situationId: selectedSituationId }, `trigger:${selectedSituationId}`)}
        >
          <Zap aria-hidden="true" size={15} />
          {busyKey === `trigger:${selectedSituationId}` ? 'Triggering…' : 'Trigger Scenario'}
        </button>
      </div>

      {statusNotice ? (
        <p
          className={`status-text tickets-notice ${statusNotice.kind === 'error' ? 'error' : statusNotice.kind === 'success' ? 'success' : ''}`}
          role="status"
        >
          {statusNotice.text}
        </p>
      ) : null}

      {signals.length > 0 || scanExecuted ? (
        <div className="proactive-signals-strip" aria-labelledby="proactive-signals-title">
          <div className="strip-header">
            <h3 id="proactive-signals-title">Proactive alerts ({signals.length})</h3>
            <span className="muted-text">Detected from operational data before a guest calls</span>
          </div>
          {signals.length === 0 ? (
            <div className="empty-state small">No active proactive anomalies detected.</div>
          ) : (
            <ul className="proactive-signal-grid">
              {signals.map((signal) => {
                const urgency = urgencyBadgeMeta(signal.severity);
                const triggerKey = `signal:${signal.id}`;
                return (
                  <li key={signal.id} className="proactive-signal-card">
                    <div className="badge-cluster">
                      <span className={`urgency-badge ${urgency.className}`}>{urgency.shortLabel}</span>
                      <span className="meta-pill">{formatSignalKind(signal.kind)}</span>
                      <span className="meta-pill">{signal.suggestedTeam}</span>
                      {signal.situationId ? <span className="meta-pill">{signal.situationId}</span> : null}
                    </div>
                    <h4>{signal.title}</h4>
                    <p className="muted-text">{signal.summary}</p>
                    <div className="signal-card-footer">
                      <span className="signal-unit-tag">Unit: {signal.unitId}</span>
                      <button
                        type="button"
                        className="button primary small-button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void handleTriggerScenario(
                            { signalId: signal.id, ...(signal.situationId ? { situationId: signal.situationId } : {}) },
                            triggerKey
                          )
                        }
                      >
                        <Play aria-hidden="true" size={14} />
                        {busyKey === triggerKey ? 'Opening…' : 'Open Ticket'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {loading ? <div className="empty-state small">Loading tickets and KB drafts…</div> : null}

      {!loading && tickets.length === 0 ? (
        <div className="empty-state small">
          No open tickets yet. Trigger an Arbio scenario above, scan proactive alerts, or wait for a guest to submit a case.
        </div>
      ) : null}

      {!loading && tickets.length > 0 ? (
        <ol className="parent-ticket-list">
          {tickets.map((ticket) => {
            const urgency = urgencyBadgeMeta(ticket.urgency.level);
            const provenance = formatProvenanceBadge(ticket.triageProvenance);
            const occupancyBanner = ticket.buildingOccupancy ? formatBuildingOccupancyBanner(ticket.buildingOccupancy) : null;
            const replayNote = replayNotes[ticket.id];
            const isClosed = ticket.status === 'resolved' || ticket.status === 'closed';

            return (
              <li key={ticket.id} className={`parent-ticket-card border-${urgency.tone}`}>
                <header className="parent-ticket-header">
                  <div className="badge-cluster">
                    <span className={`urgency-badge ${urgency.className}`}>{urgency.label}</span>
                    <span className="meta-pill scope-pill">scope: {ticket.scope}</span>
                    <span className="ticket-status-pill">{ticket.status}</span>
                    <span className="meta-pill">{ticket.team}</span>
                    {ticket.situationId ? <span className="meta-pill scenario-pill">{ticket.situationId}</span> : null}
                    {ticket.needsHumanTriage ? <span className="demo-badge">Needs Human Triage</span> : null}
                  </div>
                  <div className="badge-cluster">
                    {ticket.dueBy ? (
                      <span className="sla-pill" title={`SLA due by ${ticket.dueBy}`}>
                        <Clock aria-hidden="true" size={13} />
                        SLA {formatDateTime(ticket.dueBy)}
                      </span>
                    ) : null}
                    <span
                      className={`provenance-badge ${provenance.live ? 'live' : 'fallback'}`}
                      title={provenance.detail}
                    >
                      {provenance.label}
                    </span>
                  </div>
                </header>

                <div className="parent-ticket-summary">
                  <h3>{ticket.title}</h3>
                  <p className="muted-text">
                    Unit <strong>{ticket.unitId}</strong> ({ticket.city})
                    {ticket.reservationId ? ` · Reservation ${ticket.reservationId}` : ''}
                    {ticket.owner ? ` · Owner ${ticket.owner}` : ''}
                    {' · '}
                    {ticket.urgency.reason}
                  </p>
                  {ticket.urgency.modifiers.length > 0 ? (
                    <div className="badge-cluster modifier-row">
                      {ticket.urgency.modifiers.map((modifier) => (
                        <span
                          key={modifier}
                          className={`meta-pill ${modifier === 'building-full-no-relocation' ? 'modifier-critical' : ''}`}
                        >
                          {modifier}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <p className="guest-status-callout">
                    <strong>Guest sees:</strong> {ticket.guestStatus}
                  </p>
                </div>

                {occupancyBanner ? (
                  <div className={`occupancy-banner tone-${occupancyBanner.tone}`}>
                    <Building2 aria-hidden="true" size={18} />
                    <div>
                      <strong>{occupancyBanner.headline}</strong>
                      <p>{occupancyBanner.detail}</p>
                    </div>
                  </div>
                ) : null}

                {ticket.conflictWarnings.length > 0 ? (
                  <div className="conflict-warnings-box">
                    <div className="conflict-warnings-heading">
                      <AlertTriangle aria-hidden="true" size={16} />
                      <strong>Source conflicts detected ({ticket.conflictWarnings.length})</strong>
                    </div>
                    <ul className="conflict-warnings-list">
                      {ticket.conflictWarnings.map((warning) => (
                        <li key={warning.id} className={`conflict-warning-item severity-${warning.severity}`}>
                          <div className="conflict-comparison">
                            <span className="meta-pill">{warning.topic}</span>
                            <span className="conflict-winner">
                              Authoritative: <strong>{warning.winnerSource}</strong> = <code>{warning.winnerValue}</code>
                            </span>
                            <span className="conflict-vs">vs</span>
                            <span className="conflict-superseded">
                              Superseded: <strong>{warning.supersededSource}</strong> = <code>{warning.supersededValue}</code>
                            </span>
                          </div>
                          <p>{warning.summary}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {ticket.subTickets.length > 0 ? (
                  <div className="subtickets-section">
                    <h4 className="subsection-heading">Per-team Baby Tickets ({ticket.subTickets.length})</h4>
                    <div className="subtickets-grid">
                      {ticket.subTickets.map((subTicket) => {
                        const subUrgency = urgencyBadgeMeta(subTicket.urgency);
                        const blocked = isSubTicketBlocked(subTicket, ticket);
                        const selectedStatus = subStatusDrafts[subTicket.id] ?? subTicket.status;
                        const subBusy = busyKey === `sub:${ticket.id}:${subTicket.id}`;

                        return (
                          <article
                            key={subTicket.id}
                            className={`subticket-card ${blocked ? 'is-blocked' : ''}`}
                          >
                            <div className="subticket-header">
                              <div className="badge-cluster">
                                <span className={`urgency-badge ${subUrgency.className}`}>{subUrgency.shortLabel}</span>
                                <span className="meta-pill team-pill">{subTicket.team}</span>
                                {blocked ? (
                                  <span className="blocked-badge">BLOCKED</span>
                                ) : (
                                  <span className="ticket-status-pill">{subTicket.status}</span>
                                )}
                              </div>
                              <span className={`shift-pill shift-${subTicket.ownerShiftStatus ?? 'unknown'}`}>
                                <UserCheck aria-hidden="true" size={13} />
                                {formatOwnerShiftLabel(subTicket.owner, subTicket.ownerShiftStatus)}
                              </span>
                            </div>

                            <h5>{subTicket.title}</h5>
                            <p className="muted-text">{subTicket.summary}</p>

                            {blocked && subTicket.blockedByIds.length > 0 ? (
                              <p className="blocked-reason">
                                Blocked by: <code>{subTicket.blockedByIds.join(', ')}</code>
                              </p>
                            ) : null}

                            {subTicket.evidenceRefs.length > 0 ? (
                              <div className="badge-cluster evidence-row">
                                {subTicket.evidenceRefs.map((ref, idx) => (
                                  <span key={`${subTicket.id}-ref-${idx}`} className="meta-pill">{ref}</span>
                                ))}
                              </div>
                            ) : null}

                            <div className="subticket-status-controls">
                              <select
                                aria-label={`Status for ${subTicket.title}`}
                                value={selectedStatus}
                                disabled={busyKey !== null}
                                onChange={(event) =>
                                  setSubStatusDrafts((current) => ({
                                    ...current,
                                    [subTicket.id]: event.target.value as SubTicketStatus
                                  }))
                                }
                              >
                                {SUB_TICKET_STATUS_OPTIONS.map((option) => (
                                  <option key={option} value={option}>{option}</option>
                                ))}
                              </select>
                              <input
                                type="text"
                                aria-label={`Note for ${subTicket.title}`}
                                placeholder="Short note…"
                                value={subNoteDrafts[subTicket.id] ?? ''}
                                disabled={busyKey !== null}
                                onChange={(event) =>
                                  setSubNoteDrafts((current) => ({ ...current, [subTicket.id]: event.target.value }))
                                }
                              />
                              <button
                                type="button"
                                className="button secondary small-button"
                                disabled={busyKey !== null}
                                onClick={() => void handleUpdateSubTicket(ticket.id, subTicket, false)}
                              >
                                {subBusy ? 'Saving…' : 'Update'}
                              </button>
                              {blocked && canApproveKb ? (
                                <button
                                  type="button"
                                  className="button secondary small-button"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleUpdateSubTicket(ticket.id, subTicket, true)}
                                >
                                  Force unblock
                                </button>
                              ) : null}
                            </div>

                            {subTicket.proposedActions.length > 0 ? (
                              <div className="subticket-actions">
                                <h6>Proposed actions</h6>
                                <ul className="proposed-action-list">
                                  {subTicket.proposedActions.map((action) => {
                                    const draftKey = `${ticket.id}:${subTicket.id}:${action.id}`;
                                    return (
                                      <ProposedActionItem
                                        key={action.id}
                                        action={action}
                                        draftKey={draftKey}
                                        draftValue={getDraftValue(draftKey, action.draft)}
                                        busy={busyKey !== null}
                                        subTicketBlocked={blocked}
                                        onDraftChange={setDraftValue}
                                        onApprove={() => void handleApproveAction(ticket.id, action, subTicket.id)}
                                        onReject={() => void handleRejectAction(ticket.id, action, subTicket.id)}
                                      />
                                    );
                                  })}
                                </ul>
                              </div>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {ticket.proposedActions.length > 0 ? (
                  <div className="parent-actions-section">
                    <h4 className="subsection-heading">Parent proposed actions ({ticket.proposedActions.length})</h4>
                    <ul className="proposed-action-list">
                      {ticket.proposedActions.map((action) => {
                        const draftKey = `${ticket.id}:${action.id}`;
                        return (
                          <ProposedActionItem
                            key={action.id}
                            action={action}
                            draftKey={draftKey}
                            draftValue={getDraftValue(draftKey, action.draft)}
                            busy={busyKey !== null}
                            onDraftChange={setDraftValue}
                            onApprove={() => void handleApproveAction(ticket.id, action)}
                            onReject={() => void handleRejectAction(ticket.id, action)}
                          />
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                <div className="ticket-timeline-section">
                  <div className="timeline-header">
                    <h4 className="subsection-heading">Timeline ({ticket.timeline.length})</h4>
                    <button
                      type="button"
                      className="button secondary small-button"
                      disabled={busyKey !== null}
                      onClick={() => void handleReplayEvent(ticket)}
                    >
                      <FastForward aria-hidden="true" size={14} />
                      {busyKey === `replay:${ticket.id}` ? 'Replaying…' : 'Replay Next Event'}
                    </button>
                  </div>
                  {replayNote ? (
                    <p className="replay-banner" role="status">
                      Latest replayed event ({replayNote.remaining} remaining): <strong>{replayNote.event}</strong>
                    </p>
                  ) : null}
                  <ol className="ticket-timeline-list">
                    {ticket.timeline.slice(-8).map((event, idx) => (
                      <li key={`${ticket.id}-tl-${idx}`} className="ticket-timeline-item">
                        <div className="timeline-meta">
                          <span>{formatDateTime(event.at)}</span>
                          <span className="meta-pill">{event.kind}</span>
                          <span className="meta-pill">{event.actor}</span>
                          <span className={`meta-pill ${event.guestVisible ? 'guest-visible-pill' : 'staff-only-pill'}`}>
                            {event.guestVisible ? 'guest-visible' : 'internal'}
                          </span>
                        </div>
                        <p>{event.text}</p>
                      </li>
                    ))}
                  </ol>
                </div>

                {!isClosed ? (
                  <div className="resolve-ticket-bar">
                    <h4 className="subsection-heading">Resolve &amp; Draft KB Update</h4>
                    <div className="resolve-fields">
                      <input
                        type="text"
                        aria-label={`Resolution summary for ${ticket.title}`}
                        placeholder="Resolution summary (e.g. Reset boiler F.28 pressure valve to 1.5 bar)"
                        value={resolveSummaries[ticket.id] ?? ''}
                        disabled={busyKey !== null}
                        onChange={(event) =>
                          setResolveSummaries((current) => ({ ...current, [ticket.id]: event.target.value }))
                        }
                      />
                      <input
                        type="text"
                        aria-label={`Guest update for ${ticket.title}`}
                        placeholder="Optional final guest message"
                        value={resolveGuestMessages[ticket.id] ?? ''}
                        disabled={busyKey !== null}
                        onChange={(event) =>
                          setResolveGuestMessages((current) => ({ ...current, [ticket.id]: event.target.value }))
                        }
                      />
                    </div>
                    <div className="resolve-actions-row">
                      <label className="toggle-row compact-toggle">
                        <input
                          type="checkbox"
                          checked={resolveAutoKb[ticket.id] ?? true}
                          disabled={busyKey !== null}
                          onChange={(event) =>
                            setResolveAutoKb((current) => ({ ...current, [ticket.id]: event.target.checked }))
                          }
                        />
                        Auto-draft KB update from resolution
                      </label>
                      <button
                        type="button"
                        className="button primary small-button"
                        disabled={busyKey !== null}
                        onClick={() => void handleResolveTicket(ticket)}
                      >
                        <CheckCircle2 aria-hidden="true" size={14} />
                        {busyKey === `resolve:${ticket.id}` ? 'Resolving…' : 'Resolve & Draft KB Update'}
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      <div className="kb-queue-section" aria-labelledby="kb-queue-title">
        <div className="strip-header">
          <h3 id="kb-queue-title">Human-gated KB write-back queue ({kbDrafts.length})</h3>
          {!canApproveKb ? (
            <span className="muted-text">View only — operator approval required to publish KB updates</span>
          ) : null}
        </div>
        {kbDrafts.length === 0 ? (
          <div className="empty-state small">No pending KB update drafts. Resolve a ticket with &ldquo;Auto-draft KB update&rdquo; to propose one.</div>
        ) : (
          <ol className="kb-draft-list">
            {kbDrafts.map((draft) => {
              const piiClean = draft.qualityGate.piiClean;
              const contradictionFree = draft.qualityGate.contradictionFree;
              const approvable = canApproveKbDraft(canApproveKb, draft);
              const rejectable = canRejectKbDraft(canApproveKb, draft);

              return (
                <li key={draft.id} className="kb-draft-card">
                  <div className="kb-draft-header">
                    <div>
                      <h4>{draft.title}</h4>
                      <p className="muted-text">
                        Ticket {draft.ticketId} · Unit {draft.unitId} · Layer: <strong>{draft.targetLayer}</strong> · Scope: {draft.scope}
                      </p>
                    </div>
                    <div className="badge-cluster">
                      <span className={`quality-badge ${piiClean ? 'clean' : 'blocked'}`}>
                        {piiClean ? <ShieldCheck aria-hidden="true" size={13} /> : <ShieldAlert aria-hidden="true" size={13} />}
                        {piiClean ? 'PII Clean' : 'PII Blocked'}
                      </span>
                      <span className={`quality-badge ${contradictionFree ? 'clean' : 'warning'}`}>
                        {contradictionFree ? 'Contradiction Free' : 'Contradiction Flagged'}
                      </span>
                      <span className={`approval-badge ${draft.status === 'approved' ? 'approved' : 'unapproved'}`}>
                        {draft.status}
                      </span>
                    </div>
                  </div>

                  <p className="kb-draft-content">{draft.proposedContent}</p>
                  <p className="muted-text">
                    <strong>Rationale:</strong> {draft.rationale} · Quality gate: {draft.qualityGate.engine} ({Math.round(draft.qualityGate.confidence * 100)}%)
                  </p>
                  {draft.qualityGate.notes.length > 0 ? (
                    <ul className="kb-gate-notes">
                      {draft.qualityGate.notes.map((note, idx) => (
                        <li key={`${draft.id}-note-${idx}`}>{note}</li>
                      ))}
                    </ul>
                  ) : null}

                  {canApproveKb && draft.status === 'pending-approval' ? (
                    <div className="button-row kb-draft-actions">
                      <button
                        type="button"
                        className="button primary small-button"
                        disabled={!approvable || busyKey !== null}
                        title={
                          !piiClean
                            ? 'Blocked by PII quality gate'
                            : !draft.qualityGate.passed
                              ? 'Blocked by quality gate'
                              : undefined
                        }
                        onClick={() => void handleKbDecision(draft, true)}
                      >
                        <Check aria-hidden="true" size={14} />
                        Approve KB Update
                      </button>
                      <button
                        type="button"
                        className="button secondary small-button"
                        disabled={!rejectable || busyKey !== null}
                        onClick={() => void handleKbDecision(draft, false)}
                      >
                        <X aria-hidden="true" size={14} />
                        Reject
                      </button>
                      {!piiClean ? (
                        <span className="status-text error">Approval disabled until PII is removed.</span>
                      ) : !draft.qualityGate.passed ? (
                        <span className="status-text error">Approval disabled until quality gate issues are resolved.</span>
                      ) : null}
                    </div>
                  ) : !canApproveKb && draft.status === 'pending-approval' ? (
                    <p className="muted-text">Only the restricted operator role can approve or reject KB write-back updates.</p>
                  ) : draft.approvedBy ? (
                    <p className="muted-text">
                      Decided by {draft.approvedBy}
                      {draft.decidedAt ? ` · ${formatDateTime(draft.decidedAt)}` : ''}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
