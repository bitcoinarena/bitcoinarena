// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92-game-entry 1 (malicious game author): A MARKET MANIFEST WHOSE TERMS NAME A 0 % FEE (nodeFeeBps 0, donationBps 0 -
// allowed by marketTermsFit) gets every player's stake held and never counted. POST /entry sizes the fee gate on the market's own rate
// (entryFeeBpsForRound -> entryFeeBpsOf(manifest) = 0): the gate mints nothing, so an entry with no fee lock is taken, and the page and
// the fixture lock none. POST /lock (stake-lock-signer-node.js verifyStakeLock) sizes the same gate with no market rate at all - the
// default node rate - finds it mints, and keeps the stake lock as "waitsForFeeLock": no stake_seen row, for a fee lock the round's own
// door said is not owed and that cannot exist (its fee is 0 msat). No stake of that market ever counts.
// Safe behaviour: the door and /lock judge the fee gate of one round by the same rate - a stake whose entry owes no fee lock is counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 as b32w, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';

const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 1_000_000n;
const TERMS = { nodeFeeBps: 0, donationBps: 0, question: 'Will block 100000 have more than 3000 transactions?', resolveAfterCloseMs: 600000n,
  deadlineAfterResolveMs: 3600000n, sourceRule: 'the block as mempool.space shows it' };
const FREE = testAttestedGame({ name: 'free-market', outcomes: ['YES', 'NO'], marketTerms: TERMS });
const ROUND = { gameId: FREE.registration.gameId, simCoreHash: b32w(0), configHash: b32w(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
const player = (n) => ({ ...LOSER, name: `p${n}`, key: b32w(0x40 + n), worldSecret: b32w(0) });

test('#1489 q92-game-entry-1: a 0 % fee market - the door takes the entry with no fee lock, /lock then waits for that fee lock for ever', async () => {
  const w = await lockRound({ stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000, stakeExpiryFor: (c) => marketExpiryBlocks(c, TERMS).blocks,   // the market's own span: more than twice it is refused (kanban #4668)
    serveOpts: { plugins: [NEXTBLOCK, FREE.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  try {
    // the market's fee is 0 msat: the entry names no fee lock, as the door's own gate says it need not
    const a = await lockAndPlay(w, player(0), { noMarks: true, pick: 0, feeLock: false });
    const b = await lockAndPlay(w, player(1), { noMarks: true, pick: 1, feeLock: false });
    const facts = w.nodes.map((d) => ({ feeMsat: String(a.entry.feeMsat), lockA: !!d.round.stakeLock(a.eid), seenA: !!d.round.stakeSeen(a.eid),
      lockB: !!d.round.stakeLock(b.eid), seenB: !!d.round.stakeSeen(b.eid) }));
    console.log('  FACTS (q92-game-entry-1):', JSON.stringify({ protocolVersion: w.c.protocolVersion, round: toHex(w.rid).slice(0, 16), facts }));
    for (const f of facts) {
      assert.equal(f.lockA, true, 'precondition: the stake lock was verified and kept');
      assert.equal(f.seenA && f.seenB, true,
        `a stake whose entry owes no fee lock (fee ${f.feeMsat} msat, the door's gate minted none) is held waiting for a fee lock: ${JSON.stringify(facts)}`);
    }
  } finally { await w.close(); }
});
