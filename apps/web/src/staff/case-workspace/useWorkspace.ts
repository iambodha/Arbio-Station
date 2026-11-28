import { useCallback, useEffect, useRef, useState } from 'react';
import { getClient, isProblem } from '../client';
import type {
  CaseCommand, CaseWorkspace, CopilotCommand, CopilotMessage, Decision, LiveState, Problem, ToolStep,
} from '../types';

const toProblem = (e: unknown): Problem => (isProblem(e) ? e : { type: 'about:blank', title: 'Could not load case', status: 0 });
const message = (e: unknown) => (isProblem(e) ? e.title : 'Something went wrong');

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
  const reqSeq = useRef(0);
  const [doneId, setDoneId] = useState<string | null>(null);

  useEffect(() => {
    const client = getClient();
    let alive = true;
    let loaded = false;
    reqSeq.current++; setWs(null); setError(null); setStreaming(null); setDoneId(null); setActionError({});
    pendingRef.current.clear(); setPending(new Set()); idemKeys.current.clear(); asking.current = false;
    refetch.current = async () => {
      const mine = ++reqSeq.current;
      try {
        const w = await client.getWorkspace(caseId);
        if (!alive || mine !== reqSeq.current) return; // stale response
        loaded = true; setWs(w); setError(null);
      } catch (e) {
        // A failed refresh keeps showing what we have; a missing case never shows anything else.
        if (alive && mine === reqSeq.current && (!loaded || (isProblem(e) && e.status === 404))) { setWs(null); setError(toProblem(e)); }
      }
    };
    void refetch.current();
    const off = client.subscribe(e => { if (e.type === 'case.updated' && e.caseId === caseId) void refetch.current(); }, s => alive && setLive(s));
    return () => { alive = false; off(); };
  }, [caseId]);

  /** Runs `fn` once per key at a time; pending stays on until the call settles and the refetch completes. */
  const run = useCallback((key: string, idemName: string, fn: (idem: string) => Promise<void>) => {
    if (pendingRef.current.has(key)) return;
    const idem = idemKeys.current.get(idemName) ?? crypto.randomUUID(); // before `add`: a throw here must not strand pending
    idemKeys.current.set(idemName, idem);
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    setActionError(({ [key]: _gone, ...rest }) => rest);
    void Promise.resolve().then(() => fn(idem)) // a synchronous throw still reaches the error path
      .then(() => { idemKeys.current.delete(idemName); }, (e: unknown) => { setActionError(a => ({ ...a, [key]: message(e) })); })
      .then(() => refetch.current())
      .finally(() => { pendingRef.current.delete(key); setPending(new Set(pendingRef.current)); });
  }, []);

  const decide = useCallback((cardId: string, d: Decision, body: { values?: Record<string, string>; note?: string } = {}) =>
    run(cardId, `${cardId}:${d}`, idem => getClient().decide(cardId, d, body, idem)), [run]);

  const command = useCallback((cmd: CaseCommand) =>
    run(`cmd:${cmd}`, `cmd:${cmd}`, idem => getClient().command(caseId, cmd, idem)), [run, caseId]);

  const ask = useCallback((input: { text: string } | { command: CopilotCommand }) => {
    if (asking.current) return;
    asking.current = true;
    setDoneId(null);
    setActionError(({ copilot: _gone, ...rest }) => rest);
    let steps: ToolStep[] = [];
    let text = '';
    let draft: string | null = null;
    const show = () => setStreaming({ id: 'streaming', role: 'station', text, steps, draft, at: new Date().toISOString() });
    show();
    void (async () => {
      try {
        for await (const e of getClient().askCopilot(caseId, input)) {
          if (e.type === 'step') steps = steps.some(s => s.label === e.step.label) ? steps.map(s => (s.label === e.step.label ? e.step : s)) : [...steps, e.step];
          else if (e.type === 'text') text += e.text;
          else if (e.type === 'draft') draft = e.draft;
          else setDoneId(e.message.id); // the mock saves the message right after this; `visible` hides streaming once it lands
          show();
        }
      } catch (e) {
        setActionError(a => ({ ...a, copilot: message(e) }));
      } finally {
        await refetch.current();
        setStreaming(null);
        setDoneId(null);
        asking.current = false;
      }
    })();
  }, [caseId]);

  // Guarantee: a message is never both in ws.copilot and shown as streaming.
  const visible = streaming && !(doneId && ws?.copilot.some(m => m.id === doneId)) ? streaming : null;
  return { ws, error, live, pending, actionError, decide, command, ask, streaming: visible };
}
