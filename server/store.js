/**
 * JSON-file persistence for campaigns (data/rooms.json), CLIL test attempts
 * (data/exams.json) and finished campaign times (data/leaderboard.json).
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
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'))[key] || {};
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn(`Could not read ${path.basename(filePath)}:`, err && err.message);
      }
      return {};
    }
  }

  return { save, flushSync, load, idle: () => writing || Promise.resolve() };
}

// ---------------- campaign persistence (survives server restarts) ----------
// Rooms live in memory and die with the process. A classroom that loses the
// server mid-campaign should not replay twenty-five missions: finished missions,
// times and the current level are mirrored to data/rooms.json, and a offline
// student can revive it by typing the same 4-character frequency again — with
// their old call sign, they even land back on their own seat.

const SAVE_DEBOUNCE_MS = 1500;
const SAVE_TTL_MS = 24 * 60 * 60 * 1000; // one school day after the last save

/** Push rows to Supabase without ever failing the game over it. */
function pushRemote(remote, table, rows) {
  if (!remote || !rows.length) return Promise.resolve();
  return remote.upsert(table, rows).catch((err) => {
    console.warn(`Supabase save failed (${table}):`, err && err.message);
  });
}

function createRoomStore(dataDir, remote = null) {
  /** code -> persisted room state. Loaded once at boot, written by a debounce. */
  const saved = new Map();
  /** codes changed since the last Supabase push */
  const remoteDirty = new Set();
  let saveTimer = null;

  const file = createJsonFile(path.join(dataDir, 'rooms.json'), 'rooms', () => {
    const cuts = Date.now() - SAVE_TTL_MS;
    const payload = {};
    saved.forEach((state, code) => {
      if ((state.savedAt || 0) >= cuts) payload[code] = state;
    });
    return payload;
  });

  const now = Date.now();
  const raw = file.load();
  Object.keys(raw).forEach((code) => {
    const state = raw[code];
    if (!state || typeof state.createdAt !== 'number') return;
    if (now - (state.savedAt || state.createdAt) > SAVE_TTL_MS) return; // day is over
    saved.set(code, state);
  });

  function cancelTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function pushDirty() {
    const rows = [];
    remoteDirty.forEach((code) => {
      const state = saved.get(code);
      if (state) rows.push({ code, state, saved_at: new Date(state.savedAt || Date.now()).toISOString() });
    });
    remoteDirty.clear();
    return pushRemote(remote, 'rooms', rows);
  }

  function writeAll() {
    return Promise.all([file.save(), pushDirty()]);
  }

  return {
    saved,
    /**
     * Merge campaigns saved in Supabase into memory (boot only). The local file
     * may be gone after a redeploy; Supabase is the copy that survives.
     */
    async loadRemote() {
      if (!remote) return;
      try {
        const rows = await remote.selectAll('rooms', 'code,state');
        const cutoff = Date.now() - SAVE_TTL_MS;
        (rows || []).forEach(({ code, state }) => {
          if (!state || typeof state.createdAt !== 'number') return;
          if ((state.savedAt || state.createdAt) < cutoff) return;
          const local = saved.get(code);
          if (!local || (local.savedAt || 0) < (state.savedAt || 0)) saved.set(code, state);
        });
      } catch (err) {
        console.warn('Supabase load failed (rooms):', err && err.message);
      }
    },
    /** Store one room's state and schedule the debounced flush. */
    set(code, state) {
      saved.set(code, state);
      if (remote) remoteDirty.add(code);
      if (saveTimer) return;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        writeAll();
      }, SAVE_DEBOUNCE_MS);
    },
    /** Write now (async); resolves once on disk (and in Supabase, if set). */
    flush() {
      cancelTimer();
      return writeAll();
    },
    flushSync() {
      cancelTimer();
      file.flushSync();
    }
  };
}

// ---------------- CLIL pre/post test persistence (data/exams.json) ----------

function createExamStore(dataDir, remote = null) {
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

  function examRow(key, a) {
    return {
      key,
      phase: a.phase,
      name: a.name,
      room_code: a.roomCode,
      score: a.score,
      total: a.total,
      concept_score: a.conceptScore,
      vocab_score: a.vocabScore,
      retake: !!a.retake,
      submitted_at: new Date(a.submittedAt).toISOString(),
      answers: a.answers
    };
  }

  return {
    attempts,
    /** Merge attempts stored in Supabase into memory (boot only). */
    async loadRemote() {
      if (!remote) return;
      try {
        const rows = await remote.selectAll('exam_attempts');
        (rows || []).forEach((r) => {
          if (!r || !r.key || attempts.has(r.key)) return;
          attempts.set(r.key, {
            phase: r.phase,
            name: r.name,
            roomCode: r.room_code,
            submittedAt: Date.parse(r.submitted_at),
            score: r.score,
            total: r.total,
            conceptScore: r.concept_score,
            vocabScore: r.vocab_score,
            retake: !!r.retake,
            answers: r.answers || []
          });
        });
      } catch (err) {
        console.warn('Supabase load failed (exam_attempts):', err && err.message);
      }
    },
    /**
     * Exam writes are rare (two per student per whole campaign): save at once.
     * `key` names the attempt that changed, so only that row goes to Supabase.
     */
    save(key) {
      const attempt = key ? attempts.get(key) : null;
      return Promise.all([
        file.save(),
        attempt ? pushRemote(remote, 'exam_attempts', [examRow(key, attempt)]) : null
      ]);
    },
    flushSync: file.flushSync,
    idle: file.idle
  };
}

// ---------------- time leaderboard (data/leaderboard.json) ----------
// Kept apart from the campaigns: those expire after a day and "Play Again"
// clears them, while a finished team stays on the board.

function createTimeStore(dataDir, remote = null) {
  /** campaign key -> { team, total, finishedAt } */
  const finished = new Map();

  const file = createJsonFile(path.join(dataDir, 'leaderboard.json'), 'finished', () => Object.fromEntries(finished));

  /** Keep the faster of two totals for one campaign. */
  function merge(key, entry) {
    if (!entry || typeof entry.total !== 'number') return false;
    const current = finished.get(key);
    if (current && current.total <= entry.total) return false;
    finished.set(key, entry);
    return true;
  }

  Object.entries(file.load()).forEach(([key, entry]) => merge(key, entry));

  return {
    finished,
    /** Merge totals stored in Supabase into memory (boot only). */
    async loadRemote() {
      if (!remote) return;
      try {
        const rows = await remote.selectAll('leaderboard');
        (rows || []).forEach((r) => merge(r.key, {
          team: r.team, total: Number(r.total_seconds), finishedAt: Date.parse(r.finished_at)
        }));
      } catch (err) {
        console.warn('Supabase load failed (leaderboard):', err && err.message);
      }
    },
    /** Record a finished campaign; a slower total than before is ignored. */
    record(key, { team, total }) {
      const finishedAt = Date.now();
      if (!merge(key, { team, total, finishedAt })) return;
      file.save();
      pushRemote(remote, 'leaderboard', [
        { key, team, total_seconds: total, finished_at: new Date(finishedAt).toISOString() }
      ]);
    },
    flushSync: file.flushSync,
    idle: file.idle
  };
}

module.exports = { createRoomStore, createExamStore, createTimeStore, SAVE_TTL_MS };
