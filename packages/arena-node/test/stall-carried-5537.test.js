// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STALLED CARRIED FORWARD, FROM A COMPACT INDEX (kanban #5537, from #5527: stall-book kept { rid hex, height } for each of a seat's 926k rounds
// while it held claims with stalled entries, 128 bytes of heap a round). The book now keeps each census root's round ids and heights packed in
// typed arrays. Its census postings must carry the same nodes, roots, duty rounds and H3 as the index it replaced, also after the unused-round
// sweep deletes rounds (transcript-prune.js) and SQLite hands a deleted round's rowid to a new one. Here that index is kept beside the book as it
// was, read once a round past its last rowid, and both answer on stores of random rounds - census roots that come back, heights at and around
// the census's, several duty rounds a root, rounds across the scan's page boundary, rounds that arrive, go and take a gone round's rowid between
// postings, and contracts that do not parse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { stallBook } from '../src/stall-book.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { stalledFrom, stallWindow, stallH3Of, STALL_SEASON_BLOCKS } from '../../arena-protocol/src/stall.js';
import { roundContract } from './signed-season-fixture.js';

const BASE = roundContract({ gameId: '11'.repeat(32), startMs: 1, n: 0 }).c;
const T = 1_800_000_000_000;
const H = 200_000;
const ROOTS = 6;
const rootHex = (g) => toHex(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xc0 : j === 1 ? g : 0x33)));
const nodeKey = (i) => Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? i : 0x44));
const STALLED = 12;
// the stalled nodes weigh next to nothing, so the census's cap keeps every one carried
const ENTRIES = [...Array.from({ length: STALLED }, (_, i) => ({ pubkey: nodeKey(i + 1), bondSats: 1n })),
  ...Array.from({ length: 40 }, (_, i) => ({ pubkey: nodeKey(100 + i), bondSats: 1_000_000n }))];

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A store, the round and presence methods the book reads, and the rounds put into it. */
function worldOf(seed) {
  const rand = rng(seed);
  const pick = (n) => Math.floor(rand() * n);
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)');
  const drop = db.prepare('DELETE FROM rounds WHERE rowid = ?');
  const duty = new Set();
  let made = 0;
  // `late`: a round of the census root that comes last (ROOTS), each a duty round
  const add = (count, { late = false } = {}) => {
    for (let i = 0; i < count; i++, made++) {
      if (!late && pick(97) === 0) { put.run(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xee : (made >> (8 * (j % 4))) & 255)), new Uint8Array([1, 2, 3])); continue; }
      const c = { ...BASE, startTimeMs: 1_700_000_000_000n + BigInt(made) * 1000n, censusRoot: Uint8Array.from(Buffer.from(rootHex(late ? ROOTS : pick(ROOTS)), 'hex')), censusHeight: late ? H - 3 : H - 3 + pick(6) };
      const rid = roundId(c);
      put.run(rid, encodeRoundContract(c));
      if (late || pick(40) === 0) duty.add(toHex(rid));
    }
  };
  const rowids = () => db.prepare('SELECT rowid AS n FROM rounds ORDER BY rowid').all().map((r) => r.n);
  // the unused-round sweep's deletion: one round in `every`, anywhere in the store (its duty answer stays what it was)
  const prune = (every) => { for (const n of rowids()) if (pick(every) === 0) drop.run(n); };
  // the newest `count` rounds go, so the next rounds put take their rowids
  const pruneNewest = (count) => { for (const n of rowids().slice(-count)) drop.run(n); };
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

/** The index before #5537, kept as the book kept it: { rid hex, height } by census root in rowid order, read once a round past the last rowid read. */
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

/** The census posting's stalled as that index answered it. */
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

/** Over 12 seeds: the book and the oracle answer alike after each change `steps` makes to the store. */
async function sameAsBefore(steps, oracleOf = (w) => indexBefore(w)) {
  let carried = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const w = worldOf(seed);
    const book = stallBook({ round: w.round, presence: w.presence, verify: () => true, sign: () => new Uint8Array(64) });
    const before = oracleOf(w);
    w.add(900 + w.pick(400));
    for (const step of steps) {
      step(w);
      const byRoot = before();
      for (const censusHeight of [H - 3, H, H + 2, H + 4, H - 4 + STALL_SEASON_BLOCKS]) {
        const got = await book.forPosting({ entries: ENTRIES, t: T, censusHeight });
        assert.deepEqual(got.stalled, postedBefore(w, byRoot, censusHeight), `seed ${seed}, ${w.db.prepare('SELECT count(*) AS n FROM rounds').get().n} rounds, census at ${censusHeight}`);
        carried += got.stalled.length;
      }
    }
  }
  assert.ok(carried > 500, `the postings carried ${carried} nodes: too few to tell the indexes apart`);
}

test('#5537 the book carries the same stalled forward as the per-round index it replaced, posting after posting as rounds arrive', () =>
  sameAsBefore([() => {}, (w) => w.add(200 + w.pick(300)), (w) => w.add(1, { late: true }), (w) => w.add(1500), (w) => w.add(1, { late: true })]));

test('#5537 after the unused-round sweep deletes rounds, the book carries what the live rounds table holds (kanban #5831)', () =>
  sameAsBefore([() => {}, (w) => w.prune(3), (w) => { w.add(300 + w.pick(300)); w.prune(4); }, (w) => w.add(1, { late: true }), (w) => w.prune(2)],
    (w) => () => indexLive(w)));

test('#5537 a round that takes a deleted round\'s rowid is indexed in its place: the book carries what the live rounds table holds (kanban #5831)', () =>
  sameAsBefore([() => {}, (w) => { w.pruneNewest(400); w.add(400, { late: true }); }, (w) => w.add(200), (w) => { w.pruneNewest(150); w.add(150, { late: true }); }],
    (w) => () => indexLive(w)));
