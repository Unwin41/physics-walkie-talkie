/**
 * App controller: boots the co-op client and wires its modules together.
 *
 * The client is split by concern into plain scripts that each publish an
 * installer (window.AppConnection, AppCrate, AppLabs, AppHud, AppMission;
 * window.AppState holds the state + DOM map). bootGame() builds the shared
 * `app` context — socket, state, el, sfx and a few core helpers — and
 * installs every module into it. A module adds the functions the others
 * need to `app`, and they are always called through `app` at event time,
 * so install order never matters for those cross-calls.
 *
 * The loader in index.html injects the app-*.js files and then this one, in
 * order, once Socket.IO is available.
 */

/**
 * Everything starts in bootGame(). It used to be a bare DOMContentLoaded
 * listener, but app.js is injected by the Socket.IO loader in <head>, so it
 * can arrive after the parser has already finished — in which case that event
 * never fires again and the whole controller stayed dead. bootGame() therefore
 * runs on DOMContentLoaded when the document is still parsing, and right away
 * when it is not.
 */
function bootGame() {
  // '' / undefined keeps the original same-origin behaviour; a configured
  // server (config.js or ?server=) lets a static host reach the co-op server.
  const socket = io(window.PHYSICS_WALKIE_SERVER || undefined);

  const state = window.AppState.createState();

  // Demo jump: index.html?level=N skips the dashboard and dials that mission
  // as soon as the room is open. Range itself is final-checked server-side;
  // a bad value just surfaces the normal select_level_error toast.
  const urlLevel = parseInt(new URLSearchParams(window.location.search).get('level'), 10);
  if (Number.isInteger(urlLevel) && urlLevel >= 1) {
    state.startLevelOverride = urlLevel;
  }

  // ==================== SOUND SYNTHESIZER ====================
  // Lives in the public/sfx.js module.
  const sfx = new window.SoundFX(() => state.audioEnabled);
  const MissionUI = window.MissionUI; // shared mission screens (mission-ui.js)

  document.addEventListener('click', (e) => {
    if (e.target.closest('button')) sfx.playClick();
  });

  // ==================== PHYSICS & FX ====================
  // Fresh, HiDPI-scaled canvases + engine on every level/role change (no stale contexts)
  state.physicsEngine = window.createPhysicsEngine(true);
  state.effectsCannon = new window.VectorEffectsCannon('effects-canvas');

  // ==================== DOM ELEMENTS ====================
  const el = window.AppState.collectElements();
  const notify = MissionUI.createNotifier(el.notificationBar);

  // ==================== VIEW MANAGEMENT ====================
  const VIEWS = {
    'lobby': el.lobbyScreen,
    'waiting': el.waitingScreen,
    'game': el.gameScreen,
    'level-select': el.levelSelectScreen
  };

  function showView(viewId) {
    Object.values(VIEWS).forEach((view) => {
      if (view) { view.classList.remove('active'); view.classList.add('hidden'); }
    });
    const target = VIEWS[viewId];
    if (target) { target.classList.add('active'); target.classList.remove('hidden'); }
  }

  function showNotification(msg, duration = 4000) {
    notify(msg, duration);
  }

  /** Write `text` only when it changed (30 FPS feeds repaint the same labels). */
  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  // ==================== AUDIO TOGGLE ====================
  el.audioToggleBtn.addEventListener('click', () => {
    state.audioEnabled = !state.audioEnabled;
    el.audioIconBox.innerHTML = state.audioEnabled
      ? '<iconify-icon icon="pixelarticons:volume-2" class="ui-icon"></iconify-icon>'
      : '<iconify-icon icon="pixelarticons:volume-x" class="ui-icon"></iconify-icon>';
    el.audioStatusText.textContent = state.audioEnabled ? 'Sound on' : 'Sound off';
    if (state.audioEnabled) sfx.playRogerBeep();
    else sfx.stopFriction();
  });

  const app = {
    socket,
    state,
    el,
    sfx,
    MissionUI,
    missionTimer: MissionUI.createMissionTimer(el.levelTimerDisplay),
    showView,
    showNotification,
    setText
  };
  [window.AppConnection, window.AppCrate, window.AppLabs, window.AppHud, window.AppMission]
    .forEach((module) => module.install(app));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootGame);
} else {
  bootGame();
}
