/**
 * Browser end-to-end checks (npm run test:e2e). Boots the real server on a
 * free port with a throwaway data dir and drives headless Chromium through
 * both builds: solo missions, a co-op pair on two browser contexts, the phone
 * layout, keyboard control and a basic accessibility sweep.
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

async function openSolo(level, options) {
  const page = await openPage(options);
  await page.goto(`${base}/solo.html?level=${level}`);
  await page.waitForFunction(() => document.querySelectorAll('.step-node').length > 0);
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
async function openPair(level) {
  const guide = await openPage();
  const operator = await openPage();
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

test('every solo mission loads without errors', async () => {
  const page = await openPage();
  for (let level = 1; level <= 25; level++) {
    await page.goto(`${base}/solo.html?level=${level}`);
    await page.waitForFunction(() => document.querySelectorAll('.step-node').length > 0);
    const active = await page.locator('.step-node.active').count();
    assert.equal(active, 1, `mission ${level}: one active step`);
  }
  await closeAll(page);
});

test('solo crate: a weak push stalls, the target force lands', async () => {
  const page = await openSolo(1);
  const setForce = (v) => page.evaluate((val) => {
    const r = document.getElementById('op-force-range');
    r.value = val;
    r.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);

  await setForce('1');
  await page.click('#btn-apply-force');
  assert.equal((await verdict(page)).title, 'Insufficient Force!');
  // Focus moves to the modal's next step.
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-modal-retry');

  await page.click('#btn-modal-retry');
  await page.waitForSelector('#feedback-modal.hidden', { state: 'attached' });
  await setForce('6');
  await page.click('#btn-apply-force');
  assert.equal((await verdict(page)).title, 'LEVEL COMPLETED!');
  await closeAll(page);
});

test('solo space exam: a miss shows the picked planet, never the answer', async () => {
  const page = await openSolo(6);
  assert.equal((await page.textContent('#btn-restart-level span')).trim(), 'Reset Mission');
  await page.click('.quiz-option-btn:has-text("Mars")');
  const { message } = await verdict(page);
  assert.match(message, /Scanner file: Mars is the 4th planet/);
  assert.equal(message.includes('Jupiter'), false);
  await closeAll(page);
});

test('lab stages answer the arrow keys', async () => {
  const page = await openSolo(21);
  const angle = () => page.evaluate(() => window.__rampEngine.angleDeg());
  const before = await angle();
  await page.focus('#ramp-canvas');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await angle(), before + 5.5);
  assert.match(await page.getAttribute('#ramp-canvas', 'aria-label'), /Arrow keys/);

  await page.goto(`${base}/solo.html?level=11`);
  await page.waitForFunction(() => !!window.__shadowEngine);
  const sun = () => page.evaluate(() => ({ ...window.__shadowEngine.state.sun }));
  const s0 = await sun();
  await page.focus('#shadow-canvas');
  await page.keyboard.press('ArrowLeft');
  assert.equal((await sun()).x, s0.x - 4);
  await closeAll(page);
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
  assert.equal((await verdict(guide)).title, 'LEVEL COMPLETED!');
  assert.equal((await verdict(operator)).title, 'LEVEL COMPLETED!');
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
  const page = await openSolo(21, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.waitForFunction(() => window.__rampEngine && window.__rampEngine.shrink.main < 0.6);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.ok(await page.evaluate(() => window.__rampEngine.textScale) > 1.5);
  await closeAll(page);
});

test('every control has a name and icons stay out of the accessibility tree', async () => {
  const page = await openPage();
  for (const url of ['index.html', 'solo.html?level=11', 'teacher.html', 'test.html']) {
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
