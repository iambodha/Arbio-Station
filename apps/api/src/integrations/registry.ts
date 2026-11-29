import {
  type AdapterCapability,
  type AdapterStatus,
  ALLOWED_ADAPTER_MODES,
  adapterLabel,
  type RuntimeMode,
  type ToolDef,
  type ToolReceipt,
  ToolReceiptSchema,
} from '@arbio-station/contracts';
import type { ArbioDataSource } from '@arbio-station/tickets';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { enqueue } from '../jobs/queue.js';
import { adapterEffects } from '../jobs/schema.js';
import { canonicalJson } from '../store/canonical-json.js';
import { stableId, toolRegistry } from '../tools/registry.js';

export interface Adapter {
  status(): AdapterStatus;
  invoke(
    tool: ToolDef,
    input: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<ToolReceipt>;
  reconcile(providerRef: string): Promise<ToolReceipt | null>;
}

/** Durable deterministic provider simulator. A DB row models the external provider ledger. */
export class Simulator implements Adapter {
  readonly adapterId: string;
  constructor(
    readonly db: Db,
    readonly tenantId: string,
    readonly capability: AdapterCapability,
    readonly data: ArbioDataSource,
    readonly now: () => string,
  ) {
    this.adapterId = `${capability}.simulator`;
  }
  status(): AdapterStatus {
    return {
      adapterId: this.adapterId,
      capability: this.capability,
      provider:
        (
          { pms: 'hostaway', locks: 'nuki', comms: 'twilio', payments: 'stripe' } as Record<
            string,
            string
          >
        )[this.capability] ?? this.capability,
      mode: 'simulated',
      health: 'operational',
      label: 'simulated',
      checkedAt: this.now(),
      lastError: null,
      tools: [...toolRegistry.values()]
        .filter((t) => t.capability === this.capability)
        .map((t) => t.id),
    };
  }
  async reconcile(providerRef: string) {
    const [row] = await this.db
      .select()
      .from(adapterEffects)
      .where(
        and(
          eq(adapterEffects.tenantId, this.tenantId),
          sql`${adapterEffects.receipt}->>'adapterId' = ${this.adapterId}`,
          or(
            eq(adapterEffects.key, providerRef),
            sql`${adapterEffects.receipt}->>'providerRef' = ${providerRef}`,
          ),
        ),
      )
      .limit(1);
    return row?.receipt ?? null;
  }

  async invoke(
    tool: ToolDef,
    untrusted: Record<string, unknown>,
    key: string,
  ): Promise<ToolReceipt> {
    const input = tool.inputSchema.parse(untrusted) as Record<string, unknown>;
    if (tool.capability !== this.capability) throw new Error('adapter_capability_mismatch');
    return this.db.transaction(async (tx) => {
      // Serialize simulator mutations, including cross-action PMS occupancy and refund caps.
      // Works on PostgreSQL and PGlite; no process-local mutex or provider dedupe cache.
      await tx.execute(sql`LOCK TABLE adapter_effects IN SHARE ROW EXCLUSIVE MODE`);
      const targetReservation =
        this.capability === 'pms' ? this.data.reservation(String(input.reservationId)) : undefined;
      const targetTimes = targetReservation
        ? this.data.reservationTimes(targetReservation)
        : undefined;
      const targetUnit =
        this.capability === 'pms'
          ? String(
              input.unitId ??
                this.data.reservation(String(input.reservationId))?.unitResourceId ??
                '',
            )
          : '';
      const relevantReservations =
        this.capability === 'pms' && targetUnit
          ? this.data
              .reservationsOverlapping(
                targetUnit,
                new Date(String(input.from ?? targetTimes?.checkInAt.toISOString() ?? this.now())),
                new Date(
                  String(
                    input.to ??
                      input.until ??
                      targetTimes?.checkOutAt.toISOString() ??
                      new Date(Date.parse(this.now()) + 86400000).toISOString(),
                  ),
                ),
              )
              .map((r) => r.resourceId)
          : [];
      if (input.reservationId) relevantReservations.push(String(input.reservationId));
      const inputLockId =
        this.capability === 'locks'
          ? String(
              input.lockId ??
                this.data.resolveUnit(String(input.unitId ?? ''))?.smartLockIds[0] ??
                '',
            )
          : '';
      const ledger = await tx
        .select()
        .from(adapterEffects)
        .where(
          and(
            eq(adapterEffects.tenantId, this.tenantId),
            or(
              relevantReservations.length
                ? inArray(sql`${adapterEffects.input}->>'reservationId'`, relevantReservations)
                : undefined,
              inputLockId ? sql`${adapterEffects.input}->>'lockId' = ${inputLockId}` : undefined,
              targetUnit
                ? sql`${adapterEffects.receipt}->'result'->>'unitId' = ${targetUnit}`
                : undefined,
              eq(adapterEffects.key, key),
            ),
          ),
        );
      const [prior] = await tx
        .select()
        .from(adapterEffects)
        .where(and(eq(adapterEffects.tenantId, this.tenantId), eq(adapterEffects.key, key)));
      if (prior) {
        if (prior.toolId !== tool.id || canonicalJson(prior.input) !== canonicalJson(input))
          throw new Error('idempotency_key_reused');
        return ToolReceiptSchema.parse(prior.receipt);
      }
      const providerRef = stableId(this.capability, `${this.tenantId}:${key}`);
      let status: ToolReceipt['status'] = 'completed';
      let rejection: string | null = null;
      const result: Record<string, unknown> = {
        providerRef,
        status: 'completed',
        revision:
          1 + ledger.reduce((max, e) => Math.max(max, Number(e.receipt.result?.revision ?? 0)), 0),
      };
      const reject = (reason: string) => {
        rejection = reason;
        status = 'rejected';
        result.status = reason;
      };
      if (this.capability === 'web_search') reject('simulator_has_no_public_web_evidence');
      if (this.capability === 'locks') {
        const lock = inputLockId ? this.data.smartLock(inputLockId) : undefined;
        if (!lock) reject('lock_not_found');
        else {
          if (tool.sideEffect === 'none')
            result.status = String(lock.lockState ?? lock.status ?? 'unknown');
          if (
            tool.sideEffect === 'none' &&
            ledger.some(
              (e) =>
                e.toolId === 'locks.remote_unlock' &&
                e.input.lockId === inputLockId &&
                e.receipt.status === 'completed',
            )
          )
            result.status = 'unlocked';
          if (typeof lock.batteryLevel === 'number') result.batteryLevel = lock.batteryLevel;
          if (
            tool.sideEffect !== 'none' &&
            !this.data
              .unitIdsForLock(inputLockId)
              .some((u) => this.data.reservation(String(input.reservationId))?.unitResourceId === u)
          )
            reject('lock_reservation_mismatch');
          // Credential actions yield command refs only. Codes never enter receipts or logs.
        }
      }
      if (input.reservationId) result.reservationId = input.reservationId;
      if (
        ['maintenance', 'cleaning', 'vendor', 'comms'].includes(this.capability) &&
        input.reservationId
      ) {
        const reservation = this.data.reservation(String(input.reservationId));
        if (!reservation) reject('reservation_not_found');
        else if (input.unitId && input.unitId !== reservation.unitResourceId)
          reject('unit_reservation_mismatch');
      }
      if (this.capability === 'pms') {
        const reservation = this.data.reservation(String(input.reservationId));
        if (!reservation) reject('reservation_not_found');
        else {
          const effects = [...ledger].sort(
            (a, b) =>
              Number(a.receipt.result?.revision ?? 0) - Number(b.receipt.result?.revision ?? 0),
          );
          const modified = new Map<string, Record<string, unknown>>();
          for (const effect of effects)
            if (
              effect.toolId.startsWith('pms.') &&
              !['pms.get_reservation', 'pms.block_calendar'].includes(effect.toolId) &&
              effect.receipt.status === 'completed' &&
              effect.receipt.result?.reservationId
            )
              modified.set(String(effect.receipt.result.reservationId), effect.receipt.result);
          const current = modified.get(reservation.resourceId);
          const times = this.data.reservationTimes(reservation);
          const from = new Date(
            String(input.from ?? current?.from ?? times.checkInAt.toISOString()),
          ).toISOString();
          const to = new Date(
            String(input.to ?? input.until ?? current?.to ?? times.checkOutAt.toISOString()),
          ).toISOString();
          const unitId = String(input.unitId ?? current?.unitId ?? reservation.unitResourceId);
          result.unitId = unitId;
          result.from = from;
          result.to = to;
          if (!this.data.unit(unitId) || Date.parse(from) >= Date.parse(to)) reject('invalid_stay');
          const conflicts = this.data
            .reservationsOverlapping(unitId, new Date(from), new Date(to))
            .filter((r) => r.resourceId !== reservation.resourceId && !modified.has(r.resourceId));
          if (
            tool.sideEffect !== 'none' &&
            tool.id !== 'pms.cancel_reservation' &&
            (conflicts.length ||
              effects.some(
                (e) =>
                  e.toolId === 'pms.block_calendar' &&
                  e.receipt.status === 'completed' &&
                  e.receipt.result?.unitId === unitId &&
                  String(e.receipt.result?.from) < to &&
                  String(e.receipt.result?.to) > from,
              ) ||
              [...modified.entries()].some(
                ([id, r]) =>
                  id !== reservation.resourceId &&
                  r.unitId === unitId &&
                  String(r.from) < to &&
                  String(r.to) > from &&
                  r.status !== 'cancelled',
              ))
          )
            reject('occupancy_conflict');
          if (tool.id === 'pms.cancel_reservation') result.status = 'cancelled';
          if (tool.id === 'pms.get_reservation' && current?.status === 'cancelled')
            result.status = 'cancelled';
        }
      }
      if (this.capability === 'payments') {
        const amount = Number(input.amountEur);
        const priorEffects = ledger;
        const refunded = priorEffects
          .filter(
            (r) =>
              r.toolId.startsWith('payments.') &&
              r.receipt.status === 'completed' &&
              r.input.reservationId === input.reservationId,
          )
          .reduce((n, r) => n + Number(r.input.amountEur), 0);
        if (
          !this.data.reservation(String(input.reservationId)) ||
          amount > 500 ||
          refunded + amount > 500
        )
          reject('refund_cap_exceeded');
        result.amountEur = amount;
      }
      if (tool.id.endsWith('.get_work_order') || tool.id.endsWith('.cancel_work_order')) {
        const [order] = await tx
          .select()
          .from(adapterEffects)
          .where(
            and(
              eq(adapterEffects.tenantId, this.tenantId),
              sql`${adapterEffects.receipt}->>'adapterId' = ${this.adapterId}`,
              sql`${adapterEffects.receipt}->>'providerRef' = ${String(input.providerRef)}`,
            ),
          )
          .limit(1);
        if (!order || order.input.reservationId !== input.reservationId)
          reject('work_order_not_found');
        else {
          result.status = String(order.receipt.result?.status ?? 'created');
          if (order.receipt.result?.providerOutcome)
            result.providerOutcome = order.receipt.result.providerOutcome;
          if (order.receipt.result?.etaAt) result.etaAt = order.receipt.result.etaAt;
          if (tool.id.endsWith('.cancel_work_order')) {
            result.status = 'cancelled';
            await tx
              .update(adapterEffects)
              .set({
                receipt: {
                  ...order.receipt,
                  result: { ...order.receipt.result, status: 'cancelled' },
                },
              })
              .where(
                and(eq(adapterEffects.tenantId, this.tenantId), eq(adapterEffects.key, order.key)),
              );
          }
        }
      }
      if (
        this.capability === 'vendor' ||
        (['maintenance', 'cleaning'].includes(this.capability) &&
          tool.sideEffect !== 'none' &&
          !tool.id.endsWith('.cancel_work_order'))
      ) {
        result.status = 'created';
        if (this.capability === 'vendor') status = 'accepted';
      }
      if (rejection) {
        status = 'rejected';
        result.status = rejection;
      }
      const receipt = ToolReceiptSchema.parse({
        adapterId: this.adapterId,
        adapterMode: 'simulated',
        providerRef,
        receivedAt: this.now(),
        status,
        result: tool.resultSchema.parse(result),
        evidenceId: null,
      });
      await tx
        .insert(adapterEffects)
        .values({ tenantId: this.tenantId, key, toolId: tool.id, input, receipt });
      if (
        receipt.status !== 'rejected' &&
        ['vendor', 'maintenance', 'cleaning', 'comms'].includes(this.capability) &&
        tool.sideEffect !== 'none' &&
        !tool.id.endsWith('.cancel_work_order')
      ) {
        await enqueue(
          tx,
          this.tenantId,
          'simulator_callback',
          `callback:${key}`,
          {
            adapterId: this.adapterId,
            providerRef,
            status: input.outcome === 'decline' ? 'failed' : 'completed',
            originalKey: key,
            outcome: input.outcome === 'decline' ? 'declined' : 'accepted',
            etaAt: new Date(Date.parse(this.now()) + 3600000).toISOString(),
          },
          new Date(Date.parse(this.now()) + 60000).toISOString(),
        );
      }
      return receipt;
    });
  }
}

export class AdapterRegistry {
  readonly adapters = new Map<AdapterCapability, Adapter>();
  constructor(
    readonly mode: RuntimeMode,
    adapters: readonly Adapter[],
  ) {
    for (const adapter of adapters) {
      const s = adapter.status();
      if (!ALLOWED_ADAPTER_MODES[mode].includes(s.mode))
        throw new Error(`adapter_mode_mismatch:${s.capability}`);
      if (this.adapters.has(s.capability)) throw new Error(`duplicate_adapter:${s.capability}`);
      this.adapters.set(s.capability, adapter);
    }
    for (const t of toolRegistry.values())
      if (!this.adapters.has(t.capability)) throw new Error(`adapter_unconfigured:${t.capability}`);
  }
  get(capability: AdapterCapability): Adapter {
    const a = this.adapters.get(capability);
    if (a?.status().health !== 'operational') throw new Error('adapter_unavailable');
    return a;
  }
  statuses() {
    return [...this.adapters.values()].map((a) => {
      const s = a.status();
      return { ...s, label: adapterLabel(s.mode, s.health) };
    });
  }
}
export const simulators = (db: Db, tenantId: string, data: ArbioDataSource, now: () => string) =>
  new AdapterRegistry(
    'simulation',
    [
      ...new Set<AdapterCapability>(
        [...toolRegistry.values()].map((t) => t.capability).concat(['cleaning', 'iot']),
      ),
    ].map((c) => new Simulator(db, tenantId, c, data, now)),
  );
