// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7586: a game that comes late is the same to a seat as one hosted at the start. What the seat decided or remembered about a
// round or a series while the game was off is asked again once it is hosted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { nextblockGameIds } from '../src/round.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { packageOf, installPackage, loadInstalled } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { seriesLineOf } from '../src/series-line.js';
import { networkPackageOf } from '../src/network-check.js';
import { inviteForGuardians } from '../src/invite.js';
import { lockRound, lockAndPlay, curve } from './lock-round-fixture.js';
import { b32, opts, contractFor, presentDay } from './window-fixture.js';
import { askedAgain } from './asked-again.js';
import { skipTo, testNow } from './test-clock.js';
import { testGame, testHeadToHeadGame } from './plugins/sign.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { TALLY, TALLY_CORE_HASH, TALLY_CONFIG_HASH } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesTemplate, genesisSeriesStart, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { AUDITOR_VERSION, LOCK_SET_VERSION, OBJECTION_WINDOW_H2H_REGTEST_MS } from '../../arena-protocol/src/constants.js';
import { LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } from '../../arena-protocol/src/lock-set.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';

const RPS_HEX = toHex(RPS_GAME_ID);
const url = (d, p) => `http://127.0.0.1:${d.port}${p}`;
const get = async (d, p) => (await fetch(url(d, p))).json();
const nap = () => new Promise((ok) => setTimeout(ok, 50));
// 75 s: a late game is asked again at once, but each ask has the seat's 1.5 s for the load, and a machine that stands still cuts many in a row (30 seen)
async function until(what, ask, tries = 1500) {
  for (let i = 0; i < tries; i++) { if (await ask()) return; await nap(); }
  assert.fail(`not seen: ${what}`);
}
const listed = async (d, id) => (await get(d, '/games')).games.some((g) => g.id === id);

/** `games` installed, and refused at a start for time only. */
async function lateInstall(...games) {
  const dir = mkdtempSync(join(tmpdir(), 'w7586-memory-'));
  for (const g of games) installPackage(dir, packageOf(g), toHex(g.gameId));
  const { refused } = await loadInstalled(dir, { verify: verifyEd25519,
    trial: () => ({ ok: false, outOfTime: true, cases: 0, why: 'the trial did not finish within 1500 ms' }) });
  assert.deepEqual(refused.map((r) => r.late), games.map(() => true), refused.map((r) => r.why).join('; '));
  return { dir, refused };
}
const gate = () => { let open; const wait = new Promise((ok) => { open = ok; }); return { open: () => open(true), lateWait: () => wait }; };

// A PAID HEAD-TO-HEAD ROUND, two seats; seat b is restarted without the game
const BLOCK_TICKS = 600, START_DEADLINE = 300;
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: LOCK_SET_VERSION };
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
let key = 0x40;
const player = () => ({ name: `p${key}`, key: b32(key++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const reveal = (d, e, move, s) => fetch(url(d, `/reveal?entry=${toHex(e.eid)}`), { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 60)}`);
const lockSet = (w, d) => get(d, `/lock-set?round=${toHex(w.rid)}`);
const signed = (w, d, e) => d.round.results(w.rid, e.eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey)).map((r) => toHex(r.bytes.subarray(0, r.bytes.length - 64 - 32)));   // less the signature and the signer's own key
const isOpen = (w, d) => d.round.openRoundIds().some((x) => toHex(x) === toHex(w.rid));
const certified = (w) => until('both seats certified the lock set', async () => (await Promise.all(w.nodes.map((d) => lockSet(w, d)))).every((s) => s.certificate));
async function paidRound() {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 50 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 70000 });
  skipTo(Number(w.c.committeeTimeMs) + 20);
  const sa = salt(), sb = salt();
  const a = await lockAndPlay(w, player(), { hidden: { move: 0, salt: sa }, noMarks: true });
  const b = await lockAndPlay(w, player(), { hidden: { move: 2, salt: sb }, noMarks: true });
  return { w, a, b, sa, sb };
}
async function restartWithout(w, { dir, refused }, lateWait) {
  const old = w.nodes[1], store = old.round.db, port = old.port, chainView = old.round.chainView;
  await old.close();
  const again = await serve(store, { ...opts, stakeLocks: w.slot.port, poolCurve: curve, finality: { everyMs: 100 }, chainFor: w.slot.chainFor,
    randomnessFor: w.slot.randomnessFor, lnurlFetch: w.lnurl.fetchLike, closeAtEnd: { everyMs: 50 }, port, plugins: [NEXTBLOCK], pluginsDir: dir,
    lateInstalled: refused, lateWait, ownAdvert: { hostedGames: [NEXTBLOCK.gameId, RPS_GAME_ID] } });
  await nap();   // the other end of a kept-alive connection to the closed seat is seen before the next request
  again.round.chainView = chainView;
  for (const x of [again.verifier, again.stakeSecrets, again.dkg]) x.peers = [url(w.nodes[0], '')];
  w.nodes[1] = again; w.b = again;
  return again;
}

test('#7586: a seat restarted in an open paid head-to-head round without the game signs like the others once the game is hosted', { timeout: 115000 }, async () => {
  const late = await lateInstall(RPS), g = gate();
  const { w, a, b, sa } = await paidRound();
  try {
    const seat = await restartWithout(w, late, g.lateWait);
    // the seat is asked about the round and reads its close while the game is off
    assert.equal((await lockSet(w, seat)).required, false);
    await get(seat, '/api/rounds');
    g.open();
    await until('the late game listed', () => listed(seat, RPS_HEX));
    assert.equal((await lockSet(w, seat)).required, true, 'the round plays under the certified lock set');
    skipTo(Number(w.c.entryCloseMs) + 50);
    await certified(w);
    skipTo(Number(w.c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 100);
    for (const d of w.nodes) assert.match(await reveal(d, a, 0, sa), /^201 /);
    // one move stays unrevealed, so the clock closes the round, 5 s after its end: the late seat too, not at the time it kept without the game
    skipTo(Number(roundEndMs(w.c)) + 1000);
    await new Promise((ok) => setTimeout(ok, 250));   // five close sweeps
    assert.deepEqual(w.nodes.map((d) => isOpen(w, d)), [true, true]);
    skipTo(Number(roundEndMs(w.c)) + 5600);
    await until('both seats signed both entries', () => w.nodes.every((d) => signed(w, d, a).length && signed(w, d, b).length));
    for (const e of [a, b]) assert.deepEqual(signed(w, seat, e), signed(w, w.nodes[0], e));
  } finally { await w.close(); }
});

test('#7586: a round that ended while the game was off is closed again once the game is hosted, and signed', { timeout: 115000 }, async () => {
  const late = await lateInstall(RPS), g = gate();
  const { w, a, b, sa } = await paidRound();
  try {
    skipTo(Number(w.c.entryCloseMs) + 50);
    await certified(w);
    skipTo(Number(w.c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 100);
    for (const d of w.nodes) assert.match(await reveal(d, a, 0, sa), /^201 /);
    const seat = await restartWithout(w, late, g.lateWait);
    skipTo(Number(roundEndMs(w.c)) + 5600);
    await until('the seat without the game closed the round, and the other signed it', () => !isOpen(w, seat) && signed(w, w.nodes[0], a).length && signed(w, w.nodes[0], b).length);
    assert.deepEqual([signed(w, seat, a), signed(w, seat, b)], [[], []], 'without the game it signs nothing');
    g.open();
    await until('the late seat signed both entries', () => signed(w, seat, a).length && signed(w, seat, b).length);
    for (const e of [a, b]) assert.deepEqual(signed(w, seat, e), signed(w, w.nodes[0], e));
  } finally { await w.close(); }
});

// THE SERIES OF A LATE GAME, from each of the three places a seat takes one at its start
const NOW = 1790600000000, START = BigInt(NOW) + 3600000n + 123n;
const gridAt = (hours) => {
  const startTimeMs = START + BigInt(hours) * 3600000n;
  return { networkId: NETWORK_ID_REGTEST, configHash: RPS_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, committeeTimeMs: startTimeMs - GRID_SERIES_LEAD_MIN_MS, randomnessRule: 'bitcoin-block-hash',
    startTimeMs, entryCloseMs: startTimeMs + 80000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
    federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, startDeadlineTicks: 300, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 2, rankNumerator: 3, rankDenominator: 4,
    nodes: [b32(7), b32(8)], seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 225 };
};

test('#7586: a late game\'s series are written once it is hosted: the configured one, the grid file\'s and an installed network package\'s', async () => {
  const { dir, refused } = await lateInstall(RPS);
  const [configured, kept] = [gridAt(0), gridAt(1)];
  // a network package carries no grid series: a day series of the genesis grid
  const { seriesGrid: _g, seriesPeriodMs: _p, seriesCount: _n, ...plain } = gridAt(2);
  const packaged = seriesTemplate(plain, Math.ceil((NOW - Number(genesisSeriesStart(NETWORK_ID_REGTEST))) / 86400000));
  const gridFile = join(dir, 'grid');
  writeFileSync(gridFile, `${seriesLineOf(kept, encodeRoundContract)}\n`);
  const net = toHex(NETWORK_ID_REGTEST), at = join(dir, 'networks', net);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify(networkPackageOf({ chain: 'bitcoin-regtest', networkId: NETWORK_ID_REGTEST,
    invite: inviteForGuardians(TEST_FEDERATION_ID, [{ url: 'ws://127.0.0.1:1/', peer: 0 }]), sets: [TEST_DONATION_SET_REGTEST], series: [packaged] })));
  writeFileSync(join(at, 'owner-series.json'), JSON.stringify([toHex(seriesId(packaged))]));
  const g = gate();
  const node = await serve(openStore(':memory:'), { port: 0, chain: 'bitcoin-regtest', plugins: [NEXTBLOCK], pluginsDir: dir, funded: () => true, roundClock: () => NOW,
    donationSets: [TEST_DONATION_SET_REGTEST], series: [configured], gridSeriesFile: gridFile, lateInstalled: refused, lateWait: g.lateWait });
  try {
    assert.deepEqual((await get(node, '/series')).series, []);
    g.open();
    await until('the late game listed', () => listed(node, RPS_HEX));
    const ids = [configured, kept, packaged].map((t) => toHex(seriesId(t))).sort();
    await until('the three series held', async () => (await get(node, '/series')).series.length === 3);
    assert.deepEqual((await get(node, '/series')).series.map((s) => s.series).sort(), ids);
    for (const t of [configured, kept, packaged]) await until('round 0 written', () => !!node.round.get(Buffer.from(roundId(seriesRound(t, 0)))));
  } finally { await node.close(); }
});

test('#7586: the auditors ask again for the rounds this seat held while their games were off', async () => {
  const { dir, refused } = await lateInstall(RPS, TALLY);
  // a second head-to-head game, hosted from the start: its round, stored last, shows the passes went past the late ones
  const other = testHeadToHeadGame({ name: 'other', core: [...RPS.cores.values()][0], moveCount: 3 });
  const seats = [b32(0x51), b32(0x52)];   // not this node: it is no seat of these rounds, so it may audit them
  const now = Date.now();
  const h2h = (game) => presentDay({ ...contractFor(seats, 0n), gameId: game.gameId, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH,
    blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, minScore: 2, objectionWindowMs: OBJECTION_WINDOW_H2H_REGTEST_MS }, now);
  const late = h2h(RPS), control = h2h(other);
  const clock = Number(windowsOf(late).closeMs) - Number(late.objectionWindowMs) + 1000;
  // a paid replayed round whose window is open at that time, and a control of a replayed game hosted from the start
  const replayed = presentDay({ ...contractFor(seats), protocolVersion: AUDITOR_VERSION, gameId: TALLY.gameId, simCoreHash: TALLY_CORE_HASH,
    configHash: TALLY_CONFIG_HASH, blockTicks: TALLY_RUN_TICKS, startDeadlineTicks: START_DEADLINE }, clock - 30000);
  const store = openStore(':memory:');
  const asked = new Set();
  const start = (plugins, more = {}) => serve(store, { plugins, port: 0, funded: () => false, roundClock: () => clock,
    audit: { everyMs: 40, h2hEveryMs: 40, setFor: (rid) => { asked.add(toHex(rid)); return null; }, seatsFor: () => [] }, ...more });
  const first = await start([TALLY, RPS, other]);
  let ids;
  try { ids = [late, replayed, control].map((c) => toHex(first.round.open(c))); } finally { await first.close(); }
  // Two games hosted in one round of asks share a walk. A machine that cuts a trial off by time hosts them in two rounds,
  // which shows nothing about that: the seat is then started without them once more.
  let shared = false;
  for (let attempt = 0; attempt < 3 && !shared; attempt++) {
    asked.clear();
    const g = gate();
    const walks = [], rounds = [0], said = console.log;
    console.log = (l, ...more) => {
      const walk = /the walk for (\d+) late game/.exec(l);
      if (walk) walks.push(Number(walk[1]));
      if (/\[games\] off for time only/.test(l)) rounds.push(0);
      if (/\[games\] .*: hosted now/.test(l)) rounds[rounds.length - 1]++;
      said(l, ...more);
    };
    const node = await start([other], { pluginsDir: dir, lateInstalled: refused, lateWait: g.lateWait });
    try {
      await until('a pass of the head-to-head auditor without the games', () => asked.has(ids[2]));
      assert.deepEqual([asked.has(ids[0]), asked.has(ids[1])], [false, false]);
      g.open();
      await until('both late games listed', async () => await listed(node, RPS_HEX) && await listed(node, toHex(TALLY.gameId)));
      await until('the head-to-head round asked for', () => asked.has(ids[0]), 100);
      await until('the replayed round asked for', () => asked.has(ids[1]), 100);
      await until('the closed rounds walked', () => walks.reduce((sum, n) => sum + n, 0) === 2);
      assert.deepEqual(walks, rounds.filter(Boolean), 'two games hosted in one round of asks share a walk');
      shared = rounds.includes(2);
    } finally { console.log = said; await node.close(); }
  }
  assert.ok(shared, 'the two games were never hosted in one round of asks');
});

test('#7586: a seat takes the prices of a round it held while its game was off', { timeout: 115000 }, async () => {
  // a round plays against the price by its game's name
  const game = testGame({ name: 'nextblock', cores: TALLY.cores, runTicksMax: TALLY_RUN_TICKS });
  const { dir, refused } = await lateInstall(game);
  const store = openStore(':memory:');
  let ahead = 0, reads = 0, startMs = 0;
  const start = (plugins, more = {}) => serve(store, { plugins, port: 0, funded: () => true, roundClock: () => Date.now() + ahead, ...more });
  const first = await start([RPS]);
  let rid;
  try {
    const c = presentDay({ ...contractFor([first.round.pubkey]), protocolVersion: AUDITOR_VERSION, gameId: game.gameId, simCoreHash: TALLY_CORE_HASH,
      configHash: TALLY_CONFIG_HASH, blockTicks: TALLY_RUN_TICKS, startDeadlineTicks: START_DEADLINE }, Date.now() + 600000);
    rid = toHex(roundId(c));
    first.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(roundId(c), encodeRoundContract(c), Date.now());
    startMs = Number(c.startTimeMs);
    ahead = startMs - 60000 - Date.now();
  } finally { await first.close(); }
  const g = gate();
  const node = await start([RPS], { pluginsDir: dir, lateInstalled: refused, lateWait: g.lateWait, priceFeed: { readPrice: async () => { reads++; return 8650012; } } });
  try {
    const samples = async () => (await get(node, `/price-samples?round=${rid}`)).samples.length;
    // a mark of the feed has its reading and then its beat: at the third reading a whole beat has looked at the open rounds
    await until('a beat of the feed without the game', () => reads >= 3, 600);
    assert.equal(await samples(), 0);
    assert.ok(!nextblockGameIds().includes(toHex(game.gameId)));
    g.open();
    await until('the late game listed', () => listed(node, toHex(game.gameId)));
    assert.ok(nextblockGameIds().includes(toHex(game.gameId)), 'its staked rounds refuse practice ticks');
    // the round plays for some 20 s: it starts only now, however long a slow machine took to get here
    ahead = startMs - Date.now();
    await until('a price sample of the round', async () => await samples() > 0);
  } finally { await node.close(); }
});

test('#7586: the owner installs a game by hand while it is off for time: out of time again it stays installed, hosted it is taken up at once', { timeout: 115000 }, async () => {
  const { dir, refused } = await lateInstall(RPS), kept = join(dir, RPS_HEX, 'package.json');
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1, settings: { sources: [], takeMarkets: false } };
  const from = await serve(openStore(':memory:'), { port: 0, plugins: [RPS] });
  const configured = gridAt(0);
  const node = await serve(openStore(':memory:'), { port: 0, chain: 'bitcoin-regtest', plugins: [NEXTBLOCK], pluginsDir: dir, funded: () => true, roundClock: () => NOW,
    donationSets: [TEST_DONATION_SET_REGTEST], series: [configured], lateInstalled: refused, lateWait: gate().lateWait,
    owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  const real = Date.now;
  try {
    const self = (await get(node, '/owner')).node;
    const install = async () => {
      const body = signOwnerRequest({ node: self, action: 'install', args: { game: RPS_HEX, from: url(from, '') }, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
      const r = await fetch(url(node, '/owner/plugins/install'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { ...await r.json(), ok: r.status === 200, status: r.status };
    };
    // the clock leaps once the package is written, so the load after the trial is out of time
    utimesSync(kept, 1, 1);
    let ahead = 0;
    Date.now = () => { if (statSync(kept, { throwIfNoEntry: false })?.mtimeMs > 1000) ahead += 5000; return real() + ahead; };
    // a trial the machine itself cut off (422) wrote nothing and is asked again; the load after it out of time is the answer
    const { status, why } = await askedAgain(async () => { const r = await install(); return r.status === 500 ? { ...r, ok: true } : r; });
    Date.now = real;
    assert.equal(status, 500, why);
    assert.match(why, /it does not load: .*within \d+ ms/);
    assert.ok(existsSync(kept), 'an installed game off for time only was moved aside');
    assert.deepEqual((await get(node, '/series')).series, []);
    const again = await askedAgain(install);   // the thread of the load out of time may still be ending
    assert.equal(again.status, 200, again.why);
    await until('its configured series held, with no late ask made', async () => (await get(node, '/series')).series.length === 1);
  } finally { Date.now = real; await node.close(); await from.close(); }
});
