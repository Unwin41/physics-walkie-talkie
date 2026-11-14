/**
 * Co-op client: building a mission's stage and each seat's HUD.
 *
 * The Guide's radio panel (prompt, hints, vocabulary, CRT feed captions),
 * the Operator's stage switch and the space-exam deck, the radio itself
 * (preset orders, replies, the Guide's audio log) and the vocabulary
 * notebook.
 *
 * Plain <script>: publishes window.AppHud; app.js installs it.
 */
(function () {
  'use strict';

  const LAB_TYPES = ['shadow', 'mirror', 'ramp'];
  const RADIO_FLASH_MS = 1000;

  // Guides keep force orders preset-deck; for the light stages the quick
  // transmit buttons swap to the orders that stage actually needs.
  const PRESET_ORDERS = {
    mirror: {
      increase: '"Flatten the mirror!"',
      decrease: '"Steepen the mirror!"',
      pull_right: '"Tilt past 45° to flip the light!"',
      ready: '"Hold that tilt, locking in now, over!"'
    },
    shadow: {
      increase: '"Move the sun higher!"',
      decrease: '"Move the sun lower!"',
      pull_right: '"Push the sun the other way!"',
      ready: '"Hold it there, locking in now, over!"'
    },
    ramp: {
      increase: '"Steepen the ramp!"',
      decrease: '"Flatten the ramp!"',
      pull_right: '"Hold the cart steady!"',
      ready: '"Hold the board there, locking the release, over!"'
    },
    physics: {
      increase: '"Increase the force!"',
      decrease: '"Decrease the force!"',
      pull_right: '"Pull towards the right!"',
      ready: '"Apply the force now, over!"'
    }
  };

  // CRT feed captions on the Guide's telemetry bar per mission type.
  const FEED_TITLES = { quiz: 'Space exam', shadow: 'Shadow mission', mirror: 'Light and mirror', ramp: 'Inclined ramp' };
  const FEED_CAPTIONS = { shadow: 'Sun elevation', mirror: 'Mirror tilt', ramp: 'Cart tilt' };

  function install(app) {
    const { socket, state, el, sfx, MissionUI } = app;

    function operatorStages() {
      return [el.opPhysicsStage, el.quizStage, el.shadowStage, el.mirrorStage, el.rampStage];
    }

    /** Show `stage` (or none) inside the Operator HUD and hide the rest. */
    function showStage(stage) {
      operatorStages().forEach((node) => node.classList.toggle('hidden', node !== stage));
    }

    function showOperatorStage(stage) {
      el.operatorHud.classList.remove('hidden');
      el.guideHud.classList.add('hidden');
      showStage(stage);
    }

    // The top strip's reset button restarts the mission for every stage;
    // "Reset Crate" only reads right on a force round.
    function setRestartButtonLabel(isCrateRound) {
      MissionUI.setRestartLabel(el.btnRestartLevel, isCrateRound);
    }

    function applyGuideShadowPresets(levelType) {
      const presets = PRESET_ORDERS[levelType] || PRESET_ORDERS.physics;
      document.querySelectorAll('.radio-preset-btn').forEach((btn) => {
        if (!btn.dataset.defaultLabel) btn.dataset.defaultLabel = btn.textContent;
        btn.textContent = presets[btn.getAttribute('data-preset')] || btn.dataset.defaultLabel;
      });
    }

    function renderRoleHUD(level, levelType) {
      if (state.role === 'guide') renderGuideHUD(level);
      // Quiz payloads carry no physics fields — routing them through
      // renderOperatorHUD would crash on surface_type and leave the new
      // Operator staring at the previous round's stage forever.
      else if (levelType === 'quiz') renderQuizHUD(level);
      else if (LAB_TYPES.includes(levelType)) app.renderLabHUD(levelType);
      else app.renderOperatorHUD(level);
    }

    /**
     * Rebuild the mission's engine and the seat's HUD (level start and role
     * swap). `level` may be missing on a role swap; the crate engine is then
     * rebuilt for the new role and the HUD left as it is.
     */
    function buildStage(level) {
      const levelType = (level && level.level_type) || 'physics';
      sfx.stopFriction();
      // The Guide's lock must wait for fresh footage.
      state.lastShadowPacket = null;
      state.lastMirrorPacket = null;
      state.lastRampPacket = null;
      state.forcePending = false;
      app.rebuildStageEngines(levelType, level);
      setRestartButtonLabel(levelType === 'physics');
      if (level) renderRoleHUD(level, levelType);
      applyGuideShadowPresets(levelType);
      // Ask the Operator to replay telemetry into the freshly built feed.
      if (state.role === 'guide') socket.emit('state_request');
    }

    // ==================== GUIDE HUD ====================
    function renderHints(hints) {
      el.guideHintsContainer.innerHTML = '';
      (hints || []).forEach((hint) => {
        const span = document.createElement('span');
        span.className = 'hint-pill';
        span.textContent = hint;
        el.guideHintsContainer.appendChild(span);
      });
    }

    /** Two text spans/divs inside `parent`: the English term and its Turkish meaning. */
    function appendVocabPair(parent, tag, enClass, trClass, en, tr) {
      const enNode = document.createElement(tag);
      enNode.className = enClass;
      enNode.textContent = en;
      const trNode = document.createElement(tag);
      trNode.className = trClass;
      trNode.textContent = tr;
      parent.append(enNode, trNode);
    }

    function renderVocabCards(vocab) {
      el.guideVocabContainer.innerHTML = '';
      if (!vocab) return;
      Object.assign(state.allVocab, vocab);
      Object.entries(vocab).forEach(([en, tr]) => {
        const card = document.createElement('div');
        card.className = 'vocab-card elastic-btn';
        appendVocabPair(card, 'span', 'vocab-en', 'vocab-tr', en, tr);
        card.addEventListener('click', () => sendRadioMessage(`Vocabulary Tip: "${en}" means "${tr}"`));
        el.guideVocabContainer.appendChild(card);
      });
    }

    function renderGuideHUD(level) {
      el.guideHud.classList.remove('hidden');
      el.operatorHud.classList.add('hidden');

      el.guideRadioPrompt.textContent = level.guide_data.radio_prompt;
      sfx.playRadioStatic();
      renderHints(level.guide_data.hints);
      renderVocabCards(level.guide_data.vocab);

      const lvlType = level.level_type || 'physics';
      const isLab = LAB_TYPES.includes(lvlType);
      if (lvlType !== 'shadow' && lvlType !== 'mirror') {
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
        if (lvlType !== 'quiz' && level.surface_type) app.surfaceBadges(level);
      }

      el.miniSurfaceLabel.textContent = FEED_TITLES[lvlType]
        || (level.surface_type ? level.surface_type.charAt(0).toUpperCase() + level.surface_type.slice(1) + ' surface' : 'Field mission');
      el.miniForceLabel.textContent = isLab ? '--' : '0.0 N';
      el.miniStatusLabel.textContent = 'Standby';
      if (el.miniForceCaption) {
        // Light stages stream their own live figure under the force slot.
        if (!el.miniForceCaption.dataset.defaultLabel) el.miniForceCaption.dataset.defaultLabel = el.miniForceCaption.textContent;
        el.miniForceCaption.textContent = FEED_CAPTIONS[lvlType] || el.miniForceCaption.dataset.defaultLabel;
      }

      if (el.btnOpenNotebook) el.btnOpenNotebook.classList.remove('hidden');

      addGuideLogItem('system', `Mission ${level.level_number} orders received`);

      // On exam rounds the Guide has no live footage to watch: hide the CRT
      // monitor (a frozen previous-level feed with flickering scanlines looks
      // broken) and keep the question in the radio panel where it belongs. The
      // exam deck lives in the Operator's panel, so the Guide's side stays clean.
      // Shadow rounds DO stream footage (the Operator's sun drag), so the CRT
      // monitor stays on for them — the deck below is only force-specific.
      if (el.guideMonitorFrame) el.guideMonitorFrame.classList.toggle('hidden', lvlType === 'quiz');

      // Guide's lab panels: visible only on their own missions (11-13 shadow,
      // 16-20 mirror, 21-25 ramp), disarmed until the first packet streams in.
      app.resetGuidePanels(lvlType);

      showStage(lvlType === 'quiz' || isLab ? null : el.opPhysicsStage);
    }

    // ==================== SPACE EXAM HUD (QUIZ LEVELS) ====================
    // Levels 6-10 ask a planet question instead of a force run: the Guide holds
    // the English question, the Operator only sees the four candidates and sends
    // an answer, and the server judges it the same way it judges a force shot.
    function renderQuizHUD(level) {
      showOperatorStage(el.quizStage);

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

    document.querySelectorAll('.radio-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => sendRadioMessage(btn.textContent.replace(/['"]/g, '')));
    });

    document.querySelectorAll('.op-reply-btn').forEach((btn) => {
      btn.addEventListener('click', () => sendRadioMessage(btn.getAttribute('data-reply')));
    });

    socket.on('radio_transmission', (data) => {
      sfx.playRadioStatic();
      if (state.role === 'operator') {
        el.operatorRadioSender.textContent = `${data.senderRole.toUpperCase()}:`;
        el.operatorRadioText.textContent = data.message;
        el.operatorRadioText.parentElement.style.borderColor = 'var(--color-terracotta)';
        setTimeout(() => { el.operatorRadioText.parentElement.style.borderColor = 'var(--color-charcoal)'; }, RADIO_FLASH_MS);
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
    function renderNotebook() {
      const list = el.notebookVocabList;
      list.innerHTML = '';
      const entries = Object.entries(state.allVocab);
      if (entries.length === 0) {
        list.innerHTML = '<p class="notebook-empty">No vocabulary collected yet. Finish missions to fill your notebook</p>';
        return;
      }
      entries.forEach(([en, tr]) => {
        const row = document.createElement('div');
        row.className = 'notebook-entry';
        appendVocabPair(row, 'div', 'nb-en', 'nb-tr', en, tr);
        list.appendChild(row);
      });
    }

    if (el.btnOpenNotebook) {
      el.btnOpenNotebook.addEventListener('click', () => {
        if (!el.notebookOverlay) return;
        if (el.notebookVocabList) renderNotebook();
        el.notebookOverlay.classList.remove('hidden');
      });
    }

    if (el.btnCloseNotebook) {
      el.btnCloseNotebook.addEventListener('click', () => {
        if (el.notebookOverlay) el.notebookOverlay.classList.add('hidden');
      });
    }

    Object.assign(app, { showOperatorStage, setRestartButtonLabel, buildStage, addGuideLogItem });
  }

  window.AppHud = { install };
})();
