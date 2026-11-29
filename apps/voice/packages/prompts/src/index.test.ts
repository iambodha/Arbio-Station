import { describe, expect, it } from 'vitest';
import {
  HOUSE_INFORMATION_OVERLAY,
  INTERPRETER_SYSTEM_PROMPT,
  INTERPRETER_SYSTEM_PROMPT_VERSION,
  PROMPT_VERSIONS,
  PUBLIC_WEB_LOOKUP_OVERLAY,
  QUIET_HUMAN_CONVERSATION_OVERLAY,
  SUPERVISOR_SYSTEM_PROMPT,
  SUPERVISOR_SYSTEM_PROMPT_VERSION,
  VOICE_SYSTEM_PROMPT,
  VOICE_SYSTEM_PROMPT_VERSION
} from './index.js';

describe('versioned prompt exports', () => {
  it('exports non-empty provider-neutral prompts with explicit versions', () => {
    expect(VOICE_SYSTEM_PROMPT.length).toBeGreaterThan(1000);
    expect(SUPERVISOR_SYSTEM_PROMPT.length).toBeGreaterThan(1000);
    expect(INTERPRETER_SYSTEM_PROMPT.length).toBeGreaterThan(500);
    expect(VOICE_SYSTEM_PROMPT_VERSION).toBe('arbio-station.voice.system/1.2.0');
    expect(SUPERVISOR_SYSTEM_PROMPT_VERSION).toMatch(/^arbio-station\.supervisor\.system\/\d+\.\d+\.\d+$/u);
    expect(INTERPRETER_SYSTEM_PROMPT_VERSION).toMatch(/^arbio-station\.interpreter\.behaviour\/\d+\.\d+\.\d+$/u);
    expect(PROMPT_VERSIONS.voice).toBe(VOICE_SYSTEM_PROMPT_VERSION);
    expect(Object.isFrozen(PROMPT_VERSIONS)).toBe(true);
  });

  it('enforces spoken code redaction, 112 emergency scope, and [STATION UPDATE] ticket/dispatch guardrails', () => {
    expect(VOICE_SYSTEM_PROMPT).toContain('Never say door, access, keybox or lock codes, PINs, or Wi-Fi passwords aloud');
    expect(VOICE_SYSTEM_PROMPT).toContain('Stay & access');
    expect(VOICE_SYSTEM_PROMPT).toContain('Never tell guests to call 112 for lockouts, plumbing, heating, Wi-Fi, or property issues');
    expect(VOICE_SYSTEM_PROMPT).toContain('reserve 112 only for fire, gas smell, or life-threatening medical emergencies');
    expect(VOICE_SYSTEM_PROMPT).toContain('never claim a ticket, technician, or work order has already been created or dispatched, until a [STATION UPDATE]');
  });

  it('reflects native speech-thinking voice, separate private English supervision and native Gradium interpretation boundaries', () => {
    expect(VOICE_SYSTEM_PROMPT).toContain('Never expose hidden reasoning');
    expect(VOICE_SYSTEM_PROMPT).toContain('English, German, French or Italian');
    expect(VOICE_SYSTEM_PROMPT).toContain('Ask only a question whose answer changes the useful next step');
    expect(VOICE_SYSTEM_PROMPT).toContain('not by itself a reason to restart the conversation');
    expect(VOICE_SYSTEM_PROMPT).toContain('If a read-only context lookup is explicitly available');
    expect(VOICE_SYSTEM_PROMPT).not.toContain('mode epoch');
    expect(VOICE_SYSTEM_PROMPT).not.toContain('turnComplete');

    expect(SUPERVISOR_SYSTEM_PROMPT).toContain('separate private English-language conversation guidance worker');
    expect(SUPERVISOR_SYSTEM_PROMPT).toContain('concise English guidance');
    expect(SUPERVISOR_SYSTEM_PROMPT).toContain('action answer, clarify, conflict or wait');
    expect(SUPERVISOR_SYSTEM_PROMPT).toContain('Do not output hidden reasoning');
    expect(SUPERVISOR_SYSTEM_PROMPT).toContain('omit the card rather than paraphrasing private material');

    expect(INTERPRETER_SYSTEM_PROMPT).toContain('native Gradium speech-to-speech translation');
    expect(INTERPRETER_SYSTEM_PROMPT).toContain('Native Gradium S2S is the required mechanism');
    expect(INTERPRETER_SYSTEM_PROMPT).not.toContain('LLM+TTS');
    expect(INTERPRETER_SYSTEM_PROMPT).not.toContain('bounded LLM');
    expect(INTERPRETER_SYSTEM_PROMPT).toContain('provider-neutral');
    expect(INTERPRETER_SYSTEM_PROMPT).toContain('does not accept textual instructions');
    expect(INTERPRETER_SYSTEM_PROMPT).toContain('Keep listening while your output is playing');
    expect(INTERPRETER_SYSTEM_PROMPT).toContain('Never translate generated translation audio again');
  });

  it('exports useful overlays and contains no credentials or real private fixture data', () => {
    expect(HOUSE_INFORMATION_OVERLAY).toContain('Do not invent a missing detail');
    expect(QUIET_HUMAN_CONVERSATION_OVERLAY).toContain('Do not produce conversational guest-facing answers');
    expect(PUBLIC_WEB_LOOKUP_OVERLAY).toContain('minimum public location/context');

    const combined = [
      VOICE_SYSTEM_PROMPT,
      SUPERVISOR_SYSTEM_PROMPT,
      INTERPRETER_SYSTEM_PROMPT,
      HOUSE_INFORMATION_OVERLAY,
      QUIET_HUMAN_CONVERSATION_OVERLAY,
      PUBLIC_WEB_LOOKUP_OVERLAY
    ].join('\n');
    expect(combined).not.toMatch(/AIza[0-9A-Za-z_-]{16,}/u);
    expect(combined).not.toContain('demo-only-not-a-real-password');
    expect(combined).not.toContain('.env.local');
    expect(combined).not.toContain('BEGIN PRIVATE KEY');
  });
});
