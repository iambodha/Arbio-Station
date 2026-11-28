# Graph Report - Arbio-Station  (2026-11-28)

## Corpus Check
- 143 files · ~135,943 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 3 file(s) not represented in the graph (top: .example 1, (none) 1, .css 1)

## Summary
- 1583 nodes · 4355 edges · 61 communities (48 shown, 13 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 183 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Core Session Runtime
- Server HTTP & Socket API
- Session Audio Recorder
- Prompts & Voice Audition
- Browser Mic Capture & PCM
- Web UI Components
- Context Domain Model
- Voice Provider & Context Tool
- Web Playback & Diagnostics Tests
- Server Config & Tests
- Web App Shell & Auth
- Web Protocol & API Client
- Case Contracts
- Gradium STT Transport
- Views & Transcript Export
- Provider Audio Streaming
- Persistence & Smoke Harness
- Playback Controller
- Local Guidance Engine
- Context Repository Store
- Provider Module Tests
- Core Ports & Fakes
- Web Socket Client
- Guidance Gating
- Role Routing & Permissions
- PDF Extraction
- Session Controller
- Provider Health & Sanitizing
- Gemini Supervisor
- Server Provider Wiring
- TypeScript Config
- Session Reducer & Errors
- Dev Dependencies
- npm Scripts
- Runtime Dependencies
- Tavily Web Search Adapter
- Playback Test Fakes
- Context Repository Tests
- JSON File Persistence
- Core Voice Context Tests
- Session Records Schema
- Package Manifest
- Local Peer Test Fakes
- Vonage Originals Player
- Qontext Adapter
- OpenTok Integration
- Bounded Audio Queue
- Repository Search Scoring
- Provider WebSocket Fakes
- Local Peer Signaling
- Local Original Peer
- Vonage Originals Tests
- Gradium WebSocket Fakes
- Vonage Session Shape
- Vite Build Config
- Voice Lifecycle Integration
- PCM Capture Worklet
- OpenTok Package
- Express Types
- pnpm Workspace

## God Nodes (most connected - your core abstractions)
1. `SessionRuntime` - 73 edges
2. `SessionStore` - 46 edges
3. `Role` - 41 edges
4. `vitest` - 40 edges
5. `SessionController` - 40 edges
6. `SocketHub` - 38 edges
7. `useSessionController()` - 37 edges
8. `PlaybackController` - 33 edges
9. `connectVoice()` - 31 edges
10. `ContextRepositoryError` - 28 edges

## Surprising Connections (you probably didn't know these)
- `AppOptions` --references--> `SessionController`  [EXTRACTED]
  apps/server/src/app.ts → packages/core/src/controller.ts
- `Authed` --references--> `Role`  [EXTRACTED]
  apps/server/src/app.ts → packages/contracts/src/index.ts
- `Client` --references--> `Role`  [EXTRACTED]
  apps/server/src/socket.ts → packages/contracts/src/index.ts
- `start()` --calls--> `SessionController`  [EXTRACTED]
  apps/server/src/app.test.ts → packages/core/src/controller.ts
- `Client` --references--> `ServerEvent`  [EXTRACTED]
  apps/server/src/app.test.ts → packages/contracts/src/index.ts

## Import Cycles
- None detected.

## Communities (61 total, 13 thin omitted)

### Community 0 - "Core Session Runtime"
Cohesion: 0.06
Nodes (17): SessionAccess, VoiceContextResult, randomId(), setup(), EventActor, ParticipantRecord, TranscriptRecord, contextResult() (+9 more)

### Community 1 - "Server HTTP & Socket API"
Cohesion: 0.05
Nodes (45): AppOptions, approveBodySchema, ArbioStationServer, Authed, CONTEXT_ERRORS, contextFailure(), createArbioStationServer(), authorize() (+37 more)

### Community 2 - "Session Audio Recorder"
Cohesion: 0.06
Nodes (15): ARBIO_STATION_OUT_SAMPLE_RATE, Entry, FileOptions, guard(), GUEST_MIC_SAMPLE_RATE, JsonlWriter, QueuedFile, RecordedSessions (+7 more)

### Community 3 - "Prompts & Voice Audition"
Cohesion: 0.06
Nodes (54): INTERPRETER_SYSTEM_PROMPT, HOUSE_INFORMATION_OVERLAY, PUBLIC_WEB_LOOKUP_OVERLAY, QUIET_HUMAN_CONVERSATION_OVERLAY, SUPERVISOR_SYSTEM_PROMPT, HOUSE_INFORMATION_OVERLAY_VERSION, INTERPRETER_SYSTEM_PROMPT_VERSION, PROMPT_PACKAGE_VERSION (+46 more)

### Community 4 - "Browser Mic Capture & PCM"
Cohesion: 0.06
Nodes (19): MicrophoneState, CapturedPcmFrame, errorState(), MicrophoneCapture, MicrophoneCaptureCallbacks, safeError(), FakeAudioContext, FakeMediaStream (+11 more)

### Community 5 - "Web UI Components"
Cohesion: 0.10
Nodes (39): CaptionList(), deliveryLabel(), formatTime(), ConnectionStatus(), connectionText(), microphoneText(), disclosureSummary(), DocumentsPanel() (+31 more)

### Community 6 - "Context Domain Model"
Cohesion: 0.06
Nodes (47): QontextIntegrationStatus, Disclosure, DisclosureClassification, disclosureClassificationSchema, disclosureSchema, documentDisclosureSchema, documentTitleSchema, FixtureDocument (+39 more)

### Community 7 - "Voice Provider & Context Tool"
Cohesion: 0.06
Nodes (39): VoiceContextRequest, parsePcmSampleRateFromMimeType(), buildGuidanceSignature(), cleanBoundedText(), connectVoice(), DEFAULT_GEMINI_VOICE_NAME, defaultConnectLiveSession(), extractInteractionStatus() (+31 more)

### Community 8 - "Web Playback & Diagnostics Tests"
Cohesion: 0.07
Nodes (26): snapshot, documentPayload, markPlaybackTransportLoss(), AudioEvent, generatedOutputItemIds(), PostStopAdmission, PostStopSuppression, Recipient (+18 more)

### Community 9 - "Server Config & Tests"
Cohesion: 0.09
Nodes (28): Client, connect(), freePort(), running, capabilitiesFrom(), ConfigError, GRADIUM_S2S_MODEL, HUMAN_INTERPRETATION (+20 more)

### Community 10 - "Web App Shell & Auth"
Cohesion: 0.10
Nodes (35): index.html (Arbio Station voice session shell), App(), CreateSessionScreen(), InvalidAccessScreen(), roleTitle(), SessionApp(), sessionLoadingCopy(), NewSessionControl() (+27 more)

### Community 11 - "Web Protocol & API Client"
Cohesion: 0.07
Nodes (38): healthClass(), OperatorDiagnostics(), ApiError, apiRequest(), ApiRequestOptions, downloadTranscriptExport(), endSessionHttp(), fetchDocuments() (+30 more)

### Community 12 - "Case Contracts"
Cohesion: 0.05
Nodes (41): actionRiskSchema, actionStatusSchema, actionTypeSchema, CaseCategory, caseCategorySchema, caseChannelSchema, caseFactSchema, casePhotoSchema (+33 more)

### Community 13 - "Gradium STT Transport"
Cohesion: 0.08
Nodes (27): GRADIUM_OUTPUT_PCM_FORMAT, makeFrame24k80ms(), makePcm16(), appendSegmentToken(), connectTranscription(), abortFatalTransport(), detachAndCloseSocket(), drainQueuedAudio() (+19 more)

### Community 14 - "Views & Transcript Export"
Cohesion: 0.14
Nodes (23): CaptionRow, CoverageGap, TranscriptItem, buildExport(), SessionExport, LIMITS, JsonPersistenceOptions, SessionEvent (+15 more)

### Community 15 - "Provider Audio Streaming"
Cohesion: 0.13
Nodes (24): AudioStreamTracker, AudioStreamTrackerOptions, base64ToPcm(), BoundedQueueOptions, chunkPcmBytes(), FrameValidationResult, GRADIUM_80MS_FRAME_BYTES_24K, GRADIUM_INPUT_SAMPLE_RATE (+16 more)

### Community 16 - "Persistence & Smoke Harness"
Cohesion: 0.13
Nodes (19): start(), MemoryPersistence, GUEST_REPLY, OutboundAudio, frame(), setup(), createFakeContext(), createFakeProviders() (+11 more)

### Community 17 - "Playback Controller"
Cohesion: 0.19
Nodes (3): cancellationDelivery(), PlaybackController, controllerWithAcknowledgements()

### Community 18 - "Local Guidance Engine"
Cohesion: 0.14
Nodes (28): baseUncertainties(), buildLocalGuidance(), containsPromptInjection(), contentTokens(), detectTopics(), explicitExclusionTopics(), findSourceConflict(), hasAny() (+20 more)

### Community 19 - "Context Repository Store"
Cohesion: 0.12
Nodes (15): approvedDisclosure(), assertSafeStorePath(), clone(), documentDisclosureFlags(), firstLocalized(), fixtureDocumentToRecord(), isNodeNotFound(), loadFixtureRecords() (+7 more)

### Community 20 - "Provider Module Tests"
Cohesion: 0.09
Nodes (17): DUMMY_PEM_PRIVATE_KEY, makeAudioFrame(), makePcm16(), TranscriptionAdapterDeps, GRADIUM_TARGET_VOICES, TranslationAdapterDeps, TranslationOptions, CONTEXT_LOOKUP_TOOL_NAME (+9 more)

### Community 21 - "Core Ports & Fakes"
Cohesion: 0.15
Nodes (18): Fakes, AudioInput, SourceReference, SupervisorInput, SupervisorResult, ControllerOptions, GuidanceRequest, answer (+10 more)

### Community 22 - "Web Socket Client"
Cohesion: 0.14
Nodes (8): encodeClientCommand(), ConnectionState, ArbioStationSocketClient, SocketClientCallbacks, SocketClientOptions, FakeWebSocket, ClientCommand, ServerEvent

### Community 23 - "Guidance Gating"
Cohesion: 0.12
Nodes (22): Guidance, ScreenCard, boundedId, discarded(), GateDecision, gateGuidance(), GUIDANCE_NEWER_SPEECH, oneLine() (+14 more)

### Community 24 - "Role Routing & Permissions"
Cohesion: 0.19
Nodes (19): resolvePostStopSuppression(), canControlMode(), canExportTranscript(), canUseMicrophone(), canViewDocuments(), canViewPrivateGuidance(), isSignalPermitted(), oppositeConversationRole() (+11 more)

### Community 25 - "PDF Extraction"
Cohesion: 0.13
Nodes (17): ContextRepositoryError, MAX_EXCERPT_CHARS, MAX_EXTRACTED_TEXT_CHARS, MAX_PDF_PAGES, assertPdfShape(), classifyPage(), ExtractedPdfPage, extractPdfText() (+9 more)

### Community 26 - "Session Controller"
Cohesion: 0.16
Nodes (5): ProviderHealth, SessionController, joined(), SessionError, joinedGuest()

### Community 27 - "Provider Health & Sanitizing"
Cohesion: 0.21
Nodes (18): getProviderHealth(), validateGradiumConfig(), collectKnownSecrets(), escapeRegExp(), GradiumEndpoints, isDisallowedHost(), nonEmpty(), normalizePemPrivateKey() (+10 more)

### Community 28 - "Gemini Supervisor"
Cohesion: 0.15
Nodes (20): buildSupervisorPromptPayload(), defaultGenerateContent(), extractNonThoughtText(), GenerateContentPartLike, GenerateContentResponseLike, rawScreenCardSchema, rawSupervisorOutputSchema, stripJsonCodeFences() (+12 more)

### Community 29 - "Server Provider Wiring"
Cohesion: 0.18
Nodes (7): ProvidersModule, Language, ProviderCallbacks, ProviderConfig, TranscriptionConnection, TranslationConnection, TranslationProviderConfig

### Community 30 - "TypeScript Config"
Cohesion: 0.09
Nodes (21): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+13 more)

### Community 31 - "Session Reducer & Errors"
Cohesion: 0.15
Nodes (14): errorMessageForRole(), isExpectedTransitionalAudioRejection(), TRANSITIONAL_AUDIO_REJECTIONS, participantLabel(), buildCaptionRows(), captionKindLabel(), ClientAction, ClientError (+6 more)

### Community 32 - "Dev Dependencies"
Cohesion: 0.11
Nodes (18): devDependencies, concurrently@^10.0.7, esbuild@^0.28.2, @types/multer@^2.3.0, @types/node@^26.6.11, @types/react@^19.3.3, @types/react-dom@^19.3.0, typescript@^7.0.2 (+10 more)

### Community 33 - "npm Scripts"
Cohesion: 0.12
Nodes (17): scripts, access:check, build, dev, dev:server, dev:web, preview, preview:build (+9 more)

### Community 34 - "Runtime Dependencies"
Cohesion: 0.12
Nodes (16): dependencies, @google/genai@^3.6.1, helmet@^8.3.0, lucide-react@^1.82.0, multer@^2.5.0, pdfjs-dist@^6.5.438, react@^19.3.1, react-dom@^19.3.1 (+8 more)

### Community 35 - "Tavily Web Search Adapter"
Cohesion: 0.21
Nodes (15): assertPublicQuery(), cleanLabel(), configSchema, FetchLike, ipv4IsPrivateOrLocal(), readLimitedText(), safeResultUrl(), searchPublicWeb() (+7 more)

### Community 36 - "Playback Test Fakes"
Cohesion: 0.13
Nodes (3): FakeBuffer, FakePlaybackAudioContext, FakeSource

### Community 37 - "Context Repository Tests"
Cohesion: 0.17
Nodes (9): MAX_PDF_BYTES, MAX_STORE_SERIALIZED_BYTES, createLocalContextRepository(), emptySession(), guidanceFor(), contentStream(), createSyntheticPdf(), escapePdfText() (+1 more)

### Community 38 - "JSON File Persistence"
Cohesion: 0.21
Nodes (4): JsonFilePersistence, SessionPersistence, SessionRecord, StoreOptions

### Community 39 - "Core Voice Context Tests"
Cohesion: 0.18
Nodes (13): CONTEXT_LOOKUP, CONTEXT_MESSAGES, ask(), blankets, deferred(), otherUnit, pendingLookup(), privateNote (+5 more)

### Community 40 - "Session Records Schema"
Cohesion: 0.14
Nodes (13): languageSchema, Participant, roleSchema, eventSchema, gapSchema, guidanceSchema, hex, id (+5 more)

### Community 41 - "Package Manifest"
Cohesion: 0.15
Nodes (12): @playwright/test@^1.65.1, tsx@^4.23.15, @types/ws@^8.18.2, engines, node, name, packageManager, private (+4 more)

### Community 42 - "Local Peer Test Fakes"
Cohesion: 0.18
Nodes (3): FakePeerConnection, FakePeerSender, FakePeerTrack

### Community 43 - "Vonage Originals Player"
Cohesion: 0.20
Nodes (4): resolveOpenTok(), VonageOriginals, VonagePublisher, VonageSubscriber

### Community 44 - "Qontext Adapter"
Cohesion: 0.25
Nodes (7): assertQontextUnsupported(), getQontextIntegrationStatus(), inspectUrl(), QontextAdapterConfig, searchQontext(), ContextErrorCode, isContextRepositoryError()

### Community 45 - "OpenTok Integration"
Cohesion: 0.20
Nodes (5): OpenTokLike, VonageOriginalsDeps, VonageResources, VonageStream, VonageStreamEvent

### Community 47 - "Repository Search Scoring"
Cohesion: 0.28
Nodes (8): chooseExcerptText(), localizedValues(), meaningfulSearchTokens(), scoreSection(), searchableTextVariants(), sortSearchCandidates(), sourceReferenceId(), uniqueStrings()

### Community 49 - "Local Peer Signaling"
Cohesion: 0.29
Nodes (7): PeerState, LocalOriginalPeerCallbacks, PeerSignal, peerSignalSchema, rtcCandidateSchema, rtcDescriptionSchema, VonageOriginalsCallbacks

## Knowledge Gaps
- **1 isolated node(s):** `index.html (Arbio Station voice session shell)`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 449 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **13 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `zod` connect `Tavily Web Search Adapter` to `Server HTTP & Socket API`, `Runtime Dependencies`, `Prompts & Voice Audition`, `Context Domain Model`, `Core Voice Context Tests`, `Web Playback & Diagnostics Tests`, `Package Manifest`, `Session Records Schema`, `Web Protocol & API Client`, `Case Contracts`, `Voice Provider & Context Tool`, `Local Peer Signaling`, `Local Guidance Engine`, `Guidance Gating`, `Gemini Supervisor`?**
  _High betweenness centrality (0.091) - this node is a cross-community bridge._
- **What connects `index.html (Arbio Station voice session shell)` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Core Session Runtime` be split into smaller, more focused modules?**
  _Cohesion score 0.05953433539640436 - nodes in this community are weakly interconnected._
- **Why does `vitest` connect `Web Playback & Diagnostics Tests` to `Server HTTP & Socket API`, `Session Audio Recorder`, `Prompts & Voice Audition`, `Browser Mic Capture & PCM`, `Web UI Components`, `Context Domain Model`, `Voice Provider & Context Tool`, `Server Config & Tests`, `Web App Shell & Auth`, `Web Protocol & API Client`, `Case Contracts`, `Gradium STT Transport`, `Views & Transcript Export`, `Persistence & Smoke Harness`, `Provider Module Tests`, `Core Ports & Fakes`, `Web Socket Client`, `Role Routing & Permissions`, `Session Reducer & Errors`, `Dev Dependencies`, `Context Repository Tests`, `Core Voice Context Tests`, `Package Manifest`, `Local Peer Test Fakes`, `Qontext Adapter`, `Vonage Originals Tests`, `Local Guidance Tests`?**
  _High betweenness centrality (0.087) - this node is a cross-community bridge._
- **Should `Server HTTP & Socket API` be split into smaller, more focused modules?**
  _Cohesion score 0.05274725274725275 - nodes in this community are weakly interconnected._
- **Why does `SessionRuntime` connect `Core Session Runtime` to `Session Audio Recorder`, `Views & Transcript Export`, `Core Ports & Fakes`, `Guidance Gating`, `Session Controller`?**
  _High betweenness centrality (0.042) - this node is a cross-community bridge._
- **Should `Session Audio Recorder` be split into smaller, more focused modules?**
  _Cohesion score 0.055533199195171024 - nodes in this community are weakly interconnected._