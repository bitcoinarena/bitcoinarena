// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WAR_TACTICS.md §0 row O4: "the client draws HIGH, LOW and OPEN at the core's points in the holder's colour,
// within 1 tick of the core's words (client test)".
//
// This asks the PAGE, not a stand-in for it: it reads the three markers out of the core the page is running - the
// same `chartView` words the HUD is handed - and then asks the page what it has drawn. A reader that only checked
// that the words exist would be measuring the core twice and the client not at all.
//
// The page is the Daily on the owner's macOS (HARD 2026-09-18 19:05: live Chrome runs there, CDP 9341/9342 forwarded
// by monitoring/arena_mac_playtest.sh).
//
// 2.0 PAGE NEEDS A SIGN-IN (#5123). The 2.0 testnet page sends a browser that is not signed in to the sign-in page
// (login.html), which starts no core, so a fresh or headless Chrome - and every CI run - can never reach the markers.
// Signing in from a test would write to the live seats, so the test does not do it. It now SKIPS, with the reason
// named in the report, when no Chrome is reachable or the page lands on the sign-in page; it never passes there.
// Set ARENA_O4_REQUIRED=1 on the play-test host (a Chrome that is already signed in) to turn both cases back into the
// red O4 row they were: then a skip cannot stand in for an answer. With a core up, every check below is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

// THE TEST HOST, NOT THE LAPTOP (HARD, 2026-09-20 15:12: "Live Chrome
// playtests run on the test host only. Do not use the test host."). This defaulted
// to 9341, the test host's forwarded port from the 2026-09-18 HARD that ruling
// replaced, so the suite answered "no page on CDP 9341" on the machine the
// playtests actually run on. The the test host's two playtest Chromes are 9351 and
// 9352; ARENA_CDP_PORT still overrides. Measured against 9351 with the Daily
// open: 1 pass, 18.2 s.
const PORT = Number(process.env.ARENA_CDP_PORT || 9351);
// THE GAME IS NAMED IN THE LINK (#3071): the bare root opens on the app chooser and the wallet, and starts no core until a game
// is picked, so the test waited 60 s for a core that was never asked for. ?game=nextblock opens the Daily's game as before.
const PAGE = process.env.ARENA_PAGE || 'https://testnet.bitcoinarena.io/?game=nextblock';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const REQUIRED = process.env.ARENA_O4_REQUIRED === '1';

/** The few CDP calls this needs, against a browser somebody else is running. */
async function page() {
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => null);
  const target = list && list.find((x) => x.type === 'page' && x.url.startsWith('http'));
  if (!target) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  await new Promise((r) => ws.on('open', r));
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled')
      logs.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  });
  const send = (method, params = {}) => new Promise((r) => {
    const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression) => {
    const r = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
                                  wait(20000).then(() => null)]);
    return r ? r.result?.result?.value : 'TIMED OUT';
  };
  return { send, evaluate, logs, close: () => { try { ws.close(); } catch { /* already gone */ } } };
}

// The core's own three markers, read from the page's core through the same call the HUD's words come from:
// chart.js `chartView` writes, per objective, its kind, its point on the chart (t, price), its holder and whether it
// is on screen. CH_OBJ 28, five words each; HOLDER_NONE is 2.
const MARKERS = `(function () {
  var m = window.unityInstance && window.unityInstance.Module;
  var b = m && (m.arenaCore || m.blwp);   // Module.blwp is Module.arenaCore since the Unity-facing rename (kanban #524)
  if (!b || !b.st || !b.core || typeof b.core.chartView !== 'function') return null;
  var out = new Int32Array(4096);
  b.core.chartView(b.st, 0, out);
  var got = [];
  for (var o = 0; o < 3; o++) {
    var at = 28 + o * 5;
    got.push({ kind: out[at], t: out[at + 1], price: out[at + 2], holder: out[at + 3], onScreen: out[at + 4] });
  }
  return JSON.stringify(got);
})()`;

// What the page says it has drawn. ChartHud prints one line a second naming every box it drew - the price, the gate,
// YOU, the ghosts' labels, HIGH / LOW - so a marker that is drawn appears there by name.
const DRAWN = `(function () {
  var said = (window.__blwpChartLines || []).slice(-1)[0] || '';
  return said;
})()`;

const WATCH = `(function () {
  if (window.__blwpChartLines) return 'already watching';
  window.__blwpChartLines = [];
  var was = console.log;
  console.log = function () {
    try {
      var s = Array.prototype.join.call(arguments, ' ');
      if (s.indexOf('[chart]') === 0) window.__blwpChartLines.push(s);
    } catch (e) { /* a log is not worth throwing over */ }
    return was.apply(this, arguments);
  };
  return 'watching';
})()`;

test('the page draws the core\'s three objective markers', { timeout: 110000 }, async (t) => {
  const p = await page();
  if (!p && !REQUIRED) return t.skip(`no Chrome on CDP ${PORT} with a page open (#5123; ARENA_O4_REQUIRED=1 makes this a failure)`);
  // ANY CHROME WITH A PAGE OPEN WILL DO (#3071): off the test host, a headless one answers too (17.9 s on a Linux laptop, software GL):
  //   chromium --headless=new --remote-debugging-port=9351 --user-data-dir=$(mktemp -d) --enable-unsafe-swiftshader --use-angle=swiftshader https://testnet.bitcoinarena.io/
  assert.ok(p, `no page on CDP ${PORT}: start it with monitoring/arena_mac_playtest.sh start && ... tunnel, or a headless Chrome `
    + `(chromium --headless=new --remote-debugging-port=${PORT} --user-data-dir=$(mktemp -d) --enable-unsafe-swiftshader --use-angle=swiftshader ${PAGE})`);
  try {
    await p.send('Page.navigate', { url: PAGE });
    await wait(9000);
    // THE 2.0 SIGN-IN PAGE (#5123): a browser that is not signed in is sent to login.html, which never starts a core.
    const at0 = String(await p.evaluate('location.href'));
    if (/\/login\.html(?:[?#]|$)/.test(at0)) {
      assert.ok(!REQUIRED, `the page sent this browser to the sign-in page (${at0.split('?')[0]}): sign this Chrome in first`);
      return t.skip(`the page needs a sign-in (${at0.split('?')[0]}); this Chrome is not signed in (#5123)`);
    }
    let up = false;
    for (let i = 0; i < 30 && !up; i++) {
      up = await p.evaluate('!!(window.unityInstance && window.unityInstance.Module && (window.unityInstance.Module.arenaCore || window.unityInstance.Module.blwp))') === true;
      if (!up) await wait(2000);
    }
    assert.ok(up, 'the page never brought its core up');
    await p.evaluate(WATCH);

    // INTO THE WORLD FIRST. The HUD draws no chart on the lobby, so a run that reads the line there measures the
    // splash screen: the first pass of this test did exactly that and reported "no chart line to read". SPECTATE is
    // pressed at the rectangle the splash publishes for it (window.ARENA_UNITY_LOBBY), and the chart is on in
    // spectate by 2026-09-17 16:38 ruling.
    for (let i = 0; i < 40; i++) {
      if (await p.evaluate('!!window.ARENA_UNITY_LOBBY') === true) break;
      await wait(2000);
    }
    const view = await p.evaluate('JSON.stringify(window.ARENA_UNITY_LOBBY || null)');
    assert.ok(view && view !== 'null', 'the splash published no rectangles, so SPECTATE cannot be pressed');
    const splash = JSON.parse(view);
    // THE SPLASH'S RECTANGLES ARE IN ITS LAYOUT UNITS, NOT THE CANVAS'S PIXELS (measured on the test host's Retina
    // screen: screen [1280, 713] laid out over a 2560-pixel canvas 1280 CSS px wide). Scaled by css / canvas pixels (0.5) the
    // press landed at 441, 307 instead of SPECTATE's 883, 615, the lobby stayed up, the HUD drew no chart - and this test
    // read "no chart line". The page reads them the same way (index.html paintMoney: canvas css / u.screen).
    const geom = JSON.parse(await p.evaluate(`(function(){var c=document.querySelector('canvas');var r=c.getBoundingClientRect();
      return JSON.stringify({k:r.width/${splash.screen[0]},left:r.left,top:r.top});})()`));
    const at = { x: geom.left + (splash.spectate[0] + splash.spectate[2] / 2) * geom.k,
                 y: geom.top + (splash.spectate[1] + splash.spectate[3] / 2) * geom.k };
    for (const type of ['mousePressed', 'mouseReleased'])
      await p.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1, buttons: 1 });
    await wait(6000);

    // WHAT THE CORE SAYS IS ON THE CHART AND WHAT THE HUD SAYS IT DREW, read together, three times at most: the HUD prints
    // its line every 2 s and the core re-reads its objectives on the 5 s sample tick, so a pair read across a sample may
    // differ once.
    const NAMES = ['HIGH', 'LOW', 'OPEN'];
    const field = (line, key) => { const m = new RegExp(`(?:^| )${key}=([^ ]*)`).exec(line); return m ? m[1] : null; };
    let raw = null, line = '', want = [], drawn = [], boxes = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      raw = await p.evaluate(MARKERS);
      assert.ok(raw && raw !== 'TIMED OUT', 'the page core did not answer for its chart view');
      const markers = JSON.parse(raw);
      assert.equal(markers.length, 3, 'the core publishes three objectives');
      // §4.11: one label per candle on screen - two objectives on one candle are one marker, HIGH/LOW
      const byT = new Map();
      for (const m of markers) if (m.onScreen !== 0) byT.set(m.t, [...(byT.get(m.t) || []), NAMES[m.kind] || '?']);
      want = [...byT.values()].map((n) => n.join('/')).sort();
      await wait(2500);
      line = String(await p.evaluate(DRAWN));
      assert.ok(line.includes('[chart]'), 'the HUD printed no chart line to read');
      drawn = (field(line, 'objNames') || '').split('+').filter(Boolean).sort();
      boxes = (field(line, 'objBox') || '').split('|').filter(Boolean);
      if (JSON.stringify(drawn) === JSON.stringify(want) && boxes.length === want.length) break;
    }
    assert.ok(want.length > 0, `the core put no objective on screen this tick: ${raw}`);
    assert.deepEqual(drawn, want, `the HUD drew ${drawn.join(' + ') || 'nothing'}, the core's objectives on screen are ${want.join(' + ')} `
      + `(core words ${raw}; HUD line "${line.slice(0, 200)}")`);
    assert.equal(boxes.length, want.length, `the HUD placed ${boxes.length} objective box(es) for ${want.length} marker(s): objBox=${field(line, 'objBox')}`);
  } finally {
    p.close();
  }
});
