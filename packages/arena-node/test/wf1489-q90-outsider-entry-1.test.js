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
import { AsyncLocalStorage } from 'node:async_hooks';
import { StatementSync } from 'node:sqlite';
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

// Both nodes run in this process, and their timers execute statements at any moment. Only work in the async context of a request
// carrying the probe's header is counted.
const probing = new AsyncLocalStorage();
const PROBE = { 'x-test-probe': '1' };

// overrides the named properties of target; the returned undo puts each own property back, or removes the override where it was inherited
function override(target, props) {
  const saved = Object.keys(props).map((k) => [k, Object.getOwnPropertyDescriptor(target, k)]);
  Object.assign(target, props);
  return () => { for (const [k, desc] of saved) { if (desc) Object.defineProperty(target, k, desc); else delete target[k]; } };
}

// executions, not prepares: a statement prepared before the probe (in a constructor, or kept by store.js's cache) counts too
async function measureProposalWork(d, fn) {
  const mine = {};
  const counting = () => probing.getStore() === mine;
  const { get, all, iterate } = StatementSync.prototype;
  const origLocks = { stakeLock: d.round.stakeLock, feeLock: d.round.feeLock };
  let rowsReturned = 0;
  let entriesQueries = 0;
  let lockReads = 0;
  const record = (stmt) => { if (counting() && /\bentries\b/i.test(stmt.sourceSQL)) entriesQueries++; };
  const undoStatements = override(StatementSync.prototype, {
    get(...args) { record(this); const row = get.apply(this, args); if (row !== undefined && counting()) rowsReturned++; return row; },
    all(...args) { record(this); const rows = all.apply(this, args); if (counting()) rowsReturned += rows.length; return rows; },
    *iterate(...args) { record(this); for (const row of iterate.apply(this, args)) { if (counting()) rowsReturned++; yield row; } },
  });
  const undoLocks = override(d.round, Object.fromEntries(Object.entries(origLocks).filter(([, f]) => typeof f === 'function')
    .map(([name, f]) => [name, function (...args) { if (counting()) lockReads++; return f.apply(this, args); }])));
  const { emit } = d.http;
  const undoEmit = override(d.http, { emit: (event, req, ...rest) => probing.run(req?.headers?.['x-test-probe'] ? mine : undefined, () => emit.call(d.http, event, req, ...rest)) });
  let result;
  try {
    result = await fn();
  } finally {
    undoEmit();
    undoStatements();
    undoLocks();
  }
  return { result, rowsReturned, entriesQueries, lockReads };
}

test('#1489 q90 outsider-entry-1: lockless orders a stranger posts for free are not read or lock-checked on each batch proposal', async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const d0 = w.nodes[0];
    const N = Number(process.env.Q90_N || 500);
    const counts = {};
    for (let i = 0; i < N; i += 25) {
      const got = await Promise.all(Array.from({ length: Math.min(25, N - i) }, () => strangerOrder(w, d0)));
      for (const g of got) counts[g] = (counts[g] || 0) + 1;
    }
    const stored = d0.round.entriesOf(w.rid).length;
    const k = Math.floor(testNow() / d0.orderBook.intervalMs);
    const work = await measureProposalWork(d0, async () => {
      const pr = await fetch(`${base(d0)}/batch-proposal?round=${toHex(w.rid)}&k=${k}`, { headers: PROBE });
      return { status: pr.status, body: await pr.json() };
    });
    console.log('  FACTS (q90 outsider-entry-1):', JSON.stringify({
      N, counts, stored, status: work.result.status, orders: work.result.body.orders?.length ?? null,
      entriesQueries: work.entriesQueries, rowsReturned: work.rowsReturned, lockReads: work.lockReads,
    }));
    assert.ok(stored >= N * 0.9, `the stranger's lockless orders were not taken: ${JSON.stringify(counts)}`);
    assert.equal(work.result.status, 200, `GET /batch-proposal returned ${work.result.status}`);
    assert.equal(work.result.body.orders.length, 0, 'lockless orders entered the batch proposal');
    assert.ok(work.entriesQueries >= 1, 'GET /batch-proposal did not read entries');
    assert.ok(work.rowsReturned < 50, `GET /batch-proposal read ${work.rowsReturned} rows with ${stored} lockless orders held`);
    assert.equal(work.lockReads, 0, `GET /batch-proposal read ${work.lockReads} locks with ${stored} lockless orders held`);
  } finally { await w.close(); }
});
