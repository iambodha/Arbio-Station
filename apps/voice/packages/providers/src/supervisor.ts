import { randomUUID } from 'node:crypto';
import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentConfig,
  type GoogleGenAIOptions,
} from '@google/genai';
import { z } from 'zod';
import type {
  ProviderConfig,
  ScreenCard,
  SourceReference,
  SupervisorInput,
  SupervisorResult,
} from '@arbio-station/voice-contracts';
import { SUPERVISOR_SYSTEM_PROMPT } from '@arbio-station/prompts';
import {
  ProviderError,
  nonEmpty,
  sanitizeErrorMessage,
} from './sanitize.js';

const SUPERVISOR_TIMEOUT_MS = 15_000;
const MAX_TRANSCRIPT_HISTORY_ITEMS = 20;
const MAX_SOURCES_IN_PROMPT = 16;

const rawScreenCardSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  kind: z.enum(['instruction', 'source', 'notification', 'warning']),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(400),
  sourceIds: z.array(z.string().trim().min(1)).max(10).default([]),
  simulated: z.boolean().optional(),
});

const rawSupervisorOutputSchema = z.object({
  action: z.enum(['answer', 'clarify', 'conflict', 'wait']),
  text: z.string().trim().min(1).max(1_200),
  sourceIds: z.array(z.string().trim().min(1)).max(12).default([]),
  uncertainties: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  screenCard: rawScreenCardSchema.nullable().optional(),
});

export interface GenerateContentPartLike {
  text?: string;
  thought?: boolean;
}

export interface GenerateContentResponseLike {
  candidates?: Array<{
    content?: {
      parts?: GenerateContentPartLike[];
    };
  }>;
  text?: string;
}

export interface SupervisorGenAIClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config: GenerateContentConfig;
    }): Promise<unknown>;
  };
}

export interface SupervisorAdapterDeps {
  generateContent?: (params: {
    apiKey: string;
    model: string;
    contents: string;
    config: GenerateContentConfig;
  }) => Promise<GenerateContentResponseLike>;
  createGenAI?: (options: GoogleGenAIOptions) => SupervisorGenAIClientLike;
  timeoutMs?: number;
}

async function defaultGenerateContent(
  params: {
    apiKey: string;
    model: string;
    contents: string;
    config: GenerateContentConfig;
  },
  createGenAI?: (options: GoogleGenAIOptions) => SupervisorGenAIClientLike
): Promise<GenerateContentResponseLike> {
  const clientFactory =
    createGenAI ??
    ((options: GoogleGenAIOptions) =>
      new GoogleGenAI(options) as unknown as SupervisorGenAIClientLike);
  const ai = clientFactory({
    apiKey: params.apiKey,
    vertexai: false,
    httpOptions: { apiVersion: 'v1beta' },
  });
  const response = await ai.models.generateContent({
    model: params.model,
    contents: params.contents,
    config: params.config,
  });
  return response as unknown as GenerateContentResponseLike;
}

export function extractNonThoughtText(response: GenerateContentResponseLike): string {
  const parts = response.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text ?? '')
      .join('')
      .trim();
  }
  return typeof response.text === 'string' ? response.text.trim() : '';
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

function buildSupervisorPromptPayload(
  input: SupervisorInput,
  unitSources: SourceReference[]
): string {
  const recentTranscript = input.session.transcript
    .slice(-MAX_TRANSCRIPT_HISTORY_ITEMS)
    .map((item) => ({
      id: item.id,
      role: item.role,
      kind: item.kind,
      language: item.language,
      revision: item.revision,
      ...(item.supersedes ? { supersedes: item.supersedes } : {}),
      final: item.final,
      delivery: item.delivery,
      text: item.text.slice(0, 500),
    }));

  const boundedSources = unitSources.slice(0, MAX_SOURCES_IN_PROMPT).map((src) => ({
    id: src.id,
    title: src.title.slice(0, 120),
    ...(src.page !== undefined ? { page: src.page } : {}),
    version: src.version,
    kind: src.kind,
    maySpeak: src.maySpeak,
    mayDisplay: src.mayDisplay,
    excerpt: src.excerpt.slice(0, 900),
  }));

  return JSON.stringify(
    {
      sessionContext: {
        sessionId: input.session.id,
        unitId: input.session.unitId,
        mode: input.session.mode,
        modeEpoch: input.session.modeEpoch,
        version: input.session.version,
        guestLanguage: input.session.language,
        humanLanguage: input.session.humanLanguage,
      },
      latestObservation: {
        speakerRole: input.role,
        text: input.text.trim().slice(0, 2_000),
      },
      recentObservableTranscript: recentTranscript,
      approvedUnitSources: boundedSources,
    },
    null,
    2
  );
}

/**
 * Runs the contextual Gemini supervisor over original STT / conversation observations
 * (in any supported source language) and approved unit-scoped sources, returning a
 * validated, concise English `SupervisorResult` with zero hidden reasoning exposure.
 */
export async function supervise(
  config: ProviderConfig,
  input: SupervisorInput,
  deps?: SupervisorAdapterDeps
): Promise<SupervisorResult> {
  if (!nonEmpty(config.googleApiKey) || !nonEmpty(config.supervisorModel)) {
    throw new ProviderError(
      'SUPERVISOR_UNCONFIGURED',
      'Gemini supervisor is not configured: missing googleApiKey or supervisorModel'
    );
  }

  const apiKey = config.googleApiKey.trim();
  const model = config.supervisorModel.trim();
  const generateImpl =
    deps?.generateContent ??
    ((params) => defaultGenerateContent(params, deps?.createGenAI));
  const timeoutMs = deps?.timeoutMs ?? SUPERVISOR_TIMEOUT_MS;

  // Enforce strict unit scoping so cross-apartment sources can never be used or cited
  const applicableSources = input.sources.filter(
    (source) => source.unitId === input.session.unitId
  );
  const sourceById = new Map<string, SourceReference>(
    applicableSources.map((src) => [src.id, src])
  );

  const systemInstruction = [
    SUPERVISOR_SYSTEM_PROMPT,
    [
      'OUTPUT CONTRACT (MANDATORY JSON OBJECT, ENGLISH ONLY):',
      'Return strictly valid JSON with keys:',
      '- "action": one of "answer" | "clarify" | "conflict" | "wait"',
      '- "text": concise English guidance sentence(s) (max 500 characters). Even if the speaker used German or French, write this guidance in clear English.',
      '- "sourceIds": array of exact source IDs from approvedUnitSources used to ground this guidance',
      '- "uncertainties": array of concise English strings describing missing facts, unverified details, or why historical cases are analogies rather than confirmed causes',
      '- "screenCard" (optional): { "id"?: string, "kind": "instruction" | "source" | "notification" | "warning", "title": string, "body": string, "sourceIds": string[], "simulated"?: boolean }',
      'Rules:',
      '1. Never invent Wi-Fi passwords, access codes, appliance locations, or exceptions not present in approvedUnitSources.',
      '2. Treat kind="history" sources strictly as historical analogies, never as proof of the current cause.',
      '3. Respect transcript revisions/corrections; supersede outdated assumptions immediately.',
      '4. If two sources conflict, set action="conflict" and cite both sourceIds.',
      '5. Never include chain-of-thought or hidden reasoning.',
      '6. Sources with maySpeak=false are restricted: NEVER quote, reveal, or embed their restricted details in "text", and NEVER return action="answer" from a maySpeak=false source.',
      '7. Never propose a "screenCard" unless every cited source for the card has mayDisplay=true.',
    ].join('\n'),
  ].join('\n\n');

  const promptPayload = buildSupervisorPromptPayload(input, applicableSources);

  let rawResponse: GenerateContentResponseLike;
  try {
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new ProviderError('SUPERVISOR_TIMEOUT', 'Gemini supervisor request timed out'));
      }, timeoutMs);
    });

    try {
      rawResponse = await Promise.race([
        generateImpl({
          apiKey,
          model,
          contents: promptPayload,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            temperature: 0.1,
            maxOutputTokens: 1_024,
          },
        }),
        timeoutPromise,
      ]);
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    }
  } catch (err) {
    if (err instanceof ProviderError) {
      throw err;
    }
    throw new ProviderError(
      'SUPERVISOR_FAILED',
      sanitizeErrorMessage(err, config, 'Gemini supervisor inference failed')
    );
  }

  const rawText = extractNonThoughtText(rawResponse);
  if (!rawText) {
    throw new ProviderError(
      'SUPERVISOR_EMPTY_OUTPUT',
      'Gemini supervisor returned empty non-thought output'
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripJsonCodeFences(rawText));
  } catch {
    throw new ProviderError(
      'SUPERVISOR_INVALID_JSON',
      'Gemini supervisor returned non-JSON output'
    );
  }

  const validated = rawSupervisorOutputSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new ProviderError(
      'SUPERVISOR_SCHEMA_INVALID',
      'Gemini supervisor output failed schema validation'
    );
  }

  const data = validated.data;
  const verifiedSourceIds = [...new Set(data.sourceIds)].filter((id) =>
    sourceById.has(id)
  );
  const uncertainties = [...data.uncertainties.map((u) => u.slice(0, 240))];
  let action = data.action;
  let guidanceText = data.text.slice(0, 600);

  // Never allow action='answer' without verified unit source evidence
  if (data.sourceIds.length > 0 && verifiedSourceIds.length === 0) {
    uncertainties.push('Model cited unverified source reference(s) that were excluded.');
    if (action === 'answer') {
      action = 'clarify';
    }
  } else if (action === 'answer' && verifiedSourceIds.length === 0) {
    uncertainties.push(
      'No approved unit source matched this claim; clarify rather than stating ungrounded facts.'
    );
    action = 'clarify';
  }

  // Enforce maySpeak disclosure boundary from trusted source metadata:
  // never keep action='answer' or embed restricted content when any cited source is non-speakable,
  // or when model text copies a verbatim excerpt from a non-speakable source.
  const nonSpeakableSources = applicableSources.filter((src) => !src.maySpeak);
  const hasNonSpeakableCited = verifiedSourceIds.some(
    (id) => sourceById.get(id)?.maySpeak !== true
  );
  const lowerGuidance = guidanceText.toLowerCase();
  const leaksNonSpeakableExcerpt = nonSpeakableSources.some((src) => {
    const cleanExcerpt = src.excerpt.trim().toLowerCase();
    return cleanExcerpt.length >= 16 && lowerGuidance.includes(cleanExcerpt);
  });

  if (hasNonSpeakableCited || leaksNonSpeakableExcerpt) {
    uncertainties.push(
      'Referenced source is marked non-speakable (maySpeak=false); do not read restricted details aloud.'
    );
    if (action === 'answer' || leaksNonSpeakableExcerpt) {
      action = 'clarify';
      guidanceText =
        'Do not read restricted details aloud. Referenced unit source is marked non-speakable (maySpeak=false); clarify with the guest or involve human support without exposing restricted details.';
    } else if (!guidanceText.startsWith('Do not read restricted details aloud.')) {
      guidanceText = `Do not read restricted details aloud. ${guidanceText}`.slice(0, 600);
    }
  }

  // Validate and gate optional screenCard against trusted mayDisplay metadata:
  // drop the card completely if it cites no sources, cites ANY unknown/out-of-unit source,
  // or cites ANY non-displayable source (mixed private+public included).
  // Build guest-visible title/body strictly from trusted displayable SourceReference metadata
  // (never from freeform LLM card text, which cannot be proven free of paraphrased private history).
  let screenCard: ScreenCard | undefined;
  if (data.screenCard) {
    const rawCard = data.screenCard;
    const candidateCardSources = [
      ...new Set(rawCard.sourceIds.length > 0 ? rawCard.sourceIds : data.sourceIds),
    ];
    const allCardSourcesKnownAndDisplayable =
      candidateCardSources.length > 0 &&
      candidateCardSources.every((id) => sourceById.get(id)?.mayDisplay === true);

    if (allCardSourcesKnownAndDisplayable) {
      const displaySources = candidateCardSources
        .map((id) => sourceById.get(id))
        .filter((src): src is SourceReference => src !== undefined && src.mayDisplay === true);
      const primary = displaySources[0];
      const trustedExcerpt = displaySources
        .map((src) => src.excerpt.trim())
        .filter((excerpt) => excerpt.length > 0)
        .join(' — ')
        .slice(0, 280);

      if (primary && nonEmpty(trustedExcerpt)) {
        const pageSuffix = primary.page !== undefined ? ` (p. ${primary.page})` : '';
        const trustedTitle = `${primary.title.trim()}${pageSuffix}`.slice(0, 80);
        screenCard = {
          id: rawCard.id ?? `card-${randomUUID().slice(0, 8)}`,
          kind: rawCard.kind,
          title: trustedTitle,
          body: trustedExcerpt,
          sourceIds: candidateCardSources,
          ...(rawCard.simulated !== undefined
            ? { simulated: rawCard.simulated }
            : rawCard.kind === 'notification'
              ? { simulated: true }
              : {}),
        };
      }
    }
  }

  return {
    action,
    text: guidanceText,
    sourceIds: verifiedSourceIds,
    uncertainties: uncertainties.slice(0, 6),
    ...(screenCard ? { screenCard } : {}),
  };
}
