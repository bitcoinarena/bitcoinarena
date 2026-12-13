// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4803 (from kanban #1489 run #4535, angle update, wf20-c2-update-entry-1). GAP IN #4189 (ruling #4393): the written-version floor of a NEW round is read at the round's
// OWN census height - a number the creator writes. Right after a roll (2.0's version 40 comes into force at height H), a creator who back-dates the
// census height below H is held only to the version in force there (39), and every seat opens the round at 39: no entry proof (#3824, the fix of
// #1501's copied entry), no reveal proof (#4381), no two-step cancels (#4181) - all gated at 40 by the round's own version. Nothing at POST /round
// ties the census height to the seat's tip; the chain view (~2,000 blocks) reads the older census, so the window is the whole view after every roll.
// SAFE: a seat refuses a new round written below the version in force now (at its tip / the newest census it reads), whatever census height the
// creator names; a round it already holds plays out under its own version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TALLY, TALLY_CORE_HASH, TALLY_CONFIG_HASH, TALLY_GAME_ID } from './plugins/tally/index.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { buildRules } from '../../arena-protocol/src/rules.js';
import { ROUND_CLOCK_VERSION, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { ENTRY_PROOF_VERSION, requiresEntryProof } from '../../arena-protocol/src/entry-proof.js';

const ACTIVATED_AT = 900000;   // the height from which the census lists 40 at 80 % of the bonded capital
const b32 = (n) => new Uint8Array(32).fill(n);
const contract = (protocolVersion, censusHeight) => ({
  networkId: b32(0x4e), configHash: TALLY_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: TALLY_GAME_ID,
  simCoreHash: TALLY_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 600, startDeadlineTicks: 300, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], protocolVersion,
  rules: buildRules({ claimWindowDays: 1, bondMinGameVerifySats: 50000n, bondMinSettlementSats: 50000n }),
});
const post = async (port, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body });
  return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('utf8').slice(0, 200) };
};

test('a NEW round back-dating its census height below the roll is not opened at the version before 2.0 (gap in #4189)', async () => {
  // the census reads 40 in force from ACTIVATED_AT on (the seat's tip is past it), 39 before - the roll from 1.9 to 2.0
  const inForceAt = (_c, h) => (h >= ACTIVATED_AT ? TWO_ZERO_VERSION : ROUND_CLOCK_VERSION);
  // the seat's own chain tip, past the roll (kanban #4803: the floor of a new round is read there too)
  const node = await serve(openStore(), { plugins: [TALLY], port: 0, funded: () => true, inForceAt, chainTip: async () => ACTIVATED_AT + 20 });
  try {
    const current = await post(node.port, '/round', encodeRoundContract(contract(ROUND_CLOCK_VERSION, ACTIVATED_AT + 10)));
    const backdated = await post(node.port, '/round', encodeRoundContract(contract(ROUND_CLOCK_VERSION, ACTIVATED_AT - 1)));
    console.log(`  FACTS: v${ROUND_CLOCK_VERSION} at census ${ACTIVATED_AT + 10} -> ${current.status} ${current.text}; `
      + `v${ROUND_CLOCK_VERSION} at census ${ACTIVATED_AT - 1} (one block before the roll) -> ${backdated.status} ${backdated.text}; `
      + `entry proof required at v${ROUND_CLOCK_VERSION}: ${requiresEntryProof({ protocolVersion: ROUND_CLOCK_VERSION })} (from ${ENTRY_PROOF_VERSION})`);
    assert.equal(current.status, 409, 'control: the floor refuses v39 at a census height after the roll');
    assert.match(backdated.text, new RegExp(`round written at version ${ROUND_CLOCK_VERSION}`), `the same v${ROUND_CLOCK_VERSION} round, its census height written one block before the roll, passed the written-version floor `
      + `(${backdated.text}): every fix gated at ${TWO_ZERO_VERSION} (entry proof #3824, reveal proof #4381, cancel-ready #4181) is off for it`);
    assert.equal(backdated.status, 409);
    // control: the same back-dated census height at the version in force now is not refused for its version
    const atNow = await post(node.port, '/round', encodeRoundContract(contract(TWO_ZERO_VERSION, ACTIVATED_AT - 1)));
    assert.doesNotMatch(atNow.text, /round written at version/, `a v${TWO_ZERO_VERSION} round was refused for its version: ${atNow.status} ${atNow.text}`);
  } finally { await node.close(); }
});
