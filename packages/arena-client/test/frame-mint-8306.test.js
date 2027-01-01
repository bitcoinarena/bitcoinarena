// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5411 (measured on the protocol 42 devnet, merge-42-into-199 4c20cadc3f, Chrome on a test machine, 2026-12-18): with the pocket on by
// default on testnet (#5152), the login page hands over { pocket: 1, walletSealed, ... } and NO seed (#5086, spec 16263 cond. 1). The node's
// registrar (verify-sw.html) still required a seed before anything else and stopped every sign-in at "Stopped: the login page handed nothing
// usable" - its pocket branch (#4895 part 4) was never reached. A pocket hand-over must reach the lobby with a session seed of its own.
import * as BIP39 from '../src/bip39.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { markSeedRecover, seedRecovers } from '../src/page-lock.js';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(HTML)[1];

import { startPocketLobby } from '../src/pocket-lobby.js';
import { stagePocketSeed, stagePocketPrint, STAGE_POCKET_KEY } from '../src/stage-pocket-seed.js';
import { ecashIsFor } from '../src/ecash-transfer.js';
import * as JOIN from '../src/join.js';
import * as PAGE_LOCK from '../src/page-lock.js';
const SELF = 'ab'.repeat(32), OTHER_HEX = '77'.repeat(32);
// ---- WHO SENT THE PLAYER (kanban #6288): since kanban #6937 a hand-over or a log out is taken from the login page only; nobody is asked to confirm another sender ----
const OTHER = 'https://other.example', NODE = 'https://seat6.testnet.example.org', HELD = '11'.repeat(32), GIVEN = '66'.repeat(32);
const store = (o) => { const m = new Map(Object.entries(o)); return { m, setItem: (k, v) => m.set(k, String(v)), getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) }; };
const signedIn = () => ({ session: store({ 'arena.player.seed': HELD, 'arena.player.seed.from': 'pocket' }),
  local: store({ 'arena.wallet.frame': `${LOGIN}/wallet.html`, 'arena.wallet.login': `${LOGIN}/login.html`, 'arena.login.back': `${LOGIN}/login.html`, 'arena.nwc': 'nostr+walletconnect://kept' }) });
// runs the page's own script and waits for how it ends: the lobby opened, or the way to the login page shown (both are the script's last act)
async function open(hash, { referrer = '', node = NODE, framed = false, search = searchOf(hash), parents, onTop = true, kept = signedIn(), said = [], script = SCRIPT } = {}) {
  const replaced = [], wiped = []; let asked = 0, cleared = 0;
  const el = { textContent: '', className: '', style: {}, kids: [], appendChild(c) { this.kids.push(c); } };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { asked++; setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 52, selfHash: m.selfHash }), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {}; win.parent = framed ? { postMessage: (m, to) => said.push([m, to, kept.local.getItem('arena.seeds')]) } : win; win.top = !framed ? win : onTop ? win.parent : {};
  const at = new URL(node);
  vm.runInNewContext(script, { ...BROWSER, window: win, document: { referrer, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => { cleared++; return true; } },
    location: { hash, search, ...(parents ? { ancestorOrigins: parents } : {}), origin: at.origin, hostname: at.hostname, pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: () => {} },
    history: { replaceState: (a, b, u) => wiped.push(u) },
    sessionStorage: kept.session, localStorage: kept.local, decodeURIComponent, Array, String, Promise, console });
  for (let i = 0; i < 500 && !replaced.length && !el.kids.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(replaced.length || el.kids.length, `the page's script did not end: ${el.textContent}`);
  assert.deepEqual(wiped, ['/site/verify-sw.html'], 'the fragment is dropped from the address');
  return { ...kept, el, replaced, asked: () => asked, cleared: () => cleared };
}
const link = (o) => '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF, nodes: [], back: `${OTHER}/login.html`, ...o }));
const IN_FRAME = { referrer: `${LOGIN}/`, framed: true, parents: [LOGIN] };
const handed = (more = {}) => link({ pocket: 1, pocketSeed: GIVEN, wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html`, back: `${LOGIN}/login.html`, ...more });

// ---- kanban #8306: on the staged (Safari) way every pocket a tab ends on is one the LOGIN PAGE keeps ----
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const lifted = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b + to.length); };
const LOGOUT = lifted('window.ARENA_LOG_OUT = () => {', '\n  };'), KEEPER = lifted('function arenaSeedKeeper(', 'return { beat, ready, lockSeen, takeBack, state: () => state };') + '\n}';
const MINE = lifted('window.ARENA_POCKET_MINE = async', '\n    };');
const PA = '0a'.repeat(32), PB = '0b'.repeat(32), tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const full = (o = {}) => { const s = store(o); s.key = (i) => [...s.m.keys()][i] ?? null; Object.defineProperty(s, 'length', { get: () => s.m.size }); return s; };
// the locks of one load of the login page: gone with it
const locksOf = () => { const on = new Set(); return { request: async (name, o, cb) => { const f = cb || o; if (on.has(name)) return f(null); on.add(name); try { return await f({ name }); } finally { on.delete(name); } } }; };

function device(script) {
  const login = { m: new Map(), get(k) { return this.m.get(k) ?? null; }, set(k, v) { this.m.set(k, String(v)); } };   // the login page's own storage
  const kept = { session: full(), local: full() };   // the lobby frame's, one tab
  const seed = () => kept.session.getItem('arena.player.seed'), rows = () => JSON.parse(kept.local.getItem('arena.seeds') || '[]');
  let prefer = null;
  return { kept, seed, rows,
    listed: () => [...login.m].filter(([k]) => k.startsWith(STAGE_POCKET_KEY)).flatMap(([, v]) => JSON.parse(v).map((x) => x.hex)),
    // the login page loaded, `player` signed in, the frame's hand-over page run: the real stagePocketSeed and the real script
    signIn: async (player) => {
      const ps = await stagePocketSeed({ store: login, locks: locksOf(), player, origin: NODE, random: (n) => crypto.getRandomValues(new Uint8Array(n)), held: () => new Promise(() => {}), heldMore: async () => {}, prefer });
      assert.ok(ps.seed, ps.stop); prefer = await stagePocketPrint(ps.seed);
      const r = await open(handed({ pocketSeed: ps.seed, ...(ps.again ? { pocketAgain: true } : {}), pocketPlayer: player, ...(ps.more ? { pocketMore: ps.more } : {}) }), { ...IN_FRAME, kept, script });
      assert.deepEqual(r.replaced, ['./'], r.el.textContent); assert.equal(seed(), ps.seed, 'the tab holds the pocket the login page handed'); return ps.seed;
    },
    // one load of the lobby: the page's keeper, then the pocket lobby with index.html's own arguments as far as this goes (no onOtherPlayer); `ask` false: left before its first look; `frame`: the page's way back to the login page
    lobby: async (player, ask = true, frame = null) => {
      vm.runInNewContext(`${KEEPER}; arenaSeedKeeper({ L, T, now: () => Date.now(), every: () => 0, on: () => {}, random: () => 'ab12' })`, { L: kept.local, T: kept.session, console, setTimeout });
      let reloads = 0, used = false;
      const p = startPocketLobby({ win: { location: { reload: () => { reloads += 1; } }, ...frame }, doc: {}, session: kept.session, local: kept.local, curveOf: () => { used = true; return null; },
        mount: () => ({ client: { hello: async () => ({ ok: true, player }), balance: async () => ({ ok: false }) }, state: { paired: ask }, ready: ask ? Promise.resolve() : new Promise(() => {}) }) });   // `ask` false: the frame has not paired yet
      assert.ok(p, 'the lobby runs with a pocket');
      let swept = ask ? await p.sweep({ haveMsat: 1n }).catch(() => null) : null;   // asks whose pocket it is, as the 15 s look and every stake do
      if (frame) swept = await p.sweep({ haveMsat: 1n }).catch(() => null);   // and asks again in the same load
      const window = { ARENA_POCKET: { ready: async () => ({ ok: true }), owns: p.owns } };
      vm.runInNewContext(MINE, { window, vault: () => kept.local, sessionStorage: kept.session, setTimeout, clearTimeout });
      const mine = ask ? await window.ARENA_POCKET_MINE(100, 100) : null;
      p.stop(); await tick(); return { reloads, used, mine, swept };
    },
    logOut: () => { const window = { ARENA_BROWSER_STORE: () => kept.local, ARENA_TO_LOGIN: () => {} };
      vm.runInNewContext(LOGOUT, { window, sessionStorage: kept.session, location: {}, URL, console }); window.ARENA_LOG_OUT(); } };
}
// the lobby until it no longer opens itself again, then what the login page keeps
async function ends(d, player) {
  let r = await d.lobby(player), n = r.reloads; if (r.reloads) r = await d.lobby(player);
  return { n, stakes: !!(r.used && r.mine.ok), why: r.mine.why, kept: d.listed().includes(d.seed()) };
}

test('#8306 RED: signed in, logged out before the wallet frame had paired (the pocket not named), signed in again: the tab ends on a pocket the login page keeps', async () => {
  const d = device(), first = await d.signIn(PA);
  await d.lobby(PA, false); d.logOut();
  assert.deepEqual(d.rows().map((x) => [x.hex === first, x.out, x.player]), [[true, 1, undefined]], 'the log out marked the unnamed pocket');
  assert.equal(await d.signIn(PA), first, 'the login page hands the same pocket again');
  const r = await ends(d, PA);
  assert.deepEqual(r, { n: 0, stakes: true, why: undefined, kept: true }, 'the lobby opened again on a pocket of its own making, a stake can go in, the login page has no key of it');
});
// the lobby in the login page's frame: its way back to that page, counted
const toLogin = () => { const asked = []; return { asked, frame: { ARENA_TO_LOGIN: (why, href) => asked.push([why, href]), ARENA_LOGIN_PAGE_URL: () => `${LOGIN}/login.html` } }; };
const NOTE = 'arena.pocket.other.back';
const AGAIN = 'another player signed in on this tab: it opens again with a pocket of its own';
const STUCK = 'this play wallet is noted for another player in this browser, so nothing is paid from it here: sign in again in a new tab';

test('#8306 RED (changed: the lobby in the frame goes back to the login page instead of opening again), the wallet frame first answers for the player of another tab: asked once to go back to the login page, nothing minted, no stake, the held seed unchanged', async () => {
  const d = device(), a = await d.signIn(PA); await d.lobby(PA);
  const t = toLogin(), r = await d.lobby(PB, true, t.frame);
  assert.deepEqual(t.asked, [['again', `${LOGIN}/login.html`]]);
  assert.equal(r.reloads, 0); assert.equal(r.used, false); assert.equal(r.mine.ok, false); assert.equal(r.swept.why, AGAIN);
  assert.equal(d.seed(), a); assert.ok(d.listed().includes(d.seed())); assert.equal(d.rows().length, 1);
});
test('#8306: back at the login page once and handed the same pocket again: not asked again, the refusal says so, nothing minted', async () => {
  const d = device(), a = await d.signIn(PA); await d.lobby(PA); await d.lobby(PB, true, toLogin().frame);
  await open(handed({ pocketSeed: a, pocketPlayer: PB }), { ...IN_FRAME, kept: d.kept });
  const t = toLogin(), r = await d.lobby(PB, true, t.frame);
  assert.deepEqual(t.asked, []); assert.deepEqual(r.swept, { ok: false, why: STUCK });
  assert.equal(r.reloads, 0); assert.equal(r.used, false); assert.equal(d.seed(), a);
});
test('#8306: the note of the way back is gone after a good check, so a later other player goes back again', async () => {
  const d = device(); await d.signIn(PA); await d.lobby(PA); await d.lobby(PB, true, toLogin().frame);
  assert.equal(d.kept.session.getItem(NOTE), '1');
  await d.lobby(PA, true, toLogin().frame);
  assert.equal(d.kept.session.getItem(NOTE), null);
  const t = toLogin(); await d.lobby(PB, true, t.frame); assert.equal(t.asked.length, 1);
});
test('#8306: a handed pocket whose row names another player stays as it is; a list that cannot be read or written stops nothing', async () => {
  const d = device(), a = await d.signIn(PA); await d.lobby(PA);
  const hand = () => open(handed({ pocketSeed: a, pocketPlayer: PB }), { ...IN_FRAME, kept: d.kept });
  const before = d.kept.local.getItem('arena.seeds');
  assert.equal(d.rows()[0].player, PA); await hand(); assert.equal(d.kept.local.getItem('arena.seeds'), before);
  for (const bad of ['{not a list', '{"hex":1}']) {
    d.kept.local.setItem('arena.seeds', bad);
    assert.deepEqual((await hand()).replaced, ['./']); assert.equal(d.seed(), a); assert.equal(d.kept.local.getItem('arena.seeds'), bad);
  }
  const unnamed = JSON.stringify([{ hex: a, from: 'pocket', out: 1 }]); d.kept.local.setItem('arena.seeds', unnamed);
  let tried = 0; const set = d.kept.local.setItem;
  d.kept.local.setItem = (k, v) => { if (k === 'arena.seeds') { tried += 1; throw new Error('full'); } set(k, v); };
  assert.deepEqual((await hand()).replaced, ['./']); assert.equal(tried, 1, 'it tried to name the row');
  assert.equal(d.seed(), a); assert.equal(d.kept.local.getItem('arena.seeds'), unnamed);
});
test('#8306: a hand-over with the player and no other pockets makes no recover mark and sends no print', async () => {
  const d = device(), said = [];
  const r = await open(handed({ pocketPlayer: PA }), { ...IN_FRAME, said, kept: d.kept });
  assert.deepEqual(r.replaced, ['./']); assert.equal(d.seed(), GIVEN); assert.deepEqual(said, []);
  assert.deepEqual([...d.kept.local.m.keys()].filter((k) => k.startsWith('arena.recover.')), []);
});
test('#8306: another handed pocket, unnamed and marked by a log out, gets this player and loses the mark', async () => {
  const d = device(), other = '77'.repeat(32), said = [];
  d.kept.local.setItem('arena.seeds', JSON.stringify([{ hex: other, from: 'pocket', out: 1 }]));
  await open(handed({ pocketPlayer: PA, pocketMore: [other] }), { ...IN_FRAME, said, kept: d.kept });
  assert.deepEqual(d.rows(), [{ hex: other, from: 'pocket', player: PA }]); assert.equal(said.length, 1);
});
// a tab on the pocket of player A, its row then noted for `player` with a log out's mark, as an older build's take could leave it
async function markedRow(player) {
  const d = device(), a = await d.signIn(PA); await d.lobby(PA);
  d.kept.local.setItem('arena.seeds', JSON.stringify([{ hex: a, from: 'pocket', player, out: 1 }]));
  assert.equal(await d.signIn(PA), a, 'the login page hands the same pocket again');
  return { d, a };
}
test('#8306: the handed pocket\'s row names this player and carries a log out\'s mark: the mark goes, the lobby stakes from it, nothing minted', async () => {
  const { d, a } = await markedRow(PA);
  assert.deepEqual(d.rows(), [{ hex: a, from: 'pocket', player: PA }]);
  const t = toLogin(), r = await d.lobby(PA, true, t.frame);
  assert.deepEqual(t.asked, []); assert.equal(r.reloads, 0); assert.equal(r.used, true); assert.equal(r.mine.ok, true); assert.equal(d.seed(), a); assert.equal(d.rows().length, 1);
});
test('#8306: the handed pocket\'s row names another player and carries the mark: untouched, the lobby goes back to the login page once, nothing minted', async () => {
  const { d, a } = await markedRow(PB);
  assert.deepEqual(d.rows(), [{ hex: a, from: 'pocket', player: PB, out: 1 }]);
  const t = toLogin(), r = await d.lobby(PA, true, t.frame);
  assert.deepEqual(t.asked, [['again', `${LOGIN}/login.html`]]); assert.equal(r.reloads, 0); assert.equal(r.used, false); assert.equal(r.mine.ok, false);
  assert.equal(d.seed(), a); assert.equal(d.rows().length, 1);
});
test('#8306 control: signed in, named, logged out, signed in again: the same pocket, nothing minted', async () => {
  const d = device(), first = await d.signIn(PA); await d.lobby(PA); d.logOut(); assert.equal(await d.signIn(PA), first);
  assert.deepEqual(await ends(d, PA), { n: 0, stakes: true, why: undefined, kept: true }); assert.equal(d.seed(), first);
});
test('#8306 control: player B signs in on the tab of player A, with and without a log out, A named or not: B is on a pocket of his own the login page keeps', async () => {
  for (const named of [true, false]) for (const out of [true, false]) {
    const d = device(), a = await d.signIn(PA); await d.lobby(PA, named); if (out) d.logOut();
    const b = await d.signIn(PB); assert.notEqual(b, a);
    assert.deepEqual(await ends(d, PB), { n: 0, stakes: true, why: undefined, kept: true }, `named ${named}, log out ${out}`); assert.equal(d.seed(), b);
  }
});
test('#8306 control, the ordinary way: B signs in on A\'s tab without a log out: A\'s pocket stays held, the lobby makes one of its own, as today', async () => {
  const d = device(), a = await d.signIn(PA); await d.lobby(PA);
  await open(handed({ pocketSeed: undefined }), { referrer: `${LOGIN}/`, kept: d.kept }); assert.equal(d.seed(), a);
  const r = await ends(d, PB); assert.equal(r.n, 1); assert.notEqual(d.seed(), a); assert.ok(d.rows().some((x) => x.hex === a && x.player === PA), 'A\'s stays listed');
});

// the page's own check before money moves, the whole why() lifted from index.html: `s` the tab's seed, `pocket` only has to be there
const WHY = lifted('const why = () => {   // kanban #8261: the stores, read fresh each time', '\n        };');
const pageSays = (d) => vm.runInNewContext(`let named = false; ${WHY} why()`, { vault: () => d.kept.local, sessionStorage: d.kept.session, s: d.seed(), pocket: {} });
// signed in, logged out before the wallet frame had paired, signed in again
async function outThenIn(script) {
  const d = device(script), first = await d.signIn(PA);
  await d.lobby(PA, false); d.logOut();
  assert.deepEqual(d.rows().map((x) => [x.hex === first, x.out, x.player]), [[true, 1, undefined]]);
  assert.equal(await d.signIn(PA), first);
  return d;
}
test('#8306: logged out early and signed in again: the page\'s own check before a stake answers nothing (the empty string)', async () => {
  assert.equal(pageSays(await outThenIn()), '');
});
// the same frame script with the take of the log out's mark cut out, as the hand-over was taken before
const from = SCRIPT.indexOf('// WHAT: the listed row of the handed pocket that names nobody or this player'), to = SCRIPT.indexOf('// to the login page alone', from);
test('#8306 control: without the take the page refuses the same order: this pocket was logged out', async () => {
  assert.ok(from > 0 && to > from, 'the take block is found');
  assert.equal(pageSays(await outThenIn(SCRIPT.slice(0, from) + SCRIPT.slice(to))), 'this pocket was logged out: sign in again to have its sats');
});

// ---- kanban #8379: in Chrome (no frame around the lobby) a pocket is made by the node's page: with its player's name from that moment, and what has no name is nobody's ----
const OPEN_KEEPER = (kept) => vm.runInNewContext(`${KEEPER}; arenaSeedKeeper({ L, T, now: () => Date.now(), every: () => 0, on: () => {}, random: () => 'ab12' })`, { L: kept.local, T: kept.session, console, setTimeout });
// a sign-in as the login page of today sends it: no pocket seed, the player's public key beside
const chrome = (d, player, more = {}) => open(link({ pocket: 1, wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html`, back: `${LOGIN}/login.html`, ...(player === undefined ? {} : { pocketPlayer: player }), ...more }), { referrer: `${LOGIN}/`, kept: d.kept })
  .then((r) => { assert.deepEqual(r.replaced, ['./'], r.el.textContent); return d.seed(); });
const newTab = (d) => { d.kept.session = full(); };
const welcomeOf = (hex) => ({ state: 'kept', to: hex.slice(0, 16), fromKey: '', at: Date.now() - 200000 });
// what the page's own rule for kept money says of the pocket `hex` and of its welcome, in the tab as it stands, the frame having said `player`
const GUARD = lifted('const othersPocket = window.ARENA_OTHERS_POCKET', '|| (mine(from) && !!to && aged)); };');
function reach(d, player, hex) {
  const p = startPocketLobby({ win: { location: { reload() {} } }, doc: {}, session: d.kept.session, local: d.kept.local, curveOf: () => null, mount: () => ({ client: { hello: async () => ({ ok: true, player }), balance: async () => ({ ok: false }) }, state: { paired: true }, ready: Promise.resolve() }) });
  return (async () => {
    await p.sweep({ haveMsat: 1n }).catch(() => null);
    const window = { ARENA_POCKET: { owns: p.owns } }, ownPocket = (h) => p.owns(h);
    new Function('window', 'sessionStorage', 'vault', 'ownPocket', 'playerOfTab', 'ARENACLIENT', GUARD)(window, d.kept.session, () => d.kept.local, ownPocket, () => null, { ecashIsFor });
    const r = { own: p.owns(hex), refused: window.ARENA_OTHERS_POCKET(hex), string: window.ARENA_OTHERS_STRING(welcomeOf(hex), d.seed()) }; p.stop(); return r;
  })();
}

test('#8379 Chrome: signed in, logged out before the frame had answered, signed in again: the first pocket and its welcome are this player\'s; another player gets neither', async () => {
  for (const [next, mine] of [[PA, true], [PB, false]]) {
    const d = device(), first = await chrome(d, PA);
    await d.lobby(PA, false); d.logOut(); newTab(d);
    const was = d.rows(), second = await chrome(d, next); assert.notEqual(second, first); await d.lobby(next);
    assert.deepEqual(await reach(d, next, first), mine ? { own: true, refused: false, string: false } : { own: false, refused: true, string: true });
    assert.deepEqual(d.rows().filter((x) => x.hex === first), was, 'its row is as it was');
    assert.deepEqual(was.map((x) => [x.from, x.player, x.out]), [['pocket', PA, undefined]]);
  }
});

test('#8379 Chrome: the tab closed before the frame had answered: another player\'s new tab does not take the pocket and does not name it', async () => {
  const d = device(), first = await chrome(d, PA); await d.lobby(PA, false);
  d.kept.local.removeItem('arena.seed.held.' + first.slice(0, 16));   // the tab is gone, and its heartbeat old
  newTab(d); const second = await chrome(d, PB); await d.lobby(PB); newTab(d); OPEN_KEEPER(d.kept);
  assert.notEqual(d.seed(), first, 'a further tab of B');
  assert.equal(d.rows().find((x) => x.hex === first).player, PA); assert.notEqual(second, first);
  assert.deepEqual(await (async () => { d.kept.session.setItem('arena.player.seed', second); d.kept.session.setItem('arena.player.seed.from', 'pocket'); return reach(d, PB, first); })(), { own: false, refused: true, string: true });
});

test('#8379 Chrome: another player signs in on the very tab before the frame had answered: the pocket stays the first one\'s, and the one the tab gets instead is named at once', async () => {
  const d = device(), first = await chrome(d, PA); await d.lobby(PA, false);
  assert.equal(await chrome(d, PB), first, 'the tab keeps what it holds, as before');
  assert.equal(d.rows().find((x) => x.hex === first).player, PA);
  const r = await d.lobby(PB); assert.equal(r.reloads, 1); assert.notEqual(d.seed(), first);
  assert.deepEqual(d.rows().map((x) => [x.hex, x.from, x.player]), [[first, 'pocket', PA], [d.seed(), 'pocket', PB]]);
});

test('#8379 Chrome: one row for one pocket, also after the seed keeper; what the tab holds already is not named by a sign-in', async () => {
  const d = device(), first = await chrome(d, PA); OPEN_KEEPER(d.kept);
  assert.deepEqual(d.rows().map((x) => [x.hex, x.from, x.player]), [[first, 'pocket', PA]]);
  const old = device(), HELD2 = '12'.repeat(32); old.kept.session.setItem('arena.player.seed', HELD2); old.kept.session.setItem('arena.player.seed.from', 'pocket');
  const bare = JSON.stringify([{ hex: HELD2, from: 'pocket', at: 1 }]); old.kept.local.setItem('arena.seeds', bare);
  assert.equal(await chrome(old, PB), HELD2); assert.equal(old.kept.local.getItem('arena.seeds'), bare);
});

test('#8379 Chrome: no name, no key as the name, a list that does not read or write: the sign-in goes on and nothing kept is changed', async () => {
  for (const name of [undefined, null, '', 'x', PA.slice(1), PA + '0', 7, [PA]]) { const d = device(); assert.match(await chrome(d, name), /^[0-9a-f]{64}$/); assert.equal(d.kept.local.getItem('arena.seeds'), null, String(name)); }
  for (const text of ['[{"hex":"', '{"a":1}']) { const d = device(); d.kept.local.setItem('arena.seeds', text); assert.match(await chrome(d, PA), /^[0-9a-f]{64}$/); assert.equal(d.kept.local.getItem('arena.seeds'), text); }
  const d = device(), put = d.kept.local.setItem, list = JSON.stringify([{ hex: OTHER_HEX, from: 'pocket', player: PB }]); put('arena.seeds', list);
  d.kept.local.setItem = (k, v) => { if (k === 'arena.seeds') throw new Error('full'); put(k, v); };
  assert.match(await chrome(d, PA), /^[0-9a-f]{64}$/); assert.equal(d.kept.local.getItem('arena.seeds'), list);
});

test('#8379 a hand-over that is not from the login page names nobody', async () => {
  const d = device(), list = JSON.stringify([{ hex: OTHER_HEX, from: 'pocket' }]); d.kept.local.setItem('arena.seeds', list);
  const r = await open(link({ pocket: 1, wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html`, pocketPlayer: PB }), { referrer: `${OTHER}/`, kept: d.kept });
  assert.deepEqual(r.replaced, []); assert.equal(d.kept.local.getItem('arena.seeds'), list);
});

test('#8379 player A logs out first: B, on the same tab, in a new one and in one more, gets, sees and names no pocket of A\'s; A gets it back', async () => {
  for (const answered of [true, false]) for (const sameTab of [true, false]) {
    const what = `the frame had ${answered ? '' : 'not '}answered, ${sameTab ? 'the same tab' : 'a new tab'}`, d = device(), first = await chrome(d, PA);
    await d.lobby(PA, answered); d.logOut(); if (!sameTab) newTab(d);
    const was = JSON.stringify(d.rows().find((x) => x.hex === first)), second = await chrome(d, PB);
    assert.notEqual(second, first, what); assert.equal((await d.lobby(PB)).mine.ok, true, what);
    assert.deepEqual(await reach(d, PB, first), { own: false, refused: true, string: true }, what);
    newTab(d); OPEN_KEEPER(d.kept); assert.notEqual(d.seed(), first, what);
    d.logOut(); newTab(d); await chrome(d, PA); await d.lobby(PA);
    assert.deepEqual(await reach(d, PA, first), { own: true, refused: false, string: false }, what);
    assert.equal(JSON.stringify(d.rows().find((x) => x.hex === first)), was, what);
  }
});

// ---- GUARD (kanban #8379): no page ever removes a kept pocket that names nobody or carries `out`: its row is the only key of its sats. A new writer of the list goes into WRITERS and into the count ----
const BARE = 'b1'.repeat(32), LEFT = 'c1'.repeat(32), TAB_OWN = 'd1'.repeat(32), KEPT_FED = 'fe'.repeat(8);
const NAMELESS = [{ hex: BARE, from: 'pocket', at: 1 }, { hex: LEFT, from: 'pocket', out: 1, at: 2 }];
const held = (d, list, own = { hex: TAB_OWN, from: 'pocket', player: PA, at: 3 }) => {
  const L = d.kept.local, S = d.kept.session;
  L.setItem('arena.seeds', typeof list === 'string' ? list : JSON.stringify([...list, ...(own ? [own] : [])]));
  for (const [i, hex] of [BARE, LEFT].entries()) { L.setItem(`arena.ecash.pending.${KEPT_FED}.${i}.x`, JSON.stringify(welcomeOf(hex))); L.setItem(`arena.wallet.known.${KEPT_FED}.${hex.slice(0, 16)}`, '3000000'); }
  if (own) { S.setItem('arena.player.seed', own.hex); S.setItem('arena.player.seed.from', 'pocket'); }
  L.setItem('arena.wallet.frame', `${LOGIN}/wallet.html`); L.setItem('arena.wallet.login', `${LOGIN}/login.html`);
};
const DELETE = lifted('window.ARENA_DELETE_ACCOUNT = () => {', '\n    };');
const deleteHere = (d) => { const window = { ARENA_UNITY_LOBBY: { showing: true }, ARENA_BROWSER_STORE: () => d.kept.local, ARENA_TO_LOGIN: () => {} };
  new Function('window', 'vault', 'sessionStorage', 'localStorage', 'ARENACLIENT', 'console', DELETE)(window, () => d.kept.local, d.kept.session, d.kept.local, PAGE_LOCK, { log() {}, warn() {} });
  const r = window.ARENA_DELETE_ACCOUNT(); PAGE_LOCK.shutWalletStores(null); assert.equal(r.ok, true, r.why); };
const noOwn = (d) => { d.kept.session = full(); };
// the wallet screen's own Create (kanban #8435): the keeper notes the new seed, then its words' bytes are written into that row
const markDerived = (d) => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = html.indexOf("        if (got.derived || got.from === 'derived') try"), b = html.indexOf('\n', a), hex = '94'.repeat(32);
  assert.ok(a > 0 && b > a);
  try { const l = JSON.parse(d.kept.local.getItem('arena.seeds')); d.kept.local.setItem('arena.seeds', JSON.stringify([...l, { hex, from: 'nostr', at: 4 }])); } catch { /* the list that does not read */ }
  new Function('window', 'got', 'hex', html.slice(a, b))({ ARENA_BROWSER_STORE: () => d.kept.local }, { derived: true }, hex);
  const t = d.kept.local.getItem('arena.seeds'); if (t.includes(hex)) assert.equal(JSON.parse(t).find((x) => x.hex === hex).derived, true);
};
const makeHere = (d) => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = html.indexOf('      const create = () => { if (window.ARENA_TO_LOGIN)'), b = html.indexOf('      // NOSTR: its bundle only now', a);
  assert.ok(a > 0 && b > a);
  d.kept.session.removeItem('arena.player.seed');
  const window = { sessionStorage: d.kept.session, ARENA_TRACK() {}, ARENA_BROWSER_STORE: () => d.kept.local, ARENA_WALLET_SCREEN: {}, ARENA_SEED_KEEPER: { beat: () => OPEN_KEEPER(d.kept) } };
  const r = new Function('window', 'ARENACLIENT', 'done', 'setTimeout', html.slice(a, b) + 'return create();')(window, { ...JOIN, ...BIP39, toHex: (u) => Buffer.from(u).toString('hex') }, () => {}, () => {});
  assert.equal(r.ok, true, r.why);
};
const WRITERS = {
  'index.html, log out': (d) => d.logOut(),
  'index.html, the seed keeper': (d) => { d.kept.session.setItem('arena.player.seed', '91'.repeat(32)); OPEN_KEEPER(d.kept); },
  'index.html, delete account': deleteHere,
  'index.html, a wallet made here': (d) => makeHere(d),
  'index.html, the mark of a seed an nsec gives': (d) => markDerived(d),
  'verify-sw.html, log out': (d) => open(`#arena-logout=${encodeURIComponent(`${LOGIN}/login.html?logout=1`)}`, { referrer: `${LOGIN}/`, search: '', kept: d.kept }),
  'verify-sw.html, the other pockets of the player': (d) => open(handed({ pocketSeed: TAB_OWN, pocketPlayer: PA, pocketMore: ['92'.repeat(32)] }), { ...IN_FRAME, kept: d.kept }),
  'verify-sw.html, the pocket the tab held': (d) => { d.kept.session.setItem('arena.player.seed', '93'.repeat(32)); return open(handed({ pocketPlayer: PA }), { ...IN_FRAME, kept: d.kept }); },
  'verify-sw.html, the name of the handed pocket': (d) => { d.kept.local.setItem('arena.seeds', d.kept.local.getItem('arena.seeds').replace(`,"player":"${PA}"`, '')); return open(handed({ pocketSeed: TAB_OWN, pocketPlayer: PA }), { ...IN_FRAME, kept: d.kept }); },
  'verify-sw.html, a pocket made': (d) => { noOwn(d); return chrome(d, PA); },
  'verify-sw.html, a seed handed over': (d) => { noOwn(d); return open(link({ seed: '94'.repeat(32), back: `${LOGIN}/login.html` }), { referrer: `${LOGIN}/`, kept: d.kept }); },
  'join.js, a phrase restored': (d) => assert.equal(JOIN.restoreSeed({ text: '95'.repeat(32), session: d.kept.session, kept: d.kept.local }).ok, true),
  'pocket-lobby.js, another player on the tab': (d) => d.lobby(PB),
  'pocket-lobby.js, the name of the tab\'s own': (d) => { d.kept.local.setItem('arena.seeds', d.kept.local.getItem('arena.seeds').replace(`,"player":"${PA}"`, '')); return d.lobby(PA); },
};
test('#8379 GUARD every writer of the kept list: a pocket that names nobody and one marked out stay, with their strings and balances', async () => {
  for (const [name, write] of Object.entries(WRITERS)) {
    const d = device(); held(d, NAMELESS);
    const others = () => [...d.kept.local.m].filter(([k]) => /^arena\.(ecash\.pending|wallet\.known)\./.test(k)), before = others(), text = d.kept.local.getItem('arena.seeds');
    await write(d);
    assert.notEqual(d.kept.local.getItem('arena.seeds'), text, `${name}: it wrote the list`);
    // a log out marks what names nobody (kanban #8238): nothing else about a row changes
    assert.deepEqual(d.rows().filter((x) => [BARE, LEFT].includes(x.hex)).map(({ out, ...x }) => x), NAMELESS.map(({ out, ...x }) => x), name);
    assert.equal(d.rows().find((x) => x.hex === LEFT).out, 1, name); assert.deepEqual(others(), before, name);
  }
});
test('#8379 GUARD a list that does not read is written over by none of them unless its copy stands beside it', async () => {
  for (const [name, write] of Object.entries(WRITERS)) {
    const text = JSON.stringify(NAMELESS).slice(0, -1), d = device(); held(d, text);
    await write(d);
    const copies = [...d.kept.local.m].filter(([k]) => k === 'arena.seeds' || k.startsWith('arena.seeds.broken.')).map(([, v]) => v);
    assert.ok(copies.includes(text), name);
  }
});
test('#8379 GUARD delete account in the login page\'s frame: the tab\'s own row marked out stays too', () => {
  const d = device(), own = { hex: TAB_OWN, from: 'pocket', out: 1, at: 3 }; held(d, NAMELESS, own); deleteHere(d);
  assert.deepEqual(d.rows(), [...NAMELESS, own]); assert.equal(d.seed(), null);
});
test('#8379 GUARD every place that writes the kept list is in the cases above', () => {
  const at = (p) => (readFileSync(new URL(p, import.meta.url), 'utf8').match(/setItem\((LIST,|'arena\.seeds',)/g) || []).length;
  const found = Object.fromEntries([['index.html', '../../../src/arena-ui/index.html'], ['verify-sw.html', '../../../src/arena-ui/verify-sw.html'], ['join.js', '../src/join.js'], ['pocket-lobby.js', '../src/pocket-lobby.js']].map(([n, p]) => [n, at(p)]));
  const listed = {}; for (const n of Object.keys(WRITERS)) { const f = n.split(',')[0]; listed[f] = (listed[f] || 0) + 1; }
  assert.deepEqual(found, listed);
});
test('#8379 GUARD a full storage takes no wallet data of a nameless pocket whose remembered balance is not 0; one read as 0 is marked to be recovered, as any kept phrase', () => {
  const L = full({ 'arena.seeds': JSON.stringify(NAMELESS) }), secret = (hex) => PAGE_LOCK.walletSecretFor(Uint8Array.from(Buffer.from(hex, 'hex')), Uint8Array.from(Buffer.from(KEPT_FED.repeat(4), 'hex')));
  for (const hex of [BARE, LEFT]) PAGE_LOCK.walletStoreFor(L, Uint8Array.from(Buffer.from(KEPT_FED.repeat(4), 'hex')), secret(hex)).put('01', '02'.repeat(50));
  L.setItem(`arena.wallet.known.${KEPT_FED}.${BARE.slice(0, 16)}`, '3000000'); L.setItem(`arena.wallet.known.${KEPT_FED}.${LEFT.slice(0, 16)}`, '0');
  PAGE_LOCK.tidyStorage(L, { seeds: [BARE, LEFT], current: TAB_OWN, federations: [KEPT_FED.repeat(4)], pressureChars: 1 });
  assert.equal(PAGE_LOCK.phraseWalletEntries(L, BARE, KEPT_FED.repeat(4)) > 0, true); assert.equal(PAGE_LOCK.phraseWalletEntries(L, LEFT, KEPT_FED.repeat(4)), 0);
  assert.deepEqual([BARE, LEFT].map((h) => PAGE_LOCK.seedRecovers(L, Uint8Array.from(Buffer.from(h, 'hex')))), [false, true]); assert.deepEqual(JSON.parse(L.getItem('arena.seeds')), NAMELESS);
});
