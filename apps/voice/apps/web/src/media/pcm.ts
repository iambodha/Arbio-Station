export function base64ToUint8Array(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function float32ToPcm16(samples: Float32Array): Uint8Array {
  const output = new Uint8Array(samples.length * 2);
  const view = new DataView(output.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return output;
}

export function pcm16ToFloat32(bytes: Uint8Array): Float32Array {
  const usableLength = bytes.length - (bytes.length % 2);
  const output = new Float32Array(usableLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, usableLength);
  for (let index = 0; index < output.length; index += 1) {
    output[index] = view.getInt16(index * 2, true) / 0x8000;
  }
  return output;
}

/** Streaming linear resampler that preserves fractional position and source phase across chunks. */
export class LinearResampler {
  private readonly step: number;
  private pending: number[] = [];
  private baseIndex = 0;
  private position = 0;

  constructor(
    public readonly inputSampleRate: number,
    public readonly outputSampleRate: number
  ) {
    if (!Number.isFinite(inputSampleRate) || !Number.isFinite(outputSampleRate) || inputSampleRate <= 0 || outputSampleRate <= 0) {
      throw new Error('Sample rates must be positive finite numbers');
    }
    this.step = inputSampleRate / outputSampleRate;
  }

  push(input: Float32Array): Float32Array {
    if (input.length === 0) return new Float32Array(0);
    for (const sample of input) this.pending.push(sample);

    const output: number[] = [];
    const availableEnd = this.baseIndex + this.pending.length;
    while (this.position + 1 < availableEnd) {
      const relative = this.position - this.baseIndex;
      const leftIndex = Math.floor(relative);
      const fraction = relative - leftIndex;
      const left = this.pending[leftIndex];
      const right = this.pending[leftIndex + 1];
      if (left === undefined || right === undefined) break;
      output.push(left + (right - left) * fraction);
      this.position += this.step;
    }

    // Never advance the buffer origin beyond the last received input sample. The
    // next output position can legitimately lie in a future chunk; treating those
    // not-yet-received samples as already discarded would create a cumulative
    // one-sample phase jump at every chunk boundary.
    const desiredDiscard = Math.max(0, Math.floor(this.position) - this.baseIndex);
    const discardCount = Math.min(desiredDiscard, Math.max(0, this.pending.length - 1));
    if (discardCount > 0) {
      this.pending.splice(0, discardCount);
      this.baseIndex += discardCount;
    }
    return new Float32Array(output);
  }

  reset(): void {
    this.pending = [];
    this.baseIndex = 0;
    this.position = 0;
  }
}

export function resampleFloat32Block(samples: Float32Array, inputSampleRate: number, outputSampleRate: number): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  if (inputSampleRate === outputSampleRate) return new Float32Array(samples);
  const outputLength = Math.max(1, Math.round((samples.length * outputSampleRate) / inputSampleRate));
  const output = new Float32Array(outputLength);
  const step = inputSampleRate / outputSampleRate;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * step;
    const leftIndex = Math.min(samples.length - 1, Math.floor(position));
    const rightIndex = Math.min(samples.length - 1, leftIndex + 1);
    const fraction = Math.min(1, position - leftIndex);
    const left = samples[leftIndex] ?? 0;
    const right = samples[rightIndex] ?? left;
    output[index] = left + (right - left) * fraction;
  }
  return output;
}

/** Converts microphone float chunks into fixed-duration PCM16 frames without dropping partial-frame tails. */
export class PcmFrameEncoder {
  private readonly resampler: LinearResampler;
  private pendingOutput: number[] = [];
  private readonly frameSamples: number;

  constructor(inputSampleRate: number, public readonly outputSampleRate: 16000 | 24000, frameDurationMs = 80) {
    this.resampler = new LinearResampler(inputSampleRate, outputSampleRate);
    this.frameSamples = Math.round((outputSampleRate * frameDurationMs) / 1000);
  }

  push(input: Float32Array): Uint8Array[] {
    const resampled = this.resampler.push(input);
    for (const sample of resampled) this.pendingOutput.push(sample);

    const frames: Uint8Array[] = [];
    while (this.pendingOutput.length >= this.frameSamples) {
      const frame = this.pendingOutput.splice(0, this.frameSamples);
      frames.push(float32ToPcm16(new Float32Array(frame)));
    }
    return frames;
  }

  get frameBytes(): number {
    return this.frameSamples * 2;
  }

  reset(): void {
    this.resampler.reset();
    this.pendingOutput = [];
  }
}

export function measureAudioActivity(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let peak = 0;
  let sumSquares = 0;
  for (const sample of samples) {
    const magnitude = Math.abs(sample);
    if (magnitude > peak) peak = magnitude;
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Math.max(0, Math.min(1, Math.max(peak, rms * 2.5)));
}
