/**
 * JSON-file persistence for campaigns (data/rooms.json) and CLIL test
 * attempts (data/exams.json).
 *
 * Writes are asynchronous and coalesced: a burst of saves while one write is
 * in flight becomes a single follow-up write, so a busy classroom never
 * blocks the event loop on disk. Every write goes to a tmp file first and is
 * renamed into place, so a power cut cannot half-write it. flushSync() is the
 * one blocking path, kept for process exit.
 */
'use strict';

const path = require('path');
const fs = require('fs');

/**
 * One JSON file holding `{ version, savedAt, [key]: { id -> entry } }`.
 * `serialize()` returns the entries object to write at flush time.
 */
function createJsonFile(filePath, key, serialize) {
  let writing = null; // promise of the write in flight
  let dirty = false;  // a save arrived while writing

  function body() {
    return JSON.stringify({ version: 1, savedAt: Date.now(), [key]: serialize() });
  }

  async function writeOnce() {
    const tmp = filePath + '.tmp';
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(tmp, body(), 'utf8');
    await fs.promises.rename(tmp, filePath);
  }

  /** Queue an async write; resolves when the data present now is on disk. */
  function save() {
    if (writing) {
      dirty = true;
      return writing;
    }
    writing = (async () => {
      do {
        dirty = false;
        try {
          await writeOnce();
        } catch (err) {
          console.warn(`Could not save ${path.basename(filePath)}:`, err && err.message);
        }
      } while (dirty);
      writing = null;
    })();
    return writing;
  }

  function flushSync() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = filePath + '.tmp';
      fs.writeFileSync(tmp, body(), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (err) {
      console.warn(`Could not save ${path.basename(filePath)}:`, err && err.message);
    }
  }

  function load() {
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn(`Could not read ${path.basename(filePath)}:`, err.message);
      }
      return {};
    }
    try {
      const data = JSON.parse(text);
      return (data && data[key]) || {};
    } catch (err) {
      // The next save rewrites the file from an empty map, so an unreadable
      // one is moved aside first: the records can still be recovered by hand.
      const aside = `${filePath}.corrupt-${Date.now()}`;
      console.warn(`Could not parse ${path.basename(filePath)}, kept it as ${path.basename(aside)}:`, err.message);
      try {
        fs.renameSync(filePath, aside);
      } catch (moveErr) {
        console.warn(`Could not move ${path.basename(filePath)} aside:`, moveErr.message);
      }
      return {};
    }
  }

  return { save, flushSync, load, idle: () => writing || Promise.resolve() };
}

// ---------------- campaign persistence (survives server restarts) ----------
// Rooms live in memory and die with the process. A classroom that loses the
// server mid-campaign should not replay twenty-five missions: finished missions,
// stars and the current level are mirrored to data/rooms.json, and an offline
// student can revive it by typing the same 4-character frequency again — with
// their old call sign, they even land back on their own seat.

const SAVE_DEBOUNCE_MS = 1500;
const SAVE_TTL_MS = 24 * 60 * 60 * 1000; // one school day after the last save

/** The school day of this saved campaign is over. */
function expired(state, now) {
  return now - (state.savedAt || state.createdAt || 0) > SAVE_TTL_MS;
}

function createRoomStore(dataDir) {
  /** code -> persisted room state. Loaded once at boot, written by a debounce. */
  const saved = new Map();
  let saveTimer = null;

  const file = createJsonFile(path.join(dataDir, 'rooms.json'), 'rooms', () => {
    // Expired campaigns leave memory too, not only the file: a long-running
    // server otherwise kept reviving and ranking frequencies that a restart
    // would already have dropped.
    const now = Date.now();
    const payload = {};
    saved.forEach((state, code) => {
      if (expired(state, now)) saved.delete(code);
      else payload[code] = state;
    });
    return payload;
  });

  const now = Date.now();
  const raw = file.load();
  Object.keys(raw).forEach((code) => {
    const state = raw[code];
    if (!state || typeof state.createdAt !== 'number') return;
    if (expired(state, now)) return;
    saved.set(code, state);
  });

  function cancelTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  return {
    saved,
    /** Store one room's state and schedule the debounced flush. */
    set(code, state) {
      saved.set(code, state);
      if (saveTimer) return;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        file.save();
      }, SAVE_DEBOUNCE_MS);
    },
    /** Write now (async); resolves once on disk. */
    flush() {
      cancelTimer();
      return file.save();
    },
    flushSync() {
      cancelTimer();
      file.flushSync();
    }
  };
}

// ---------------- CLIL pre/post test persistence (data/exams.json) ----------

function createExamStore(dataDir) {
  /** key -> stored attempt. One attempt per (phase, room code, call sign). */
  const attempts = new Map();

  const file = createJsonFile(path.join(dataDir, 'exams.json'), 'attempts', () => {
    const payload = {};
    attempts.forEach((attempt, key) => { payload[key] = attempt; });
    return payload;
  });

  const raw = file.load();
  Object.keys(raw).forEach((key) => {
    const attempt = raw[key];
    if (attempt && typeof attempt.submittedAt === 'number') attempts.set(key, attempt);
  });

  return {
    attempts,
    /** Exam writes are rare (two per student per whole campaign): save at once. */
    save: file.save,
    flushSync: file.flushSync,
    idle: file.idle
  };
}

module.exports = { createRoomStore, createExamStore };
