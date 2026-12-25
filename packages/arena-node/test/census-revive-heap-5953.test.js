// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Kanban #5953: a census read back from the store (census_kept) made a new Uint8Array for every byte field of every entry. Measured on a
// seat store copy: 64 kept censuses held 161,581 byte arrays of 1,238 distinct values (44.6 MB), and committees kept on censuses read
// anew held 14.45 KB an entry, the byte arrays of their own census read. Safe behaviour: one byte array per value while it is referenced,
// and every answer - entries, order, root, committee draw, the stored JSON - exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { chainOf as minedChain } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { drawCommittee } from '../../arena-protocol/src/sortition.js';
import { Roster, censusOfView, censusReplacer, censusReviver } from '../src/roster.js';
import { keyFor, bondFor } from './curve.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// the reviver as it was before #5953: a new array for every mention
const reviverBefore = (k, v) => (v && typeof v === 'object' && typeof v.u8 === 'string' && Object.keys(v).length === 1 ? Uint8Array.from(Buffer.from(v.u8, 'hex'))
  : v && typeof v === 'object' && typeof v.big === 'string' && Object.keys(v).length === 1 ? BigInt(v.big) : v);
const byteArrays = (root) => {
  const seen = new Set(), objs = new Set(), st = [root];
  let mentions = 0;
  while (st.length) {
    const v = st.pop();
    if (!v || typeof v !== 'object') continue;
    if (v instanceof Uint8Array) { seen.add(v); mentions++; continue; }
    if (objs.has(v)) continue;
    objs.add(v);
    for (const x of Object.values(v)) st.push(x);
  }
  return { arrays: seen.size, mentions };
};

// a stored census shaped as the seats keep them: every entry names its hosted games in the entry and in its advertisement
const GAMES = Array.from({ length: 35 }, (_, i) => b32(0x80 + i));
const storedCensus = (n) => {
  const entries = [];
  for (let i = 0; i < n; i++) {
    const advert = { nodePubkey: keyFor(0x11 + i), hostedGames: GAMES, softwareHash: b32(2), bondTxid: b32(0x40 + i), payoutPubkey: b32(0x60 + i) };
    entries.push({ txid: b32(0x40 + i), vout: 0, pubkey: keyFor(0x11 + i), roles: ['game', 'settlement'], hostedGames: GAMES, height: 1000, spent: false,
      bondSats: 60000n, advert, advertId: b32(0x20 + i) });
  }
  return JSON.stringify({ ok: true, entries, root: b32(9), leaves: entries.map((e) => e.txid) }, censusReplacer);
};

test('#5953: committees kept on censuses read anew share one byte array per value (was one per mention)', () => {
  const body = storedCensus(40);
  // Roster.committees keeps each answer on its own census read: 50 reads, 9 drawn entries kept of each
  const kept = (reviver) => Array.from({ length: 50 }, () => JSON.parse(body, reviver).entries.slice(0, 9));
  const before = byteArrays(kept(reviverBefore));
  const after = byteArrays(kept(censusReviver));
  console.log(`  50 committees x 9 entries: byte arrays ${before.arrays} before, ${after.arrays} after (${after.mentions} mentions)`);
  assert.equal(before.mentions, after.mentions);
  // distinct values in 9 entries: 35 games + software hash + 4 per entry (pubkey, txid, payout, advert id)
  assert.ok(after.arrays <= 35 + 1 + 9 * 4, `${after.arrays} byte arrays kept for ${after.mentions} mentions`);
});

test('#5953: a revived census is the same census - equal values, own buffers, same stored JSON', () => {
  const body = storedCensus(12);
  const a = JSON.parse(body, reviverBefore), b = JSON.parse(body, censusReviver);
  assert.deepEqual(b, a);
  assert.equal(JSON.stringify(b, censusReplacer), body);
  for (const e of b.entries) for (const u of [e.txid, e.pubkey, ...e.hostedGames]) {
    assert.ok(u instanceof Uint8Array && !Buffer.isBuffer(u));
    assert.equal(u.byteOffset, 0);
    assert.equal(u.buffer.byteLength, u.length);
  }
  assert.equal(JSON.parse('{"u8":"0a0b"}', censusReviver).length, 2);
  assert.equal(JSON.parse('{"big":"7"}', censusReviver), 7n);
});

// a real census of a mined chain, kept and read back by a roster (store.js census_kept, the SQL roster.js sends)
const HEIGHT = 900000, FIRST = HEIGHT - 30;
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [19],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: schnorr.getPublicKey(b32(0x30 + n)), guardianOf: [], timestamp: 1000n,
});
const nodes = [0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19];
const blocks = [];
for (let h = FIRST; h <= HEIGHT + 2; h++)
  blocks.push({ transactions: h === HEIGHT - 25 ? nodes.map((n) => { const a = advertFor(n);
    return bondTransaction(a, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 60000, signature: schnorr.sign(advertId(a), b32(n)) }); }) : [] });
const VIEW = minedChain(blocks, FIRST);
const BARE = { firstHeight: FIRST, blocks: VIEW.blocks.map((b) => ({ header: b.header, transactions: [] })) };
const keptStore = () => {
  const rows = new Map();
  return { rows, prepare: (sql) => ({
    get: (key) => (/FROM census_kept/.test(sql) && rows.has(key) ? { body: rows.get(key) } : undefined),
    run: (key, body) => { if (/INTO census_kept/.test(sql)) rows.set(key, body); return { changes: 1 }; },
    all: () => [],
  }) };
};

test('#5953: a census read back from the store answers as derived - same members, order, root and committee draw', () => {
  const base = { ...contractFor(nodes.map(keyFor)), protocolVersion: 19, gameId: NEXTBLOCK_GAME_ID, censusHeight: HEIGHT, censusConfirmations: 6,
    bondMinSats: 50000n, seriesId: b32(0x5e), roundIndex: 7 };
  const derived = censusOfView(VIEW, base);
  assert.equal(derived.ok, true, derived.why);
  const contract = { ...base, censusRoot: derived.root };
  const db = keptStore();
  const rosterOn = (view) => new Roster({ contractOf: (rid) => (toHex(rid) === toHex(roundIdOf(contract)) ? contract : null), get: () => null, openCount: 1, db }, { chainFor: () => view });
  assert.equal(rosterOn(VIEW).censusFor(roundIdOf(contract)).ok, true);
  assert.equal(db.rows.size, 1, 'kept in the store');
  const body = [...db.rows.values()][0];
  // two restarts on the bare view: nothing can be derived, both read the kept row
  const r1 = rosterOn(BARE).censusFor(roundIdOf(contract)), r2 = rosterOn(BARE).censusFor(roundIdOf(contract));
  assert.equal(r1.ok, true, r1.why);
  assert.deepEqual(r1, JSON.parse(body, reviverBefore));
  assert.deepEqual(r1.entries.map((e) => toHex(e.pubkey)), derived.entries.map((e) => toHex(e.pubkey)));
  assert.equal(toHex(r1.root), toHex(derived.root));
  const seed = b32(0x77);
  const drawOf = (c) => drawCommittee({ entries: c.entries, contract, role: 'game', committeeSeed: seed }).map((e) => toHex(e.pubkey));
  assert.deepEqual(drawOf(r1), drawOf(derived));
  assert.deepEqual(drawOf(JSON.parse(body, reviverBefore)), drawOf(derived));
  // the two reads share their byte arrays: committees kept on either hold one copy
  assert.equal(r1.entries[0].pubkey, r2.entries[0].pubkey);
  assert.equal(r1.root, r2.root);
});
