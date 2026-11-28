import type { CoreConfig } from '../config/index.js';
import { type DomainError, domainError } from '../domain/errors.js';
import {
  type LearningCommandInput,
  LearningCommandSchema,
  type LearningEvent,
  type LearningState,
  POLICY_STREAM_ID,
} from '../domain/learning.js';
import type { EventStore } from '../service/event-store.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';
import type { Clock } from '../shared/time.js';
import { applyPolicy, decideLearning, replayLearning } from './learning.js';

export interface LearningServiceDeps {
  /** e.g. InMemoryLearningStore, or the Postgres store with stream "policy". */
  readonly store: EventStore<LearningEvent>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Base config; approved policy versions are applied on top. */
  readonly config: CoreConfig;
}

/** load → decideLearning → append on the policy stream, like CaseService for tickets. */
export class LearningService {
  readonly #deps: LearningServiceDeps;

  constructor(deps: LearningServiceDeps) {
    this.#deps = deps;
  }

  async state(): Promise<LearningState> {
    return replayLearning(await this.#deps.store.load(POLICY_STREAM_ID));
  }

  /** The config in force: base + every approved policy version. */
  async policy(): Promise<CoreConfig> {
    return applyPolicy(this.#deps.config, (await this.state()).policyVersions);
  }

  async execute(
    input: LearningCommandInput,
  ): Promise<
    Result<
      { readonly state: LearningState; readonly events: readonly LearningEvent[] },
      DomainError
    >
  > {
    const parsed = LearningCommandSchema.safeParse(input);
    if (!parsed.success) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      );
    }
    const state = await this.state();
    const decided = decideLearning(parsed.data, state, this.#deps);
    if (!decided.ok) return decided;
    if (decided.value.length > 0) {
      const appended = await this.#deps.store.append(
        POLICY_STREAM_ID,
        state.version,
        decided.value,
      );
      if (!appended.ok) return appended;
    }
    return ok({ state: await this.state(), events: decided.value });
  }
}
