/**
 * Physics Walkie-Talkie — mission UI shared by the co-op client (app.js) and
 * the solo build (solo.js).
 *
 * Both modes run the same mission screens: progress tracker, star rows, the
 * live force readout pulse and the verdict modal. Anything here takes its DOM
 * nodes as arguments, so each mode keeps its own `el` map and state, and a fix
 * to the shared screens lands in both modes at once.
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
      wrong: { stamp: 'WRONG PLANET', title: 'Wrong Answer!', svg: ICONS.crash }
    },
    shadow: {
      too_long: { stamp: 'LONG SHADOW', title: 'Shadow Too Long!', svg: ICONS.crash },
      wrong_side: { stamp: 'WRONG SIDE', title: 'Wrong Direction!', svg: ICONS.stall },
      default: { stamp: 'SHORT SHADOW', title: 'Shadow Too Short!', svg: ICONS.stall }
    },
    // "off course" = a beam that never touched the ground.
    mirror: {
      too_long: { stamp: 'LONG REACH', title: 'Light Too Far!', svg: ICONS.crash },
      wrong_side: { stamp: 'OFF COURSE', title: 'The Light Never Landed!', svg: ICONS.stall },
      default: { stamp: 'SHORT REACH', title: 'Light Too Short!', svg: ICONS.stall }
    },
    // too_shallow = static friction won, the cart never left the board.
    ramp: {
      too_long: { stamp: 'OVERSHOT', title: 'Cart Too Far!', svg: ICONS.crash },
      too_shallow: { stamp: 'TOO SHALLOW', title: 'The Cart Never Started!', svg: ICONS.stall },
      default: { stamp: 'SHORT COAST', title: 'Cart Too Short!', svg: ICONS.stall }
    },
    physics: {
      too_high: { stamp: 'OVERSHOOT ERROR', title: 'Too Much Force!', svg: ICONS.crash },
      default: { stamp: 'STALLED / FRICTION', title: 'Insufficient Force!', svg: ICONS.stall }
    }
  };

  function missBanner(evaluation) {
    const table = MISS_BANNERS[evaluation.mode] || MISS_BANNERS.physics;
    return table[evaluation.outcome] || table.default || table.wrong;
  }

  /** Measured figures the Guide/solo report adds in front of a light-round miss. */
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
    for (let i = 1; i <= total; i++) {
      const step = document.createElement('div');
      step.className = 'step-node';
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
      ? { stamp: 'LEVEL COMPLETED', title: 'LEVEL COMPLETED!', svg: ICONS.success }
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
  }

  window.MissionUI = {
    ICONS,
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
