import { describe, expect, it } from 'vitest';
import {
  canControlMode,
  canExportTranscript,
  canManageDocuments,
  canViewDocuments,
  canViewPrivateGuidance,
  isSignalPermitted,
  guestHumanPresenceCopy,
  shouldAcceptGeneratedAudio,
  shouldRenderOriginalAudio,
  shouldSendCapturedAudio,
  translatedModeAvailable
} from './routing';
import type { SessionSnapshot } from '@arbio-station/voice-contracts';

describe('role authorization boundaries', () => {
  it('keeps mode control exclusive to the operator inspector', () => {
    expect(canControlMode('operator')).toBe(true);
    expect(canControlMode('human')).toBe(false);
    expect(canControlMode('guest')).toBe(false);
  });

  it('keeps private guidance, documents and export away from guests', () => {
    expect(canViewPrivateGuidance('guest')).toBe(false);
    expect(canViewDocuments('guest')).toBe(false);
    expect(canExportTranscript('guest')).toBe(false);
    expect(canViewPrivateGuidance('human')).toBe(true);
    expect(canViewDocuments('operator')).toBe(true);
    expect(canManageDocuments('operator')).toBe(true);
    expect(canManageDocuments('human')).toBe(false);
  });

  it('allows signal relay only between guest and human', () => {
    expect(isSignalPermitted('guest', 'human')).toBe(true);
    expect(isSignalPermitted('human', 'guest')).toBe(true);
    expect(isSignalPermitted('guest', 'guest')).toBe(false);
    expect(isSignalPermitted('operator', 'guest')).toBe(false);
  });
});

describe('original and generated audio routing', () => {
  it('routes originals in direct mode but never self-monitors', () => {
    expect(shouldRenderOriginalAudio({ mode: 'direct', listenerRole: 'guest', sourceRole: 'human', originalsEnabled: false })).toBe(true);
    expect(shouldRenderOriginalAudio({ mode: 'direct', listenerRole: 'human', sourceRole: 'guest', originalsEnabled: false })).toBe(true);
    expect(shouldRenderOriginalAudio({ mode: 'direct', listenerRole: 'guest', sourceRole: 'guest', originalsEnabled: true })).toBe(false);
  });

  it('keeps translated originals optional and off by default', () => {
    expect(shouldRenderOriginalAudio({ mode: 'translated', listenerRole: 'guest', sourceRole: 'human', originalsEnabled: false })).toBe(false);
    expect(shouldRenderOriginalAudio({ mode: 'translated', listenerRole: 'guest', sourceRole: 'human', originalsEnabled: true })).toBe(true);
    expect(shouldRenderOriginalAudio({ mode: 'ai', listenerRole: 'guest', sourceRole: 'human', originalsEnabled: true })).toBe(false);
  });

  it('accepts generated audio only for the exact recipient and current epoch', () => {
    const event = {
      type: 'audio' as const,
      pcm: 'AAAA',
      sampleRate: 16000,
      modeEpoch: 7,
      recipient: 'guest' as const,
      source: 'translation' as const,
      itemId: 'item-1'
    };
    expect(shouldAcceptGeneratedAudio({ role: 'guest', event, currentModeEpoch: 7, sessionActive: true })).toBe(true);
    expect(shouldAcceptGeneratedAudio({ role: 'human', event, currentModeEpoch: 7, sessionActive: true })).toBe(false);
    expect(shouldAcceptGeneratedAudio({ role: 'operator', event, currentModeEpoch: 7, sessionActive: true })).toBe(false);
    expect(shouldAcceptGeneratedAudio({ role: 'guest', event, currentModeEpoch: 8, sessionActive: true })).toBe(false);
    expect(shouldAcceptGeneratedAudio({ role: 'guest', event, currentModeEpoch: 7, sessionActive: false })).toBe(false);
  });

  it('suppresses only human capture in AI mode while preserving guest and human-mode capture', () => {
    expect(shouldSendCapturedAudio('human', 'ai')).toBe(false);
    expect(shouldSendCapturedAudio('human', 'direct')).toBe(true);
    expect(shouldSendCapturedAudio('human', 'translated')).toBe(true);
    expect(shouldSendCapturedAudio('guest', 'ai')).toBe(true);
    expect(shouldSendCapturedAudio('operator', 'direct')).toBe(false);
  });

  it('treats same-language translated mode as unavailable rather than silently silent', () => {
    expect(translatedModeAvailable('en', 'en')).toBe(false);
    expect(translatedModeAvailable('en', 'de')).toBe(true);
    expect(translatedModeAvailable('fr', 'en')).toBe(true);
  });
});

describe('truthful human presence copy', () => {
  function snapshot(mode: SessionSnapshot['mode'], humanConnected: boolean): SessionSnapshot {
    return {
      id: 'session-fixture', unitId: 'demo-unit', createdAt: '2026-01-01T09:00:00.000Z', status: 'active',
      mode, modeEpoch: 0, version: 0, language: 'en', humanLanguage: 'de', transport: 'local',
      participants: humanConnected ? [{ id: 'human-1', role: 'human', language: 'de', joinedAt: '2026-01-01T09:01:00.000Z', muted: false }] : [],
      transcript: [], cards: [], gaps: [], providers: [], demo: true
    };
  }

  it('does not claim a human is connected merely because direct or translated mode is selected', () => {
    expect(guestHumanPresenceCopy(snapshot('direct', false))).toContain('no human support participant has joined yet');
    expect(guestHumanPresenceCopy(snapshot('translated', false))).toContain('no human support participant has joined yet');
    expect(guestHumanPresenceCopy(snapshot('direct', false))).not.toContain('is connected');
  });

  it('states actual presence only when the connected participant list contains a human', () => {
    expect(guestHumanPresenceCopy(snapshot('direct', true))).toContain('is connected directly');
    expect(guestHumanPresenceCopy(snapshot('translated', true))).toContain('is connected');
    expect(guestHumanPresenceCopy(snapshot('ai', false))).toBeNull();
  });
});
