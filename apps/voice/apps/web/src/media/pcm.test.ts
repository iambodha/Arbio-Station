import { describe, expect, it } from 'vitest';
import {
  base64ToUint8Array,
  float32ToPcm16,
  LinearResampler,
  measureAudioActivity,
  pcm16ToFloat32,
  PcmFrameEncoder,
  resampleFloat32Block,
  uint8ArrayToBase64
} from './pcm';

describe('base64 and PCM conversion', () => {
  it('round-trips binary frames without loss', () => {
    const input = new Uint8Array([0, 1, 127, 128, 255, 42]);
    expect(base64ToUint8Array(uint8ArrayToBase64(input))).toEqual(input);
  });

  it('converts float audio to little-endian PCM16 and back approximately', () => {
    const pcm = float32ToPcm16(new Float32Array([0, 0.5, -0.5, 2, -2]));
    expect(pcm.length).toBe(10);
    const decoded = pcm16ToFloat32(pcm);
    expect(decoded[0]).toBeCloseTo(0, 4);
    expect(decoded[1]).toBeCloseTo(0.5, 3);
    expect(decoded[2]).toBeCloseTo(-0.5, 3);
    expect(decoded[3]).toBeLessThanOrEqual(1);
    expect(decoded[4]).toBeGreaterThanOrEqual(-1);
  });
});

describe('streaming resampling and frame packetisation', () => {
  it('preserves the expected sample-rate ratio across chunk boundaries', () => {
    const resampler = new LinearResampler(48_000, 16_000);
    let produced = 0;
    for (let chunk = 0; chunk < 10; chunk += 1) {
      produced += resampler.push(new Float32Array(480).fill(0.2)).length;
    }
    // 100 ms of 48 kHz input is 1,600 samples at 16 kHz. Streaming interpolation can retain a tiny tail.
    expect(Math.abs(produced - 1_600)).toBeLessThanOrEqual(2);
  });

  it('preserves interpolation phase across irregular chunk boundaries', () => {
    const totalInput = 1_000;
    const input = new Float32Array(totalInput);
    for (let index = 0; index < totalInput; index += 1) input[index] = index / totalInput;

    const streamed: number[] = [];
    const resampler = new LinearResampler(48_000, 16_000);
    for (let offset = 0; offset < totalInput; offset += 127) {
      streamed.push(...resampler.push(input.slice(offset, Math.min(totalInput, offset + 127))));
    }
    const oneShot = resampleFloat32Block(input, 48_000, 16_000);

    expect(streamed).toHaveLength(oneShot.length);
    for (let index = 0; index < oneShot.length; index += 1) {
      expect(streamed[index]).toBeCloseTo(oneShot[index] ?? 0, 5);
    }
  });

  it('emits deterministic 80 ms PCM16 frames at 16 kHz', () => {
    const encoder = new PcmFrameEncoder(48_000, 16_000, 80);
    const frames = encoder.push(new Float32Array(4_800).fill(0.1));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.length).toBe(2_560);
  });

  it('one-shot block resampling keeps exact target duration for playback scheduling', () => {
    const output = resampleFloat32Block(new Float32Array(2_400), 24_000, 48_000);
    expect(output.length).toBe(4_800);
  });
});

describe('measured microphone activity', () => {
  it('is zero for silence and positive for actual measured input', () => {
    expect(measureAudioActivity(new Float32Array(128))).toBe(0);
    expect(measureAudioActivity(new Float32Array(128).fill(0.2))).toBeGreaterThan(0);
    expect(measureAudioActivity(new Float32Array(128).fill(2))).toBe(1);
  });
});
