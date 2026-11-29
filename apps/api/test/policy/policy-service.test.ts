import type { ArbioDataSource } from '@arbio-station/tickets';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AppDeps } from '../../src/app.js';
import { operationsOf } from '../../src/composition/operations.js';
import { createTestDatabase } from '../../src/db/client.js';
import { properties, units } from '../../src/db/evidence-schema.js';
import {
  approvalCard,
  approvalCardForViewer,
  approvalExpiry,
  authorize,
  editableFieldsOf,
  mayApprove,
  scopesFor,
} from '../../src/policy/index.js';
import { action, context, fixture, NOW, seedTenants, tool, worker } from '../cases/fixtures.js';

const lineage = (id: string) => ({
  sourceSystem: 'station' as const,
  sourceFile: 'test/policy/policy-service.test.ts',
  sourceRecordId: id,
  sourcePath: null,
  snapshotAt: null,
  importBatchId: null,
  contentSha256: '0'.repeat(64),
});

describe('policy scopes, viewer decoration, guest_comm_de_at approval & policyFacts', () => {
  it('grants guest_links:issue to guest_comm_de_at members without elevating unrelated teams', () => {
    const gcMember = scopesFor({
      kind: 'staff',
      staffId: 'lena.hartmann',
      team: 'guest_comm_de_at',
      roles: ['member'],
      sessionId: 'sess-lena',
      mfaVerified: true,
    });
    const pmMember = scopesFor({
      kind: 'staff',
      staffId: 'lukas.berger',
      team: 'property_management_de',
      roles: ['member'],
      sessionId: 'sess-lukas',
      mfaVerified: true,
    });
    expect(gcMember).toContain('guest_links:issue');
    expect(pmMember).not.toContain('guest_links:issue');
  });

  it('allows guest_comm_de_at members to approve fallback cards on guest_comm_de_at while requiring leads on PM teams', () => {
    const gcCase = fixture(501);
    gcCase.case.owner = { team: 'guest_comm_de_at', assigneeStaffId: null };
    const gcPolicy = authorize(
      worker(),
      { tool: tool('maintenance.test_change', 'approval'), input: {}, case: gcCase.case },
      NOW,
    );
    expect(gcPolicy.decision).toBe('needs_approval');
    expect(gcPolicy.requiredApprover).toEqual({ kind: 'team', team: 'guest_comm_de_at' });

    const lenaCtx = context({
      kind: 'staff',
      staffId: 'lena.hartmann',
      team: 'guest_comm_de_at',
      roles: ['member'],
      sessionId: 'sess-lena',
      mfaVerified: true,
    });
    if (!gcPolicy.requiredApprover) throw new Error('expected requiredApprover');
    expect(mayApprove(lenaCtx, gcPolicy.requiredApprover)).toBe(true);
    expect(mayApprove(lenaCtx, { kind: 'team_lead', team: 'guest_comm_de_at' })).toBe(true);

    const pmCase = fixture(502);
    const pmPolicy = authorize(
      worker(),
      { tool: tool('maintenance.test_change', 'approval'), input: {}, case: pmCase.case },
      NOW,
    );
    expect(pmPolicy.requiredApprover).toEqual({
      kind: 'team_lead',
      team: 'property_management_de',
    });
    const pmMemberCtx = context({
      kind: 'staff',
      staffId: 'lukas.berger',
      team: 'property_management_de',
      roles: ['member'],
      sessionId: 'sess-lukas',
      mfaVerified: true,
    });
    if (!pmPolicy.requiredApprover) throw new Error('expected requiredApprover');
    expect(mayApprove(pmMemberCtx, pmPolicy.requiredApprover)).toBe(false);
    expect(mayApprove(context(), pmPolicy.requiredApprover)).toBe(true);
  });

  it('decorates approval cards for the viewer with allowedDecisions, canTakeOver and editableFields', () => {
    const s = fixture(503);
    const msgTool = {
      ...tool('comms.send_guest_message', 'approval'),
      inputSchema: z.object({
        reservationId: z.string(),
        channel: z.enum(['sms', 'whatsapp', 'email', 'ota_message']),
        text: z.string().min(1),
      }),
    };
    const act = {
      ...action(s, msgTool.id),
      input: { reservationId: 'rsv-000000000001', channel: 'sms', text: 'Draft reply' },
    };
    const policy = authorize(worker(), { tool: msgTool, input: act.input, case: s.case }, NOW);
    const rawCard = approvalCard(
      context(),
      {
        approvalId: 'apr_00000503',
        action: act,
        case: s.case,
        policy,
        impact: null,
        evidence: [],
        alternatives: [],
        cost: null,
        expiresAt: approvalExpiry(msgTool, NOW),
      },
      NOW,
    );
    expect(editableFieldsOf(rawCard).map((f) => f.key)).toEqual(['channel', 'text']);

    const leadView = approvalCardForViewer(context(), rawCard);
    expect(leadView.canTakeOver).toBe(true);
    expect(leadView.allowedDecisions).toEqual(['approve', 'modify', 'reject']);

    const outsiderCtx = context({
      kind: 'staff',
      staffId: 'lena.hartmann',
      team: 'guest_comm_de_at',
      roles: ['member'],
      sessionId: 'sess-lena',
      mfaVerified: true,
    });
    const outsiderView = approvalCardForViewer(outsiderCtx, rawCard);
    expect(outsiderView.canTakeOver).toBe(false);
    expect(outsiderView.allowedDecisions).toEqual([]);
  });

  it('derives regional PM team, ownerBudgetEur, and guestExperienceOnDuty in operationsOf policyFacts', async () => {
    const database = await createTestDatabase();
    try {
      await seedTenants(database, ['ten_00000001']);
      await database.db.insert(properties).values([
        {
          tenantId: 'ten_00000001',
          id: 'cty-vienna001',
          layer: 'city',
          parentId: null,
          pmsId: 'pms-cty-vienna',
          idReference: 'VIE',
          name: 'Vienna',
          cityName: 'Vienna',
          countryCode: 'AT',
          timeZone: 'Europe/Vienna',
          operationalNotes: null,
          ordinal: 0,
          sourceLineage: lineage('cty-vienna001'),
        },
        {
          tenantId: 'ten_00000001',
          id: 'prp-vienna001',
          layer: 'property',
          parentId: 'cty-vienna001',
          pmsId: 'pms-prp-vienna',
          idReference: 'VIE-HOF',
          name: 'Hofgarten Wien',
          cityName: 'Vienna',
          countryCode: 'AT',
          timeZone: 'Europe/Vienna',
          operationalNotes: 'Repairs up to EUR 450 without asking.',
          ordinal: 1,
          sourceLineage: lineage('prp-vienna001'),
        },
        {
          tenantId: 'ten_00000001',
          id: 'bld-vienna001',
          layer: 'building',
          parentId: 'prp-vienna001',
          pmsId: 'pms-bld-vienna',
          idReference: 'VIE-HOF-A',
          name: 'Hofgarten Main',
          cityName: 'Vienna',
          countryCode: 'AT',
          timeZone: 'Europe/Vienna',
          operationalNotes: null,
          ordinal: 2,
          sourceLineage: lineage('bld-vienna001'),
        },
      ]);
      await database.db.insert(units).values({
        tenantId: 'ten_00000001',
        id: 'unt-vienna001',
        cityId: 'cty-vienna001',
        propertyId: 'prp-vienna001',
        buildingId: 'bld-vienna001',
        pmsId: 'pms-unt-vienna',
        idReference: 'VIE-TOP4',
        name: 'Top 4',
        unitType: 'apartment',
        maxOccupancy: 4,
        bedrooms: 2,
        maxPetsAllowed: 0,
        timeZone: 'Europe/Vienna',
        ordinal: 1,
        sourceLineage: lineage('unt-vienna001'),
      });

      // Wednesday 11:00 UTC = 12:00 CET (operating hours for guest_experience)
      let currentNow = '2026-11-25T11:00:00.000Z';
      const ops = operationsOf({
        db: database.db,
        env: { nodeEnv: 'test', demoMode: false },
        clock: { now: () => new Date(currentNow) },
        operations: { runRecovery: { intervalMs: 0 } },
      } as unknown as AppDeps);

      const atCase = fixture(504).case;
      atCase.owner = { team: 'guest_comm_de_at', assigneeStaffId: null };
      atCase.scope = {
        reservationIds: [],
        unitIds: ['unt-vienna001'],
        buildingId: 'bld-vienna001',
        propertyId: 'prp-vienna001',
      };
      const factsAt = await ops.cases.options.policyFacts?.(worker(), atCase);
      expect(factsAt).toEqual({
        regionTeam: 'property_management_at',
        ownerBudgetEur: 450,
        guestExperienceOnDuty: true,
      });

      // Saturday: outside Mon-Fri operating hours when demoMode is false
      currentNow = '2026-11-28T11:00:00.000Z';
      const deCase = fixture(505).case;
      deCase.owner = { team: 'guest_comm_de_at', assigneeStaffId: null };
      const factsDe = await ops.cases.options.policyFacts?.(worker(), deCase);
      expect(factsDe).toEqual({
        regionTeam: 'property_management_de',
        ownerBudgetEur: 300,
        guestExperienceOnDuty: false,
      });

      // Demo mode keeps guestExperienceOnDuty true
      const demoOps = operationsOf({
        db: database.db,
        env: { nodeEnv: 'test', demoMode: true },
        pack: {} as ArbioDataSource,
        clock: { now: () => new Date(currentNow) },
        operations: { runRecovery: { intervalMs: 0 } },
      } as unknown as AppDeps);
      const demoFacts = await demoOps.cases.options.policyFacts?.(worker(), deCase);
      expect(demoFacts?.guestExperienceOnDuty).toBe(true);
    } finally {
      await database.close();
    }
  });
});
