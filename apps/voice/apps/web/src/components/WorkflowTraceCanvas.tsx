import { Fragment, useCallback, useMemo, useState, type ComponentType, type CSSProperties } from 'react';
import {
  ArrowUpDown,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Layers,
  Mic,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Ticket,
  Trash2,
  Wrench
} from 'lucide-react';
import type {
  ExecutionTraceStage,
  ExecutionTraceStatus,
  ExecutionTraceStep
} from '@arbio-station/voice-contracts';

export const STAGE_ORDER: readonly ExecutionTraceStage[] = [
  'speech',
  'voice-tool',
  'supervisor',
  'context-enrich',
  'system-one',
  'policy-firewall',
  'ticket-intake',
  'human-action'
] as const;

export type StageNodeVisualStatus = ExecutionTraceStatus | 'idle';

interface StageDefinition {
  stage: ExecutionTraceStage;
  stepNumber: number;
  title: string;
  shortTitle: string;
  subtitle: string;
  accentColor: string;
  Icon: ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>;
}

const STAGE_DEFINITIONS: Record<ExecutionTraceStage, StageDefinition> = {
  speech: {
    stage: 'speech',
    stepNumber: 1,
    title: 'Voice & Transcription',
    shortTitle: 'Voice & STT',
    subtitle: 'STT / Guest & AI captions',
    accentColor: '#38bdf8',
    Icon: Mic
  },
  'voice-tool': {
    stage: 'voice-tool',
    stepNumber: 2,
    title: 'Voice & Concierge Tools',
    shortTitle: 'Voice & Tavily',
    subtitle: 'Tavily Fast Search, Extract, Cards & Actions',
    accentColor: '#2dd4bf',
    Icon: Wrench
  },
  supervisor: {
    stage: 'supervisor',
    stepNumber: 3,
    title: 'Supervisor Gate',
    shortTitle: 'Supervisor',
    subtitle: 'gemini-3.5-flash / currency check',
    accentColor: '#a78bfa',
    Icon: Brain
  },
  'context-enrich': {
    stage: 'context-enrich',
    stepNumber: 4,
    title: '4-Layer Arbio Ops',
    shortTitle: '4-Layer Ops',
    subtitle: 'Occupancy, Conflicts, Roster',
    accentColor: '#60a5fa',
    Icon: Layers
  },
  'system-one': {
    stage: 'system-one',
    stepNumber: 5,
    title: 'System-1 Engine',
    shortTitle: 'System-1',
    subtitle: '26 parallel decisions · Live/Local',
    accentColor: '#34d399',
    Icon: Cpu
  },
  'policy-firewall': {
    stage: 'policy-firewall',
    stepNumber: 6,
    title: 'Policy Firewall',
    shortTitle: 'Policy Firewall',
    subtitle: 'Building-full urgency, Owner blocks, Clamps',
    accentColor: '#fbbf24',
    Icon: ShieldAlert
  },
  'ticket-intake': {
    stage: 'ticket-intake',
    stepNumber: 7,
    title: 'Parent + Baby Tickets',
    shortTitle: 'Ticket Intake',
    subtitle: 'Correlation & SLA',
    accentColor: '#fb923c',
    Icon: Ticket
  },
  'human-action': {
    stage: 'human-action',
    stepNumber: 8,
    title: 'Human Approval & KB',
    shortTitle: 'Human & KB',
    subtitle: '1-click Approve, Replay, PII Gate',
    accentColor: '#4ade80',
    Icon: CheckCircle2
  }
};

export interface StageNodeSummary {
  stage: ExecutionTraceStage;
  title: string;
  subtitle: string;
  count: number;
  runningCount: number;
  status: StageNodeVisualStatus;
  latestStep: ExecutionTraceStep | null;
  latestDurationMs?: number;
  latestSummary: string;
  live?: boolean;
  provider?: string;
  model?: string;
}

function compareStepsChronologically(a: ExecutionTraceStep, b: ExecutionTraceStep): number {
  const timeA = Date.parse(a.startedAt);
  const timeB = Date.parse(b.startedAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  return 0;
}

/**
 * Aggregates raw execution trace steps into the 8 ordered n8n pipeline nodes.
 * Always returns all 8 stages in `STAGE_ORDER`, with accurate counts, latest status,
 * latest latency, and honest `live` provenance from the most recent step in each stage.
 */
export function summarizeStageNodes(steps: readonly ExecutionTraceStep[]): StageNodeSummary[] {
  const grouped = new Map<ExecutionTraceStage, ExecutionTraceStep[]>();
  for (const stage of STAGE_ORDER) {
    grouped.set(stage, []);
  }
  for (const step of steps) {
    const bucket = grouped.get(step.stage);
    if (bucket) bucket.push(step);
  }

  return STAGE_ORDER.map((stage) => {
    const def = STAGE_DEFINITIONS[stage];
    const bucket = grouped.get(stage) ?? [];
    if (bucket.length === 0) {
      return {
        stage,
        title: def.title,
        subtitle: def.subtitle,
        count: 0,
        runningCount: 0,
        status: 'idle',
        latestStep: null,
        latestSummary: ''
      };
    }

    const sorted = [...bucket].sort(compareStepsChronologically);
    const latestStep = sorted[sorted.length - 1] ?? null;
    const runningCount = sorted.reduce((acc, item) => acc + (item.status === 'running' ? 1 : 0), 0);

    const summary: StageNodeSummary = {
      stage,
      title: def.title,
      subtitle: def.subtitle,
      count: sorted.length,
      runningCount,
      status: latestStep ? latestStep.status : 'idle',
      latestStep,
      latestSummary: latestStep ? latestStep.summary : ''
    };
    if (latestStep?.durationMs !== undefined) summary.latestDurationMs = latestStep.durationMs;
    if (latestStep?.live !== undefined) summary.live = latestStep.live;
    if (latestStep?.provider !== undefined) summary.provider = latestStep.provider;
    if (latestStep?.model !== undefined) summary.model = latestStep.model;
    return summary;
  });
}

export function formatDurationMs(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return '—';
  if (durationMs < 1) return '<1 ms';
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  if (durationMs < 60_000) {
    const seconds = durationMs / 1000;
    return `${seconds < 10 ? seconds.toFixed(2) : seconds.toFixed(1)} s`;
  }
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function safeJsonPreview(value: unknown, maxChars = 6_000): string {
  if (value === undefined) return '—';
  const seen = new WeakSet<object>();
  let serialized: string;
  try {
    const raw = JSON.stringify(
      value,
      (_key, currentValue: unknown) => {
        if (typeof currentValue === 'bigint') return currentValue.toString();
        if (currentValue instanceof Error) {
          return { name: currentValue.name, message: currentValue.message };
        }
        if (typeof currentValue === 'object' && currentValue !== null) {
          if (seen.has(currentValue)) return '[Circular]';
          seen.add(currentValue);
        }
        return currentValue;
      },
      2
    );
    serialized = raw ?? String(value);
  } catch {
    serialized = String(value);
  }

  if (serialized.length <= maxChars) return serialized;
  const budget = Math.max(16, maxChars - 16);
  return `${serialized.slice(0, budget)}\n… (truncated)`;
}

function formatTraceTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function statusLabel(status: StageNodeVisualStatus): string {
  switch (status) {
    case 'idle':
      return 'Idle';
    case 'running':
      return 'Running';
    case 'ok':
      return 'OK';
    case 'warning':
      return 'Warning';
    case 'blocked':
      return 'Blocked';
    case 'error':
      return 'Error';
  }
}

type ConnectorTone = 'idle' | 'reached' | 'active' | 'running' | 'warning' | 'error';

function resolveConnectorTone(from: StageNodeSummary, to: StageNodeSummary): ConnectorTone {
  if (from.status === 'running' || to.status === 'running') return 'running';
  if (from.status === 'error' || to.status === 'error') return 'error';
  if (to.status === 'blocked' || to.status === 'warning') return 'warning';
  if (from.count > 0 && to.count > 0) return 'active';
  if (from.count > 0) return 'reached';
  return 'idle';
}

function HorizontalConnector({ tone }: { tone: ConnectorTone }) {
  const animated = tone === 'running' || tone === 'active';
  return (
    <div className={`wf-connector wf-connector-${tone}`} aria-hidden="true">
      <svg className="wf-connector-svg" viewBox="0 0 44 36" fill="none" preserveAspectRatio="none">
        <path
          className="wf-connector-base"
          d="M 1 18 C 14 13, 25 23, 37 18"
          vectorEffect="non-scaling-stroke"
        />
        {animated ? (
          <path
            className="wf-connector-flow"
            d="M 1 18 C 14 13, 25 23, 37 18"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        <path
          className="wf-connector-arrow"
          d="M 32 13.5 L 39.5 18 L 32 22.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

function RowBridgeConnector({ tone }: { tone: ConnectorTone }) {
  const animated = tone === 'running' || tone === 'active';
  return (
    <div className={`wf-row-bridge wf-connector-${tone}`} aria-hidden="true">
      <svg className="wf-row-bridge-svg" viewBox="0 0 1000 36" fill="none" preserveAspectRatio="none">
        <path
          className="wf-connector-base"
          d="M 885 2 C 885 18, 868 18, 845 18 L 155 18 C 132 18, 115 18, 115 34"
          vectorEffect="non-scaling-stroke"
        />
        {animated ? (
          <path
            className="wf-connector-flow"
            d="M 885 2 C 885 18, 868 18, 845 18 L 155 18 C 132 18, 115 18, 115 34"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
    </div>
  );
}

interface StageNodeCardProps {
  node: StageNodeSummary;
  isSelectedStage: boolean;
  isInspectedStage: boolean;
  hasInputPort: boolean;
  hasOutputPort: boolean;
  onSelect: (node: StageNodeSummary) => void;
}

function StageNodeCard({
  node,
  isSelectedStage,
  isInspectedStage,
  hasInputPort,
  hasOutputPort,
  onSelect
}: StageNodeCardProps) {
  const def = STAGE_DEFINITIONS[node.stage];
  const Icon = def.Icon;
  const preview = node.latestSummary || def.subtitle;

  return (
    <button
      type="button"
      className={[
        'wf-node',
        `wf-node-status-${node.status}`,
        isSelectedStage ? 'wf-node-filtered' : '',
        isInspectedStage ? 'wf-node-inspected' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--wf-stage-accent': def.accentColor } as CSSProperties}
      aria-pressed={isSelectedStage}
      onClick={() => onSelect(node)}
    >
      {hasInputPort ? <span className="wf-port wf-port-in" aria-hidden="true" /> : null}
      {hasOutputPort ? <span className="wf-port wf-port-out" aria-hidden="true" /> : null}

      <div className="wf-node-header">
        <span className="wf-node-icon" aria-hidden="true">
          <Icon size={15} />
        </span>
        <span className="wf-node-title-group">
          <span className="wf-node-index">{def.stepNumber}</span>
          <span className="wf-node-title">{def.title}</span>
        </span>
        <span
          className={`wf-count-pill ${node.count > 0 ? 'has-runs' : ''}`}
          aria-label={`${node.count} runs`}
        >
          {node.count}
        </span>
      </div>

      <div className="wf-node-metrics">
        <span className={`wf-status-chip wf-status-${node.status}`}>
          <span className="wf-status-dot" aria-hidden="true" />
          {statusLabel(node.status)}
        </span>

        {node.latestDurationMs !== undefined ? (
          <span className="wf-metric-pill">{formatDurationMs(node.latestDurationMs)}</span>
        ) : null}

        {node.live === true ? (
          <span className="wf-prov-pill wf-prov-live" title="Live remote model / service call">
            LIVE
          </span>
        ) : node.live === false ? (
          <span className="wf-prov-pill wf-prov-local" title="Local deterministic engine or fallback">
            LOCAL
          </span>
        ) : null}
      </div>

      <p className="wf-node-preview" title={preview}>
        {preview}
      </p>
    </button>
  );
}

export interface WorkflowTraceCanvasProps {
  steps: ExecutionTraceStep[];
  onRefresh?: () => Promise<void> | void;
  onClear?: () => void;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

export function WorkflowTraceCanvas({
  steps,
  onRefresh,
  onClear,
  collapsible = false,
  defaultCollapsed = false
}: WorkflowTraceCanvasProps) {
  const [collapsed, setCollapsed] = useState<boolean>(collapsible ? defaultCollapsed : false);
  const [autoFollow, setAutoFollow] = useState<boolean>(true);
  const [selectedStage, setSelectedStage] = useState<ExecutionTraceStage | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [newestFirst, setNewestFirst] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [copiedPane, setCopiedPane] = useState<'input' | 'output' | null>(null);

  const chronologicalSteps = useMemo(
    () => [...steps].sort(compareStepsChronologically),
    [steps]
  );

  const stageNodes = useMemo(
    () => summarizeStageNodes(chronologicalSteps),
    [chronologicalSteps]
  );

  const runningTotal = useMemo(
    () => chronologicalSteps.reduce((acc, step) => acc + (step.status === 'running' ? 1 : 0), 0),
    [chronologicalSteps]
  );

  const filteredChronological = useMemo(
    () => (selectedStage ? chronologicalSteps.filter((step) => step.stage === selectedStage) : chronologicalSteps),
    [chronologicalSteps, selectedStage]
  );

  const logSteps = useMemo(
    () => (newestFirst ? [...filteredChronological].reverse() : filteredChronological),
    [filteredChronological, newestFirst]
  );

  const stepById = useMemo(() => {
    const map = new Map<string, ExecutionTraceStep>();
    for (const step of chronologicalSteps) map.set(step.id, step);
    return map;
  }, [chronologicalSteps]);

  const inspectedStep: ExecutionTraceStep | null = useMemo(() => {
    if (autoFollow) {
      return filteredChronological[filteredChronological.length - 1] ?? null;
    }
    if (selectedStepId) {
      const exact = stepById.get(selectedStepId);
      if (exact && (!selectedStage || exact.stage === selectedStage)) {
        return exact;
      }
    }
    return filteredChronological[filteredChronological.length - 1] ?? null;
  }, [autoFollow, filteredChronological, selectedStage, selectedStepId, stepById]);

  const handleSelectStageNode = useCallback((node: StageNodeSummary): void => {
    setSelectedStage((current) => (current === node.stage ? null : node.stage));
    if (node.latestStep) {
      setSelectedStepId(node.latestStep.id);
      setAutoFollow(false);
    }
  }, []);

  const handleSelectStepRow = useCallback((step: ExecutionTraceStep): void => {
    setSelectedStepId(step.id);
    setAutoFollow(false);
  }, []);

  const handleResetFilter = useCallback((): void => {
    setSelectedStage(null);
  }, []);

  const handleToggleAutoFollow = useCallback((): void => {
    setAutoFollow((prev) => !prev);
  }, []);

  const handleRefresh = useCallback(async (): Promise<void> => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh, refreshing]);

  const handleClear = useCallback((): void => {
    setSelectedStage(null);
    setSelectedStepId(null);
    setAutoFollow(true);
    onClear?.();
  }, [onClear]);

  const handleCopyJson = useCallback((pane: 'input' | 'output', text: string): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedPane(pane);
      window.setTimeout(() => {
        setCopiedPane((current) => (current === pane ? null : current));
      }, 1400);
    });
  }, []);

  const topRowNodes = stageNodes.slice(0, 4);
  const bottomRowNodes = stageNodes.slice(4, 8);
  const bridgeFrom = stageNodes[3];
  const bridgeTo = stageNodes[4];
  const bridgeTone: ConnectorTone =
    bridgeFrom && bridgeTo ? resolveConnectorTone(bridgeFrom, bridgeTo) : 'idle';

  const inputPreview = inspectedStep ? safeJsonPreview(inspectedStep.input) : '';
  const outputPreview = inspectedStep ? safeJsonPreview(inspectedStep.output) : '';
  const metadataEntries = inspectedStep?.metadata ? Object.entries(inspectedStep.metadata) : [];
  const parentStep = inspectedStep?.parentStepId ? stepById.get(inspectedStep.parentStepId) : undefined;

  return (
    <section
      className="wf-shell"
      aria-labelledby="wf-trace-heading"
    >
      <div className="wf-topbar">
        <div className="wf-topbar-left">
          <div className="wf-title-row">
            <span className={`wf-live-indicator ${runningTotal > 0 ? 'is-active' : ''}`}>
              <Radio size={14} aria-hidden="true" />
              <span>{runningTotal > 0 ? `Streaming live · ${runningTotal} running` : 'Streaming live'}</span>
            </span>
            <h2 id="wf-trace-heading" className="wf-heading">
              AI Live Execution Trace (n8n view)
            </h2>
          </div>
          <span className="wf-step-counter">
            {chronologicalSteps.length} {chronologicalSteps.length === 1 ? 'step' : 'steps'}
          </span>
        </div>

        <div className="wf-toolbar">
          {!collapsed ? (
            <>
              <button
                type="button"
                className={`wf-btn ${autoFollow ? 'wf-btn-active' : ''}`}
                aria-pressed={autoFollow}
                onClick={handleToggleAutoFollow}
                title={autoFollow ? 'Following latest trace step automatically' : 'Auto-follow paused while inspecting'}
              >
                {autoFollow ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                <span>{autoFollow ? 'Auto-follow' : 'Follow latest'}</span>
              </button>

              <button
                type="button"
                className={`wf-btn ${selectedStage === null ? 'wf-btn-active' : 'wf-btn-filter-reset'}`}
                onClick={handleResetFilter}
                disabled={selectedStage === null}
              >
                <span>
                  {selectedStage
                    ? `All stages (clear ${STAGE_DEFINITIONS[selectedStage].shortTitle})`
                    : 'All stages'}
                </span>
              </button>

              {onRefresh ? (
                <button
                  type="button"
                  className="wf-btn"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing}
                  aria-label="Refresh execution trace"
                >
                  <RefreshCw size={13} className={refreshing ? 'wf-spin' : undefined} aria-hidden="true" />
                  <span>Refresh</span>
                </button>
              ) : null}

              {onClear ? (
                <button
                  type="button"
                  className="wf-btn wf-btn-danger"
                  onClick={handleClear}
                  disabled={chronologicalSteps.length === 0}
                  aria-label="Clear execution trace view"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Clear view</span>
                </button>
              ) : null}
            </>
          ) : null}

          {collapsible ? (
            <button
              type="button"
              className="wf-btn wf-btn-collapse"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((prev) => !prev)}
            >
              {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
              <span>{collapsed ? 'Expand canvas' : 'Collapse'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {!collapsed ? (
        <>
          <div className="wf-canvas" role="region" aria-label="Live AI workflow pipeline graph">
            <div className="wf-row">
              {topRowNodes.map((node, index) => {
                const nextNode = topRowNodes[index + 1];
                return (
                  <Fragment key={node.stage}>
                    <StageNodeCard
                      node={node}
                      isSelectedStage={selectedStage === node.stage}
                      isInspectedStage={inspectedStep?.stage === node.stage}
                      hasInputPort={index > 0}
                      hasOutputPort={true}
                      onSelect={handleSelectStageNode}
                    />
                    {nextNode ? (
                      <HorizontalConnector tone={resolveConnectorTone(node, nextNode)} />
                    ) : null}
                  </Fragment>
                );
              })}
            </div>

            <RowBridgeConnector tone={bridgeTone} />

            <div className="wf-row">
              {bottomRowNodes.map((node, index) => {
                const nextNode = bottomRowNodes[index + 1];
                return (
                  <Fragment key={node.stage}>
                    <StageNodeCard
                      node={node}
                      isSelectedStage={selectedStage === node.stage}
                      isInspectedStage={inspectedStep?.stage === node.stage}
                      hasInputPort={true}
                      hasOutputPort={index < bottomRowNodes.length - 1}
                      onSelect={handleSelectStageNode}
                    />
                    {nextNode ? (
                      <HorizontalConnector tone={resolveConnectorTone(node, nextNode)} />
                    ) : null}
                  </Fragment>
                );
              })}
            </div>
          </div>

          <div className="wf-inspector-split">
            <div className="wf-log-pane" aria-label="Execution log">
              <div className="wf-pane-header">
                <div className="wf-pane-title-group">
                  <h3 className="wf-pane-title">Execution log</h3>
                  <span className="wf-pane-count">
                    {logSteps.length}
                    {selectedStage ? ` / ${chronologicalSteps.length}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-xs"
                  onClick={() => setNewestFirst((prev) => !prev)}
                  title="Toggle chronological sort order"
                >
                  <ArrowUpDown size={12} aria-hidden="true" />
                  <span>{newestFirst ? 'Newest first' : 'Chronological'}</span>
                </button>
              </div>

              {logSteps.length === 0 ? (
                <div className="wf-empty-pane">
                  {selectedStage ? (
                    <>
                      <p>No executions recorded for {STAGE_DEFINITIONS[selectedStage].title} yet.</p>
                      <button type="button" className="wf-btn wf-btn-xs" onClick={handleResetFilter}>
                        Show all stages
                      </button>
                    </>
                  ) : (
                    <p>
                      Waiting for live AI activity. Speak as the guest, invoke a voice tool, submit a case, or trigger a scenario to watch all 8 pipeline nodes light up in real time.
                    </p>
                  )}
                </div>
              ) : (
                <ul className="wf-log-list">
                  {logSteps.map((step) => {
                    const def = STAGE_DEFINITIONS[step.stage];
                    const isSelected = inspectedStep?.id === step.id;
                    return (
                      <li key={step.id}>
                        <button
                          type="button"
                          className={`wf-log-row wf-log-status-${step.status} ${isSelected ? 'is-selected' : ''}`}
                          style={{ '--wf-stage-accent': def.accentColor } as CSSProperties}
                          onClick={() => handleSelectStepRow(step)}
                        >
                          <div className="wf-log-row-top">
                            <span className="wf-log-time">{formatTraceTime(step.startedAt)}</span>
                            <span className="wf-stage-tag">{def.shortTitle}</span>
                            <span className={`wf-status-chip wf-status-${step.status}`}>
                              <span className="wf-status-dot" aria-hidden="true" />
                              {statusLabel(step.status)}
                            </span>
                            {step.durationMs !== undefined ? (
                              <span className="wf-log-latency">{formatDurationMs(step.durationMs)}</span>
                            ) : null}
                            {step.live === true ? (
                              <span className="wf-prov-pill wf-prov-live">LIVE</span>
                            ) : step.live === false ? (
                              <span className="wf-prov-pill wf-prov-local">LOCAL</span>
                            ) : null}
                          </div>
                          <div className="wf-log-node-name">{step.nodeName}</div>
                          <div className="wf-log-summary">{step.summary}</div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="wf-detail-pane" aria-label="Node Input and Output Inspector">
              {inspectedStep ? (
                <>
                  <div className="wf-detail-header">
                    <div className="wf-detail-title-block">
                      <span
                        className="wf-stage-tag"
                        style={{ '--wf-stage-accent': STAGE_DEFINITIONS[inspectedStep.stage].accentColor } as CSSProperties}
                      >
                        {STAGE_DEFINITIONS[inspectedStep.stage].title}
                      </span>
                      <h3 className="wf-detail-node-title">{inspectedStep.nodeName}</h3>
                    </div>

                    <div className="wf-detail-badges">
                      <span className={`wf-status-chip wf-status-${inspectedStep.status}`}>
                        <span className="wf-status-dot" aria-hidden="true" />
                        {statusLabel(inspectedStep.status)}
                      </span>
                      <span className="wf-metric-pill">
                        {formatDurationMs(inspectedStep.durationMs)}
                      </span>
                      {inspectedStep.live === true ? (
                        <span className="wf-prov-pill wf-prov-live">LIVE</span>
                      ) : inspectedStep.live === false ? (
                        <span className="wf-prov-pill wf-prov-local">LOCAL</span>
                      ) : null}
                    </div>
                  </div>

                  <p className="wf-detail-summary">{inspectedStep.summary}</p>

                  <div className="wf-meta-pills">
                    <span className="wf-meta-chip">
                      <strong>started</strong> {formatTraceTime(inspectedStep.startedAt)}
                    </span>
                    {inspectedStep.completedAt ? (
                      <span className="wf-meta-chip">
                        <strong>completed</strong> {formatTraceTime(inspectedStep.completedAt)}
                      </span>
                    ) : null}
                    {inspectedStep.provider ? (
                      <span className="wf-meta-chip">
                        <strong>provider</strong> {inspectedStep.provider}
                      </span>
                    ) : null}
                    {inspectedStep.model ? (
                      <span className="wf-meta-chip">
                        <strong>model</strong> {inspectedStep.model}
                      </span>
                    ) : null}
                    {parentStep ? (
                      <button
                        type="button"
                        className="wf-meta-chip wf-meta-chip-link"
                        onClick={() => handleSelectStepRow(parentStep)}
                      >
                        <strong>parent</strong> {parentStep.nodeName}
                      </button>
                    ) : inspectedStep.parentStepId ? (
                      <span className="wf-meta-chip">
                        <strong>parent</strong> {inspectedStep.parentStepId}
                      </span>
                    ) : null}
                    {metadataEntries.map(([key, val]) => (
                      <span key={key} className="wf-meta-chip">
                        <strong>{key}</strong> {String(val)}
                      </span>
                    ))}
                  </div>

                  <div className="wf-io-grid">
                    <div className="wf-io-box">
                      <div className="wf-io-box-header">
                        <span>INPUT</span>
                        {inspectedStep.input !== undefined ? (
                          <button
                            type="button"
                            className="wf-copy-btn"
                            onClick={() => handleCopyJson('input', inputPreview)}
                            aria-label="Copy input JSON"
                          >
                            {copiedPane === 'input' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                            <span>{copiedPane === 'input' ? 'Copied' : 'Copy'}</span>
                          </button>
                        ) : null}
                      </div>
                      <pre className="wf-json-pre">
                        <code>{inspectedStep.input === undefined ? 'No input payload captured for this step.' : inputPreview}</code>
                      </pre>
                    </div>

                    <div className="wf-io-box">
                      <div className="wf-io-box-header">
                        <span>OUTPUT</span>
                        {inspectedStep.output !== undefined ? (
                          <button
                            type="button"
                            className="wf-copy-btn"
                            onClick={() => handleCopyJson('output', outputPreview)}
                            aria-label="Copy output JSON"
                          >
                            {copiedPane === 'output' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                            <span>{copiedPane === 'output' ? 'Copied' : 'Copy'}</span>
                          </button>
                        ) : null}
                      </div>
                      <pre className="wf-json-pre">
                        <code>{inspectedStep.output === undefined ? 'No output payload captured yet.' : outputPreview}</code>
                      </pre>
                    </div>
                  </div>
                </>
              ) : (
                <div className="wf-empty-pane wf-empty-detail">
                  <p className="wf-empty-detail-title">Node Input / Output Inspector</p>
                  <p>
                    Click any pipeline node above or execution row on the left to inspect its structured JSON input, output, latency, model provenance, and policy metadata.
                  </p>
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
