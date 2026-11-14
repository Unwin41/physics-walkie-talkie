/**
 * Co-op client: the campaign flow around each mission.
 *
 * The mission dashboard, level start, the verdict report (with the Guide's
 * wait for the crate to stop), retry / next / role swap, and the campaign's
 * end screen.
 *
 * Plain <script>: publishes window.AppMission; app.js installs it.
 */
(function () {
  'use strict';

  // The Guide's crate lives on the Operator's canvas: its own main canvas is
  // hidden, so updatePhysics() — and with it `simulationComplete` — never runs.
  // Waiting on that event left the Guide without a level report (and without a
  // "Next Level" button) for the whole campaign, so it waits for the Operator's
  // telemetry to report the crate stopped instead, with a timeout as a backstop
  // in case the partner drops mid-slide.
  const GUIDE_REPORT_TIMEOUT_MS = 9000;
  const SWAP_OVERLAY_MS = 1500;
  const LAB_MODES = ['quiz', 'shadow', 'mirror', 'ramp'];

  function install(app) {
    const { socket, state, el, sfx, MissionUI } = app;
    const showNotification = app.showNotification;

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

    socket.on('level_list_data', populateLevelGrid);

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

    if (el.btnSkipLevelSelect) {
      el.btnSkipLevelSelect.addEventListener('click', () => {
        socket.emit('select_level', { level_number: state.currentLevelNumber });
      });
    }

    socket.on('select_level_error', (data) => {
      sfx.playErrorThud();
      showNotification(data.message);
    });

    socket.on('stars_reported', (data) => {
      state.levelStars = data.levelStars || state.levelStars;
    });

    // ==================== SOCKET: LEVEL START ====================
    socket.on('level_start', (level) => {
      state.levelData = level;
      state.currentLevelNumber = level.level_number;
      state.totalLevels = level.total_levels;
      state.levelErrors = 0;

      el.levelCounterDisplay.textContent = `Level ${level.level_number} of ${level.total_levels}`;
      el.levelConceptDisplay.textContent = level.physics_concept;
      MissionUI.renderProgressTracker(el.stepsContainer, level.level_number, level.total_levels);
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
        requestLevelList();
        app.showView('level-select');
        return;
      }

      app.missionTimer.start();

      app.showView('game');
      sfx.playRogerBeep();
      el.feedbackModal.classList.add('hidden');
      el.victoryModal.classList.add('hidden');
      clearPendingEvaluation(); // a stale report must not resurface on the new level
      app.hideReconnectOverlay();

      socket.emit('status_update', { status: state.role === 'guide' ? 'reading_prompt' : 'idle' });
      state.lastStatusEmit = performance.now();
      if (el.btnOpenNotebook) el.btnOpenNotebook.classList.remove('hidden');

      // Rebuild the engine + canvases so no stale listeners/physics survive a level change
      app.buildStage(level);
    });

    el.btnRestartLevel.addEventListener('click', () => {
      socket.emit('restart_level');
    });

    // ==================== EVALUATION RESULT ====================
    // A second submit must not queue a stale modal behind the first one.
    let onSimulationComplete = null;
    let pendingEvaluation = null;
    let pendingEvalTimer = null;

    // Drop every report still waiting to be shown: the Guide's held verdict
    // and the Operator's "show it when the crate stops" listener.
    function clearPendingEvaluation() {
      pendingEvaluation = null;
      if (pendingEvalTimer) { clearTimeout(pendingEvalTimer); pendingEvalTimer = null; }
      if (onSimulationComplete) {
        window.removeEventListener('simulationComplete', onSimulationComplete);
        onSimulationComplete = null;
      }
    }

    function revealPendingEvaluation() {
      if (!pendingEvaluation) return;
      const evaluation = pendingEvaluation;
      pendingEvaluation = null;
      if (pendingEvalTimer) { clearTimeout(pendingEvalTimer); pendingEvalTimer = null; }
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
      if (LAB_MODES.includes(evaluation.mode)) {
        app.applyLabOutcome(evaluation);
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
      const timerResult = app.missionTimer.stop();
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
          : MissionUI.calculateStars(timerResult.seconds, state.levelErrors);
        state.levelStars[state.currentLevelNumber] = stars;
      }

      MissionUI.paintVerdictBanner(el, evalResult, { stars, sfx });
      if (el.btnModalSwapRoles) el.btnModalSwapRoles.classList.toggle('hidden', !success);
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

      // The partner's feedback modal belongs to the old role — close it, otherwise
      // it stays on screen behind the swap overlay.
      el.feedbackModal.classList.add('hidden');
      clearPendingEvaluation();

      if (data.level) {
        state.levelData = data.level;
        state.currentLevelNumber = data.level.level_number;
      }
      // The old engine keeps its previous authority flag, so the player who just
      // became Operator would not be able to grab the vector handle at all.
      app.buildStage(data.level);

      // The report modal stopped the clock; the swapped replay gets a fresh one
      // (the server restarts its star clock at the same moment).
      app.missionTimer.start();
      showSwapOverlay();
      sfx.playRogerBeep();
    });

    let swapOverlayTimer = null;

    function showSwapOverlay() {
      if (!el.swapOverlay) return;
      const isGuide = state.role === 'guide';
      if (el.swapNewRole) el.swapNewRole.textContent = isGuide ? 'THE GUIDE' : 'THE OPERATOR';
      if (el.swapSubText) {
        el.swapSubText.textContent = isGuide
          ? 'You now read the radio orders. Physics data is hidden from you.'
          : 'You now work the lab. The text instructions are hidden from you.';
      }
      el.swapOverlay.classList.remove('hidden');
      el.swapOverlay.classList.remove('swap-animate');
      void el.swapOverlay.offsetWidth; // restart the CSS animation
      el.swapOverlay.classList.add('swap-animate');
      clearTimeout(swapOverlayTimer);
      swapOverlayTimer = setTimeout(() => el.swapOverlay.classList.add('hidden'), SWAP_OVERLAY_MS);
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
          ${MissionUI.renderStars(stars)}
        </div>`;
        }
        summaryHTML += '</div>';
        el.victoryStarsSummary.innerHTML = summaryHTML;
      }
    });

    el.btnPlayAgain.addEventListener('click', () => {
      el.victoryModal.classList.add('hidden');
      state.levelStars = {};
      state.levelErrors = 0;
      state.levelSelectShown = false; // Show the mission dashboard again
      socket.emit('restart_game');
    });

    Object.assign(app, { requestLevelList, clearPendingEvaluation, revealPendingEvaluation });
  }

  window.AppMission = { install };
})();
