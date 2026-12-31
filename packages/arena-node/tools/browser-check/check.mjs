// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The page in a real browser against made-up seats, kanban #7799.   node packages/arena-node/tools/browser-check/check.mjs [--only a,b] [--fault 703] [--slow 4]
import { writeFileSync } from 'node:fs';
import { FAULTS } from './faults.mjs';
import { openBrowser, setStage } from './stage.mjs';

const option = (name) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? null : process.argv[at + 1]; };
const fault = option('fault'), only = option('only'), slowdown = Number(option('slow') || 1);
if (fault && !FAULTS[fault]) throw new Error(`no fault ${fault}: ${Object.keys(FAULTS).join(', ')}`);
const LIMIT_MS = 30000, AT_ONCE = 3, PHONE = 390;
const TWO_TABLES = [{ stakeSats: 100, closesInS: 600 }, { stakeSats: 100, closesInS: 1200 }], SILENT = [3, 7, 11];

const holds = (what, ok, seen) => { if (!ok) throw new Error(`${what}${seen === undefined ? '' : `: ${JSON.stringify(seen)}`}`); };
const shown = (where, what) => where.first().waitFor({ timeout: LIMIT_MS }).catch(() => { throw new Error(`never shown: ${what}`); });
const press = (where, what) => where.first().click({ timeout: LIMIT_MS }).catch((e) => { throw new Error(`could not be pressed: ${what} (${e.message.split('\n')[0]})`); });
const playButton = (page) => page.locator('.arena-hosted-join-btn', { hasText: 'Play' });
const balance = (page, sats) => shown(page.locator('#arena-wallet-bar').getByText(`${sats.toLocaleString('en-US')} sat`), `a balance of ${sats} sat`);
/** The deposit window with these words, and in reach: a press waits until its button is on the screen, under nothing and alive. */
const depositWindow = async (page, words, button = '.dep-close') => {
  const box = page.locator('#arena-deposit.deposit-modal', { hasText: words });
  await shown(box, `the deposit window "${words}"`);
  await box.locator(button).click({ timeout: LIMIT_MS, trial: true }).catch((e) => { throw new Error(`the deposit window "${words}" is out of reach: ${button} (${e.message.split('\n')[0]})`); });
  return box;
};
/** The window to pay from: its code is drawn, Copy copies the invoice, Close closes. */
const payWindow = async (page) => {
  const box = await depositWindow(page, 'from any Lightning wallet', 'button.dep-copy');
  await shown(box.locator('.arena-deposit-qr svg'), 'the QR code of the invoice');
  const invoice = await box.locator('.dep-invoice').textContent();
  await press(box.locator('button.dep-copy'), 'Copy invoice');
  await page.waitForFunction((text) => window.checkCopied === text, invoice, { timeout: LIMIT_MS }).catch(() => { throw new Error('Copy invoice does not copy the invoice that is shown'); });
  await press(box.locator('.dep-close'), 'Close');
  await box.waitFor({ state: 'hidden', timeout: LIMIT_MS }).catch(() => { throw new Error('the deposit window does not close'); });
};

/** Every control on the screen that is cut off at a side, hides its own words, or lies over another one. */
const misplaced = (page) => page.evaluate(() => {
  const name = (e) => `${e.id || e.className || e.tagName} "${(e.innerText || '').trim().slice(0, 30)}"`;
  // the page's older header stays under the wallet bar, which hides it whole: nobody sees where its parts are
  const controls = [...document.querySelectorAll('button, a[href], h1, h2')].filter((e) => !e.closest('#arena-money') && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().width > 0);
  const boxOf = (e) => { if (!/^H/.test(e.tagName)) return e.getBoundingClientRect(); const words = document.createRange(); words.selectNodeContents(e); return words.getBoundingClientRect(); };
  const boxes = controls.map((e) => [e, boxOf(e)]), wrong = [];
  for (const [e, b] of boxes) {
    if (b.left < -1 || b.right > innerWidth + 1) wrong.push(`${name(e)} is cut off: ${Math.round(b.left)} to ${Math.round(b.right)} of ${innerWidth}`);
    if (e.innerText.trim() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible') wrong.push(`${name(e)} hides its own words`);
  }
  boxes.forEach(([e, b], i) => boxes.slice(i + 1).forEach(([o, c]) => {
    const wide = Math.min(b.right, c.right) - Math.max(b.left, c.left), high = Math.min(b.bottom, c.bottom) - Math.max(b.top, c.top);
    if (wide > 2 && high > 2 && !e.contains(o) && !o.contains(e)) wrong.push(`${name(e)} and ${name(o)} lie over each other`);
  }));
  if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push(`the page is ${document.documentElement.scrollWidth} wide on a screen of ${innerWidth}`);
  return wrong;
});

const lobby = async ({ page }) => {
  await shown(playButton(page), 'a round to play');
  await balance(page, 5000);
  const wrong = await misplaced(page);
  holds('on the screen', wrong.length === 0, wrong);
};
const enter = async ({ page }) => {
  await press(playButton(page), 'Play');
  const game = page.frameLocator('#arena-play-frame');
  // for some 100 ms after a frame appears the browser gives the mouse to the page around it: the one press waits until the game feels the mouse
  await until('the mouse reaches the game', async () => { await page.mouse.move(1, 1); await game.locator('#rock').hover({ timeout: LIMIT_MS }); return game.locator('#rock').evaluate((b) => b.matches(':hover')); });
  await press(game.locator('#rock'), 'the move in the game');
  return game;
};
const round = async (stage) => {
  const { page, wallet, doors } = stage, game = await enter(stage);
  await shown(game.getByText('You win'), 'the result in the game');
  holds('one stake is locked and one entry is out', wallet.made.length === 1 && doors.entries.size === 1, [wallet.made.length, doors.entries.size]);
  await press(game.locator('#back'), 'the way back');
  await page.locator('#arena-play-frame').waitFor({ state: 'detached', timeout: LIMIT_MS });
  await shown(page.getByRole('heading', { name: 'Rock Paper Scissors' }), 'the lobby after the game');
  await balance(page, 4900);
};
/** The move is made and the stake has left the wallet, and the page does not know yet what became of it: here the player reloads. `named`: the address still names the
 * round, as it does until the page has stepped back in the browser's history; else it is the lobby's. */
const reloadedInTheEntry = async (stage, { named = false, then = () => {} } = {}) => {
  const { page, wallet } = stage;
  if (named) await page.evaluate(() => { history.go = () => {}; });
  await enter(stage);
  await until('the stake leaves the wallet', () => wallet.made.length > 0);
  await until(named ? 'the address names the round' : 'the address is the lobby\'s', () => new URL(page.url()).searchParams.has('round') === named);
  await page.reload({ waitUntil: 'domcontentloaded' });
  then();
};
const until = async (what, is, seen = () => undefined) => { for (const end = Date.now() + LIMIT_MS; !(await is()); await new Promise((ok) => setTimeout(ok, 100))) holds(`never: ${what}`, Date.now() < end, seen()); };
const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => /^arena\.lock\.(saved|intent|orphan)\./.test(k)).map((k) => { const r = JSON.parse(localStorage.getItem(k)); return { at: k.split('.')[2], state: r.state, in: !!r.committedTo }; }));
/** The choice made before the reload goes in without a second press, on the stake that was locked, and the browser knows that it is in. */
const enteredOnce = async ({ wallet, doors, page }) => {
  await until('the entry goes in after the reload', () => doors.entries.size > 0);
  await until('the browser knows that it is in', async () => (await kept(page)).some((r) => r.in));
  await shown(playButton(page), 'the lobby after the reload');
  await balance(page, 4900);
  holds('one stake is locked and one entry is out', wallet.made.length === 1 && doors.entries.size === 1, [wallet.made.length, doors.entries.size]);
};

/** Nobody can say what became of the stake: the player is told, and nothing more is paid. */
const unnamedAfterReload = async (stage) => {
  await reloadedInTheEntry(stage);
  await shown(stage.page.getByText('This page got no answer about an earlier payment for this round'), 'what became of the stake');
  holds('no second stake and no entry', stage.wallet.made.length === 1 && stage.doors.entries.size === 0, [stage.wallet.made.length, stage.doors.entries.size]);
  // the page logs its refusal as an error, and here the refusal is what is asked for: this one line, once, and every other error still counts
  const refusal = (e) => e.startsWith('[arena] join refused: This page got no answer about an earlier payment for this round');
  await until('the console names the refusal', () => stage.errors.some(refusal));
  stage.errors.splice(stage.errors.findIndex(refusal), 1);
};

const FLOWS = [
  ['a. the lobby at 320', { width: 320 }, lobby],
  ['a. the lobby at 390', { width: PHONE }, lobby],
  ['a. the lobby on a desktop', { width: 1280 }, lobby],
  ['a. no round is open', { rounds: [] }, ({ page }) => shown(page.getByText('No round of this game is open right now'), 'that no round is open')],
  ['a. Deposit while the wallet still opens', { walletOpens: false }, async ({ page, wallet }) => {
    await shown(playButton(page), 'a round to play');
    await press(page.locator('#arena-wb-deposit'), 'Deposit');
    await depositWindow(page, 'Opening your wallet');
    wallet.open();
    await payWindow(page);
  }],
  ['b. a whole round', {}, round],
  ['b. a whole round, locks to named seats', { namedLocks: true }, async (stage) => {
    await round(stage);
    const [lock] = stage.wallet.made, [entry] = stage.doors.entries.values();
    holds('the lock is one to the seats\' own keys, and the entry names no claim key', lock.arena === true && entry.claimKeyAttestationRef.every((b) => b === 0), [lock.arena, entry.claimKeyAttestationRef]);
  }],
  ['b. Deposit with 0 sat in the game\'s lobby', { balanceSats: 0 }, async ({ page }) => {
    await balance(page, 0);
    await press(page.locator('#arena-wb-deposit'), 'Deposit');
    await payWindow(page);
  }],
  ['c. a reload in the middle of the round', {}, async (stage) => {
    const { page, wallet } = stage, game = await enter(stage);
    await shown(game.getByText('You win'), 'the entry in the game');
    await page.waitForURL((u) => !u.searchParams.has('round'), { timeout: LIMIT_MS });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await shown(playButton(page), 'the lobby after the reload');
    await balance(page, 4900);
    holds('the stake is locked once', wallet.made.length === 1, wallet.made.length);
  }],
  ['c. a reload as soon as the entry is in', {}, async (stage) => {
    const { page, wallet, doors } = stage, game = await enter(stage);
    await shown(game.getByText('You win'), 'the entry in the game');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await shown(playButton(page), 'the lobby after the reload');
    await balance(page, 4900);
    holds('one stake is locked and one entry is out', wallet.made.length === 1 && doors.entries.size === 1, [wallet.made.length, doors.entries.size]);
  }],
  ['c. a reload while the guardians have not accepted the stake', { walletStops: 'accept' }, async (stage) => { await reloadedInTheEntry(stage, { then: () => stage.wallet.goOn() }); await enteredOnce(stage); }],
  ['c. a reload while the stake is on its way', { walletStops: 'submit' }, async (stage) => { await reloadedInTheEntry(stage); await enteredOnce(stage); }],
  ['c. a reload by the round\'s address while the stake is on its way', { walletStops: 'submit' }, async (stage) => { await reloadedInTheEntry(stage, { named: true }); await enteredOnce(stage); }],
  ['c. a reload while the stake is on its way, and the wallet cannot name it', { walletStops: 'submit', walletKeepsTags: false }, unnamedAfterReload],
  ['c. a reload while the stake is on its way, locks to named seats', { walletStops: 'submit', namedLocks: true }, unnamedAfterReload],
  ['d. the lobby with 3 silent seats', { silent: SILENT }, lobby],
  ['d. a whole round with 3 silent seats', { silent: SILENT }, round],
  ['d. a wallet short of the stake, 3 silent seats', { silent: SILENT, balanceSats: 10 }, async (stage) => {
    await enter(stage);
    await depositWindow(stage.page, 'Not enough sats');
  }],
].filter(([name]) => !only || only.split(',').some((x) => name.startsWith(x)));
if (!FLOWS.length) { console.error(`no flow begins with "${only}"`); process.exit(2); }

const began = Date.now(), waiting = [...FLOWS], running = new Set(), reds = [];
const seconds = (from) => Number(((Date.now() - from) / 1000).toFixed(1));
const end = (code, words) => {
  const result = { result: { 0: 'green', 1: 'red', 124: 'stopped' }[code], flows: FLOWS.length, reds, running: code === 124 ? [...running] : [], seconds: seconds(began) };
  if (process.env.RESULT_FILE) writeFileSync(process.env.RESULT_FILE, `${JSON.stringify(result)}\n`);
  console.log(`${fault ? `fault #${fault} (${FAULTS[fault].was}): ` : ''}${words} in ${result.seconds} s`);
  process.exit(code);   // Playwright ends a browser that is still open
};
// Stopped from outside is neither green nor red: 124, as timeout(1) says it. Without this the flows would go on without their browser and all be red.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => end(124, `STOPPED by ${signal}, no result: ${running.size ? `it was in "${[...running].join('", "')}"` : 'the browser was starting'}; stopped`));
const browser = await openBrowser().catch((e) => end(124, `NO BROWSER, no result: ${e.message.split('\n')[0]}; stopped`));
const worker = async () => {
  for (let flow = waiting.shift(); flow; flow = waiting.shift()) {
    const [name, on, run] = flow, from = Date.now();
    let stage = null, why = null;
    running.add(name);
    try {
      stage = await setStage({ browser, width: PHONE, rounds: TWO_TABLES, slowdown, html: fault ? FAULTS[fault].plant : undefined, ...on });
      await stage.open();
      await run(stage);
      holds('errors in the console', stage.errors.length === 0, stage.errors);
    } catch (e) { why = e.message; reds.push({ flow: name, why: why.slice(0, 700) }); }
    if (stage) await stage.close();
    running.delete(name);
    console.log(`${why ? 'RED  ' : 'green'} ${seconds(from).toFixed(1).padStart(5)} s  ${name}${why ? `\n      ${why.slice(0, 700)}${stage ? `\n      the page's last words:\n        ${stage.said.slice(-12).join('\n        ')}` : ''}` : ''}`);
  }
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));
await browser.close();
end(reds.length ? 1 : 0, `${FLOWS.length - reds.length} of ${FLOWS.length} green`);
