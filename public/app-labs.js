/**
 * Co-op client: the three light-and-motion labs (shadow, mirror, ramp).
 *
 * All three run the same asymmetric split: the Operator drags BLIND (no
 * flag / pad on their canvas, so they cannot finish a mission alone), the
 * Guide's screen is the only one that draws the target and the Guide alone
 * holds the CONFIRM & LOCK button. The server still judges. LABS below holds
 * everything that differs between the three; the code after it is shared.
 *
 * Plain <script>: publishes window.AppLabs; app.js installs it.
 */
(function () {
  'use strict';

  const ZONE_CLASSES = ['shadow-short', 'shadow-inside', 'shadow-long'];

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
    if (off < -half) return { text: `${Math.round(-off - half)} px short`, cls: 'shadow-short' };
    if (off > half) return { text: `${Math.round(off - half)} px long`, cls: 'shadow-long' };
    return { text: 'On the pad', cls: 'shadow-inside' };
  }

  // Shadow missions: the Guide's shadow panel turns the raw packet into
  // radio-ready words: how many px the tip is short or long of the flag, or
  // On the pad. The Operator's payload says nothing about where the flag is;
  // the streamed tip is compared against the local (true) pad geometry.
  function judgeShadow(eng, telemetry) {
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

    let { text, cls } = padDiff(tipX, t, pole.x);
    // Same rule as shadow-eval: a real shadow behind the pole is aimed away.
    if (Math.abs(tipX - pole.x) > 2 && (tipX - pole.x) * toFlag < 0) {
      text = 'Wrong side';
      cls = 'shadow-short';
    }
    return { text, cls, length: `${Math.round(Math.abs(tipX - pole.x))} px` };
  }

  // Mirror missions: how many px of ground the light is short/long of the
  // receiver, or OFF COURSE when it never lands.
  function judgeMirror(eng, telemetry) {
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
    const verdict = onCourse ? padDiff(beam.tipX, t, pivot.x) : { text: 'Off course', cls: 'shadow-long' };
    verdict.length = beam.landed ? `${Math.round(Math.abs(beam.tipX - pivot.x))} px` : 'OFF';
    return verdict;
  }

  // Ramp missions: how many px the cart's park point is short/long of the
  // pad, or STUCK ON THE BOARD when the slope never beat friction (run = 0).
  function judgeRamp(eng, telemetry) {
    // Same packet-judged tip as the server's submit_ramp (rounded tilt).
    const RE = window.RampEval;
    const run = RE ? RE.runOut(telemetry.angle, eng.modelData()) : Math.max(0, telemetry.tipX - eng.state.baseX);
    if (!(run > 0)) return { text: 'Stuck on the board', cls: 'shadow-short', length: 'Stuck' };
    const verdict = padDiff(eng.state.baseX + run, eng.state.target, eng.state.baseX);
    verdict.length = `${Math.round(run)} px`;
    return verdict;
  }

  /**
   * Per-lab names: state keys, the engine factory, the Operator stage, the
   * Guide panel nodes, the lock / reset controls and the drag sound.
   */
  const LABS = {
    shadow: {
      engine: 'shadowEngine', packet: 'lastShadowPacket', zone: 'lastShadowZone',
      create: (authority, opts) => window.createShadowEngine(authority, opts),
      destroy: () => window.destroyShadowEngine(),
      onUpdate: 'onShadowUpdate', emitUpdate: 'emitShadowUpdate', adjusting: 'adjusting_sun',
      stage: 'shadowStage',
      panel: { ops: 'guideShadowOps', angle: 'gSunAngle', length: 'gShadowLength', diff: 'gShadowDiff' },
      feedLive: 'Shadow feed live: only you see the flag. Read its distance to the Operator',
      packetAngle: (telemetry) => telemetry.elevation,
      moving: 'Moving Sun',
      judge: judgeShadow,
      // Locking the sun is instant (no crate animation): the server judges with
      // shadow-eval.js and emits evaluation_result with mode 'shadow', which
      // both players show like a quiz report. The Guide confirms with the raw
      // coordinates of the Operator's last streamed packet — the exact sun the
      // server clamps and judges, so screens and verdict cannot disagree.
      lock: {
        button: 'btnGuideLockSun', event: 'submit_sun',
        payload: (packet) => ({ sunX: packet.sunX, sunY: packet.sunY }),
        missing: 'No telemetry yet. Ask the Operator to move the sun first',
        sent: 'Confirming the shadow line... locking the sun, over!'
      },
      reset: { button: 'btnResetSun', method: 'resetSun' },
      move: { event: 'shadowSunMove', pitch: (detail) => 300 + (260 - detail.sunY) * 4 }
    },
    mirror: {
      engine: 'mirrorEngine', packet: 'lastMirrorPacket', zone: 'lastMirrorZone',
      create: (authority, opts) => window.createMirrorEngine(authority, opts),
      destroy: () => window.destroyMirrorEngine(),
      onUpdate: 'onMirrorUpdate', emitUpdate: 'emitMirrorUpdate', adjusting: 'adjusting_mirror',
      stage: 'mirrorStage',
      panel: { ops: 'guideMirrorOps', angle: 'gMirrorAngle', length: 'gBeamReach', diff: 'gBeamDiff' },
      feedLive: 'Mirror feed live: only you see the receiver pad. Read its distance to the Operator',
      packetAngle: (telemetry) => telemetry.angle,
      moving: 'Tilting Mirror',
      judge: judgeMirror,
      lock: {
        button: 'btnGuideLockMirror', event: 'submit_mirror',
        payload: (packet) => ({ angle: packet.angle }),
        missing: 'No telemetry yet. Ask the Operator to tilt the mirror',
        sent: 'Confirming the bounce line... locking the tilt, over!'
      },
      reset: { button: 'btnResetMirror', method: 'resetMirror' },
      move: { event: 'mirrorMove', pitch: (detail) => 300 + (detail.angle + 84) * 4 }
    },
    ramp: {
      engine: 'rampEngine', packet: 'lastRampPacket', zone: 'lastRampZone',
      create: (authority, opts) => window.createRampEngine(authority, opts),
      destroy: () => window.destroyRampEngine(),
      onUpdate: 'onRampUpdate', emitUpdate: 'emitRampUpdate', adjusting: 'adjusting_ramp',
      stage: 'rampStage',
      panel: { ops: 'guideRampOps', angle: 'gRampAngle', length: 'gCartRun', diff: 'gCartDiff' },
      feedLive: 'Ramp feed live: only you see the landing pad. Read its distance to the Operator',
      packetAngle: (telemetry) => telemetry.angle,
      moving: 'Tilting Ramp',
      judge: judgeRamp,
      lock: {
        button: 'btnGuideLockRamp', event: 'submit_ramp',
        payload: (packet) => ({ angle: packet.angle }),
        missing: 'No telemetry yet. Ask the Operator to tilt the ramp',
        sent: 'Confirming the coast line... locking the release, over!'
      },
      reset: { button: 'btnResetRamp', method: 'resetRamp' },
      move: { event: 'rampMove', pitch: (detail) => 300 + (detail.angle + 84) * 4 }
    }
  };
  const LAB_KINDS = Object.keys(LABS);

  function install(app) {
    const { socket, state, el, sfx, MissionUI } = app;

    /** Swap a Guide-panel figure's text and its short / inside / long colour. */
    function paintZone(node, text, cls) {
      if (!node) return;
      app.setText(node, text);
      node.classList.remove(...ZONE_CLASSES);
      node.classList.add(cls);
    }

    // ==================== ENGINES ====================
    /**
     * Fresh, HiDPI-scaled canvases + engine on every level/role change (no
     * stale contexts, listeners or render loops). Every other stage's engine
     * is torn down first, so a lab left behind cannot keep animating, playing
     * drag sounds or answering state_request on the next mission.
     */
    function rebuildStageEngines(levelType, level) {
      const authority = state.role === 'operator';
      const lab = LABS[levelType];
      LAB_KINDS.forEach((kind) => {
        LABS[kind].destroy();
        state[LABS[kind].engine] = null;
      });
      if (lab) {
        // createPhysicsEngine() tears the crate engine down on force rounds.
        if (state.physicsEngine) state.physicsEngine.destroy();
        state.physicsEngine = null;
        state[lab.engine] = lab.create(authority, { showTarget: !authority });
        state[lab.engine].setLevelData(level);
        wireLabEngine(levelType);
        return;
      }
      state.physicsEngine = window.createPhysicsEngine(authority);
      app.wireEngineAudio();
    }

    // The Operator's drag streams a 30 FPS packet (change-detected in the
    // engine) plus a throttled partner status, while the local readouts
    // re-render per packet. The Guide's snap cue and lock wait for fresh footage.
    function wireLabEngine(kind) {
      const lab = LABS[kind];
      state[lab.zone] = null;
      state[lab.packet] = null;
      state[lab.engine][lab.onUpdate] = (telemetry) => {
        if (state.role === 'operator') {
          socket.emit(`${kind}_update`, telemetry);
          if (telemetry.isDragging) app.emitPartnerStatus(lab.adjusting);
        }
        updateLabReadouts(kind);
      };
    }

    // Live HUD on the Operator's stage header (angle + length). Co-op figures
    // stay NEUTRAL on purpose: no zone colouring, no "inside" snap cue — the
    // flag, the pad and the success state are the Guide's knowledge, so a
    // solo-minded Operator cannot finish a mission that never tells them
    // where the target stands.
    function updateLabReadouts(kind) {
      MissionUI.paintLabReadouts(kind, state[LABS[kind].engine], el);
    }

    // The rebuilt Guide feed (or a returning partner) needs the current
    // scene replayed, or it shows the default one until the next drag and
    // keeps CONFIRM & LOCK disabled.
    function replayLabFeeds() {
      LAB_KINDS.forEach((kind) => {
        const engine = state[LABS[kind].engine];
        if (engine) engine[LABS[kind].emitUpdate](true);
      });
    }

    // The Guide rebuilt its feed — replay the current scene so it is not blank.
    socket.on('state_request', () => {
      if (state.role !== 'operator') return;
      if (state.physicsEngine) state.physicsEngine.emitTelemetry(true);
      replayLabFeeds();
    });

    /** The Operator's lab engine shows its verdict ring after a lock. */
    function applyLabOutcome(evaluation) {
      const lab = LABS[evaluation.mode];
      if (lab && state.role === 'operator' && state[lab.engine]) {
        state[lab.engine].applyOutcome(evaluation.outcome);
      }
    }

    // ==================== HUDS ====================
    // Engine has already been built in level_start (both roles need one: the
    // Operator drags, the Guide animates the feed); this only swaps the HUD.
    function renderLabHUD(kind) {
      app.showOperatorStage(el[LABS[kind].stage]);
      app.setRestartButtonLabel(false);
      state[LABS[kind].zone] = null;
      updateLabReadouts(kind);
    }

    // Guide's lab panels: only the current lab's panel is visible, disarmed
    // until the first Operator packet streams in (no confirming a scene never
    // seen).
    function resetGuidePanels(levelType) {
      LAB_KINDS.forEach((kind) => {
        const lab = LABS[kind];
        const active = kind === levelType;
        if (el[lab.panel.ops]) el[lab.panel.ops].classList.toggle('hidden', !active);
        state[lab.packet] = null;
        if (el[lab.lock.button]) el[lab.lock.button].disabled = true;
        if (!active) return;
        if (el[lab.panel.angle]) el[lab.panel.angle].textContent = '--';
        paintZone(el[lab.panel.length], '-- px', 'shadow-inside');
        paintZone(el[lab.panel.diff], 'Waiting for feed', 'shadow-inside');
        app.addGuideLogItem('system', lab.feedLive);
      });
    }

    // ==================== GUIDE FEEDS ====================
    // The Operator's drag streams into the Guide's CRT feed (the engine LERPs
    // toward the packet), the telemetry bar tracks the angle instead of a
    // force dial, the Guide's panel wordifies the packet, and the snap cue
    // plays when the tip lands on the pad.
    function onGuidePacket(kind, telemetry) {
      const lab = LABS[kind];
      const eng = state[lab.engine];
      if (state.role !== 'guide' || !eng) return;
      eng.pushTelemetry(telemetry);

      const angleLabel = `${Math.round(lab.packetAngle(telemetry))}°`;
      app.setText(el.miniForceLabel, angleLabel);
      app.setText(el.miniStatusLabel, telemetry.isDragging ? lab.moving : 'Ready');

      state[lab.packet] = telemetry;
      const verdict = lab.judge(eng, telemetry);
      paintZone(el[lab.panel.diff], verdict.text, verdict.cls);
      if (el[lab.panel.angle]) el[lab.panel.angle].textContent = angleLabel;
      app.setText(el[lab.panel.length], verdict.length);

      // Live footage is flowing: the Guide may confirm a lock.
      if (el[lab.lock.button]) el[lab.lock.button].disabled = false;

      // Snap cue when the tip enters the pad — the Guide's "that's the spot".
      if (state[lab.zone] !== verdict.cls) {
        if (verdict.cls === 'shadow-inside' && !telemetry.isDragging) sfx.playTargetSnap();
        state[lab.zone] = verdict.cls;
      }
    }

    // ==================== CONTROLS ====================
    LAB_KINDS.forEach((kind) => {
      const lab = LABS[kind];
      socket.on(`${kind}_update`, (telemetry) => onGuidePacket(kind, telemetry));

      // Guide-side CONFIRM & LOCK, fed by the Operator's last relayed packet
      // so the judged scene is exactly the scene their screen animated.
      const lockBtn = el[lab.lock.button];
      if (lockBtn) {
        lockBtn.addEventListener('click', () => {
          const packet = state[lab.packet];
          if (!packet) {
            app.addGuideLogItem('system', lab.lock.missing);
            return;
          }
          sfx.playRogerBeep();
          app.emitPartnerStatus('simulating');
          app.addGuideLogItem('guide', lab.lock.sent);
          socket.emit(lab.lock.event, lab.lock.payload(packet));
          // One verdict per lock: a double click would be judged (and counted
          // as an error) twice. The next telemetry packet re-arms the button.
          lockBtn.disabled = true;
        });
      }

      // Clicking reset only makes sense where a stage engine is live; the guard
      // also keeps a Guide misclick from wobbling their feed's local state.
      el[lab.reset.button].addEventListener('click', () => {
        const engine = state[lab.engine];
        if (!engine || !engine.isAuthority) return;
        engine[lab.reset.method]();
        state[lab.zone] = null;
        updateLabReadouts(kind);
        app.emitPartnerStatus('idle');
      });

      // Drag feedback sound (frequency tracks the sun height / the tilt).
      window.addEventListener(lab.move.event, (e) => {
        if (!state[lab.engine]) return;
        sfx.playSpringTension(lab.move.pitch(e.detail));
      });
    });

    Object.assign(app, { rebuildStageEngines, renderLabHUD, resetGuidePanels, applyLabOutcome });
  }

  window.AppLabs = { install };
})();
