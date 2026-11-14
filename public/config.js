/**
 * Where the co-op (Socket.IO) server lives.
 *
 * '' means "same origin", which is the right value whenever server.js is the
 * thing serving this page. Point it at a deployed server to run this page from
 * a purely static host — itch.io, GitHub Pages, an S3 bucket — because those
 * cannot run the Node process the co-op mode needs:
 *
 *   window.PHYSICS_WALKIE_SERVER = 'https://physics-walkie-talkie.onrender.com';
 *
 * Any link can override it with ?server=... (index.html remembers that address
 * on the device until another one replaces it), which is handy for testing a
 * fresh deployment (or an itch.io build) without editing files. Only http(s)
 * addresses are accepted.
 */
window.PHYSICS_WALKIE_SERVER = '';

// The Android app (Capacitor) has no same-origin server, so it talks to the
// deployed one. Browsers opening server.js keep using their own origin.
if (window.Capacitor) {
  window.PHYSICS_WALKIE_SERVER = 'https://physics-walkie-talkie-1.onrender.com';
}
