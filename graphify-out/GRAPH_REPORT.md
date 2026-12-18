# Graph Report - asistente  (2026-12-17)

## Corpus Check
- 145 files · ~196,158 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: .fbx 4, (none) 1, .bat 1)

## Summary
- 2600 nodes · 6127 edges · 127 communities (84 shown, 43 thin omitted)
- Extraction: 89% EXTRACTED · 11% INFERRED · 0% AMBIGUOUS · INFERRED: 673 edges (avg confidence: 0.88)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `5b478eac`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- TuyaIntegration
- typing
- control.js
- local_tools.py
- da
- main.py
- renderer.js
- SpotifyIntegration
- VrmPoseAnimator
- clamp
- main.js
- IntegrationRegistry
- Arquitectura técnica de Sora AI Local
- FakeIntegration
- http_api.py
- package.json
- create_sora_api_app
- vrm_animator.js
- TuyaCloudClient
- MemoryStore
- SoraStore
- LocalTools
- SpeechToTextListener
- run_assistant
- IntegrationConfigStore
- spotify/tools.py
- config.py
- Live2DRenderer
- vrm_preview.js
- rvc_processor.py
- persona_exporter.py
- SecretStore
- BroadlinkIrIntegration
- rig_adapter.js
- PiperTTSEngine
- ReminderManager
- manifest.json
- AlexaIntegration
- Avatar2DRenderer
- SoraHubClient
- steps
- ConfirmationManager
- showSora
- hf_voices.py
- OllamaClient
- assemble_sora_messages
- SerialBridgeIntegration
- CompanionStore
- BlePresenceIntegration
- test_sora_lifecycle.py
- server/feature_flags.py
- FakeSerialConn
- BinaryReader
- .test_orchestrator_downgrades_remote_turn_to_safe_domains
- appendLog
- MediaKeysIntegration
- arm_ik.js
- VrmInteractionAndPhysicsSystem
- prepare_export_payload
- TestSoraLifecycle
- life.js
- CognitiveOrchestrator
- .get_sora
- PetWebSocketServer
- ClothTuner
- mount
- mount
- PiperDriver
- ArchitectBrain
- EvolutionWorker
- doll_ik.js
- _populateGridHost
- hub_client.js
- PersonalityStore
- FakeIntegration
- SoraAuthStore
- initSoraLifecycleUI
- openSoraWizard
- mount
- 4.1. `main.py`
- tts.py
- document_tools.py
- Sora AI Local
- .speak_stream
- list_installed_voices
- ._make
- auth_store.js
- mount
- FakeBroadlinkDevice
- FishAudioDriver
- getSaved
- mount
- VoiceTimbreConverter
- TestIntegrationsHttp
- ComplexTaskPlanner
- 🎬 Guía Completa: Creación e Integración de Animaciones 3D Personalizadas para Sora
- _FakeDomainIntegration
- mount
- OpenAISpeechDriver
- _LazyTTSProxy
- mount
- list_installed_rvc_models
- InboundChannel
- check_local_token
- extract_unitypackage.py
- openCustomizerModal
- GameEventBridge
- arcade_window.js
- enterAuthenticatedApp
- default_config_path
- get_active_window_title
- animations/README.md
- scanVrmFiles

## God Nodes (most connected - your core abstractions)
1. `run_assistant()` - 90 edges
2. `create_sora_api_app()` - 90 edges
3. `SecretStore` - 82 edges
4. `LocalTools` - 62 edges
5. `IntegrationRegistry` - 61 edges
6. `MemoryStore` - 58 edges
7. `PiperTTSEngine` - 51 edges
8. `SoraStore` - 50 edges
9. `VrmPoseAnimator` - 50 edges
10. `IntegrationConfigStore` - 47 edges

## Surprising Connections (you probably didn't know these)
- `Fillers` --references--> `FillerManager`  [INFERRED]
  ARQUITECTURA.md → backend/audio/filler_manager.py
- `SemanticRouter` --references--> `RoutingDecision`  [INFERRED]
  ARQUITECTURA.md → backend/brain/semantic_router.py
- `ReminderManager` --references--> `LocalTools`  [INFERRED]
  ARQUITECTURA.md → backend/tools/local_tools.py
- `16. Pruebas recomendadas` --references--> `is_hallucination()`  [INFERRED]
  ARQUITECTURA.md → backend/audio/stt.py
- `4.1. `main.py`` --references--> `SpeechToTextListener`  [INFERRED]
  ARQUITECTURA.md → backend/audio/stt.py

## Import Cycles
- None detected.

## Communities (127 total, 43 thin omitted)

### Community 0 - "TuyaIntegration"
Cohesion: 0.06
Nodes (17): TinytuyaLocal, TuyaLocalError, _codes_from_dps(), _device_kind(), _is_white(), _normalize_state(), _parse_colour_tuya(), _parse_percent() (+9 more)

### Community 1 - "typing"
Cohesion: 0.08
Nodes (4): IntegrationEvent, ToolPolicy, ToolSpec, _dpapi_available()

### Community 2 - "control.js"
Cohesion: 0.03
Nodes (68): accentColor, activePersonalityPresets, APP_SYSTEM_FLAGS, applyControlTheme(), autoHideCheck, btnAddMemory, btnAutoFrame, btnClearChat (+60 more)

### Community 3 - "local_tools.py"
Cohesion: 0.06
Nodes (19): detect_default_browser_alias(), detect_gpu_vram_mb(), detect_hardware_dict(), detect_hardware_profile(), HardwareProfile, enfocar_ventana(), enviar_atajo_teclado(), escribir_texto_en_aplicacion() (+11 more)

### Community 4 - "da"
Cohesion: 0.08
Nodes (52): a(), assert(), B(), C(), d(), da(), aa(), ba() (+44 more)

### Community 5 - "main.py"
Cohesion: 0.06
Nodes (14): is_hallucination(), OllamaError, _strip_think_tags(), SemanticRouter, unload_all_models(), unload_model(), send_media_key(), is_remote_turn() (+6 more)

### Community 6 - "renderer.js"
Cohesion: 0.04
Nodes (54): audioEnvelope, avatar2d, avatarRoot, btnSendText, btnToggleChat, buildFallback3DAvatar(), cachedRaycastHits, camera (+46 more)

### Community 7 - "SpotifyIntegration"
Cohesion: 0.08
Nodes (5): _oauth_error(), SpotifyApiError, SpotifyClient, _schema(), SpotifyIntegration

### Community 8 - "VrmPoseAnimator"
Cohesion: 0.06
Nodes (9): FixedStepAccumulator, DollLimbController, applyHandPoseSmooth(), asymmetricPulse(), clamp(), damp(), expressiveWave(), organicNoise() (+1 more)

### Community 9 - "clamp"
Cohesion: 0.08
Nodes (31): AudioEnvelope, _euler, GROUP_PATTERNS, GROUP_PROFILES, _quat, _quatPrev, clamp(), damp() (+23 more)

### Community 10 - "main.js"
Cohesion: 0.07
Nodes (43): { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, net: electronNet, screen, shell }, authStore, buildCleanEnv(), checkApiServerUp(), checkOllamaUp(), checkWsServerUp(), convertBlendToGlb(), createControlWindow() (+35 more)

### Community 11 - "IntegrationRegistry"
Cohesion: 0.08
Nodes (3): Integration, IntegrationRegistry, TestExternalDomain

### Community 12 - "Arquitectura técnica de Sora AI Local"
Cohesion: 0.05
Nodes (43): 10. Protocolo WebSocket, 11. IPC de Electron, 12. Guardianes y tareas de fondo, 13. Mini-juegos y widgets: diseño propuesto, 14. Roadmap técnico ampliado, 17. Riesgos conocidos, 1. Objetivo, 2. Diagrama de componentes (+35 more)

### Community 13 - "FakeIntegration"
Cohesion: 0.08
Nodes (8): EventBus, FakeHintsIntegration, FakeIntegration, _make_registry(), _schema(), TestIntegrationRegistry, handler(), TestIntegrationRegistryAsync

### Community 14 - "http_api.py"
Cohesion: 0.07
Nodes (9): FeatureFlagRegistry, attach_self_to_kill_on_close_job(), _IO_COUNTERS, _JOBOBJECT_BASIC_LIMIT_INFORMATION, _JOBOBJECT_EXTENDED_LIMIT_INFORMATION, resolve_user_data_dir(), main(), start_uvicorn_task() (+1 more)

### Community 15 - "package.json"
Cohesion: 0.07
Nodes (33): build, appId, directories, extraResources, nsis, productName, win, dependencies (+25 more)

### Community 16 - "create_sora_api_app"
Cohesion: 0.08
Nodes (15): autocomplete_character_blueprint(), create_sora_api_app(), _alexa_error_response(), alexa_utterance_endpoint(), autocomplete_persona_endpoint(), delete_integration_credentials_endpoint(), _guard_integrations(), integration_auth_callback_endpoint() (+7 more)

### Community 17 - "vrm_animator.js"
Cohesion: 0.09
Nodes (18): BONE_SPRING_PROFILES, dampingFor(), DEFAULT_BONE_PROFILE, SpringRot3, SpringVal, BROW_ALIASES, BROW_CHANNELS, CORE_CHANNELS (+10 more)

### Community 18 - "TuyaCloudClient"
Cohesion: 0.12
Nodes (9): Steren / Tuya (dispositivos inteligentes), build_path(), tuya_sign(), TuyaCloudClient, TuyaCloudError, _independent_sign(), TestTuyaCloudClient, handler() (+1 more)

### Community 19 - "MemoryStore"
Cohesion: 0.12
Nodes (4): MemoryStore, TestMemoryStore, TestPersonalityAndHubPack, run_web_task()

### Community 21 - "LocalTools"
Cohesion: 0.12
Nodes (7): 15. Capa de integraciones, Alexa → Sora (puente de voz, desactivado por defecto), Contrato y registro, Spotify (implementado, desactivado por defecto), Teclas multimedia, discover_start_menu_apps(), LocalTools

### Community 23 - "run_assistant"
Cohesion: 0.09
Nodes (12): run_assistant(), activate_sora_session(), broadcast_companion_state(), cancel_awaiting_timer(), on_client_command(), on_stream_emotion_tag(), play_voice_preview(), process_user_turn() (+4 more)

### Community 24 - "IntegrationConfigStore"
Cohesion: 0.13
Nodes (8): IntegrationConfigStore, _currently_playing(), _make_integration(), _seed_tokens(), TestSpotifyIntegration, oauth_handler(), api_handler(), api_handler()

### Community 25 - "spotify/tools.py"
Cohesion: 0.09
Nodes (5): build_authorize_url(), build_pkce_pair(), get_or_create_api_token(), TestSpotifyPkce, capturar_y_analizar_pantalla()

### Community 26 - "config.py"
Cohesion: 0.10
Nodes (14): AppConfig, BrowserConfig, FeaturesConfig, GuardianConfig, HardwareSummaryConfig, _load_settings(), MemoryConfig, ToolsConfig (+6 more)

### Community 27 - "Live2DRenderer"
Cohesion: 0.14
Nodes (4): clamp(), damp(), Live2DRenderer, SEMANTIC_RULES

### Community 28 - "vrm_preview.js"
Cohesion: 0.12
Nodes (20): MorphExpressionController, attachPointerInteraction(), canvas2d, canvas3d, canvasLive2d, clear3d(), clearAll(), ensure3dScene() (+12 more)

### Community 29 - "rvc_processor.py"
Cohesion: 0.13
Nodes (5): ensure_wake_chime_wav(), _pcm_to_wav_bytes(), decode_audio_bytes_to_pcm24k(), _make_sine_wav(), _MockVoiceHandler

### Community 30 - "persona_exporter.py"
Cohesion: 0.18
Nodes (11): _assert_safe_zip_member(), build_sorapack_zip(), canonical_json_bytes(), sanitize_imported_persona_whitelist(), _sha256_bytes(), sign_payload_object(), TamperedPersonaError, verify_and_inspect_sora_file() (+3 more)

### Community 31 - "SecretStore"
Cohesion: 0.15
Nodes (6): _secret_or_setting(), default_secret_path(), SecretStore, SecretStoreError, TestSerialBridgeIntegration, TestSecretStore

### Community 32 - "BroadlinkIrIntegration"
Cohesion: 0.19
Nodes (3): BroadlinkIrIntegration, _schema(), TestBroadlinkIrIntegration

### Community 33 - "rig_adapter.js"
Cohesion: 0.09
Nodes (18): BONE_PATTERNS, computeNodeDepth(), createUniversalVrmAdapter(), _deltaQuat, _mmdIdQ, _mmdQ1, _mmdQ2, _mmdV1 (+10 more)

### Community 34 - "PiperTTSEngine"
Cohesion: 0.12
Nodes (3): PiperTTSEngine, TTSConfig, TestSettingsAndDomainFiltering

### Community 35 - "ReminderManager"
Cohesion: 0.12
Nodes (3): on_reminder_due(), ReminderManager, TestReminderManagerAndFastRouter

### Community 36 - "manifest.json"
Cohesion: 0.08
Nodes (25): archetype_tag, card, data, spec, spec_version, content_rating, character_version, description (+17 more)

### Community 37 - "AlexaIntegration"
Cohesion: 0.12
Nodes (6): build_alexa_response(), _find_slot_text(), parse_alexa_request(), ParsedAlexaRequest, AlexaIntegration, TestAlexaSkillProtocol

### Community 38 - "Avatar2DRenderer"
Cohesion: 0.11
Nodes (6): Avatar2DRenderer, checkAvatarIntersections(), checkAvatarIntersectionsThrottled(), endPointerInteraction(), getInteractiveHitboxes(), triggerExpression()

### Community 39 - "SoraHubClient"
Cohesion: 0.22
Nodes (4): readJsonSafe(), sha256Hex(), SoraHubClient, writeJsonSafe()

### Community 40 - "steps"
Cohesion: 0.08
Nodes (23): AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, CF_ACCOUNT_ID, SORA_HUB_API_URL, SORA_PUBLISH_TOKEN, jobs, release-win, name (+15 more)

### Community 41 - "ConfirmationManager"
Cohesion: 0.12
Nodes (3): redact_args(), TestConfirmationManager, ConfirmationManager

### Community 42 - "showSora"
Cohesion: 0.15
Nodes (16): animate(), applyTestAnimation(), bootstrapInitialAvatar(), connectWebSocket(), expandChatBar(), findClipKey(), playBirthGreeting(), playVrmaAnimation() (+8 more)

### Community 43 - "hf_voices.py"
Cohesion: 0.12
Nodes (7): _download_file(), download_from_huggingface(), InstalledVoice, main_cli(), _normalize_hf_resolve_url(), download_kokoro_weights(), is_kokoro_available()

### Community 44 - "OllamaClient"
Cohesion: 0.15
Nodes (3): _normalize_sora_llm_options(), OllamaClient, OllamaConfig

### Community 45 - "assemble_sora_messages"
Cohesion: 0.16
Nodes (12): assemble_sora_messages(), _build_user_context_line(), _describe_axes(), _format_elapsed(), _format_time_band(), strip_emotion_tag(), _trim_history_middle(), game_react_endpoint() (+4 more)

### Community 46 - "SerialBridgeIntegration"
Cohesion: 0.23
Nodes (3): _schema(), SerialBridgeIntegration, _probe()

### Community 48 - "BlePresenceIntegration"
Cohesion: 0.22
Nodes (4): _bleak_scan(), BlePresenceIntegration, _schema(), TestBlePresenceIntegration

### Community 49 - "test_sora_lifecycle.py"
Cohesion: 0.15
Nodes (7): _build_character_blueprint(), _clamp_axis(), compile_core_dna(), get_catalog_payload(), merge_core_dna_patch(), _normalize_catchphrases(), ImmutableSoraError

### Community 50 - "server/feature_flags.py"
Cohesion: 0.16
Nodes (11): get_system_flags(), is_flag_enabled(), require_flag(), decorator(), wrapper(), require_flag_response(), update_system_flags(), get_game_scores_endpoint() (+3 more)

### Community 51 - "FakeSerialConn"
Cohesion: 0.12
Nodes (6): _FakeListPorts, _FakePort, FakeScanner, FakeSerialConn, FakeSerialModule, _FakeTools

### Community 52 - "BinaryReader"
Cohesion: 0.24
Nodes (6): BinaryReader, buildTextureResolver(), buildThreeSceneFromPmxData(), loadPmxOrPmdModel(), parsePmd(), parsePmx()

### Community 53 - ".test_orchestrator_downgrades_remote_turn_to_safe_domains"
Cohesion: 0.13
Nodes (4): build_router_prompt(), RoutingDecision, TestRemoteTurnPolicy, classify()

### Community 54 - "appendLog"
Cohesion: 0.20
Nodes (19): activatePackManifest(), appendChatMessage(), appendLog(), applyPersonalityNow(), collectPersonalityPatch(), handleIncomingWsEvent(), hydratePanelDataOnce(), loadPersonalityState() (+11 more)

### Community 56 - "arm_ik.js"
Cohesion: 0.12
Nodes (13): ArmIKSolver, _m4, _q0, _q1, _q2, _qParent, _qParentInv, quatAlignFrame() (+5 more)

### Community 58 - "prepare_export_payload"
Cohesion: 0.13
Nodes (10): apply_audit_edits(), distill_persona_with_ollama(), _extract_isolated_seed(), _extract_sensitive_tokens(), get_or_create_signing_secret(), prepare_export_payload(), scrub_pii_recursive(), _scrub_string() (+2 more)

### Community 59 - "TestSoraLifecycle"
Cohesion: 0.17
Nodes (4): _FakeDriver, TestSoraLifecycle, fake_builder(), fake_builder()

### Community 60 - "life.js"
Cohesion: 0.22
Nodes (5): delta(), GESTURE_NAMES, gestureEnvelope(), GESTURES, LifeDirector

### Community 62 - ".get_sora"
Cohesion: 0.25
Nodes (4): assign_distinct_room_voices(), _pick_distinct_local(), _norm_voice(), SoraRoomEngine

### Community 63 - "PetWebSocketServer"
Cohesion: 0.20
Nodes (3): WebSocketConfig, PetWebSocketServer, TestPetWebSocketServer

### Community 64 - "ClothTuner"
Cohesion: 0.17
Nodes (3): ClothTuner, ChronoFestiveManager, IdleBehaviorScheduler

### Community 65 - "mount"
Cohesion: 0.33
Nodes (15): mount(), allLegalMoves(), applyMove(), cloneB(), evaluate(), inBounds(), initBoard(), isInCheck() (+7 more)

### Community 66 - "mount"
Cohesion: 0.33
Nodes (15): mount(), collides(), draw(), drawNext(), dropStep(), ensureStarted(), hardDrop(), lockPiece() (+7 more)

### Community 69 - "EvolutionWorker"
Cohesion: 0.20
Nodes (4): EvolutionWorker, _after_idle(), _runner(), is_explicit_tone_correction()

### Community 70 - "doll_ik.js"
Cohesion: 0.13
Nodes (14): _anchorPos, _camDir, _dirVec, _hitPos, isDollLimbZone(), _leftRefPos, LIMB_ZONE_TO_SIDE_TYPE, _ndc (+6 more)

### Community 71 - "_populateGridHost"
Cohesion: 0.18
Nodes (15): activateSoraById(), closeContextMenu(), openContextMenu(), openExportAuditModal(), _populateGridHost(), refreshSorasList(), renderChatDossier(), renderExportAuditLists() (+7 more)

### Community 72 - "hub_client.js"
Cohesion: 0.14
Nodes (12): ALLOWED_UPDATE_HOSTS, base64Url(), BUILTIN_STARTER_PACKS, compareSemver(), crypto, fs, http, os (+4 more)

### Community 76 - "initSoraLifecycleUI"
Cohesion: 0.21
Nodes (14): applyDeclarativeFlags(), closeCommandPalette(), getCommandPaletteEntries(), initSoraLifecycleUI(), initSystemFeatureFlags(), launchSoraArcadeActivity(), loadIntegrations(), openCommandPalette() (+6 more)

### Community 77 - "openSoraWizard"
Cohesion: 0.20
Nodes (14): collectCustomPersonaFromForm(), handleWizardAvatarImport(), loadSoraCatalog(), openSoraWizard(), populateWizardSelects(), previewWizardModel(), renderWizardCards(), setImpError() (+6 more)

### Community 78 - "mount"
Cohesion: 0.38
Nodes (13): mount(), checkWin(), cloneBoard(), dropRow(), evaluateBoard(), hasImmediateWin(), minimax(), playerMove() (+5 more)

### Community 79 - "4.1. `main.py`"
Cohesion: 0.15
Nodes (8): 16. Pruebas recomendadas, 4.1. `main.py`, 4.2. Entrada de voz y texto, 4.3. Barge-in, 4. Backend Python, extract_wake_command(), on_listening(), SystemGuardian

### Community 81 - "document_tools.py"
Cohesion: 0.24
Nodes (4): crear_documento_word(), crear_hoja_calculo_excel(), leer_documento_completo(), resolver_ruta_documento()

### Community 82 - "Sora AI Local"
Cohesion: 0.15
Nodes (12): 1. Clonar el repositorio, 2. Descargar los modelos de Ollama, 3. Configurar el backend (Python), 4. Instalar el frontend 3D (Electron), 5. Avatar 3D (opcional), Cómo ejecutar, Estructura del proyecto, Instalación paso a paso (+4 more)

### Community 83 - ".speak_stream"
Cohesion: 0.18
Nodes (6): 7. Audio, Fillers, STT, Timbre RVC, TTS, consumer()

### Community 84 - "list_installed_voices"
Cohesion: 0.21
Nodes (8): list_installed_voices(), resolve_imported_voice(), substitute_user_placeholder(), _check_kokoro_installed(), get_catalog(), import_confirm_endpoint(), import_preview_endpoint(), _list_bundled_vrms()

### Community 85 - "._make"
Cohesion: 0.27
Nodes (5): _intent_payload(), TestAlexaIntegration, submit(), never(), submit()

### Community 86 - "auth_store.js"
Cohesion: 0.20
Nodes (7): crypto, fs, path, findAnimationFiles(), fs, parseUnityFacialPresets(), path

### Community 87 - "mount"
Cohesion: 0.36
Nodes (11): mount(), advanceStreet(), bestHand(), buildDeck(), cardEl(), evaluate5(), foldHand(), render() (+3 more)

### Community 88 - "FakeBroadlinkDevice"
Cohesion: 0.25
Nodes (3): Controles externos (IR/RF, serial, BLE y control remoto), FakeBroadlinkDevice, FakeBroadlinkModule

### Community 90 - "getSaved"
Cohesion: 0.24
Nodes (11): collectTtsSettings(), getSaved(), handleAvatarImport(), handleHfDownload(), loadSavedStyle(), persistAndSyncTts(), refreshAvatarList(), refreshHfVoices() (+3 more)

### Community 91 - "mount"
Cohesion: 0.47
Nodes (10): mount(), buildDeck(), dealRound(), doubleDown(), finishRound(), handValue(), hit(), renderCard() (+2 more)

### Community 95 - "🎬 Guía Completa: Creación e Integración de Animaciones 3D Personalizadas para Sora"
Cohesion: 0.20
Nodes (9): 🌟 1. El Formato Estándar: `.VRMA` (VRM Animation), 🚀 2. Método Rápido y Gratuito: Adobe Mixamo (Calidad AAA), 🎨 3. Método Totalmente a Mano: Blender con VRM Addon, ⚡ 4. Método Inteligente: Cascadeur (Física por IA), 📁 5. Convención de Nombres de Archivo para Sora, 🎬 Guía Completa: Creación e Integración de Animaciones 3D Personalizadas para Sora, Paso a paso:, Proceso de animación: (+1 more)

### Community 97 - "mount"
Cohesion: 0.39
Nodes (7): mount(), draw(), onKey(), queueDir(), resetGame(), spawnFood(), step()

### Community 100 - "mount"
Cohesion: 0.57
Nodes (6): mount(), initBoard(), placeMines(), renderGrid(), revealCell(), updateInfo()

### Community 105 - "openCustomizerModal"
Cohesion: 0.33
Nodes (6): applyCustLockState(), openCustomizerModal(), populateCustVoiceDropdowns(), renderCustUserFacts(), setCustError(), showToast()

### Community 108 - "enterAuthenticatedApp"
Cohesion: 0.50
Nodes (4): applySessionUi(), enterAuthenticatedApp(), setAuthMode(), showAuthError()

## Knowledge Gaps
- **43 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `run_assistant()` connect `run_assistant` to `TuyaIntegration`, `main.py`, `SpotifyIntegration`, `IntegrationRegistry`, `FakeIntegration`, `http_api.py`, `create_sora_api_app`, `MemoryStore`, `SoraStore`, `LocalTools`, `SpeechToTextListener`, `spotify/tools.py`, `rvc_processor.py`, `SecretStore`, `BroadlinkIrIntegration`, `PiperTTSEngine`, `ReminderManager`, `AlexaIntegration`, `ConfirmationManager`, `OllamaClient`, `assemble_sora_messages`, `SerialBridgeIntegration`, `BlePresenceIntegration`, `server/feature_flags.py`, `MediaKeysIntegration`, `CognitiveOrchestrator`, `PetWebSocketServer`, `ArchitectBrain`, `EvolutionWorker`, `4.1. `main.py``, `._make`, `InboundChannel`, `.set_handler`, `get_active_window_title`?**
  _High betweenness centrality (0.059) - this node is a cross-community bridge._
- **Are the 43 inferred relationships involving `run_assistant()` (e.g. with `.clear_queue()` and `.listen_once()`) actually correct?**
  _`run_assistant()` has 43 INFERRED edges - model-reasoned connections that need verification._
- **Should `TuyaIntegration` be split into smaller, more focused modules?**
  _Cohesion score 0.060784313725490195 - nodes in this community are weakly interconnected._
- **Why does `PiperTTSEngine` connect `PiperTTSEngine` to `typing`, `local_tools.py`, `main.py`, `IntegrationRegistry`, `http_api.py`, `create_sora_api_app`, `run_assistant`, `assemble_sora_messages`, `test_sora_lifecycle.py`, `TestSoraLifecycle`, `CognitiveOrchestrator`, `.get_sora`, `PiperDriver`, `4.1. `main.py``, `tts.py`, `.speak_stream`, `FishAudioDriver`, `VoiceTimbreConverter`, `TestIntegrationsHttp`, `OpenAISpeechDriver`, `_LazyTTSProxy`?**
  _High betweenness centrality (0.051) - this node is a cross-community bridge._
- **Are the 44 inferred relationships involving `create_sora_api_app()` (e.g. with `PiperTTSEngine` and `TamperedPersonaError`) actually correct?**
  _`create_sora_api_app()` has 44 INFERRED edges - model-reasoned connections that need verification._
- **Should `typing` be split into smaller, more focused modules?**
  _Cohesion score 0.07885968159940762 - nodes in this community are weakly interconnected._
- **Why does `create_sora_api_app()` connect `create_sora_api_app` to `typing`, `main.py`, `IntegrationRegistry`, `http_api.py`, `SoraStore`, `run_assistant`, `config.py`, `persona_exporter.py`, `SecretStore`, `PiperTTSEngine`, `assemble_sora_messages`, `test_sora_lifecycle.py`, `server/feature_flags.py`, `prepare_export_payload`, `TestSoraLifecycle`, `EvolutionWorker`, `list_installed_voices`, `InboundChannel`, `check_local_token`?**
  _High betweenness centrality (0.043) - this node is a cross-community bridge._