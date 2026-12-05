// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 q90 outsider-entry-1: A MARKET'S BOOK RE-READS EVERY LOCKLESS ORDER ON EVERY BATCH (order-batch.js #syncTradable).
// A market round takes a lockless order at POST /entry for free (no lockless cap outside head-to-head rounds, funded() only asks that the round
// is held). #syncTradable selects every entry of the round that is not in market_orders yet - and a lockless order (or a plain pick) never gets
// there - so on every call it decodes each of them again and reads its stake and fee lock. It runs in proposal() (GET /batch-proposal, asked of
// every seat by each batch's leader every BATCH_MS = 500 ms), in #check (POST /batch), in ask() for every /sell and in noteTradable (every lock).
// A stranger with no sats posts N lockless orders and every seat's batch work grows linearly with N, without bound.
// SAFE: the work of a batch proposal does not grow with lockless orders the book can never hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
const base = (d) => `http://127.0.0.1:${d.port}`;

async function strangerOrder(w, d) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
  const f = pluginForRound(w.c, d.round.plugins);
  const entry = {
    roundId: w.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: rand(32), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n },
    claimKeyAttestationRef: b32(0x9a), pick: YES, limitPrice: 50000, orderExpiryMs: 0n,
  };
  const h = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); await h.arrayBuffer();
  const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
  const t = r.status === 201 ? '' : (await r.text()).slice(0, 120); if (r.status === 201) await r.arrayBuffer();
  return `${r.status}${t ? ':' + t : ''}`;
}

const timeProposal = (d, w) => {
  const k = Math.floor(testNow() / d.orderBook.intervalMs);
  const runs = [];
  for (let i = 0; i < 5; i++) { const t0 = process.hrtime.bigint(); d.orderBook.proposal(w.rid, k); runs.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  return runs.sort((a, b) => a - b)[2];
};

test('#1489 q90 outsider-entry-1: lockless orders a stranger posts for free do not make every batch proposal of the market slower', async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const d0 = w.nodes[0];
    const before = timeProposal(d0, w);
    const N = Number(process.env.Q90_N || 4000);
    const counts = {};
    for (let i = 0; i < N; i += 25) {
      const got = await Promise.all(Array.from({ length: Math.min(25, N - i) }, () => strangerOrder(w, d0)));
      for (const g of got) counts[g] = (counts[g] || 0) + 1;
    }
    const stored = d0.round.entriesOf(w.rid).length;
    const after = timeProposal(d0, w);
    // how long one GET /batch-proposal takes, as a leader asks it every 500 ms
    const k = Math.floor(testNow() / d0.orderBook.intervalMs);
    const t0 = Date.now();
    const pr = await fetch(`${base(d0)}/batch-proposal?round=${toHex(w.rid)}&k=${k}`); await pr.arrayBuffer();
    const httpMs = Date.now() - t0;
    const perEntryUs = stored ? ((after - before) * 1000) / stored : 0;
    console.log('  FACTS (q90 outsider-entry-1):', JSON.stringify({ N, counts, stored, proposalMsBefore: before.toFixed(2), proposalMsAfter: after.toFixed(2), httpMs,
      perLocklessOrderUs: perEntryUs.toFixed(1), lockless_orders_for_one_500ms_batch: perEntryUs ? Math.round(500000 / perEntryUs) : null }));
    assert.ok(stored >= N * 0.9, `the stranger's lockless orders were not taken: ${JSON.stringify(counts)}`);
    assert.ok(after < before + 5, `one batch proposal took ${after.toFixed(1)} ms with ${stored} lockless orders held (${before.toFixed(1)} ms before): every proposal decodes each of them and reads its locks again`);
  } finally { await w.close(); }
});
