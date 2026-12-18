// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DRAW IS THE SAME AFTER THE ALLOCATION CUT (kanban #5169): selectCommittee builds one hex key per entry and no outpoint keys when
// nothing is excluded, and bytesToBigInt reads 64-bit words. Committee selection is consensus, so the draw before the change (kept here
// verbatim) and after it must hand back the same entries in the same order - or throw the same refusal - on many random censuses and seeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { Writer } from '../src/encode.js';
import { taggedHash, bytesToBigInt, toHex } from '../src/hash.js';
import { TAG, roleByte } from '../src/constants.js';
import { compareEntries, meetsCensusMinimum, drawFloorSats, drawEligible } from '../src/census.js';
import { selectCommittee, slotsForRole, weightOf, drawRoleOf, outpointKey, SIGNED_DRAW_VERSION, drawCommittee, drawnForRole, drawAttestors, drawPanels } from '../src/sortition.js';

// ---- the code before #5169, verbatim but for names ----
function oldBytesToBigInt(bytes) { let v = 0n; for (let i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]); return v; }
function oldTicketFor(committeeSeed, entry, role) {
  const w = new Writer(); w.bytes32(committeeSeed); w.bytes32(entry.txid); w.u32(entry.vout); w.u8(roleByte(role));
  return oldBytesToBigInt(taggedHash(TAG.ticket, w.finish()));
}
const drawsSignedOnly = (contract) => { const v = Number(contract && contract.protocolVersion); return Number.isInteger(v) && v >= SIGNED_DRAW_VERSION; };
function oldSelectCommittee({ entries, contract, role, exclude, committeeSeed, count }) {
  const slots = slotsForRole(contract, role);
  if (!Number.isInteger(slots)) throw new Error(`that round names no committee size for ${role}`);
  if (!(committeeSeed instanceof Uint8Array) || committeeSeed.length !== 32) throw new Error('a committee is drawn on the seed its beacon produced, not on one a contract names');
  if (typeof contract.bondMinSats !== 'bigint' || contract.bondMinSats <= 0n) throw new Error('that round names no positive bond floor to weigh against');
  const bondMin = drawFloorSats(contract, role);
  const enough = meetsCensusMinimum(entries, contract, role);
  if (!enough.ok) throw new Error(enough.why);
  const excluded = new Set((exclude || []).map((e) => outpointKey(e)));
  const keyOf = (e) => toHex(e.pubkey);
  const out = new Set(entries.filter((e) => excluded.has(outpointKey(e))).map(keyOf));
  const byKey = new Map();
  for (const e of entries) {
    if (!drawEligible(e, contract, role) || out.has(keyOf(e))) continue;
    if (drawsSignedOnly(contract) && e.nodeSigned === false) continue;
    const had = byKey.get(keyOf(e));
    const signed = e.nodeSigned !== false ? e : null;
    if (!had) { byKey.set(keyOf(e), { entry: e, bondSats: e.bondSats, signed }); continue; }
    had.bondSats += e.bondSats;
    if (compareEntries(e, had.entry) < 0) had.entry = e;
    if (signed && (!had.signed || compareEntries(signed, had.signed) < 0)) had.signed = signed;
  }
  const scored = [...byKey.values()].filter(({ bondSats }) => bondSats >= bondMin).map(({ entry, bondSats, signed }) => ({
    entry, signed, ticket: oldTicketFor(committeeSeed, entry, drawRoleOf(contract, role)), weight: weightOf(bondSats, bondMin),
  }));
  scored.sort((a, b) => {
    const left = a.ticket * b.weight; const right = b.ticket * a.weight;
    if (left < right) return -1; if (left > right) return 1;
    return compareEntries(a.entry, b.entry);
  });
  return scored.slice(0, Number.isInteger(count) ? count : slots).map((s) => s.signed || s.entry);
}
// ---- end of the old code ----

// a small deterministic PRNG, so a failure names its seed
function rng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
const bytes = (r, n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = Math.floor(r() * 256); return b; };
const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(3);   // any game id: only whether a node hosts it counts
const OTHER_GAME = new Uint8Array(32).fill(7);

function world(s) {
  const r = rng(0x5169 + s * 7919);
  const keys = Array.from({ length: 4 + Math.floor(r() * 18) }, () => bytes(r, 32));
  const entries = [];
  const rows = keys.length + Math.floor(r() * 10);
  for (let i = 0; i < rows; i++) {
    const pubkey = i < keys.length ? keys[i] : keys[Math.floor(r() * keys.length)];   // some keys hold several bonds
    // a txid sometimes a subarray of a bigger buffer, as decoded rows are
    const txid = r() < 0.3 ? bytes(r, 40).subarray(4, 36) : bytes(r, 32);
    const roleSet = r() < 0.85 ? ['game', 'verify', 'settlement'] : r() < 0.5 ? ['settlement'] : ['game', 'verify'];
    entries.push({
      txid, vout: Math.floor(r() * 4), pubkey: r() < 0.2 ? new Uint8Array(pubkey) : pubkey, bondSats: BigInt(50000 + Math.floor(r() * 900000)), height: 1,
      hostedGames: r() < 0.9 ? [NEXTBLOCK_GAME_ID] : [OTHER_GAME], roles: roleSet,
      ...(r() < 0.15 ? { nodeSigned: false } : {}),
    });
  }
  const slots = [2, 4, 7][Math.floor(r() * 3)];
  const contract = {
    gameVerifySlots: slots, settlementSlots: slots, bondMinSats: BigInt([50000, 100000, 200000][Math.floor(r() * 3)]), networkId: NETWORK_ID_REGTEST, gameId: NEXTBLOCK_GAME_ID,
    ...(r() < 0.5 ? { protocolVersion: [20, 33, SIGNED_DRAW_VERSION, 40, 42][Math.floor(r() * 5)] } : {}),
    ...(r() < 0.2 ? { rules: { bondMinGameVerifySats: 100000n, bondMinSettlementSats: 300000n } } : {}),
  };
  const exclude = r() < 0.3 ? entries.filter(() => r() < 0.2) : r() < 0.5 ? [] : undefined;
  const count = r() < 0.4 ? [3, 9, entries.length][Math.floor(r() * 3)] : undefined;
  const role = ['game', 'verify', 'settlement'][Math.floor(r() * 3)];
  return { entries, contract, exclude, count, role, committeeSeed: bytes(r, 32) };
}
const run = (f, args) => { try { return { ok: f(args) }; } catch (e) { return { why: e.message }; } };
const same = (a, b) => (a.why !== undefined || b.why !== undefined ? a.why === b.why : a.ok.length === b.ok.length && a.ok.every((e, i) => e === b.ok[i]));

test('#5169 bytesToBigInt: words and bytes give the same number (lengths 0-72, offsets, plain arrays)', () => {
  const r = rng(42);
  let n = 0;
  for (let i = 0; i < 3000; i++) {
    const len = i % 73;
    const buf = bytes(r, len + 9), off = Math.floor(r() * 9);
    const b = buf.subarray(off, off + len);
    assert.equal(bytesToBigInt(b), oldBytesToBigInt(b), `length ${len} offset ${off}`);
    assert.equal(bytesToBigInt(Array.from(b)), oldBytesToBigInt(b));
    n++;
  }
  for (const fill of [0, 255]) { const b = new Uint8Array(32).fill(fill); assert.equal(bytesToBigInt(b), oldBytesToBigInt(b)); }
  console.log('  FACTS:', JSON.stringify({ compared: n }));
});

test('#5169 selectCommittee old vs new: the same entries in the same order, or the same refusal, on 4000 random censuses and seeds', () => {
  let drawn = 0, refused = 0, excluded = 0;
  for (let s = 0; s < 4000; s++) {
    const w = world(s);
    const a = run(oldSelectCommittee, w), b = run(selectCommittee, w);
    assert.ok(same(a, b), `seed ${s}: ${JSON.stringify(a.why || a.ok.map((e) => toHex(e.pubkey).slice(0, 8)))} vs ${JSON.stringify(b.why || b.ok.map((e) => toHex(e.pubkey).slice(0, 8)))}`);
    if (a.why) refused++; else drawn++;
    if (w.exclude && w.exclude.length) excluded++;
  }
  console.log('  FACTS:', JSON.stringify({ drawn, refused, withExclusions: excluded }));
  assert.ok(drawn > 2000 && refused > 0 && excluded > 500, 'the random worlds do not cover draws, refusals and exclusions');
});

test('#5169 the draws built on it (drawCommittee, drawAttestors, drawPanels) match a draw made with the old selectCommittee', () => {
  let n = 0;
  for (let s = 0; s < 600; s++) {
    const { entries, contract, committeeSeed } = world(s);
    for (const role of ['game', 'settlement']) {
      const a = run(oldSelectCommittee, { entries, contract, role, committeeSeed, count: drawnForRole(contract, role) });
      const b = run(drawCommittee, { entries, contract, role, committeeSeed });
      assert.ok(same(a, b), `seed ${s} ${role}`);
    }
    const at = run(drawAttestors, { entries, contract, committeeSeed });
    const old = run((x) => oldSelectCommittee({ entries: x.entries, contract: x.contract, role: 'settlement', committeeSeed: taggedHash(TAG.attestorDraw, x.committeeSeed), count: 7 }), { entries, contract, committeeSeed });
    assert.ok(same(at, old), `seed ${s} attestors`);
    const p = drawPanels({ entries, contract, committeeSeed });
    if (p.ok) assert.ok(p.panelA.length === p.n && p.panelB.length === p.n);
    n++;
  }
  console.log('  FACTS:', JSON.stringify({ worlds: n }));
});

test('#5169 less work: one pubkey read per eligible entry and no txid read when nothing is excluded', () => {
  // count the reads of each entry's pubkey and txid through getters: the hex keys are built from them
  const { entries, contract, committeeSeed } = world(3);
  const counted = (list) => {
    const c = { pubkey: 0, txid: 0 };
    const wrapped = list.map((e) => { const o = { ...e }; delete o.pubkey; delete o.txid;
      Object.defineProperty(o, 'pubkey', { get() { c.pubkey++; return e.pubkey; }, enumerable: true });
      Object.defineProperty(o, 'txid', { get() { c.txid++; return e.txid; }, enumerable: true }); return o; });
    return { c, wrapped };
  };
  const contract7 = { ...contract, gameVerifySlots: 2, settlementSlots: 2, bondMinSats: 50000n, rules: undefined };
  const o = counted(entries), n = counted(entries);
  const a = run(oldSelectCommittee, { entries: o.wrapped, contract: contract7, role: 'settlement', committeeSeed });
  const b = run(selectCommittee, { entries: n.wrapped, contract: contract7, role: 'settlement', committeeSeed });
  assert.ok(!a.why && !b.why, a.why || b.why);
  assert.deepEqual(a.ok.map((e) => toHex(e.pubkey)), b.ok.map((e) => toHex(e.pubkey)));
  console.log('  FACTS:', JSON.stringify({ entries: entries.length, before: o.c, after: n.c }));
  assert.ok(n.c.pubkey < o.c.pubkey, 'no fewer pubkey reads');
  assert.ok(n.c.txid < o.c.txid, 'no fewer txid reads');
});
