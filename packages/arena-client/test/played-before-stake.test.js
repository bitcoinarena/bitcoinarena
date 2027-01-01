// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO STAKE IS LOCKED IN A BACKUP GRID'S ROUND WHOSE PRIMARY IS PLAYED (preview 2026-12-23 03:18:21Z, Next Block, round 547d83a0: the page's list still said the backup is played, 100 sat were
// locked, and a seat refused the entry: "this window is played on its primary grid, whose committee is drawn (the backup rule)"). A backup is played until its primary has its certificate, so the
// seats' word turns within seconds; the lobby's list (#6024) is read once a window of 45 s, and a seat keeps the word in its list up to 30 s (server.js PLAYED_KEPT_MS) while its entry door
// judges afresh. The stand-in seats here do the same: `words(i)` what seat i's list says, `door(i)` what its doors would do now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as H from '../src/handoff.js';
import { fetchLobby, forgetSkippedNodes, lobbyRowNotOffered } from '../src/lobby.js';
import { handoutRefusalWords, keepRoundContract } from '../src/join.js';
import { forgetProofs, identityProofDigest } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
const P = await import('../src/played-now.js').catch(() => ({}));   // (not there before)

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, `index.html has no "${a.trim().slice(0, 60)}"`); return PAGE.slice(i, PAGE.indexOf(b, i)); };
const hex = (u) => Buffer.from(u).toString('hex'), U8 = (h) => Uint8Array.from(Buffer.from(h, 'hex')), G = '11'.repeat(32), FED = 'b1'.repeat(32), BACKUP = '0b'.repeat(32), PRIMARY = 'fa'.repeat(32), NEXT = 'fe'.repeat(32), T0 = 1800000000000;
const SECRETS = Array.from({ length: 14 }, (_, i) => new Uint8Array(32).fill(0x41 + i)), ALL = SECRETS.map((s) => schnorr.getPublicKey(s)), keys = ALL.slice(0, 7), nodes = keys.map((_, i) => `https://s${i + 1}.example`), listed = ALL.map((_, i) => `https://s${i + 1}.example`);
const contract = (at) => ({ seriesId: new Uint8Array(32).fill(9), roundIndex: 0, gameId: U8(G), nodes: keys, gameVerifySlots: 7, settlementSlots: 7, simCoreHash: new Uint8Array(32).fill(1), networkId: new Uint8Array(32), federationId: U8(FED),
  committeeTimeMs: BigInt(at - 3600000), startTimeMs: BigInt(at + 105000), entryCloseMs: BigInt(at + 150000), blockTicks: 900, stakeMsat: 100000n, protocolVersion: 41 });
/** Seven seats and seven more of another committee. A door answers as arena-node does: 409 offered, 400 for the empty body of a round it refuses, whatever the reason. */
const seats = ({ at, words, door = words, primary = () => false, late = 0, asked = [] }) => async (u, o = {}) => {
  const url = new URL(u), i = Number(url.hostname.split('.')[0].slice(1)) - 1, k = url.pathname; asked.push(`${o.method || 'GET'} ${k}`);
  if (k === '/identity') { const n = U8(url.searchParams.get('nonce')); return Response.json({ node: hex(ALL[i]), sig: hex(schnorr.sign(identityProofDigest(n), SECRETS[i])), at: url.host, atSig: hex(schnorr.sign(identityBoundDigest(n, url.host), SECRETS[i])) }); }
  if (late) await new Promise((go) => setTimeout(go, late));
  if (k === '/refused-lock') { const d = i < 7 ? door(i) : true; if (d === 'silent') throw new Error('late'); if (d === 'unknown') return new Response('this node holds no such round', { status: 404 }); if (d === 'busy') return new Response('Bad Gateway', { status: 502 });
    assert.ok(o.method === 'POST' && !o.body); return d ? new Response('this signer node offers that round and its entries are not closed long enough: a stake in it is entered', { status: 409 }) : new Response('that is not a lock: Unexpected end of JSON input', { status: 400 }); }
  const w = words(i); if (w === 'silent') throw Object.assign(new Error('late'), { silent: true });
  const now = () => at + 45000 * Math.floor((Date.now() - at) / 45000);
  const row = (id, more) => { const f = { phase: 'open', assignedHere: true, joined: 0, playing: 0 }; return { id, ...f, free: false, game: { id: G }, entryCloseMs: String(at + 150000), committee: { drawn: true, seated: { game: true, settlement: true } }, ...more, sig: hex(schnorr.sign(lobbyListingId({ roundId: U8(id), nodePubkey: ALL[i], nowMs: BigInt(now()), ...f }), SECRETS[i])) }; };
  return new Response(JSON.stringify({ node: hex(ALL[i]), nowMs: String(now()), rounds: [row(BACKUP, { backup: true, played: w }), ...(primary() ? [row(PRIMARY, { backup: false, played: true })] : [])] }));
};
const verify = (g, m, k) => schnorr.verify(g, m, k);

test('the lobby\'s list: one seat, read every four seconds, says it turned, and the others are asked; a backup that stays played costs no more reads', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: T0 }); forgetSkippedNodes();
  for (const id of [BACKUP, PRIMARY]) keepRoundContract(id, contract(T0), nodes[0]);
  let turned = false; const urls = [], f = seats({ at: T0, words: () => !turned, primary: () => turned }), fetcher = async (u, o) => { urls.push(u); return f(u, o); };
  const read = async () => { const p = fetchLobby({ nodes, preferGames: [G], fetcher, steady: true, verify }); for (let i = 0; i < 40; i++) await new Promise((go) => setImmediate(go)); const g = await p; return g.rows.find((r) => r.id === BACKUP); };
  assert.equal(lobbyRowNotOffered(await read()), null, 'the backup is played as long as its primary has no certificate'); urls.length = 0;
  for (let i = 0; i < 40; i++) { t.mock.timers.tick(1000); await read(); }
  const whole = urls.filter((u) => /next=8/.test(u)).length; console.log(`  FACTS 40 s of a backup that stays played: ${whole} whole lists, ${urls.filter((u) => /next=1/.test(u) && !/games=0{64}/.test(u)).length} short ones, all of one seat`); assert.equal(whole, 0);
  turned = true; let s = 1; for (; s < 60; s++) { t.mock.timers.tick(1000); if (lobbyRowNotOffered(await read()) === 'not played') break; }
  console.log(`  FACTS the page's list says "not played" ${s} s after the seats' lists do`); assert.ok(s < 8, `${s} s`);
});

test('what the round\'s own seats would do now: three that refuse are enough, two lying ones are not; silence, other seats and other answers decide nothing', async () => {
  const ask = async (w, o = {}) => { forgetProofs(); return (await P.playedNow({ roundIdHex: BACKUP, contract: contract(Date.now()), nodes: [...listed, 'https://s1.example/again'], verify, ms: 300, fetcher: seats({ at: Date.now(), words: () => true, door: (i) => w[i], late: 5, ...o }) })).played; };
  const y = true, n = false, S = 'silent', u = 'unknown', b = 'busy';
  assert.equal(await ask([n, n, n, n, n, n, n]), false); assert.equal(await ask([y, y, y, y, y, y, y]), true); assert.equal(await ask([n, n, n, y, y, y, y]), false); assert.equal(await ask([n, n, y, y, y, y, y]), true);
  for (const w of [[S, S, S, S, S, S, S], [u, u, u, u, u, u, u], [b, b, b, b, b, b, b], [y, y, y, y, S, S, S], [n, n, S, S, S, S, S], [n, n, y, y, u, b, S]]) assert.equal(await ask(w), null, w.join(' '));
  // a contract without seat keys, or with too few: not known, never a no
  for (const named of [undefined, [], keys.slice(0, 3)]) assert.equal((await P.playedNow({ roundIdHex: BACKUP, contract: { ...contract(Date.now()), nodes: named }, nodes: listed, verify, ms: 300, fetcher: seats({ at: Date.now(), words: () => true, door: () => false }) })).played, null);
  assert.equal(await P.seatTakesRound('https://x', BACKUP, { fetcher: async () => new Response('a proxy says no', { status: 400 }) }), null);
});

// the page's own lines between the start of a paid join and its lock
const join = async ({ words = () => true, door = words, late = 0, reuse = null, backup = false }) => {
  forgetProofs(); const at = Date.now(), log = [], window = { ARENA_CURVE: { verify }, ARENA_LOBBY_ROWS: [{ id: BACKUP, said: [{ counts: true, ...(backup ? { backup: true } : {}) }] }] }, C = { ...P, lobbyAskNow: () => { window.asked = true; } }, fetcher = seats({ at, words, door, late });
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; };
${cut('    window.ARENA_MARK_NOT_PLAYED = ', '    function hostedGameLobby(game) {')}${cut('      let playedAsk = null;', '      // PLAY IS NEVER REFUSED FOR WANT')}\nawait taken();\n${cut('        if (!reuse) { const no = await notPlayed();', '        if (ARENACLIENT.roundLocks(named.round)) {')}\nlock();`;
  // the page's own timers, noted: how long it says it waits for the answer, and whether that time ran out. A measured time says more about the machine's load than about the page (kanban #7937)
  const waits = [], timer = (f, ms) => { const w = { ms, fired: false }; waits.push(w); return setTimeout(() => { w.fired = true; f(); }, ms); };
  let locks = 0; await new (Object.getPrototypeOf(async () => {}).constructor)('window', 'ARENACLIENT', 'named', 'pays', 'reuse', 'fetch', 'console', 'taken', 'lock', 'setTimeout', src)(window, C, { roundIdHex: BACKUP, round: contract(at), nodes: listed }, true, reuse, fetcher, { log: (s) => log.push(s) }, () => new Promise((go) => setTimeout(go, 100)), () => { locks += 1; }, timer);
  return { locks, why: window.ARENA_JOIN_REFUSED, marked: !!(window.ARENA_NOT_PLAYED && window.ARENA_NOT_PLAYED.has(BACKUP)), waits: waits.map((w) => ({ ...w })) };
};
test('the seats\' lists keep the old word 30 s, their doors do not: nothing is locked; a round that is played is not held up', async () => {
  const no = await join({ words: () => true, door: () => false, backup: true }); assert.equal(no.locks, 0, 'the stake was locked'); assert.match(no.why, /^this round takes no stake right now\. Nothing was locked, your sats stay in your wallet$/); assert.equal(no.marked, true);
  const yes = await join({}); assert.equal(yes.locks, 1); assert.deepEqual(yes.waits, [{ ms: P.PLAYED_WAIT_MS, fired: false }], 'a round that is played was held up'); assert.equal(yes.marked, false);
  assert.equal((await join({ door: () => false, reuse: {} })).locks, 1, 'a stake already locked goes on');
});
test('the answer is waited for: up to 4 s for a round listed as a backup, 1.5 s for any other; seats that do not say it are no reason', async () => {
  assert.deepEqual([P.PLAYED_WAIT_MS, P.PLAYED_WAIT_BACKUP_MS], [1500, 4000]);
  const slow = await join({ door: () => false, late: 2500, backup: true }); assert.equal(slow.locks, 0, 'a backup was staked in before its seats had answered'); assert.deepEqual(slow.waits, [{ ms: P.PLAYED_WAIT_BACKUP_MS, fired: false }]);
  for (const [backup, ms] of [[false, P.PLAYED_WAIT_MS], [true, P.PLAYED_WAIT_BACKUP_MS]]) { const mute = await join({ late: 9000, backup }); assert.equal(mute.locks, 1); assert.deepEqual(mute.waits, [{ ms, fired: true }]); }
});
test('Rock Paper Scissors: the wait comes before the last look at the table and the close, not between it and the lock', () => {
  const ask = PAGE.lastIndexOf('await notPlayed()'), recheck = PAGE.indexOf('await ARENACLIENT.h2hLockRecheck({ stake,'), lock = PAGE.indexOf('const made = await ARENACLIENT.lockStake('); assert.ok(ask > 0 && ask < recheck && recheck < lock);
});

// the tile of Next Block, whose tap stakes
function el(tag = 'div') {
  const e = { tag, children: [], dataset: {}, style: {}, on: {}, _t: '', classes: new Set(), setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
    classList: { add: (c) => e.classes.add(c), remove: (c) => e.classes.delete(c), contains: (c) => e.classes.has(c), toggle: (c, on) => { (on === undefined ? !e.classes.has(c) : on) ? e.classes.add(c) : e.classes.delete(c); } },
    set className(v) { e.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }, get className() { return [...e.classes].join(' '); }, get textContent() { return e._t + e.children.map((c) => c.textContent).join(''); }, set textContent(v) { e._t = String(v); e.children = []; },
    get firstChild() { return e.children[0]; }, get lastChild() { return e.children.at(-1); }, appendChild: (x) => e.append(x), append: (...xs) => { for (const x of xs) { x.parent = e; e.children.push(x); } }, remove: () => { if (e.parent) e.parent.children = e.parent.children.filter((x) => x !== e); },
    all: () => e.children.flatMap((c) => [c, ...c.all()]), querySelector: (q) => e.querySelectorAll(q)[0] || null, closest: () => (e.classes.has('tile') ? e : null), addEventListener: (k, f) => { (e.on[k] ||= []).push(f); },
    querySelectorAll: (q) => e.all().filter((x) => q.split(' ').at(-1).split('.').every((p, i) => (i === 0 ? !p || x.tag === p : x.classes.has(p)))) };
  return e;
}
function tile(rows) {
  const games = el(), list = el(); list.className = 'list'; const why = el(); why.className = 'why'; games.append(el('h2'), list, why); const mine = el('button'); mine.className = 'tile game'; mine.dataset.game = G; mine.dataset.stake = '100'; list.append(mine);
  const p = { now: T0, joined: [], ticks: [], mine }, document = { getElementById: (x) => (x === 'arena-games' ? games : null), createElement: el, querySelectorAll: () => [mine], body: el(), addEventListener() {}, removeEventListener() {} };
  const ARENACLIENT = { ...H, ...P, toHex: hex, loadsFirst: null, roundTakesStake: null, hostedEntryLead: null, handoffEntersInGame: () => false, lobbyStakeSats: () => 100, handoffReturned: () => false, hostedPick: (r, o) => H.hostedPick(r, { nowMs: p.now, ...o }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: p.now }) };
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HOSTED_QUIET: G, ARENA_GAME_FAMILY: [], ARENA_LOBBY_ROWS: rows, ARENA_JOIN: null, ARENA_WALLET_BALANCE: { sats: 3000 }, ARENA_HOSTED_READY: () => ({ go: true, why: '' }), ARENA_PAID_PICK: (x) => ({ id: x, why: '' }), ArenaText: { say: (e, s) => { if (e) e.textContent = s; } }, addEventListener() {},
    ARENA_LOBBY_ACT: { join: (x) => { p.joined.push(x); window.ARENA_JOIN = { round: x, state: 'joining', stage: '' }; } } };
  const box = { window, document, ARENACLIENT, rowHosted: () => true, console: { log() {}, warn() {} }, Date: { now: () => p.now }, setInterval: (f) => { p.ticks.push(f); return 1; }, clearInterval() {}, setTimeout: (f) => f(), URLSearchParams, Promise, Uint8Array, fetch: async () => { throw new Error('no net'); },
    location: { search: '?game=x', pathname: '/site/', origin: 'https://s', hash: '', reload() {} }, history: { replaceState() {}, state: null }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  box.globalThis = box; vm.createContext(box); vm.runInContext(cut('    function tileOf(game) {', '    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;') + '\nthis.go = hostedGameLobby;', box);
  box.go({ id: G, name: 'nextblock', title: 'Next Block', versions: [G], manifest: { requiredProtocolVersion: 40, resultType: 1 } });
  p.step = (n = 1) => { for (let i = 0; i < n; i++) { p.now += 1000; for (const f of p.ticks) f(); } }; p.refuse = (w) => { Object.assign(window.ARENA_JOIN, { state: 'refused', why: w }); p.step(2); }; p.tap = () => (games.on.click || []).forEach((f) => f({ target: mine })); p.step();
  return p;
}
const row = (id, left) => ({ id, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: T0 + left, startTimeMs: T0 + left - 45000, contract: { gameId: U8(G), protocolVersion: 42 }, raw: {}, said: [] });
const KEPT = 'this round takes no stake right now. Nothing was locked, your sats stay in your wallet', PRIMARY_RULE = 'the node refused the entry: entry refused: this window is played on its primary grid, whose committee is drawn (the backup rule, §5A.5)';
test('kept back before the lock, the tile takes the round of the same window that is played, by itself, once', () => {
  const p = tile([row(BACKUP, 150000), row(PRIMARY, 150000), row(NEXT, 240000)]); assert.deepEqual(p.joined, [BACKUP]);
  p.refuse(KEPT); assert.deepEqual(p.joined, [BACKUP, PRIMARY]); p.step(20); assert.equal(p.joined.length, 2); p.refuse(KEPT); p.step(5); assert.equal(p.joined.length, 2, 'a second round by itself');
});
test('#8411 refused at the handout, the tile joins the round that is played, by itself, once', () => {
  const p = tile([row(BACKUP, 150000), row(PRIMARY, 150000), row(NEXT, 240000)]), words = handoutRefusalWords({ reason: 'notplayed' }); assert.deepEqual(p.joined, [BACKUP]);
  p.refuse(words); assert.deepEqual(p.joined, [BACKUP, PRIMARY]); p.step(20); assert.equal(p.joined.length, 2); p.refuse(words); p.step(5); assert.equal(p.joined.length, 2, 'a second round by itself');
});
test('the seats refuse it for another reason and no other round of that window is there: said as it is, nothing is joined without a tap', () => {
  const p = tile([row(BACKUP, 150000), row(NEXT, 240000)]); p.refuse(KEPT); p.step(10); assert.deepEqual(p.joined, [BACKUP]); assert.match(p.mine.textContent, /this round takes no stake right now\. Nothing was locked.*Tap to try again/); assert.doesNotMatch(p.mine.textContent, /another table/);
  p.tap(); p.step(); assert.deepEqual(p.joined, [BACKUP, NEXT]);
});
test('refused by a seat after all: the next tap takes the right round, never the same one; a round played after all may be offered again', () => {
  const p = tile([row(BACKUP, 150000), row(PRIMARY, 150000), row(NEXT, 240000)]); p.refuse(PRIMARY_RULE); assert.deepEqual(p.joined, [BACKUP], 'no second stake without a tap'); p.tap(); p.step(); assert.deepEqual(p.joined, [BACKUP, PRIMARY]);
  const q = tile([row(BACKUP, 300000)]); q.refuse(PRIMARY_RULE); q.tap(); q.step(20); assert.equal(q.joined.length, 1); q.step(65); assert.deepEqual(q.joined, [BACKUP, BACKUP], 'its primary never came, and it is not offered');
});
