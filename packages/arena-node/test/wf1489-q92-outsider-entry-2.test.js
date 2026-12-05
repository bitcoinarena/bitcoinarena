// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92 outsider-entry-2 (fix does not hold: #2752 - junk hand-overs flooding the stake-lock lane - through the #2174 held-aside path): A STRANGER WHO LOCKS NOTHING MAKES A SEAT ASK THE FEDERATION ONCE PER HELD-ASIDE ENTRY PER SECOND, WITH NO
// SEAT-WIDE BUDGET. Past a paid head-to-head round's lockless cap (#1745) an entry is held aside (#2174, server.js holdLockless): up to PENDING_MAX
// (4096) of them seat-wide, PENDING_PER_POINT per stake point - and a stranger deals each one its own handout, so every one has its own point.
// Each POST /lock?entry=<held-aside id>, with any body, runs enterPendingLockless -> stakeLockHeldAtEntry, which asks the federation
// (port.status, in production a question to the arena-stake-lock client that reaches the guardians, one question at a time per read directory)
// once per entry per LOCKLESS_PROBE_MS (#2490 made the probe per entry, so the total grows with the stranger's entries). With K held-aside
// entries a stranger loops K free POST /lock a second and the seat asks the federation K times a second for outpoints nobody locked,
// in the same queue the honest players' stake and fee lock checks wait in.
// SAFE: hand-overs for entries nobody locked cost the seat at most a bounded number of federation questions a second, whatever their number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { LOCKLESS_PER_SEAT, LOCKLESS_HOLD_MS } from '../src/round.js';
import { feldmanGroup } from '../src/curve.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const KEY_LEAD_MS = 35000, SLACK_MS = 25000;
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const mk = (n) => ({ name: `p${n}`, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const hid = (i) => ({ hidden: { move: i % 3, salt: new Uint8Array(randomBytes(32)) }, noMarks: true });
const base = (d) => `http://127.0.0.1:${d.port}`;
const junkLock = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1', claimPk: '02' + '11'.repeat(32), refundPk: '02' + '22'.repeat(32), expiration: 1 };

// a stranger's entry with a handout of its own (fresh player key, fresh stake point), posted to seat d; no lock is ever made
async function strangerHeld(w, d) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
  const f = pluginForRound(w.c, d.round.plugins);
  const entry = {
    roundId: w.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n,
    joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: rand(32), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n },
    claimKeyAttestationRef: b32(0x9a),
  };
  entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move: 0, salt: rand(32) });
  const h = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); const ht = await h.text();
  const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); const rt = r.status === 201 ? '' : (await r.text()).slice(0, 90); if (r.status === 201) await r.arrayBuffer();
  if (h.status !== 201 && !strangerHeld.said) { strangerHeld.said = true; console.log('  first refusal:', h.status, ht.slice(0, 200), '|', r.status, rt, '| closeInMs', Number(w.c.entryCloseMs) - testNow()); }
  return { id: toHex(entryId(entry)), status: `${h.status}/${r.status}` };
}

test('#1489 q92 outsider-entry-2: free hand-overs for held-aside entries nobody locked do not ask the federation without a seat-wide bound', { timeout: 300000 }, async () => {
  let w;
  try { w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + SLACK_MS + KEY_LEAD_MS }); }
  catch (e) { console.log('  SETUP FAILED:', e && e.stack); throw e; }
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    console.log('  window:', JSON.stringify({ committee: String(w.c.committeeTimeMs), close: String(w.c.entryCloseMs), now: testNow() }));
    // the stranger fills the lockless cap himself (no lock made)
    const cap = LOCKLESS_PER_SEAT * 2;
    for (let i = 0; i < cap; i++) { try { await lockAndPlay(w, mk(0x41 + i), { ...hid(i), only: [] }); } catch { /* refused */ } }
    const d0 = w.nodes[0];
    const K = Number(process.env.Q92_K || 120);
    const held = [], statuses = {};
    for (let i = 0; i < K; i += 40) {
      const got = await Promise.all(Array.from({ length: Math.min(40, K - i) }, () => strangerHeld(w, d0)));
      for (const g of got) { held.push(g.id); statuses[g.status] = (statuses[g.status] || 0) + 1; }
    }
    const storedHere = held.filter((id) => d0.round.entry(Buffer.from(id, 'hex'))).length;
    // count the federation questions the seat asks from here on
    let asked = 0;
    const orig = w.port.status.bind(w.port);
    w.port.status = async (...a) => { asked++; return orig(...a); };
    const perSecond = [], closeInAtPass = [];
    for (let s = 0; s < 3; s++) {
      const before = asked; closeInAtPass.push(Number(w.c.entryCloseMs) - testNow());
      for (let i = 0; i < held.length; i += 50)
        await Promise.all(held.slice(i, i + 50).map(async (id) => { const r = await fetch(`${base(d0)}/lock?entry=${id}`, { method: 'POST', body: JSON.stringify(junkLock) }); await r.text(); }));
      perSecond.push(asked - before);
      skipTo(testNow() + 1100);
    }
    w.port.status = orig;
    console.log('  FACTS (q92 outsider-entry-2):', JSON.stringify({ closeInMs: Number(w.c.entryCloseMs) - testNow(), cap, K, statuses, storedHere, federationAsksPerSecond: perSecond, closeInAtPass }));
    assert.ok(held.length >= K * 0.9, `the stranger's entries were not taken: ${JSON.stringify(statuses)}`);
    assert.ok(Math.max(...perSecond) <= 32,
      `a stranger with ${K} held-aside entries and no lock made the seat ask the federation ${JSON.stringify(perSecond)} times in successive seconds with free POST /lock hand-overs`);
  } finally { await w.close(); }
});
