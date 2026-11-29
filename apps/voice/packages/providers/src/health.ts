import type { ProviderConfig, ProviderHealth } from '@arbio-station/voice-contracts';
import {
  nonEmpty,
  normalizePemPrivateKey,
  resolveGradiumEndpoints,
  sanitizeErrorMessage,
} from './sanitize.js';

function validateGradiumConfig(config: ProviderConfig): {
  validUrl: boolean;
  urlError?: string;
} {
  try {
    resolveGradiumEndpoints(config.gradiumUrl);
    return { validUrl: true };
  } catch (err) {
    return {
      validUrl: false,
      urlError: sanitizeErrorMessage(err, config, 'Invalid Gradium endpoint URL'),
    };
  }
}

/**
 * Computes honest static configuration health for all provider integrations
 * from injected ProviderConfig alone (never reading files or performing live probes).
 * Configured providers report state 'ready' (not 'active') until a live session succeeds.
 */
export function getProviderHealth(config: ProviderConfig): ProviderHealth[] {
  const hasGoogleKey = nonEmpty(config.googleApiKey);
  const hasLiveModel = nonEmpty(config.liveModel);
  const hasSupervisorModel = nonEmpty(config.supervisorModel);
  const hasGradiumKey = nonEmpty(config.gradiumApiKey);
  const gradiumCheck = validateGradiumConfig(config);

  const useGradiumPipeline = config.voicePipeline === 'gradium';
  const voiceConfigured = useGradiumPipeline
    ? hasGradiumKey && gradiumCheck.validUrl && hasGoogleKey
    : hasGoogleKey && hasLiveModel;
  const flashModel = nonEmpty(config.gradiumLlmModel)
    ? config.gradiumLlmModel.trim()
    : nonEmpty(config.supervisorModel)
      ? config.supervisorModel.trim()
      : 'gemini-2.5-flash';
  const voiceHealth: ProviderHealth = useGradiumPipeline
    ? {
        id: 'gradium-voice',
        label: 'Gradium Cascaded Voice (STT -> Flash -> TTS)',
        configured: voiceConfigured,
        state: !gradiumCheck.validUrl ? 'failed' : voiceConfigured ? 'ready' : 'unconfigured',
        detail: !gradiumCheck.validUrl
          ? gradiumCheck.urlError
          : voiceConfigured
            ? `Gradium STT + ${flashModel} + Gradium TTS (24kHz PCM16) configured (not live-verified)`
            : 'Missing gradiumApiKey or googleApiKey for Gradium voice pipeline',
      }
    : {
        id: 'gemini-voice',
        label: 'Gemini Live Voice',
        configured: voiceConfigured,
        state: voiceConfigured ? 'ready' : 'unconfigured',
        detail: voiceConfigured
          ? `Model ${config.liveModel.trim()} configured (multilingual native audio; not live-verified)`
          : 'Missing googleApiKey or liveModel',
      };

  const supervisorConfigured = hasGoogleKey && hasSupervisorModel;
  const supervisorHealth: ProviderHealth = {
    id: 'gemini-supervisor',
    label: 'Gemini Contextual Supervisor',
    configured: supervisorConfigured,
    state: supervisorConfigured ? 'ready' : 'unconfigured',
    detail: supervisorConfigured
      ? `Model ${config.supervisorModel.trim()} configured for grounded English guidance (not live-verified)`
      : 'Missing googleApiKey or supervisorModel',
  };

  let sttHealth: ProviderHealth;
  if (!gradiumCheck.validUrl) {
    sttHealth = {
      id: 'gradium-stt',
      label: 'Gradium Original STT',
      configured: false,
      state: 'failed',
      detail: gradiumCheck.urlError,
    };
  } else if (hasGradiumKey) {
    sttHealth = {
      id: 'gradium-stt',
      label: 'Gradium Original STT',
      configured: true,
      state: 'ready',
      detail: 'Gradium ASR WebSocket configured (selected language hint + auto-detect; not live-verified)',
    };
  } else {
    sttHealth = {
      id: 'gradium-stt',
      label: 'Gradium Original STT',
      configured: false,
      state: 'unconfigured',
      detail: 'Missing gradiumApiKey',
    };
  }

  // Human interpretation uses Gradium's native S2S service only.
  let translationHealth: ProviderHealth;
  if (!gradiumCheck.validUrl) {
    translationHealth = {
      id: 'translation',
      label: 'Live Speech Translation',
      configured: false,
      state: 'failed',
      detail: gradiumCheck.urlError,
    };
  } else if (hasGradiumKey) {
    translationHealth = {
      id: 'translation',
      label: 'Live Speech Translation',
      configured: true,
      state: 'ready',
      detail: 'Gradium S2S (s2s-translate) configured (duplex WebSocket translation; not live-verified)',
    };
  } else {
    translationHealth = {
      id: 'translation',
      label: 'Live Speech Translation',
      configured: false,
      state: 'unconfigured',
      detail: 'Missing gradiumApiKey for Gradium S2S translation',
    };
  }

  const hasVonageAppId = nonEmpty(config.vonageApplicationId);
  const hasRawVonageKey = nonEmpty(config.vonagePrivateKey);
  const validPemKey = normalizePemPrivateKey(config.vonagePrivateKey);
  let vonageHealth: ProviderHealth;
  if (hasVonageAppId && validPemKey) {
    const connectorReady =
      config.vonageAudioConnectorEnabled === true && nonEmpty(config.vonageAudioConnectorWsUrl);
    vonageHealth = {
      id: 'vonage-room',
      label: 'Vonage Audio Room',
      configured: true,
      state: 'ready',
      detail: connectorReady
        ? 'Vonage Video room/token + bidirectional Audio Connector (24kHz/16kHz PCM16 WebSocket) configured (not live-verified)'
        : 'Vonage Video room/token configured (browser room transport; raw mic PCM streams over app WS, Audio Connector flag off)',
    };
  } else if (hasRawVonageKey && !validPemKey) {
    vonageHealth = {
      id: 'vonage-room',
      label: 'Vonage Audio Room',
      configured: false,
      state: 'failed',
      detail: 'vonagePrivateKey must be an in-memory PEM private key, not a file path',
    };
  } else {
    vonageHealth = {
      id: 'vonage-room',
      label: 'Vonage Audio Room',
      configured: false,
      state: 'unconfigured',
      detail: 'Missing vonageApplicationId or vonagePrivateKey (local WebRTC room transport applies)',
    };
  }

  return [
    voiceHealth,
    supervisorHealth,
    sttHealth,
    translationHealth,
    vonageHealth,
  ];
}
