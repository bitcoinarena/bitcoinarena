// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 wf1489-q91-update-settle-1 (find only). THE ROUND'S RULES VERSION IS THE CREATOR'S CHOICE, SO EVERY VERSION-GATED FIX IS OPTIONAL.
// The fixes of the 1.9 line are gated on contract.protocolVersion (constants.js: #3257/#3260/#2983 at 33, #3854 at 35, #3855 at 36, #3882 at 37,
// #3948 at 38, #3704/#3612 at 39) so that seats on an old and a new build compute one round alike during a rolling update. But SUPPORTED_PROTOCOL_VERSIONS
// still lists 1..31, 33, 35..39 and no seat door asks a NEW round to name the version in force: POST /round (and a published series' template) is
// taken at any listed version. "Round creators write 36 only once every seat lists it" holds for honest creators only; the creator is the attacker
// of #3571/#3855 (role d). SAFE: a seat refuses a new round naming a rules version below the one in force (here: a v35 round, the version below the
// #3855 fix, naming creator-only role floors); a round it already holds plays out under its own version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { buildRules } from '../../arena-protocol/src/rules.js';
import { ROUND_CLOCK_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { HOSTED } from './plugins/hosted.js';

const CENSUS_ROLE_FLOOR_VERSION = 36;   // 2.0 port: 2.0 counts the role floor for every round (#3571); the 1.9 gate's number
const b32 = (n) => new Uint8Array(32).fill(n);
const contract = (protocolVersion) => ({
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], protocolVersion,
  // the #3855 shape: bond_min at the floor in force, both role floors only the creator's own bond reaches
  rules: buildRules({ claimWindowDays: 1, bondMinGameVerifySats: 5_000_000n, bondMinSettlementSats: 5_000_000n }),
});
const post = async (port, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body });
  return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('utf8').slice(0, 160) };
};

test('a new round naming a rules version below the one in force (35: before the #3855 role-floor fix) is not opened', async () => {
  // kanban #4189 (ruling #4393): the census at the round's census height shows 39 in force
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true, inForceAt: () => ROUND_CLOCK_VERSION });
  try {
    const newest = await post(node.port, '/round', encodeRoundContract(contract(ROUND_CLOCK_VERSION)));
    const old = await post(node.port, '/round', encodeRoundContract(contract(CENSUS_ROLE_FLOOR_VERSION - 1)));
    console.log(`  FACTS: this build speaks [${SUPPORTED_PROTOCOL_VERSIONS.join(',')}]; POST /round v${ROUND_CLOCK_VERSION} -> ${newest.status}; `
      + `POST /round v${CENSUS_ROLE_FLOOR_VERSION - 1} (creator-only role floors) -> ${old.status} ${old.text}`);
    assert.equal(newest.status, 201, `the round at the newest version opens (${newest.text})`);
    assert.notEqual(old.status, 201, `a NEW round written at protocol ${CENSUS_ROLE_FLOOR_VERSION - 1} was opened: its census minimum counts at bond_min `
      + `again (the #3855 fix is skipped) and every other fix gated at 36..39 (#3882 late publisher fee back, #3948, #3704) is off for it`);
    assert.equal(old.status, 409);
    assert.match(old.text, new RegExp(`round written at version ${CENSUS_ROLE_FLOOR_VERSION - 1}, the version in force at its census height is ${ROUND_CLOCK_VERSION}`));
  } finally { await node.close(); }
});

test('a round already held keeps its version; no version in force, no floor; not known yet, ask again', async () => {
  let w = null;
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true, inForceAt: () => w });
  try {
    const body = encodeRoundContract(contract(CENSUS_ROLE_FLOOR_VERSION - 1));
    assert.equal((await post(node.port, '/round', body)).status, 201, 'no version in force: opened as today');
    w = ROUND_CLOCK_VERSION;
    const again = await post(node.port, '/round', body);
    assert.notEqual(again.status, 409, `a held v${CENSUS_ROLE_FLOOR_VERSION - 1} round is still served (${again.text})`);
    w = { pending: true };
    const other = { ...contract(CENSUS_ROLE_FLOOR_VERSION - 1), censusHeight: 900001 };
    assert.equal((await post(node.port, '/round', encodeRoundContract(other))).status, 503);
  } finally { await node.close(); }
  // a seat reading no chain has no census to read the version in force from: it opens what it opens today
  const plain = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true });
  try { assert.equal((await post(plain.port, '/round', encodeRoundContract(contract(CENSUS_ROLE_FLOOR_VERSION - 1)))).status, 201); }
  finally { await plain.close(); }
});
