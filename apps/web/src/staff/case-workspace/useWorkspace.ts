import { useCallback, useEffect, useRef, useState } from 'react';
import { getClient, isProblem } from '../client';
import type {
  CaseCommand, CaseCommandBody, CaseWorkspace, CopilotCommand, CopilotMessage, Decision, LiveState, Problem, ToolStep,
} from '../types';

const toProblem = (e: unknown): Problem => (isProblem(e) ? e : { type: 'about:blank', title: 'Could not load case', status: 0 });
const message = (e: unknown) => (isProblem(e) ? [e.title, e.detail].filter(Boolean).join(': ') : 'Something went wrong');

/** One store per open case: fetches the workspace, refetches on `case.updated`, and routes every write through the client. */
export function useWorkspace(caseId: string) {
  const [ws, setWs] = useState<CaseWorkspace | null>(null);
  const [error, setError] = useState<Problem | null>(null);
  const [live, setLive] = useState<LiveState>('live');
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [actionError, setActionError] = useState<Record<string, string>>({});
  const [streaming, setStreaming] = useState<CopilotMessage | null>(null);

  const refetch = useRef<() => Promise<void>>(async () => {});
  const pendingRef = useRef(new Set<string>());
  const idemKeys = useRef(new Map<string, string>()); // reused on retry until the call succeeds
  const asking = useRef(false);
  const generation = useRef(0);
  const controller = useRef(new AbortController());
  const reqSeq = useRef(0);
  const [doneId, setDoneId] = useState<string | null>(null);

  useEffect(() => {
    const client = getClient();
    generation.current++; controller.current.abort(); controller.current = new AbortController();
    let alive = true;
    let loaded = false;
    let refreshing: Promise<void> | null = null;
    let refreshAgain = false;
    reqSeq.current++; setWs(null); setError(null); setStreaming(null); setDoneId(null); setActionError({});
    pendingRef.current.clear(); setPending(new Set()); idemKeys.current.clear(); asking.current = false;
    refetch.current = () => {
      refreshAgain = true;
      if (refreshing) return refreshing;
      refreshing = (async () => {
        while (alive && refreshAgain) {
          refreshAgain = false;
          const mine = ++reqSeq.current;
          try {
            const w = await client.getWorkspace(caseId);
            if (!alive || mine !== reqSeq.current) return;
            loaded = true; setWs(w); setError(null);
          } catch (e) {
            if (alive && mine === reqSeq.current) setLive('stale');
            if (alive && mine === reqSeq.current && (!loaded || (isProblem(e) && e.status === 404))) { setWs(null); setError(toProblem(e)); }
          }
        }
      })().finally(() => { refreshing = null; });
      return refreshing;
    };
    void refetch.current();
    const onChange = (e: { type: string; caseId?: string }) => { if (alive && e.type === 'case.updated' && e.caseId === caseId) void refetch.current(); };
    const onLive = (s: LiveState) => { if (alive) setLive(s); };
    const onProblem = (p: Problem) => { if (alive) setActionError(a => ({ ...a, live: p.title })); };
    // The case stream replays durable history. The global feed is an invalidation hint and
    // can miss updates while navigating from the sheet or reconnecting during planning.
    const off = client.subscribeCase
      ? client.subscribeCase(caseId, onChange, onLive, onProblem)
      : client.subscribe(onChange, onLive, onProblem);
    // A separate production worker cannot publish into this HTTP process's in-memory hub.
    // Reconcile against durable state as well, so completed plans/receipts never stay hidden.
    const refreshVisible = () => {
      if (document.visibilityState !== 'hidden') void refetch.current();
    };
    const reconcile = setInterval(refreshVisible, 10000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { alive = false; clearInterval(reconcile); window.removeEventListener('focus', refreshVisible); document.removeEventListener('visibilitychange', refreshVisible); generation.current++; controller.current.abort(); off(); };
  }, [caseId]);

  /** Runs `fn` once per key at a time; pending stays on until the call settles and the refetch completes. */
  const run = useCallback((key: string, idemName: string, fn: (idem: string) => Promise<void>) => {
    if (pendingRef.current.size) return;
    const gen = generation.current;
    const refresh = refetch.current;
    const current = () => generation.current === gen;
    const idem = idemKeys.current.get(idemName) ?? crypto.randomUUID(); // before `add`: a throw here must not strand pending
    idemKeys.current.set(idemName, idem);
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    setActionError(({ [key]: _gone, ...rest }) => rest);
    void Promise.resolve().then(() => fn(idem)) // a synchronous throw still reaches the error path
      .then(() => { if (current()) idemKeys.current.delete(idemName); }, (e: unknown) => { if (current()) setActionError(a => ({ ...a, [key]: message(e) })); })
      .then(() => current() ? refresh() : undefined)
      .finally(() => { if (current()) { pendingRef.current.delete(key); setPending(new Set(pendingRef.current)); } });
  }, []);

  const decide = useCallback((cardId: string, d: Decision, body: { values?: Record<string, string>; note?: string } = {}) =>
    run(cardId, `${cardId}:${d}:${JSON.stringify(body)}`, idem => getClient().decide(cardId, d, body, idem)), [run]);

  const command = useCallback((cmd: CaseCommand, body?: CaseCommandBody) =>
    run(`cmd:${cmd}`, `cmd:${cmd}:${JSON.stringify(body)}`, idem => getClient().command(caseId, cmd, idem, body)), [run, caseId]);

  const addNote = useCallback((text: string) =>
    run('note', `note:${caseId}:${text}`, async idem => {
      const client = getClient();
      if (!client.addNote) throw { type: 'not_implemented', status: 501, title: 'Internal notes are unavailable' };
      await client.addNote(caseId, text, idem);
    }), [run, caseId]);

  const sendDraft = useCallback((draft: string, m: CopilotMessage) =>
    run('draft', `draft:${caseId}:${m.id}:${draft}`, async idem => {
      const client = getClient();
      if (!client.sendGuestReply) throw { type: 'not_implemented', status: 501, title: 'Guest reply action is unavailable' };
      await client.sendGuestReply(caseId, { text: draft }, idem);
    }), [run, caseId]);

  const takeOverApproval = useCallback((id: string) => run(id, `takeOver:${id}`, async idem => {
    const client = getClient();
    if (client.takeOverApproval) await client.takeOverApproval(id, idem);
    else await client.command(caseId, 'takeOver', idem);
  }), [run, caseId]);

  const ask = useCallback((input: { text: string } | { command: CopilotCommand }) => {
    if (asking.current) return;
    asking.current = true;
    const gen = generation.current;
    const refresh = refetch.current;
    const current = () => gen === generation.current;
    const signal = controller.current.signal;
    const intent = `ask:${caseId}:${JSON.stringify(input)}`;
    const askKey = idemKeys.current.get(intent) ?? crypto.randomUUID();
    idemKeys.current.set(intent, askKey);
    let completed = false;
    setDoneId(null);
    setActionError(({ copilot: _gone, ...rest }) => rest);
    let steps: ToolStep[] = [];
    let text = '';
    let draft: string | null = null;
    const show = () => current() && setStreaming({ id: 'streaming', role: 'station', text, steps, draft, at: new Date().toISOString() });
    show();
    void (async () => {
      try {
        for await (const e of getClient().askCopilot(caseId, input, { signal, idempotencyKey: askKey, clientMessageId: `trn_${askKey.replaceAll('-', '')}` })) {
          if (!current()) return;
          if (e.type === 'step') steps = steps.some(s => (s.id ?? s.label) === (e.step.id ?? e.step.label)) ? steps.map(s => ((s.id ?? s.label) === (e.step.id ?? e.step.label) ? e.step : s)) : [...steps, e.step];
          else if (e.type === 'text') text += e.text;
          else if (e.type === 'draft') draft = e.draft;
          else if (e.type === 'done') { text = e.message.text; setDoneId(e.message.id); setStreaming(e.message); continue; }
          else if (e.type === 'result') text = e.summary ?? 'Run completed';
          show();
        }
        completed = true;
      } catch (e) {
        if (current()) setActionError(a => ({ ...a, copilot: message(e) }));
      } finally {
        if (!current()) return;
        if (completed) idemKeys.current.delete(intent);
        await refresh();
        if (!current()) return;
        setStreaming(null);
        setDoneId(null);
        asking.current = false;
      }
    })();
  }, [caseId]);

  // Guarantee: a message is never both in ws.copilot and shown as streaming.
  const visible = streaming && !(doneId && ws?.copilot.some(m => m.id === doneId)) ? streaming : null;
  return { ws, error, live, pending, actionError, decide, command, addNote, sendDraft, takeOverApproval, ask, streaming: visible };
}
