/**
 * Co-op client: the force & friction (crate) rounds.
 *
 * The Operator's force dial, vector handle and APPLY / RESET buttons, the
 * 30 FPS ghost-vector and telemetry streams, and the Guide's CRT feed of
 * the crate.
 *
 * Plain <script>: publishes window.AppCrate; app.js installs it.
 */
(function () {
  'use strict';

  const GHOST_STREAM_MS = 33; // ~30 FPS

  function install(app) {
    const { socket, state, el, sfx, MissionUI } = app;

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
          app.emitPartnerStatus('simulating');
        } else if (!telemetry.isSimulating) {
          state.simStatusSent = false;
        }
      };
    }

    // ==================== OPERATOR HUD ====================
    function surfaceBadges(level) {
      const sName = level.surface_type.charAt(0).toUpperCase() + level.surface_type.slice(1);
      el.opSurfaceName.querySelector('span').textContent = `Surface: ${sName}`;
      el.opFrictionCoeff.textContent = `Friction (μ) ${level.friction_coefficient.toFixed(2)}`;
    }

    function renderOperatorHUD(level) {
      app.showOperatorStage(el.opPhysicsStage);
      surfaceBadges(level);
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

    // ==================== OPERATOR VECTOR GHOST STREAM (30 FPS) ====================
    function streamGhostVector(force) {
      const now = performance.now();
      if (now - state.lastGhostEmit < GHOST_STREAM_MS) return;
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

    // Networked telemetry → Guide's CRT feed. The engine renders it from its own
    // animation loop, so packets only update state (labels still track instantly).
    socket.on('physics_update', (telemetry) => {
      if (state.role !== 'guide' || !state.physicsEngine) return;
      state.physicsEngine.pushTelemetry(telemetry);
      // The crate has come to rest: this attempt's report can be shown now.
      if (telemetry.simFinished) app.revealPendingEvaluation();
      const statusLabel = telemetry.isSimulating ? 'In Motion' : (telemetry.simFinished ? 'Stopped' : 'Ready');
      app.setText(el.miniForceLabel, `${telemetry.appliedForce.toFixed(1)} N`);
      app.setText(el.miniStatusLabel, statusLabel);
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

    // Shared by the dial and the canvas handle: readouts, zone, sound, stream.
    function onForceChanged(force) {
      setDynReadout(force);
      applyForceZoneUI(force);
      sfx.playSpringTension(300 + force * 20);
      app.emitPartnerStatus('adjusting_force', force);
      streamGhostVector(force);
    }

    el.opForceRange.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      state.physicsEngine.setAppliedForce(val);
      onForceChanged(val);
    });

    window.addEventListener('physicsForceChange', (e) => {
      const force = e.detail.force;
      el.opForceRange.value = force;
      onForceChanged(force);
    });

    // ==================== OPERATOR CONTROLS ====================
    el.btnApplyForce.addEventListener('click', () => {
      const eng = state.physicsEngine;
      if (eng && eng.state.isSimulating) return; // the previous shot is still sliding
      // A double click used to send two shots before the first verdict came
      // back; the server counted both, so one miss cost two errors (stars).
      if (state.forcePending) return;
      const force = eng.state.appliedForce;
      if (force <= 0) { app.showNotification('Please drag the vector arrow or dial to apply a force first.'); return; }
      state.forcePending = true;
      sfx.playRogerBeep();
      socket.emit('submit_force', { force });
      app.emitPartnerStatus('simulating');
      state.simStatusSent = true;
    });

    el.btnResetCrate.addEventListener('click', () => {
      state.physicsEngine.resetCrate();
      el.opForceRange.value = 0;
      state.lastDynWhole = 0;
      setDynReadout(0);
      applyForceZoneUI(0);
      app.emitPartnerStatus('idle');
    });

    Object.assign(app, { wireEngineAudio, renderOperatorHUD, surfaceBadges });
  }

  window.AppCrate = { install };
})();
