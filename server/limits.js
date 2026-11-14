/**
 * Flood guards for a shared classroom server.
 *
 * Every limit is a token bucket: `burst` actions at once, refilled at `perSec`.
 * The numbers sit far above what a real pair produces (a verdict click, a
 * radio line, 30 FPS telemetry), so only a stuck key, a script or a student
 * hammering a button ever meets them — and then the extra packets are simply
 * dropped, the game itself keeps running for everyone else.
 *
 * cleanText() is the matching guard for free-text fields: whatever a client
 * sends, a handler only ever sees a trimmed string of bounded length.
 */
'use strict';

/** An HTTP client's bucket is forgotten after this long without a request. */
const HTTP_CLIENT_IDLE_MS = 10 * 60 * 1000;
const HTTP_SWEEP_EVERY_MS = 60 * 1000;

function createBucket(burst, perSec) {
  let tokens = burst;
  let last = Date.now();
  return function take() {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSec);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

/** Socket event -> bucket class. Events not listed share 'control'. */
const SOCKET_EVENT_CLASS = {
  submit_force: 'verdict',
  submit_answer: 'verdict',
  submit_sun: 'verdict',
  submit_mirror: 'verdict',
  submit_ramp: 'verdict',
  radio_transmit: 'radio',
  status_update: 'telemetry',
  vector_stream: 'telemetry',
  physics_update: 'telemetry',
  shadow_update: 'telemetry',
  mirror_update: 'telemetry',
  ramp_update: 'telemetry',
  state_request: 'telemetry',
  ping_check: 'ping'
};

const SOCKET_BUCKETS = {
  verdict: [4, 1],      // a lock/submit click, at most ~1 per second sustained
  radio: [6, 1],        // a radio line per second, a short burst of presets
  telemetry: [120, 90], // live feeds: crate, vector ghost and labs each ~30 FPS
  ping: [4, 1],
  control: [20, 4]      // joins, level picks, restarts, role swaps, star reports
};

/** Bucket class for a client-chosen event name. */
function eventClass(event) {
  // Own keys only: an event named "toString" or "constructor" used to resolve
  // to an inherited Object member, and calling that as a bucket threw inside
  // socket.io's packet loop and took the whole server down.
  return Object.hasOwn(SOCKET_EVENT_CLASS, event) ? SOCKET_EVENT_CLASS[event] : 'control';
}

/**
 * socket.io middleware: drops packets over the socket's bucket for that event
 * class. Dropped packets never reach a handler, so they cannot reach a room's
 * activity log or the partner's screen either.
 */
function socketRateLimit(socket, next) {
  const buckets = {};
  Object.keys(SOCKET_BUCKETS).forEach((name) => {
    buckets[name] = createBucket(SOCKET_BUCKETS[name][0], SOCKET_BUCKETS[name][1]);
  });
  socket.use((packet, nextPacket) => {
    if (buckets[eventClass(packet[0])]()) nextPacket();
  });
  next();
}

/**
 * Express middleware: per-client-IP bucket. Over the limit answers 429.
 * Buckets of idle clients are swept so the map cannot grow without bound.
 */
function httpRateLimit(burst, perSec) {
  const clients = new Map();
  const sweep = setInterval(() => {
    const cutoff = Date.now() - HTTP_CLIENT_IDLE_MS;
    clients.forEach((entry, ip) => { if (entry.seen < cutoff) clients.delete(ip); });
  }, HTTP_SWEEP_EVERY_MS);
  sweep.unref();

  return function rateLimit(req, res, next) {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let entry = clients.get(ip);
    if (!entry) {
      entry = { take: createBucket(burst, perSec), seen: 0 };
      clients.set(ip, entry);
    }
    entry.seen = Date.now();
    if (entry.take()) return next();
    res.status(429).json({ error: 'rate_limited' });
  };
}

/** A client text field as a trimmed string of at most `max` characters ('' if not a string). */
function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

module.exports = { socketRateLimit, httpRateLimit, cleanText };
