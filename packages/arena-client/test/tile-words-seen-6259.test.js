// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259 (measured 12-23 on a 390x844 screen: the last tile's waiting words lay behind the foot bar and below the screen for 33 s): after a tap on any of the four tiles,
// with the list at its top and scrolled to its end, the words and a running bar are on the screen. Laid out by a real browser with the page's own styles and functions;
// Runs where PLAYWRIGHT_CORE names a playwright-core module: ci.yml's browser job gives it its own (kanban #7772). CHROMIUM: a path, or none for the one Playwright installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const STYLES = [...PAGE.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const CODE = PAGE.slice(PAGE.indexOf('    function tileOf(game) {'), PAGE.indexOf('\n', PAGE.indexOf('    function tileOf(game) {') + 200))
  + '\n' + PAGE.slice(PAGE.indexOf('    function tileState(game,'), PAGE.indexOf('    // THE GAME\'S SCRIPTS START WITH THE TAP'));
const NAMES = ['Tick Tock, Next Block', 'Orange Pill Run', 'Rock Paper Scissors', 'Bitcoin Up or Down'];
const tile = (n, i) => `<button class="tile game" data-game="g${i}"><div class="head"><div class="logo" style="width:96px;height:96px"></div><h3>${n}</h3></div><div>7 · 0 · 24</div><div>Leaderboard</div><div>100 sat</div></button>`;
const HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLES}</style></head><body class="arena-picking">
<div id="arena-wallet-bar" style="display:flex;position:fixed;top:0;left:0;right:0;height:40px;z-index:40">header</div>
<div id="arena-games" class="compact show"><div class="box"><h2>Choose an App</h2><div class="list">${NAMES.slice(0, 3).map(tile).join('')}</div><h2>Prediction markets</h2><div class="list">${tile(NAMES[3], 3)}</div></div></div>
<div id="arena-build" style="display:block;position:fixed;left:0;right:0;bottom:0;height:30px;z-index:9991">UI</div></body></html>`;

const NO_BROWSER = !process.env.PLAYWRIGHT_CORE && 'no browser here (PLAYWRIGHT_CORE is not set)';
const openBrowser = async () => (await import(process.env.PLAYWRIGHT_CORE)).chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const TILES = `${CODE}\nwindow.say = (i, words) => tileState({ id: 'g' + i, versions: [] }, { words, done: 2, of: 4, busy: true }); window.done = (i) => tileState({ id: 'g' + i, versions: [] }, {}); window.refused = (i, words) => tileState({ id: 'g' + i, versions: [] }, { words, bad: true });`;

test('#6259 the waiting words and a running bar are on the screen for every tile, at the list\'s top and at its end', { skip: NO_BROWSER }, async () => {
  const b = await openBrowser();
  try {
    const p = await b.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(HTML);
    await p.addScriptTag({ content: TILES });
    const seen = () => p.evaluate(() => {
      const under = document.getElementById('arena-build').getBoundingClientRect().top, over = document.getElementById('arena-wallet-bar').getBoundingClientRect().bottom;
      const whole = (e) => { const r = e && e.getClientRects().length ? e.getBoundingClientRect() : null; return !!r && r.top >= over && r.bottom <= under && r.height > 0; };
      const box = document.querySelector('.arena-tile-busy .arena-tile-steps'), line = document.getElementById('arena-wait-foot');
      return { onTile: whole(box) && whole(box.querySelector('.arena-tile-bar')), atFoot: whole(line) && whole(line.querySelector('.t')) ? line.firstChild.textContent : null, line: !!line };
    });
    const WORDS = 'Still looking for a game node of your round …';
    for (let i = 0; i < 4; i += 1) {
      for (const end of [false, true]) {
        await p.evaluate(([i, words, end]) => { const g = document.getElementById('arena-games'); g.scrollTop = end ? g.scrollHeight : 0; window.say(i, words); }, [i, WORDS, end]);
        await p.waitForTimeout(100);
        const s = await seen();
        assert.ok(s.onTile || s.atFoot === WORDS, `${NAMES[i]}, list ${end ? 'at its end' : 'at its top'}: nothing of the wait is on the screen`);
        assert.ok(!(s.onTile && s.line), `${NAMES[i]}: said twice`);
      }
      await p.evaluate((i) => window.done(i), i);
      await p.evaluate((i) => document.querySelectorAll('#arena-games button.tile')[i].classList.remove('arena-tile-busy'), i);
    }
    // scrolled away and back: the line follows without a new word from the page
    await p.evaluate(() => { document.getElementById('arena-games').scrollTop = 0; window.say(3, 'Getting the next round ready …'); });
    await p.waitForTimeout(100); const low = await seen(); assert.equal(low.atFoot, 'Getting the next round ready …');
    await p.evaluate(() => { const g = document.getElementById('arena-games'); g.scrollTop = g.scrollHeight; }); await p.waitForTimeout(200);
    const up = await seen(); assert.ok(up.onTile ? !up.line : up.atFoot !== null);
    // a tap in the middle of the line is the line's, not a tile's under it
    await p.evaluate(() => { document.getElementById('arena-games').scrollTop = 0; window.say(3, 'Getting the next round ready …'); });
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => { const r = document.getElementById('arena-wait-foot').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('#arena-wait-foot'); }), true, 'a tap on the line goes through to what lies under it');
    await p.mouse.click(195, await p.evaluate(() => { const r = document.getElementById('arena-wait-foot').getBoundingClientRect(); return r.top + r.height / 2; }));
    await p.waitForTimeout(200);
    // as far up as the list goes (the last tile cannot be scrolled wholly over the foot bar: the line stays with its words)
    const led = await seen(); assert.ok((await p.evaluate(() => document.getElementById('arena-games').scrollTop)) > 0, 'a tap on the line leads to its tile');
    assert.ok(led.onTile || led.atFoot === 'Getting the next round ready …', 'and its words are still on the screen');
    // words that end the wait are read too, without the running stripe
    await p.evaluate(() => { document.getElementById('arena-games').scrollTop = 0; window.say(3, 'Getting the next round ready …'); window.refused(3, 'No round opened. Tap to try again.'); });
    await p.waitForTimeout(100);
    const no = await p.evaluate(() => { const l = document.getElementById('arena-wait-foot'); return l && { words: l.firstChild.textContent, stripe: !!l.querySelector('.t').getClientRects().length }; });
    assert.deepEqual(no, { words: 'No round opened. Tap to try again.', stripe: false });
    // the list is taken away (a game that cannot be loaded): no line stays
    await p.evaluate(() => { window.say(3, 'Entering the round …'); document.querySelectorAll('#arena-games .list').forEach((x) => { x.textContent = ''; }); window.done(3); });
    assert.equal(await p.evaluate(() => !!document.getElementById('arena-wait-foot')), false);
  } finally { await b.close(); }
});

// the page's own code that puts the wait bar under each header, and the client's own loading screen
const BARS_AT = PAGE.indexOf("      const bars = ['arena-wallet-bar', 'arena-money']"), WAIT_BARS = PAGE.slice(BARS_AT, PAGE.indexOf("      let shown = ''", BARS_AT));
const LOADING = readFileSync(new URL('../src/game-prefetch.js', import.meta.url), 'utf8');

test('#6259 a light runs along the whole of every bar a player waits on, also while its share stands still', { skip: NO_BROWSER }, async () => {
  const b = await openBrowser();
  try {
    const p = await b.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(HTML.replace('<div id="arena-games"', '<div id="arena-money" style="display:block;position:fixed;top:60px;left:0;right:0;height:40px;z-index:40">money</div><div id="arena-games"'));
    await p.addScriptTag({ content: `${TILES}\n${WAIT_BARS}\nfor (const { el, words } of bars) { el.hidden = false; words.textContent = 'Opening …'; } say(0, 'Entering the round …');` });
    /** Where the light is brightest, as a part of the bar's width, at 30, 50 and 70 % of its way: the bar's own pixels against those with the light still outside.
     * null: no light there, or one that also falls on what lies 4 px over or under the bar. */
    const lightOn = async (bar) => {
      const went = await p.evaluate((bar) => {
        const el = document.querySelector(bar), all = el.getAnimations({ subtree: true });
        window.light = all.find((a) => a.effect.target === el && a.effect.pseudoElement === '::after');
        const runs = !!window.light && window.light.playState === 'running' && window.light.effect.getComputedTiming().endTime === Infinity;
        for (const a of all) a.pause();
        return runs;
      }, bar);
      if (!went) return null;
      const shots = [], box = await p.locator(bar).boundingBox(), clip = { x: box.x, y: box.y - 4, width: box.width, height: box.height + 8 };
      for (const part of [0, 0.3, 0.5, 0.7]) {
        await p.evaluate((part) => { window.light.currentTime = part * window.light.effect.getComputedTiming().duration; }, part);
        shots.push((await p.screenshot({ clip })).toString('base64'));
      }
      return p.evaluate(async (shots) => {
        const [dark, ...lit] = await Promise.all(shots.map(async (s) => {
          const img = new Image(); img.src = `data:image/png;base64,${s}`; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
          return [Math.floor(img.height / 2), 1, img.height - 2].map((y) => { const row = g.getImageData(0, y, img.width, 1).data; return Array.from({ length: img.width }, (_, x) => row[4 * x] + row[4 * x + 1] + row[4 * x + 2]); });
        }));
        return lit.map((rows) => {
          const [on, over, under] = rows.map((row, i) => row.map((v, x) => v - dark[i][x])), most = Math.max(...on);
          return most > 30 && Math.max(...over, ...under) <= 30 ? on.indexOf(most) / on.length : null;
        });
      }, shots);
    };
    const seen = {};
    for (const [name, bar] of [['the tile', '#arena-games .arena-tile-bar'], ['the wallet header', '#arena-wallet-bar .arena-wait .t'], ['the money header', '#arena-money .arena-wait .t'], ['the loading screen', '#arena-load .arena-load-bar']]) {
      if (name === 'the loading screen') {
        await p.addScriptTag({ type: 'module', content: `${LOADING}\nloadScreen({ name: 'A game', waiting: () => null, there() {}, back() {} }).tell({ words: 'Entering the round …', busy: true, done: 0 });` });
        await p.waitForSelector(bar);
      }
      const at = await lightOn(bar);
      seen[name] = !!at && [0.1, 0.5, 0.9].every((want, i) => at[i] !== null && Math.abs(at[i] - want) < 0.15) ? 'runs' : `no light: ${JSON.stringify(at)}`;
    }
    assert.deepEqual(seen, { 'the tile': 'runs', 'the wallet header': 'runs', 'the money header': 'runs', 'the loading screen': 'runs' });
  } finally { await b.close(); }
});
