/**
 * Solo Field Mission controller — the offline, single-player build.
 *
 * The co-op game (app.js) keeps its authority on the server: the Operator
 * submits a force and the server judges the landing position. With no server
 * around, this controller takes both sides of that contract locally:
 *
 *   - the Guide's role is played by the radio order shown/spoken in English
 *   - the Operator's role is the player, driving the same physics engine
 *   - the verdict comes from public/physics-eval.js, the exact module the
 *     networked server uses, so a solo success means the same thing
 *
 * Nothing here talks to the network: levels come from levels.json (or from
 * window.PW_LEVELS in the portable build), the engine is physics.js, sounds are
 * sfx.js and progress is kept in localStorage.
 */
document.addEventListener('DOMContentLoaded', () => {
  const STORAGE_KEY = 'pwt-solo-progress-v1';

  const el = {
    startScreen: document.getElementById('start-screen'),
    levelSelectScreen: document.getElementById('level-select-screen'),
    gameScreen: document.getElementById('game-screen'),
    btnStartMission: document.getElementById('btn-start-mission'),
    btnOpenArchive: document.getElementById('btn-open-archive'),
    levelSelectGrid: document.getElementById('level-select-grid'),
    btnSkipLevelSelect: document.getElementById('btn-skip-level-select'),
    btnOpenAllLevels: document.getElementById('btn-open-all-levels'),
    levelTag: document.getElementById('level-tag'),
    surfaceTag: document.getElementById('surface-tag'),
    displayLevelNumber: document.getElementById('display-level-number'),
    displaySurfaceName: document.getElementById('display-surface-name'),
    audioToggleBtn: document.getElementById('audio-toggle-btn'),
    audioIconBox: document.getElementById('audio-icon-box'),
    audioStatusText: document.getElementById('audio-status-text'),
    notificationBar: document.getElementById('notification-bar'),
    levelCounterDisplay: document.getElementById('level-counter-display'),
    levelConceptDisplay: document.getElementById('level-concept-display'),
    stepsContainer: document.getElementById('steps-container'),
    levelTimerDisplay: document.getElementById('level-timer-display'),
    btnRestartLevel: document.getElementById('btn-restart-level'),
    btnBackToArchive: document.getElementById('btn-back-to-archive'),
    guideRadioPrompt: document.getElementById('guide-radio-prompt'),
    btnToggleClil: document.getElementById('btn-toggle-clil'),
    clilPanel: document.getElementById('clil-panel'),
    guideHintsContainer: document.getElementById('guide-hints-container'),
    guideVocabContainer: document.getElementById('guide-vocab-container'),
    opPhysicsStage: document.getElementById('operator-physics-stage'),
    quizStage: document.getElementById('quiz-stage'),
    quizOptions: document.getElementById('quiz-options'),
    quizCount: document.getElementById('quiz-count'),
    shadowStage: document.getElementById('shadow-stage'),
    opSunAngle: document.getElementById('op-sun-angle'),
    opShadowLength: document.getElementById('op-shadow-length'),
    btnLockSun: document.getElementById('btn-lock-sun'),
    btnResetSun: document.getElementById('btn-reset-sun'),
    mirrorStage: document.getElementById('mirror-stage'),
    opMirrorAngle: document.getElementById('op-mirror-angle'),
    opBeamReach: document.getElementById('op-beam-reach'),
    btnLockMirror: document.getElementById('btn-lock-mirror'),
    btnResetMirror: document.getElementById('btn-reset-mirror'),
    rampStage: document.getElementById('ramp-stage'),
    opRampAngle: document.getElementById('op-ramp-angle'),
    opCartRun: document.getElementById('op-cart-run'),
    btnLockRamp: document.getElementById('btn-lock-ramp'),
    btnResetRamp: document.getElementById('btn-reset-ramp'),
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
    modalStarsBox: document.getElementById('modal-stars-box'),
    statAppliedForce: document.getElementById('stat-applied-force'),
    statTargetForce: document.getElementById('stat-target-force'),
    statTimeTaken: document.getElementById('stat-time-taken'),
    btnModalRetry: document.getElementById('btn-modal-retry'),
    btnModalNext: document.getElementById('btn-modal-next'),
    victoryModal: document.getElementById('victory-modal'),
    victoryStarsSummary: document.getElementById('victory-stars-summary'),
    btnPlayAgain: document.getElementById('btn-play-again'),
    notebookOverlay: document.getElementById('notebook-overlay'),
    notebookVocabList: document.getElementById('notebook-vocab-list'),
    btnOpenNotebook: document.getElementById('btn-open-notebook'),
    btnCloseNotebook: document.getElementById('btn-close-notebook')
  };

  const state = {
    levels: [],
    index: 0,
    unlocked: 1,
    stars: {},          // { [levelNumber]: best stars }
    errors: 0,          // wrong shots on the current mission
    startTime: null,
    timerInterval: null,
    engine: null,
    cannon: null,
    audioEnabled: true,
    allVocab: {},
    notifyTimer: null,
    lastDynWhole: 0,
    onSimulationComplete: null,
    running: false,
    quizLocked: false,
    // Sun & shadow missions (levels 11-13)
    shadowEngine: null,
    lastShadowZone: null,
    // Light & mirror missions (levels 16-20)
    mirrorEngine: null,
    lastMirrorZone: null,
    // Inclined-ramp missions (levels 21-25)
    rampEngine: null,
    lastRampZone: null,
    // Test override: the OPEN ALL button unlocks the archive for this session
    unlockAll: false
  };

  const sfx = new window.SoundFX(() => state.audioEnabled);

  // ==================== PROGRESS PERSISTENCE ====================
  // Some embeds (third-party iframes) refuse storage access, so this must never
  // throw — a lost save file is acceptable, a broken game is not.
  function loadProgress() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Number.isInteger(saved.unlocked) && saved.unlocked >= 1) {
        state.unlocked = Math.min(saved.unlocked, state.levels.length || saved.unlocked);
      }
      if (saved.stars && typeof saved.stars === 'object') state.stars = saved.stars;
    } catch (err) {
      console.warn('[Solo] progress could not be restored:', err);
    }
  }

  function saveProgress() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ unlocked: state.unlocked, stars: state.stars }));
    } catch (err) {
      console.warn('[Solo] progress could not be saved:', err);
    }
  }

  // ==================== VIEW MANAGEMENT ====================
  function showView(viewId) {
    const views = { 'start': el.startScreen, 'level-select': el.levelSelectScreen, 'game': el.gameScreen };
    Object.values(views).forEach((view) => {
      if (view) { view.classList.remove('active'); view.classList.add('hidden'); }
    });
    const target = views[viewId];
    if (target) { target.classList.add('active'); target.classList.remove('hidden'); }
  }

  function showNotification(msg, duration = 4000) {
    el.notificationBar.textContent = msg;
    el.notificationBar.classList.remove('hidden');
    if (state.notifyTimer) clearTimeout(state.notifyTimer);
    state.notifyTimer = setTimeout(() => el.notificationBar.classList.add('hidden'), duration);
  }

  // ==================== SHARED HUD HELPERS ====================
  function renderProgressTracker(current, total) {
    if (!el.stepsContainer) return;
    el.stepsContainer.innerHTML = '';
    for (let i = 1; i <= total; i++) {
      const step = document.createElement('div');
      step.className = 'step-node';
      if (i < current) {
        step.classList.add('completed');
        step.innerHTML = '<iconify-icon icon="pixelarticons:check" style="width: 13px; height: 13px;"></iconify-icon>';
      } else {
        step.classList.add('active');
        step.textContent = i;
      }
      el.stepsContainer.appendChild(step);
      if (i < total) {
        const connector = document.createElement('div');
        connector.className = `step-connector ${i < current ? 'completed' : ''}`;
        el.stepsContainer.appendChild(connector);
      }
    }
  }

  function startMissionTimer() {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.startTime = Date.now();
    const paint = () => {
      const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      if (el.levelTimerDisplay) el.levelTimerDisplay.textContent = `${mins}:${secs}`;
    };
    paint();
    state.timerInterval = setInterval(paint, 1000);
  }

  function stopMissionTimer() {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
    const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
    return { seconds: elapsed, formatted: elapsed >= 60 ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : `${elapsed}s` };
  }

  function calculateStars(elapsedSeconds, errors) {
    if (errors === 0 && elapsedSeconds < 20) return 3;
    if (errors <= 1 || elapsedSeconds < 40) return 2;
    return 1;
  }

  function renderStars(count) {
    const filledStar = `<svg width="22" height="22" viewBox="0 0 24 24" fill="#E8B949" stroke="#2B3539" stroke-width="1.5"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>`;
    const emptyStar = `<svg width="22" height="22" viewBox="0 0 24 24" fill="#D9D0C8" stroke="#2B3539" stroke-width="1.5"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>`;
    let html = '<div class="star-row">';
    for (let i = 1; i <= 3; i++) html += (i <= count ? filledStar : emptyStar);
    return html + '</div>';
  }

  function renderStarsMini(count) {
    let html = '';
    for (let i = 1; i <= 3; i++) {
      html += `<svg width="11" height="11" viewBox="0 0 24 24" fill="${i <= count ? '#E8B949' : 'none'}" stroke="#2B3539" stroke-width="2"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>`;
    }
    return html;
  }

  function pulseDynValue(node) {
    if (!node) return;
    node.classList.remove('tick');
    void node.offsetWidth; // restart the CSS animation
    node.classList.add('tick');
  }

  function setDynReadout(force) {
    el.opSliderDisplay.textContent = `${force.toFixed(1)} N`;
    el.opDynValue.textContent = `${force.toFixed(1)} N`;
    const whole = Math.round(force);
    if (state.lastDynWhole !== whole) {
      state.lastDynWhole = whole;
      pulseDynValue(el.opDynValue);
    }
  }

  // The top strip's reset button restarts the mission for every stage; for
  // shadow rounds "Reset Crate" would read nonsense, so swap the label.
  function setRestartButtonLabel(isShadow) {
    const span = el.btnRestartLevel ? el.btnRestartLevel.querySelector('span') : null;
    if (!span) return;
    if (!span.dataset.defaultLabel) span.dataset.defaultLabel = span.textContent;
    span.textContent = isShadow ? 'Reset Mission' : span.dataset.defaultLabel;
  }

  // Live shadow HUD: sun elevation in degrees + shadow length in px, coloured
  // by the zone the shadow tip would land in (amber short / sage inside /
  // terracotta long). The snap cue fires only on entering the target band.
  function updateShadowReadouts() {
    const eng = state.shadowEngine;
    if (!eng) return;
    const elevation = Math.round(eng.elevationDeg());
    const length = Math.round(eng.shadowLength());
    const zone = eng.zoneForSun();
    [el.opSunAngle, el.opShadowLength].forEach((node) => {
      if (!node) return;
      node.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      node.classList.add(`shadow-${zone}`);
    });
    if (el.opSunAngle) el.opSunAngle.textContent = `${elevation}°`;
    if (el.opShadowLength) el.opShadowLength.textContent = `${length} px`;
    if (state.lastShadowZone !== zone) {
      if (zone === 'inside') sfx.playTargetSnap();
      state.lastShadowZone = zone;
    }
  }

  // Live mirror HUD: strip tilt in degrees + ground reach in px, coloured by
  // the zone the reflected spot would land in. Solo mode has full information
  // (no co-op asymmetry), so the numbers carry the zone colours like a force
  // dial does, and the snap cue fires on entering the receiver band.
  function updateMirrorReadouts() {
    const eng = state.mirrorEngine;
    if (!eng) return;
    const zone = eng.zoneForBeam();
    [el.opMirrorAngle, el.opBeamReach].forEach((node) => {
      if (!node) return;
      node.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      node.classList.add(`shadow-${zone}`);
    });
    if (el.opMirrorAngle) el.opMirrorAngle.textContent = `${Math.round(eng.angleDeg())}°`;
    if (el.opBeamReach) {
      const tip = eng.beamTip();
      el.opBeamReach.textContent = tip.landed ? `${Math.round(eng.beamReach())} px` : 'OFF';
    }
    if (state.lastMirrorZone !== zone) {
      if (zone === 'inside') sfx.playTargetSnap();
      state.lastMirrorZone = zone;
    }
  }

  // Live ramp HUD: board tilt in degrees + coast run in px, coloured by the
  // zone where the cart's park point would land. Solo mode has full
  // information (the pad is on-canvas), so the zone colours are live here.
  // A zero run (below the critical angle) reads STUCK instead of a figure.
  function updateRampReadouts() {
    const eng = state.rampEngine;
    if (!eng) return;
    const zone = eng.zoneForRun();
    [el.opRampAngle, el.opCartRun].forEach((node) => {
      if (!node) return;
      node.classList.remove('shadow-short', 'shadow-inside', 'shadow-long');
      if (zone) node.classList.add(`shadow-${zone}`);
    });
    if (el.opRampAngle) el.opRampAngle.textContent = `${Math.round(eng.angleDeg())}°`;
    if (el.opCartRun) {
      const run = eng.cartRun();
      el.opCartRun.textContent = run > 0 ? `${Math.round(run)} px` : 'STUCK';
    }
    if (zone && state.lastRampZone !== zone) {
      if (zone === 'inside') sfx.playTargetSnap();
      state.lastRampZone = zone;
    }
  }

  // The zone colour comes from where the crate will actually STOP
  // (physics-eval.js), so a green dial is always a real success.
  function applyForceZoneUI(force) {
    const eng = state.engine;
    if (!eng) return;
    const target = eng.targetForce || eng.state.targetForce;
    const zone = !(target > 0) ? '' : eng.zoneForForce(force);
    [el.opDynValue, el.opSliderDisplay].forEach((node) => {
      if (!node) return;
      // The stylesheet keys off the `dyn-` prefixed classes; adding the bare
      // zone name left the dial uncoloured and let stale zones pile up.
      node.classList.remove('dyn-under', 'dyn-target', 'dyn-over');
      if (zone) node.classList.add(`dyn-${zone}`);
    });
    if (target > 0 && Math.abs(eng.landingOffsetFor(force)) < 6) sfx.playTargetSnap();
  }

  // ==================== MISSION SETUP ====================
  function startMission(index) {
    const level = state.levels[index];
    if (!level) return;

    state.index = index;
    state.errors = 0;
    state.running = true;
    // The confetti cannon is normally built by the Start button, but a mission
    // opened straight from the archive still needs it for the success burst.
    state.cannon = state.cannon || new window.VectorEffectsCannon('effects-canvas');

    const total = state.levels.length;
    const levelNumber = index + 1;
    const levelType = level.level_type || 'physics';
    const isQuiz = levelType === 'quiz';
    const isShadow = levelType === 'shadow';
    const isMirror = levelType === 'mirror';
    const isRamp = levelType === 'ramp';
    const data = level.shadow_data || level.mirror_data || level.ramp_data || level.operator_data || {};

    el.levelCounterDisplay.textContent = `Level ${levelNumber} of ${total}`;
    el.levelConceptDisplay.textContent = level.physics_concept;
    renderProgressTracker(levelNumber, total);
    el.displayLevelNumber.textContent = String(levelNumber);
    el.displaySurfaceName.textContent = isQuiz ? 'SPACE EXAM' : isShadow ? 'SHADOW LAB' : isMirror ? 'LIGHT & MIRROR LAB' : isRamp ? 'INCLINED RAMP LAB' : String(data.surface_type || '').toUpperCase();
    el.levelTag.classList.remove('hidden');
    el.surfaceTag.classList.remove('hidden');
    el.btnOpenNotebook.classList.remove('hidden');
    setRestartButtonLabel(isShadow || isMirror || isRamp);

    // Levels with their own stage swap the physics deck out for their own:
    // 6-10 are planet quizzes (answer deck), 11-15 sun & shadow rounds,
    // 16-20 the light & mirror lab and 21-25 the inclined-ramp lab.
    el.opPhysicsStage.classList.toggle('hidden', isQuiz || isShadow || isMirror || isRamp);
    el.quizStage.classList.toggle('hidden', !isQuiz);
    el.shadowStage.classList.toggle('hidden', !isShadow);
    el.mirrorStage.classList.toggle('hidden', !isMirror);
    el.rampStage.classList.toggle('hidden', !isRamp);

    sfx.stopFriction();
    if (isQuiz) {
      if (state.engine) {
        state.engine.destroy();
        state.engine = null;
      }
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      renderQuizStage(level);
    } else if (isShadow) {
      if (state.engine) {
        state.engine.destroy();
        state.engine = null;
      }
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      // Fresh shadow engine + canvas so no stale sun or listeners survive.
      state.lastShadowZone = null;
      state.shadowEngine = window.createShadowEngine(true);
      state.shadowEngine.setLevelData(data);
      // Readouts + live zone colouring through the engine's 30 FPS packets.
      state.shadowEngine.onShadowUpdate = () => updateShadowReadouts();
      updateShadowReadouts();
    } else if (isMirror) {
      if (state.engine) {
        state.engine.destroy();
        state.engine = null;
      }
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      // Fresh mirror engine + canvas so no stale tilt or listeners survive.
      state.lastMirrorZone = null;
      state.mirrorEngine = window.createMirrorEngine(true);
      state.mirrorEngine.setLevelData(data);
      // Readouts + live zone colouring through the engine's 30 FPS packets.
      state.mirrorEngine.onMirrorUpdate = () => updateMirrorReadouts();
      updateMirrorReadouts();
    } else if (isRamp) {
      if (state.engine) {
        state.engine.destroy();
        state.engine = null;
      }
      window.destroyShadowEngine();
      state.shadowEngine = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      // Fresh ramp engine + canvas so no stale tilt or listeners survive.
      // Solo hands the pad to the engine (showTarget defaults on) and the
      // verdict still runs through renderRampLock below.
      state.lastRampZone = null;
      state.rampEngine = window.createRampEngine(true);
      state.rampEngine.setLevelData(data);
      // Readouts + live zone colouring through the engine's 30 FPS packets.
      state.rampEngine.onRampUpdate = () => updateRampReadouts();
      updateRampReadouts();
    } else {
      window.destroyShadowEngine();
      state.shadowEngine = null;
      state.lastShadowZone = null;
      window.destroyMirrorEngine();
      state.mirrorEngine = null;
      state.lastMirrorZone = null;
      window.destroyRampEngine();
      state.rampEngine = null;
      state.lastRampZone = null;

      const surfaceName = data.surface_type.charAt(0).toUpperCase() + data.surface_type.slice(1);
      el.opSurfaceName.querySelector('span').textContent = `Surface: ${surfaceName}`;
      el.opFrictionCoeff.textContent = `Friction Coeff (μ): ${data.friction_coefficient.toFixed(2)}`;

      // Fresh engine + canvas so no stale listeners or physics survive a mission.
      state.engine = window.createPhysicsEngine(true);
      state.engine.setLevelData({ ...data, distance: data.distance || 360 });
      state.engine.state.targetForce = data.target_force;
      state.engine.targetForce = data.target_force;
      state.engine.state.tolerance = data.tolerance;
      state.engine.tolerance = data.tolerance;

      // The dial reads the live crate velocity for the friction hiss.
      state.engine.onFrameAudio = () => sfx.updateFriction(state.engine.state.crate.vx, state.engine.state.surface.type);
      state.engine.teardownAudio = () => sfx.stopFriction();
      state.engine.onPhysicsUpdate = null; // no network in solo mode

      el.opForceRange.value = 0;
      state.lastDynWhole = 0;
      setDynReadout(0);
      applyForceZoneUI(0);
    }

    renderRadioOrder(level);
    startMissionTimer();

    showView('game');
    el.feedbackModal.classList.add('hidden');
    el.victoryModal.classList.add('hidden');
    sfx.playRadioStatic();
    sfx.playRogerBeep();
  }

  // ==================== SPACE EXAM (QUIZ ROUNDS) ====================
  // Levels 6-10 replaced the crate run with a multiple-choice question: the
  // radio order asks for a planet (biggest, hottest, farthest...) and the
  // operator locks one in. evaluation flows through the same verdict modal.
  function renderQuizStage(level) {
    const quiz = level.quiz_data || {};
    const options = quiz.options || [];
    state.quizLocked = false;
    if (el.quizCount) el.quizCount.textContent = String(options.length);

    el.quizOptions.innerHTML = '';
    options.forEach((option) => {
      const btn = document.createElement('button');
      btn.className = 'quiz-option-btn elastic-btn';
      btn.type = 'button';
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
      btn.addEventListener('click', () => submitQuizAnswer(option, btn));
      el.quizOptions.appendChild(btn);
    });
  }

  function submitQuizAnswer(option, btn) {
    const level = state.levels[state.index];
    if (!level || level.level_type !== 'quiz' || state.quizLocked) return;
    state.quizLocked = true;
    if (btn) btn.classList.add('selected');

    const quiz = level.quiz_data || {};
    const correct = option === quiz.correct_option;
    if (!correct) state.errors++;

    sfx.playRogerBeep();
    showEvaluationModal({
      mode: 'quiz',
      outcome: correct ? 'success' : 'wrong',
      playerAnswer: option,
      correctAnswer: quiz.correct_option,
      explanation: quiz.explanation,
      feedbackText: correct ? level.feedback.success : level.feedback.wrong,
      level_id: level.level_id
    });
  }

  function renderRadioOrder(level) {
    const guide = level.guide_data || {};
    el.guideRadioPrompt.textContent = guide.radio_prompt || 'No transmission received.';

    el.guideHintsContainer.innerHTML = '';
    (guide.hints || []).forEach((hint) => {
      const span = document.createElement('span');
      span.className = 'hint-pill';
      span.textContent = hint;
      el.guideHintsContainer.appendChild(span);
    });

    el.guideVocabContainer.innerHTML = '';
    if (guide.vocab) {
      Object.assign(state.allVocab, guide.vocab);
      Object.entries(guide.vocab).forEach(([en, tr]) => {
        const card = document.createElement('div');
        card.className = 'vocab-card elastic-btn';
        card.innerHTML = `
          <span class="vocab-en">${en}</span>
          <span class="vocab-tr">${tr}</span>
        `;
        el.guideVocabContainer.appendChild(card);
      });
    }
  }

  // ==================== INPUT ====================
  el.opForceRange.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    setDynReadout(val);
    state.engine.setAppliedForce(val);
    applyForceZoneUI(val);
    sfx.playSpringTension(300 + val * 20);
  });

  // Dragging the vector arrow handle on the canvas updates the dial too.
  window.addEventListener('physicsForceChange', (e) => {
    const force = e.detail.force;
    el.opForceRange.value = force;
    setDynReadout(force);
    applyForceZoneUI(force);
    sfx.playSpringTension(300 + force * 20);
  });

  el.btnApplyForce.addEventListener('click', () => {
    const eng = state.engine;
    if (!eng || !state.running) return;
    if (eng.state.isSimulating) return; // the previous shot is still sliding
    const force = eng.state.appliedForce;
    if (!(force > 0)) {
      showNotification('Drag the vector arrow or turn the dial to set a force first.');
      return;
    }

    const data = state.levels[state.index].operator_data;
    const distance = eng.state.target.x - eng.startX;
    const targetWidth = eng.state.target.width;
    const outcome = window.PhysicsEval.outcomeFor(
      data.friction_coefficient, force, data.target_force, distance, targetWidth
    );

    const evaluation = {
      outcome,
      appliedForce: force,
      targetForce: data.target_force,
      tolerance: data.tolerance,
      successRange: window.PhysicsEval.successRange(
        data.friction_coefficient, data.target_force, distance, targetWidth
      ),
      feedbackText: state.levels[state.index].feedback[outcome] || state.levels[state.index].feedback.success,
      level_id: state.levels[state.index].level_id
    };

    if (outcome !== 'success') state.errors++;

    sfx.playRogerBeep();
    eng.launchSimulation(evaluation);

    if (state.onSimulationComplete) window.removeEventListener('simulationComplete', state.onSimulationComplete);
    state.onSimulationComplete = () => {
      window.removeEventListener('simulationComplete', state.onSimulationComplete);
      state.onSimulationComplete = null;
      showEvaluationModal(evaluation);
    };
    window.addEventListener('simulationComplete', state.onSimulationComplete);
  });

  el.btnResetCrate.addEventListener('click', () => {
    if (!state.engine) return;
    state.engine.resetCrate();
    el.opForceRange.value = 0;
    state.lastDynWhole = 0;
    setDynReadout(0);
    applyForceZoneUI(0);
  });

  // ==================== SHADOW MISSION INPUT ====================
  // The verdict is instant (no crate to animate): evaluate the locked sun with
  // shadow-eval.js — the exact module the co-op server uses — and jump to the
  // modal, exactly like a quiz round.
  el.btnLockSun.addEventListener('click', () => {
    const eng = state.shadowEngine;
    if (!eng || !state.running) return;
    const level = state.levels[state.index];
    if (!level || level.level_type !== 'shadow') return;

    const data = level.shadow_data;
    const targetX = data.pole_x + data.distance;
    const outcome = window.ShadowEval.outcomeFor(
      eng.state.sun.x, eng.state.sun.y,
      data.pole_x, data.pole_height,
      targetX, data.target_width
    );
    if (outcome !== 'success') state.errors++;

    sfx.playRogerBeep();
    eng.applyOutcome(outcome);
    showEvaluationModal({
      mode: 'shadow',
      outcome,
      sunElevation: Math.round(eng.elevationDeg() * 10) / 10,
      shadowLength: Math.round(eng.shadowLength()),
      targetLength: data.distance,
      feedbackText: level.feedback[outcome] || level.feedback.success,
      level_id: level.level_id
    });
  });

  el.btnResetSun.addEventListener('click', () => {
    if (!state.shadowEngine) return;
    state.shadowEngine.resetSun();
    state.lastShadowZone = null;
    updateShadowReadouts();
  });

  // Drag feedback sound while the sun moves (frequency tracks elevation).
  window.addEventListener('shadowSunMove', (e) => {
    if (!state.shadowEngine) return;
    sfx.playSpringTension(300 + (260 - e.detail.sunY) * 4);
  });

  // ==================== MIRROR MISSION INPUT ====================
  // Same instant verdict as the shadow rounds: evaluate the locked tilt with
  // mirror-eval.js — the exact module the co-op server uses — and jump to the
  // modal, quiz-style. The reflected beam angle doubles the strip tilt.
  el.btnLockMirror.addEventListener('click', () => {
    const eng = state.mirrorEngine;
    if (!eng || !state.running) return;
    const level = state.levels[state.index];
    if (!level || level.level_type !== 'mirror') return;

    const data = level.mirror_data;
    const targetX = data.pivot_x + data.distance;
    const outcome = window.MirrorEval.outcomeFor(
      eng.angleDeg(),
      data.pivot_x, data.pivot_y,
      targetX, data.target_width
    );
    if (outcome !== 'success') state.errors++;

    sfx.playRogerBeep();
    eng.applyOutcome(outcome);

    const tip = window.MirrorEval.beamTip(data.pivot_x, data.pivot_y, eng.angleDeg());
    showEvaluationModal({
      mode: 'mirror',
      outcome,
      // One decimal like the co-op verdict (raw drag angles printed 18.372549°).
      playerAngle: Math.round(eng.angleDeg() * 10) / 10,
      beamAngle: window.MirrorEval.outgoingAngleRad(eng.angleDeg()) * 180 / Math.PI,
      beamLanded: tip.landed,
      beamLength: tip.landed ? Math.round(window.MirrorEval.beamReach(data.pivot_x, data.pivot_y, eng.angleDeg())) : 0,
      feedbackText: level.feedback[outcome] || level.feedback.success,
      level_id: level.level_id
    });
  });

  el.btnResetMirror.addEventListener('click', () => {
    if (!state.mirrorEngine) return;
    state.mirrorEngine.resetMirror();
    state.lastMirrorZone = null;
    updateMirrorReadouts();
  });

  // Drag feedback sound while the strip tilts (frequency tracks the tilt).
  window.addEventListener('mirrorMove', (e) => {
    if (!state.mirrorEngine) return;
    sfx.playSpringTension(300 + (e.detail.angle + 84) * 4);
  });

  // ==================== RAMP MISSION INPUT ====================
  // Same instant verdict as the mirror rounds: evaluate the locked release
  // with ramp-eval.js — the exact module the co-op server uses — and jump to
  // the modal, quiz-style. Below the critical angle the cart never moves.
  if (el.btnLockRamp) el.btnLockRamp.addEventListener('click', () => {
    const eng = state.rampEngine;
    if (!eng || !state.running) return;
    const level = state.levels[state.index];
    if (!level || level.level_type !== 'ramp') return;

    const data = level.ramp_data;
    const angle = eng.angleDeg();
    const outcome = window.RampEval.outcomeFor(angle, data);
    if (outcome !== 'success') state.errors++;

    sfx.playRogerBeep();
    eng.applyOutcome(outcome);

    showEvaluationModal({
      mode: 'ramp',
      outcome,
      playerAngle: Math.round(angle * 10) / 10,
      runLength: Math.round(window.RampEval.runOut(angle, data)),
      feedbackText: level.feedback[outcome] || level.feedback.success,
      level_id: level.level_id
    });
  });

  if (el.btnResetRamp) el.btnResetRamp.addEventListener('click', () => {
    if (!state.rampEngine) return;
    state.rampEngine.resetRamp();
    state.lastRampZone = null;
    updateRampReadouts();
  });

  // Drag feedback sound while the board tilts (frequency tracks the tilt).
  window.addEventListener('rampMove', (e) => {
    if (!state.rampEngine) return;
    sfx.playSpringTension(300 + (e.detail.angle + 84) * 4);
  });

  // Same mission, fresh timer — mirrors the co-op "Try Again" button.
  el.btnRestartLevel.addEventListener('click', () => {
    sfx.stopFriction();
    startMission(state.index);
  });

  el.btnBackToArchive.addEventListener('click', () => {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
    state.running = false;
    populateLevelGrid();
    showView('level-select');
  });

  // ==================== VERDICT MODAL ====================
  const svgSuccessTarget = `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-sage)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <circle cx="12" cy="12" r="6"></circle>
      <circle cx="12" cy="12" r="2" fill="var(--color-sage)"></circle>
    </svg>`;

  const svgTooHighCrash = `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-terracotta)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
      <line x1="12" y1="9" x2="12" y2="13"></line>
      <line x1="12" y1="17" x2="12.01" y2="17"></line>
    </svg>`;

  const svgTooLowStall = `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-charcoal)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
    </svg>`;

  // Shadow verdict banner data: stamp text, heading and report icon per
  // shadow-eval outcome (success never reaches here). The "did not reach"
  // icon is the blocked circle, "overshot" gets the crash triangle.
  function shadowVerdictKind(outcome) {
    if (outcome === 'too_long') {
      return { stamp: 'LONG SHADOW', title: 'Shadow Too Long!', svg: svgTooHighCrash };
    }
    if (outcome === 'wrong_side') {
      return { stamp: 'WRONG SIDE', title: 'Wrong Direction!', svg: svgTooLowStall };
    }
    return { stamp: 'SHORT SHADOW', title: 'Shadow Too Short!', svg: svgTooLowStall };
  }

  // Mirror verdict banner data — same icon language, optics wording. The
  // wrong_side outcome covers both "flew past vertical" (no landing) and
  // "bounced back west" (landed behind the mirror).
  function mirrorVerdictKind(outcome) {
    if (outcome === 'too_long') {
      return { stamp: 'LONG REACH', title: 'Light Too Far!', svg: svgTooHighCrash };
    }
    if (outcome === 'wrong_side') {
      return { stamp: 'OFF COURSE', title: 'The Light Never Landed!', svg: svgTooLowStall };
    }
    return { stamp: 'SHORT REACH', title: 'Light Too Short!', svg: svgTooLowStall };
  }

  // Ramp verdict banner data — the mirror set plus the too_shallow case
  // where static friction won and the cart never left the board.
  function rampVerdictKind(outcome) {
    if (outcome === 'too_long') {
      return { stamp: 'OVERSHOT', title: 'Cart Too Far!', svg: svgTooHighCrash };
    }
    if (outcome === 'too_shallow') {
      return { stamp: 'TOO SHALLOW', title: 'The Cart Never Started!', svg: svgTooLowStall };
    }
    return { stamp: 'SHORT COAST', title: 'Cart Too Short!', svg: svgTooLowStall };
  }

  // Non-success light reports open with the numbers of the attempt, then the
  // radio feedback — the modal is where the measurement becomes readable.
  function buildShadowFeedback(evaluation) {
    if (evaluation.mode !== 'shadow') return evaluation.feedbackText;
    const stats = `Sun at ${evaluation.sunElevation}°, shadow ${evaluation.shadowLength} px.`;
    return `${stats} ${evaluation.feedbackText || ''}`.trim();
  }

  function buildMirrorFeedback(evaluation) {
    if (evaluation.mode !== 'mirror') return evaluation.feedbackText;
    const stats = `Mirror at ${evaluation.playerAngle}°, beam ${evaluation.beamLength} px.`;
    return `${stats} ${evaluation.feedbackText || ''}`.trim();
  }

  // Ramp twin: the coast run is the cart's own measurable figure.
  function buildRampFeedback(evaluation) {
    if (evaluation.mode !== 'ramp') return evaluation.feedbackText;
    const stats = `Board at ${evaluation.playerAngle}°, coast ${evaluation.runLength} px.`;
    return `${stats} ${evaluation.feedbackText || ''}`.trim();
  }

  function showEvaluationModal(evaluation) {
    const isQuiz = evaluation.mode === 'quiz';
    const isShadow = evaluation.mode === 'shadow';
    const isMirror = evaluation.mode === 'mirror';
    const isRamp = evaluation.mode === 'ramp';
    const isLight = isShadow || isMirror || isRamp;
    const timerResult = stopMissionTimer();
    el.statTimeTaken.textContent = timerResult.formatted;
    if (isQuiz || isLight) {
      // No force figures in these rounds: the feedback text is the report.
      el.modalStatsBox.classList.add('hidden');
      el.modalMessage.textContent = evaluation.outcome === 'success'
        ? [evaluation.feedbackText, evaluation.explanation].filter(Boolean).join(' ')
        : isMirror ? buildMirrorFeedback(evaluation)
          : isRamp ? buildRampFeedback(evaluation)
            : buildShadowFeedback(evaluation);
    } else {
      el.modalStatsBox.classList.remove('hidden');
      el.statAppliedForce.textContent = `${evaluation.appliedForce.toFixed(1)} N`;
      // The window that truly lands — the legacy ±tolerance is looser on ice.
      const range = evaluation.successRange;
      el.statTargetForce.textContent = range
        ? `${evaluation.targetForce} N (${range.min.toFixed(1)}–${range.max.toFixed(1)} N)`
        : `${evaluation.targetForce} N (±${evaluation.tolerance} N)`;
      el.modalMessage.textContent = evaluation.feedbackText;
    }

    const levelNumber = state.index + 1;

    if (evaluation.outcome === 'success') {
      sfx.playSuccessChime();
      state.cannon.burst(85);

      const stars = calculateStars(timerResult.seconds, state.errors);
      state.stars[levelNumber] = Math.max(state.stars[levelNumber] || 0, stars);
      if (levelNumber < state.levels.length) {
        state.unlocked = Math.max(state.unlocked, levelNumber + 1);
      }
      saveProgress();

      el.modalContentCard.className = 'modal-card notebook-sheet success-theme';
      el.modalStampBadge.textContent = 'LEVEL COMPLETED';
      el.modalTitle.textContent = 'LEVEL COMPLETED!';
      el.modalIcon.innerHTML = svgSuccessTarget;
      el.modalStarsBox.innerHTML = renderStars(stars);
      el.modalStarsBox.classList.remove('hidden');
      el.btnModalRetry.classList.add('hidden');
      el.btnModalNext.classList.remove('hidden');

      if (levelNumber < state.levels.length) {
        el.btnModalNext.querySelector('span').textContent = 'Next Level (Sonraki Seviye)';
      } else {
        el.btnModalNext.querySelector('span').textContent = 'Finish Campaign';
      }
    } else if (isQuiz) {
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = 'WRONG PLANET';
      el.modalTitle.textContent = 'Wrong Answer!';
      el.modalIcon.innerHTML = svgTooHighCrash;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    } else if (isShadow) {
      // Shadow verdicts reuse the force report icons (blocked circle = did not
      // reach, crash = overshot) — the stamp + title carry the shadow wording.
      const kind = shadowVerdictKind(evaluation.outcome);
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = kind.stamp;
      el.modalTitle.textContent = kind.title;
      el.modalIcon.innerHTML = kind.svg;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    } else if (isMirror) {
      // Mirror verdicts: same icons, optics wording ("short/long reach",
      // "off course" for beams that never touched the ground).
      const kind = mirrorVerdictKind(evaluation.outcome);
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = kind.stamp;
      el.modalTitle.textContent = kind.title;
      el.modalIcon.innerHTML = kind.svg;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    } else if (isRamp) {
      // Ramp verdicts: same icons, ramp wording; too_shallow = static
      // friction won, the cart never left the board.
      const kind = rampVerdictKind(evaluation.outcome);
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = kind.stamp;
      el.modalTitle.textContent = kind.title;
      el.modalIcon.innerHTML = kind.svg;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    } else if (evaluation.outcome === 'too_high') {
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = 'OVERSHOOT ERROR';
      el.modalTitle.textContent = 'Too Much Force!';
      el.modalIcon.innerHTML = svgTooHighCrash;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    } else {
      sfx.playErrorThud();
      el.modalStarsBox.classList.add('hidden');
      el.modalContentCard.className = 'modal-card notebook-sheet';
      el.modalStampBadge.textContent = 'STALLED / FRICTION';
      el.modalTitle.textContent = 'Insufficient Force!';
      el.modalIcon.innerHTML = svgTooLowStall;
      el.btnModalRetry.classList.remove('hidden');
      el.btnModalNext.classList.add('hidden');
    }

    el.feedbackModal.classList.remove('hidden');
  }

  el.btnModalRetry.addEventListener('click', () => {
    el.feedbackModal.classList.add('hidden');
    sfx.stopFriction();
    startMission(state.index);
  });

  el.btnModalNext.addEventListener('click', () => {
    el.feedbackModal.classList.add('hidden');
    if (state.index + 1 < state.levels.length) {
      startMission(state.index + 1);
    } else {
      showVictory();
    }
  });

  // ==================== VICTORY ====================
  function showVictory() {
    state.running = false;
    sfx.stopFriction();
    sfx.playSuccessChime();
    state.cannon.burst(140);
    el.feedbackModal.classList.add('hidden');
    el.victoryModal.classList.remove('hidden');

    let summaryHTML = '<div class="victory-stars-grid">';
    for (let i = 1; i <= state.levels.length; i++) {
      summaryHTML += `<div class="victory-level-row">
        <span class="level-label">Level ${i}</span>
        ${renderStars(state.stars[i] || 0)}
      </div>`;
    }
    summaryHTML += '</div>';
    el.victoryStarsSummary.innerHTML = summaryHTML;
  }

  el.btnPlayAgain.addEventListener('click', () => {
    el.victoryModal.classList.add('hidden');
    startMission(0);
  });

  // ==================== MISSION ARCHIVE ====================
  // The OPEN ALL button is a session-only test override: the archive paints
  // every card unlocked so a demonstrator can walk into level 11 in one step.
  function populateLevelGrid() {
    if (!el.levelSelectGrid) return;
    el.levelSelectGrid.innerHTML = '';
    state.levels.forEach((level, index) => {
      const levelNumber = index + 1;
      const unlocked = state.unlockAll || levelNumber <= state.unlocked;
      const stars = state.stars[levelNumber] || 0;
      const card = document.createElement('button');
      const label = level.level_type === 'quiz'
        ? 'SPACE EXAM'
        : level.level_type === 'shadow'
          ? 'SHADOW'
          : level.level_type === 'mirror'
            ? 'MIRROR'
            : level.level_type === 'ramp'
              ? 'RAMP'
              : String((level.operator_data && level.operator_data.surface_type) || '').toUpperCase();
      card.className = `level-card elastic-btn ${unlocked ? 'unlocked' : 'locked'} ${levelNumber === state.index + 1 ? 'current' : ''}`;
      card.innerHTML = `
        <span class="level-card-num">${levelNumber}</span>
        <span class="level-card-surface">${unlocked ? label : 'LOCKED'}</span>
        <span class="level-card-stars">${renderStarsMini(stars)}</span>
        ${unlocked ? '' : '<span class="level-lock-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span>'}
      `;
      card.addEventListener('click', () => {
        if (unlocked) startMission(index);
        else showNotification(`Level ${levelNumber} is locked. Clear the earlier missions first!`);
      });
      el.levelSelectGrid.appendChild(card);
    });
  }

  // ==================== NOTEBOOK ====================
  el.btnOpenNotebook.addEventListener('click', () => {
    el.notebookVocabList.innerHTML = '';
    const entries = Object.entries(state.allVocab);
    if (entries.length === 0) {
      el.notebookVocabList.innerHTML = '<p class="notebook-empty">No vocabulary collected yet. Complete levels to build your notebook!</p>';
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
    el.notebookOverlay.classList.remove('hidden');
  });

  el.btnCloseNotebook.addEventListener('click', () => el.notebookOverlay.classList.add('hidden'));

  // ==================== AUDIO TOGGLE ====================
  el.audioToggleBtn.addEventListener('click', () => {
    state.audioEnabled = !state.audioEnabled;
    el.audioIconBox.innerHTML = state.audioEnabled
      ? '<iconify-icon icon="pixelarticons:volume-2" class="ui-icon"></iconify-icon>'
      : '<iconify-icon icon="pixelarticons:volume-x" class="ui-icon"></iconify-icon>';
    el.audioStatusText.textContent = state.audioEnabled ? 'Audio ON' : 'Audio OFF';
    if (state.audioEnabled) sfx.playRogerBeep();
    else sfx.stopFriction();
  });

  el.btnToggleClil.addEventListener('click', () => el.clilPanel.classList.toggle('hidden'));

  el.btnStartMission.addEventListener('click', () => {
    sfx.init(); // the click unlocks the AudioContext
    state.cannon = new window.VectorEffectsCannon('effects-canvas');
    startMission(Math.min(state.index, state.unlocked - 1));
  });

  el.btnOpenArchive.addEventListener('click', () => {
    populateLevelGrid();
    showView('level-select');
  });

  el.btnSkipLevelSelect.addEventListener('click', () => {
    state.cannon = state.cannon || new window.VectorEffectsCannon('effects-canvas');
    const resumeIndex = Math.max(0, Math.min(state.unlocked - 1, state.levels.length - 1));
    startMission(resumeIndex);
  });

  // Session-wide test override on the archive — lasts until the page reloads,
  // so earned campaigns keep their gates on normal visits.
  if (el.btnOpenAllLevels) {
    el.btnOpenAllLevels.addEventListener('click', () => {
      state.unlockAll = true;
      populateLevelGrid();
      showNotification('TEST MODE: every mission is open for this session.');
      sfx.playRogerBeep();
    });
  }

  // ==================== BOOT ====================
  // levels.json is the same catalog the co-op server reads, so both builds
  // always offer the same missions. A page opened from file:// cannot fetch(),
  // so the portable download build inlines the catalog as window.PW_LEVELS.
  const catalog = Array.isArray(window.PW_LEVELS) && window.PW_LEVELS.length
    ? Promise.resolve(window.PW_LEVELS)
    : fetch('levels.json').then((res) => {
        if (!res.ok) throw new Error(`levels.json -> HTTP ${res.status}`);
        return res.json();
      });

  catalog
    .then((levels) => {
      if (!Array.isArray(levels) || levels.length === 0) throw new Error('levels.json is empty');
      state.levels = levels;
      loadProgress();
      state.index = Math.min(state.index, state.unlocked - 1);
      populateLevelGrid();

      // Demo jump: solo.html?level=N unlocks the campaign up to N, persists
      // it (progress only ever grows) and starts the mission right away —
      // the fast lane for testing levels 11-13 without replaying 1-10.
      const urlLevel = parseInt(new URLSearchParams(window.location.search).get('level'), 10);
      if (Number.isInteger(urlLevel) && urlLevel >= 1 && urlLevel <= levels.length) {
        if (urlLevel > state.unlocked) {
          state.unlocked = urlLevel;
          saveProgress();
        }
        state.cannon = new window.VectorEffectsCannon('effects-canvas');
        startMission(urlLevel - 1);
      }
    })
    .catch((err) => {
      console.error('[Solo] mission catalog failed to load:', err);
      showNotification('Mission catalog could not be loaded. Please reload the page.', 10000);
      el.btnStartMission.disabled = true;
    });

  // ==================== HOME SCREEN (PWA) ====================
  // The portable build ships a service worker, so an installed copy starts with
  // no network at all. Service workers require a secure origin and their own
  // window: file:// and the itch.io iframe are skipped and nothing changes
  // there.
  const canRegisterWorker = 'serviceWorker' in navigator &&
    window.top === window.self &&
    (window.location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(window.location.hostname));
  if (canRegisterWorker) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((err) => {
        console.warn('[Solo] service worker not registered:', err && err.message);
      });
    });
  }
});
