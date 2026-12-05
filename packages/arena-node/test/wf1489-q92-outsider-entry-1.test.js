// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92 outsider-entry-1: A PAID GAME ROUND (not head-to-head, not a market) TAKES UNBOUNDED FREE LOCKLESS ENTRIES, AND EACH ONE
// MAKES EVERY LATER POST /entry SLOWER. round.js enter() caps lockless entries only inside the head-to-head branch (LOCKLESS_PER_SEAT, #1745);
// in any other paying round a stranger with no sats posts POST /handout + POST /entry with fresh keys, as often as he likes. And for every
// entry the door takes (accepted = false) enter() reads seatedEntriesOf(round) - every entry of the round decoded, its stake_seen and
// stake_lock rows read - to check the session key (#1479/#1597/#3825). So the door's work per entry grows linearly with the round's
// lockless entries, and the honest player's own POST /entry pays it.
// SAFE: lockless entries a stranger posts for free do not grow the cost of an honest player's POST /entry without bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';

const base = (d) => `http://127.0.0.1:${d.port}`;

async function strangerEntry(w, d) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
  const f = pluginForRound(w.c, d.round.plugins);
  const entry = {
    roundId: w.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: rand(32), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n },
    claimKeyAttestationRef: b32(0x9a),
  };
  const h = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); await h.arrayBuffer();
  const t0 = process.hrtime.bigint();
  const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  let id = null;
  const t = r.status === 201 ? '' : (await r.text()).slice(0, 120); if (r.status === 201) id = toHex(new Uint8Array(await r.arrayBuffer()));
  return { status: `${r.status}${t ? ':' + t : ''}`, ms, id };
}
// a junk stake lock for a held entry: refused (its fields fit nothing), but only after verifyStakeLock's otherStakedUnderKey read the round
const junkLock = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1', claimPk: '02' + '11'.repeat(32), refundPk: '02' + '22'.repeat(32), expiration: 1 };
async function timeLock(d, id) {
  const xs = [];
  for (let i = 0; i < 9; i++) { const t0 = process.hrtime.bigint(); const r = await fetch(`${base(d)}/lock?entry=${id}`, { method: 'POST', body: JSON.stringify(junkLock) }); await r.text(); xs.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  return median(xs);
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

test('#1489 q92 outsider-entry-1: free lockless entries in a paid game round do not make each later POST /entry slower', { timeout: 600000 }, async () => {
  const w = await lockRound({ n: 2, endMs: testNow() + 1800000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const d0 = w.nodes[0];
    const counts = {};
    let oneId = null;
    const probe = async () => { const xs = []; for (let i = 0; i < 15; i++) { const g = await strangerEntry(w, d0); counts[g.status] = (counts[g.status] || 0) + 1; xs.push(g.ms); oneId = oneId || g.id; } return median(xs); };
    const before = await probe();
    const lockBefore = await timeLock(d0, oneId);
    const N = Number(process.env.Q92_N || 5000);
    for (let i = 0; i < N; i += 25) {
      const got = await Promise.all(Array.from({ length: Math.min(25, N - i) }, () => strangerEntry(w, d0)));
      for (const g of got) counts[g.status] = (counts[g.status] || 0) + 1;
    }
    const after = await probe();
    const lockAfter = await timeLock(d0, oneId);
    const stored = d0.round.entriesOf(w.rid).length;
    const locked = d0.round.entriesOf(w.rid).filter((x) => d0.round.stakeLock(x.entryId) || d0.round.stakeSeen(x.entryId)).length;
    // the door's own seat-key check, timed in process: one seatedEntriesOf of the round
    const t0 = process.hrtime.bigint(); d0.round.seatedEntriesOf(w.rid, w.c.stakeMsat); const scanMs = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log('  FACTS (q92 outsider-entry-1):', JSON.stringify({ N, counts, stored, locked, stakeMsat: String(w.c.stakeMsat),
      entryDoorMsBefore: before.toFixed(2), entryDoorMsAfter: after.toFixed(2), junkLockMsBefore: lockBefore.toFixed(2), junkLockMsAfter: lockAfter.toFixed(2), seatedEntriesOfMs: scanMs.toFixed(2) }));
    assert.ok(stored >= N * 0.9, `the stranger's lockless entries were not taken: ${JSON.stringify(counts)}`);
    assert.ok(stored <= 100 || after < before + 5,
      `the paid round took ${stored} free lockless entries (${locked} with a lock) and one POST /entry now takes ${after.toFixed(1)} ms (${before.toFixed(1)} ms before): enter() decodes every entry of the round (seatedEntriesOf) for each one`);
  } finally { await w.close(); }
});
