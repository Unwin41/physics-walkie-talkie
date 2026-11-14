/**
 * Co-op client: the app state and the map of DOM nodes the controller drives.
 *
 * Plain <script>: publishes window.AppState. app.js builds one state object
 * and one `el` map in bootGame() and hands both to every app-*.js module.
 */
(function () {
  'use strict';

  function createState() {
    return {
      roomId: null,
      role: null,
      playerName: '',
      audioEnabled: true,
      currentLevelNumber: 1,
      totalLevels: 10,
      levelData: null,
      physicsEngine: null,
      effectsCannon: null,
      // Scoring
      levelErrors: 0,
      levelStars: {}, // { [levelNum]: stars }
      allVocab: {}, // Accumulated vocabulary across levels
      // Co-op
      latencyMs: 0,
      pingInterval: null,
      // Reconnect
      prevSocketId: null,
      reconnectTimeout: null,
      // Level select & streaming
      levelSelectShown: false,
      lastGhostEmit: 0,
      lastDynWhole: 0,
      lastStatusEmit: 0,
      simStatusSent: false,
      // One force shot in flight at a time (see the APPLY FORCE button)
      forcePending: false,
      // Space exam rounds: one locked answer per attempt
      quizLocked: false,
      // Sun & shadow missions: live feed of the Operator's sun position
      shadowEngine: null,
      lastShadowZone: null,
      // Latest Operator shadow_update packet (Guide's lock uses its raw coords)
      lastShadowPacket: null,
      // Test helpers: ?level=N jumps straight there after the room opens, the
      // OPEN ALL button unlocks the whole campaign grid for this session.
      startLevelOverride: null,
      openAllLevels: false,
      levelListData: null,
      // Light & mirror missions: live strip tilt feed + packet for the lock
      mirrorEngine: null,
      lastMirrorPacket: null,
      lastMirrorZone: null,
      // Inclined-ramp missions (21-25): live cart tilt feed + packet for the lock
      rampEngine: null,
      lastRampPacket: null,
      lastRampZone: null
    };
  }

  function collectElements() {
    return {
      lobbyScreen: document.getElementById('lobby-screen'),
      waitingScreen: document.getElementById('waiting-screen'),
      gameScreen: document.getElementById('game-screen'),
      levelSelectScreen: document.getElementById('level-select-screen'),
      guideHud: document.getElementById('guide-hud'),
      operatorHud: document.getElementById('operator-hud'),
      roomTag: document.getElementById('room-tag'),
      roleTag: document.getElementById('role-tag'),
      displayRoomCode: document.getElementById('display-room-code'),
      displayRole: document.getElementById('display-role'),
      audioToggleBtn: document.getElementById('audio-toggle-btn'),
      audioIconBox: document.getElementById('audio-icon-box'),
      audioStatusText: document.getElementById('audio-status-text'),
      notificationBar: document.getElementById('notification-bar'),
      partnerStatusPill: document.getElementById('partner-status-pill'),
      latencyBadge: document.getElementById('latency-badge'),
      reconnectOverlay: document.getElementById('reconnect-overlay'),
      reconnectMsg: document.getElementById('reconnect-msg'),
      reconnectCloseBtn: document.getElementById('reconnect-close'),
      reconnectProgressFill: document.getElementById('reconnect-progress-fill'),
      guideMonitorFrame: document.getElementById('guide-monitor-frame'),
      createNameInput: document.getElementById('create-name-input'),
      btnCreateRoom: document.getElementById('btn-create-room'),
      joinCodeInput: document.getElementById('join-code-input'),
      joinNameInput: document.getElementById('join-name-input'),
      btnJoinRoom: document.getElementById('btn-join-room'),
      waitingCodeDisplay: document.getElementById('waiting-code-display'),
      btnCopyCode: document.getElementById('btn-copy-code'),
      waitingGuideName: document.getElementById('waiting-guide-name'),
      slotOperator: document.getElementById('slot-operator'),
      levelCounterDisplay: document.getElementById('level-counter-display'),
      levelConceptDisplay: document.getElementById('level-concept-display'),
      stepsContainer: document.getElementById('steps-container'),
      levelTimerDisplay: document.getElementById('level-timer-display'),
      btnRestartLevel: document.getElementById('btn-restart-level'),
      guideRadioPrompt: document.getElementById('guide-radio-prompt'),
      guideHintsContainer: document.getElementById('guide-hints-container'),
      guideVocabContainer: document.getElementById('guide-vocab-container'),
      guideRadioCustomInput: document.getElementById('guide-radio-custom-input'),
      guideBtnSendRadio: document.getElementById('guide-btn-send-radio'),
      miniSurfaceLabel: document.getElementById('mini-surface-label'),
      miniForceLabel: document.getElementById('mini-force-label'),
      miniForceCaption: document.getElementById('mini-force-caption'),
      miniStatusLabel: document.getElementById('mini-status-label'),
      guideLogStream: document.getElementById('guide-log-stream'),
      operatorRadioSender: document.getElementById('operator-radio-sender'),
      operatorRadioText: document.getElementById('operator-radio-text'),
      opPhysicsStage: document.getElementById('operator-physics-stage'),
      quizStage: document.getElementById('quiz-stage'),
      quizOptions: document.getElementById('quiz-options'),
      quizCount: document.getElementById('quiz-count'),
      shadowStage: document.getElementById('shadow-stage'),
      opSunAngle: document.getElementById('op-sun-angle'),
      opShadowLength: document.getElementById('op-shadow-length'),
      btnResetSun: document.getElementById('btn-reset-sun'),
      // Shadow round handoff (levels 11-13): Guide-side live readouts + lock.
      guideShadowOps: document.getElementById('guide-shadow-ops'),
      btnGuideLockSun: document.getElementById('btn-guide-lock-sun'),
      gSunAngle: document.getElementById('g-sun-angle'),
      gShadowLength: document.getElementById('g-shadow-length'),
      gShadowDiff: document.getElementById('g-shadow-diff'),
      // Light & mirror rounds (16-20): same asymmetric split, mirror flavor.
      mirrorStage: document.getElementById('mirror-stage'),
      opMirrorAngle: document.getElementById('op-mirror-angle'),
      opBeamReach: document.getElementById('op-beam-reach'),
      btnResetMirror: document.getElementById('btn-reset-mirror'),
      guideMirrorOps: document.getElementById('guide-mirror-ops'),
      btnGuideLockMirror: document.getElementById('btn-guide-lock-mirror'),
      gMirrorAngle: document.getElementById('g-mirror-angle'),
      gBeamReach: document.getElementById('g-beam-reach'),
      gBeamDiff: document.getElementById('g-beam-diff'),
      // Inclined-ramp rounds (21-25): the mirror-round wire plan with cart flavor.
      rampStage: document.getElementById('ramp-stage'),
      opRampAngle: document.getElementById('op-ramp-angle'),
      opCartRun: document.getElementById('op-cart-run'),
      btnResetRamp: document.getElementById('btn-reset-ramp'),
      guideRampOps: document.getElementById('guide-ramp-ops'),
      btnGuideLockRamp: document.getElementById('btn-guide-lock-ramp'),
      gRampAngle: document.getElementById('g-ramp-angle'),
      gCartRun: document.getElementById('g-cart-run'),
      gCartDiff: document.getElementById('g-cart-diff'),
      modalStatsBox: document.getElementById('modal-stats-box'),
      opSurfaceName: document.getElementById('op-surface-name'),
      opFrictionCoeff: document.getElementById('op-friction-coeff'),
      opDynValue: document.getElementById('op-dyn-value'),
      opForceRange: document.getElementById('op-force-range'),
      opSliderDisplay: document.getElementById('op-slider-display'),
      btnApplyForce: document.getElementById('btn-apply-force'),
      btnResetCrate: document.getElementById('btn-reset-crate'),
      feedbackModal: document.getElementById('feedback-modal'),
      modalContentCard: document.getElementById('modal-content-card'),
      modalStampBadge: document.getElementById('modal-stamp-badge'),
      modalTitle: document.getElementById('modal-title'),
      modalIcon: document.getElementById('modal-icon'),
      modalMessage: document.getElementById('modal-message'),
      statAppliedForce: document.getElementById('stat-applied-force'),
      statTargetForce: document.getElementById('stat-target-force'),
      statTargetRow: document.getElementById('stat-target-row'),
      statTimeTaken: document.getElementById('stat-time-taken'),
      modalStarsBox: document.getElementById('modal-stars-box'),
      partnerStatusText: document.getElementById('partner-status-text'),
      btnModalRetry: document.getElementById('btn-modal-retry'),
      btnModalNext: document.getElementById('btn-modal-next'),
      btnModalSwapRoles: document.getElementById('btn-modal-swap-roles'),
      victoryModal: document.getElementById('victory-modal'),
      victoryStarsSummary: document.getElementById('victory-stars-summary'),
      btnPlayAgain: document.getElementById('btn-play-again'),
      notebookOverlay: document.getElementById('notebook-overlay'),
      notebookVocabList: document.getElementById('notebook-vocab-list'),
      btnOpenNotebook: document.getElementById('btn-open-notebook'),
      btnCloseNotebook: document.getElementById('btn-close-notebook'),
      leaderboardOverlay: document.getElementById('leaderboard-overlay'),
      leaderboardList: document.getElementById('leaderboard-list'),
      btnOpenLeaderboard: document.getElementById('btn-open-leaderboard'),
      btnCloseLeaderboard: document.getElementById('btn-close-leaderboard'),
      swapOverlay: document.getElementById('swap-overlay'),
      swapNewRole: document.getElementById('swap-new-role'),
      swapSubText: document.getElementById('swap-sub-text'),
      levelSelectGrid: document.getElementById('level-select-grid'),
      btnSkipLevelSelect: document.getElementById('btn-skip-level-select'),
      btnOpenAllLevels: document.getElementById('btn-open-all-levels')
    };
  }

  window.AppState = { createState, collectElements };
})();
