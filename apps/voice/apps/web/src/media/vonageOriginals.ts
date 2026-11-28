import type { RoomCredentials } from '@arbio-station/voice-contracts';
import type { PeerState } from '../lib/sessionReducer';

export interface VonageOriginalsCallbacks {
  onState: (state: PeerState) => void;
  onError: (error: { code: string; message: string }) => void;
}

interface VonageSubscriber {
  subscribeToAudio(value: boolean): unknown;
}

interface VonagePublisher {
  destroy(): unknown;
  publishAudio?(value: boolean): unknown;
}

interface VonageStream {
  connection?: { connectionId?: string };
}

interface VonageStreamEvent {
  stream: VonageStream;
}

interface VonageSession {
  connection?: { connectionId?: string };
  on(eventName: 'streamCreated' | 'streamDestroyed' | 'sessionDisconnected', handler: (event: VonageStreamEvent) => void): unknown;
  connect: { promise(token: string): Promise<unknown> };
  publish: { promise(publisher: VonagePublisher): Promise<unknown> };
  subscribe(stream: VonageStream, target: HTMLElement, properties: { subscribeToAudio: boolean; subscribeToVideo: boolean; insertMode: 'append' }): VonageSubscriber;
  unsubscribe(subscriber: VonageSubscriber): void;
  unpublish(publisher: VonagePublisher): void;
  disconnect(): Promise<void> | void;
}

interface OpenTokLike {
  initSession(applicationId: string, sessionId: string): VonageSession;
  initPublisher(target: HTMLElement, properties: {
    audioSource: MediaStreamTrack;
    videoSource: null;
    publishAudio: boolean;
    publishVideo: boolean;
    insertMode: 'append';
    disableAudioInputDeviceManagement: boolean;
  }): VonagePublisher;
}

interface VonageResources {
  session: VonageSession | null;
  publisher: VonagePublisher | null;
  subscriber: VonageSubscriber | null;
  container: HTMLElement | null;
  publicationTrack: MediaStreamTrack | null;
  cleaned: boolean;
}

export interface VonageOriginalsDeps {
  loadOpenTok?: () => Promise<unknown>;
  cloneAudioTrack?: (track: MediaStreamTrack) => MediaStreamTrack;
}

function resolveOpenTok(moduleValue: unknown): OpenTokLike | null {
  const candidate = typeof moduleValue === 'object' && moduleValue !== null && 'default' in moduleValue
    ? ((moduleValue as { default?: unknown }).default ?? moduleValue)
    : moduleValue;
  if (typeof candidate !== 'object' || candidate === null) return null;
  const shape = candidate as { initSession?: unknown; initPublisher?: unknown };
  if (typeof shape.initSession !== 'function' || typeof shape.initPublisher !== 'function') return null;
  return candidate as OpenTokLike;
}

/**
 * Audio-only Vonage original-room adapter. This is only a room transport for
 * guest/human originals; provider PCM still uses the authenticated application WS.
 * The large OpenTok bundle is loaded only when a session actually selects Vonage.
 *
 * OpenTok takes ownership of the supplied publication track and may stop it in
 * publisher.destroy(). We therefore publish a dedicated clone and explicitly
 * propagate mute to that clone; Arbio Station/STT keeps owning the original microphone.
 */
export class VonageOriginals {
  private resources: VonageResources | null = null;
  private stopped = true;
  private starting = false;
  private generation = 0;
  private audibleDesired = false;
  private muted = false;
  private readonly loadOpenTok: () => Promise<unknown>;
  private readonly cloneAudioTrack: (track: MediaStreamTrack) => MediaStreamTrack;

  constructor(
    private readonly callbacks: VonageOriginalsCallbacks,
    deps: VonageOriginalsDeps = {}
  ) {
    this.loadOpenTok = deps.loadOpenTok ?? (() => import('@opentok/client'));
    this.cloneAudioTrack = deps.cloneAudioTrack ?? ((track) => track.clone());
  }

  async start(credentials: RoomCredentials, microphoneStream: MediaStream): Promise<void> {
    if (this.resources || this.starting) return;
    if (!credentials.applicationId || !credentials.sessionId || !credentials.token) {
      this.callbacks.onError({ code: 'vonage-credentials-missing', message: 'Vonage room credentials are incomplete.' });
      this.callbacks.onState('failed');
      return;
    }
    const sourceAudioTrack = microphoneStream.getAudioTracks()[0];
    if (!sourceAudioTrack) {
      this.callbacks.onError({ code: 'vonage-no-audio-track', message: 'No microphone track is available for the original-audio room.' });
      this.callbacks.onState('failed');
      return;
    }

    this.stopped = false;
    this.starting = true;
    this.generation += 1;
    const generation = this.generation;
    this.callbacks.onState('connecting');

    const container = document.createElement('div');
    container.className = 'arbio-station-media-hidden';
    container.setAttribute('aria-hidden', 'true');
    document.body.appendChild(container);

    let publicationTrack: MediaStreamTrack | null = null;
    try {
      publicationTrack = this.cloneAudioTrack(sourceAudioTrack);
      publicationTrack.enabled = sourceAudioTrack.enabled && !this.muted;
    } catch {
      publicationTrack = null;
    }

    const resources: VonageResources = {
      session: null,
      publisher: null,
      subscriber: null,
      container,
      publicationTrack,
      cleaned: false
    };
    this.resources = resources;

    const current = (): boolean => !this.stopped && this.generation === generation && this.resources === resources;

    try {
      if (!publicationTrack) throw new Error('microphone track clone unavailable');

      const moduleValue: unknown = await this.loadOpenTok();
      if (!current()) {
        await this.cleanupResources(resources);
        return;
      }
      const ot = resolveOpenTok(moduleValue);
      if (!ot) throw new Error('OpenTok unavailable');

      const session = ot.initSession(credentials.applicationId, credentials.sessionId);
      resources.session = session;

      session.on('streamCreated', (event) => {
        if (this.stopped || this.resources !== resources || resources.subscriber || !resources.container) return;
        if (session.connection?.connectionId && event.stream.connection?.connectionId === session.connection.connectionId) return;
        resources.subscriber = session.subscribe(event.stream, resources.container, {
          subscribeToAudio: this.audibleDesired,
          subscribeToVideo: false,
          insertMode: 'append'
        });
      });

      session.on('streamDestroyed', () => {
        resources.subscriber = null;
        if (!this.stopped && this.resources === resources) this.callbacks.onState('degraded');
      });

      session.on('sessionDisconnected', () => {
        if (!this.stopped && this.resources === resources) this.callbacks.onState('degraded');
      });

      const publisher = ot.initPublisher(container, {
        audioSource: publicationTrack,
        videoSource: null,
        publishAudio: publicationTrack.enabled,
        publishVideo: false,
        insertMode: 'append',
        disableAudioInputDeviceManagement: true
      });
      resources.publisher = publisher;

      await session.connect.promise(credentials.token);
      if (!current()) {
        await this.cleanupResources(resources);
        return;
      }

      await session.publish.promise(publisher);
      if (!current()) {
        await this.cleanupResources(resources);
        return;
      }

      this.callbacks.onState('connected');
    } catch {
      if (current()) {
        this.callbacks.onError({ code: 'vonage-connect-failed', message: 'Could not connect the Vonage original-audio room.' });
        this.callbacks.onState('failed');
      }
      await this.cleanupResources(resources);
    } finally {
      if (this.resources === resources && resources.cleaned) this.resources = null;
      this.starting = false;
    }
  }

  setOriginalAudible(audible: boolean): void {
    this.audibleDesired = audible;
    const subscriber = this.resources?.subscriber;
    if (!subscriber) return;
    try {
      subscriber.subscribeToAudio(audible);
    } catch {
      this.callbacks.onError({ code: 'vonage-audio-control-failed', message: 'Original-audio playback control failed.' });
    }
  }

  /** Propagates capture mute to the cloned publication track and room publisher. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    const resources = this.resources;
    if (resources?.publicationTrack) resources.publicationTrack.enabled = !muted;
    try {
      resources?.publisher?.publishAudio?.(!muted);
    } catch {
      this.callbacks.onError({ code: 'vonage-mute-failed', message: 'Original-audio room mute control failed.' });
    }
  }

  async stop(): Promise<void> {
    if (this.stopped && !this.resources && !this.starting) return;
    this.stopped = true;
    this.generation += 1;
    const resources = this.resources;
    this.resources = null;
    if (resources) await this.cleanupResources(resources);
    this.callbacks.onState('closed');
  }

  /** Idempotent even when stop() and a late async startup cleanup race each other. */
  private async cleanupResources(resources: VonageResources): Promise<void> {
    if (resources.cleaned) return;
    resources.cleaned = true;

    const session = resources.session;
    const publisher = resources.publisher;
    const subscriber = resources.subscriber;
    const publicationTrack = resources.publicationTrack;
    const container = resources.container;
    resources.session = null;
    resources.publisher = null;
    resources.subscriber = null;
    resources.publicationTrack = null;
    resources.container = null;

    try {
      if (session && subscriber) session.unsubscribe(subscriber);
    } catch {
      // Idempotent teardown continues after a subscriber race.
    }
    try {
      if (session && publisher) session.unpublish(publisher);
    } catch {
      // Idempotent teardown continues after an unpublish race.
    }
    try {
      if (publisher) publisher.destroy();
    } catch {
      // The dedicated clone is still stopped below even if SDK cleanup failed.
    }
    try {
      if (session) await session.disconnect();
    } catch {
      // Disconnect can already be complete after a network failure.
    }
    try {
      publicationTrack?.stop();
    } catch {
      // Stopping an already-ended clone is best-effort; the source microphone is never stopped here.
    }
    container?.remove();
  }
}
