/**
 * Where the co-op (Socket.IO) server lives.
 *
 * '' means "same origin", which is the right value whenever server.js is the
 * thing serving this page. Point it at a deployed server to run this page from
 * a purely static host — itch.io, GitHub Pages, an S3 bucket — because those
 * cannot run the Node process the co-op mode needs:
 *
 *   window.PHYSICS_WALKIE_SERVER = 'https://physics-walkie-talkie-new.onrender.com';
 *
 * Any link can override it for one session with ?server=..., which is handy for
 * testing a fresh deployment (or an itch.io build) without editing files.
 */
window.PHYSICS_WALKIE_SERVER = '';

// The always-on co-op server (Render). Vercel serves only these static files:
// its serverless functions cannot hold the live Socket.IO connection.
var PHYSICS_WALKIE_GAME_SERVER = 'https://physics-walkie-talkie-new.onrender.com';

// Static hosts that are NOT the game server. Add a custom domain here if the
// Vercel site gets one (for example 'fizik.okulum.k12.tr').
var PHYSICS_WALKIE_STATIC_HOSTS = [];

(function () {
  var host = window.location.hostname || '';
  var onVercel = /\.vercel\.app$/.test(host) || PHYSICS_WALKIE_STATIC_HOSTS.indexOf(host) !== -1;
  if (onVercel) {
    window.PHYSICS_WALKIE_SERVER = PHYSICS_WALKIE_GAME_SERVER;
    // Load the Socket.IO client from this site, not from the game server: a
    // sleeping free Render server takes up to a minute to answer, and the
    // page's buttons must work (and say "waking up") during that minute.
    window.PHYSICS_WALKIE_LOCAL_CLIENT = true;
  }
})();

// The Android app (Capacitor) has no same-origin server, so it talks to the
// same deployed one as the website: app and web players can share a room. Browsers opening server.js keep using their own origin.
if (window.Capacitor) {
  window.PHYSICS_WALKIE_SERVER = PHYSICS_WALKIE_GAME_SERVER;
  window.PHYSICS_WALKIE_LOCAL_CLIENT = true; // same reason as on Vercel
}
