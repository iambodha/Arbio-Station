export const PROMPT_PACKAGE_VERSION = 'arbio-station-prompts/1.0.0';

export const VOICE_SYSTEM_PROMPT_VERSION = 'arbio-station.voice.system/1.0.0';
export const SUPERVISOR_SYSTEM_PROMPT_VERSION = 'arbio-station.supervisor.system/1.0.0';
export const INTERPRETER_SYSTEM_PROMPT_VERSION = 'arbio-station.interpreter.behaviour/1.0.0';
export const HOUSE_INFORMATION_OVERLAY_VERSION = 'arbio-station.overlay.house-information/1.0.0';
export const QUIET_HUMAN_CONVERSATION_OVERLAY_VERSION = 'arbio-station.overlay.quiet-human-conversation/1.0.0';
export const PUBLIC_WEB_LOOKUP_OVERLAY_VERSION = 'arbio-station.overlay.public-web/1.0.0';

export const PROMPT_VERSIONS = Object.freeze({
  package: PROMPT_PACKAGE_VERSION,
  voice: VOICE_SYSTEM_PROMPT_VERSION,
  supervisor: SUPERVISOR_SYSTEM_PROMPT_VERSION,
  interpreter: INTERPRETER_SYSTEM_PROMPT_VERSION,
  houseInformationOverlay: HOUSE_INFORMATION_OVERLAY_VERSION,
  quietHumanConversationOverlay: QUIET_HUMAN_CONVERSATION_OVERLAY_VERSION,
  publicWebLookupOverlay: PUBLIC_WEB_LOOKUP_OVERLAY_VERSION
} as const);
