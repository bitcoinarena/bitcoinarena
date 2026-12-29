// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID MARKET ORDER IS REFUSED BEFORE ITS STAKE (kanban #6943, #803): a seat that knows no reserve key for the market's federation says no to the handout,
// the step before any lock, and keeps nothing of it. The same handout is taken by a seat that knows the key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound } from './lock-round-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { testAttestedGame } from './plugins/sign.js';
import { feldmanGroup } from '../src/curve.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
const KEY = Uint8Array.from([2, ...new Uint8Array(32).fill(0xef)]);
const DONATIONS = TEST_DONATION_SET_KEYS_REGTEST;
const TERMS = { nodeFeeBps: 40, donationBps: 60, reserveBps: 20, question: 'BTC up or down?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n, sourceRule: 'a test source' };
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-6943', outcomes: [...UP_DOWN_OUTCOMES], marketTerms: TERMS });

test('#6943 a paid Up/Down order: the seat without the reserve key refuses the handout and keeps nothing, the seat with it takes the same one', { timeout: 120000 }, async () => {
  let seat = 0;
  const serveOpts = { plugins: [UPDOWN.registration], donationSets: [DONATIONS], orderBatchTimer: false,
    get reserveKeyGiven() { const i = seat++; return async () => (i === 0 ? null : KEY); } };   // read once per seat the fixture starts
  const w = await lockRound({ endMs: testNow() + 1800000, serveOpts, stakeExpiryFor: (c) => marketExpiryBlocks(c, TERMS).blocks,
    round: { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(DONATIONS.recipients), entryCloseMs: 900000n } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);   // entry is open
    const [without, withKey] = w.nodes;
    const e = rand(32);
    const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: rand(32), ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
      coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const ask = async (d) => { const r = await fetch(`http://127.0.0.1:${d.port}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); return [r.status, await r.text()]; };
    const id = handoutId(dealt.handout);

    const [status, why] = await ask(without);
    assert.equal(status, 409, why);
    assert.ok(why.startsWith(`handout refused: paused: this market pays the protocol reserve, and its federation ${toHex(w.c.federationId).slice(0, 8)} has no reserve key yet`), why);
    assert.deepEqual([without.round.handout(id), without.round.entriesOf(w.rid)], [null, []]);

    assert.equal((await ask(withKey))[0], 201);
    assert.ok(withKey.round.handout(id));
  } finally { await w.close(); }
});
