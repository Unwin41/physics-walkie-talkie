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
 * Any link can override it for one session with ?server=..., which is handy for
 * testing a fresh deployment (or an itch.io build) without editing files.
 */
window.PHYSICS_WALKIE_SERVER = '';
