/**
 * Physics Walkie-Talkie — mission UI for the co-op client (app.js).
 *
 * The mission screens: progress tracker, star rows, the live force readout
 * pulse and the verdict modal. Anything here takes its DOM nodes as
 * arguments, so app.js keeps its own `el` map and state.
 *
 * Plain <script>: publishes window.MissionUI.
 */
(function () {
  'use strict';

  const STAR_POINTS = '12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26';

  // ==================== MODAL SVG ICONS ====================
  const ICONS = {
    success: `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-sage)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <circle cx="12" cy="12" r="6"></circle>
      <circle cx="12" cy="12" r="2" fill="var(--color-sage)"></circle>
    </svg>`,
    crash: `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-terracotta)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
      <line x1="12" y1="9" x2="12" y2="13"></line>
      <line x1="12" y1="17" x2="12.01" y2="17"></line>
    </svg>`,
    stall: `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="var(--color-charcoal)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="10"></circle>
      <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
    </svg>`
  };

  /**
   * Verdict banner data for every miss: stamp text, heading and report icon.
   * Light rounds reuse the force report icons (stall = did not reach, crash =
   * overshot) — the stamp + title carry each topic's wording.
   */
  const MISS_BANNERS = {
    quiz: {
      wrong: { stamp: 'WRONG PLANET', title: 'Wrong answer', svg: ICONS.crash }
    },
    shadow: {
      too_long: { stamp: 'LONG SHADOW', title: 'Shadow too long', svg: ICONS.crash },
      wrong_side: { stamp: 'WRONG SIDE', title: 'Wrong direction', svg: ICONS.stall },
      default: { stamp: 'SHORT SHADOW', title: 'Shadow too short', svg: ICONS.stall }
    },
    // "off course" = a beam that never touched the ground.
    mirror: {
      too_long: { stamp: 'LONG REACH', title: 'Light too far', svg: ICONS.crash },
      wrong_side: { stamp: 'OFF COURSE', title: 'The light never landed', svg: ICONS.stall },
      default: { stamp: 'SHORT REACH', title: 'Light too short', svg: ICONS.stall }
    },
    // too_shallow = static friction won, the cart never left the board.
    ramp: {
      too_long: { stamp: 'OVERSHOT', title: 'Cart too far', svg: ICONS.crash },
      too_shallow: { stamp: 'TOO SHALLOW', title: 'The cart never started', svg: ICONS.stall },
      default: { stamp: 'SHORT COAST', title: 'Cart too short', svg: ICONS.stall }
    },
    physics: {
      too_high: { stamp: 'OVERSHOOT ERROR', title: 'Too much force', svg: ICONS.crash },
      default: { stamp: 'STALLED / FRICTION', title: 'Not enough force', svg: ICONS.stall }
    }
  };

  function missBanner(evaluation) {
    const table = MISS_BANNERS[evaluation.mode] || MISS_BANNERS.physics;
    return table[evaluation.outcome] || table.default || table.wrong;
  }

  /** Measured figures the Guide report adds in front of a light-round miss. */
  const LIGHT_STATS = {
    shadow: (e) => `Sun at ${e.sunElevation}°, shadow ${e.shadowLength} px.`,
    mirror: (e) => `Mirror at ${e.playerAngle}°, beam ${e.beamLength} px.`,
    ramp: (e) => `Board at ${e.playerAngle}°, coast ${e.runLength} px.`
  };

  function calculateStars(elapsedSeconds, errors) {
    if (errors === 0 && elapsedSeconds < 20) return 3;
    if (errors <= 1 || elapsedSeconds < 40) return 2;
    return 1;
  }

  function formatElapsed(seconds) {
    return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  }

  function renderStars(count) {
    const star = (fill) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="${fill}" stroke="#2B3539" stroke-width="1.5"><polygon points="${STAR_POINTS}"/></svg>`;
    let html = '<div class="star-row">';
    for (let i = 1; i <= 3; i++) html += star(i <= count ? '#E8B949' : '#D9D0C8');
    return html + '</div>';
  }

  function renderStarsMini(count) {
    let html = '';
    for (let i = 1; i <= 3; i++) {
      html += `<svg width="11" height="11" viewBox="0 0 24 24" fill="${i <= count ? '#E8B949' : 'none'}" stroke="#2B3539" stroke-width="2"><polygon points="${STAR_POINTS}"/></svg>`;
    }
    return html;
  }

  /** Restart the readout's CSS tick animation. */
  function pulseDynValue(node) {
    if (!node) return;
    node.classList.remove('tick');
    void node.offsetWidth; // restart the CSS animation
    node.classList.add('tick');
  }

  /** Mission dots: done (check), current (active), still ahead (plain). */
  function renderProgressTracker(container, current, total) {
    if (!container) return;
    container.innerHTML = '';
    container.setAttribute('role', 'list');
    container.setAttribute('aria-label', `Mission ${current} of ${total}`);
    for (let i = 1; i <= total; i++) {
      const step = document.createElement('div');
      step.className = 'step-node';
      step.setAttribute('role', 'listitem');
      step.setAttribute('aria-label', `Mission ${i}${i < current ? ', done' : i === current ? ', current' : ''}`);
      if (i < current) {
        step.classList.add('completed');
        step.innerHTML = '<iconify-icon icon="pixelarticons:check" style="width: 13px; height: 13px;"></iconify-icon>';
      } else if (i === current) {
        step.classList.add('active');
        step.textContent = i;
      } else {
        step.textContent = i;
      }
      container.appendChild(step);
      if (i < total) {
        const connector = document.createElement('div');
        connector.className = `step-connector ${i < current ? 'completed' : ''}`;
        connector.setAttribute('aria-hidden', 'true');
        container.appendChild(connector);
      }
    }
  }

  /**
   * Fill the verdict modal's report half: time taken, force figures (crate
   * rounds) and the message. `showFigures` is false for the blind co-op
   * Operator: the target force and the light-round measurements are the
   * Guide's knowledge.
   */
  function paintVerdictReport(el, evaluation, { formattedTime, showFigures }) {
    el.statTimeTaken.textContent = formattedTime;

    if (evaluation.mode in LIGHT_STATS || evaluation.mode === 'quiz') {
      // No force figures in a shadow/mirror/ramp/exam round: the feedback text
      // is the report (for light rounds the measured numbers appear on the
      // Guide's copy only — the blind Operator gets the plain radio feedback).
      el.modalStatsBox.classList.add('hidden');
      let message = evaluation.feedbackText;
      if (evaluation.outcome === 'success') {
        message = [evaluation.feedbackText, evaluation.explanation].filter(Boolean).join(' ');
      } else if (showFigures && LIGHT_STATS[evaluation.mode]) {
        message = `${LIGHT_STATS[evaluation.mode](evaluation)} ${evaluation.feedbackText || ''}`.trim();
      }
      // Space exam miss: the scanner file of the planet that was locked in
      // (a correct pick already carries the explanation).
      const fact = evaluation.mode === 'quiz' && evaluation.outcome !== 'success' &&
        typeof window.PW_planetFact === 'function'
        ? window.PW_planetFact(evaluation.playerAnswer)
        : '';
      el.modalMessage.textContent = fact ? `${message} Scanner file: ${fact}` : message;
      return;
    }

    el.modalStatsBox.classList.remove('hidden');
    el.statAppliedForce.textContent = `${evaluation.appliedForce.toFixed(1)} N`;
    if (el.statTargetRow) el.statTargetRow.classList.toggle('hidden', !showFigures);
    if (showFigures) {
      // The window that truly lands — the legacy ±tolerance is looser on ice.
      const range = evaluation.successRange;
      el.statTargetForce.textContent = range
        ? `${evaluation.targetForce} N (${range.min.toFixed(1)}–${range.max.toFixed(1)} N)`
        : `${evaluation.targetForce} N (±${evaluation.tolerance} N)`;
    }
    el.modalMessage.textContent = evaluation.feedbackText;
  }

  /**
   * Fill the verdict modal's banner half (theme, stamp, title, icon, stars,
   * retry/next buttons), play the matching sound and open the modal. `stars`
   * is the award for a success and ignored on a miss.
   */
  function paintVerdictBanner(el, evaluation, { stars, sfx }) {
    const success = evaluation.outcome === 'success';
    const banner = success
      ? { stamp: 'LEVEL COMPLETED', title: 'Mission complete', svg: ICONS.success }
      : missBanner(evaluation);

    if (success) sfx.playSuccessChime();
    else sfx.playErrorThud();

    el.modalContentCard.className = success ? 'modal-card notebook-sheet success-theme' : 'modal-card notebook-sheet';
    el.modalStampBadge.textContent = banner.stamp;
    el.modalTitle.textContent = banner.title;
    el.modalIcon.innerHTML = banner.svg;

    if (el.modalStarsBox) {
      if (success) el.modalStarsBox.innerHTML = renderStars(stars);
      el.modalStarsBox.classList.toggle('hidden', !success);
    }
    el.btnModalRetry.classList.toggle('hidden', success);
    el.btnModalNext.classList.toggle('hidden', !success);

    el.feedbackModal.classList.remove('hidden');
    // Keyboard and screen-reader users land on the modal's next step.
    (success ? el.btnModalNext : el.btnModalRetry).focus({ preventScroll: true });
  }

  // ==================== SMALL SHARED HUD PIECES ====================

  /** Notification bar: show `msg`, hide again after `duration` ms. */
  function createNotifier(bar) {
    let timer = null;
    return function showNotification(msg, duration = 4000) {
      bar.textContent = msg;
      bar.classList.remove('hidden');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => bar.classList.add('hidden'), duration);
    };
  }

  /** The mm:ss mission clock in the level banner. stop() returns the time. */
  function createMissionTimer(display) {
    let interval = null;
    let startedAt = Date.now();
    const elapsed = () => Math.floor((Date.now() - startedAt) / 1000);
    const paint = () => {
      const s = elapsed();
      if (display) display.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    return {
      start() {
        if (interval) clearInterval(interval);
        startedAt = Date.now();
        paint();
        interval = setInterval(paint, 1000);
      },
      stop() {
        if (interval) { clearInterval(interval); interval = null; }
        const seconds = elapsed();
        return { seconds, formatted: formatElapsed(seconds) };
      },
      /** Halt the clock without reading it (leaving a mission). */
      halt() {
        if (interval) { clearInterval(interval); interval = null; }
      }
    };
  }

  /** "Reset Crate" on force rounds, "Reset Mission" on every other stage. */
  function setRestartLabel(button, isCrateRound) {
    const span = button ? button.querySelector('span') : null;
    if (!span) return;
    if (!span.dataset.defaultLabel) span.dataset.defaultLabel = span.textContent;
    span.textContent = isCrateRound ? span.dataset.defaultLabel : 'Restart mission';
  }

  /** Dynamometer text + a tick pulse whenever the whole newton changes. */
  function setDynReadout(el, state, force) {
    el.opSliderDisplay.textContent = `${force.toFixed(1)} N`;
    el.opDynValue.textContent = `${force.toFixed(1)} N`;
    const whole = Math.round(force);
    if (state.lastDynWhole !== whole) {
      state.lastDynWhole = whole;
      pulseDynValue(el.opDynValue);
    }
  }

  /** Colour the force dial by landing zone; snap cue when it lands centred. */
  function applyForceZone(el, engine, force, sfx) {
    if (!engine) return;
    const target = engine.targetForce || engine.state.targetForce;
    const zone = !(target > 0) ? '' : engine.zoneForForce(force);
    [el.opDynValue, el.opSliderDisplay].forEach((node) => {
      if (!node) return;
      // The stylesheet keys off the `dyn-` prefixed classes; adding the bare
      // zone name left the dial uncoloured and let stale zones pile up.
      node.classList.remove('dyn-under', 'dyn-target', 'dyn-over');
      if (zone) node.classList.add(`dyn-${zone}`);
    });
    // Snap cue only when the crate would stop centred on the flag
    if (target > 0 && Math.abs(engine.landingOffsetFor(force)) < 6) sfx.playTargetSnap();
  }

  /** Operator readouts per lab stage: the two value nodes and how to fill them. */
  const LAB_READOUTS = {
    shadow: {
      nodes: ['opSunAngle', 'opShadowLength'],
      values: (eng) => [`${Math.round(eng.elevationDeg())}°`, `${Math.round(eng.shadowLength())} px`]
    },
    mirror: {
      nodes: ['opMirrorAngle', 'opBeamReach'],
      values: (eng) => [`${Math.round(eng.angleDeg())}°`, eng.beamTip().landed ? `${Math.round(eng.beamReach())} px` : 'Off']
    },
    ramp: {
      nodes: ['opRampAngle', 'opCartRun'],
      values: (eng) => {
        const run = eng.cartRun();
        return [`${Math.round(eng.angleDeg())}°`, run > 0 ? `${Math.round(run)} px` : 'Stuck'];
      }
    }
  };

  /**
   * Paint a lab stage's Operator readouts. The blind Operator gets plain
   * figures — colouring them by zone would reveal where the pad is.
   */
  function paintLabReadouts(kind, engine, el) {
    if (!engine) return;
    const spec = LAB_READOUTS[kind];
    const nodes = spec.nodes.map((name) => el[name]);
    spec.values(engine).forEach((text, i) => { if (nodes[i]) nodes[i].textContent = text; });
  }

  /** Archive card caption for a mission type. */
  function levelCardLabel(levelType, surfaceType) {
    return {
      quiz: 'Space exam',
      shadow: 'Shadow',
      mirror: 'Mirror',
      ramp: 'Ramp'
    }[levelType] || (s => s.charAt(0).toUpperCase() + s.slice(1))(String(surfaceType || ''));
  }

  const LOCK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';

  /**
   * The mission archive grid. `cards` are { number, type, surface, unlocked,
   * stars, current }; `onPick(number)` runs for an open card, `onLocked(number)`
   * for a locked one.
   */
  function renderLevelGrid(grid, cards, { onPick, onLocked }) {
    if (!grid) return;
    grid.innerHTML = '';
    // Number and caption come from the server's level list, so they go in as
    // text; only the fixed star and lock icons are markup.
    const span = (className, text) => {
      const node = document.createElement('span');
      node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };
    cards.forEach((c) => {
      const card = document.createElement('button');
      card.className = `level-card elastic-btn ${c.unlocked ? 'unlocked' : 'locked'} ${c.current ? 'current' : ''}`;
      card.setAttribute('aria-label', `Mission ${c.number}, ${c.unlocked ? levelCardLabel(c.type, c.surface) : 'locked'}, ${c.stars} of 3 stars`);
      const stars = span('level-card-stars');
      stars.innerHTML = renderStarsMini(c.stars);
      card.append(
        span('level-card-num', c.number),
        span('level-card-surface', c.unlocked ? levelCardLabel(c.type, c.surface) : ''),
        stars
      );
      if (!c.unlocked) {
        const lock = span('level-lock-icon');
        lock.innerHTML = LOCK_SVG;
        card.appendChild(lock);
      }
      card.addEventListener('click', () => (c.unlocked ? onPick(c.number) : onLocked(c.number)));
      grid.appendChild(card);
    });
  }

  window.MissionUI = {
    ICONS,
    createNotifier,
    createMissionTimer,
    setRestartLabel,
    setDynReadout,
    applyForceZone,
    paintLabReadouts,
    levelCardLabel,
    renderLevelGrid,
    calculateStars,
    formatElapsed,
    renderStars,
    renderStarsMini,
    pulseDynValue,
    renderProgressTracker,
    missBanner,
    paintVerdictReport,
    paintVerdictBanner
  };
})();
