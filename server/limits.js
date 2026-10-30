/**
 * Flood guards for a shared classroom server.
 *
 * Every limit is a token bucket: `burst` actions at once, refilled at `perSec`.
 * The numbers sit far above what a real pair produces (a verdict click, a
 * radio line, 30 FPS telemetry), so only a stuck key, a script or a student
 * hammering a button ever meets them — and then the extra packets are simply
 * dropped, the game itself keeps running for everyone else.
 */
'use strict';

const crypto = require('crypto');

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
    const cls = SOCKET_EVENT_CLASS[packet[0]] || 'control';
    if (buckets[cls]()) nextPacket();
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
    const cutoff = Date.now() - 10 * 60 * 1000;
    clients.forEach((entry, ip) => { if (entry.seen < cutoff) clients.delete(ip); });
  }, 60 * 1000);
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

/** Constant-time string comparison for the teacher key. */
function sameSecret(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(String(expected || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { createBucket, socketRateLimit, httpRateLimit, sameSecret, SOCKET_BUCKETS };
