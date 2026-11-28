import type { CaseIntakePayload } from '@arbio-station/voice-contracts';
import type {
  PhotoAnalysisInput,
  PhotoAnalysisResult,
  SystemOneConfig,
  TriagePipeline,
  TriagePipelineInput,
  TriageResult,
} from './types.js';
import { createSystemOneClient } from './system-one.js';
import { runParallelTriage } from './triage.js';
import { analyzeCasePhoto, synthesizeCaseDraft } from './extractor.js';
import { applyPolicyFirewall } from './policy.js';

/**
 * Creates the end-to-end Voice-to-Ticket Triage Pipeline:
 *   1. Parallel System-1 Triage (26 typed decisions via OpenJev/Laya HTTP, Gemini Fast, or deterministic engine)
 *   2. Case Synthesizer & Baby Ticket Draft Generator (with localized guest drafts & staff-only photo helper)
 *   3. Deterministic Policy Firewall (building-occupancy urgency rule, owner-approval blocking, hard risk clamps, disclosure scrubbing, Zod validation)
 */
export function createTriagePipeline(config: SystemOneConfig = {}): TriagePipeline {
  const systemOne = createSystemOneClient(config);

  const triageOnly = async (input: TriagePipelineInput): Promise<TriageResult> => {
    return runParallelTriage(input, systemOne);
  };

  const run = async (input: TriagePipelineInput): Promise<CaseIntakePayload> => {
    // Analyze any attached photos with image bytes if no staff observation exists yet
    let enrichedInput = input;
    if (input.photos && input.photos.some((p) => !p.aiObservation && p.base64Data && p.mimeType)) {
      const analyzed = await Promise.all(
        input.photos.map(async (photo) => {
          if (photo.aiObservation || !photo.base64Data || !photo.mimeType) {
            return photo;
          }
          const result = await analyzeCasePhoto(
            {
              id: photo.id,
              caption: photo.caption,
              mimeType: photo.mimeType,
              base64Data: photo.base64Data,
              unitContext: `${input.unitId} (${input.city})`,
            },
            config
          );
          return {
            ...photo,
            aiObservation: result.aiObservation,
          };
        })
      );
      enrichedInput = { ...input, photos: analyzed };
    }

    const triage = await triageOnly(enrichedInput);
    const draft = await synthesizeCaseDraft(enrichedInput, triage, config);
    return applyPolicyFirewall(draft, triage, enrichedInput);
  };

  const analyzePhoto = async (input: PhotoAnalysisInput): Promise<PhotoAnalysisResult> => {
    return analyzeCasePhoto(input, config);
  };

  return {
    systemOne,
    run,
    triageOnly,
    analyzePhoto,
  };
}
