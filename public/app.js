/**
 * App controller: audio, co-op telemetry, scoring and reconnect handling.
 */

/**
 * Everything lives in bootGame(). It used to be a bare DOMContentLoaded
 * listener, but app.js is now injected by the Socket.IO loader in <head>, so it
 * can arrive after the parser has already finished — in which case that event
 * never fires again and the whole controller stayed dead. bootGame() therefore
 * runs on DOMContentLoaded when the document is still parsing, and right away
 * when it is not.
 */
function bootGame() {
  // Pixelarticons (iconify-icon) render themselves, so this is a no-op kept
  // so the existing call sites do not need to change.
  function refreshIcons() {}
  refreshIcons();

  // '' / undefined keeps the original same-origin behaviour; a configured
  // server (config.js or ?server=) lets a static host reach the co-op server.
  const socket = io(window.PHYSICS_WALKIE_SERVER || undefined);

  // App state
  const state = {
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

  // Demo jump: index.html?level=N skips the dashboard and dials that mission
  // as soon as the room is open. Range itself is final-checked server-side;
  // a bad value just surfaces the normal select_level_error toast.
  const urlLevel = parseInt(new URLSearchParams(window.location.search).get('level'), 10);
  if (Number.isInteger(urlLevel) && urlLevel >= 1) {
    state.startLevelOverride = urlLevel;
  }

  // socket.io hands us a new id after every reconnect, so keep the old one to
  // claim our seat back. Without this the player is silently locked out.
  socket.on('connect', () => {
    const previousId = state.prevSocketId;
    const rejoining = !!(state.roomId && state.role && previousId && previousId !== socket.id);
    state.prevSocketId = socket.id;

    if (rejoining) {
      socket.emit('join_room', { roomId: state.roomId, name: state.playerName, prevSocketId: previousId });
    } else if (!state.roomId) {
      hideReconnectOverlay();
    }
  });

  // ==================== SOUND SYNTHESIZER ====================
  // Lives in the public/sfx.js module.
  const sfx = new window.SoundFX(() => state.audioEnabled);
  const MissionUI = window.MissionUI; // shared mission screens (mission-ui.js)
  const { calculateStars, renderStars } = MissionUI;

  document.addEventListener('click', (e) => {
    if (e.target.closest('button')) sfx.playClick();
  });

  // ==================== PHYSICS & FX ====================
  // Fresh, HiDPI-scaled canvases + engine on every level/role change (no stale contexts)
  state.physicsEngine = window.createPhysicsEngine(true);
  state.effectsCannon = new window.VectorEffectsCannon('effects-canvas');

  // ==================== DOM ELEMENTS ====================
  const el = {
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
    levelSelectGrid: document.getElementById('level-select-grid'),
    btnSkipLevelSelect: document.getElementById('btn-skip-level-select'),
    btnOpenAllLevels: document.getElementById('btn-open-all-levels')
  };
  const notify = MissionUI.createNotifier(el.notificationBar);
  const missionTimer = MissionUI.createMissionTimer(el.levelTimerDisplay);

  // ==================== VIEW MANAGEMENT ====================
  function showView(viewId) {
    const views = [el.lobbyScreen, el.waitingScreen, el.gameScreen, el.levelSelectScreen];
    views.forEach(view => {
      if (view) { view.classList.remove('active'); view.classList.add('hidden'); }
    });
    const target = {
      'lobby': el.lobbyScreen,
      'waiting': el.waitingScreen,
      'game': el.gameScreen,
      'level-select': el.levelSelectScreen
    }[viewId];
    if (target) { target.classList.add('active'); target.classList.remove('hidden'); }
    refreshIcons();
  }

  function showNotification(msg, duration = 4000) {
    notify(msg, duration);
  }

  // ==================== PROGRESS TRACKER ====================
  function renderProgressTracker(current, total) {
    MissionUI.renderProgressTracker(el.stepsContainer, current, total);
    refreshIcons();
  }

  // ==================== TIMER ====================
  function startMissionTimer() {
    missionTimer.start();
  }

  function stopMissionTimer() {
    return missionTimer.stop();
  }

  // ==================== LATENCY PING ====================
  function startPingLoop() {
    if (state.pingInterval) clearInterval(state.pingInterval);
    if (el.latencyBadge) el.latencyBadge.classList.remove('hidden');
    state.pingInterval = setInterval(() => {
      socket.emit('ping_check', { sentAt: Date.now() });
    }, 3000);
  }

  socket.on('pong_check', (data) => {
    state.latencyMs = Date.now() - data.sentAt;
    if (el.latencyBadge) el.latencyBadge.textContent = `Connected (${state.latencyMs}ms)`;
  });

  // ==================== PARTNER STATUS ====================
  // High-frequency statuses (force dragging) are coalesced so the room does not
  // get a broadcast on every input event; state changes go out immediately.
  const THROTTLED_STATUSES = new Set(['adjusting_force', 'adjusting_sun', 'adjusting_mirror', 'adjusting_ramp']);

  function emitPartnerStatus(status, value) {
    const now = performance.now();
    if (THROTTLED_STATUSES.has(status) && now - state.lastStatusEmit < 100) return;
    state.lastStatusEmit = now;
    socket.emit('status_update', value === undefined ? { status } : { status, value });
  }

  socket.on('partner_status', (data) => {
    if (!el.partnerStatusPill) return;
    const roleLabel = data.role === 'guide' ? 'Guide' : 'Operator';
    const statusMap = {
      'adjusting_force': `${roleLabel} is setting the force`,
      'adjusting_sun': `${roleLabel} is moving the sun`,
      'adjusting_mirror': `${roleLabel} is tilting the mirror`,
      'adjusting_ramp': `${roleLabel} is tilting the ramp`,
      'reading_prompt': `${roleLabel} is reading the orders`,
      'idle': `${roleLabel} is ready`,
      'simulating': `${roleLabel} is running the lab`
    };
    const msg = statusMap[data.status] || `Partner: ${data.status}`;
    if (el.partnerStatusText) el.partnerStatusText.textContent = msg;
    else el.partnerStatusPill.textContent = msg;
    el.partnerStatusPill.classList.remove('hidden');
    if (data.status === 'idle') {
      setTimeout(() => el.partnerStatusPill.classList.add('hidden'), 3000);
    }
  });

  // ==================== OPERATOR VECTOR GHOST STREAM (30 FPS) ====================
  function streamGhostVector(force) {
    const now = performance.now();
    if (now - state.lastGhostEmit < 33) return; // ~30 FPS throttle
    state.lastGhostEmit = now;
    const eng = state.physicsEngine;
    socket.emit('vector_stream', {
      x: eng.state.crate.x,
      appliedForce: force != null ? force : eng.state.appliedForce,
      dragHandleX: eng.dragHandle.x,
      dragHandleY: eng.dragHandle.y
    });
  }

  socket.on('vector_ghost', (vector) => {
    if (state.role === 'guide') state.physicsEngine.renderGhostVector(vector);
  });

  // The Guide rebuilt its feed — replay the current scene so it is not blank.
  socket.on('state_request', () => {
    if (state.role !== 'operator') return;
    if (state.physicsEngine) state.physicsEngine.emitTelemetry(true);
    // Light stages too: without a replay the rebuilt Guide feed shows the
    // default scene and keeps CONFIRM & LOCK disabled until the next drag.
    if (state.shadowEngine) state.shadowEngine.emitShadowUpdate(true);
    if (state.mirrorEngine) state.mirrorEngine.emitMirrorUpdate(true);
    if (state.rampEngine) state.rampEngine.emitRampUpdate(true);
  });

  // ==================== LEVEL SELECT DASHBOARD ====================
  // The OPEN ALL button is a session-only test override: cards stay labelled
  // but every frequency becomes dialable — the server accepts the force flag
  // so a demonstrator can jump into level 11 without the campaign grind.
  function populateLevelGrid(data) {
    state.levelListData = data;
    MissionUI.renderLevelGrid(el.levelSelectGrid, (data.levels || []).map((lvl) => ({
      number: lvl.level_number,
      type: lvl.level_type,
      surface: lvl.surface_type,
      unlocked: state.openAllLevels || lvl.level_number <= data.unlockedLevels,
      stars: (data.levelStars && data.levelStars[lvl.level_number]) || 0,
      current: lvl.level_number === state.currentLevelNumber
    })), {
      onPick: (number) => socket.emit('select_level', { level_number: number, force: state.openAllLevels }),
      onLocked: (number) => showNotification(`Level ${number} is locked. Finish the missions before it first`)
    });
  }

  function requestLevelList() {
    socket.emit('level_list');
  }

  socket.on('level_list_data', (data) => {
    populateLevelGrid(data);
  });

  // Session-wide test override on the mission dashboard: repaint every card
  // unlocked; the force flag keeps the server accepting the dial-ins.
  if (el.btnOpenAllLevels) {
    el.btnOpenAllLevels.addEventListener('click', () => {
      state.openAllLevels = true;
      if (state.levelListData) populateLevelGrid(state.levelListData); // repaint from the cached list
      showNotification('TEST MODE: every mission frequency is open for this session.');
      sfx.playRogerBeep();
    });
  }

  socket.on('select_level_error', (data) => {
    sfx.playErrorThud();
    showNotification(data.message);
  });

  socket.on('stars_reported', (data) => {
    state.levelStars = data.levelStars || state.levelStars;
  });

  // ==================== RECONNECT OVERLAY ====================
  socket.on('partner_reconnecting', (data) => {
    sfx.playErrorThud();
    showReconnectOverlay(data.message);
  });

  socket.on('partner_reconnected', (data) => {
    hideReconnectOverlay();
    showNotification(`${data.role === 'guide' ? 'Guide' : 'Operator'} is back on the channel`, 3000);
    sfx.playRogerBeep();
    // The returning partner rebuilds their feed from scratch — replay the
    // current scene so their screen is not blank until the next state change.
    if (state.role === 'operator' && state.physicsEngine) {
      state.physicsEngine.emitTelemetry(true);
    }
  });

  socket.on('connect_error', () => {
    showReconnectOverlay('Connection lost. Attempting to reconnect...');
  });

  socket.on('disconnect', () => {
    if (state.roomId) {
      // Some transports null out socket.id before this fires; only overwrite
      // with a real id so the rejoin still has something to claim with.
      if (socket.id) state.prevSocketId = socket.id;
      showReconnectOverlay('Disconnected. Attempting to restore connection...');
      startReconnectProgress();
      state.reconnectTimeout = setTimeout(() => {
        hideReconnectOverlay();
        state.roomId = null;
        state.role = null;
        state.levelSelectShown = false;
        el.roomTag.classList.add('hidden');
        el.roleTag.classList.add('hidden');
        if (el.latencyBadge) el.latencyBadge.classList.add('hidden');
        showNotification('Could not reconnect. Returning to lobby.', 5000);
        showView('lobby');
      }, 12000);
    }
  });

  function showReconnectOverlay(message) {
    if (el.reconnectOverlay) {
      el.reconnectMsg.textContent = message || 'Reconnecting to partner...';
      el.reconnectOverlay.classList.remove('hidden');
    }
  }

  function startReconnectProgress() {
    const fill = document.getElementById('reconnect-progress-fill');
    if (!fill) return;
    fill.classList.remove('animating');
    void fill.offsetWidth; // force reflow to restart the CSS animation
    fill.classList.add('animating');
  }

  function hideReconnectOverlay() {
    if (el.reconnectOverlay) el.reconnectOverlay.classList.add('hidden');
    if (state.reconnectTimeout) { clearTimeout(state.reconnectTimeout); state.reconnectTimeout = null; }
  }

  // The X must never cancel the recovery logic: it only lifts the visual
  // block. The disconnect fallback timer keeps running, so if the connection
  // really returns the room replay still lands the player back in the mission.
  if (el.reconnectCloseBtn) {
    el.reconnectCloseBtn.addEventListener('click', () => {
      if (el.reconnectOverlay) el.reconnectOverlay.classList.add('hidden');
    });
  }

  // ==================== AUDIO TOGGLE ====================
  el.audioToggleBtn.addEventListener('click', () => {
    state.audioEnabled = !state.audioEnabled;
    el.audioIconBox.innerHTML = state.audioEnabled
      ? '<iconify-icon icon="pixelarticons:volume-2" class="ui-icon"></iconify-icon>'
      : '<iconify-icon icon="pixelarticons:volume-x" class="ui-icon"></iconify-icon>';
    el.audioStatusText.textContent = state.audioEnabled ? 'Sound on' : 'Sound off';
    refreshIcons();
    if (state.audioEnabled) sfx.playRogerBeep();
    if (!state.audioEnabled) {
      sfx.stopFriction();
    }
  });

  // ==================== LOBBY ACTIONS ====================
  // A phone that slept or switched networks can hold a socket that still
  // reports "connected" although the server dropped it; anything emitted on it
  // is lost and the tap seems to do nothing. Lobby requests therefore wait for
  // a reply, and when none comes they force a fresh connection and resend.
  const LOBBY_REPLY_MS = 6000;
  const LOBBY_ATTEMPTS = 3;
  let lobbyRequest = null;

  function setLobbyBusy(busy) {
    el.btnCreateRoom.disabled = busy;
    el.btnJoinRoom.disabled = busy;
  }

  function finishLobbyRequest() {
    if (!lobbyRequest) return;
    clearTimeout(lobbyRequest.timer);
    socket.off('connect', lobbyRequest.send);
    lobbyRequest = null;
    setLobbyBusy(false);
  }

  function sendLobbyRequest(event, payload) {
    if (lobbyRequest) return; // a double tap must not open two rooms
    const request = { attempts: 0, timer: null, send: null };
    request.send = () => {
      if (lobbyRequest !== request) return;
      // While offline nothing is emitted: the queued copy would arrive on
      // reconnect alongside the resend and open a second room.
      if (!socket.connected) {
        socket.once('connect', request.send);
        if (!socket.active) socket.connect();
        request.waited = true;
        return;
      }
      if (request.waited) {
        request.waited = false;
        showNotification('Radio server connected.', 1500);
      }
      request.attempts += 1;
      socket.emit(event, payload);
      clearTimeout(request.timer);
      request.timer = setTimeout(() => {
        if (lobbyRequest !== request) return;
        if (request.attempts >= LOBBY_ATTEMPTS) {
          finishLobbyRequest();
          showNotification('The radio server is not answering. Check your connection and try again.', 5000);
          return;
        }
        showNotification('Reconnecting to the radio server...', 3000);
        socket.once('connect', request.send);
        socket.disconnect().connect();
      }, LOBBY_REPLY_MS);
    };
    lobbyRequest = request;
    setLobbyBusy(true);
    // A free server sleeps when idle and needs up to a minute to wake: keep the
    // message up the whole time so the tap does not look ignored.
    if (!socket.connected) showNotification('Waking up the radio server. This can take up to 1 minute, please wait...', 90000);
    request.send();
  }

  el.btnCreateRoom.addEventListener('click', () => {
    sfx.init();
    const name = el.createNameInput.value.trim() || 'Echo Leader';
    state.playerName = name;
    sendLobbyRequest('create_room', { name });
  });

  el.btnJoinRoom.addEventListener('click', () => {
    sfx.init();
    const roomId = el.joinCodeInput.value.trim().toUpperCase();
    const name = el.joinNameInput.value.trim() || 'Field Agent';
    if (roomId.length !== 4) { showNotification('Please enter a valid 4-digit room code.'); return; }
    state.playerName = name;
    sendLobbyRequest('join_room', { roomId, name });
  });

  el.btnCopyCode.addEventListener('click', () => {
    if (state.roomId) {
      navigator.clipboard.writeText(state.roomId).then(() => {
        showNotification(`Room code "${state.roomId}" copied to clipboard.`);
      });
    }
  });

  // ==================== SOCKET: ROOM EVENTS ====================
  socket.on('room_created', (data) => {
    finishLobbyRequest();
    state.roomId = data.roomId;
    state.role = data.role;
    el.roomTag.classList.remove('hidden');
    el.roleTag.classList.remove('hidden');
    el.displayRoomCode.textContent = state.roomId;
    el.displayRole.textContent = 'Guide';
    el.waitingCodeDisplay.textContent = state.roomId;
    el.waitingGuideName.textContent = `${state.playerName} (You)`;
    showView('waiting');
    sfx.playRogerBeep();
    startPingLoop();
  });

  socket.on('room_joined', (data) => {
    finishLobbyRequest();
    state.roomId = data.roomId;
    state.role = data.role;
    el.roomTag.classList.remove('hidden');
    el.roleTag.classList.remove('hidden');
    el.displayRoomCode.textContent = state.roomId;
    el.displayRole.textContent = state.role === 'guide' ? 'Guide' : 'Operator';
    if (data.reconnected) {
      hideReconnectOverlay();
      showNotification('Back in your room', 3000);
    } else if (state.role === 'guide') {
      showView('waiting');
    }
    requestLevelList();
    sfx.playRogerBeep();
    startPingLoop();
  });

  socket.on('join_error', (data) => {
    finishLobbyRequest();
    sfx.playErrorThud();
    showNotification(data.message);
  });

  socket.on('room_update', (room) => {
    if (!el.slotOperator) return;
    const slot = el.slotOperator;
    const label = slot.querySelector('strong');
    if (room.hasOperator) {
      slot.classList.remove('empty');
      slot.classList.add('filled');
      if (label) label.textContent = room.operatorName || 'Connected';
    } else {
      slot.classList.remove('filled');
      slot.classList.add('empty');
      if (label) label.textContent = 'Waiting to connect...';
    }
  });

  // ==================== SOCKET: LEVEL START ====================
  socket.on('level_start', (level) => {
    state.levelData = level;
    state.currentLevelNumber = level.level_number;
    state.totalLevels = level.total_levels;
    state.levelErrors = 0;

    el.levelCounterDisplay.textContent = `Level ${level.level_number} of ${level.total_levels}`;
    el.levelConceptDisplay.textContent = level.physics_concept;
    renderProgressTracker(level.level_number, level.total_levels);
    // Show the mission dashboard once per room session before the first dispatch
    if (!state.levelSelectShown) {
      state.levelSelectShown = true;
      // ?level=N demo jump: skip the dashboard and dial straight into the
      // requested frequency (the select_level force flag clears the lock).
      if (state.startLevelOverride) {
        const target = state.startLevelOverride;
        state.startLevelOverride = null;
        socket.emit('select_level', { level_number: target, force: true });
        return;
      }
      state.levelData = level;
      state.currentLevelNumber = level.level_number;
      state.totalLevels = level.total_levels;
      requestLevelList();
      showView('level-select');
      return;
    }

    startMissionTimer();

    showView('game');
    sfx.playRogerBeep();
    el.feedbackModal.classList.add('hidden');
    el.victoryModal.classList.add('hidden');
    clearPendingEvaluation(); // a stale report must not resurface on the new level
    hideReconnectOverlay();

    socket.emit('status_update', { status: state.role === 'guide' ? 'reading_prompt' : 'idle' });
    state.lastStatusEmit = performance.now();
    if (el.btnOpenNotebook) el.btnOpenNotebook.classList.remove('hidden');

    // Rebuild the engine + canvases so no stale listeners/physics survive a level change
    sfx.stopFriction();
    state.lastShadowPacket = null; // the Guide's lock must wait for fresh footage
    state.lastMirrorPacket = null;
    state.lastRampPacket = null;
    state.forcePending = false;
    const authority = state.role === 'operator';
    const levelType = level.level_type || 'physics';
    if (levelType === 'shadow') {
      // Sun missions share no state with the force engine. Both players build
      // the shadow engine with asymmetric sight: the Operator drags BLIND
      // (no flag/pad on canvas — they can't finish the mission alone), while
      // the Guide's screen is the only one that draws the target pad and the
      // Guide alone holds the lock button. Server still judges.
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      state.physicsEngine = null;
      window.destroyShadowEngine();
      state.shadowEngine = window.createShadowEngine(authority, { showTarget: !authority });
      state.shadowEngine.setLevelData(level);
      wireShadowEngine();
    } else if (levelType === 'mirror') {
      // Mirror rounds mirror the same co-op rule: the Operator tilts blind,
      // only the Guide's screen draws the receiver pad, the Guide locks.
      window.destroyShadowEngine();
      state.shadowEngine = null;
      state.physicsEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = window.createMirrorEngine(authority, { showTarget: !authority });
      state.mirrorEngine.setLevelData(level);
      wireMirrorEngine();
    } else if (levelType === 'ramp') {
      // Ramp rounds run the same asymmetric split one more time: the Operator
      // drags the cart knob blind (no pad on their canvas), the Guide's screen
      // draws the landing pad from the brief and holds the lock button.
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      state.physicsEngine = null;
      window.destroyRampEngine();
      state.rampEngine = window.createRampEngine(authority, { showTarget: !authority });
      state.rampEngine.setLevelData(level);
      wireRampEngine();
    } else {
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      state.physicsEngine = window.createPhysicsEngine(authority);
      wireEngineAudio();
    }
    setRestartButtonLabel(levelType === 'physics');
    if (state.role === 'guide') renderGuideHUD(level);
    else if (state.role === 'operator') {
      if (levelType === 'quiz') renderQuizHUD(level);
      else if (levelType === 'shadow') renderShadowHUD(level);
      else if (levelType === 'mirror') renderMirrorHUD(level);
      else if (levelType === 'ramp') renderRampHUD(level);
      else renderOperatorHUD(level);
    }
    applyGuideShadowPresets(levelType);
    refreshIcons();

    // Ask the Operator to replay telemetry into the freshly built feed.
    if (state.role === 'guide') socket.emit('state_request');
  });

  function wireEngineAudio() {
    if (!state.physicsEngine) return;
    state.simStatusSent = false;
    state.physicsEngine.onFrameAudio = () => {
      sfx.updateFriction(state.physicsEngine.state.crate.vx, state.physicsEngine.state.surface.type);
    };
    state.physicsEngine.teardownAudio = () => sfx.stopFriction();
    state.physicsEngine.onPhysicsUpdate = (telemetry) => {
      if (state.role !== 'operator') return;
      socket.emit('physics_update', telemetry);
      // Announce "simulating" once on the transition, not on every 30 FPS packet.
      if (telemetry.isSimulating && !state.simStatusSent) {
        state.simStatusSent = true;
        emitPartnerStatus('simulating');
      } else if (!telemetry.isSimulating) {
        state.simStatusSent = false;
      }
    };
  }

  // ==================== SHADOW ENGINE & HUD ====================
  // Mirror of wireEngineAudio: the Operator's sun drag streams a 30 FPS
  // shadow_update packet (change-detected in the engine) plus a throttled
  // partner status, while the local readouts re-render per packet.
  function wireShadowEngine() {
    if (!state.shadowEngine) return;
    state.lastShadowZone = null;
    state.shadowEngine.onShadowUpdate = (telemetry) => {
      if (state.role === 'operator') {
        socket.emit('shadow_update', telemetry);
        if (telemetry.isDragging) emitPartnerStatus('adjusting_sun');
      }
      if (el.opSunAngle || el.opShadowLength) updateShadowReadouts();
    };
  }

  // ==================== MIRROR round wiring ====================
  // Mirror twin of the shadow wiring: the Operator tilts (30 FPS change
  // detection packets), the Guide's panels turn packets into radio-ready px
  // diffs against the pad that only their engine draws.
  function wireMirrorEngine() {
    if (!state.mirrorEngine) return;
    state.lastMirrorPacket = null;
    state.mirrorEngine.onMirrorUpdate = (telemetry) => {
      if (state.role === 'operator') {
        socket.emit('mirror_update', telemetry);
        if (telemetry.isDragging) emitPartnerStatus('adjusting_mirror');
      }
      updateMirrorReadouts();
    };
  }

  // Live mirror HUD on the Operator's stage header (tilt + ground reach).
  // Neutral on purpose, exactly like the shadow readouts: no zone colouring,
  // no snap cue — the receiver pad lives on the Guide's screen only.
  function updateMirrorReadouts() {
    MissionUI.paintLabReadouts('mirror', state.mirrorEngine, el);
  }

  function renderMirrorHUD(level) {
    el.operatorHud.classList.remove('hidden');
    el.guideHud.classList.add('hidden');
    el.opPhysicsStage.classList.add('hidden');
    el.quizStage.classList.add('hidden');
    el.shadowStage.classList.add('hidden');
    el.rampStage.classList.add('hidden');
    el.mirrorStage.classList.remove('hidden');
    setRestartButtonLabel(false);
    state.lastMirrorZone = null;
    updateMirrorReadouts();
  }

  // Ramp twin of the mirror/shadow HUD: the Operator's own stage is the ramp
  // canvas (no pad on it), the header tracks tilt + ground run instead of a
  // force dial. Neutral figures on purpose — the pad lives on the Guide's side.
  function renderRampHUD(level) {
    el.operatorHud.classList.remove('hidden');
    el.guideHud.classList.add('hidden');
    el.opPhysicsStage.classList.add('hidden');
    el.quizStage.classList.add('hidden');
    el.shadowStage.classList.add('hidden');
    el.mirrorStage.classList.add('hidden');
    el.rampStage.classList.remove('hidden');
    setRestartButtonLabel(false);
    state.lastRampZone = null;
    updateRampReadouts();
  }

  // Ramp twin of the shadow/mirror wiring: the Operator drags the cart knob
  // (30 FPS change-detected packets), the Guide's panels turn packets into
  // radio-ready px diffs against the pad only their engine draws.
  function wireRampEngine() {
    if (!state.rampEngine) return;
    state.lastRampPacket = null;
    state.rampEngine.onRampUpdate = (telemetry) => {
      if (state.role === 'operator') {
        socket.emit('ramp_update', telemetry);
        if (telemetry.isDragging) emitPartnerStatus('adjusting_ramp');
      }
      updateRampReadouts();
    };
  }

  // Live ramp HUD on the Operator's stage header (tilt + would-be ground run).
  // Neutral on purpose: no zone colouring, no snap cue — the landing pad is
  // the Guide's knowledge, a solo-minded Operator cannot finish on their own.
  function updateRampReadouts() {
    MissionUI.paintLabReadouts('ramp', state.rampEngine, el);
  }

  // The top strip's reset button restarts the mission for every stage;
  // "Reset Crate" only reads right on a force round.
  function setRestartButtonLabel(isCrateRound) {
    MissionUI.setRestartLabel(el.btnRestartLevel, isCrateRound);
  }

  // Live shadow HUD on the Operator's stage header (elevation + tip length).
  // Co-op figures stay NEUTRAL on purpose: no zone colouring, no "inside"
  // snap cue — the flag, the pad and the success state are the Guide's
  // knowledge, so a solo-minded Operator cannot finish a shadow mission that
  // never tells them where the flag stands.
  function updateShadowReadouts() {
    MissionUI.paintLabReadouts('shadow', state.shadowEngine, el);
  }

  // Engine has already been built in level_start (both roles need one: the
  // Operator drags, the Guide animates the feed); this only swaps the HUD.
  function renderShadowHUD(level) {
    el.operatorHud.classList.remove('hidden');
    el.guideHud.classList.add('hidden');
    el.opPhysicsStage.classList.add('hidden');
    el.quizStage.classList.add('hidden');
    el.mirrorStage.classList.add('hidden');
    el.rampStage.classList.add('hidden');
    el.shadowStage.classList.remove('hidden');
    setRestartButtonLabel(false);
    state.lastShadowZone = null;
    updateShadowReadouts();
  }

  // Guides keep force orders preset-deck; for the light stages the quick
  // transmit buttons swap to the orders that stage actually needs.
  function applyGuideShadowPresets(levelType) {
    const isShadow = levelType === 'shadow';
    const isMirror = levelType === 'mirror';
    const isRamp = levelType === 'ramp';
    const isQuiz = levelType === 'quiz';
    const presets = isQuiz ? {
      increase: '"Say the planets again!"',
      decrease: '"Which planets are wrong?"',
      pull_right: '"Think about the Sun!"',
      ready: '"Pick your planet now, over!"'
    } : isMirror ? {
      increase: '"Flatten the mirror!"',
      decrease: '"Steepen the mirror!"',
      pull_right: '"Tilt past 45° to flip the light!"',
      ready: '"Hold that tilt, locking in now, over!"'
    } : isShadow ? {
      increase: '"Move the sun higher!"',
      decrease: '"Move the sun lower!"',
      pull_right: '"Push the sun the other way!"',
      ready: '"Hold it there, locking in now, over!"'
    } : isRamp ? {
      increase: '"Steepen the ramp!"',
      decrease: '"Flatten the ramp!"',
      pull_right: '"Hold the cart steady!"',
      ready: '"Hold the board there, locking the release, over!"'
    } : {
      increase: '"Increase the force!"',
      decrease: '"Decrease the force!"',
      pull_right: '"Apply force to the right!"',
      ready: '"Apply the force now, over!"'
    };
    document.querySelectorAll('.radio-preset-btn').forEach((btn) => {
      if (!btn.dataset.defaultLabel) btn.dataset.defaultLabel = btn.textContent;
      btn.textContent = presets[btn.getAttribute('data-preset')] || btn.dataset.defaultLabel;
    });
  }

  // ==================== GUIDE HUD ====================
  function renderGuideHUD(level) {
    el.guideHud.classList.remove('hidden');
    el.operatorHud.classList.add('hidden');

    const prompt = level.guide_data.radio_prompt;
    el.guideRadioPrompt.textContent = prompt;
    sfx.playRadioStatic();

    el.guideHintsContainer.innerHTML = '';
    if (level.guide_data.hints) {
      level.guide_data.hints.forEach(hint => {
        const span = document.createElement('span');
        span.className = 'hint-pill';
        span.textContent = hint;
        el.guideHintsContainer.appendChild(span);
      });
    }

    el.guideVocabContainer.innerHTML = '';
    if (level.guide_data.vocab) {
      Object.assign(state.allVocab, level.guide_data.vocab);

      Object.entries(level.guide_data.vocab).forEach(([en, tr]) => {
        const card = document.createElement('div');
        card.className = 'vocab-card elastic-btn';
        card.innerHTML = `
          <span class="vocab-en">${en}</span>
          <span class="vocab-tr">${tr}</span>
        `;
        card.addEventListener('click', () => sendRadioMessage(`Vocabulary Tip: "${en}" means "${tr}"`));
        el.guideVocabContainer.appendChild(card);
      });
    }

    const lvlType = level.level_type || 'physics';
    const isShadow = lvlType === 'shadow';
    const isMirror = lvlType === 'mirror';
    const isRamp = lvlType === 'ramp';
    if (!isShadow && !isMirror) {
      // Sync the surveillance feed's night-vision palette with the real surface
      if (state.physicsEngine && state.physicsEngine.state && state.physicsEngine.state.surface) {
        state.physicsEngine.state.surface.type = level.surface_type || 'ice';
        if (level.friction_coefficient != null) {
          state.physicsEngine.state.surface.frictionCoeff = level.friction_coefficient;
        }
      }

      // The stage header badges are shared markup driven by renderOperatorHUD,
      // so the Guide's feed would show the previous level's surface forever.
      // Physics rounds carry those fields in the payload; exam + shadow rounds
      // hide the stage entirely, so they only need the deck swap below.
      if (lvlType !== 'quiz' && level.surface_type) {
        const sName = level.surface_type.charAt(0).toUpperCase() + level.surface_type.slice(1);
        el.opSurfaceName.querySelector('span').textContent = `Surface: ${sName}`;
        el.opFrictionCoeff.textContent = `Friction (μ) ${level.friction_coefficient.toFixed(2)}`;
      }
    }

    const sTitle = lvlType === 'quiz' ? 'Space exam'
      : isShadow ? 'Shadow mission'
      : isMirror ? 'Light and mirror'
      : isRamp ? 'Inclined ramp'
      : level.surface_type ? level.surface_type.charAt(0).toUpperCase() + level.surface_type.slice(1) + ' surface' : 'Field mission';
    el.miniSurfaceLabel.textContent = sTitle;
    el.miniForceLabel.textContent = isShadow || isMirror || isRamp ? '--' : '0.0 N';
    el.miniStatusLabel.textContent = 'Standby';
    if (el.miniForceCaption) {
      // Light stages stream their own live figure under the force slot.
      if (!el.miniForceCaption.dataset.defaultLabel) el.miniForceCaption.dataset.defaultLabel = el.miniForceCaption.textContent;
      el.miniForceCaption.textContent = isShadow ? 'Sun elevation' : isMirror ? 'Mirror tilt' : isRamp ? 'Cart tilt' : el.miniForceCaption.dataset.defaultLabel;
    }

    if (el.btnOpenNotebook) el.btnOpenNotebook.classList.remove('hidden');

    addGuideLogItem('system', `Mission ${level.level_number} orders received`);
    refreshIcons();

    // On exam rounds the Guide has no live footage to watch: hide the CRT
    // monitor (a frozen previous-level feed with flickering scanlines looks
    // broken) and keep the question in the radio panel where it belongs. The
    // exam deck lives in the Operator's panel, so the Guide's side stays clean.
    // Shadow rounds DO stream footage (the Operator's sun drag), so the CRT
    // monitor stays on for them — the deck below is only force-specific.
    if (el.guideMonitorFrame) el.guideMonitorFrame.classList.toggle('hidden', lvlType === 'quiz');

    // Guide's shadow panel: visible only for levels 11-13, disarmed until the
    // first Operator packet streams in (no confirming a sun never seen).
    if (el.guideShadowOps) el.guideShadowOps.classList.toggle('hidden', !isShadow);
    if (isShadow) {
      state.lastShadowPacket = null;
      if (el.btnGuideLockSun) el.btnGuideLockSun.disabled = true;
      if (el.gSunAngle) el.gSunAngle.textContent = '--';
      if (el.gShadowLength) {
        el.gShadowLength.textContent = '-- steps';
        el.gShadowLength.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gShadowLength.classList.add('shadow-inside');
      }
      if (el.gShadowDiff) {
        el.gShadowDiff.textContent = 'Waiting for feed';
        el.gShadowDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gShadowDiff.classList.add('shadow-inside');
      }
      addGuideLogItem('system', `Shadow feed live: only you see the flag. Read its distance to the Operator`);
    } else {
      state.lastShadowPacket = null;
      if (el.btnGuideLockSun) el.btnGuideLockSun.disabled = true;
    }

    // Guide's mirror panel: the same rules for levels 16-20.
    if (el.guideMirrorOps) el.guideMirrorOps.classList.toggle('hidden', !isMirror);
    if (isMirror) {
      state.lastMirrorPacket = null;
      if (el.btnGuideLockMirror) el.btnGuideLockMirror.disabled = true;
      if (el.gMirrorAngle) el.gMirrorAngle.textContent = '--';
      if (el.gBeamReach) {
        el.gBeamReach.textContent = '-- steps';
        el.gBeamReach.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gBeamReach.classList.add('shadow-inside');
      }
      if (el.gBeamDiff) {
        el.gBeamDiff.textContent = 'Waiting for feed';
        el.gBeamDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gBeamDiff.classList.add('shadow-inside');
      }
      addGuideLogItem('system', 'Mirror feed live: only you see the receiver pad. Read its distance to the Operator');
    } else {
      state.lastMirrorPacket = null;
      if (el.btnGuideLockMirror) el.btnGuideLockMirror.disabled = true;
    }

    // Guide's ramp panel: the same rules for levels 21-25.
    if (el.guideRampOps) el.guideRampOps.classList.toggle('hidden', !isRamp);
    if (isRamp) {
      state.lastRampPacket = null;
      if (el.btnGuideLockRamp) el.btnGuideLockRamp.disabled = true;
      if (el.gRampAngle) el.gRampAngle.textContent = '--';
      if (el.gCartRun) {
        el.gCartRun.textContent = '-- steps';
        el.gCartRun.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gCartRun.classList.add('shadow-inside');
      }
      if (el.gCartDiff) {
        el.gCartDiff.textContent = 'Waiting for feed';
        el.gCartDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
        el.gCartDiff.classList.add('shadow-inside');
      }
      addGuideLogItem('system', 'Ramp feed live: only you see the landing pad. Read its distance to the Operator');
    } else {
      state.lastRampPacket = null;
      if (el.btnGuideLockRamp) el.btnGuideLockRamp.disabled = true;
    }

    if (lvlType === 'quiz' || isShadow || isMirror || isRamp) {
      el.opPhysicsStage.classList.add('hidden');
      el.quizStage.classList.add('hidden');
      el.shadowStage.classList.add('hidden');
      el.mirrorStage.classList.add('hidden');
      el.rampStage.classList.add('hidden');
      return;
    }
    el.opPhysicsStage.classList.remove('hidden');
    el.quizStage.classList.add('hidden');
    el.shadowStage.classList.add('hidden');
    el.mirrorStage.classList.add('hidden');
    el.rampStage.classList.add('hidden');
  }

  // ==================== OPERATOR HUD ====================
  function renderOperatorHUD(level) {
    el.operatorHud.classList.remove('hidden');
    el.guideHud.classList.add('hidden');
    el.opPhysicsStage.classList.remove('hidden');
    el.quizStage.classList.add('hidden');
    el.shadowStage.classList.add('hidden');
    el.mirrorStage.classList.add('hidden');
    el.rampStage.classList.add('hidden');

    const sName = level.surface_type.charAt(0).toUpperCase() + level.surface_type.slice(1);
    el.opSurfaceName.querySelector('span').textContent = `Surface: ${sName}`;
    el.opFrictionCoeff.textContent = `Friction (μ) ${level.friction_coefficient.toFixed(2)}`;
    el.opForceRange.value = 0;
    setDynReadout(0);
    state.lastDynWhole = 0;

    state.physicsEngine.setLevelData(level);
    // Pre-shot target data drives the snap cue + force-zone coloring
    if (level.target_force != null) {
      state.physicsEngine.state.targetForce = level.target_force;
      state.physicsEngine.targetForce = level.target_force;
    }
    if (level.tolerance != null) {
      state.physicsEngine.state.tolerance = level.tolerance;
      state.physicsEngine.tolerance = level.tolerance;
    }
  }

  // ==================== SPACE EXAM HUD (QUIZ LEVELS) ====================
  // Levels 6-10 ask a planet question instead of a force run: the Guide holds
  // the English question, the Operator only sees the four candidates and sends
  // an answer, and the server judges it the same way it judges a force shot.
  function renderQuizHUD(level) {
    el.operatorHud.classList.remove('hidden');
    el.guideHud.classList.add('hidden');
    el.opPhysicsStage.classList.add('hidden');
    el.quizStage.classList.remove('hidden');
    el.shadowStage.classList.add('hidden');
    el.mirrorStage.classList.add('hidden');
    el.rampStage.classList.add('hidden');

    const options = level.quiz_options || [];
    state.quizLocked = false;
    if (el.quizCount) el.quizCount.textContent = String(options.length);
    el.quizOptions.innerHTML = '';

    options.forEach((option) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-option-btn elastic-btn';
      // Each candidate gets its own pixel-art sprite with its name printed
      // right underneath it (shared module), so planets can't be mixed up.
      if (typeof window.PW_applyPlanetOption === 'function') {
        // Shared module adds the sprite AND the label.
        window.PW_applyPlanetOption(btn, option);
      } else {
        btn.innerHTML = '<iconify-icon icon="pixelarticons:planet" class="quiz-option-icon"></iconify-icon>';
        const name = document.createElement('span');
        name.className = 'quiz-option-name';
        name.textContent = option;
        btn.appendChild(name);
      }
      btn.addEventListener('click', () => {
        if (state.quizLocked) return;
        state.quizLocked = true;
        btn.classList.add('selected');
        sfx.playRogerBeep();
        socket.emit('submit_answer', { answer: option });
      });
      el.quizOptions.appendChild(btn);
    });
  }

  // Networked telemetry → Guide's CRT feed. The engine renders it from its own
  // animation loop, so packets only update state (labels still track instantly).
  socket.on('physics_update', (telemetry) => {
    if (state.role !== 'guide' || !state.physicsEngine) return;
    state.physicsEngine.pushTelemetry(telemetry);
    // The crate has come to rest: this attempt's report can be shown now.
    if (telemetry.simFinished) revealPendingEvaluation();
    const forceLabel = `${telemetry.appliedForce.toFixed(1)} N`;
    const statusLabel = telemetry.isSimulating ? 'In Motion' : (telemetry.simFinished ? 'Stopped' : 'Ready');
    if (el.miniForceLabel.textContent !== forceLabel) el.miniForceLabel.textContent = forceLabel;
    if (el.miniStatusLabel.textContent !== statusLabel) el.miniStatusLabel.textContent = statusLabel;
  });

  /**
   * Radio wording for a tip vs the pad, measured ALONG the throw: "short"
   * means between the origin (pole / mirror pivot) and the pad, "long" means
   * past it. Comparing raw x against the pad edges called a west-side flag's
   * short shadow "LONG" (and vice versa) on every west mission.
   */
  function padDiff(tipX, target, originX) {
    const dir = Math.sign(target.x - originX) || 1;
    const half = target.width / 2;
    const off = (tipX - target.x) * dir; // < 0 short of the pad, > 0 past it
    if (off < -half) return { text: `${Math.round(-off - half)} steps short`, cls: 'shadow-short' };
    if (off > half) return { text: `${Math.round(off - half)} steps long`, cls: 'shadow-long' };
    return { text: 'On the pad', cls: 'shadow-inside' };
  }

  // Shadow missions: the Operator's sun position streams into the Guide's CRT
  // feed (the shadow engine LERPs toward the packet), the telemetry bar tracks
  // the sun elevation instead of a force dial, and the Guide's shadow panel
  // turns the raw packet into radio-ready words: how many px the tip is short
  // or long of the flag, or ON THE PAD — plus the snap cue when it lands.
  socket.on('shadow_update', (telemetry) => {
    if (state.role !== 'guide' || !state.shadowEngine) return;
    state.shadowEngine.pushTelemetry(telemetry);

    const elevLabel = `${Math.round(telemetry.elevation)}°`;
    const statusLabel = telemetry.isDragging ? 'Moving Sun' : 'Ready';
    if (el.miniForceLabel.textContent !== elevLabel) el.miniForceLabel.textContent = elevLabel;
    if (el.miniStatusLabel.textContent !== statusLabel) el.miniStatusLabel.textContent = statusLabel;

    // GUIDE-ONLY live meters. The Operator's payload says nothing about where
    // the flag is; this panel is the Guide's portable know-all, fed by the
    // streamed tip compared against the local (true) pad geometry.
    state.lastShadowPacket = telemetry;
    const eng = state.shadowEngine;
    const t = eng.state.target;
    const pole = eng.state.pole;
    // Re-derive the tip from the packet's sun exactly the way the server
    // judges a lock (clampSun + shadowTip on the same coordinates), so the
    // panel's verdict and the lock's verdict cannot disagree at the band edge.
    const SE = window.ShadowEval;
    const judgedSun = SE ? SE.clampSun(telemetry.sunX, telemetry.sunY) : null;
    const tipX = SE
      ? SE.shadowTip(judgedSun.x, judgedSun.y, pole.x, pole.height).tipX
      : (telemetry.tipX != null ? telemetry.tipX : eng.shadowTipX());
    const toFlag = Math.sign(t.x - pole.x) || 1;

    let { text: diffText, cls: diffClass } = padDiff(tipX, t, pole.x);
    // Same rule as shadow-eval: a real shadow behind the pole is aimed away.
    if (Math.abs(tipX - pole.x) > 2 && (tipX - pole.x) * toFlag < 0) {
      diffText = 'Wrong side';
      diffClass = 'shadow-short';
    }

    if (el.gShadowDiff) {
      if (el.gShadowDiff.textContent !== diffText) el.gShadowDiff.textContent = diffText;
      el.gShadowDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      el.gShadowDiff.classList.add(diffClass);
    }
    if (el.gSunAngle) el.gSunAngle.textContent = elevLabel;
    if (el.gShadowLength) {
      const len = Math.round(Math.abs(tipX - eng.state.pole.x));
      if (el.gShadowLength.textContent !== `${len} steps`) el.gShadowLength.textContent = `${len} steps`;
    }

    // Live footage is flowing: the Guide may confirm a lock.
    if (el.btnGuideLockSun) el.btnGuideLockSun.disabled = false;

    // Snap cue when the tip enters the pad — the Guide's "that's the spot".
    if (state.lastShadowZone !== diffClass) {
      if (diffClass === 'shadow-inside' && !telemetry.isDragging) sfx.playTargetSnap();
      state.lastShadowZone = diffClass;
    }
  });

  // Mirror missions: the Operator's strip tilt streams into the Guide's CRT
  // feed, and the Guide's panel wordifies it: how many px of ground the light
  // is short/long of the receiver, OFF COURSE when it never lands, plus the
  // snap cue when the spot finds the pad.
  socket.on('mirror_update', (telemetry) => {
    if (state.role !== 'guide' || !state.mirrorEngine) return;
    state.mirrorEngine.pushTelemetry(telemetry);

    const angleLabel = `${Math.round(telemetry.angle)}°`;
    const statusLabel = telemetry.isDragging ? 'Tilting Mirror' : 'Ready';
    if (el.miniForceLabel.textContent !== angleLabel) el.miniForceLabel.textContent = angleLabel;
    if (el.miniStatusLabel.textContent !== statusLabel) el.miniStatusLabel.textContent = statusLabel;

    // GUIDE-ONLY live meters, packet-driven: the tilt compares against the
    // local (true) pad geometry.
    state.lastMirrorPacket = telemetry;
    const eng = state.mirrorEngine;
    const t = eng.state.target;
    const pivot = eng.state.pivot;
    // Judge the packet's (rounded) tilt with mirror-eval like the server does;
    // the Operator's tipX comes from the unrounded tilt and could sit a few px
    // off on the razor-thin pads.
    const ME = window.MirrorEval;
    const beam = ME
      ? ME.beamTip(pivot.x, pivot.y, ME.clampAngle(telemetry.angle))
      : { landed: telemetry.tipX > 0, tipX: telemetry.tipX };
    const toPad = Math.sign(t.x - pivot.x) || 1;
    const onCourse = beam.landed && (beam.tipX - pivot.x) * toPad >= 0;

    let diffText = 'Off course';
    let diffClass = 'shadow-long';
    if (onCourse) {
      ({ text: diffText, cls: diffClass } = padDiff(beam.tipX, t, pivot.x));
    }

    if (el.gBeamDiff) {
      if (el.gBeamDiff.textContent !== diffText) el.gBeamDiff.textContent = diffText;
      el.gBeamDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      el.gBeamDiff.classList.add(diffClass);
    }
    if (el.gMirrorAngle) el.gMirrorAngle.textContent = angleLabel;
    if (el.gBeamReach) {
      const reachLabel = beam.landed ? `${Math.round(Math.abs(beam.tipX - pivot.x))} steps` : 'OFF';
      if (el.gBeamReach.textContent !== reachLabel) el.gBeamReach.textContent = reachLabel;
    }

    // Live footage is flowing: the Guide may confirm a lock.
    if (el.btnGuideLockMirror) el.btnGuideLockMirror.disabled = false;

    // Snap cue when the spot enters the pad.
    if (state.lastMirrorZone !== diffClass) {
      if (diffClass === 'shadow-inside' && !telemetry.isDragging) sfx.playTargetSnap();
      state.lastMirrorZone = diffClass;
    }
  });

  // Ramp missions: the Operator's cart tilt streams into the Guide's CRT feed,
  // and the Guide's panel wordifies it exactly like the mirror feed: how many
  // px the cart's park point is short/long of the pad, STUCK ON THE BOARD when
  // the slope never beat friction (run = 0), plus the snap cue when it lands.
  socket.on('ramp_update', (telemetry) => {
    if (state.role !== 'guide' || !state.rampEngine) return;
    state.rampEngine.pushTelemetry(telemetry);

    const angleLabel = `${Math.round(telemetry.angle)}°`;
    const statusLabel = telemetry.isDragging ? 'Tilting Ramp' : 'Ready';
    if (el.miniForceLabel.textContent !== angleLabel) el.miniForceLabel.textContent = angleLabel;
    if (el.miniStatusLabel.textContent !== statusLabel) el.miniStatusLabel.textContent = statusLabel;

    // GUIDE-ONLY live meters, packet-driven: the cart's park tick compares
    // against the local (true) pad geometry from the brief.
    state.lastRampPacket = telemetry;
    const eng = state.rampEngine;
    const t = eng.state.target;
    // Same packet-judged tip as the server's submit_ramp (rounded tilt).
    const RE = window.RampEval;
    const run = RE ? RE.runOut(telemetry.angle, eng.modelData()) : Math.max(0, telemetry.tipX - eng.state.baseX);

    let diffText = 'Stuck on the board';
    let diffClass = 'shadow-short';
    let runLabel = 'Stuck';
    if (run > 0) {
      runLabel = `${Math.round(run)} steps`;
      ({ text: diffText, cls: diffClass } = padDiff(eng.state.baseX + run, t, eng.state.baseX));
    }

    if (el.gCartDiff) {
      if (el.gCartDiff.textContent !== diffText) el.gCartDiff.textContent = diffText;
      el.gCartDiff.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      el.gCartDiff.classList.add(diffClass);
    }
    if (el.gRampAngle) el.gRampAngle.textContent = angleLabel;
    if (el.gCartRun) {
      if (el.gCartRun.textContent !== runLabel) el.gCartRun.textContent = runLabel;
    }

    // Live footage is flowing: the Guide may confirm a lock.
    if (el.btnGuideLockRamp) el.btnGuideLockRamp.disabled = false;

    // Snap cue when the park tick enters the pad.
    if (state.lastRampZone !== diffClass) {
      if (diffClass === 'shadow-inside' && !telemetry.isDragging) sfx.playTargetSnap();
      state.lastRampZone = diffClass;
    }
  });

  // ==================== SLIDER & CANVAS SYNC ====================
  function setDynReadout(force) {
    MissionUI.setDynReadout(el, state, force);
  }

  // Force-zone coloring: amber under-force / emerald in range / terracotta
  // over-force. The zone comes from where the crate will actually STOP
  // (physics-eval.js), so "green" here is exactly what the server calls a
  // success — the dial can no longer look correct on a shot that misses.
  function applyForceZoneUI(force) {
    MissionUI.applyForceZone(el, state.physicsEngine, force, sfx);
  }

  el.opForceRange.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    setDynReadout(val);
    state.physicsEngine.setAppliedForce(val);
    applyForceZoneUI(val);
    sfx.playSpringTension(300 + val * 20);
    emitPartnerStatus('adjusting_force', val);
    streamGhostVector(val);
  });

  window.addEventListener('physicsForceChange', (e) => {
    const force = e.detail.force;
    el.opForceRange.value = force;
    setDynReadout(force);
    applyForceZoneUI(force);
    sfx.playSpringTension(300 + force * 20);
    emitPartnerStatus('adjusting_force', force);
    streamGhostVector(force);
  });

  // ==================== OPERATOR CONTROLS ====================
  el.btnApplyForce.addEventListener('click', () => {
    const eng = state.physicsEngine;
    if (eng && eng.state.isSimulating) return; // the previous shot is still sliding
    // A double click used to send two shots before the first verdict came
    // back; the server counted both, so one miss cost two errors (stars).
    if (state.forcePending) return;
    const force = eng.state.appliedForce;
    if (force <= 0) { showNotification('Please drag the vector arrow or dial to apply a force first.'); return; }
    state.forcePending = true;
    sfx.playRogerBeep();
    socket.emit('submit_force', { force });
    emitPartnerStatus('simulating');
    state.simStatusSent = true;
  });

  el.btnResetCrate.addEventListener('click', () => {
    state.physicsEngine.resetCrate();
    el.opForceRange.value = 0;
    state.lastDynWhole = 0;
    setDynReadout(0);
    applyForceZoneUI(0);
    emitPartnerStatus('idle');
  });

  // ==================== SHADOW CONTROLS ====================
  // Locking the sun is instant (no crate animation): the server judges with
  // shadow-eval.js and emits evaluation_result with mode 'shadow', which both
  // players show like a quiz report.
  //
  // Co-op role split: the Operator's panel shows only Reset. The Guide
  // confirms from their panel, using the raw coordinates of the Operator's
  // last streamed packet — the exact sun the server clamps and judges, so
  // screens and verdict cannot disagree.
  if (el.btnGuideLockSun) {
    el.btnGuideLockSun.addEventListener('click', () => {
      const packet = state.lastShadowPacket;
      if (!packet) {
        addGuideLogItem('system', 'No telemetry yet. Ask the Operator to move the sun first');
        return;
      }
      sfx.playRogerBeep();
      emitPartnerStatus('simulating');
      addGuideLogItem('guide', 'Confirming the shadow line... locking the sun, over!');
      socket.emit('submit_sun', { sunX: packet.sunX, sunY: packet.sunY });
      // One verdict per lock: a double click would be judged (and counted
      // as an error) twice. The next telemetry packet re-arms the button.
      el.btnGuideLockSun.disabled = true;
    });
  }

  window.addEventListener('shadowSunMove', (e) => {
    if (!state.shadowEngine) return;
    sfx.playSpringTension(300 + (260 - e.detail.sunY) * 4);
  });

  // Clicking reset only makes sense where a stage engine is live; the guard
  // also keeps a Guide misclick from wobbling their feed's local state.
  el.btnResetSun.addEventListener('click', () => {
    if (!state.shadowEngine || !state.shadowEngine.isAuthority) return;
    state.shadowEngine.resetSun();
    state.lastShadowZone = null;
    updateShadowReadouts();
    emitPartnerStatus('idle');
  });

  // Guide-side CONFIRM & LOCK for mirror rounds — same radio-confirmation
  // flow as the shadow lock, fed by the Operator's last relayed tilt packet.
  if (el.btnGuideLockMirror) {
    el.btnGuideLockMirror.addEventListener('click', () => {
      const packet = state.lastMirrorPacket;
      if (!packet) {
        addGuideLogItem('system', 'No telemetry yet. Ask the Operator to tilt the mirror');
        return;
      }
      sfx.playRogerBeep();
      emitPartnerStatus('simulating');
      addGuideLogItem('guide', 'Confirming the bounce line... locking the tilt, over!');
      socket.emit('submit_mirror', { angle: packet.angle });
      el.btnGuideLockMirror.disabled = true; // re-armed by the next packet
    });
  }

  el.btnResetMirror.addEventListener('click', () => {
    if (!state.mirrorEngine || !state.mirrorEngine.isAuthority) return;
    state.mirrorEngine.resetMirror();
    state.lastMirrorZone = null;
    updateMirrorReadouts();
    emitPartnerStatus('idle');
  });

  // Drag feedback sound while the strip tilts (frequency tracks the tilt).
  window.addEventListener('mirrorMove', (e) => {
    if (!state.mirrorEngine) return;
    sfx.playSpringTension(300 + (e.detail.angle + 84) * 4);
  });

  // ==================== RAMP CONTROLS ====================
  // Guide-side CONFIRM & LOCK for ramp rounds — same radio-confirmation flow
  // as the mirror lock, fed by the Operator's last relayed tilt packet so the
  // judged tilt is exactly the tilt their screen animated.
  if (el.btnGuideLockRamp) {
    el.btnGuideLockRamp.addEventListener('click', () => {
      const packet = state.lastRampPacket;
      if (!packet) {
        addGuideLogItem('system', 'No telemetry yet. Ask the Operator to tilt the ramp');
        return;
      }
      sfx.playRogerBeep();
      emitPartnerStatus('simulating');
      addGuideLogItem('guide', 'Confirming the coast line... locking the release, over!');
      socket.emit('submit_ramp', { angle: packet.angle });
      el.btnGuideLockRamp.disabled = true; // re-armed by the next packet
    });
  }

  el.btnResetRamp.addEventListener('click', () => {
    if (!state.rampEngine || !state.rampEngine.isAuthority) return;
    state.rampEngine.resetRamp();
    state.lastRampZone = null;
    updateRampReadouts();
    emitPartnerStatus('idle');
  });

  // Drag feedback sound while the board tilts (frequency tracks the tilt).
  window.addEventListener('rampMove', (e) => {
    if (!state.rampEngine) return;
    sfx.playSpringTension(300 + (e.detail.angle + 84) * 4);
  });

  el.btnRestartLevel.addEventListener('click', () => {
    socket.emit('restart_level');
  });

  // ==================== EVALUATION RESULT ====================
  // A second submit must not queue a stale modal behind the first one.
  let onSimulationComplete = null;

  // The Guide's crate lives on the Operator's canvas: its own main canvas is
  // hidden, so updatePhysics() — and with it `simulationComplete` — never runs.
  // Waiting on that event left the Guide without a level report (and without a
  // "Next Level" button) for the whole campaign, so it waits for the Operator's
  // telemetry to report the crate stopped instead, with a timeout as a backstop
  // in case the partner drops mid-slide.
  const GUIDE_REPORT_TIMEOUT_MS = 9000;
  let pendingEvaluation = null;
  let pendingEvalTimer = null;

  function clearPendingEvaluation() {
    pendingEvaluation = null;
    if (pendingEvalTimer) { clearTimeout(pendingEvalTimer); pendingEvalTimer = null; }
  }

  function revealPendingEvaluation() {
    if (!pendingEvaluation) return;
    const evaluation = pendingEvaluation;
    clearPendingEvaluation();
    showEvaluationModal(evaluation);
  }

  socket.on('evaluation_result', (evaluation) => {
    state.forcePending = false;
    if (state.physicsEngine && state.physicsEngine.state.isSimulating) return;

    if (evaluation.outcome !== 'success') {
      state.levelErrors++;
    }

    // Shadow, mirror, exam + ramp rounds have no crate to animate: both
    // players get the verdict now. The Operator's sun/strip/cart keeps its
    // verdict ring via applyOutcome.
    if (evaluation.mode === 'quiz' || evaluation.mode === 'shadow' || evaluation.mode === 'mirror' || evaluation.mode === 'ramp') {
      if (evaluation.mode === 'shadow' && state.role === 'operator' && state.shadowEngine) {
        state.shadowEngine.applyOutcome(evaluation.outcome);
      }
      if (evaluation.mode === 'mirror' && state.role === 'operator' && state.mirrorEngine) {
        state.mirrorEngine.applyOutcome(evaluation.outcome);
      }
      if (evaluation.mode === 'ramp' && state.role === 'operator' && state.rampEngine) {
        state.rampEngine.applyOutcome(evaluation.outcome);
      }
      showEvaluationModal(evaluation);
      return;
    }

    if (state.role === 'guide') {
      if (pendingEvaluation) return; // one report per attempt
      pendingEvaluation = evaluation;
      pendingEvalTimer = setTimeout(revealPendingEvaluation, GUIDE_REPORT_TIMEOUT_MS);
      return;
    }

    state.physicsEngine.launchSimulation(evaluation);

    if (onSimulationComplete) window.removeEventListener('simulationComplete', onSimulationComplete);
    onSimulationComplete = () => {
      window.removeEventListener('simulationComplete', onSimulationComplete);
      onSimulationComplete = null;
      showEvaluationModal(evaluation);
    };
    window.addEventListener('simulationComplete', onSimulationComplete);
  });

  // ==================== EVALUATION MODAL ====================
  // Shared screens live in mission-ui.js. Non-success reports for the light
  // rounds: the radio feedback stands on its own for the blind Operator
  // (numbers would leak how far to travel next), while the Guide — who sees
  // the pad and reads the brief — gets the measured figures to relay aloud.
  function showEvaluationModal(evalResult) {
    const timerResult = stopMissionTimer();
    MissionUI.paintVerdictReport(el, evalResult, {
      formattedTime: timerResult.formatted,
      showFigures: state.role === 'guide'
    });

    const success = evalResult.outcome === 'success';
    let stars = 0;
    if (success) {
      state.effectsCannon.burst(85);
      // Star authority on the server: use its verdict when the packet carries
      // one (it does since the server-counted build); fall back to the local
      // tally only for a packet from an older server.
      stars = typeof evalResult.stars === 'number'
        ? evalResult.stars
        : calculateStars(timerResult.seconds, state.levelErrors);
      state.levelStars[state.currentLevelNumber] = stars;
    }

    MissionUI.paintVerdictBanner(el, evalResult, { stars, sfx });
    if (el.btnModalSwapRoles) el.btnModalSwapRoles.classList.toggle('hidden', !success);
    refreshIcons();
  }

  // ==================== MODAL ACTIONS ====================
  el.btnModalRetry.addEventListener('click', () => {
    el.feedbackModal.classList.add('hidden');
    // Re-dispatch the level for BOTH players so the attempt stays in sync
    socket.emit('restart_level');
  });

  el.btnModalNext.addEventListener('click', () => {
    el.feedbackModal.classList.add('hidden');
    if (el.btnModalSwapRoles) el.btnModalSwapRoles.classList.add('hidden');
    socket.emit('next_level');
  });

  if (el.btnModalSwapRoles) {
    el.btnModalSwapRoles.addEventListener('click', () => {
      el.feedbackModal.classList.add('hidden');
      el.btnModalSwapRoles.classList.add('hidden');
      socket.emit('request_role_swap');
    });
  }

  // ==================== ROLE SWAP — FULL CLIENT REBUILD ====================
  socket.on('roles_swapped', (data) => {
    state.role = data.yourRole || data.role || state.role;
    el.displayRole.textContent = state.role === 'guide' ? 'Guide' : 'Operator';

    state.levelSelectShown = true;   // skip the dashboard; jump straight into the level
    state.levelErrors = 0;
    state.lastShadowPacket = null;
    state.lastMirrorPacket = null;
    state.lastRampPacket = null;
    sfx.stopFriction();

    // The partner's feedback modal belongs to the old role — close it, otherwise
    // it stays on screen behind the swap overlay.
    el.feedbackModal.classList.add('hidden');
    clearPendingEvaluation();
    if (onSimulationComplete) {
      window.removeEventListener('simulationComplete', onSimulationComplete);
      onSimulationComplete = null;
    }

    // The old engine keeps its previous authority flag, so the player who just
    // became Operator would not be able to grab the vector handle at all.
    const swapLevelType = data.level ? (data.level.level_type || 'physics') : 'physics';
    if (swapLevelType === 'mirror') {
      // Mirror twin of the shadow rebuild: the new Operator tilts blind, the
      // new Guide sees the pad and holds the lock — with mirrored geometry.
      if (state.physicsEngine) { state.physicsEngine.destroy(); state.physicsEngine = null; }
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = window.createMirrorEngine(state.role === 'operator', { showTarget: state.role !== 'operator' });
      state.mirrorEngine.setLevelData(data.level);
      wireMirrorEngine();
    } else if (swapLevelType === 'shadow') {
      if (state.physicsEngine) { state.physicsEngine.destroy(); state.physicsEngine = null; }
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyShadowEngine();
      // Same asymmetric sight as level_start: the new Operator is blind, the
      // new Guide sees the pad and holds the lock.
      state.shadowEngine = window.createShadowEngine(state.role === 'operator', { showTarget: state.role !== 'operator' });
      state.shadowEngine.setLevelData(data.level);
      wireShadowEngine();
    } else if (swapLevelType === 'ramp') {
      // Ramp twin: the new Operator drags the cart knob blind, the new Guide
      // draws the landing pad and holds the lock.
      if (state.physicsEngine) { state.physicsEngine.destroy(); state.physicsEngine = null; }
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyRampEngine();
      state.rampEngine = window.createRampEngine(state.role === 'operator', { showTarget: state.role !== 'operator' });
      state.rampEngine.setLevelData(data.level);
      wireRampEngine();
    } else {
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      state.physicsEngine = window.createPhysicsEngine(state.role === 'operator');
      wireEngineAudio();
    }
    setRestartButtonLabel(swapLevelType === 'physics');

    if (data.level) {
      state.levelData = data.level;
      state.currentLevelNumber = data.level.level_number;
      if (state.role === 'guide') renderGuideHUD(data.level);
      else if (swapLevelType === 'quiz') {
        // Quiz payloads carry no physics fields — routing them through
        // renderOperatorHUD would crash on surface_type and leave the new
        // Operator staring at the previous round's stage forever.
        renderQuizHUD(data.level);
      } else if (swapLevelType === 'shadow') {
        renderShadowHUD(data.level);
      } else if (swapLevelType === 'mirror') {
        renderMirrorHUD(data.level);
      } else if (swapLevelType === 'ramp') {
        renderRampHUD(data.level);
      } else renderOperatorHUD(data.level);
    }
    applyGuideShadowPresets(swapLevelType);
    refreshIcons();

    if (state.role === 'guide') socket.emit('state_request');

    // The report modal stopped the clock; the swapped replay gets a fresh one
    // (the server restarts its star clock at the same moment).
    startMissionTimer();
    state.forcePending = false;
    showSwapOverlay(data);
    sfx.playRogerBeep();
  });

  function showSwapOverlay(data) {
    if (!el.swapOverlay) return;
    const roleEl = document.getElementById('swap-new-role');
    const subEl = document.getElementById('swap-sub-text');
    const isGuide = state.role === 'guide';
    if (roleEl) roleEl.textContent = isGuide ? 'THE GUIDE' : 'THE OPERATOR';
    if (subEl) {
      subEl.textContent = isGuide
        ? 'You now read the radio orders. Physics data is hidden from you.'
        : 'You now work the lab. The text instructions are hidden from you.';
    }
    el.swapOverlay.classList.remove('hidden');
    el.swapOverlay.classList.remove('swap-animate');
    void el.swapOverlay.offsetWidth; // restart the CSS animation
    el.swapOverlay.classList.add('swap-animate');
    setTimeout(() => el.swapOverlay.classList.add('hidden'), 1500);
  }

  // ==================== GAME COMPLETE ====================
  socket.on('game_completed', () => {
    sfx.playSuccessChime();
    state.effectsCannon.burst(140);
    el.feedbackModal.classList.add('hidden');
    el.victoryModal.classList.remove('hidden');

    if (el.victoryStarsSummary) {
      let summaryHTML = '<div class="victory-stars-grid">';
      for (let i = 1; i <= state.totalLevels; i++) {
        const stars = state.levelStars[i] || 0;
        summaryHTML += `<div class="victory-level-row">
          <span class="level-label">Level ${i}</span>
          ${renderStars(stars)}
        </div>`;
      }
      summaryHTML += '</div>';
      el.victoryStarsSummary.innerHTML = summaryHTML;
    }
    refreshIcons();
  });

  el.btnPlayAgain.addEventListener('click', () => {
    el.victoryModal.classList.add('hidden');
    state.levelStars = {};
    state.levelErrors = 0;
    state.levelSelectShown = false; // Show the mission dashboard again
    socket.emit('restart_game');
  });

  if (el.btnSkipLevelSelect) {
    el.btnSkipLevelSelect.addEventListener('click', () => {
      socket.emit('select_level', { level_number: state.currentLevelNumber });
    });
  }

  // ==================== RADIO COMMUNICATION ====================
  function sendRadioMessage(message) {
    if (!message || !message.trim()) return;
    sfx.playRadioStatic();
    socket.emit('radio_transmit', { message: message.trim() });
  }

  el.guideBtnSendRadio.addEventListener('click', () => {
    const val = el.guideRadioCustomInput.value;
    if (val) { sendRadioMessage(val); el.guideRadioCustomInput.value = ''; }
  });

  el.guideRadioCustomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el.guideBtnSendRadio.click();
  });

  document.querySelectorAll('.radio-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => sendRadioMessage(btn.textContent.replace(/['"]/g, '')));
  });

  document.querySelectorAll('.op-reply-btn').forEach(btn => {
    btn.addEventListener('click', () => sendRadioMessage(btn.getAttribute('data-reply')));
  });

  socket.on('radio_transmission', (data) => {
    sfx.playRadioStatic();
    if (state.role === 'operator') {
      el.operatorRadioSender.textContent = `${data.senderRole.toUpperCase()}:`;
      el.operatorRadioText.textContent = data.message;
      el.operatorRadioText.parentElement.style.borderColor = 'var(--color-terracotta)';
      setTimeout(() => { el.operatorRadioText.parentElement.style.borderColor = 'var(--color-charcoal)'; }, 1000);
    }
    if (state.role === 'guide') addGuideLogItem(data.senderRole, data.message);
  });

  function addGuideLogItem(role, text) {
    if (!el.guideLogStream) return;
    const item = document.createElement('div');
    item.className = `log-item ${role === 'guide' ? '' : 'system'}`;
    item.textContent = `${role.charAt(0).toUpperCase() + role.slice(1)}: ${text}`;
    el.guideLogStream.appendChild(item);
    el.guideLogStream.scrollTop = el.guideLogStream.scrollHeight;
  }

  // ==================== VOCABULARY NOTEBOOK OVERLAY ====================
  if (el.btnOpenNotebook) {
    el.btnOpenNotebook.addEventListener('click', () => {
      if (!el.notebookOverlay) return;
      if (el.notebookVocabList) {
        el.notebookVocabList.innerHTML = '';
        const entries = Object.entries(state.allVocab);
        if (entries.length === 0) {
          el.notebookVocabList.innerHTML = '<p class="notebook-empty">No vocabulary collected yet. Finish missions to fill your notebook</p>';
        } else {
          entries.forEach(([en, tr]) => {
            const row = document.createElement('div');
            row.className = 'notebook-entry';
            row.innerHTML = `
              <div class="nb-en">${en}</div>
              <div class="nb-tr">${tr}</div>
            `;
            el.notebookVocabList.appendChild(row);
          });
        }
      }
      el.notebookOverlay.classList.remove('hidden');
    });
  }

  if (el.btnCloseNotebook) {
    el.btnCloseNotebook.addEventListener('click', () => {
      if (el.notebookOverlay) el.notebookOverlay.classList.add('hidden');
    });
  }

  // ==================== LEADERBOARD OVERLAY ====================
  function formatRaceTime(seconds) {
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const m = Math.floor(seconds / 60);
    const rest = seconds - m * 60;
    return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
  }

  function renderLeaderboard(data) {
    const list = el.leaderboardList;
    if (!list) return;
    const teams = (data && data.teams) || [];
    list.innerHTML = '';
    if (!teams.length) {
      list.innerHTML = '<p class="notebook-empty">No missions solved yet. Be the first team on the board</p>';
      return;
    }
    teams.forEach((row, i) => {
      const item = document.createElement('div');
      item.className = `leaderboard-row${i < 3 ? ` leaderboard-top-${i + 1}` : ''}`;
      const rank = document.createElement('span');
      rank.className = 'leaderboard-rank';
      rank.textContent = String(i + 1);
      const team = document.createElement('span');
      team.className = 'leaderboard-team';
      team.textContent = row.team; // call signs are student input: never innerHTML
      const solved = document.createElement('span');
      solved.className = 'leaderboard-solved';
      solved.textContent = `${row.solved}/${data.totalLevels} missions`;
      const time = document.createElement('span');
      time.className = 'leaderboard-time';
      time.textContent = formatRaceTime(row.total);
      item.append(rank, team, solved, time);
      list.appendChild(item);
    });
  }

  socket.on('leaderboard_data', renderLeaderboard);

  if (el.btnOpenLeaderboard) {
    el.btnOpenLeaderboard.addEventListener('click', () => {
      if (!el.leaderboardOverlay) return;
      if (el.leaderboardList) {
        el.leaderboardList.innerHTML = socket.connected
          ? '<p class="notebook-empty">Loading the leaderboard...</p>'
          : '<p class="notebook-empty">Server offline. Try again once the radio connects.</p>';
      }
      socket.emit('leaderboard_request');
      el.leaderboardOverlay.classList.remove('hidden');
    });
  }

  if (el.btnCloseLeaderboard) {
    el.btnCloseLeaderboard.addEventListener('click', () => {
      if (el.leaderboardOverlay) el.leaderboardOverlay.classList.add('hidden');
    });
  }

  // ==================== PLAYER LEFT ====================
  socket.on('player_left', (data) => {
    sfx.playErrorThud();
    showNotification(data.message, 6000);
    if (data.message.includes('lobby')) {
      // The server already closed the room: forget it now, or a later network
      // blip auto-"rejoins" (and revives) the dead frequency, the header keeps
      // the old code and a report modal can linger over the lobby.
      state.roomId = null;
      state.role = null;
      state.levelSelectShown = false;
      // A grace expiry arrives while partner_reconnecting's overlay is still
      // up; left alone it covered the lobby and swallowed every click.
      hideReconnectOverlay();
      clearPendingEvaluation();
      stopMissionTimer();
      sfx.stopFriction();
      if (state.pingInterval) { clearInterval(state.pingInterval); state.pingInterval = null; }
      setTimeout(() => {
        if (state.roomId) return; // already dialled into a new room meanwhile
        el.feedbackModal.classList.add('hidden');
        el.victoryModal.classList.add('hidden');
        el.roomTag.classList.add('hidden');
        el.roleTag.classList.add('hidden');
        if (el.latencyBadge) el.latencyBadge.classList.add('hidden');
        showView('lobby');
      }, 4000);
    }
  });

  // Clean up room slot when returning to the lobby manually
  window.addEventListener('beforeunload', () => {
    if (state.roomId) socket.emit('leave_room');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootGame);
} else {
  bootGame();
}
