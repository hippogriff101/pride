// Plays the quiz in real browsers: Chromium, Firefox and WebKit (Safari), side by side.
// Each does every kind of quiz, a dropped connection, leaving mid-answer, and a check of every page
// at phone, landscape and desktop sizes for errors, sideways scrolling and accessibility problems.
//   npx playwright install chromium firefox webkit
//   DATABASE_URL=postgres://.../pride_test npm run test:browser [chromium|firefox|webkit]
// Set SHOTS=folder to save a screenshot of every page.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import pg from 'pg';
import * as playwright from 'playwright';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to a throwaway Postgres database.'); process.exit(1); }
const engines = process.argv[2] ? [process.argv[2]] : ['chromium', 'firefox', 'webkit'];
const PORT = 3970 + (process.argv[2] ? 1 + ['chromium', 'firefox', 'webkit'].indexOf(process.argv[2]) : 0),   // each its own, so they can run at the same time
   BASE = `http://localhost:${PORT}`, SHOTS = process.env.SHOTS;
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const srv = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, PORT: String(PORT), BASE_URL: BASE, SLACK_BOT_TOKEN: '', BOARD_CACHE_MS: '0', HCA_CLIENT_ID: 'x', HCA_CLIENT_SECRET: 'x', BK_CLIENT_ID: 'x', BK_CLIENT_SECRET: 'x' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stderr.on('data', d => { log += d; });
await new Promise((ok, no) => { srv.stdout.on('data', d => String(d).includes(`on :${PORT}`) && ok()); srv.on('exit', c => no(new Error(`server exited with ${c}\n${log}`))); });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
async function player(name) {
  const id = (await db.query(`INSERT INTO users (display_name, username) VALUES ($1, $1) RETURNING id`, [name])).rows[0].id;
  await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, ['sid_' + name, id]);
  await db.query(`INSERT INTO identities (user_id, provider, subject) VALUES ($1, 'hca', $2)`, [id, name]);
  return { name: 'sid', value: 'sid_' + name, url: BASE };
}

const SIZES = { small: [320, 568], phone: [390, 844], landscape: [844, 390], desktop: [1280, 800] };
const PAGES = ['#home', '#daily', '#quiz/name-all', '#flags', '#flags/lesbian', '#history', '#boards', '#boards/week', '#boards/name-all/medium', '#me', '#feedback'];
let failed = 0, ran = 0;

async function run(engine) {
  const browser = await playwright[engine].launch(), tag = engine.slice(0, 2) + Date.now().toString(36), out = [];
  const check = async (name, opts, fn) => {
    ran++;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block', ...opts });   // the worker hides requests from page.route
    if (opts.cookie) await ctx.addCookies([opts.cookie]);
    ctx.setDefaultTimeout(10000);
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try { await fn(page, ctx); assert.deepEqual(errors, [], 'no script errors'); out.push(`  ok   ${name}`); }
    catch (e) { failed++; out.push(`  FAIL ${name}\n       ${String(e.message).split('\n').slice(0, 12).join('\n       ')}${errors.length ? '\n       script errors: ' + errors.join('; ') : ''}`); if (SHOTS) await page.screenshot({ path: `${SHOTS}/FAIL-${engine}-${name.replace(/\W+/g, '-')}.png` }).catch(() => {}); }
    await ctx.close();
  };
  const go = async (page, hash) => { await page.goto(BASE + '/' + hash); await page.waitForFunction(() => !document.getElementById('boot')); };
  const prog = page => page.locator('#sProg').textContent();
  const settled = (page, before) => page.waitForFunction(b => document.getElementById('sProg').textContent !== b || document.getElementById('ov').classList.contains('on'), before);
  // Tries choices until the question moves on.
  const answerName = async page => {
    const before = await prog(page);
    for (let k = 0; k < 6 && await prog(page) === before; k++) {
      const b = page.locator('#opts button:not(:disabled)').first();
      await Promise.all([page.waitForResponse(r => r.url().includes('/answer')), b.click()]);
      await page.waitForFunction(([b, k]) => document.getElementById('sProg').textContent !== b || document.querySelectorAll('#opts .wrong').length > k, [before, k]);
    }
    const n = +(await prog(page)).split('/')[0];
    await page.waitForFunction(n => document.getElementById('ov').classList.contains('on') || document.getElementById('askName').textContent.startsWith(`Flag ${n + 1} `), n);
  };
  const finished = page => page.waitForSelector('#ov.on .bigN');

  await Promise.all([
    (async () => {
      const cookie = await player('me_' + tag);
      await Promise.all(Object.entries(SIZES).map(([size, [width, height]]) => check(`every page fits and is accessible: ${size}`, { viewport: { width, height }, cookie, colorScheme: size === 'phone' || size === 'landscape' ? 'dark' : 'light' }, async page => {
        await go(page, '#home');
        const problems = [];
        for (const p of PAGES) {
          await page.evaluate(h => { location.hash = h; }, p);
          await page.waitForFunction(() => ![...document.querySelectorAll('main > section:not([hidden]) p')].some(p => p.textContent === 'Loading…'));
          await page.waitForTimeout(80);
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (wide > 1) problems.push(`${p} scrolls sideways by ${wide}px`);
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-${size}-${p.replace(/\W+/g, '-')}.png` });
          if (engine === 'chromium' && (size === 'phone' || size === 'desktop')) {
            await page.evaluate(AXE);
            const v = await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] }).then(r => r.violations.map(v => `${v.id}: ${v.nodes.slice(0, 2).map(n => n.target + ' ' + (n.any[0]?.message || '')).join(' | ')}`)));
            problems.push(...v.map(x => `${p} ${x}`));
          }
        }
        assert.deepEqual(problems, []);
      })));
    })(),
    (async () => {
      await check('name quiz: play a sprint, then play again', { cookie: await player('sp_' + tag) }, async page => {
        await go(page, '#quiz/sprint-10'); await page.click('#qStart'); await page.waitForSelector('#opts');
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-play-name.png` });
        // These answers are too fast to count, so the badge it would have earned is made up here.
        await page.route('**/api/me/badges', r => r.fulfill({ json: [{ key: 'first', icon: '🌱', name: 'First steps', how: 'Finish your first quiz', need: 1, have: 1, got: true }] }));
        for (let i = 0; i < 10; i++) await answerName(page);
        await finished(page); await page.waitForSelector('#ov .newbadge');
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-result.png` });
        assert.ok(await page.evaluate(() => document.getElementById('ov').contains(document.activeElement)), 'focus is in the result');
        for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.getElementById('ov').contains(document.activeElement)), 'Tab stays in the result'); }
        await page.click('#again'); await page.waitForSelector('#opts'); assert.equal(await prog(page), '0/10');
      });
      await check('tricky flags: a signed-in player practises, and sees what they missed', { cookie: await player('tr_' + tag) }, async page => {
        await go(page, '#home'); await page.click('#trickyCard a'); await page.waitForSelector('#opts');
        for (let i = 0; i < 10; i++) await answerName(page);
        await finished(page);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-tricky.png` });
        const n = +(await page.locator('#ov p').first().textContent()).split(' ')[0];
        if (n < 10) { await page.locator('.missed a').first().click(); await page.waitForSelector('#gOne h1'); assert.equal(await page.locator('#ov.on').count(), 0); }
      });
      await check('daily: a guest plays it, can share, then signs in and keeps it', {}, async (page, ctx) => {
        await go(page, '#daily'); await page.click('text=Play today'); await page.waitForSelector('#opts');
        for (let i = 0; i < 10; i++) await answerName(page);
        await page.waitForSelector('#ov.on [data-copy]');
        assert.match(await page.locator('#ov [data-share-text]').textContent(), /Daily #\d+\n\d+\/10 first try/);
        // Signing in afterwards puts it on their account.
        await ctx.addCookies([await player('gu_' + tag)]); await page.reload(); await page.waitForFunction(() => !document.getElementById('boot'));
        await page.waitForFunction(() => document.getElementById('net').textContent.includes('now on your account'));
        await page.evaluate(() => { location.hash = '#daily'; }); await page.waitForSelector('#v-daily [data-copy]');
        assert.equal(await page.locator('#dStreak .istats b').first().textContent(), '🔥 1');
      });
    })(),
    (async () => {
      await check('find quiz: find every flag on the wall', { viewport: { width: 1280, height: 800 } }, async page => {
        await go(page, '#play/find-c/medium'); await page.waitForSelector('#board');
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-play-find.png` });
        const total = +(await prog(page)).split('/')[1];
        for (let i = 0; i < total; i++) {
          const before = await prog(page), left = await page.locator('.card:not(.done)').count();
          for (let k = 0; k < left && await prog(page) === before; k++) await Promise.all([page.waitForResponse(r => r.url().includes('/answer')), page.locator('.card:not(.done)').nth(k).click({ force: true })]), await page.waitForTimeout(30);
          await settled(page, before);
        }
        await finished(page);
      });
      await check('type quiz: a wrong guess, then skip to the end', {}, async page => {
        await go(page, '#play/type-all/easy'); await page.waitForSelector('#guess');
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-play-type.png` });
        await page.fill('#guess', 'zzzz'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.getElementById('msg').textContent.includes('left'));
        await page.click('#skip'); await page.waitForFunction(() => document.getElementById('msg').textContent.includes('It was'));
        await page.evaluate(() => { document.getElementById('guess').first = true; });
        await page.waitForFunction(() => document.getElementById('sProg').textContent.startsWith('1/') && document.getElementById('guess').value === '');
        assert.ok(await page.evaluate(() => document.getElementById('guess').first && document.activeElement.id === 'guess'), 'the same box, still focused');
      });
      await check('colour builder: fill, check and skip', {}, async page => {
        await go(page, '#play/colour-builder/easy'); await page.waitForSelector('#pal');
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-play-colour.png` });
        const stripes = await page.locator('#build button').count();
        for (let i = 0; i < stripes; i++) await page.locator('#pal button').first().click();
        await page.click('#check'); await page.waitForFunction(() => /left|goes|Perfect/.test(document.getElementById('msg').textContent));
        await page.waitForTimeout(100); await page.click('#skip'); await page.waitForFunction(() => document.getElementById('sProg').textContent.startsWith('1/'));
      });
    })(),
    (async () => {
      await check('a reply lost on a bad connection is not counted twice', {}, async page => {
        await go(page, '#play/type-all/easy'); await page.waitForSelector('#guess');
        let lost = 0;
        // The server marks the answer, but the browser never hears back. Twice.
        await page.route('**/answer', async r => { if (lost++ < 2) { await r.fetch(); await r.abort(); } else await r.continue(); });
        await page.click('#skip');
        await page.waitForFunction(() => document.getElementById('sProg').textContent.startsWith('1/'), null, { timeout: 8000 });
        await page.waitForTimeout(1800);
        assert.match(await prog(page), /^1\//); assert.equal(await page.locator('#net').isHidden(), true);
      });
      await check('Back after a run never starts another one', {}, async page => {
        let started = 0; page.on('request', r => { if (r.method() === 'POST' && /\/api\/(runs|daily)$/.test(r.url())) started++; });
        await go(page, '#home'); await page.evaluate(() => { location.hash = '#quiz/sprint-10'; }); await page.click('#qStart'); await page.waitForSelector('#opts');
        for (let i = 0; i < 10; i++) await answerName(page);
        await finished(page); assert.equal(started, 1);
        await page.goBack(); await page.waitForSelector('#v-quiz:not([hidden])'); assert.equal(await page.locator('#ov.on').count(), 0);
        await page.click('#qStart'); await page.waitForSelector('#opts'); await page.click('#quit'); await page.click('#quit'); await page.waitForSelector('#v-quiz:not([hidden])');
        await page.goBack(); await page.waitForTimeout(200); assert.equal(started, 2);
      });
      const wideName = await player('WWWWMMMM' + tag.slice(-10)), late = await player('late_' + tag);
      await check('Home holds still while its cards load, and catches up after a run', { cookie: late }, async page => {
        const slow = ms => async r => { await new Promise(k => setTimeout(k, ms)); await r.continue(); };
        await page.route(/leaderboard\/week|me\/flags/, slow(700)); await go(page, '#home');
        const top = () => page.evaluate(() => document.querySelector('#groups .qc').getBoundingClientRect().top + scrollY), before = await top();
        await page.waitForTimeout(1500); const moved = Math.abs(await top() - before);
        assert.ok(moved < 30, `the first quiz moved ${moved}px`);
        await page.route('**/api/me', slow(700));
        await page.evaluate(() => { location.hash = '#play/daily'; }); await page.waitForSelector('#opts');
        for (let i = 0; i < 10; i++) await answerName(page);
        await finished(page); await page.evaluate(() => { location.hash = '#home'; });
        await page.waitForFunction(() => document.querySelector('#dailyCard .egrid'));   // played, not "Play"
      });
      await check('daily results and a very wide name fit narrow phones', { cookie: wideName }, async page => {
        await go(page, '#play/daily'); await page.waitForSelector('#opts');
        for (let i = 0; i < 10; i++) await answerName(page);
        await finished(page);
        for (const width of [320, 360, 375, 390]) {
          await page.setViewportSize({ width, height: 700 });
          const over = await page.evaluate(() => { const s = document.getElementById('sheet'); return s.scrollWidth - s.clientWidth; });
          assert.ok(over <= 0, `results are ${over}px too wide at ${width}`);
        }
        for (const h of ['#boards/week', '#boards/points', '#me']) {
          await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(500);
          for (const width of [320, 375, 390]) {
            await page.setViewportSize({ width, height: 700 });
            const over = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main > section:not([hidden]) :is(table, .big-name), #who')].filter(e => !e.closest('[role=region]')).map(e => e.getBoundingClientRect().right)) - innerWidth);
            assert.ok(over <= 0, `${h} runs ${over}px off a ${width}px screen`);
          }
        }
      });
      await check('a tapped reminder waits for the quiz to finish', {}, async page => {
        const tap = () => page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '#daily' } })));
        await go(page, '#play/sprint-10/medium'); await page.waitForSelector('#opts'); await tap();
        await page.waitForFunction(() => document.getElementById('net').textContent.includes('daily')); assert.ok(await page.locator('#opts').isVisible());
        await go(page, '#home'); await tap(); await page.waitForSelector('#v-daily:not([hidden])');
      });
      await check('the answer is outlined with motion turned off', {}, async page => {
        await go(page, '#play/find-c/hard'); await page.waitForSelector('#board');
        const name = await page.locator('#askName').textContent();
        for (let k = 0; k < 4 && !await page.locator('.card.hint').count(); k++) {
          await Promise.all([page.waitForResponse(r => r.url().includes('/answer')), page.locator('.card:not(.done)').nth(k).click()]); await page.waitForTimeout(60);
          if (await page.locator('#askName').textContent() !== name) return;   // guessed it
        }
        assert.match(await page.locator('.card.hint').evaluate(e => getComputedStyle(e).boxShadow), /5px/);
      });
      await check('Back works between leaderboards, and closes the sign-in box', {}, async page => {
        await go(page, '#boards'); const on = t => page.waitForFunction(t => document.querySelector('#bTab [aria-pressed=true]')?.textContent === t, t, { timeout: 5000 });
        await on('This week'); await page.click('#bTabPoints'); await on('All time');
        await page.click('#bTab [data-t=quiz]'); await on('By quiz'); await page.goBack(); await on('All time');
        await page.reload(); await page.waitForFunction(() => !document.getElementById('boot')); await on('All time');
        await page.locator('#who [data-signin]').click(); await page.goBack(); await page.waitForFunction(() => !document.querySelector('.ov.on'));
      });
      await check('leaving in the middle of an answer leaves cleanly', {}, async page => {
        await go(page, '#play/type-all/easy'); await page.waitForSelector('#guess');
        await page.click('#skip'); await page.waitForTimeout(150);
        await page.evaluate(() => { location.hash = '#home'; });
        await page.waitForTimeout(2000);
        assert.equal(await page.locator('#ov.on').count(), 0); assert.ok(await page.locator('#v-home').isVisible());
      });
      await check('starting twice quickly gives one run', {}, async page => {
        await go(page, '#home');
        await page.evaluate(() => { location.hash = '#play/type-all/easy'; setTimeout(() => { location.hash = '#play/sprint-10/medium'; }, 5); });
        await page.waitForSelector('#opts'); await page.waitForTimeout(500);
        assert.equal(await prog(page), '0/10'); assert.equal(await page.locator('#guess').count(), 0);
      });
      await check('browser shortcuts are not answers, number keys are', {}, async page => {
        await go(page, '#play/sprint-10/medium'); await page.waitForSelector('#opts');
        let sent = 0; page.on('request', r => { if (r.url().includes('/answer')) sent++; });
        await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true }))); await page.waitForTimeout(150);
        assert.equal(sent, 0);
        await page.keyboard.press('1'); await page.waitForTimeout(150); assert.equal(sent, 1);
      });
      await check('feedback: a guest is asked, a draft survives leaving, and sending it stops the asking', {}, async page => {
        await go(page, '#home'); await page.click('#fbBanner a'); await page.waitForSelector('#fbForm');
        await page.click('#fbForm .btn.pri'); assert.ok(await page.locator('#fbForm').isVisible(), 'a rating is needed');
        await page.fill('#fb-fix', 'half written'); await page.evaluate(() => { location.hash = '#home'; }); await page.waitForSelector('#v-home:not([hidden])');
        await page.goBack(); await page.waitForSelector('#v-feedback:not([hidden])'); assert.equal(await page.locator('#fb-fix').inputValue(), 'half written');
        await page.locator('[name=rating][value="4"]').check(); await page.locator('[name=f-badges][value=liked]').check();
        const [req] = await Promise.all([page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/api/feedback')), page.click('#fbForm .btn.pri')]);
        assert.deepEqual(req.postDataJSON(), { rating: 4, features: { badges: 'liked' }, fix: 'half written', next: '' });
        await page.waitForSelector('#fbAgain'); await go(page, '#home'); await page.reload(); await page.waitForSelector('#groups .qc');
        assert.equal(await page.locator('[data-fb-ask]').count(), 0);
      });
      await check('feedback: saying no after a quiz is remembered', {}, async page => {
        const play = async () => { await page.waitForFunction(() => document.getElementById('sProg').textContent === '0/10' && document.querySelector('#opts') && !document.querySelector('.ov.on')); for (let i = 0; i < 10; i++) await answerName(page); await finished(page); };
        await go(page, '#play/sprint-10/medium'); await play();
        await page.click('#sheet [data-fb-no]'); assert.equal(await page.locator('#sheet [data-fb-ask]').count(), 0);
        assert.ok(await page.evaluate(() => document.getElementById('ov').contains(document.activeElement)), 'focus stays in the result');
        await page.click('#again'); await play(); assert.equal(await page.locator('#sheet [data-fb-ask]').count(), 0);
      });
      await check('sign-in chooser opens, closes with Escape and gives focus back', {}, async page => {
        await go(page, '#home'); await page.locator('#who [data-signin]').click(); await page.waitForSelector('#signOv.on');
        await page.keyboard.press('Escape'); assert.equal(await page.locator('#signOv.on').count(), 0);
        assert.ok(await page.evaluate(() => document.activeElement.hasAttribute('data-signin')));
      });
      await check('reminders can be switched on and off', { cookie: await player('rm_' + tag) }, async page => {
        // Test browsers have no push service, so that part is made up. What the server does with it is in test/smoke.mjs.
        await page.addInitScript(() => {
          let sub = null; const make = () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test-' + location.port + Math.random(), toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) } }; }, unsubscribe: async () => { sub = null; return true; } });
          const pm = { getSubscription: async () => sub, subscribe: async () => (sub = make()) };
          window.PushManager = window.PushManager || function () {}; window.Notification = Object.assign(function () {}, { requestPermission: async () => 'granted', permission: 'default' });
          Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => ({ pushManager: pm }), ready: Promise.resolve(), getRegistration: async () => null } });
        });
        await go(page, '#daily'); await page.click('#dRemind [data-remind]'); await page.waitForFunction(() => document.getElementById('dRemind').textContent === '');
        await page.evaluate(() => { location.hash = '#me'; }); await page.click('#mRemind [data-remind]:has-text("Turn off")');
        await page.waitForSelector('#mRemind [data-remind]:has-text("Remind me")');
      });
      if (engine === 'chromium') await check('offline: a friendly page, then straight back', { serviceWorkers: 'allow' }, async (page, ctx) => {
        await go(page, '#home'); await page.waitForFunction(() => navigator.serviceWorker.controller);
        await ctx.setOffline(true); await page.reload(); assert.match(await page.locator('h1').textContent(), /offline/);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engine}-offline.png` });
        await ctx.setOffline(false); await page.waitForSelector('#groups .qc');
      });
      await check('a failed start offers another go', {}, async page => {
        let down = true;
        await page.route('**/api/boot', r => down ? r.abort() : r.continue());
        await page.goto(BASE + '/'); await page.waitForSelector('#bootRetry'); down = false;
        await page.click('#bootRetry'); await page.waitForSelector('#groups .qc');
      });
    })(),
  ]);
  await browser.close();
  return out;
}
const t0 = Date.now();
await Promise.all(engines.map(async e => { const out = await run(e).catch(err => { failed++; return ['  FAIL ' + err.message]; }); console.log(`\n${e} (${((Date.now() - t0) / 1000).toFixed(1)}s)\n${out.join('\n')}`); }));
srv.removeAllListeners('exit'); srv.kill(); await db.end();
if (/Error/.test(log)) console.log('\nserver log:\n' + log.slice(0, 2000));
console.log(failed ? `\n${failed} of ${ran} checks failed` : `\nall ${ran} checks passed`);
process.exit(failed ? 1 : 0);
