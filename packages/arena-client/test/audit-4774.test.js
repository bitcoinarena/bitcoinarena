// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4774 (wf20 d2-reorg-client-1): the login page's census (verify-page.js censusFromChain, kanban #4405/#4531) is "the newest census a few
// nodes name". It is not: it is the census of the FIRST round the first node lists that checks against the chain. One lagging (or
// lying) node listed first - the player's kept/chosen node or a ?node= link - names an old, real round whose census is far below the
// chain tip; that stale census wins over the newer one an honest node names, and fastStart stores it over the kept newer census
// (CENSUS_KEY, no height compared): every node bonded since disappears from the list, and nodes long gone (unbonded) are shown as
// "checked against the chain" and suggested.
// SAFE: given two checked censuses, the page keeps the newer one (higher census height).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x47);
import { toHex } from '../../arena-protocol/src/hash.js';
import { censusFromChain } from '../src/verify-page.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contractAt = (censusHeight) => ({
  networkId: NETWORK_ID_TESTNET4, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(1),
  startTimeMs: 1788200000000n, entryCloseMs: 1788200060000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 9000,
  exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792,
  timeFloor: 16384, timeCeil: 98304, minScore: 1,
  rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4), b32(7), b32(9)],
});

test('wf20 d2-reorg-client-1: the login page keeps the NEWEST checked census, not a stale one a lagging node lists first', async () => {
  const OLD = contractAt(100000), NEW = contractAt(120000);   // ~20000 blocks apart: months on testnet4
  const oldBytes = encodeRoundContract(OLD), newBytes = encodeRoundContract(NEW);
  const oldId = toHex(roundIdOf(OLD)), newId = toHex(roundIdOf(NEW));
  const GONE = 'aa'.repeat(32), HONEST1 = 'bb'.repeat(32), HONEST2 = 'cc'.repeat(32); const B = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
  const answer = (body) => new Response(typeof body === 'string' ? body : body, { status: 200 });
  const was = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://lagging.example/rounds')) return answer(JSON.stringify({ rounds: [{ id: oldId }] }));
    if (u.startsWith('https://lagging.example/round?id=' + oldId)) return answer(oldBytes);
    if (u.startsWith('https://honest.example/rounds')) return answer(JSON.stringify({ rounds: [{ id: newId }] }));
    if (u.startsWith('https://honest.example/round?id=' + newId)) return answer(newBytes);
    return new Response('no', { status: 404 });
  };
  try {
    // both rounds are real and both censuses check against the chain (an old census is still a census of Bitcoin's chain)
    const check = async () => ({ ok: true });
    const entriesOf = (c) => (Number(c.censusHeight) === 100000 ? [{ pubkey: B(GONE) }] : [{ pubkey: B(HONEST1) }, { pubkey: B(HONEST2) }]);
    const got = await censusFromChain(['https://lagging.example', 'https://honest.example'], { check, entriesOf });
    assert.equal(got.ok, true);
    assert.equal(got.height, 120000, `the page took the census at height ${got.height} (nodes ${[...got.keys].map((k) => k.slice(0, 4)).join(',')}) over the newer one at 120000`);
    assert.ok(got.keys.has(HONEST1) && !got.keys.has(GONE));
  } finally { globalThis.fetch = was; }
});
