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
const LEVELS = require('../public/levels.json');
const MirrorEval = require('../public/mirror-eval.js');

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
    assert.ok(win.stars >= 1 && win.stars <= 3);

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

    // A fresh campaign wipes the times with the stars.
    const reset = once(p.guide, 'level_start');
    p.guide.emit('restart_game');
    await reset;
    assert.deepEqual((await feed()).levelTimes, {});
  } finally {
    await ctx.stop();
  }
});

test('the lobby leaderboard ranks teams without leaking room codes', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    const result = once(p.guide, 'evaluation_result');
    p.operator.emit('submit_force', { force: LEVELS[0].operator_data.target_force });
    await result;

    // Any socket may ask, seated or not.
    const visitor = ctx.client();
    const reply = once(visitor, 'leaderboard_data');
    visitor.emit('leaderboard_request');
    const board = await reply;
    assert.equal(board.totalLevels, 25);
    assert.equal(board.teams.length, 1);
    assert.equal(board.teams[0].team, 'Echo & Bravo');
    assert.equal(board.teams[0].solved, 1);
    assert.equal(typeof board.teams[0].total, 'number');
    assert.ok(!JSON.stringify(board).includes(p.roomId));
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

test('an event named after an Object member does not take the server down', async () => {
  const ctx = await boot();
  try {
    const socket = ctx.client();
    await once(socket, 'connect');
    // The rate limiter used to look these names up on a plain object and
    // call the inherited member as a bucket.
    ['toString', 'constructor', 'hasOwnProperty'].forEach((event) => socket.emit(event));
    const pong = once(socket, 'pong_check');
    socket.emit('ping_check', { sentAt: 7 });
    assert.equal((await pong).sentAt, 7);
  } finally {
    await ctx.stop();
  }
});

test('a malformed exam body gets a JSON 400 without a stack trace', async () => {
  const ctx = await boot();
  try {
    const res = await fetch(`${ctx.url}/api/exam/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"name": "Ada",'
    });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const text = await res.text();
    assert.equal(text.includes('SyntaxError'), false);
    assert.equal(JSON.parse(text).error, 'bad_request');
  } finally {
    await ctx.stop();
  }
});

test('closing the server leaves no reconnect grace timer running', async () => {
  const ctx = await boot();
  const p = await pair(ctx);
  await ctx.stop();
  // A leftover timer evicted the seats ten seconds later and rewrote
  // rooms.json behind the back of whatever server used the folder next.
  assert.deepEqual(Object.keys(ctx.instance.rooms.get(p.roomId).graceTimers), []);
});

test('listen rejects when the port is already taken', { timeout: 5000 }, async () => {
  const ctx = await boot();
  const second = createServer({ dataDir: ctx.dataDir });
  try {
    await assert.rejects(second.listen(Number(new URL(ctx.url).port)), /EADDRINUSE/);
  } finally {
    await second.close();
    await ctx.stop();
  }
});

test('reclaiming a seat from another room closes the room left behind', async () => {
  const ctx = await boot();
  try {
    const first = ctx.client();
    let created = once(first, 'room_created');
    first.emit('create_room', { name: 'Echo' });
    const { roomId } = await created;

    const second = ctx.client();
    created = once(second, 'room_created');
    second.emit('create_room', { name: 'Other' });
    const left = (await created).roomId;

    const joined = once(second, 'room_joined');
    second.emit('join_room', { roomId, name: 'Echo', prevSocketId: first.id });
    assert.equal((await joined).reconnected, true);
    assert.equal(ctx.instance.rooms.get(roomId).players.guide.id, second.id);
    // The abandoned room used to stay live forever, its seat pointing at a
    // socket that now maps to a different room.
    assert.equal(ctx.instance.rooms.has(left), false);
  } finally {
    await ctx.stop();
  }
});

test('expired campaigns are forgotten in memory at the next save', async () => {
  const ctx = await boot();
  try {
    const { roomStore } = ctx.instance;
    roomStore.saved.set('ZZZZ', { createdAt: 1, savedAt: 1, levelIndex: 3, seats: [] });
    await roomStore.flush();
    assert.equal(roomStore.saved.has('ZZZZ'), false);

    const socket = ctx.client();
    const refused = once(socket, 'join_error');
    socket.emit('join_room', { roomId: 'ZZZZ', name: 'Late' });
    assert.match((await refused).message, /No frequency/);
  } finally {
    await ctx.stop();
  }
});

test('an unreadable data file is kept aside instead of being overwritten', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwt-test-'));
  fs.writeFileSync(path.join(dataDir, 'exams.json'), '{"attempts": {"pre|AB');
  const ctx = await boot({ dataDir });
  try {
    const aside = fs.readdirSync(dataDir).filter((f) => f.startsWith('exams.json.corrupt-'));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(dataDir, aside[0]), 'utf8'), '{"attempts": {"pre|AB');
  } finally {
    await ctx.stop();
  }
});

test('a saved level index outside the campaign is pulled back onto it', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwt-test-'));
  const now = Date.now();
  fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify({
    version: 1,
    savedAt: now,
    rooms: { ABCD: { createdAt: now, savedAt: now, levelIndex: -3, seats: [{ role: 'guide', name: 'Echo' }] } }
  }));
  const ctx = await boot({ dataDir });
  try {
    const guide = ctx.client();
    const start = once(guide, 'level_start');
    guide.emit('join_room', { roomId: 'ABCD', name: 'Echo' });
    assert.equal((await start).level_number, 1);
  } finally {
    await ctx.stop();
  }
});

test('the partner status pill only relays a short status word and a number', async () => {
  const ctx = await boot();
  try {
    const p = await pair(ctx);
    const seen = [];
    p.guide.on('partner_status', (data) => seen.push(data));
    p.operator.emit('status_update', { status: { html: '<b>' }, value: 1 });
    p.operator.emit('status_update', { status: 'x'.repeat(5000), value: 'big' });
    p.operator.emit('status_update', { status: 'adjusting_force', value: 12.5 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(seen.length, 2);
    assert.equal(seen[0].status.length, 32);
    assert.equal(seen[0].value, undefined);
    assert.deepEqual(seen[1], { role: 'operator', status: 'adjusting_force', value: 12.5 });
  } finally {
    await ctx.stop();
  }
});
