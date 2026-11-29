// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from './useWorkspace';
import { mapWorkspace } from '../api/map';
import * as F from '../api/fixtures.test-support';
import type { CopilotStreamEvent, WorkspaceEvent } from '../types';

const client = vi.hoisted(() => ({ getWorkspace: vi.fn(), subscribe: vi.fn(), decide: vi.fn(), command: vi.fn(), askCopilot: vi.fn() }));
vi.mock('../client', () => ({ getClient: () => client, isProblem: (e: any) => typeof e?.status === 'number' }));
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const workspace = (id: string) => { const ws = mapWorkspace(F.workspace, 'sandbox'); ws.row.caseId = id; return ws; };
const failed = { type: 'about:blank', status: 504, title: 'Timed out' };
beforeEach(() => {
  vi.resetAllMocks();
  client.getWorkspace.mockImplementation(async id => workspace(id));
  client.subscribe.mockReturnValue(vi.fn());
  client.decide.mockRejectedValue(failed);
  client.askCopilot.mockImplementation(async function* () { throw failed; });
});
afterEach(() => { Reflect.deleteProperty(client, 'subscribeCase'); cleanup(); });
const ready = async (result: { current: ReturnType<typeof useWorkspace> }, id = 'A') => waitFor(() => expect(result.current.ws?.row.caseId).toBe(id));

describe('mounted workspace lifecycle', () => {
  it('uses the durable case subscription and refreshes when planning changes the case', async () => {
    let notify!: (event: WorkspaceEvent) => void;
    const off = vi.fn();
    const subscribeCase = vi.fn((_id, on) => { notify = on; return off; });
    Object.defineProperty(client, 'subscribeCase', { value: subscribeCase, configurable: true });
    const hook = renderHook(() => useWorkspace('A'));
    await ready(hook.result);
    expect(subscribeCase).toHaveBeenCalledWith('A', expect.any(Function), expect.any(Function), expect.any(Function));
    expect(client.subscribe).not.toHaveBeenCalled();
    await act(async () => notify({ type: 'case.updated', caseId: 'A' }));
    await waitFor(() => expect(client.getWorkspace).toHaveBeenCalledTimes(2));
    hook.unmount();
    expect(off).toHaveBeenCalledOnce();
  });
  it('fences late A fetch, subscription callbacks, decision and copilot results after switching to B', async () => {
    const fetchA = deferred<ReturnType<typeof workspace>>();
    const decisionA = deferred<void>();
    const streamA = deferred<CopilotStreamEvent>();
    const callbacks: ((e: WorkspaceEvent) => void)[] = [];
    const offs = [vi.fn(), vi.fn()];
    client.subscribe.mockImplementation(on => { callbacks.push(on); return offs[callbacks.length - 1]; });
    client.getWorkspace.mockImplementation(id => id === 'A' ? fetchA.promise : Promise.resolve(workspace(id)));
    client.decide.mockReturnValue(decisionA.promise);
    client.askCopilot.mockImplementation(async function* () { yield await streamA.promise; });
    const { result, rerender } = renderHook(({ id }) => useWorkspace(id), { initialProps: { id: 'A' } });
    act(() => { result.current.decide('approvalA', 'approve'); result.current.ask({ text: 'A question' }); });
    await waitFor(() => expect(client.decide).toHaveBeenCalledOnce());
    const signal = client.askCopilot.mock.calls[0]![2].signal as AbortSignal;
    rerender({ id: 'B' }); await ready(result, 'B');
    expect(signal.aborted).toBe(true); expect(offs[0]).toHaveBeenCalledOnce();
    expect(result.current.pending.size).toBe(0); expect(result.current.streaming).toBeNull();
    const count = client.getWorkspace.mock.calls.length;
    await act(async () => {
      fetchA.resolve(workspace('A')); decisionA.reject(failed);
      streamA.resolve({ type: 'text', text: 'stale A text' });
      callbacks[0]!({ type: 'case.updated', caseId: 'A' });
    });
    expect(client.getWorkspace).toHaveBeenCalledTimes(count);
    expect(result.current.ws?.row.caseId).toBe('B'); expect(result.current.streaming).toBeNull(); expect(result.current.actionError).toEqual({});
    act(() => result.current.ask({ text: 'B question' }));
    await waitFor(() => expect(client.askCopilot).toHaveBeenCalledTimes(2)); // asking reset
  });
  it('reuses decision retry keys only for unchanged payloads', async () => {
    const { result } = renderHook(() => useWorkspace('A')); await ready(result);
    const submit = async (note: string) => {
      act(() => result.current.decide('approvalA', 'reject', { note }));
      await waitFor(() => expect(result.current.pending.size).toBe(0));
    };
    await submit('Reason one'); await submit('Reason one'); await submit('Reason two');
    expect(client.decide).toHaveBeenCalledTimes(3);
    expect(client.decide.mock.calls[0]![3]).toBe(client.decide.mock.calls[1]![3]);
    expect(client.decide.mock.calls[2]![3]).not.toBe(client.decide.mock.calls[1]![3]);
  });
  it('reuses copilot retry keys only for unchanged payloads', async () => {
    const { result } = renderHook(() => useWorkspace('A')); await ready(result);
    for (const text of ['Question one', 'Question one', 'Question two']) {
      act(() => result.current.ask({ text }));
      await waitFor(() => expect(result.current.streaming).toBeNull());
    }
    expect(client.askCopilot).toHaveBeenCalledTimes(3);
    const keys = client.askCopilot.mock.calls.map(c => c[2].idempotencyKey);
    expect(keys[0]).toBe(keys[1]); expect(keys[2]).not.toBe(keys[1]);
  });
  it('aborts copilot work and unsubscribes on unmount', async () => {
    const next = deferred<CopilotStreamEvent>();
    client.askCopilot.mockImplementation(async function* () { yield await next.promise; });
    const off = vi.fn(); client.subscribe.mockReturnValue(off);
    const { result, unmount } = renderHook(() => useWorkspace('A')); await ready(result);
    act(() => result.current.ask({ text: 'Question' }));
    const signal = client.askCopilot.mock.calls[0]![2].signal as AbortSignal;
    unmount(); expect(signal.aborted).toBe(true); expect(off).toHaveBeenCalledOnce();
    await act(async () => next.resolve({ type: 'text', text: 'late' }));
  });
});
