import { measureAudioActivity, PcmFrameEncoder } from './pcm';
import type { MicrophoneState } from '../lib/sessionReducer';

export interface CapturedPcmFrame {
  pcm: Uint8Array;
  sampleRate: 16000 | 24000;
  sequence: number;
  capturedAtMs: number;
}

export interface MicrophoneCaptureCallbacks {
  onFrame: (frame: CapturedPcmFrame) => void;
  onActivity: (level: number) => void;
  onState: (state: MicrophoneState) => void;
  onError: (error: { code: string; message: string }) => void;
}

const workletUrl = new URL('./pcm-capture-worklet.js', import.meta.url);

function errorState(error: unknown): MicrophoneState {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'denied';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return 'unavailable';
  }
  return 'unavailable';
}

function safeError(error: unknown): { code: string; message: string } {
  if (error instanceof DOMException) {
    return { code: error.name, message: 'Microphone could not be started. Check browser permission and device availability.' };
  }
  return { code: 'microphone-error', message: 'Microphone could not be started.' };
}

/** Owns the single getUserMedia stream, one AudioContext capture graph and PCM frame packetisation. */
export class MicrophoneCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private encoder: PcmFrameEncoder | null = null;
  private sequence = 0;
  private startPromise: Promise<MediaStream> | null = null;
  private desiredMuted = false;
  private stopped = false;
  private readonly trackEndedListener = (): void => {
    this.callbacks.onActivity(0);
    this.setState('unavailable');
    this.callbacks.onError({ code: 'microphone-ended', message: 'The microphone device ended unexpectedly.' });
  };

  constructor(
    private readonly callbacks: MicrophoneCaptureCallbacks,
    private readonly targetSampleRate: 16000 | 24000 = 16000
  ) {}

  get stateStream(): MediaStream | null {
    return this.stream && this.hasLiveAudioTrack() ? this.stream : null;
  }

  get isMuted(): boolean {
    return this.desiredMuted;
  }

  async start(): Promise<MediaStream> {
    if (this.stream && this.hasLiveAudioTrack()) return this.stream;
    if (this.stopped) throw new Error('Microphone capture has been stopped');
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      if (this.stream) {
        // A device-ended MediaStream remains object-non-null. Reusing it would make the
        // visible "Retry microphone" path loop forever, so dead hardware is torn down first.
        if (this.hasLiveAudioTrack()) return this.stream;
        await this.releaseCaptureForRetry();
      }
      if (this.stopped) throw new Error('Microphone capture has been stopped');
      this.setState('acquiring');
      return this.acquire();
    })();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async acquire(): Promise<MediaStream> {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Media devices unavailable', 'NotFoundError');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });

      if (this.stopped) {
        for (const track of stream.getTracks()) track.stop();
        throw new Error('Microphone capture was stopped while acquiring');
      }

      this.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.enabled = !this.desiredMuted;
        track.addEventListener('ended', this.trackEndedListener);
      }

      const audioContext = new AudioContext({ latencyHint: 'interactive' });
      this.audioContext = audioContext;
      if (audioContext.state === 'suspended') await audioContext.resume();
      await audioContext.audioWorklet.addModule(workletUrl);

      const source = audioContext.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(audioContext, 'arbio-station-pcm-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1]
      });
      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0;

      this.encoder = new PcmFrameEncoder(audioContext.sampleRate, this.targetSampleRate, 80);
      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.handleWorkletBuffer(event.data);

      source.connect(worklet);
      worklet.connect(silentGain);
      // The processor does not pass microphone samples to its output. The zero-gain
      // destination pull is required by some browsers and is not an audible monitor path.
      silentGain.connect(audioContext.destination);

      this.sourceNode = source;
      this.workletNode = worklet;
      this.silentGain = silentGain;
      this.setState(this.desiredMuted ? 'muted' : 'capturing');
      return stream;
    } catch (error) {
      const context = this.detachCaptureHardware();
      await this.closeAudioContext(context);
      const state = errorState(error);
      this.setState(state);
      this.callbacks.onError(safeError(error));
      throw error;
    }
  }

  private handleWorkletBuffer(buffer: ArrayBuffer): void {
    if (this.stopped || !this.encoder) return;
    const samples = new Float32Array(buffer);
    const activity = measureAudioActivity(samples);
    this.callbacks.onActivity(this.desiredMuted ? 0 : activity);
    if (this.desiredMuted) return;

    const frames = this.encoder.push(samples);
    for (const pcm of frames) {
      this.sequence += 1;
      this.callbacks.onFrame({
        pcm,
        sampleRate: this.targetSampleRate,
        sequence: this.sequence,
        capturedAtMs: performance.now()
      });
    }
  }

  setMuted(muted: boolean): void {
    this.desiredMuted = muted;
    const live = this.stream !== null && this.hasLiveAudioTrack();
    if (this.stream && live) {
      for (const track of this.stream.getAudioTracks()) track.enabled = !muted;
    }
    if (live && !this.stopped) this.setState(muted ? 'muted' : 'capturing');
    if (muted) this.callbacks.onActivity(0);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const context = this.detachCaptureHardware();
    await this.closeAudioContext(context);
    this.callbacks.onActivity(0);
    this.setState('stopped');
  }

  private hasLiveAudioTrack(): boolean {
    return this.stream?.getAudioTracks().some((track) => track.readyState === 'live') ?? false;
  }

  /** Recoverable teardown after device loss; unlike stop(), capture may be acquired again. */
  private async releaseCaptureForRetry(): Promise<void> {
    const context = this.detachCaptureHardware();
    await this.closeAudioContext(context);
    this.callbacks.onActivity(0);
  }

  /** Synchronously detaches nodes/tracks so concurrent stop/retry paths cannot double-own them. */
  private detachCaptureHardware(): AudioContext | null {
    this.cleanupGraphOnly();
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.removeEventListener('ended', this.trackEndedListener);
        track.stop();
      }
    }
    this.stream = null;
    const context = this.audioContext;
    this.audioContext = null;
    return context;
  }

  private async closeAudioContext(context: AudioContext | null): Promise<void> {
    if (!context || context.state === 'closed') return;
    try {
      await context.close();
    } catch {
      // Cleanup is idempotent; a browser close race must not keep devices or callers stuck.
    }
  }

  private cleanupGraphOnly(): void {
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }
    this.encoder = null;
  }

  private setState(state: MicrophoneState): void {
    this.callbacks.onState(state);
  }
}
