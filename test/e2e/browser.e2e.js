/**
 * Browser end-to-end checks (npm run test:e2e). Boots the real server on a
 * free port with a throwaway data dir and drives headless Chromium through
 * co-op pairs on two browser contexts, the phone layout, keyboard control and
 * a basic accessibility sweep.
 *
 * Needs a Playwright browser once: npx playwright install chromium
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const { createServer } = require('../../server/index');

let server;
let browser;
let base;

test.before(async () => {
  server = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pwt-e2e-')) });
  base = `http://localhost:${await server.listen(0)}`;
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

/** A page that records every uncaught error and console.error. */
async function openPage(options = {}) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, options));
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(`console: ${m.text()}`); });
  return page;
}

async function verdict(page) {
  await page.waitForSelector('#feedback-modal:not(.hidden)');
  return {
    title: (await page.textContent('#modal-title')).trim(),
    message: (await page.textContent('#modal-message')).trim()
  };
}

/** Guide opens a frequency on `level`, Operator dials in. */
async function openPair(level, operatorOptions) {
  const guide = await openPage();
  const operator = await openPage(operatorOptions);
  await guide.goto(`${base}/index.html?level=${level}`);
  await guide.fill('#create-name-input', 'Echo');
  await guide.click('#btn-create-room');
  await guide.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.getElementById('display-room-code').textContent.trim()));
  const code = (await guide.textContent('#display-room-code')).trim();
  await operator.goto(`${base}/index.html`);
  await operator.fill('#join-code-input', code);
  await operator.fill('#join-name-input', 'Bravo');
  await operator.click('#btn-join-room');
  return { guide, operator };
}

async function closeAll(...pages) {
  for (const page of pages) {
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
}

test('every mission loads on both seats without errors', async () => {
  for (let level = 1; level <= 25; level++) {
    const { guide, operator } = await openPair(level);
    for (const page of [guide, operator]) {
      await page.waitForFunction(() => document.querySelectorAll('.step-node').length > 0);
      assert.equal(await page.locator('.step-node.active').count(), 1, `mission ${level}: one active step`);
    }
    await closeAll(guide, operator);
  }
});

test('co-op crate: a weak push stalls, the target force lands', async () => {
  const { guide, operator } = await openPair(1);
  await operator.waitForSelector('#op-force-range');
  const setForce = (v) => operator.evaluate((val) => {
    const r = document.getElementById('op-force-range');
    r.value = val;
    r.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);

  await setForce('1');
  await operator.click('#btn-apply-force');
  assert.equal((await verdict(operator)).title, 'Not enough force');
  // Focus moves to the modal's next step.
  assert.equal(await operator.evaluate(() => document.activeElement.id), 'btn-modal-retry');

  // Retry asks the server to re-dispatch the mission; wait for the fresh
  // engine before setting the next force, or the restart wipes it.
  await operator.evaluate(() => { window.__staleEngine = window.__physicsEngine; });
  await operator.click('#btn-modal-retry');
  await operator.waitForSelector('#feedback-modal.hidden', { state: 'attached' });
  await operator.waitForFunction(() => window.__physicsEngine && window.__physicsEngine !== window.__staleEngine);
  await setForce('6');
  await operator.click('#btn-apply-force');
  assert.equal((await verdict(operator)).title, 'Mission complete');
  await closeAll(guide, operator);
});

test('times replace stars: verdict, archive, victory screen and leaderboard', async () => {
  const { guide, operator } = await openPair(25);
  await operator.waitForFunction(() => !!window.__rampEngine);
  const code = (await guide.textContent('#display-room-code')).trim();
  const room = server.rooms.get(code);
  for (let n = 1; n < 25; n++) room.levelTimes[n] = 10 + n;
  server.timeStore.record('ZZZZ|1', { team: 'Slow & Steady', total: 9999 });

  const rd = require('../../public/levels.json')[24].ramp_data;
  const RampEval = require('../../public/ramp-eval.js');
  const angle = Array.from({ length: 90 }, (_, a) => a).find((a) => RampEval.outcomeFor(a, rd) === 'success');
  await operator.evaluate((a) => {
    window.__rampEngine.setAngle(a);
    window.__rampEngine.emitRampUpdate(true); // past the 30 FPS throttle
  }, angle);
  await guide.waitForFunction((a) => {
    const t = window.__rampEngine && window.__rampEngine.lastMiniTelemetry;
    return t && Math.abs(t.angle - a) < 0.05;
  }, angle);
  await guide.click('#btn-guide-lock-ramp');
  assert.equal((await verdict(operator)).title, 'Mission complete');
  assert.match(await operator.textContent('#modal-time-value'), /^\d+\.\ds$/);
  assert.equal(await operator.locator('#feedback-modal polygon').count(), 0);

  await operator.click('#btn-modal-next');
  await guide.waitForSelector('#victory-modal:not(.hidden)');
  assert.equal(await guide.locator('.victory-level-row').count(), 25);
  const total = (await guide.textContent('.victory-total-row .time-value')).trim();
  assert.match(total, /^9:\d\d\.\d$/);
  const own = guide.locator('#victory-leaderboard .leaderboard-own');
  assert.equal((await own.locator('.leaderboard-team').textContent()), 'Echo & Bravo');
  assert.equal((await own.locator('.leaderboard-time').textContent()), total);

  const visitor = await openPage();
  await visitor.goto(`${base}/index.html`);
  await visitor.click('#btn-open-leaderboard');
  await visitor.waitForSelector('#leaderboard-list .leaderboard-row');
  assert.deepEqual(await visitor.locator('#leaderboard-list .leaderboard-team').allTextContents(), ['Echo & Bravo', 'Slow & Steady']);
  await closeAll(guide, operator, visitor);
});

test('co-op space exam: a miss shows the picked planet, never the answer', async () => {
  const { guide, operator } = await openPair(6);
  await operator.click('.quiz-option-btn:has-text("Mars")');
  const { message } = await verdict(operator);
  assert.match(message, /Scanner file: Mars is the 4th planet/);
  assert.equal(message.includes('Jupiter'), false);
  await closeAll(guide, operator);
});

test('lab stages answer the arrow keys', async () => {
  const ramp = await openPair(21);
  const op = ramp.operator;
  await op.waitForFunction(() => !!window.__rampEngine);
  const angle = () => op.evaluate(() => window.__rampEngine.angleDeg());
  const before = await angle();
  await op.focus('#ramp-canvas');
  await op.keyboard.press('ArrowRight');
  await op.keyboard.press('Shift+ArrowRight');
  assert.equal(await angle(), before + 5.5);
  assert.match(await op.getAttribute('#ramp-canvas', 'aria-label'), /Arrow keys/);
  await closeAll(ramp.guide, op);

  const shadow = await openPair(11);
  const op2 = shadow.operator;
  await op2.waitForFunction(() => !!window.__shadowEngine);
  const sun = () => op2.evaluate(() => ({ ...window.__shadowEngine.state.sun }));
  const s0 = await sun();
  await op2.focus('#shadow-canvas');
  await op2.keyboard.press('ArrowLeft');
  assert.equal((await sun()).x, s0.x - 4);
  await closeAll(shadow.guide, op2);
});

test('co-op crate: both seats get the verdict, only the Guide sees the target force', async () => {
  const { guide, operator } = await openPair(1);
  await operator.waitForSelector('#op-force-range');
  await operator.evaluate(() => {
    const r = document.getElementById('op-force-range');
    r.value = '6';
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await operator.click('#btn-apply-force');
  assert.equal((await verdict(guide)).title, 'Mission complete');
  assert.equal((await verdict(operator)).title, 'Mission complete');
  assert.equal(await guide.locator('#stat-target-row').isHidden(), false);
  assert.equal(await operator.locator('#stat-target-row').isHidden(), true);
  await closeAll(guide, operator);
});

test('co-op mirror: the Operator tilts blind, the Guide feed follows and locks', async () => {
  const { guide, operator } = await openPair(16);
  await operator.waitForFunction(() => !!window.__mirrorEngine);
  // The blind Operator's canvas has no receiver pad.
  assert.equal(await operator.evaluate(() => window.__mirrorEngine.showTarget), false);

  await operator.focus('#mirror-canvas');
  await operator.keyboard.press('Shift+ArrowLeft');
  const tilt = await operator.evaluate(() => window.__mirrorEngine.angleDeg());
  await guide.waitForFunction((a) => {
    const t = window.__mirrorEngine && window.__mirrorEngine.lastMiniTelemetry;
    return t && Math.abs(t.angle - a) < 0.05;
  }, tilt);

  await guide.click('#btn-guide-lock-mirror');
  const g = await verdict(guide);
  const o = await verdict(operator);
  assert.equal(g.title, o.title);
  await closeAll(guide, operator);
});

test('phone layout: no sideways scroll, stage labels are enlarged', async () => {
  const { guide, operator: page } = await openPair(21, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.waitForFunction(() => window.__rampEngine && window.__rampEngine.shrink.main < 0.6);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.ok(await page.evaluate(() => window.__rampEngine.textScale) > 1.5);
  await closeAll(guide, page);
});

test('every control has a name and icons stay out of the accessibility tree', async () => {
  const page = await openPage();
  for (const url of ['index.html', 'test.html']) {
    await page.goto(`${base}/${url}`);
    await page.waitForLoadState('load');
    const report = await page.evaluate(() => {
      const name = (n) => (n.getAttribute('aria-label') || n.getAttribute('title') || n.innerText || '').trim();
      return {
        unnamedButtons: [...document.querySelectorAll('button')].filter((b) => !name(b)).map((b) => b.id || b.className),
        unlabeledInputs: [...document.querySelectorAll('input:not([type=hidden]), select, textarea')]
          .filter((i) => !(i.labels && i.labels.length) && !i.getAttribute('aria-label')).map((i) => i.id),
        announcedIcons: document.querySelectorAll('iconify-icon:not([aria-hidden]):not([aria-label])').length,
        untitledDialogs: [...document.querySelectorAll('.modal-overlay')].filter((d) => !/dialog/.test(d.getAttribute('role') || '')).map((d) => d.id)
      };
    });
    assert.deepEqual(report, { unnamedButtons: [], unlabeledInputs: [], announcedIcons: 0, untitledDialogs: [] }, url);
  }
  await closeAll(page);
});
