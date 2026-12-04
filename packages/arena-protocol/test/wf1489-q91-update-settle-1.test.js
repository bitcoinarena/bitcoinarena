// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 wf1489-q91-update-settle-1, the effect (find only): the #3855 creator-only committee comes back when the creator writes its round at
// protocol 35 instead of 36 - which every seat's POST /round takes (arena-node test wf1489-q91-update-settle-1). The committee is the round's
// settlement signer set: it signs the payout of every stake. SAFE: no contract a seat takes (rulesStand passes, census minimum met) seats the
// creator's key alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRules, rulesStand } from '../src/rules.js';
import { drawCommittee } from '../src/sortition.js';
import { meetsCensusMinimum } from '../src/census.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../src/test-donation-sets.js';
import { donationSetId } from '../src/donation.js';
import { ROUND_CLOCK_VERSION, SUPPORTED_PROTOCOL_VERSIONS, speaksVersion } from '../src/constants.js';
import { versionInForce, writtenVersionRefusal } from '../src/version-in-force.js';

const CENSUS_ROLE_FLOOR_VERSION = 36;   // 2.0 port: 2.0 counts the role floor for every round (#3571); the 1.9 gate's number
const b32 = (n) => new Uint8Array(32).fill(n);
const GAME = b32(0x5a);
const round = (protocolVersion) => ({
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion,
  rules: buildRules({ claimWindowDays: 1, bondMinGameVerifySats: 5_000_000n, bondMinSettlementSats: 5_000_000n }),
});
const entry = (n, bondSats) => ({ pubkey: b32(0x10 + n), txid: b32(0x30 + n), vout: 0, bondSats, height: 1, roles: ['game', 'settlement'], hostedGames: [GAME], spent: false,
  advert: { protocolVersions: SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v >= 27) } });

test('the #3855 shape written at protocol 35 does not seat the creator alone', () => {
  const entries = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => entry(n, 50000n)), entry(0x40, 5_000_000n)];
  for (const v of [CENSUS_ROLE_FLOOR_VERSION, CENSUS_ROLE_FLOOR_VERSION - 1]) {
    const c = round(v);
    // kanban #4189 (ruling #4393): a seat takes a NEW round only at the version in force at its census height, or above
    const inForce = versionInForce(entries, { network: 'regtest', versions: SUPPORTED_PROTOCOL_VERSIONS }).version;
    const floor = writtenVersionRefusal({ written: v, inForce });
    const stands = rulesStand(c).ok && speaksVersion(v) && !floor;
    const min = meetsCensusMinimum(entries, c, 'settlement');
    let drawn = null, threw = null;
    try { drawn = drawCommittee({ entries, contract: c, role: 'settlement', committeeSeed: b32(0x77) }).map((e) => e.pubkey[0].toString(16)); } catch (e) { threw = e.message; }
    console.log(`  FACTS v${v}: in force ${inForce} (${ROUND_CLOCK_VERSION} newest); speaks+rulesStand+floor=${stands}; census minimum ok=${min.ok} have=${min.have}; settlement draw ${threw ? `refused (${threw.slice(0, 60)})` : `[${drawn}]`}`);
    assert.ok(!(stands && min.ok && drawn && drawn.length === 1 && drawn[0] === '50'),
      `protocol ${v}: a contract every seat takes seats the creator's key 0x50 alone as the settlement committee (census minimum met by ${min.have} keys)`);
  }
});
