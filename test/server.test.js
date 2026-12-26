/**
 * End-to-end checks of the co-op server: HTTP APIs, the room protocol, the
 * information gap between the seats, server-judged verdicts and persistence.
 * Each test boots its own server on a free port with a throwaway data dir.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: connect } = require('socket.io-client');

const { createServer } = require('../server/index');
const { buildLeaderboard } = require('../server/leaderboard');
const LEVELS = require('../public/levels.json');
const MirrorEval = require('../public/mirror-eval.js');
const RampEval = require('../public/ramp-eval.js');

async function boot(options = {}) {
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'pwt-test-'));
  const instance = createServer(Object.assign({ dataDir }, options));
  const port = await instance.listen(0);
  const url = `http://localhost:${port}`;
  const clients = [];
  return {
    instance,
    url,
    dataDir,
    client() {
      const socket = connect(url, { transports: ['websocket'], forceNew: true });
      clients.push(socket);
      return socket;
    },
    async stop() {
      clients.forEach((socket) => socket.disconnect());
      await instance.close();
    }
  };
}

function once(socket, event) {
  return new Promise((resolve) => socket.once(event, resolve));
}

/** Guide creates, Operator joins; resolves with both sockets and the room code. */
async function pair(ctx) {
  const guide = ctx.client();
  const created = once(guide, 'room_created');
  guide.emit('create_room', { name: 'Echo' });
  const { roomId } = await created;

  const operator = ctx.client();
  const guideStart = once(guide, 'level_start');
  const opStart = once(operator, 'level_start');
  operator.emit('join_room', { roomId, name: 'Bravo' });
  const [guideLevel, opLevel] = await Promise.all([guideStart, opStart]);
  return { guide, operator, roomId, guideLevel, opLevel };
}

async function selectLevel(p, number) {
  const both = Promise.all([once(p.guide, 'level_start'), once(p.operator, 'level_start')]);
  p.guide.emit('select_level', { level_number: number, force: true });
  const [guideLevel, opLevel] = await both;
  return { guideLevel, opLevel };
}

test('health and exam bank keep the answer key on the server', async () => {
  const ctx = await boot();
  try {
    const health = await (await fetch(`${ctx.url}/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.levels, 25);

    const bank = await (await fetch(`${ctx.url}/api/exam/bank`)).json();
    assert.ok(bank.questions.length > 0);
    bank.questions.forEach((q) => {
      assert.equal(q.correct_index, undefined);
      assert.equal(q.explanation, undefined);
    });

    // exam-bank.json is not a static file.
    assert.equal((await fetch(`${ctx.url}/exam-bank.json`)).status, 404);
  } finally {
    await ctx.stop();
  }
});

test('exam submit scores, dedupes retakes and is saved to disk', async () => {
  const ctx = await boot();
  try {
    const bank = await (await fetch(`${ctx.url}/api/exam/bank`)).json();
    const answers = bank.questions.map((q) => ({ id: q.id, picked: 0 }));
    const post = (body) => fetch(`${ctx.url}/api/exam/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    assert.equal((await post({ phase: 'pre', answers })).status, 400); // no name

    const first = await (await post({ phase: 'pre', name: 'Ada', roomCode: 'abcd', answers })).json();
    assert.equal(first.retake, false);
    assert.equal(first.total, bank.questions.length);
    assert.equal(first.review.length, bank.questions.length);

    const again = await (await post({ phase: 'pre', name: 'ada ', roomCode: 'ABCD', answers })).json();
    assert.equal(again.retake, true);

    const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'exams.json'), 'utf8'));
    assert.equal(Object.keys(saved.attempts).length, 1);
  } finally {
    await ctx.stop();
  }
});

test('a flood of verdict and radio packets is dropped, the game keeps going', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    let verdicts = 0;
    let radio = 0;
    p.guide.on('evaluation_result', () => { verdicts += 1; });
    p.guide.on('radio_transmission', () => { radio += 1; });
    for (let i = 0; i < 40; i++) {
      p.operator.emit('submit_force', { force: 0.5 });
      p.operator.emit('radio_transmit', { message: 'spam ' + i });
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(verdicts >= 1 && verdicts <= 5, `verdicts ${verdicts}`);
    assert.ok(radio >= 1 && radio <= 7, `radio ${radio}`);

    // Telemetry at a real 30 FPS for a second goes through untouched.
    let frames = 0;
    p.guide.on('physics_update', () => { frames += 1; });
    for (let i = 0; i < 30; i++) {
      p.operator.emit('physics_update', { x: i });
      await new Promise((resolve) => setTimeout(resolve, 33));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(frames, 30);
  } finally {
    await ctx.stop();
  }
});

test('each seat only gets its half of the mission', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    // Physics: the Operator holds the force, the Guide the English brief.
    assert.equal(p.guideLevel.target_force, undefined);
    assert.ok(p.guideLevel.guide_data);
    assert.equal(typeof p.opLevel.target_force, 'number');
    assert.equal(p.opLevel.guide_data, undefined);

    // Blind stages: pad figures are Guide-only.
    for (const number of [11, 16, 21]) {
      const { guideLevel, opLevel } = await selectLevel(p, number);
      assert.equal(typeof guideLevel.distance, 'number', `mission ${number}`);
      assert.equal(opLevel.distance, undefined, `mission ${number}`);
      assert.equal(opLevel.target_width, undefined, `mission ${number}`);
    }

    // Quiz: the answer never leaves the server before a correct pick.
    const { opLevel } = await selectLevel(p, 6);
    assert.equal(opLevel.quiz_options.length, 4);
    assert.equal(JSON.stringify(opLevel).includes('correct'), false);
  } finally {
    await ctx.stop();
  }
});

test('space exam titles and miss messages never give the question away', () => {
  // Both texts reach the Operator, who must hear the question over the radio.
  const clue = /big|hot|cold|ring|red|dust|far|close|small|sun\b|büyük|sıcak|halka|kızıl|uzak/i;
  for (const level of LEVELS.filter((l) => l.level_type === 'quiz')) {
    assert.doesNotMatch(level.physics_concept, clue);
    assert.doesNotMatch(level.feedback.wrong, clue);
  }
});

test('server judges a crate push and unlocks the next mission', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    const op = LEVELS[0].operator_data;

    // A miss counts and does not unlock.
    let result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_force', { force: 0.5 });
    assert.equal((await result).outcome, 'too_low');

    // Only the Operator may push.
    p.guide.emit('submit_force', { force: op.target_force });
    // The exact target force lands.
    result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_force', { force: op.target_force });
    const win = await result;
    assert.equal(win.outcome, 'success');
    assert.ok(win.time >= 0 && win.time < 5);

    const list = once(p.guide, 'level_list_data');
    p.guide.emit('level_list');
    assert.equal((await list).unlockedLevels, 2);

    const next = once(p.operator, 'level_start');
    p.guide.emit('next_level');
    assert.equal((await next).level_number, 2);
  } finally {
    await ctx.stop();
  }
});

test('a solve records the team\'s best time for the leaderboard', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    const op = LEVELS[0].operator_data;
    const solve = async () => {
      const result = once(p.guide, 'evaluation_result');
      p.operator.emit('submit_force', { force: op.target_force });
      assert.equal((await result).outcome, 'success');
    };

    await solve();
    const feed = async () => ctx.instance.rooms.get(p.roomId);
    const first = (await feed()).levelTimes[1];
    assert.equal(typeof first, 'number');
    assert.ok(first >= 0 && first < 5);

    // A slower retry never overwrites the best time.
    const restarted = once(p.guide, 'level_start');
    p.guide.emit('restart_level');
    await restarted;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await solve();
    assert.equal((await feed()).levelTimes[1], first);

    // A fresh campaign wipes the times.
    const reset = once(p.guide, 'level_start');
    p.guide.emit('restart_game');
    await reset;
    assert.deepEqual((await feed()).levelTimes, {});
  } finally {
    await ctx.stop();
  }
});

test('wrong tries and restarts add to the mission time, reading the report does not', async () => {
  const ctx = await boot();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    const p = await pair(ctx);
    const push = async (force) => {
      const result = once(p.guide, 'evaluation_result');
      p.operator.emit('submit_force', { force });
      return result;
    };
    const restart = async () => {
      const start = once(p.guide, 'level_start');
      p.guide.emit('restart_level');
      return start;
    };
    const target = LEVELS[0].operator_data.target_force;

    await wait(400);
    assert.equal((await push(0.5)).outcome, 'too_low');
    await wait(1000); // the report is open
    const retry = await restart();
    assert.ok(retry.time_spent >= 0.4 && retry.time_spent < 1, `spent ${retry.time_spent}`);
    await wait(400);
    await restart(); // no verdict yet: these seconds stay on the clock
    const win = await push(target);
    assert.ok(win.time >= 0.8 && win.time < 1.7, `time ${win.time}`);

    // A replay of a solved mission starts from zero.
    assert.ok((await restart()).time_spent < 0.1);
  } finally {
    await ctx.stop();
  }
});

test('an origin allowlist still lets the Android app in, and nobody else', async () => {
  const ctx = await boot({ corsOrigins: 'https://site.example' });
  try {
    const allowed = async (origin) => {
      const res = await fetch(`${ctx.url}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: origin } });
      return res.headers.get('access-control-allow-origin');
    };
    assert.equal(await allowed('https://site.example'), 'https://site.example');
    assert.equal(await allowed('http://localhost'), 'http://localhost');
    assert.equal(await allowed('https://other.example'), null);
  } finally {
    await ctx.stop();
  }
});

/** Solve the last mission with every other one already timed at 10 s. */
async function finishCampaign(ctx, p) {
  const room = ctx.instance.rooms.get(p.roomId);
  for (let n = 1; n < LEVELS.length; n++) room.levelTimes[n] = 10;
  await selectLevel(p, LEVELS.length);
  const rd = LEVELS[LEVELS.length - 1].ramp_data;
  const angle = Array.from({ length: 90 }, (_, a) => a).find((a) => RampEval.outcomeFor(a, rd) === 'success');
  const result = once(p.guide, 'evaluation_result');
  p.guide.emit('submit_ramp', { angle });
  assert.equal((await result).outcome, 'success');
}

async function askBoard(ctx) {
  const visitor = ctx.client();
  const reply = once(visitor, 'leaderboard_data');
  visitor.emit('leaderboard_request');
  return reply;
}

test('only a finished campaign reaches the leaderboard, with its summed time', async () => {
  const ctx = await boot();
  let again;
  try {
    const p = await pair(ctx);
    const result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_force', { force: LEVELS[0].operator_data.target_force });
    await result;
    assert.deepEqual((await askBoard(ctx)).teams, []);

    await finishCampaign(ctx, p);
    const done = once(p.operator, 'game_completed');
    p.guide.emit('next_level');
    const { total, levelTimes, leaderboard } = await done;
    assert.equal(Object.keys(levelTimes).length, 25);
    assert.ok(total >= 240 && total < 245);
    assert.deepEqual(leaderboard.teams, [{ rank: 1, team: 'Echo & Bravo', total, own: true }]);

    // The public board never carries the room code.
    const board = await askBoard(ctx);
    assert.deepEqual(board.teams, [{ rank: 1, team: 'Echo & Bravo', total }]);
    assert.ok(!JSON.stringify(board).includes(p.roomId));

    // Playing again clears the mission times but not the team's place.
    const reset = once(p.guide, 'level_start');
    p.guide.emit('restart_game');
    await reset;
    assert.equal((await askBoard(ctx)).teams[0].total, total);

    await ctx.stop();
    again = await boot({ dataDir: ctx.dataDir });
    assert.equal((await askBoard(again)).teams[0].total, total);
  } finally {
    await (again || ctx).stop();
  }
});

test('the board sorts by total and adds the asking team below the top ten', () => {
  const finished = new Map();
  for (let i = 1; i <= 12; i++) finished.set(`R${i}|1`, { team: `T${i}`, total: 100 + i });
  const { teams } = buildLeaderboard(finished, 25, 'R12|1');
  assert.deepEqual(teams.slice(0, 2).map((t) => t.team), ['T1', 'T2']);
  assert.equal(teams.length, 11);
  assert.deepEqual(teams[10], { rank: 12, team: 'T12', total: 112, own: true });
});

test('finished times come back from Supabase, keeping the faster total', async () => {
  const supabase = fakeSupabase();
  let ctx = await boot({ supabase });
  ctx.instance.timeStore.record('AAAA|1', { team: 'A & B', total: 200 });
  ctx.instance.timeStore.record('AAAA|1', { team: 'A & B', total: 250 });
  await ctx.stop();
  ctx = await boot({ supabase }); // empty data dir, as after a redeploy
  try {
    assert.equal((await askBoard(ctx)).teams[0].total, 200);
  } finally {
    await ctx.stop();
  }
});

test('next_level is refused until the mission is solved', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    const refused = once(p.guide, 'select_level_error');
    p.guide.emit('next_level');
    assert.match((await refused).message, /Complete this mission/);
  } finally {
    await ctx.stop();
  }
});

test('quiz answer is judged by the operator seat only', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    await selectLevel(p, 6);
    const quiz = LEVELS[5].quiz_data;
    const wrongPick = quiz.options.find((o) => o !== quiz.correct_option);

    let result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_answer', { answer: wrongPick });
    const miss = await result;
    assert.equal(miss.outcome, 'wrong');
    assert.equal(miss.correctAnswer, undefined);

    result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_answer', { answer: quiz.correct_option });
    const hit = await result;
    assert.equal(hit.outcome, 'success');
    assert.equal(hit.correctAnswer, quiz.correct_option);
  } finally {
    await ctx.stop();
  }
});

test('the Guide locks a mirror verdict without pad figures on the wire', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    await selectLevel(p, 16);
    const md = LEVELS[15].mirror_data;
    let winning = null;
    for (let a = -MirrorEval.ANGLE_LIMIT; a <= MirrorEval.ANGLE_LIMIT; a += 0.1) {
      if (MirrorEval.outcomeFor(a, md.pivot_x, md.pivot_y, md.pivot_x + md.distance, md.target_width) === 'success') {
        winning = a;
        break;
      }
    }
    assert.notEqual(winning, null);

    const result = once(p.operator, 'evaluation_result');
    p.guide.emit('submit_mirror', { angle: winning });
    const verdict = await result;
    assert.equal(verdict.outcome, 'success');
    assert.equal(verdict.mode, 'mirror');
    assert.equal(verdict.distance, undefined);
    assert.equal(verdict.target_width, undefined);
  } finally {
    await ctx.stop();
  }
});

test('a campaign survives a server restart and seats return by call sign', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwt-test-'));
  let ctx = await boot({ dataDir });
  let roomId;
  try {
    const p = await pair(ctx);
    roomId = p.roomId;
    await selectLevel(p, 12);
  } finally {
    await ctx.stop();
  }

  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'rooms.json'), 'utf8'));
  assert.equal(saved.rooms[roomId].levelIndex, 11);

  ctx = await boot({ dataDir });
  try {
    // A stranger cannot take a reserved seat.
    const stranger = ctx.client();
    const refused = once(stranger, 'join_error');
    stranger.emit('join_room', { roomId, name: 'Nobody' });
    assert.match((await refused).message, /original call signs/);

    const operator = ctx.client();
    const joined = once(operator, 'room_joined');
    const start = once(operator, 'level_start');
    operator.emit('join_room', { roomId, name: 'bravo' });
    assert.equal((await joined).role, 'operator');
    assert.equal((await start).level_number, 12);
  } finally {
    await ctx.stop();
  }
});

/** In-memory stand-in for the Supabase REST client (same two methods). */
function fakeSupabase() {
  const tables = { rooms: new Map(), exam_attempts: new Map(), leaderboard: new Map() };
  return {
    tables,
    async selectAll(table) {
      return Array.from(tables[table].values()).map((row) => JSON.parse(JSON.stringify(row)));
    },
    async upsert(table, rows) {
      const pk = table === 'rooms' ? 'code' : 'key';
      rows.forEach((row) => tables[table].set(row[pk], JSON.parse(JSON.stringify(row))));
    }
  };
}

test('with Supabase set, campaigns and test results survive a wiped disk', async () => {
  const supabase = fakeSupabase();
  let ctx = await boot({ supabase });
  let roomId;
  try {
    const p = await pair(ctx);
    roomId = p.roomId;
    await selectLevel(p, 12);

    const bank = await (await fetch(`${ctx.url}/api/exam/bank`)).json();
    const answers = bank.questions.map((q) => ({ id: q.id, picked: 0 }));
    const res = await fetch(`${ctx.url}/api/exam/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phase: 'pre', name: 'Ada', roomCode: roomId, answers })
    });
    assert.equal(res.status, 200);
    const health = await (await fetch(`${ctx.url}/health`)).json();
    assert.equal(health.storage, 'supabase');
  } finally {
    await ctx.stop();
  }

  assert.equal(supabase.tables.rooms.get(roomId).state.levelIndex, 11);
  const row = supabase.tables.exam_attempts.get(`pre|${roomId}|ada`);
  assert.equal(row.name, 'Ada');
  assert.equal(row.room_code, roomId);

  // A redeploy on a free host: brand-new empty data dir, same Supabase.
  ctx = await boot({ supabase });
  try {
    assert.equal(ctx.instance.roomStore.saved.get(roomId).levelIndex, 11);
    assert.ok(ctx.instance.examStore.attempts.has(`pre|${roomId}|ada`));

    const operator = ctx.client();
    const start = once(operator, 'level_start');
    operator.emit('join_room', { roomId, name: 'bravo' });
    assert.equal((await start).level_number, 12);
  } finally {
    await ctx.stop();
  }
});

test('a Supabase outage never breaks the game or the test', async () => {
  const broken = {
    async selectAll() { throw new Error('offline'); },
    async upsert() { throw new Error('offline'); }
  };
  const warn = console.warn;
  console.warn = () => {};
  const ctx = await boot({ supabase: broken });
  try {
    const p = await pair(ctx);
    await selectLevel(p, 3);
    const bank = await (await fetch(`${ctx.url}/api/exam/bank`)).json();
    const res = await fetch(`${ctx.url}/api/exam/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phase: 'post', name: 'Bo', answers: bank.questions.map((q) => ({ id: q.id, picked: 1 })) })
    });
    assert.equal(res.status, 200);
  } finally {
    await ctx.stop();
    console.warn = warn;
  }
});

test('the bundled Socket.IO client matches the server version', () => {
  const bundled = fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor', 'socket.io.min.js'));
  const shipped = fs.readFileSync(path.join(path.dirname(require.resolve('socket.io')), '..', 'client-dist', 'socket.io.min.js'));
  assert.ok(bundled.equals(shipped), 'run: cp node_modules/socket.io/client-dist/socket.io.min.js public/vendor/');
});
