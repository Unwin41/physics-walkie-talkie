/**
 * Co-op client: the link to the server and the room around the mission.
 *
 * Reconnect and seat recovery, the latency ping, partner presence, the lobby
 * (create / join / leaderboard) and the room events that move a player
 * between the lobby, the waiting room and back.
 *
 * Plain <script>: publishes window.AppConnection; app.js installs it.
 */
(function () {
  'use strict';

  // High-frequency statuses (force dragging) are coalesced so the room does not
  // get a broadcast on every input event; state changes go out immediately.
  const THROTTLED_STATUSES = new Set(['adjusting_force', 'adjusting_sun', 'adjusting_mirror', 'adjusting_ramp']);
  const STATUS_THROTTLE_MS = 100;
  const PING_INTERVAL_MS = 3000;
  const IDLE_PILL_MS = 3000;
  // Give up on a dropped room after this long and fall back to the lobby.
  const RECONNECT_GIVE_UP_MS = 12000;
  // player_left: let the notification be read before the lobby replaces the HUD.
  const LOBBY_RETURN_DELAY_MS = 4000;

  // A phone that slept or switched networks can hold a socket that still
  // reports "connected" although the server dropped it; anything emitted on it
  // is lost and the tap seems to do nothing. Lobby requests therefore wait for
  // a reply, and when none comes they force a fresh connection and resend.
  const LOBBY_REPLY_MS = 6000;
  const LOBBY_ATTEMPTS = 3;

  function install(app) {
    const { socket, state, el, sfx } = app;
    const showNotification = app.showNotification;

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

    // ==================== LATENCY PING ====================
    function startPingLoop() {
      stopPingLoop();
      if (el.latencyBadge) el.latencyBadge.classList.remove('hidden');
      state.pingInterval = setInterval(() => {
        socket.emit('ping_check', { sentAt: Date.now() });
      }, PING_INTERVAL_MS);
    }

    function stopPingLoop() {
      if (state.pingInterval) { clearInterval(state.pingInterval); state.pingInterval = null; }
    }

    socket.on('pong_check', (data) => {
      state.latencyMs = Date.now() - data.sentAt;
      if (el.latencyBadge) el.latencyBadge.textContent = `Connected (${state.latencyMs}ms)`;
    });

    // ==================== PARTNER STATUS ====================
    function emitPartnerStatus(status, value) {
      const now = performance.now();
      if (THROTTLED_STATUSES.has(status) && now - state.lastStatusEmit < STATUS_THROTTLE_MS) return;
      state.lastStatusEmit = now;
      socket.emit('status_update', value === undefined ? { status } : { status, value });
    }

    // An "idle" pill hides itself after a moment. The timer is kept so a newer
    // status arriving in that window is not hidden by the older idle.
    let idlePillTimer = null;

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
      clearTimeout(idlePillTimer);
      idlePillTimer = null;
      if (data.status === 'idle') {
        idlePillTimer = setTimeout(() => el.partnerStatusPill.classList.add('hidden'), IDLE_PILL_MS);
      }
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
      if (!state.roomId) return;
      // Some transports null out socket.id before this fires; only overwrite
      // with a real id so the rejoin still has something to claim with.
      if (socket.id) state.prevSocketId = socket.id;
      showReconnectOverlay('Disconnected. Attempting to restore connection...');
      startReconnectProgress();
      clearTimeout(state.reconnectTimeout);
      state.reconnectTimeout = setTimeout(() => {
        forgetRoom();
        showNotification('Could not reconnect. Returning to lobby.', 5000);
        showLobby();
      }, RECONNECT_GIVE_UP_MS);
    });

    function showReconnectOverlay(message) {
      if (el.reconnectOverlay) {
        el.reconnectMsg.textContent = message || 'Reconnecting to partner...';
        el.reconnectOverlay.classList.remove('hidden');
      }
    }

    function startReconnectProgress() {
      const fill = el.reconnectProgressFill;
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

    // ==================== LEAVING A ROOM ====================
    // The room is gone (the server closed it, or the reconnect window ran
    // out): forget it now, or a later network blip auto-"rejoins" (and
    // revives) the dead frequency. The ping loop, the mission clock and a
    // queued report would otherwise keep running behind the lobby.
    function forgetRoom() {
      state.roomId = null;
      state.role = null;
      state.levelSelectShown = false;
      // A grace expiry arrives while partner_reconnecting's overlay is still
      // up; left alone it covered the lobby and swallowed every click.
      hideReconnectOverlay();
      app.clearPendingEvaluation();
      app.missionTimer.halt();
      sfx.stopFriction();
      stopPingLoop();
    }

    // Back to the lobby with no room chrome and no report modal lingering.
    function showLobby() {
      el.feedbackModal.classList.add('hidden');
      el.victoryModal.classList.add('hidden');
      el.roomTag.classList.add('hidden');
      el.roleTag.classList.add('hidden');
      if (el.latencyBadge) el.latencyBadge.classList.add('hidden');
      app.showView('lobby');
    }

    socket.on('player_left', (data) => {
      sfx.playErrorThud();
      showNotification(data.message, 6000);
      if (!data.message.includes('lobby')) return;
      forgetRoom();
      setTimeout(() => {
        if (state.roomId) return; // already dialled into a new room meanwhile
        showLobby();
      }, LOBBY_RETURN_DELAY_MS);
    });

    // Clean up room slot when returning to the lobby manually
    window.addEventListener('beforeunload', () => {
      if (state.roomId) socket.emit('leave_room');
    });

    // ==================== LOBBY ACTIONS ====================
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
          return;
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
      if (!socket.connected) showNotification('Connecting to the radio server...', 3000);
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

    // navigator.clipboard only exists on secure origins (https / localhost);
    // a classroom server reached over plain http on the LAN has none.
    el.btnCopyCode.addEventListener('click', () => {
      if (!state.roomId || !navigator.clipboard) return;
      const code = state.roomId;
      navigator.clipboard.writeText(code).then(() => {
        showNotification(`Room code "${code}" copied to clipboard.`);
      }).catch((err) => {
        console.warn('Copying the room code failed:', err);
      });
    });

    // ==================== SOCKET: ROOM EVENTS ====================
    function enterRoom(data) {
      finishLobbyRequest();
      state.roomId = data.roomId;
      state.role = data.role;
      el.roomTag.classList.remove('hidden');
      el.roleTag.classList.remove('hidden');
      el.displayRoomCode.textContent = state.roomId;
    }

    socket.on('room_created', (data) => {
      enterRoom(data);
      el.displayRole.textContent = 'Guide';
      el.waitingCodeDisplay.textContent = state.roomId;
      el.waitingGuideName.textContent = `${state.playerName} (You)`;
      app.showView('waiting');
      sfx.playRogerBeep();
      startPingLoop();
    });

    socket.on('room_joined', (data) => {
      enterRoom(data);
      el.displayRole.textContent = state.role === 'guide' ? 'Guide' : 'Operator';
      // A rejoin whose old seat had already expired comes back as a plain
      // join; it must still cancel the give-up timer, or that timer throws
      // the player out to the lobby while the server has them seated.
      hideReconnectOverlay();
      if (data.reconnected) {
        showNotification('Back in your room', 3000);
      } else if (state.role === 'guide') {
        app.showView('waiting');
      }
      app.requestLevelList();
      sfx.playRogerBeep();
      startPingLoop();
    });

    socket.on('join_error', (data) => {
      finishLobbyRequest();
      sfx.playErrorThud();
      showNotification(data.message);
    });

    socket.on('room_update', (room) => {
      const slot = el.slotOperator;
      if (!slot) return;
      const label = slot.querySelector('strong');
      slot.classList.toggle('filled', !!room.hasOperator);
      slot.classList.toggle('empty', !room.hasOperator);
      if (label) label.textContent = room.hasOperator ? (room.operatorName || 'Connected') : 'Waiting to connect...';
    });

    // ==================== LEADERBOARD OVERLAY ====================
    function formatRaceTime(seconds) {
      if (seconds < 60) return `${seconds.toFixed(1)}s`;
      const m = Math.floor(seconds / 60);
      const rest = seconds - m * 60;
      return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
    }

    function leaderboardCell(className, text) {
      const cell = document.createElement('span');
      cell.className = className;
      cell.textContent = text;
      return cell;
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
        item.append(
          leaderboardCell('leaderboard-rank', String(i + 1)),
          leaderboardCell('leaderboard-team', row.team), // call signs are student input: never innerHTML
          leaderboardCell('leaderboard-solved', `${row.solved}/${data.totalLevels} missions`),
          leaderboardCell('leaderboard-time', formatRaceTime(row.total))
        );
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

    Object.assign(app, { emitPartnerStatus, hideReconnectOverlay });
  }

  window.AppConnection = { install };
})();
