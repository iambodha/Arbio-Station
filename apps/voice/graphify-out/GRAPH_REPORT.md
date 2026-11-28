# Graph Report - voice-v2t  (2026-11-28)

## Corpus Check
- 202 files · ~294,026 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: .example 1, (none) 1)

## Summary
- 2656 nodes · 7623 edges · 101 communities (88 shown, 13 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 265 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `c42ed991`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Core Session Runtime
- SocketHub
- config.ts
- voice-audition.ts
- MicrophoneCapture
- Web UI Components
- Context Domain Model
- Voice Provider & Context Tool
- playback.ts
- ServerEvent
- Web App Shell & Auth
- Web Protocol & API Client
- Case Contracts
- translation.ts
- transcription.ts
- system-one.ts
- Persistence & Smoke Harness
- Playback Controller
- Local Guidance Engine
- Context Repository Store
- Provider Module Tests
- providers/src/index.ts
- Web Socket Client
- runtime.ts
- useSessionController.ts
- PDF Extraction
- SessionStore
- providers/src/index.ts
- connectTranslation
- wiring.ts
- TypeScript Config
- Session Reducer & Errors
- Dev Dependencies
- npm Scripts
- Runtime Dependencies
- Tavily Web Search Adapter
- Playback Test Fakes
- SourceReference
- records.ts
- Core Voice Context Tests
- contracts/src/index.ts
- @playwright/test
- localPeer.ts
- vonageOriginals.ts
- Qontext Adapter
- DocumentsPanel.tsx
- triage/src/index.ts
- repository.ts
- WebSocketLike
- arbio-ops/src/index.ts
- mcp-server/src/index.ts
- service.ts
- prompts/src/index.ts
- arbio-ops/src/store.ts
- Vite Build Config
- v2t.ts
- WorkflowTraceCanvas.tsx
- PCM Capture Worklet
- Example situations
- TicketsPanel.tsx
- pnpm Workspace
- TicketStore
- tickets.test.ts
- mcp-live.test.ts
- live-handlers.ts
- app.ts
- SessionCreationForm.tsx
- proactive.ts
- recorder.ts
- openjev-server.py
- v2t.ts
- extractor.ts
- TicketError
- roster.ts
- microphoneCapture.test.ts
- loader.ts
- policy.ts
- TicketService
- ticketsUi.test.ts
- replay.ts
- pcm.ts
- conflicts.ts
- How we work today
- tickets/src/index.ts
- mcp.test.ts
- GuestTicketStatusView
- server.ts
- Language
- Voice — Tasks
- ArbioOpsStore
- SessionRecording
- QueuedFile
- auditionGeminiVoice
- ParentTicket
- ProviderPort
- BoundedQueue
- paths
- VonageSession
- FakeWebSocket
- @opentok/client

## God Nodes (most connected - your core abstractions)
1. `SessionRuntime` - 82 edges
2. `vitest` - 48 edges
3. `SessionStore` - 46 edges
4. `SessionController` - 43 edges
5. `useSessionController()` - 42 edges
6. `SocketHub` - 41 edges
7. `Role` - 41 edges
8. `ParentTicket` - 36 edges
9. `connectVoice()` - 36 edges
10. `createV2TOrchestrator()` - 34 edges

## Surprising Connections (you probably didn't know these)
- `Authed` --references--> `Role`  [EXTRACTED]
  apps/server/src/app.ts → packages/contracts/src/index.ts
- `Client` --references--> `Role`  [EXTRACTED]
  apps/server/src/socket.ts → packages/contracts/src/index.ts
- `ProposedActionItemProps` --references--> `ProposedAction`  [EXTRACTED]
  apps/web/src/components/TicketsPanel.tsx → packages/contracts/src/cases.ts
- `CaptionRow` --references--> `TranscriptItem`  [EXTRACTED]
  apps/web/src/lib/sessionReducer.ts → packages/contracts/src/index.ts
- `CreateLiveArbioMcpHandlersOptions` --references--> `ArbioOpsStore`  [EXTRACTED]
  apps/mcp-server/src/live-handlers.ts → packages/arbio-ops/src/store.ts

## Import Cycles
- None detected.

## Communities (101 total, 13 thin omitted)

### Community 0 - "Core Session Runtime"
Cohesion: 0.07
Nodes (13): VoiceConnection, ContextLookup, contextQuerySchema, contextResult(), oneLine(), other(), PendingVoiceToolCall, RuntimeSink (+5 more)

### Community 1 - "SocketHub"
Cohesion: 0.15
Nodes (3): budgetMs(), SocketHub, wireBytes()

### Community 2 - "config.ts"
Cohesion: 0.17
Nodes (26): ConfigError, httpUrlOf(), HUMAN_INTERPRETATION, isBlockedOutboundHost(), isExtendedThinkingModel(), LIVE_API_VERSIONS, liveApiVersion(), loadServerConfig() (+18 more)

### Community 3 - "voice-audition.ts"
Cohesion: 0.09
Nodes (27): args, AuditionTurn, CliArgs, envName(), envNameSchema, escapeHtml(), failUsage(), geminiApiVersion (+19 more)

### Community 5 - "Web UI Components"
Cohesion: 0.13
Nodes (32): CaptionList(), deliveryLabel(), formatTime(), ConnectionStatus(), connectionText(), microphoneText(), ExportTranscriptButton(), GuestDevicePreview() (+24 more)

### Community 6 - "Context Domain Model"
Cohesion: 0.07
Nodes (37): FetchLike, ContextErrorCode, isContextRepositoryError(), Disclosure, DisclosureClassification, disclosureClassificationSchema, disclosureSchema, documentDisclosureSchema (+29 more)

### Community 7 - "Voice Provider & Context Tool"
Cohesion: 0.05
Nodes (53): VoiceContextRequest, parsePcmSampleRateFromMimeType(), buildExtendedToolDeclarations(), buildGuidanceSignature(), captureCaseUpdateArgsSchema, cleanBoundedText(), connectVoice(), CONTEXT_LOOKUP_TOOL_NAME (+45 more)

### Community 8 - "playback.ts"
Cohesion: 0.09
Nodes (17): documentPayload, PostStopSuppression, audioEvent(), PlaybackState, uint8ArrayToBase64(), AudioEvent, EnqueueResult, ItemPlaybackState (+9 more)

### Community 10 - "Web App Shell & Auth"
Cohesion: 0.13
Nodes (27): index.html (Arbio Station voice session shell), App(), CreateSessionScreen(), InvalidAccessScreen(), roleTitle(), SessionApp(), sessionLoadingCopy(), NewSessionControl() (+19 more)

### Community 11 - "Web Protocol & API Client"
Cohesion: 0.04
Nodes (74): ApiError, ApiRequestOptions, downloadTranscriptExport(), fetchCaseDraft(), fetchGuidance(), identityObject(), submitCaseDraft(), updateCaseDraft() (+66 more)

### Community 12 - "Case Contracts"
Cohesion: 0.06
Nodes (31): ActionRisk, actionRiskSchema, ActionStatus, actionStatusSchema, ActionType, actionTypeSchema, caseFactSchema, casePhotoSchema (+23 more)

### Community 13 - "translation.ts"
Cohesion: 0.13
Nodes (23): AudioStreamTracker, AudioStreamTrackerOptions, base64ToPcm(), BoundedQueueOptions, chunkPcmBytes(), FrameValidationResult, GRADIUM_80MS_FRAME_BYTES_24K, GRADIUM_INPUT_SAMPLE_RATE (+15 more)

### Community 14 - "transcription.ts"
Cohesion: 0.15
Nodes (20): ProviderHealth, pcmToBase64(), makeFrame24k80ms(), makePcm16(), appendSegmentToken(), connectTranscription(), abortFatalTransport(), detachAndCloseSocket() (+12 more)

### Community 15 - "system-one.ts"
Cohesion: 0.06
Nodes (57): ACCESS_PATTERNS, APPLIANCE_PATTERNS, BILLING_PATTERNS, BOOKING_PATTERNS, buildDeterministicBatch(), BUILDING_SCOPE_PATTERNS, callGeminiWithTimeout(), clamp() (+49 more)

### Community 16 - "Persistence & Smoke Harness"
Cohesion: 0.06
Nodes (43): AppOptions, ArbioStationServer, freePort(), running, start(), capabilitiesFrom(), GRADIUM_S2S_MODEL, ws@^8.23.0 (+35 more)

### Community 17 - "Playback Controller"
Cohesion: 0.19
Nodes (3): markPlaybackTransportLoss(), cancellationDelivery(), PlaybackController

### Community 18 - "Local Guidance Engine"
Cohesion: 0.15
Nodes (27): baseUncertainties(), buildLocalGuidance(), containsPromptInjection(), contentTokens(), detectTopics(), explicitExclusionTopics(), findSourceConflict(), hasAny() (+19 more)

### Community 19 - "Context Repository Store"
Cohesion: 0.11
Nodes (13): QontextIntegrationStatus, PdfIngestionReport, SourceRegistryEntry, approvedDisclosure(), ArbioStationContextRepository, assertSafeStorePath(), clone(), ContextAdapterStatuses (+5 more)

### Community 20 - "Provider Module Tests"
Cohesion: 0.13
Nodes (7): DUMMY_PEM_PRIVATE_KEY, makeAudioFrame(), makePcm16(), GRADIUM_TARGET_VOICES, DEFAULT_GEMINI_VOICE_NAME, GeminiLiveSessionLike, VoiceTimingMetric

### Community 21 - "providers/src/index.ts"
Cohesion: 0.12
Nodes (20): buildSupervisorPromptPayload(), defaultGenerateContent(), extractNonThoughtText(), GenerateContentPartLike, GenerateContentResponseLike, rawScreenCardSchema, rawSupervisorOutputSchema, stripJsonCodeFences() (+12 more)

### Community 22 - "Web Socket Client"
Cohesion: 0.14
Nodes (8): encodeClientCommand(), ConnectionState, ArbioStationSocketClient, SocketClientCallbacks, SocketClientOptions, ClientCommand, ServerEvent, WsClient

### Community 23 - "runtime.ts"
Cohesion: 0.08
Nodes (41): SessionAccess, SourceReference, constantTimeEqualHex(), createCapabilityToken(), hashToken(), isWellFormedToken(), Permission, ROLE_PERMISSIONS (+33 more)

### Community 24 - "useSessionController.ts"
Cohesion: 0.15
Nodes (26): CaseReviewCardProps, endSessionHttp(), fetchSession(), setSessionMode(), resolvePostStopSuppression(), CaseFact, CasePhoto, CaseSubmitResponse (+18 more)

### Community 25 - "PDF Extraction"
Cohesion: 0.16
Nodes (17): ContextRepositoryError, parseInput(), MAX_EXTRACTED_TEXT_CHARS, MAX_PDF_PAGES, assertPdfShape(), classifyPage(), ExtractedPdfPage, extractPdfText() (+9 more)

### Community 26 - "SessionStore"
Cohesion: 0.15
Nodes (7): randomId(), setup(), EventActor, TranscriptRecord, clip(), SessionError, SessionStore

### Community 27 - "providers/src/index.ts"
Cohesion: 0.23
Nodes (18): getProviderHealth(), validateGradiumConfig(), collectKnownSecrets(), escapeRegExp(), GradiumEndpoints, isDisallowedHost(), nonEmpty(), normalizePemPrivateKey() (+10 more)

### Community 28 - "connectTranslation"
Cohesion: 0.42
Nodes (9): callbacks(), config, errors, pause(), report(), supervisorCheck(), transcribeAndInterpret(), until() (+1 more)

### Community 29 - "wiring.ts"
Cohesion: 0.11
Nodes (12): bindContext(), ContextModule, ContextRepository, SupervisorInput, SupervisorResult, TranscriptionConnection, TranslationConnection, VoiceToolRequest (+4 more)

### Community 30 - "TypeScript Config"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 31 - "Session Reducer & Errors"
Cohesion: 0.13
Nodes (18): errorMessageForRole(), isExpectedTransitionalAudioRejection(), TRANSITIONAL_AUDIO_REJECTIONS, participantLabel(), buildCaptionRows(), captionKindLabel(), CaptionRow, ClientAction (+10 more)

### Community 32 - "Dev Dependencies"
Cohesion: 0.09
Nodes (30): devDependencies, concurrently@^10.0.7, esbuild@^0.28.2, tsx@^4.23.15, @types/express@^5.0.6, @types/multer@^2.3.0, @types/node@^26.6.11, @types/react@^19.3.3 (+22 more)

### Community 33 - "npm Scripts"
Cohesion: 0.11
Nodes (19): scripts, access:check, build, dev, dev:mcp, dev:server, dev:web, preview (+11 more)

### Community 34 - "Runtime Dependencies"
Cohesion: 0.13
Nodes (15): dependencies, @google/genai@^3.6.1, helmet@^8.3.0, lucide-react@^1.82.0, @modelcontextprotocol/sdk@^1.32.2, multer@^2.5.0, pdfjs-dist@^6.5.438, react@^19.3.1 (+7 more)

### Community 35 - "Tavily Web Search Adapter"
Cohesion: 0.23
Nodes (13): assertPublicQuery(), cleanLabel(), configSchema, ipv4IsPrivateOrLocal(), readLimitedText(), safeResultUrl(), searchPublicWeb(), searchPublicWebWithFetch() (+5 more)

### Community 36 - "Playback Test Fakes"
Cohesion: 0.13
Nodes (3): FakeBuffer, FakePlaybackAudioContext, FakeSource

### Community 37 - "SourceReference"
Cohesion: 0.12
Nodes (12): guidanceFor(), LINDENHOF_FIXTURE_FILES, sessionFor(), fixtureFileSchema, MAX_PDF_BYTES, MAX_STORE_SERIALIZED_BYTES, createLocalContextRepository(), emptySession() (+4 more)

### Community 38 - "records.ts"
Cohesion: 0.07
Nodes (29): CoverageGap, languageSchema, modeSchema, Participant, JsonFilePersistence, JsonPersistenceOptions, SessionPersistence, eventSchema (+21 more)

### Community 39 - "Core Voice Context Tests"
Cohesion: 0.16
Nodes (16): VoiceContextResult, CONTEXT_LOOKUP, CONTEXT_MESSAGES, ask(), blankets, deferred(), joinedGuest(), otherUnit (+8 more)

### Community 40 - "contracts/src/index.ts"
Cohesion: 0.09
Nodes (23): healthClass(), OperatorDiagnostics(), snapshot, AccessInvalid, AudioEvent, generatedOutputItemIds(), PostStopAdmission, Recipient (+15 more)

### Community 42 - "localPeer.ts"
Cohesion: 0.10
Nodes (10): LocalOriginalPeer, LocalOriginalPeerCallbacks, parsePeerSignal(), PeerSignal, peerSignalSchema, rtcCandidateSchema, rtcDescriptionSchema, FakePeerConnection (+2 more)

### Community 43 - "vonageOriginals.ts"
Cohesion: 0.08
Nodes (13): PeerState, OpenTokLike, resolveOpenTok(), credentials, FakeTrack, VonageOriginals, VonageOriginalsCallbacks, VonageOriginalsDeps (+5 more)

### Community 44 - "Qontext Adapter"
Cohesion: 0.39
Nodes (5): assertQontextUnsupported(), getQontextIntegrationStatus(), inspectUrl(), QontextAdapterConfig, searchQontext()

### Community 45 - "DocumentsPanel.tsx"
Cohesion: 0.39
Nodes (8): disclosureSummary(), DocumentsPanel(), errorText(), PRIVATE_DISCLOSURE, approveDocument(), fetchDocuments(), uploadDocument(), parseKnowledgeDocument()

### Community 46 - "triage/src/index.ts"
Cohesion: 0.08
Nodes (45): CaseScope, caseScopeSchema, guestImpactSchema, resolvabilitySchema, sentimentSchema, TriageProvenance, urgencyModifierSchema, buildTriageContextText() (+37 more)

### Community 47 - "repository.ts"
Cohesion: 0.15
Nodes (21): chooseExcerptText(), DEFAULT_INGEST_DISCLOSURE, documentDisclosureFlags(), firstLocalized(), fixtureDocumentToRecord(), HOUSE_BEFORE_HISTORY, IngestRuntimeInput, isDirectory() (+13 more)

### Community 48 - "WebSocketLike"
Cohesion: 0.09
Nodes (3): FakeGradiumWebSocket, FakeWebSocket, WebSocketLike

### Community 49 - "arbio-ops/src/index.ts"
Cohesion: 0.08
Nodes (51): AccessInfo, AccessMethod, AddressInfo, ArbioMeta, BuildingElevatorInfo, BuildingRecord, CheckInStep, CheckInStepLock (+43 more)

### Community 50 - "mcp-server/src/index.ts"
Cohesion: 0.10
Nodes (45): boundedQuerySchema, checkBuildingOccupancyInputSchema, citySchema, conversationTurnInputSchema, dateOrIsoSchema, errorToolResult(), forbiddenToolResult(), getOncallRosterInputSchema (+37 more)

### Community 51 - "service.ts"
Cohesion: 0.10
Nodes (27): guestCaseSchema, kbUpdateDraftSchema, parentTicketSchema, SubTicketStatus, applyIntakePolicyFirewall(), CATEGORY_TITLES, clampIntakeActionRisk(), INITIAL_GUEST_STATUS_BY_CATEGORY (+19 more)

### Community 52 - "prompts/src/index.ts"
Cohesion: 0.21
Nodes (14): INTERPRETER_SYSTEM_PROMPT, HOUSE_INFORMATION_OVERLAY, PUBLIC_WEB_LOOKUP_OVERLAY, QUIET_HUMAN_CONVERSATION_OVERLAY, SUPERVISOR_SYSTEM_PROMPT, HOUSE_INFORMATION_OVERLAY_VERSION, INTERPRETER_SYSTEM_PROMPT_VERSION, PROMPT_PACKAGE_VERSION (+6 more)

### Community 53 - "arbio-ops/src/store.ts"
Cohesion: 0.16
Nodes (20): getSupersededKbIds(), collectCheckInSteps(), collectNearby(), collectSmartLocksForHierarchy(), deriveQuietHours(), extractOwnerConstraints(), FORBIDDEN_GUEST_LINE_PATTERNS, resolveArticleLayer() (+12 more)

### Community 55 - "v2t.ts"
Cohesion: 0.13
Nodes (33): buildGuestSafeSummary(), clampLong(), clampShort(), createV2TOrchestrator(), addPhoto(), buildTracedTriageContext(), buildTriageContext(), emitDraft() (+25 more)

### Community 56 - "WorkflowTraceCanvas.tsx"
Cohesion: 0.18
Nodes (19): compareStepsChronologically(), ConnectorTone, formatDurationMs(), formatTraceTime(), HorizontalConnector(), resolveConnectorTone(), RowBridgeConnector(), safeJsonPreview() (+11 more)

### Community 58 - "Example situations"
Cohesion: 0.05
Nodes (43): Example situations, S01 · The heating stops on a cold Saturday, S02 · A late arrival at the studio, S03 · Mould, and a child with asthma, S04 · Cold shower in flat 21, S05 · Five friends arrive by car, S06 · Stay longer, come earlier, S07 · Can I stay one more week? (+35 more)

### Community 59 - "TicketsPanel.tsx"
Cohesion: 0.12
Nodes (34): ActionApprovalState, canApproveKbDraft(), canRejectKbDraft(), errorText(), formatBuildingOccupancyBanner(), formatDateTime(), formatOwnerShiftLabel(), formatProvenanceBadge() (+26 more)

### Community 61 - "TicketStore"
Cohesion: 0.12
Nodes (11): TriggerProactiveOrSituationResult, caseIntakePayloadSchema, GuestCase, buildSubTicketsFromDrafts(), computeDueBy(), clampTicketTimeline(), TicketStore, validateAndResolveDataDir() (+3 more)

### Community 62 - "tickets.test.ts"
Cohesion: 0.08
Nodes (32): SubTicketDraft, ACCESS_CODE_CONTEXT_AFTER_GLOBAL_RE, ACCESS_CODE_CONTEXT_BEFORE_GLOBAL_RE, buildAutoKbProposalFromTicket(), clampText(), draftKbUpdateFromTicket(), EMAIL_GLOBAL_RE, EUR_AMOUNT_GLOBAL_RE (+24 more)

### Community 63 - "mcp-live.test.ts"
Cohesion: 0.11
Nodes (28): parseSystemOneBackend(), readNonEmptyEnv(), resolveCliConfigFromEnv(), resolveCliRoleFromEnv(), ResolvedCliMcpConfig, runLiveStdioMcpCli(), RunLiveStdioMcpCliOptions, RunningLiveStdioMcpCli (+20 more)

### Community 64 - "live-handlers.ts"
Cohesion: 0.08
Nodes (20): ALL_ROSTER_TEAMS, buildLanguageBackupNote(), buildOnCallByTeam(), extractEstimatedCostEur(), extractEurAmounts(), GLOBAL_TEAMS, parseNumericToken(), STAFF_ONLY_KB_TAGS (+12 more)

### Community 65 - "app.ts"
Cohesion: 0.06
Nodes (48): ALLOWED_IMAGE_MIME, approveActionBodySchema, approveBodySchema, Authed, CONTEXT_ERRORS, contextFailure(), createArbioStationServer(), authorize() (+40 more)

### Community 66 - "SessionCreationForm.tsx"
Cohesion: 0.19
Nodes (14): availabilityText(), DEFAULT_UNIT_OPTIONS, FEATURED_LINDENHOF_UNIT_IDS, formatUnitOptionLabel(), partitionUnitCatalog(), SessionCreationForm(), sessionLanguageOptions, VonageAvailability (+6 more)

### Community 67 - "proactive.ts"
Cohesion: 0.22
Nodes (23): addDaysToDate(), extractBerlinDate(), findActiveReservationForUnit(), findDepartingTodayReservation(), findNextReservationForUnit(), isReservationActiveForOccupancy(), normalizeIsoOffsetTimestamp(), resolveUnitHierarchyInDataset() (+15 more)

### Community 68 - "recorder.ts"
Cohesion: 0.16
Nodes (8): ARBIO_STATION_OUT_SAMPLE_RATE, Entry, FileOptions, guard(), GUEST_MIC_SAMPLE_RATE, RecordedSessions, RecorderOptions, SessionRecorder

### Community 69 - "openjev-server.py"
Cohesion: 0.13
Nodes (9): handle_systemone_request(), main(), systemone(), run_stdlib_server(), _check_auth(), do_GET(), do_POST(), _send_json() (+1 more)

### Community 70 - "v2t.ts"
Cohesion: 0.10
Nodes (18): AddPhotoInput, GUEST_STRIP_PATTERNS, SubmitDraftInput, SubmitDraftResult, TriggerProactiveOrSituationInput, UpdateDraftInput, V2TOrchestrator, V2TOrchestratorOptions (+10 more)

### Community 71 - "extractor.ts"
Cohesion: 0.20
Nodes (24): analyzeCasePhoto(), buildBabyTicketDrafts(), buildDeterministicOpenQuestions(), buildDeterministicSummary(), clampLong(), clampShort(), computeBaselineUrgency(), containsStaffPrivateLeak() (+16 more)

### Community 72 - "TicketError"
Cohesion: 0.15
Nodes (16): ProposedAction, appendTimeline(), checkAndNoteAllSubTicketsComplete(), clampText(), getUnresolvedBlockerIds(), isSubTicketTerminal(), sanitizeGuestText(), unblockDependentSubTickets() (+8 more)

### Community 73 - "roster.ts"
Cohesion: 0.17
Nodes (21): BerlinLocalClock, buildContactNote(), evaluatePersonShiftStatus(), expandDayRange(), findLanguageSpeaker(), findLanguageSpeakers(), findTeamRecord(), getBerlinLocalClock() (+13 more)

### Community 74 - "microphoneCapture.test.ts"
Cohesion: 0.10
Nodes (5): FakeAudioContext, FakeMediaStream, FakeTrack, FakeWorkletNode, installBrowserMocks()

### Community 75 - "loader.ts"
Cohesion: 0.13
Nodes (21): UNIT_IDS, ACTIVE_STATE_PRIORITY, ARBIO_DATA_FILES, createInMemoryArbioDataset(), DEFAULT_SNAPSHOT_AT, deriveBuildingName(), getAliasesForUnit(), LEGACY_UNIT_ALIASES (+13 more)

### Community 76 - "policy.ts"
Cohesion: 0.14
Nodes (21): CaseIntakePayload, UrgencyModifier, buildLocalizedGuestDraft(), buildLocalizedRelocationDraft(), createTriagePipeline(), applyPolicyFirewall(), clampActionRisk(), clampLong() (+13 more)

### Community 77 - "TicketService"
Cohesion: 0.18
Nodes (9): KbUpdateDraft, DeterministicKbGateResult, createTicketService(), TicketService, KbDraftNotFoundError, KbProposalInput, KbQualityChecker, KbQualityCheckInput (+1 more)

### Community 78 - "ticketsUi.test.ts"
Cohesion: 0.10
Nodes (25): ALLOWED_PHOTO_MIME_TYPES, CaseReviewCard(), errorText(), filterGuestVisibleEvents(), formatFactKeyLabel(), formatGuestTicketStatus(), formatGuestUrgencyBadge(), formatShortTime() (+17 more)

### Community 79 - "replay.ts"
Cohesion: 0.21
Nodes (15): addModifier(), appendTimeline(), clampText(), computeDueBy(), ensureSubTicket(), hasActiveAction(), isNarrowerScope(), OPERATIONAL_EXECUTION_TEAMS (+7 more)

### Community 80 - "pcm.ts"
Cohesion: 0.14
Nodes (12): CapturedPcmFrame, errorState(), MicrophoneCaptureCallbacks, safeError(), workletUrl, base64ToUint8Array(), float32ToPcm16(), LinearResampler (+4 more)

### Community 81 - "conflicts.ts"
Cohesion: 0.19
Nodes (18): detectAllConflicts(), detectBackupKeyboxConflicts(), detectDoorCodeEmailConflicts(), detectOutOfOrderEquipmentConflicts(), detectUnitConflicts(), detectUnreadOutageEmailConflicts(), detectWifiRouterConflicts(), extractBackupKeyboxCode() (+10 more)

### Community 82 - "How we work today"
Cohesion: 0.13
Nodes (14): 10. A guest has to move to another flat (also for double bookings), 11. A building emergency at night or on a weekend, 1. A guest asks to check out late, 2. A guest asks to check in early, 3. A guest wants to stay longer, 4. A guest asks for a parking space, 5. A guest asks for a baby cot or another item, 6. A guest cannot get into the flat (+6 more)

### Community 83 - "tickets/src/index.ts"
Cohesion: 0.31
Nodes (13): BUILDING_CORRELATABLE_CATEGORIES, CATEGORY_KEYWORDS, extractCaseSupplier(), findCorrelatedTicket(), getTicketLinkedCases(), getTicketSuppliers(), getTicketUnitIds(), inferTicketCategory() (+5 more)

### Community 84 - "mcp.test.ts"
Cohesion: 0.28
Nodes (11): activeClosers, connectTestPair(), createMockHandlers(), makeBuildingOccupancy(), makeGuestTicketViews(), makeKbUpdateDraft(), makeOncallRoster(), makeParentTicket() (+3 more)

### Community 85 - "GuestTicketStatusView"
Cohesion: 0.17
Nodes (3): RegisterArbioToolsOptions, ArbioMcpErrorContext, ArbioMcpHandlers

### Community 86 - "server.ts"
Cohesion: 0.22
Nodes (10): StartStdioMcpServerOptions, createArbioMcpServer(), DEFAULT_MCP_SERVER_NAME, DEFAULT_MCP_SERVER_VERSION, UNIT_CONTEXT_RESOURCE_TEMPLATE, sanitizeGuestContext(), stripStaffPrivateFieldsDeep(), ArbioMcpServerOptions (+2 more)

### Community 87 - "Language"
Cohesion: 0.21
Nodes (10): Fakes, ProvidersModule, AudioInput, Language, ProviderCallbacks, ProviderConfig, FakeConnection, TranscriptionOptions (+2 more)

### Community 88 - "Voice — Tasks"
Cohesion: 0.40
Nodes (4): Done, In Progress, To Do, Voice — Tasks

### Community 89 - "ArbioOpsStore"
Cohesion: 0.12
Nodes (9): resolveUnitIdInDataset(), ArbioOpsStore, ArbioOpsStoreOptions, ArbioDataset, ConversationRecord, OccupancyOptions, RosterAssignee, SituationRecord (+1 more)

### Community 91 - "QueuedFile"
Cohesion: 0.24
Nodes (3): QueuedFile, wavHeader(), WavWriter

### Community 92 - "auditionGeminiVoice"
Cohesion: 0.18
Nodes (13): auditionGeminiVoice(), auditionOpenAiVoice(), collectOpenAiTurn(), connectGeminiWithTimeout(), newGeminiTurn(), parseRealtimeEvent(), rawDataToString(), safeError() (+5 more)

### Community 93 - "ParentTicket"
Cohesion: 0.20
Nodes (8): ReplayTicketEventResult, ParentTicket, SubTicket, ActionExecutionContext, CorrelationMatch, GuestTicketQuery, TicketEvent, UpdateSubTicketResult

### Community 96 - "paths"
Cohesion: 0.22
Nodes (9): paths, @arbio-station/arbio-ops, @arbio-station/context, @arbio-station/voice-protocol, @arbio-station/core, @arbio-station/prompts, @arbio-station/providers, @arbio-station/tickets (+1 more)

## Knowledge Gaps
- **1 isolated node(s):** `index.html (Arbio Station voice session shell)`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 689 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **13 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vitest` connect `playback.ts` to `Voice Provider & Context Tool`, `Web App Shell & Auth`, `Web Protocol & API Client`, `Case Contracts`, `transcription.ts`, `Persistence & Smoke Harness`, `Provider Module Tests`, `Web Socket Client`, `runtime.ts`, `useSessionController.ts`, `Session Reducer & Errors`, `Dev Dependencies`, `SourceReference`, `records.ts`, `Core Voice Context Tests`, `contracts/src/index.ts`, `localPeer.ts`, `vonageOriginals.ts`, `Qontext Adapter`, `prompts/src/index.ts`, `tickets.test.ts`, `mcp-live.test.ts`, `SessionCreationForm.tsx`, `microphoneCapture.test.ts`, `loader.ts`, `policy.ts`, `ticketsUi.test.ts`, `pcm.ts`, `mcp.test.ts`, `recorder.test.ts`?**
  _High betweenness centrality (0.052) - this node is a cross-community bridge._
- **Are the 11 inferred relationships involving `useSessionController()` (e.g. with `clientReducer()` and `.bufferedAmount()`) actually correct?**
  _`useSessionController()` has 11 INFERRED edges - model-reasoned connections that need verification._
- **What connects `index.html (Arbio Station voice session shell)` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Core Session Runtime` be split into smaller, more focused modules?**
  _Cohesion score 0.0656183265385362 - nodes in this community are weakly interconnected._
- **Why does `zod` connect `mcp-server/src/index.ts` to `voice-audition.ts`, `Context Domain Model`, `Voice Provider & Context Tool`, `Web Protocol & API Client`, `Case Contracts`, `system-one.ts`, `Local Guidance Engine`, `providers/src/index.ts`, `runtime.ts`, `Dev Dependencies`, `Runtime Dependencies`, `Tavily Web Search Adapter`, `records.ts`, `Core Voice Context Tests`, `contracts/src/index.ts`, `localPeer.ts`, `triage/src/index.ts`, `repository.ts`, `service.ts`, `app.ts`, `extractor.ts`?**
  _High betweenness centrality (0.048) - this node is a cross-community bridge._
- **Should `SocketHub` be split into smaller, more focused modules?**
  _Cohesion score 0.14615384615384616 - nodes in this community are weakly interconnected._
- **Why does `PlaybackController` connect `Playback Controller` to `contracts/src/index.ts`, `useSessionController.ts`, `playback.ts`?**
  _High betweenness centrality (0.044) - this node is a cross-community bridge._