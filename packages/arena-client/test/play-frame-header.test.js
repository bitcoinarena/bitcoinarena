// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEADER OF 1.9 OVER A FRAMED GAME (the owner 2026-12-22: "All games should have the header like in 1.9 again, look how it was before"): Rock Paper
// Scissors and Up or Down run in a frame of the lobby's tab, and the frame covered the lobby's bar. The page's own play frame, wallet bar, styles and markup:
// in a small document for what the arrow does, and in a real browser (where one is installed) for what is seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { frameBackOf } from '../src/handoff.js';

const SRC = new URL('../../../src/arena-ui/', import.meta.url);
const PAGE = readFileSync(process.env.PAGE_HTML || new URL('index.html', SRC), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, a); const j = PAGE.indexOf(b, i); assert.ok(j > i, b); return PAGE.slice(i, j); };
const FRAME = () => cut('      const playFrame = (url, hoster, h, at', '      const frameOn = async');
const R = 'aa'.repeat(32), NODE = 'cd'.repeat(32), HOSTER = 'https://node.example';
const HANDOFF = { round: R, game: '11'.repeat(32), hoster: NODE };

// ---- what the arrow and the bar's links do
function node({ rec = { stake: 100, entry: null }, made = null, going = null, picks = null, open = false, day = false, handoff = HANDOFF } = {}) {
  const got = { cards: [], closed: 0, left: [], returned: [], replaced: [], overlaysClosed: 0 };
  const classes = new Set(), arrow = { onclick: 'was' }, barOn = [];
  const bar = { addEventListener: (k, f) => barOn.push(f), removeEventListener: (k, f) => barOn.splice(barOn.indexOf(f), 1) };
  got.loads = []; got.focused = 0;
  got.win = {};
  const el = () => ({ contentWindow: got.win, style: {}, setAttribute() {}, addEventListener(k, f) { if (k === 'load') got.loads.push(f); }, focus() { got.focused += 1; }, remove() { got.removed = true; }, appendChild() {} });
  const document = { getElementById: (id) => ({ 'arena-wallet-bar': bar, 'arena-wb-back': arrow })[id] || null, createElement: el, body: el(),
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } } };
  let isOpen = open;
  const window = { addEventListener(k, f) { if (k === 'message') got.message = f; }, removeEventListener() {}, ARENA_GAMES_FULL: [{ id: HANDOFF.game, manifest: { day } }], ARENA_STAKE_MADE: made ? { [R]: made } : undefined, ARENA_ORDERS_GOING: going ? new Set(going) : undefined,
    sessionStorage: { getItem: (k) => (k === 'arena.market.picks' && picks ? JSON.stringify(picks) : null) }, ARENA_HOSTED_LEFT: (r) => got.left.push(r),
    ARENA_OVERLAYS: { settings: { open: () => isOpen, close: () => { isOpen = false; got.overlaysClosed += 1; } } } };
  const C = { frameSizeOf: () => null, frameUpOf: () => null, frameSaysUp: () => false, frameWatch: () => ({ end() {}, said() {}, loaded() {} }), frameBackOf,
    handoffRecordOf: () => rec && { game: handoff.game, ...rec }, dayGameOf: (m) => m.day === true };
  const card = (title, lines, buttons) => got.cards.push({ title, words: lines.map((l) => l.text || l).join(' '), buttons });
  const playFrame = new Function('window', 'document', 'C', 'close', 'confirmPage', 'returned', 'location', 'history', 'frameScrollsOf', 'gameOfHandoff', 'card', 'store', FRAME() + '\nreturn playFrame;')(
    window, document, C, () => { got.closed += 1; }, () => {}, async (r) => { got.returned.push(r); }, { origin: 'https://s', pathname: '/site/' },
    { replaceState: (a, b, url) => got.replaced.push(url) }, () => false, () => null, card, () => null);
  playFrame(HOSTER + '/play', HOSTER, handoff);
  const press = (id) => got.cards.at(-1).buttons.find((b) => b.id === id).onclick();
  const link = ({ mine = false } = {}) => {
    const ev = { prevented: false, stopped: false, preventDefault() { ev.prevented = true; }, stopPropagation() { ev.stopped = true; } };
    const a = { click: () => { got.followed = (got.followed || 0) + 1; for (const f of [...barOn]) f({ target: { closest: () => a }, preventDefault() { got.blocked = true; }, stopPropagation() {} }); } };
    ev.target = { closest: (q) => (mine && q.includes(':not(.arena-nav-mine)') ? null : a) };
    for (const f of barOn) f(ev);
    return ev;
  };
  const gone = () => !classes.has('arena-playing') && window.ARENA_PLAY_FRAME_END === null;
  // the game's own way back, sent from `origin`
  const says = (origin, win) => got.message({ source: win, origin, data: { type: 'arena-hosted-back', v: 1, round: R, url: 'https://s/site/?returned=' + R } });
  return { got, classes, arrow, barOn, window, press, link, gone, says };
}
const leftAsTheGameDoes = (p) => {
  assert.ok(p.gone(), 'the frame is gone'); assert.deepEqual(p.got.left, [R]); assert.deepEqual(p.got.returned, [R]);
  assert.deepEqual(p.got.replaced, ['/site/?returned=' + R + '&via=' + NODE], 'the address of the game\'s own way back');
  assert.equal(p.arrow.onclick, 'was', 'the arrow is what it was'); assert.equal(p.barOn.length, 0, 'the bar\'s links are free');
};

test('the arrow with no stake out leaves at once, the way the game\'s own way back does', () => {
  for (const o of [{}, { rec: { stake: 0, entry: 'ee'.repeat(32) } }, { rec: null }, { rec: { stake: 100, entry: null }, made: { maybe: false } }, { picks: [{ order: {}, roundIdHex: 'bb'.repeat(32) }] }]) {
    const p = node(o); assert.equal(typeof p.arrow.onclick, 'function', 'the arrow is the frame\'s'); p.arrow.onclick();
    assert.equal(p.got.cards.length, 0, 'no question: ' + JSON.stringify(o)); leftAsTheGameDoes(p);
  }
});

test('the arrow with a stake out asks first: stay keeps the game, leave ends it', () => {
  for (const o of [{ rec: { stake: 100, entry: 'ee'.repeat(32) } }, { made: { maybe: true } }, { rec: null, going: [{ round: R }] }, { rec: null, picks: [{ order: {}, roundIdHex: R }] }]) {
    const p = node(o); p.arrow.onclick();
    assert.equal(p.got.cards.length, 1, 'asked: ' + JSON.stringify(o)); assert.equal(p.got.cards[0].title, 'Leave the game?'); assert.match(p.got.cards[0].words, /stake in this round/);
    assert.ok(p.classes.has('arena-playing') && !p.got.returned.length, 'nothing happens before the answer');
    const closed = p.got.closed; p.press('arena-leave-stay'); assert.equal(p.got.closed, closed + 1, 'the question is closed'); assert.ok(p.classes.has('arena-playing'));
    p.arrow.onclick(); p.press('arena-leave-go'); leftAsTheGameDoes(p);
  }
});

test('a notice with something to press stays when the arrow leaves the game: it is what the player goes on with then (kanban #7940)', () => {
  const p = node({ open: true }); p.window.ARENA_OVERLAYS.settings.keeps = () => true; p.arrow.onclick(); assert.equal(p.got.overlaysClosed, 0); leftAsTheGameDoes(p);
});
test('the arrow closes what is open over the game first', () => {
  const p = node({ open: true }); p.arrow.onclick(); assert.equal(p.got.overlaysClosed, 1); leftAsTheGameDoes(p);
});

test('a link of the bar or its menu asks while a stake is out, and only then', () => {
  const free = node(); assert.equal(free.link().prevented, false); assert.equal(free.got.cards.length, 0);
  const p = node({ rec: { stake: 100, entry: 'ee'.repeat(32) } });
  assert.equal(p.link({ mine: true }).prevented, false, 'My Feedback opens over the game');
  const ev = p.link(); assert.ok(ev.prevented && ev.stopped); assert.match(p.got.cards.at(-1).words, /can lose it/);
  p.press('arena-leave-go'); assert.equal(p.got.followed, 1); assert.equal(p.got.blocked, undefined, 'the yes is not asked again');
  assert.ok(p.link().prevented, 'the next tap is asked again');
});

// ---- Orange Pill Run in the frame (from version 4): a day game, no stake, the entry made on the lobby
const ENTRY = 'ee'.repeat(32);
test('a day game: the entry counts without a stake - the arrow and the bar\'s links ask, in words of the run', () => {
  const p = node({ day: true, rec: { stake: 0, entry: ENTRY } }); p.arrow.onclick();
  assert.match(p.got.cards[0].words, /run stops here.*attempt stays used/i); assert.doesNotMatch(p.got.cards[0].words, /stake/);
  p.press('arena-leave-stay'); assert.equal(p.got.focused, 1, 'the keys go back to the game');
  assert.ok(p.link().prevented); assert.match(p.got.cards.at(-1).words, /attempt stays used/);
  p.arrow.onclick(); p.press('arena-leave-go'); assert.ok(p.gone());
  const none = node({ day: true, rec: { stake: 0, entry: null } }); none.arrow.onclick(); assert.equal(none.got.cards.length, 0); assert.ok(none.gone());
});

test('a day game takes the keys when it has loaded; another framed game is left as it was', () => {
  const p = node({ day: true }); p.got.loads.forEach((f) => f()); assert.equal(p.got.focused, 1);
  const q = node(); q.got.loads.forEach((f) => f()); assert.equal(q.got.focused, 0);
});

test('the game\'s own way back: from its hoster; for a day game, which moves itself when its node dies, from any node of its round', () => {
  const other = 'https://next.example', handoff = { ...HANDOFF, committee: [{ node: NODE, endpoint: HOSTER }, { node: 'ab'.repeat(32), endpoint: 'wss://next.example' }] };
  for (const [day, origin, ends] of [[true, HOSTER, true], [true, other, true], [true, 'https://evil.example', false], [false, HOSTER, true], [false, other, false]]) {
    const p = node({ day, handoff }); p.says(origin, p.got.win);
    assert.equal(p.gone(), ends, `${day ? 'a day game' : 'another game'} from ${origin}`);
  }
});

test('the bar is painted over a framed game, whatever screen lies under it, and the browser\'s back stays as it was', () => {
  assert.match(cut('    function paintWalletBar() {', 'const bal = '), /window\.ARENA_PLAY_FRAME_END\)\) return;/);
  assert.match(PAGE, /if \(gameOpen\(\) && !window\.ARENA_PLAY_FRAME_END\) \{ const b = document\.getElementById\('arena-wb-back'\)/);
});

// ---- what is seen: the page's own styles and header markup, its play frame and its cards, in a browser. Only when PLAYWRIGHT_CORE names one: a unit run starts no browser
const chromium = process.env.PLAYWRIGHT_CORE ? await import(process.env.PLAYWRIGHT_CORE).then((m) => m.chromium || m.default.chromium) : null;
const SHOTS = process.env.HEADER_SHOTS || '';

function harness() {
  const styles = [...PAGE.slice(0, PAGE.indexOf('\n</head>')).matchAll(/^ *<style>[\s\S]*?<\/style>/gm)].map((m) => m[0]).join('\n')
    + cut('  <style id="arena-hosted-style">', '  <script id="arena-hosted-script">');
  const header = cut('  <div id="arena-join-status"', '  <div id="arena-wallet">');
  const games = cut('  <div id="arena-games"', '\n  <div id="boot"');
  const game = (tall) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#152238;color:#e6edf3;font:15px system-ui;display:flex;flex-direction:column;min-height:100vh;${tall ? 'height:1340px' : 'height:100vh'}">`
    + `<h2 style="margin:8px 12px">${tall ? 'Bitcoin Up or Down' : 'Rock Paper Scissors'}</h2><button style="margin:0 12px;align-self:flex-start">Back to the lobby</button><div style="flex:1"></div><div style="display:flex;gap:8px;padding:12px">`
    + ['Rock', 'Paper', 'Scissors'].map((t) => `<button style="flex:1;padding:16px">${t}</button>`).join('') + '</div>';
  const run = `(function () {
    window.ARENA_BROWSER_STORE = () => localStorage;
    var TALL = false; window.REC = { stake: 100, entry: null };
    var C = { frameSizeOf: () => null, frameUpOf: () => null, frameSaysUp: () => false, frameWatch: () => ({ end() {}, said() {}, loaded() {} }), frameBackOf: () => null,
      handoffRecordOf: () => window.REC };
    var confirmPage = () => {}, returned = async () => {}, frameScrollsOf = () => TALL, gameOfHandoff = () => null, store = () => null;
    ${cut('      const sheet = () => {', '      // THE NOTICE (§25B.1')}
    ${FRAME()}
    window.ARENA_WALLET_BALANCE = { sats: 2900, pending: 180, arriving: 0, merging: 0, parts: [] };
    window.ArenaText = { say: (e, t) => { if (e) e.textContent = t; } };
    function paintHeaderBalance() {}
    ${cut('    function walletStepLine() {', '\n    {\n      let sayTimer')}
    ${cut("      const gear = document.getElementById('arena-wb-gear');", '\n      setInterval(paintWalletBar')}
    document.body.classList.add('arena-picking', 'arena-game-chosen');
    document.getElementById('arena-games').classList.add('show');
    paintWalletBar();
    window.PLAY = (tall) => { TALL = tall; playFrame(location.origin + (tall ? '/tall' : '/game'), location.origin, { round: '${R}', game: 'g', hoster: '${NODE}' }); paintWalletBar(); };
    window.CARD = card;
  })();`;
  return { html: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${styles}</head><body>${header}\n${games}\n<script>${run.replace(/<\/script/g, '<\\/script')}</script></body></html>`, game };
}

/** What lies on top at an element's middle: true when it is that element or inside it. */
const onTop = (sel) => { const e = document.querySelector(sel); const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!at && (at === e || e.contains(at)); };
const BAR = ['#arena-wb-back', '#arena-wallet-bar .wb-bal', '#arena-wb-deposit', '#arena-wb-withdraw', '#arena-wb-season', '#arena-wb-gear', '#arena-wb-nav-go'];
/** The bar's shape: each shown child's box. */
const shape = () => [...document.querySelectorAll('#arena-wallet-bar > *')].map((e) => { const r = e.getBoundingClientRect(); return [e.id || e.className, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }).filter((x) => x[3] > 0);

test('in a browser: the bar over the game, working, the frame under it, and the lobby as before', { skip: chromium ? false : 'set PLAYWRIGHT_CORE to see it in a browser', timeout: 90000 }, async (t) => {
  const { html, game } = harness();
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  t.after(() => b.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [[390, 800], [800, 390], [1280, 800]]) {
    const p = await b.newPage({ viewport: { width: w, height: h } });
    const errors = []; p.on('pageerror', (e) => errors.push(e.message));
    await p.route('http://arena.test/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/site/') return route.fulfill({ contentType: 'text/html', body: html });
      if (path === '/game' || path === '/tall') return route.fulfill({ contentType: 'text/html', body: game(path === '/tall') });
      let body = null; try { body = readFileSync(new URL(path.split('/').pop(), SRC)); } catch { return route.fulfill({ status: 404, body: '' }); }
      return route.fulfill({ body, contentType: /webp$/.test(path) ? 'image/webp' : /svg$/.test(path) ? 'image/svg+xml' : 'application/octet-stream' });
    });
    await p.goto('http://arena.test/site/');
    assert.deepEqual(errors, []);
    const at = `${w}x${h}`, seen = (sel) => p.evaluate(onTop, sel);
    const before = await p.evaluate(shape);
    for (const tall of [false, true]) {
      await p.evaluate((x) => window.PLAY(x), tall);
      await p.frameLocator('#arena-play-frame').locator('h2').waitFor({ timeout: 10000 });
      const name = tall ? 'updown' : 'rps';
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}-${at}.png` });
      const box = await p.evaluate(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right, height: x.height }; };
        return { bar: r('#arena-wallet-bar'), frame: r('#arena-play-frame'), wrap: r('#arena-play-wrap') }; });
      assert.equal(box.bar.top, 0, at); assert.equal(box.bar.height, 41, at); assert.equal(box.bar.right, w, at);
      for (const sel of BAR) {
        assert.ok(await seen(sel), `${at} ${name}: ${sel} is in front`);
        const r = await p.locator(sel).boundingBox(); assert.ok(r.x >= 0 && r.x + r.width <= w && r.y >= 0 && r.y + r.height <= 41, `${at} ${name}: ${sel} inside the bar ${JSON.stringify(r)}`);
      }
      const boxes = await p.evaluate(shape);
      for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i][1] >= boxes[i - 1][1] + boxes[i - 1][3] || boxes[i][0] === 'arena-wb-why', `${at}: ${boxes[i - 1][0]} and ${boxes[i][0]} do not overlap ${JSON.stringify(boxes)}`);
      assert.match(await p.locator('#arena-wallet-bar .wb-bal').innerText(), /2,900 sat[\s\S]*180 pending/);
      const outer = tall ? box.wrap : box.frame;
      assert.equal(outer.top, 41, at); assert.equal(outer.bottom, h, `${at} ${name}: the frame takes the height that is left`);
      if (tall) {
        assert.ok(box.frame.height >= (w >= 1040 ? 915 : 1340) && box.frame.top === 41, `${at}: the market's frame is taller than the screen`);
        assert.equal(await p.evaluate(() => { const e = document.getElementById('arena-play-wrap'); e.scrollTop = 100; return e.scrollTop; }), 100, 'its scrolling goes on working');
        assert.ok(await seen('#arena-wb-back'), 'the bar stays while it scrolls');
      } else assert.equal(box.frame.height, h - 41, at);
      // the menu
      await p.click('#arena-wb-nav-go');
      assert.ok(await seen('#arena-wb-nav-menu a[href="/proposals/"]'), `${at}: the menu opens above the frame`);
      if (SHOTS && !tall) await p.screenshot({ path: `${SHOTS}/menu-${at}.png` });
      await p.click('#arena-wb-nav-go');
      // the gear
      await p.click('#arena-wb-gear');
      assert.ok(await seen('#arena-settings-close'), `${at}: Settings lies above the frame, its Close under the bar`);
      assert.ok(await seen('#arena-wb-back'), `${at}: the bar over Settings`);
      if (SHOTS && !tall) await p.screenshot({ path: `${SHOTS}/settings-${at}.png` });
      await p.evaluate(() => { document.getElementById('arena-settings').style.display = 'none'; });
      // the other layers the bar opens
      for (const [sel, on, off] of [['#arena-withdraw h3', "document.getElementById('arena-withdraw').classList.add('show')", "document.getElementById('arena-withdraw').classList.remove('show')"],
        ['#arena-wallet-modal h3', "document.getElementById('arena-wallet-modal').style.display=''", "document.getElementById('arena-wallet-modal').style.display='none'"]]) {
        await p.evaluate(on); assert.ok(await seen(sel), `${at}: ${sel} above the frame`);
        if (sel.includes('wallet')) assert.equal(await seen('#arena-wb-back'), false, 'the Wallet is closed by its × only');
        await p.evaluate(off);
      }
      // the game's own question stays above the bar
      await p.evaluate(() => window.CARD('Confirm', [], [{ label: 'Confirm', id: 'arena-confirm-yes', go: true }]));
      assert.ok(await seen('#arena-confirm-yes'), `${at}: the confirmation on top`);
      assert.equal(await seen('#arena-wb-back'), false, `${at}: and over the bar`);
      await p.evaluate(() => window.ARENA_HOSTED_CLOSE());
      // the arrow: with a stake out it asks, without it leaves
      await p.evaluate(() => { window.REC = { stake: 100, entry: 'ee' }; });
      await p.click('#arena-wb-back');
      assert.ok(await seen('#arena-leave-stay'), `${at}: the question`);
      if (SHOTS && !tall) await p.screenshot({ path: `${SHOTS}/leave-${at}.png` });
      await p.click('#arena-leave-stay');
      assert.equal(await p.locator('#arena-play-frame').count(), 1, 'stayed');
      if (tall) { await p.click('#arena-wb-back'); await p.click('#arena-leave-go'); } else { await p.evaluate(() => { window.REC = { stake: 100, entry: null }; }); await p.click('#arena-wb-back'); }
      assert.equal(await p.locator('#arena-play-frame').count(), 0, `${at}: left`);
      assert.equal(await p.locator('#arena-wb-back').isVisible(), false, 'no arrow on the lobby');
      assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('arena-wallet-bar')).zIndex), '38', 'the lobby\'s bar as before');
      await p.evaluate(() => { history.replaceState(null, '', '/site/'); });
      assert.deepEqual(await p.evaluate(shape), before, `${at}: the lobby as before`);
    }
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/lobby-after-${at}.png` });
    assert.deepEqual(errors, []);
    await p.close();
  }
});
