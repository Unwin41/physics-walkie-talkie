/**
 * Pass-through traffic between the two seats of a room: live telemetry, the
 * partner status pill, radio lines and the latency ping. Nothing here touches
 * room state; a packet only ever reaches the sender's own room.
 */
'use strict';

const { cleanText } = require('./limits');

const RADIO_MESSAGE_MAX = 200;
/** Status keys are short words such as "adjusting_force". */
const STATUS_MAX = 32;

// Live telemetry for the Guide's CRT feed, relayed to the partner as-is:
// crate physics, sun position (shadow), strip tilt (mirror) and cart tilt
// (ramp). The Operator's packets only ever hold their own control state —
// never a pad position, which stays the Guide's knowledge.
const TELEMETRY_EVENTS = ['physics_update', 'shadow_update', 'mirror_update', 'ramp_update', 'state_request'];

/** Wire the relay events for one socket; `seats` is rooms.js's socket.id -> seat map. */
function attachRelay(socket, seats) {
  socket.on('status_update', (data) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    // The pill prints an unknown status verbatim, so it gets the same kind of
    // cap as a radio line instead of whatever object the sender put there.
    const status = cleanText(data && data.status, STATUS_MAX);
    if (!status) return;
    const value = data.value;
    socket.to(seat.roomId).emit('partner_status', {
      role: seat.role,
      status,
      value: typeof value === 'number' && Number.isFinite(value) ? value : undefined
    });
  });

  socket.on('vector_stream', (vector) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('vector_ghost', vector);
  });

  TELEMETRY_EVENTS.forEach((event) => {
    socket.on(event, (telemetry) => {
      const seat = seats.get(socket.id);
      if (!seat) return;
      socket.to(seat.roomId).emit(event, telemetry);
    });
  });

  socket.on('radio_transmit', (data) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    const message = cleanText(data && data.message, RADIO_MESSAGE_MAX);
    if (!message) return;
    socket.to(seat.roomId).emit('radio_transmission', {
      senderRole: seat.role,
      message
    });
  });

  socket.on('ping_check', (data) => {
    socket.emit('pong_check', { sentAt: data && data.sentAt });
  });
}

module.exports = { attachRelay };
