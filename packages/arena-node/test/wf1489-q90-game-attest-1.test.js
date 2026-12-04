// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-game-attest-1 (malicious game author): an attested market's manifest may name ANY round_period a day divides -
// down to 1 ms. seriesPeriodFits takes it, the series writer stamps it on the template and enumerates every round of 72 h
// (seriesRoundsWithin builds one array of up to 86,400,000 indices per day, each then Round.open-ed), and the drawn attestor's
// due() lists every round whose window ended in the last 30 min (1.8 M rounds a pass). SAFE: a market's period has a floor
// (e.g. at least the 90 s grid / a minute), so a hostile manifest cannot make a seat that hosts it write millions of rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { seriesWriter } from '../src/series-writer.js';
import { testAttestedGame } from './plugins/sign.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { seriesPeriodFits } from '../../arena-protocol/src/manifest.js';
import { marketWindowOf } from '../../arena-protocol/src/attested.js';
import { seriesTemplate, seriesIndexAt, seriesRoundsWithin, roundsPerSeries } from '../../arena-protocol/src/series.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const TERMS = { nodeFeeBps: 100, donationBps: 50, question: 'Up or down this millisecond?', resolveAfterCloseMs: 600000n, deadlineAfterResolveMs: 600000n, sourceRule: 'BTC/USD 60 s TWAP, end vs start' };
const HOSTILE = testAttestedGame({ name: 'hostile-1ms-market', outcomes: [...UP_DOWN_OUTCOMES], threshold: 2, marketTerms: TERMS, roundPeriodMs: 1n });
const contract = (over) => ({
  networkId: NETWORK_ID_REGTEST, configHash: b32(0), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: HOSTILE.registration.gameId, simCoreHash: b32(0), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: 0n, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 600, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(7)], ...over,
});

test('a market manifest naming a 1 ms round_period is refused, not written as 86.4 M rounds a day', () => {
  const m = HOSTILE.registration.manifest;
  // the protocol takes it: a day holds 86,400,000 rounds of 1 ms
  const fits = seriesPeriodFits(m);
  const window = marketWindowOf({ entryCloseMs: 1790600000123n }, m);
  const k = seriesIndexAt(NETWORK_ID_REGTEST, NOW + 73 * 3600000);
  const t = seriesTemplate(contract(), k);
  let writer = null, threw = null;
  try { writer = seriesWriter(new Round(openStore(), () => NOW, { plugins: [HOSTILE.registration] }), t); } catch (e) { threw = e.message; }
  // what the writer would walk: only the first 10 seconds of its 72 h horizon, to keep this test cheap
  const tenSeconds = writer ? seriesRoundsWithin(t, t.startTimeMs, t.startTimeMs + 10000n).length : 0;
  console.log(JSON.stringify({ fits, window: window.ok ? { startMs: String(window.window.startMs), endMs: String(window.window.endMs) } : window.why,
    writerRefused: threw, stampedPeriod: String(t.seriesPeriodMs), roundsPerDay: writer ? roundsPerSeries(t.seriesPeriodMs) : null, roundsInFirst10s: tenSeconds }, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
  assert.equal(fits.ok, false, `seriesPeriodFits must refuse a 1 ms market period; it answered ${JSON.stringify(fits, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`);
  assert.ok(threw, `the series writer must refuse the 1 ms market's series; it took it, stamped period ${t.seriesPeriodMs} ms and would write ${tenSeconds} rounds for every 10 s of its 72 h horizon`);
});
