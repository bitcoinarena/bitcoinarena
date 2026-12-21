// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5836 point 1: A ROUND'S CENSUS ROOT, READ ONCE. The stall book read a root's rounds by decoding every stored contract at its first census
// posting (7.3-8.7 s at 926k rounds). Each round's root now sits in round_census (store.js), written with the round and, for the rounds from
// before, in small steps after start (round-census.js). Guarded here: the tables come by openStore alone and again without harm; the steps fill a
// page at a time and decode only rounds without a row; a round opened through Round gets its row at once; and the book answers the same whether
// the index was filled before it asked, in steps between postings, or not at all (its fallback) - and the same as the decode-everything index
// before #5537 (as stall-carried-5537 compares), and after deleted rounds and rowids taken again matches the live rounds table (kanban #5831).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { stallBook } from '../src/stall-book.js';
import { fillRoundCensus, fillRoundCensusAll, censusDoneTo, roundsOfRoot, startRoundCensusFill } from '../src/round-census.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { stalledFrom, stallWindow, stallH3Of, STALL_SEASON_BLOCKS } from '../../arena-protocol/src/stall.js';
import { roundContract } from './signed-season-fixture.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';

const BASE = roundContract({ gameId: '11'.repeat(32), startMs: 1, n: 0 }).c;
const T = 1_800_000_000_000;
const H = 200_000;
const ROOTS = 6;
const rootHex = (g) => toHex(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xc0 : j === 1 ? g : 0x33)));
const nodeKey = (i) => Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? i : 0x44));
const STALLED = 12;
const ENTRIES = [...Array.from({ length: STALLED }, (_, i) => ({ pubkey: nodeKey(i + 1), bondSats: 1n })),
  ...Array.from({ length: 40 }, (_, i) => ({ pubkey: nodeKey(100 + i), bondSats: 1_000_000n }))];
const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'round_census%' ORDER BY name").all().map((r) => r.name);

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A store of random rounds (as stall-carried-5537), the round and presence methods the book reads; the same seed makes the same store. */
function worldOf(seed) {
  const rand = rng(seed);
  const pick = (n) => Math.floor(rand() * n);
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)');
  const drop = db.prepare('DELETE FROM rounds WHERE rowid = ?');
  const duty = new Set(), unparsed = new Set();
  let made = 0;
  const add = (count, { late = false } = {}) => {
    for (let i = 0; i < count; i++, made++) {
      if (!late && pick(97) === 0) { put.run(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xee : (made >> (8 * (j % 4))) & 255)), new Uint8Array([1, 2, 3])); continue; }
      const c = { ...BASE, startTimeMs: 1_700_000_000_000n + BigInt(made) * 1000n, censusRoot: Uint8Array.from(Buffer.from(rootHex(late ? ROOTS : pick(ROOTS)), 'hex')), censusHeight: late ? H - 3 : H - 3 + pick(6) };
      const rid = roundId(c);
      const bytes = encodeRoundContract(c);
      // kanban #5836: contracts that name a root at its place and still do not parse - cut short, or at a version this build does not
      // speak - each a duty round, so the book must pass over them as the index before never held them
      if (!late && pick(60) === 0) { put.run(rid, bytes.subarray(0, 300)); duty.add(toHex(rid)); unparsed.add(toHex(rid)); continue; }
      if (!late && pick(60) === 0) { const v = Uint8Array.from(bytes); v[1] = 0xff; v[2] = 0xfe; put.run(rid, v); duty.add(toHex(rid)); unparsed.add(toHex(rid)); continue; }
      put.run(rid, bytes);
      if (late || pick(40) === 0) duty.add(toHex(rid));
    }
  };
  const rowids = () => db.prepare('SELECT rowid AS n FROM rounds ORDER BY rowid').all().map((r) => r.n);
  // a deleted round that did not parse is no duty round: presence's dutyOf answers ok only for a contract it decoded (presence-book.js
  // judgeDuty), so a round gone before it was asked is never named by it (a present one that does not parse is named here all the same)
  const gone = (n) => { const r = db.prepare('SELECT round_id FROM rounds WHERE rowid = ?').get(n); if (r && unparsed.has(toHex(new Uint8Array(r.round_id)))) duty.delete(toHex(new Uint8Array(r.round_id))); drop.run(n); };
  const prune = (every) => { for (const n of rowids()) if (pick(every) === 0) gone(n); };
  const pruneNewest = (count) => { for (const n of rowids().slice(-count)) gone(n); };
  const claims = Array.from({ length: ROOTS + 3 }, (_, i) => ({
    root: rootHex((i + ROOTS) % (ROOTS + 1)),
    claim: { claims: [], certs: {}, stalled: Array.from({ length: 1 + pick(3) }, () => ({ node: toHex(nodeKey(1 + pick(STALLED))), carried: { root: '00'.repeat(32), roundId: '00'.repeat(32), h3: H - 4 + pick(6) } })) },
  }));
  const round = {
    db, pubkey: new Uint8Array(32).fill(7), now: () => 0, signerNodes: () => [],
    contractOf: (rid) => { const r = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(rid); try { return r ? decodeRoundContract(new Uint8Array(r.contract)) : null; } catch { return null; } },
  };
  const presence = { claimsHeld: () => claims, dutyOf: (rid) => ({ ok: duty.has(rid) }), heldCert: () => null, drawOf: () => null };
  return { db, add, prune, pruneNewest, round, presence, claims, pick };
}

/** The index before #5537: { rid hex, height } by census root in rowid order, every contract decoded, read once a round past the last rowid read. */
function indexBefore(w) {
  const byRoot = new Map();
  let scannedTo = 0;
  return () => {
    for (const r of w.db.prepare('SELECT rowid AS n, round_id, contract FROM rounds WHERE rowid > ? ORDER BY rowid').all(scannedTo)) {
      scannedTo = r.n;
      let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
      const k = toHex(c.censusRoot);
      if (!byRoot.has(k)) byRoot.set(k, []);
      byRoot.get(k).push({ rid: toHex(new Uint8Array(r.round_id)), height: Number(c.censusHeight) });
    }
    return byRoot;
  };
}

function postedBefore(w, byRoot, censusHeight) {
  const out = new Map();
  for (const { root, claim } of w.claims) {
    const named = (byRoot.get(root) || []).filter((x) => x.height < censusHeight).find((x) => w.presence.dutyOf(x.rid).ok);
    if (!named) continue;
    for (const e of claim.stalled) {
      const h3 = stallH3Of(e, () => null);
      if (out.has(e.node) || !(censusHeight < h3 + STALL_SEASON_BLOCKS) || named.height < h3) continue;
      out.set(e.node, { node: e.node, carried: { root, roundId: named.rid, h3 } });
    }
  }
  const weights = new Map(ENTRIES.map((e) => [toHex(e.pubkey), e.bondSats]));
  return stalledFrom({ rounds: [], census: [...weights.keys()], window: stallWindow(T), weightOf: (n) => weights.get(n) || 0n,
    baseWeight: ENTRIES.reduce((s, e) => s + e.bondSats, 0n), dutyOf: w.presence.dutyOf, carried: [...out.values()] });
}

/** The live rounds table scanned whole: { rid hex, height } by census root in rowid order for every parseable round currently present (kanban #5831). */
function indexLive(w) {
  const byRoot = new Map();
  for (const r of w.db.prepare('SELECT rowid AS n, round_id, contract FROM rounds ORDER BY rowid').all()) {
    let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
    const k = toHex(c.censusRoot);
    if (!byRoot.has(k)) byRoot.set(k, []);
    byRoot.get(k).push({ rid: toHex(new Uint8Array(r.round_id)), height: Number(c.censusHeight) });
  }
  return byRoot;
}

/**
 * Three stores from one seed, the same changes on each: (a) nothing filled before the book asks (its fallback), (b) filled whole before each
 * posting, (c) filled a few rows at a time between changes. Every posting of the three books equals the oracle (`oracleOf`).
 */
async function sameWithAndWithout(steps, oracleOf = (w) => indexBefore(w)) {
  let carried = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const ws = [worldOf(seed), worldOf(seed), worldOf(seed)];
    const books = ws.map((w) => stallBook({ round: w.round, presence: w.presence, verify: () => true, sign: () => new Uint8Array(64) }));
    const before = oracleOf(ws[0]);
    for (const w of ws) w.add(900 + w.pick(400));
    for (const step of steps) {
      for (const w of ws) step(w);
      fillRoundCensusAll(ws[1].db);
      for (let i = 0, k = 1 + (seed % 5); i < k; i++) fillRoundCensus(ws[2].db, { rows: 7 + seed });
      const byRoot = before();
      for (const censusHeight of [H - 3, H, H + 2, H + 4, H - 4 + STALL_SEASON_BLOCKS]) {
        const want = postedBefore(ws[0], byRoot, censusHeight);
        for (let b = 0; b < 3; b++) {
          const got = await books[b].forPosting({ entries: ENTRIES, t: T, censusHeight });
          assert.deepEqual(got.stalled, want, `seed ${seed}, book ${'abc'[b]}, census at ${censusHeight}`);
        }
        carried += want.length;
      }
    }
  }
  assert.ok(carried > 300, `the postings carried ${carried} nodes: too few to tell the indexes apart`);
}

test('#5836 the book answers alike with the index filled before, in steps, or not at all - and as the decode-everything index', () =>
  sameWithAndWithout([() => {}, (w) => w.add(200 + w.pick(300)), (w) => w.add(1, { late: true }), (w) => w.add(1500), (w) => w.add(1, { late: true })]));

test('#5836 alike after the unused-round sweep deletes rounds and new rounds take deleted rowids (kanban #5831: live index)', () =>
  sameWithAndWithout([() => {}, (w) => w.prune(3), (w) => { w.add(300 + w.pick(300)); w.prune(4); }, (w) => { w.pruneNewest(200); w.add(200, { late: true }); }, (w) => w.add(1, { late: true }), (w) => w.prune(2)],
    (w) => () => indexLive(w)));

test('#5836 the tables come with openStore, empty, and opening the store again changes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc5836-'));
  const path = join(dir, 'node.db');
  // a store from before: rounds, no round_census tables
  const old = new DatabaseSync(path);
  old.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB NOT NULL, state INTEGER NOT NULL DEFAULT 0, opened_ms INTEGER NOT NULL, closed_ms INTEGER)');
  const c = { ...BASE, censusRoot: Uint8Array.from(Buffer.from(rootHex(1), 'hex')), censusHeight: H };
  old.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(c), encodeRoundContract(c));
  old.close();
  let db = openStore(path);
  assert.deepEqual(tables(db), ['round_census', 'round_census_by_n', 'round_census_delete', 'round_census_fill', 'round_census_insert', 'round_census_update']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, 0, 'openStore fills nothing: the steps come after start');
  assert.equal(censusDoneTo(db), 0);
  assert.equal(fillRoundCensus(db).looked, 1);
  db.close();
  for (let i = 0; i < 2; i++) {
    db = openStore(path);
    assert.deepEqual(tables(db), ['round_census', 'round_census_by_n', 'round_census_delete', 'round_census_fill', 'round_census_insert', 'round_census_update']);
    assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, 1, 'the row stays across opens');
    assert.equal(censusDoneTo(db), 1);
    assert.deepEqual(roundsOfRoot(db, rootHex(1)).map((r) => [r.n, toHex(r.round_id), r.height]), [[1, toHex(roundId(c)), H]]);
    db.close();
  }
  renameSync(dir, `${dir}-done`);
});

test('#5836 the steps fill a page at a time, keep a row that is there, and name no root for a contract too short to hold one', () => {
  const w = worldOf(3);
  w.add(1000);
  const total = w.db.prepare('SELECT count(*) AS n FROM rounds').get().n;
  let steps = 0, looked = 0, s;
  do { s = fillRoundCensus(w.db, { rows: 128 }); steps++; looked += s.looked; assert.ok(s.looked <= 128); } while (s.more);
  assert.equal(steps, Math.ceil(total / 128) + (total % 128 === 0 ? 1 : 0));
  assert.equal(looked, total);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census').get().n, total);
  assert.equal(censusDoneTo(w.db), w.db.prepare('SELECT max(rowid) AS n FROM rounds').get().n);
  assert.deepEqual(fillRoundCensus(w.db, { rows: 128 }), { looked: 0, doneTo: censusDoneTo(w.db), more: false });
  // the 3-byte contracts have an empty root, named by no root; the cut and foreign-version ones name theirs at its place, the latter left out
  const short = w.db.prepare('SELECT count(*) AS n FROM rounds WHERE length(contract) = 3').get().n;
  const foreign = w.db.prepare("SELECT count(*) AS n FROM rounds WHERE hex(substr(contract, 2, 2)) = 'FFFE'").get().n;
  assert.ok(short > 0 && foreign > 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census WHERE length(root) = 0').get().n, short);
  let named = 0;
  for (let g = 0; g < ROOTS; g++) named += roundsOfRoot(w.db, rootHex(g)).length;
  assert.equal(named, total - short - foreign);
  // each root's rounds carry the census height each contract holds
  for (const r of roundsOfRoot(w.db, rootHex(0))) {
    const c = w.db.prepare('SELECT contract FROM rounds WHERE rowid = ?').get(r.n).contract;
    if (c.length > 300) assert.equal(r.height, Number(decodeRoundContract(new Uint8Array(c)).censusHeight));
  }
  // a row already there (as Round.open writes it) is kept, not written over
  w.add(50);
  w.db.prepare("INSERT INTO round_census (root, n, round_id, height, version) SELECT X'', rowid, round_id, NULL, NULL FROM rounds WHERE rowid > ? ORDER BY rowid LIMIT 10").run(censusDoneTo(w.db));
  const after = fillRoundCensus(w.db, { rows: 1000 });
  assert.equal(after.looked, 50);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census WHERE n > ? AND length(root) = 0').get(censusDoneTo(w.db) - 50).n >= 10, true);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census WHERE height IS NULL').get().n, 10);
});

test('#5836 the steps after start: the first waits, then a page per step while rounds are left, then the slow look; none after stop or shutdown', () => {
  const w = worldOf(5);
  w.add(500);
  const timers = [];
  const setTimer = (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; };
  let live = true;
  const stop = startRoundCensusFill(w.db, { rows: 200, everyMs: 10, idleMs: 999, afterMs: 5000, live: () => live, setTimer, clearTimer: () => {} });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census').get().n, 0, 'nothing before the first step');
  timers.shift().fn();
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census').get().n, 200);
  assert.equal(timers[0].ms, 10);
  timers.shift().fn(); timers.shift().fn();
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census').get().n, 500);
  assert.equal(timers[0].ms, 999, 'all filled: the slow look');
  w.add(30);
  live = false;
  timers.shift().fn();
  assert.equal(timers.length, 0, 'shutting down: no step and no next timer');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM round_census').get().n, 500);
  stop();
});

test('#5836 a round opened through Round gets its census row with it', () => {
  const b32 = (n) => new Uint8Array(32).fill(n);
  const db = openStore(':memory:');
  const round = new Round(db, undefined, { plugins: HOSTED });
  const contract = {
    networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
    gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
    startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900123, censusRoot: b32(0x2a),
    committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: [round.pubkey, b32(9)],
  };
  const id = round.open(contract);
  const rows = roundsOfRoot(db, toHex(b32(0x2a)));
  assert.deepEqual(rows.map((r) => [toHex(r.round_id), r.height]), [[toHex(id), 900123]]);
  assert.equal(rows[0].n, db.prepare('SELECT rowid AS n FROM rounds WHERE round_id = ?').get(id).n);
  // opened again: no second row; and the step after start finds nothing to decode
  round.open(contract);
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, 1);
  const s = fillRoundCensus(db);
  assert.equal(s.looked, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, 1);
});
