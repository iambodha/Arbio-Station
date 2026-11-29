import type { ActionProposalPort, ToolInputValidator } from '../agent/ports.js';
import { canonicalJson } from '../store/canonical-json.js';
import { stableId, toolOf } from './registry.js';
import type { ToolService } from './service.js';

export * from './registry.js';
export * from './service.js';

/** W2 plan guard: validate structured arguments before a proposal can reach policy. */
export const toolInputValidator: ToolInputValidator = {
  validate(toolId, input) {
    const tool = toolOf(toolId);
    if (!tool) return { ok: false, reason: 'Tool is not registered' };
    return tool.inputSchema.safeParse(input).success
      ? { ok: true }
      : { ok: false, reason: 'Tool arguments failed the registered input schema' };
  },
};

/** W2 execution port. A stable run/tool/input identity survives planner delivery replay. */
export const actionProposalPort = (tools: ToolService): ActionProposalPort => ({
  async propose(ctx, proposal) {
    const action = await tools.propose(
      ctx,
      {
        caseId: proposal.caseId,
        problemId: proposal.problemId ?? undefined,
        toolId: proposal.intent.toolId,
        input: proposal.intent.input,
        rationale: proposal.intent.rationale,
        evidenceIds: proposal.intent.evidenceIds,
      },
      stableId(
        'run',
        `${proposal.runId}:${proposal.intent.toolId}:${canonicalJson(proposal.intent.input)}`,
      ),
      proposal.runId,
    );
    return { actionId: action.id };
  },
});
