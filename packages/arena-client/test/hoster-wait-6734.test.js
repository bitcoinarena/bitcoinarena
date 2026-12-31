// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6734, second part: the entry is out, its stake locked, and no node of the round answers. The page asked each once and gave up; a run that never
// begins is signed FORFEIT. Now the entry is kept in the tab at once, one tab alone opens it, and the page goes on asking until the first mark could no longer count, says the time left, does the same after a reload, and its last
// words are true about the stake. The page's own hand-over and start run here over the client's real probes; the seats sign as seats do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as H from '../src/handoff.js';
import { loadsFirst } from '../src/game-prefetch.js';
import { forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { signHostingReady } from '../../arena-protocol/src/hosting.js';
import { firstMarkOutcome, startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const RID = 'ab'.repeat(32), GAME = 'ef'.repeat(32), CLIENT = '12'.repeat(32), KEY = 'arena.hoster.wait.v1';
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, node: toHex(schnorr.getPublicKey(sk)), endpoint: `https://node${n}.example` }; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** navigator.locks of one browser, as far as the page uses it: one holder a name, the next one waits; a page that is closed lets go of all it held. */
const browser = () => { const held = new Map(); return { tab: () => { const mine = new Set(); return {
  request: async (name, { signal }, run) => { while (held.has(name)) { await sleep(20); if (signal.aborted) throw new Error('aborted'); } const free = () => { if (held.get(name) === run) held.delete(name); }; held.set(name, run); mine.add(free); try { return await run({ name }); } finally { free(); } },
  query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
  end: () => mine.forEach((free) => free()) }; } }; };
const quiet = { log() {}, warn() {}, error() {} };

/** The page's hosted script as far as the hand-over needs it, over one tab's storage. `answers(node)` whether that seat answers now. */
function page({ answers, silent = true, mem = new Map(), games = true, local = new Map(), drawn = null, locks = browser().tab(), slowMs = 0, extra = {}, roundRead = () => {}, client = {}, wakeLock }) {
  const w = { went: [], cards: [], closed: 0, asked: new Set(), mem };
  const tab = () => ({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } });
  const store = () => ({ getItem: (k) => local.get(k) ?? null, setItem: (k, v) => { local.set(k, String(v)); }, removeItem: (k) => { local.delete(k); } });
  const fetcher = (url, o = {}) => { const u = new URL(url), s = SEATS.find((x) => x.endpoint === u.origin); w.asked.add(u.pathname);
    if (!answers(s.node)) return silent ? new Promise((_, no) => { if (o.signal) o.signal.addEventListener('abort', () => no(new Error('aborted'))); }) : Promise.reject(new TypeError('fetch failed'));
    const nonce = u.searchParams.get('nonce'), sign = (d) => schnorr.sign(d, s.sk);
    const body = u.pathname === '/identity' ? { node: s.node, sig: toHex(sign(new Uint8Array(32))), at: u.host, atSig: toHex(sign(identityBoundDigest(fromHex(nonce), u.host))) }
      : signHostingReady({ node: s.node, round: RID, game: GAME, client: CLIENT, nonce, time: Math.floor(Date.now() / 1000) }, sign);
    return new Promise((ok, no) => { const timer = setTimeout(() => ok(new Response(JSON.stringify(body))), typeof slowMs === 'function' ? slowMs(s.node) : slowMs); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(timer); no(new Error('aborted')); }); }); };
  const window = games ? { ARENA_GAMES_FULL: [{ id: GAME, name: 'nextblock', manifest: {} }] } : {}; w.locks = []; Object.assign(window, { ARENA_STAKE_WORDS: (_, said) => said }, extra);
  window.ARENA_HOSTED_COMMITTEE = async (id, contract, nodes) => { drawn.push([id, contract, nodes]); return committee; };
  const card = (title, lines, buttons) => { const c = { title, lines, buttons, at: Date.now() }; w.cards.push(c); return { querySelector: () => lines[0] && { set textContent(t) { (c.said = c.said || []).push(t); } } }; };
  w.locksOf = locks; const env = { navigator: { locks, wakeLock }, gameOfHandoff: () => (window.ARENA_GAMES_FULL ? { name: 'nextblock', version: 15 } : null), window, C: { ...H, loadsFirst, sharesNeededFor: () => 5, ...client, fetchRound: async (id, nodes) => (roundRead(), { contract: `the round of ${nodes[0]}` }) }, handKept: async (h, entry, row, seats) => { w.locks.push([h.round, h.session, h.committee.length, entry]); for (let n = 1; n < 7; n++) { await sleep(50); w.held = n; seats(n); } return new Promise(() => {}); }, tab, store, card, fetch: fetcher, console: quiet, close: () => { w.closed += 1; }, roundCrumbs: () => [], frontendName: () => 'x', verify: (s, m, k) => schnorr.verify(s, m, k), location: { href: 'https://s.example/site/', origin: 'https://s.example', pathname: '/site/', search: '' },
    hostersOf: (o) => H.handoffHosters({ roundId: o.roundIdHex, committee: o.committee }), handoffCommitteeWithDoors: (r) => r.map((x) => ({ node: x.node, endpoint: x.endpoint })), handoffCommitteeHosted: (r) => r, goHosted: (url, origin, h) => w.went.push({ url, origin, h, atMs: Date.now() }), notice: null, moveOn: () => { w.moved = true; } };
  const src = `${PAGE.match(/^ {6}const files(Named|Into) = .*$/gm).join('\n')}\n${PAGE.includes('const HOSTER_WAIT = ') ? cut('      const HOSTER_WAIT = ', '      window.ARENA_HANDOFF = async (o) => {') : ''}\n${cut('      window.ARENA_HANDOFF = async (o) => {', '      // BACK WITHOUT ?returned')}
    ;const reload = () => { const rid = null, cid = null; ${cut(PAGE.includes('let wait = null; try { wait') ? '        let wait = null; try { wait' : '        if (!rid && !cid) moveOn();', '      };')} };
    return { hand: window.ARENA_HANDOFF, reload };`;
  return Object.assign(w, { window }, new Function(...Object.keys(env), src)(...Object.values(env)));
}
const committee = SEATS.map(({ node, endpoint }) => ({ node, endpoint })); let entries = 0;
const order = (ms, more = {}) => ({ roundIdHex: RID, entryIdHex: (++entries).toString(16).padStart(16, '0').repeat(4), gameId: GAME, clientHash: CLIENT, clients: [CLIENT], sessionKeyPkcs8: '30'.repeat(48), sessionPubHex: '55'.repeat(32), committee, threshold: 5, nodes: SEATS.map((s) => s.endpoint), name: '',
  expiresMs: Date.now() + 3600000, index: 0, staked: true, startByMs: Date.now() + ms, ...more });
const look = (more = {}) => order(30000, { entryIdHex: null, startByMs: undefined, staked: undefined, ...more }), RANKS = H.handoffHosters({ roundId: RID, committee });
const fresh = () => { forgetProofs(); H.handoffForgetAsks(); };

test('#6734 every hoster silent for 10 s, then one is ready: the run starts there, with the entry that is out', async () => {
  fresh(); const t0 = Date.now(), p = page({ answers: (n) => n === SEATS[1].node && Date.now() - t0 > 10000 }), o = order(30000);
  const got = await p.hand(o);
  assert.equal(got.ok, true); assert.equal(got.hoster.node, SEATS[1].node); assert.equal(p.went.length, 1); assert.equal(p.went[0].h.entry, o.entryIdHex); assert.equal(p.went[0].h.session, o.sessionKeyPkcs8);
  const took = p.went[0].atMs - t0; console.log(`  back after 10.0 s, taken after ${(took / 1000).toFixed(1)} s`); assert.ok(took < 14500, `${took} ms`);
  assert.equal(p.cards.length, 1); assert.match(p.cards[0].lines[0].text, /^Your entry is in\. Keep this tab open: it looks for a game node of your round, \d+ s left to start\. After that your stake may be lost\.$/); assert.ok(new Set(p.cards[0].said).size > 3, 'the time left counts down');
  assert.equal(p.closed, 1); assert.equal(p.mem.has(KEY), false); assert.deepEqual([...p.asked].sort(), ['/hosting/ready', '/identity'], 'no second entry, no second lock');
});
test('#7557 under the loading screen the wait for a game node is said by its join, with no card over it, and is gone when one is there', async () => {
  fresh(); const t0 = Date.now(), join = { round: RID, state: 'joining' }, p = page({ answers: (n) => n === SEATS[1].node && Date.now() - t0 > 5000, extra: { ARENA_JOIN: join } }), seen = new Set();
  globalThis.document = { getElementById: (id) => (id === 'arena-load' ? {} : null) }; const look = setInterval(() => { if (join.lockWait) seen.add(join.lockWait); }, 100);
  try { assert.equal((await p.hand(order(30000))).ok, true); } finally { clearInterval(look); delete globalThis.document; }
  assert.equal(p.cards.length, 0); assert.ok(seen.size > 1, 'the time left counts down'); assert.match([...seen][0], /^Your entry is in\. Keep this tab open: it looks for a game node of your round, \d+ s left to start\./); assert.equal(join.lockWait, null);
});
test('#6734 none until the deadline: it ends there, and the words are true about the stake', async () => {
  for (const [staked, silent] of [[true, true], [false, false]]) {
    fresh(); const p = page({ answers: () => false, silent }), o = order(staked ? 9000 : 3000, { staked }), got = await p.hand(o);
    assert.equal(got.ok, false); assert.ok(Date.now() - o.startByMs < 1500, 'not cut late'); assert.ok(Date.now() >= o.startByMs - 50, 'not given up before'); assert.equal(p.went.length, 0);
    const words = H.tileWords({ tapped: RID, join: { round: RID, state: 'refused', why: got.why } }).words;
    if (staked) assert.match(words, /answered before the last moment to start\. If its nodes sign your run as not started, your stake is lost\. If they declare it void, your stake comes back by itself\. Tap/); else assert.doesNotMatch(words, /stake/);
    assert.equal(p.cards.at(-1).lines[0], got.why); assert.equal(p.mem.has(KEY), false);
  }
});
test('#6734 a reload in between: the same handoff goes on, once the games are known', async () => {
  fresh(); let up = false; const a = page({ answers: () => false, silent: false }), o = order(12000); a.hand(o); await sleep(2500);
  assert.ok(a.mem.has(KEY), 'kept in the tab'); a.locksOf.end();
  fresh(); const b = page({ answers: () => up, silent: false, mem: new Map(a.mem), games: false }); b.reload(); await sleep(600);
  assert.equal(b.asked.size, 0); b.window.ARENA_GAMES_FULL = a.window.ARENA_GAMES_FULL; await sleep(1500); assert.match(b.cards[0].title, /Waiting for a game node/);
  up = true; for (let i = 0; i < 50 && !b.went.length; i++) await sleep(100);
  assert.equal(b.went.length, 1); assert.equal(b.went[0].h.entry, o.entryIdHex); assert.equal(b.moved, undefined); assert.equal(b.mem.has(KEY), false);
  fresh(); const d = page({ answers: () => true, mem: new Map([[KEY, JSON.stringify(order(15000))]]) }); d.reload(); await sleep(300);
  assert.equal(d.went.length, 1); assert.equal(d.mem.has(KEY), false, 'answered by the first ask after the reload: not opened again later');
  const c = page({ answers: () => true }); c.reload(); assert.equal(c.moved, true, 'nothing waited: as before');
});
test('#6734 the entry is kept before the first ask, and a reload in the first pass shows the card at once', async () => {
  fresh(); const a = page({ answers: () => false }), o = order(4500); const over = a.hand(o); await sleep(100); assert.ok(a.mem.has(KEY)); assert.equal(a.window.ARENA_HOSTER_WAITS(), true); assert.equal(a.cards.length, 0, 'no card for an answer that comes soon');
  const other = order(4000), b = page({ answers: () => false, games: false, mem: new Map([[KEY, JSON.stringify(other)]]) }); b.reload(); await sleep(100); assert.equal(b.cards.length, 1); assert.match(b.cards[0].title, /Waiting for a game node/);
  await sleep(2700); assert.equal(a.cards.length, 1, 'from 2.5 s on it is said'); await over; await sleep(500);   // (its asks end here: the pages of one test file share the client's module)
});
test('#6734 a reload while the seats still took the locks: the draw, the kept lock and then the game, with the same entry', async () => {
  fresh(); const drawn = [], o = order(30000, { committee: null, locking: true, threshold: undefined }), p = page({ answers: () => true, mem: new Map([[KEY, JSON.stringify(o)]]), drawn }); p.reload();
  for (let i = 0; i < 40 && !p.went.length; i++) await sleep(50);
  assert.deepEqual(drawn, [[RID, `the round of ${SEATS[0].endpoint}`, o.nodes]]); assert.deepEqual(p.locks, [[RID, o.sessionKeyPkcs8, 7, o.entryIdHex]]);
  assert.equal(p.went.length, 1, 'five of seven seats hold the lock, two are down'); assert.ok(p.held >= 5); assert.equal(p.went[0].h.entry, o.entryIdHex); assert.equal(p.mem.has(KEY), false); assert.equal(p.window.ARENA_HOSTER_WAITS(), false);
});
test('#6734 a duplicated tab opens nothing: not while the first waits, and not once it was sent to its node', async () => {
  fresh(); let up = false; const local = new Map(), tabs = browser(), o = order(9000), a = page({ answers: () => up, silent: false, local, locks: tabs.tab() }); a.hand(o); await sleep(500);
  const b = page({ answers: () => up, silent: false, local, mem: new Map(a.mem), locks: tabs.tab() }); b.reload(); await sleep(600); assert.match(b.cards[0].title, /open in another tab/); up = true;
  await sleep(2500); assert.equal(a.went.length, 1); a.locksOf.end(); await sleep(600);   // Next Block: the first tab goes to its node, its page and its lock end
  assert.deepEqual([a.went.length, b.went.length], [1, 0]); assert.equal(b.mem.has(KEY), false);
});
test('#6734 the first tab closed while it waited: the duplicate goes on with the entry', async () => {
  fresh(); let up = false; const local = new Map(), tabs = browser(), a = page({ answers: () => false, silent: false, local, locks: tabs.tab() }), o = order(12000); a.hand(o); await sleep(100);
  const b = page({ answers: () => up, silent: false, local, mem: new Map(a.mem), locks: tabs.tab() }); b.reload(); await sleep(700); assert.match(b.cards[0].title, /open in another tab/);
  a.locksOf.end(); up = true; for (let i = 0; i < 40 && !b.went.length; i++) await sleep(50); assert.equal(b.went.length, 1);
});
test('#6734 seven healthy hosters that answer after 2.5 s: let in before the stake, and found after it', async () => {
  fresh(); const p = page({ answers: () => true, slowMs: 2500 }), t0 = Date.now(), got = await p.hand(order(12000)); assert.equal(got.ok, true); console.log(`  found after ${((p.went[0].atMs - t0) / 1000).toFixed(1)} s`);
});
test('#6734 a browser whose locks answer with an error: the only tab opens its game', async () => {
  for (const request of [async () => { throw new DOMException('denied', 'SecurityError'); }, () => { throw new Error('no'); }]) { fresh(); const p = page({ answers: () => true, locks: { request } }); await p.hand(order(6000)); assert.equal(p.went.length, 1); }
});
test('#6734 a kept entry past its last moment, or of another account, opens nothing at the next load', async () => {
  const kept = (o) => new Map([[KEY, JSON.stringify(o)]]), keys = (mine) => ({ ARENA_HOSTED_SESSION_KEY: async (round, index, draw) => ({ pubHex: draw === 3 && mine ? '55'.repeat(32) : draw.toString(16).padStart(64, '0') }) });
  fresh(); const old = page({ answers: () => true, mem: kept(order(-3600000)) }); old.reload(); await sleep(300); assert.deepEqual([old.went.length, old.cards.length, old.moved, old.mem.has(KEY)], [0, 0, true, false]);
  const other = page({ answers: () => true, mem: kept(order(9000)), extra: keys(false) }); other.reload(); await sleep(500); assert.deepEqual([other.went.length, other.moved, other.mem.has(KEY)], [0, true, false]);
  const mine = page({ answers: () => true, mem: kept(order(15000)), extra: keys(true) }); mine.reload(); await sleep(500); assert.equal(mine.went.length, 1);
  const away = page({ answers: () => true, mem: kept(order(15000)), extra: { ...keys(false), ARENA_POCKET: { ready: async () => ({ ok: false }) } } }); away.reload(); await sleep(500); assert.equal(away.went.length, 1, 'a wallet frame that is not connected drops no entry');
  for (const from of ['window.ARENA_LOG_OUT = () => {', 'window.ARENA_DELETE_ACCOUNT = () => {']) assert.match(cut(from, '\n    };\n'.replace('    }', from.includes('LOG_OUT') ? '  }' : '    }')), /arena\.hoster\.wait\.v1/, from);
});
test('#6734 after a reload the lock is handed on only while the game can still load', async () => {
  for (const [ms, n] of [[19000, 0], [24000, 1]]) { fresh(); const p = page({ answers: () => true, drawn: [], mem: new Map([[KEY, JSON.stringify(order(ms, { committee: null, locking: true, threshold: undefined }))]]) }); p.reload(); await sleep(900); assert.equal(p.locks.length, n); assert.equal(p.went.length, 1); }
  const src = cut('      const handKept = ', '      const openKeptMove = '); let sent = 0, fetcher;
  const hand = new Function('C', 'window', 'fetch', 'console', `${src}; return handKept;`)({ keptLockHand: async (o) => { fetcher = o.fetcher; return {}; } }, { ARENA_KEPT_LOCK: () => null }, async () => { sent += 1; }, quiet);
  await hand({ round: RID, committee }, 'x', null, null, Date.now() + 200); await fetcher('u'); await sleep(250); await assert.rejects(fetcher('u'), /too late/); assert.equal(sent, 1);
});
test('#6779 reloaded while the entry was being posted: it goes in first, then the game opens; one no seat takes opens nothing', async () => {
  const kept = (o) => new Map([[KEY, JSON.stringify({ ...o, posting: 'ab' })]]), calls = [], says = (got) => ({ ARENA_ENTRY_AGAIN: async (w, needed, untilMs) => { calls.push([w.entryIdHex, needed, w.startByMs - untilMs]); await sleep(100); return got; } });
  fresh(); const o = order(24000), a = page({ answers: () => true, mem: kept(o), extra: says({ ok: true, locked: true }) }); a.reload(); await sleep(600); assert.deepEqual(calls, [[o.entryIdHex, 5, 20000]]); assert.equal(a.went.length, 1); assert.equal(a.went[0].h.entry, o.entryIdHex); assert.equal(a.locks.length, 0); assert.match(a.cards[0].lines[0].text, /^We are checking your entry\. Keep this tab open/);
  const c = page({ answers: () => true, mem: kept(order(24000)), extra: says({ ok: true, locked: false }) }); c.reload(); await sleep(900); assert.equal(c.locks.length, 1, 'the seats had the entry: its lock is handed on beside it'); assert.equal(c.went.length, 1);
  let reads = 0; const d = page({ answers: () => true, mem: kept(order(30000)), extra: says({ ok: true, locked: true }), roundRead: () => { reads += 1; if (reads < 3) throw new Error('no node holds the round'); } }); d.reload(); await sleep(3500); assert.equal(calls.length, 2, 'not said to be out while the round is not read'); await sleep(1300);
  assert.equal(calls.length, 3); assert.equal(calls[2][1], 5); assert.equal(d.went.length, 1);
  const late = page({ answers: () => true, mem: kept(order(15000)), extra: says({ ok: true, locked: false }) }); late.reload(); await sleep(600); assert.equal(calls[3][1], 0, 'too late: only asked who has it'); assert.equal(late.locks.length, 0);
  const b = page({ answers: () => true, mem: kept(order(24000)), extra: says({ ok: false, why: 'the round is closed' }) }); b.reload(); await sleep(600);
  assert.deepEqual([b.went.length, b.mem.has(KEY), b.moved], [0, false, true]); assert.match(b.cards.at(-1).title, /You are not in this round/); assert.match(b.cards.at(-1).lines.join(' '), /the round is closed .*Your stake was not played\. It comes back to your wallet by itself/);
});
test('#6734 a node found with little time left: the player is told before the game opens', async () => {
  fresh(); const o = order(5000), t0 = Date.now(), p = page({ answers: () => Date.now() - t0 > 2500, silent: false }); assert.equal((await p.hand(o)).ok, true);
  const last = p.cards.at(-1); assert.match(last.title, /starts very late/); assert.match(last.lines[0], /answered with [123] s left to start\. If the game does not load in time, your stake may be lost/); assert.ok(p.went[0].atMs > last.at);
});
test('#6734 while the entry waits the lobby joins nothing else', () => {
  const src = cut('          // NOT WHILE AN ENTRY OF THIS TAB WAITS', '          // THE LOBBY\'S OWN ROW'), said = [], window = { ARENA_HOSTER_WAITS: () => waits }; let waits = true;
  const tap = () => new Function('window', 'id', 'answer', `${src}; return 'joined';`)(window, RID, (ok, why) => { said.push(why); return ok; });
  assert.equal(tap(), false); assert.match(window.ARENA_JOIN.why, /still waiting for its game node\. Nothing was staked again/); waits = false; assert.equal(tap(), 'joined');
  const go = PAGE.slice(PAGE.indexOf('window.ARENA_HOSTED_GO = async')), at = (x) => { const i = go.indexOf(x); assert.ok(i > 0, x); return i; };
  assert.ok(at('await client.join(entry); } catch') < at('if (clients.length) keep({ ...going, locking:') && at('if (clients.length) keep({ ...going, locking:') < at('if (paidEntry && client.lockHanding) {'), 'kept before the locks are waited for');
});
test('#6734 an ordinary hand-over and a round not entered yet are as before: no card, no wait', async () => {
  fresh(); const p = page({ answers: () => true }); assert.equal((await p.hand(order(30000))).hoster.rank, 1); assert.equal(p.cards.length, 0);
  fresh(); const q = page({ answers: () => false, silent: false }), t0 = Date.now(), got = await q.hand(look({ entryCloseMs: Date.now() + 3000 }));
  assert.equal(got.ok, false); assert.ok(Date.now() - t0 < 3500); assert.match(q.cards[0].title, /No game node answers right now/);
});
test('#6734 the deadline is the seats\': the last tick whose first mark is no FORFEIT', () => {
  const c = { startTimeMs: 1797753780000n };
  for (const joinTick of [0, 1801]) { const by = H.handoffStartByMs(c, joinTick), tick = (ms) => Number(ticksForMs(BigInt(ms) - c.startTimeMs).ticks);
    const says = (t) => firstMarkOutcome({ joinTick, deadlineTicks: startDeadlineOf(c), firstMark: { tick: t } }).outcome;
    assert.equal(says(tick(by)), null); assert.equal(says(tick(by + 40)), 'FORFEIT'); }
});
// kanban #5988, live 2026-12-22 23:01Z: an Up or Down tap on a line full with its own start loads. All seven nodes answered later than 2 s, the page asked each once and
// ended on a card with nothing but "Back" for 40 minutes. No entry is out here: the game makes it later, so nothing but the two questions may be asked.
test('#5988 no entry yet, all seven answer after 3 s: the game opens', async () => {
  fresh(); const join = { round: RID, state: 'joining' }, p = page({ answers: () => true, slowMs: 3000, extra: { ARENA_JOIN: join } }), t0 = Date.now(), going = p.hand(look()); await sleep(2700); assert.match(join.lockWait, /Still looking for a game node/, 'said on the tile'); const got = await going;
  assert.equal(got.ok, true); assert.ok(Date.now() - t0 < 4500); assert.equal(join.lockWait, null); assert.equal(p.cards.length, 0, 'no page in between'); assert.equal(p.went[0].h.entry, null); assert.deepEqual([...p.asked].sort(), ['/hosting/ready', '/identity'], 'nothing is entered or staked');
});
test('#5988 rank 1 silent, rank 2 answers: under 1 s; both stand: rank 1, also when it is a little slower', async () => {
  fresh(); let t0 = Date.now(); const p = page({ answers: (n) => n !== RANKS[0].node }), got = await p.hand(look()); assert.equal(got.ok, true); assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  fresh(); const q = page({ answers: () => true, slowMs: (n) => (n === RANKS[0].node ? 520 : 50) }); assert.equal((await q.hand(look())).hoster.rank, 1);
  fresh(); const r = page({ answers: () => true, slowMs: (n) => (n === RANKS[0].node ? 220 : 0) }); assert.equal((await r.hand(look())).hoster.rank, 1);
});
test('#5988 all silent until the entry closes: plain words with "Try again", and the tap asks again', async () => {
  fresh(); const joined = [], old = []; let up = false, here = true; const p = page({ answers: () => up, extra: { ARENA_LOBBY_ACT: { join: (id) => old.push(id) }, ARENA_HOSTED_AGAIN: (...a) => { joined.push(a); if (here) p.again = p.hand(look()); return here; } } }), t0 = Date.now(), got = await p.hand(look({ entryCloseMs: t0 + 4000, stakeSats: 100 }));
  assert.equal(got.ok, false); assert.ok(Date.now() - t0 < 4600); const c = p.cards.at(-1); assert.deepEqual(c.buttons.map((b) => b.label), ['Try again', 'Back']); assert.match(c.lines.join(' '), /You are not in the round and nothing was staked/); assert.doesNotMatch(c.lines.join(' '), /identity|Rank/);
  up = true; await sleep(1500); c.buttons[0].onclick(); assert.deepEqual(joined, [[GAME, 100]], 'by the tile\'s own way, with its lead'); assert.deepEqual(old, [], 'never straight into the round that closes'); assert.equal((await p.again).ok, true); assert.equal(p.went.length, 1);
  here = false; c.buttons[0].onclick(); assert.match(p.cards.at(-1).lines.join(' '), /Tap the game to play the next one\. Nothing was staked/); assert.deepEqual(old, []); assert.match(PAGE, /Math\.min\(Date\.now\(\) \+ 30000, /, '30 s at most');
});
test('#5988 he went on to another round while it searched: nothing opens and nothing is said', async () => {
  fresh(); const extra = { ARENA_JOIN: { round: RID, state: 'joining' } }, p = page({ answers: () => true, slowMs: 1500, extra }), going = p.hand(look()); await sleep(300); p.window.ARENA_JOIN = { round: 'cc'.repeat(32), state: 'joining' };
  assert.equal((await going).ok, false); assert.deepEqual([p.went.length, p.cards.length], [0, 0]);
});
// last in this file: its pages go on asking the same seats after it
test('#6889 too few seats answered to tell if the entry is in: the words say so, until the needed seats took its lock', async () => {
  fresh();
  // the game is still looked for, and the words do not say "in" until the needed seats took the lock
  const words = async (ms) => { const u = page({ answers: () => false, mem: new Map([[KEY, JSON.stringify({ ...order(ms), posting: 'ab' })]]), extra: { ARENA_ENTRY_AGAIN: async () => ({ ok: true, locked: false, unsure: true }) } }); u.reload(); await sleep(1200); return u.cards[0].said.at(-1); };
  assert.match(await words(15000), /^Too few nodes answered to tell if your entry is in\. Keep this tab open/); assert.match(await words(24000), /^Your entry is in\. Keep this tab open/);
});

// ---- kanban #7557: the entry is in, and he waits for his start on the loading screen

const HERE_KEY = 'arena.hoster.open.v1';
/** The page's stay, with a screen and a clock that is off by `offMs`; `kept` what loadRound says of the files. */
function stays({ startIn = 36500, againMs = 0, offMs = 0, clock = { offMs, errMs: 0, seats: 5 }, screen = true, hidden = false, ...more } = {}) {
  const doc = Object.assign(new EventTarget(), { hidden, screen, getElementById: (id) => (id === 'arena-load' && doc.screen ? {} : null) }); globalThis.document = doc;
  const join = { round: RID, state: 'hosted' }, startMs = Date.now() + startIn, o = order(startIn + 15000), t0 = Date.now(), timers = [];
  const p = page({ answers: () => true, ...more, extra: { ARENA_JOIN: join, ARENA_FILES_FROM: { round: RID, origin: SEATS[0].endpoint, againMs }, addEventListener() {}, removeEventListener() {}, ...(more.extra || {}) }, client: { seatsClockOff: async () => clock, hostedStay: (x) => H.hostedStay({ ...x, every: (f, ms) => { const t = setInterval(f, ms); timers.push(t); return t; } }) } });
  /** The tab's page ends: nothing of it runs on, and its lock is free. */
  const end = () => { timers.forEach(clearInterval); p.locksOf.end(); };
  return { p, o, join, doc, startMs, end, stay: () => p.window.ARENA_HOSTED_STAY(o, startMs).then((why) => ({ why, ms: Date.now() - t0 })) };
}
const gone = () => { delete globalThis.document; };

test('#7557 he stays on the loading screen until shortly before his start, says so, and then goes to a node that answers then', async () => {
  fresh(); const s = stays({ startIn: 36500 }), over = s.stay(); await sleep(300);
  assert.deepEqual(s.join.entered, { startMs: s.startMs, offMs: 0 }); assert.equal(s.join.lockWait, H.HOSTED_STAY_WORDS); assert.equal(s.p.asked.size, 0, 'no node is asked before he goes: one that dies meanwhile is not chosen');
  const kept = JSON.parse(s.p.mem.get(KEY)); assert.equal(kept.entryIdHex, s.o.entryIdHex); assert.equal(kept.committee.length, 7, 'a reload has all it needs'); assert.equal(s.p.window.ARENA_HOSTER_WAITS(), true, 'no other round is joined under it');
  const got = await over; assert.equal(got.why, 'time'); assert.ok(got.ms >= 1200 && got.ms < 2300, `${got.ms} ms`); assert.equal(s.join.lockWait, null); assert.equal(s.p.cards.length, 0);
  assert.equal((await s.p.hand(s.o)).ok, true); assert.equal(s.p.went.length, 1); assert.equal(s.p.mem.has(KEY), false); assert.equal(s.p.window.ARENA_HOSTER_WAITS(), false); gone();
});
test('#7557 he goes at once: the start is near, the seats\' time is not known, they are ahead, the files may have to load again, or no screen', async () => {
  for (const [name, more, why] of [['near', { startIn: 34000 }, 'near'], ['running', { startIn: -10000 }, 'near'], ['no clock', { startIn: 90000, clock: null }, 'no clock'], ['this clock is 60 s slow', { startIn: 90000, offMs: 60000 }, 'time'],
    ['nobody knows how long the files take again', { startIn: 90000, againMs: null }, 'near'], ['30 s of files, 65 s to go', { startIn: 65000, againMs: 30000 }, 'near'], ['a tab nobody looks at', { startIn: 90000, hidden: true }, 'near'], ['no screen', { startIn: 90000, screen: false }, 'no screen']]) {
    fresh(); const s = stays(more), got = await s.stay(); assert.equal(got.why, why, name); assert.ok(got.ms < 600, `${name}: ${got.ms} ms`); gone(); }
});
test('#7557 the tab goes out of sight, or the screen is gone: he goes at once, on no timer', async () => {
  fresh(); let s = stays({ startIn: 90000 }), over = s.stay(); await sleep(400); s.doc.hidden = true; s.doc.dispatchEvent(new Event('visibilitychange')); const t0 = Date.now(); assert.equal((await over).why, 'hidden'); assert.ok(Date.now() - t0 < 50); gone();
  s = stays({ startIn: 90000 }); over = s.stay(); await sleep(300); s.doc.screen = false; assert.equal((await over).why, 'gone'); gone();
});
test('#7557 a phone that slept: the first look after it goes, whichever of the two clocks stood still', async () => {
  for (const which of ['now', 'steady']) { let d = 0, p = 0, look = null; const over = H.hostedStay({ leaveInMs: 60000, now: () => d, steady: () => p, every: (f) => { look = f; return 1; }, stop() {} });
    look(); if (which === 'now') d = 70000; else p = 70000; look(); assert.equal(await over, 'time'); }
  let d = 100000, look = null; const back = H.hostedStay({ leaveInMs: 60000, now: () => d, steady: () => 0, every: (f) => { look = f; return 1; }, stop() {} }); d = 0; look(); assert.equal(await back, 'time', 'the device\'s clock was set back');
});
test('#7557 a reload while he waits: the same entry goes to its game at once, one time', async () => {
  fresh(); const local = new Map(), tabs = browser(), s = stays({ startIn: 42000, local, locks: tabs.tab() }); s.stay(); await sleep(300); const mem = new Map(s.p.mem); s.end(); gone();
  fresh(); const b = page({ answers: () => true, mem, local, locks: tabs.tab() }); b.reload(); for (let i = 0; i < 30 && !b.went.length; i++) await sleep(50);
  assert.equal(b.went.length, 1); assert.equal(b.went[0].h.entry, s.o.entryIdHex); assert.equal(b.locks.length, 0, 'the seats have the lock: nothing is handed on again'); assert.equal(local.has(HERE_KEY), false);
});
test('#7557 the tab is closed while he waits: a new one opens his game, with the key made again from the wallet; none while the first lives, none for another account, none twice', async () => {
  const wallet = (mine) => ({ ARENA_HOSTED_SESSION_KEY: async (round, index, draw) => ({ pubHex: draw === 2 && mine ? '55'.repeat(32) : draw.toString(16).padStart(64, '0'), pkcs8Hex: '31'.repeat(48) }) });
  fresh(); const local = new Map(), tabs = browser(), s = stays({ startIn: 42000, local, locks: tabs.tab() }); s.stay(); await sleep(300);
  assert.ok(local.has(HERE_KEY)); assert.equal(local.get(HERE_KEY).includes(s.o.sessionKeyPkcs8), false, 'no key outside the tab');
  const open = (mine) => { const p = page({ answers: () => true, local, locks: tabs.tab(), extra: wallet(mine) }); p.reload(); return p; };
  const b = open(true); await sleep(2500); assert.deepEqual([b.went.length, b.cards.length, b.moved], [0, 0, true], 'the first tab has it'); s.end();
  for (let i = 0; i < 300 && !b.went.length; i++) await sleep(50);   // pages of the tests before this one still ask the same seats
  assert.equal(b.went.length, 1, JSON.stringify([b.cards.map((c) => [c.title, c.lines]), [...b.asked], [...b.mem.keys()], [...local.keys()]])); assert.equal(b.went[0].h.entry, s.o.entryIdHex); assert.equal(b.went[0].h.session, '31'.repeat(48)); assert.equal(local.has(HERE_KEY), false); b.locksOf.end();
  local.set(HERE_KEY, JSON.stringify({ ...s.o, sessionKeyPkcs8: null })); const again = open(true); await sleep(2500); assert.equal(again.went.length, 0, 'it was sent to its node'); again.locksOf.end();
  local.set(HERE_KEY, JSON.stringify({ ...order(60000), sessionKeyPkcs8: null })); const other = open(false); await sleep(2500); assert.equal(other.went.length, 0); gone();
});
test('#7557 an entry the seats have not taken yet, or of a game that loads after its stake, is this tab\'s alone; signing out takes the record with it', () => {
  const local = new Map(), p = page({ answers: () => true, local }); p.window.ARENA_HOSTER_KEEP({ ...order(30000), posting: 'ab' }); assert.equal(local.has(HERE_KEY), false); assert.ok(p.mem.has(KEY));
  const q = page({ answers: () => true, local, client: { loadsFirst: () => false } }); q.window.ARENA_HOSTER_KEEP(order(30000)); assert.equal(local.has(HERE_KEY), false);
  p.window.ARENA_HOSTER_KEEP(order(30000)); assert.ok(local.has(HERE_KEY)); p.window.ARENA_HOSTER_KEEP(null); assert.equal(local.has(HERE_KEY), false);
  for (const from of ['window.ARENA_LOG_OUT = () => {', 'window.ARENA_DELETE_ACCOUNT = () => {']) assert.match(cut(from, from.includes('LOG_OUT') ? '\n  };\n' : '\n    };\n'), /arena\.hoster\.open\.v1/, from);
});
test('#7557 the entry of a closed tab takes no tab away from a stake that goes out in it, and is opened once that join is refused', async () => {
  fresh(); globalThis.document = { hidden: false, getElementById: () => null }; const o = order(30000), local = new Map([[HERE_KEY, JSON.stringify({ ...o, sessionKeyPkcs8: null })]]), join = { round: 'ee'.repeat(32), state: 'joining', locking: true };
  const p = page({ answers: () => true, local, extra: { ARENA_JOIN: join, ARENA_HOSTED_SESSION_KEY: async () => ({ pubHex: '55'.repeat(32), pkcs8Hex: '31'.repeat(48) }) } }); p.reload();
  await sleep(4000); assert.deepEqual([p.went.length, p.mem.has(KEY)], [0, false]); join.state = 'hosted'; await sleep(1500); assert.equal(p.went.length, 0);
  join.state = 'refused'; for (let i = 0; i < 200 && !p.went.length; i++) await sleep(50); assert.equal(p.went.length, 1); assert.equal(p.went[0].h.entry, o.entryIdHex); p.locksOf.end(); gone();
});
test('#7557 an entry waiting in another tab of the same wallet holds back a second round here; another wallet\'s, one that was sent, one that is over, none', async () => {
  fresh(); const local = new Map(), seed = (x) => new Map([['arena.player.seed', x.repeat(64)]]), at = (mem, extra) => page({ answers: () => true, local, mem, extra }).window;
  const a = at(seed('a')), b = at(seed('a')), c = at(seed('c')), none = at(new Map()), o = order(30000); assert.equal(b.ARENA_HOSTER_WAITS(), false); a.ARENA_HOSTER_KEEP(o);
  assert.deepEqual([a, b, c, none].map((w) => w.ARENA_HOSTER_WAITS()), [true, true, false, false]); assert.deepEqual([a, b].map((w) => w.ARENA_HOSTER_WAITS(true)), [true, false], 'the tab\'s own'); assert.equal(local.get(HERE_KEY).includes('a'.repeat(17)), false);
  const kept = local.get(HERE_KEY); local.set(HERE_KEY, JSON.stringify({ ...JSON.parse(kept), startByMs: Date.now() - 1 })); assert.equal(b.ARENA_HOSTER_WAITS(), false); local.set(HERE_KEY, kept); assert.equal(b.ARENA_HOSTER_WAITS(), true);
  a.ARENA_HOSTER_KEEP(null); assert.equal(b.ARENA_HOSTER_WAITS(), false); const pocket = { ARENA_POCKET: {} }, x = at(seed('1'), pocket), y = at(seed('2'), pocket); x.ARENA_HOSTER_KEEP(order(30000)); assert.equal(y.ARENA_HOSTER_WAITS(), true, 'the wallet in its frame is the browser\'s one');
});
test('#7557 a device 60 s fast whose offset came too late for the check before the lock: the search for a node has the real time left, after a reload too', async () => {
  for (const reload of [false, true]) {
    fresh(); const s = stays({ startIn: 36000, offMs: -60000, slowMs: 2600 }), over = s.stay(); await sleep(100); const kept = s.p.mem.get(KEY); s.doc.hidden = true; s.doc.dispatchEvent(new Event('visibilitychange')); await over;
    if (!reload) { const h = await s.p.hand({ ...s.o, startByMs: Date.now() - 20000 }); assert.equal(h.ok, true, h.why); assert.equal(s.p.went.length, 1); s.end(); gone(); continue; }
    assert.equal(Math.round((JSON.parse(kept).startByMs - s.o.startByMs) / 1000), 60, 'counted in once'); s.end(); gone(); fresh();
    const b = page({ answers: () => true, slowMs: 2600, mem: new Map([[KEY, JSON.stringify({ ...JSON.parse(kept), startByMs: Date.now() + 20000 })]]) }); b.reload(); for (let i = 0; i < 160 && !b.went.length; i++) await sleep(50); assert.equal(b.went.length, 1); b.locksOf.end();
  }
});
test('#7557 the screen stays on for the wait alone; a browser that refuses changes nothing', async () => {
  const log = [], grant = (ms) => ({ request: async (kind) => { log.push(kind); await sleep(ms); return { release: async () => { log.push('released'); } }; } });
  for (const [wakeLock, want] of [[grant(0), ['screen', 'released']], [grant(500), ['screen', 'released']], [{ request: async () => { throw new Error('NotAllowedError'); } }, []], [{ request: () => { throw new Error('no'); } }, []]]) {
    fresh(); log.length = 0; const s = stays({ startIn: 35500, wakeLock }), over = s.stay(); await sleep(100); assert.equal(log.includes('released'), false); assert.equal((await over).why, 'time'); await sleep(600); assert.deepEqual(log, want); s.end(); gone(); }
  fresh(); log.length = 0; const s = stays({ startIn: 34000, wakeLock: grant(0) }); await s.stay(); assert.deepEqual(log, [], 'no wait, no lock'); s.end(); gone();
});
test('#7557 a tab opened before the entry was made reopens it too, once a tap there is held back by it; two taps open it once', async () => {
  fresh(); globalThis.document = { hidden: false, getElementById: () => null }; const local = new Map(), p = page({ answers: () => true, local, extra: { ARENA_HOSTED_SESSION_KEY: async () => ({ pubHex: '55'.repeat(32), pkcs8Hex: '31'.repeat(48) }) } }); p.reload(); await sleep(100);
  local.set(HERE_KEY, JSON.stringify({ ...order(30000), sessionKeyPkcs8: null, wallet: 'x' })); await sleep(2000); assert.equal(p.went.length, 0);
  const at = PAGE.indexOf("code: 'entry-waiting'"); assert.match(PAGE.slice(at - 200, at), /ARENA_HOSTER_REOPEN_NOW\(\);/); p.window.ARENA_HOSTER_REOPEN_NOW(); p.window.ARENA_HOSTER_REOPEN_NOW();
  for (let i = 0; i < 200 && !p.went.length; i++) await sleep(50); await sleep(2000); assert.equal(p.went.length, 1); p.locksOf.end(); gone();
});

// kanban #7655: the lobby loaded the small files from the node that delivered them; its page finds them only there
test('#7655 the node that gave the files hosts, whatever its rank; also after a reload; one that is gone is passed over; another round\'s word counts nothing', async () => {
  const gave = (round, i) => ({ ARENA_FILES_FROM: { round, origin: RANKS[0].origin, host: RANKS[i].origin, againMs: 0 } });
  fresh(); const p = page({ answers: () => true, extra: gave(RID, 3) }); assert.equal((await p.hand(order(30000))).hoster.rank, RANKS[3].rank); assert.deepEqual(p.went[0].h.committee.map((x) => x.node), RANKS.map((x) => x.node), 'the committee stays in the draw\'s order');
  fresh(); const near = page({ answers: () => true, slowMs: (n) => (n === RANKS[3].node ? 900 : 100), extra: gave(RID, 3) }); assert.equal((await near.hand(order(30000))).hoster.rank, RANKS[3].rank, 'a little later than the others');
  fresh(); const gone = page({ answers: (n) => n !== RANKS[3].node, extra: gave(RID, 3) }), t0 = Date.now(); assert.equal((await gone.hand(order(30000))).hoster.rank, RANKS[0].rank); assert.ok(Date.now() - t0 < 3000);
  fresh(); const other = page({ answers: () => true, extra: gave('cd'.repeat(32), 3) }); assert.equal((await other.hand(order(30000))).hoster.rank, RANKS[0].rank);
  fresh(); let up = false; const a = page({ answers: () => up, silent: false, extra: gave(RID, 3) }); a.hand(order(12000)); await sleep(300); const kept = new Map(a.mem); a.locksOf.end();
  const b = page({ answers: () => true, mem: kept }); b.reload(); for (let i = 0; i < 60 && !b.went.length; i++) await sleep(50); assert.equal(b.went[0].origin, RANKS[3].origin); up = true;
});

// kanban #7690, live seats 2026-12-26 23:04Z: lobby at seat 2, files and host seat 6: the game asked seat 2 for 28 MB after the stake and did not start in time. The game's own reader of the address, as it is frozen in the
// version the seats serve, says where it asks first; what is not there it asks its hoster for. kanban #7712: Next Block moves itself to the next node with this address's query, and the browser keeps the files under the
// dead node's address
test('#7690, #7712 the game asks for its files where the lobby loaded them, also when that seat hosts it, and after that seat died', async () => {
  const shell = readFileSync(new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
  const fn = (name) => { const a = shell.indexOf('  function ' + name + '('); assert.ok(a > 0, name); return shell.slice(a, shell.indexOf('\n  }\n', a) + 5); };
  const { lobbyOriginOf, filesFrom } = new Function(fn('lobbyOriginOf') + fn('doorOf') + fn('filesFrom') + 'return { lobbyOriginOf, filesFrom };')(), LOBBY = 'https://s.example';
  const askedFirst = (url, own, referrer) => { const lobby = lobbyOriginOf({ here: url, ancestors: [], referrer }); return (lobby ? filesFrom(lobby, own, []) : filesFrom(own, null, []))[0]; };
  // how the page leaves for the game, by its own goHosted: the referrer the next page reads
  const left = (url, origin) => {
    const got = {}, go = (u, referrer) => Object.assign(got, { url: u, referrer });
    const doc = { createElement: () => { const a = { click: () => go(a.href, a.rel === 'noreferrer' ? '' : LOBBY + '/') }; return a; } };
    new Function('window', 'C', 'location', 'document', 'gameOfHandoff', 'playFrame', cut('      const goHosted = ', '      // kanban #6029: the round') + 'return goHosted;')(
      {}, { frameSpeaks: () => false }, { assign: (u) => go(u, LOBBY + '/') }, doc, () => null, null)(url, origin, {});
    assert.equal(got.url, url);
    return got;
  };
  for (const [files, host] of [[3, 3], [0, 0], [2, 3]]) { fresh(); const p = page({ answers: () => true, extra: { ARENA_FILES_FROM: { round: RID, origin: RANKS[files].origin, host: RANKS[host].origin, againMs: 0 } } }); assert.equal((await p.hand(order(30000))).hoster.origin, RANKS[host].origin);
    const { url, origin } = p.went[0], what = `files at ${files}, host ${host}: ${url.replace(/#.*/, '')}`, { referrer } = left(url, origin);
    assert.equal(askedFirst(url, origin, referrer), RANKS[files].origin, what);
    assert.equal(referrer, files === host ? '' : LOBBY + '/', what);   // only the hoster's own files are asked for without the lobby's referrer
    assert.equal(askedFirst(url.replace(origin, RANKS[1].origin), RANKS[1].origin, origin + '/'), RANKS[files].origin, 'moved, ' + what); }
  fresh(); const home = page({ answers: () => true, extra: { ARENA_FILES_FROM: { round: 'cd'.repeat(32), origin: RANKS[3].origin, host: RANKS[3].origin, againMs: 0 } } }); await home.hand(order(30000)); assert.doesNotMatch(home.went[0].url, /files=/, 'another round\'s word counts nothing');
});
test('#7712 after a reload in the wait the game is still told where its files came from; a seat that is not of the round is not named', async () => {
  fresh(); const mem = new Map(), o = order(30000), p = page({ answers: () => true, mem, extra: { ARENA_FILES_FROM: { round: RID, origin: RANKS[2].origin, host: RANKS[3].origin, againMs: 0 } } }); p.window.ARENA_HOSTER_KEEP(o);
  const kept = JSON.parse(mem.get(KEY)); assert.equal(kept.filesHost, RANKS[3].origin);
  fresh(); const q = page({ answers: () => true, mem }); await q.hand(kept); assert.match(q.went[0].url, new RegExp('files=' + encodeURIComponent(RANKS[2].origin) + '#'));
  fresh(); const r = page({ answers: () => true }); await r.hand({ ...kept, filesAt: 'https://elsewhere.example' }); assert.doesNotMatch(r.went[0].url, /files=/);
});
