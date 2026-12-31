// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #8068, the deep way: the scan keeps 288 hashes. When none of them stands any more, followReorg forgets EVERY key, also one whose own block still stands.
// Without its key every stored census gets another name and is derived again. The real scan and the real store, a made chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createCensusKeyScan } from '../src/census-key-chain.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { encodeCensusKeyBody } from '../../arena-protocol/src/census-key.js';

const KEY_AT = 200, TOP = 1000, KEEP = 288;
function world(blockAt = async () => { throw new Error('the test stops the pass at its first block read'); }) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE census_key_scan (height INTEGER PRIMARY KEY, hash TEXT);
    CREATE TABLE census_key_anchors (height INTEGER, idx INTEGER, block_hash TEXT, txid TEXT, record_id BLOB, kind TEXT, body BLOB, stands INTEGER, why TEXT, PRIMARY KEY (height, idx))`);
  const store = new CensusKeyStore(db);
  const b = (n) => new Uint8Array(32).fill(n);
  const record = { networkId: b(1), epoch: 1, publicKey: b(2), censusHeight: 150, totalShares: 3, threshold: 2, transcriptHash: b(3) };
  for (let h = 100; h <= TOP; h += 1) store.scanned(h, `a${h}`, h !== KEY_AT ? [] : [{ index: 0, txid: '11'.repeat(32), id: b(4), kind: 'K', stands: true, bodyBytes: encodeCensusKeyBody({ record, signatures: [] }) }], KEEP);
  let hashAt = (h) => `a${h}`, tip = TOP, asked = 0;
  const logs = [];
  const scan = createCensusKeyScan({ store, network: 'regtest', networkId: b(1), firstHeight: 100, foundingWindow: 10, censusConfirmations: 6,
    tipHeight: async () => tip, blockHashAt: async (h) => { asked += 1; return hashAt(h); }, blockAt, log: (l) => logs.push(l),
    censusEntriesAt: async () => null, censusNamedAt: async () => null, verify: () => false });
  assert.equal(scan.standing().length, 1, 'the key stands before');
  return { scan, store, logs, async move(f, t = TOP) { hashAt = f; tip = t; asked = 0; try { await scan.pass(); } catch { /* the block read */ } assert.ok(asked > 0, 'the pass asked for a hash'); return scan.standing().length; } };
}
const forkAt = (f) => (h) => (h > f ? `b${h}` : `a${h}`);

test('control: a fork 10 deep leaves the key', async () => assert.equal(await world().move(forkAt(TOP - 10)), 1));
test('control: a fork below the key takes it off', async () => assert.equal(await world().move(forkAt(KEY_AT - 1)), 0));
test('a fork deeper than the kept hashes, above the key, leaves the key', async () =>
  assert.equal(await world().move(forkAt(TOP - 300)), 1, 'the block of the key still stands, and the key was forgotten'));
test('the node gives no hash at heights under its tip: nothing is forgotten', async () =>
  assert.equal(await world().move(() => null), 1, 'no answer was read as another chain, and the key was forgotten'));
test('a null hash above the tip is a shorter chain: walked down and forgotten as before (kanban #8092)', async () => {
  const shorter = (tip) => (h) => (h > tip ? null : `a${h}`);
  const near = world();
  assert.equal(await near.move(shorter(TOP - 10), TOP - 10), 1);
  assert.equal(near.store.scanTop().height, TOP - 10);
  const far = world();      // shorter by more than the kept hashes: the key's own block keeps everything up to it, and the scan goes on from there
  assert.equal(await far.move(shorter(600), 600), 1);
  assert.equal(far.store.scanTop().height, KEY_AT);
  assert.equal(far.store.scanTop().hash, `a${KEY_AT}`);
  const gone = world();
  assert.equal(await gone.move(shorter(KEY_AT - 1), KEY_AT - 1), 0);
  assert.equal(gone.store.scanTop(), null);
});

// #8092: one hash read in 50 fails. A walk down the 288 kept rows needs that many answers in a row and never gets to its end.
test('a fork below the key with every 50th hash read failing: the dead key is gone within 5 passes (kanban #8092)', async () => {
  const w = world();
  let n = 0, standing = 1;
  const flaky = (h) => ((n += 1) % 50 === 0 ? null : forkAt(KEY_AT - 1)(h));
  for (let i = 0; i < 5 && standing; i += 1) standing = await w.move(flaky);
  assert.equal(standing, 0, 'the key of a dead chain still stands');
});

const said = (w, height) => w.logs.filter((l) => l.includes(`no answer for the block hash at ${height}:`)).length;
async function waits(w, hashAt, tip, height) {
  await w.move(hashAt, tip);
  assert.equal(said(w, height), 1, `the first pass says that ${height} gave no hash`);
  for (let i = 2; i < 30; i += 1) await w.move(hashAt, tip);
  assert.equal(said(w, height), 1, 'no line a pass');
  await w.move(hashAt, tip);
  assert.equal(said(w, height), 2, 'and again at the 30th pass in a row');
  assert.match(w.logs.filter((l) => l.includes('no answer')).at(-1), /passes in a row: 30\)/);
}
const without = (at, hashAt = (h) => `a${h}`) => (h) => (h === at ? null : hashAt(h));

test('a kept height that never answers: the log says so within the first pass and again by the 30th (kanban #8092)', async () =>
  waits(world(), without(TOP), TOP, TOP));
test('the next height never answers: the log says so within the first pass and again by the 30th (kanban #8092)', async () =>
  waits(world(), without(TOP + 1), TOP + 50, TOP + 1));
test('a fork and above it a height that never answers: the log says so within the first pass and again by the 30th (kanban #8092)', async () =>
  waits(world(async () => new Uint8Array(100)), without(960, forkAt(950)), TOP + 50, 960));
test('no answer for the block below is not called a moved chain (kanban #8092)', async () => {
  const w = world();
  let n = 0;      // the kept top answers when the pass opens, and not when the next height is checked against it
  await w.move((h) => (h === TOP && (n += 1) % 2 === 0 ? null : `a${h}`), TOP + 50);
  assert.equal(said(w, TOP), 1);
  assert.equal(w.logs.filter((l) => l.includes('the chain moved')).length, 0);
});
test('a pass that reads again starts the count anew (kanban #8092)', async () => {
  const w = world(async () => new Uint8Array(100));
  for (let i = 0; i < 3; i += 1) await w.move(without(TOP + 11), TOP + 50);
  assert.equal(said(w, TOP + 11), 1);
  await w.move(without(TOP + 21), TOP + 50);
  assert.equal(said(w, TOP + 21), 1, 'ten blocks read, and the next silent height is said at once');
  await w.move((h) => `a${h}`, TOP + 20);      // at the tip, all answered
  await w.move(without(TOP + 21), TOP + 50);
  assert.equal(said(w, TOP + 21), 2, 'a pass that reached the tip ends the row too');
});

// The guard of the halved search: a made chain that forks again and again, also in mid pass, with reads that fail and stops before the removal. Once the scan is
// at the tip, nothing of a dead chain is kept and every key below the deepest fork still stands.
const b = (n) => new Uint8Array(32).fill(n);
const keyAnchor = (n, h) => ({ index: 0, txid: String(n).padStart(2, '0').repeat(32), id: b(100 + n), kind: 'K', stands: true,
  bodyBytes: encodeCensusKeyBody({ record: { networkId: b(1), epoch: n, publicKey: b(n + 1), censusHeight: h - 50, totalShares: 3, threshold: 2, transcriptHash: b(3) }, signatures: [] }) });
const junk = { index: 5, txid: 'ee'.repeat(32), id: b(200), kind: 'K', stands: false, why: 'junk', bodyBytes: null };
function forking(keep, top = 260) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE census_key_scan (height INTEGER PRIMARY KEY, hash TEXT);
    CREATE TABLE census_key_anchors (height INTEGER, idx INTEGER, block_hash TEXT, txid TEXT, record_id BLOB, kind TEXT, body BLOB, stands INTEGER, why TEXT, PRIMARY KEY (height, idx))`);
  const store = new CensusKeyStore(db);
  const w = { store, chain: [], fail: () => false, onAsk: null };
  for (let h = 0; h <= top; h += 1) w.chain[h] = `a${h}`;
  const anchors = { 120: 1, 150: 2, 180: 3, 230: 4 };
  for (let h = 100; h <= top; h += 1) store.scanned(h, w.chain[h], [...(anchors[h] ? [keyAnchor(anchors[h], h)] : []), ...([130, 180, 240].includes(h) ? [junk] : [])], keep);
  w.open = () => { w.scan = createCensusKeyScan({ store, network: 'regtest', networkId: b(1), firstHeight: 100, foundingWindow: 10, censusConfirmations: 6, keepHashes: keep,
    tipHeight: async () => w.chain.length - 1, blockHashAt: async (h) => { if (w.onAsk) w.onAsk(); return w.fail() ? null : (w.chain[h] ?? null); },
    blockAt: async () => new Uint8Array(100), censusEntriesAt: async () => null, censusNamedAt: async () => null, verify: () => false }); };
  w.open();
  w.fork = (at, len, tag) => { w.chain.length = at + 1; for (let i = 1; i <= len; i += 1) w.chain.push(`${tag}${at + i}`); };
  w.pass = async () => { try { return await w.scan.pass(); } catch (e) { return { err: e.message }; } };
  w.dead = () => [...store.anchors({ refused: 64 }).filter((a) => w.chain[a.height] !== a.blockHash).map((a) => `anchor ${a.height}`), ...store.scanHashes().filter((k) => w.chain[k.height] !== k.hash).map((k) => `row ${k.height}`)];
  return w;
}
function random(seed) {
  let x = seed;
  return () => { x = (x + 0x6D2B79F5) | 0; let v = Math.imul(x ^ (x >>> 15), x | 1); v ^= v + Math.imul(v ^ (v >>> 7), v | 61); return ((v ^ (v >>> 14)) >>> 0) / 4294967296; };
}

test('random forks, moves in mid pass, failed reads, stops: nothing of a dead chain is kept and no good key is lost (kanban #8092)', async () => {
  let settled = 0, deep = 0;
  for (let s = 1; s <= 150; s += 1) {
    const r = random(s * 104729), ri = (n) => Math.floor(r() * n);
    const keep = 5 + ri(20), w = forking(keep);
    let tag = 0, low = 260;
    for (let step = 0; step < 12; step += 1) {
      const move = () => { const d = r() < 0.5 ? ri(8) : ri(90), at = Math.max(101, w.chain.length - 1 - d); if (d > keep) deep += 1; low = Math.min(low, at); w.fork(at, 1 + ri(d + 20), `f${s}.${tag += 1}.`); };
      if (r() < 0.5) move(); else { let k = ri(60); w.onAsk = () => { if ((k -= 1) === 0) move(); }; }
      if (r() < 0.3) { const p = r() * 0.05; w.fail = () => r() < p; }
      if (r() < 0.3) { const real = w.store.forgetAbove.bind(w.store); w.store.forgetAbove = () => { throw new Error('stop'); }; await w.pass(); w.store.forgetAbove = real; w.open(); }
      for (let i = 0; i < 3; i += 1) await w.pass();
      w.onAsk = null; w.fail = () => false;
      for (let i = 0; i < 10; i += 1) await w.pass();
      assert.equal(w.scan.scannedTo(), w.chain.length - 1, `seed ${s} step ${step}`);
      assert.deepEqual(w.dead(), [], `seed ${s} step ${step}`);
      assert.equal(w.scan.standing().length, [120, 150, 180, 230].filter((h) => h <= low).length, `seed ${s} step ${step} low ${low}`);
      settled += 1;
    }
  }
  assert.equal(settled, 1800);
  assert.ok(deep > 50, `only ${deep} forks deeper than kept`);
});
