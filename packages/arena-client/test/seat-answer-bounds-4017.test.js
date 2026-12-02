// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4017 (follow-up of #3945 / #3946): answers of one seat the page still read whole with r.text() -
//   - join.js seriesTemplateOf (every fetchRound of a series round): GET /series-template, a normal answer;
//   - join.js readJoin: the signed advertisement fetched from the join link's advert=<url>, a hex line;
//   - market.js fetchSeriesTemplate: GET /series-template, a normal answer;
//   - client.js: the refusal texts of POST /round, GET /receipts, /entry, /round?id=, /transcript, and the whole body of
//     GET /federation-invoice and GET /stake, refusal or not.
// One seat answers with a gzip body (~100 KB on the wire, ~100 MB inflated): the tab held all of it. Each answer is now read up to a
// bound: a refusal's reason is cut at reasonUpTo's 4096 bytes, a normal answer over its bound is that seat not answering. And an
// honest answer still works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as J from '../src/join.js';
import { fetchRound, forgetRounds, joinFromQuery } from '../src/join.js';
import { fetchSeriesTemplate } from '../src/market.js';
import * as C from '../src/client.js';
import { Client, federationStakeFor } from '../src/client.js';
import { SEAT_TEXT_MAX } from '../src/reread.js';
import { seriesRound, seriesId } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';

// the bounds this fix sets (namespace reads, so the file still loads and fails on the reads before the fix)
const SERIES_LINE_BYTES_MAX = J.SERIES_LINE_BYTES_MAX ?? 256 * 1024, ADVERT_ANSWER_BYTES_MAX = J.ADVERT_ANSWER_BYTES_MAX ?? 1024;
const FEDERATION_INVOICE_BYTES_MAX = C.FEDERATION_INVOICE_BYTES_MAX ?? 64 * 1024, STAKE_ANSWER_BYTES_MAX = C.STAKE_ANSWER_BYTES_MAX ?? 4 * 1024;
const MB = 1024 * 1024;
const BAD_TOTAL = 96 * MB;
const CHUNK = 4096;
// the seat streams BAD_TOTAL bytes of `fill`, CHUNK at a time, counting what the page pulled
function hugeBody(counter, fill = 0x20) {
  const chunk = new Uint8Array(CHUNK).fill(fill);
  let sent = 0;
  return new ReadableStream({
    pull(c) { if (sent >= BAD_TOTAL) { c.close(); return; } sent += chunk.length; counter.pulled += chunk.length; c.enqueue(chunk); },
  });
}
const huge = (counter, status = 200, fill) => new Response(hugeBody(counter, fill), { status });
// "cut at the bound": the page read no more than the bound and the few chunks a stream reader has in flight
const cutAt = (counter, bound, what) => assert.ok(counter.pulled <= bound + 4 * CHUNK,
  `${what}: read ${counter.pulled} bytes of one seat's 96 MB answer (bound ${bound})`);

const b32 = (n) => new Uint8Array(32).fill(n);
const PERIOD = 8000n;
const G = 1788201000000n - (1788201000000n % PERIOD);
const TEMPLATE = {
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x71), simCoreHash: b32(0x5c),
  startTimeMs: G, entryCloseMs: G, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: G - 3600000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3, seriesGrid: true, seriesPeriodMs: PERIOD, seriesCount: 10800,
};
const LINE = seriesLineOf(TEMPLATE);
const SERIES = toHex(seriesId(TEMPLATE));

test('the bounds keep headroom over the largest honest answer', () => {
  for (const k of ['SERIES_LINE_BYTES_MAX', 'ADVERT_ANSWER_BYTES_MAX']) assert.equal(typeof J[k], 'number', `join.js exports no ${k}`);
  for (const k of ['FEDERATION_INVOICE_BYTES_MAX', 'STAKE_ANSWER_BYTES_MAX']) assert.equal(typeof C[k], 'number', `client.js exports no ${k}`);
  assert.ok(new TextEncoder().encode(LINE).byteLength * 16 <= SERIES_LINE_BYTES_MAX, `an honest series line is ${LINE.length} bytes`);
  assert.ok(129 * 4 <= ADVERT_ANSWER_BYTES_MAX);
});

test('join.js seriesTemplateOf: one seat\'s huge /series-template answer is cut at the bound, the next seat\'s honest line is taken', async () => {
  forgetRounds();
  const round = seriesRound(TEMPLATE, 2539);
  const id = toHex(roundId(round));
  const counter = { pulled: 0 };
  const fetcher = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/round') return new Response(encodeRoundContract(round));
    if (u.pathname === '/series-template') return u.host === 'bad.test' ? huge(counter) : new Response(LINE);
    return new Response('no', { status: 404 });
  };
  const got = await fetchRound(id, ['https://bad.test', 'https://good.test'], { fetcher });
  cutAt(counter, SERIES_LINE_BYTES_MAX, 'fetchRound\'s series template read');
  assert.ok(got && got.contract, 'the honest seat\'s template did not stand');
  assert.equal(got.contract.entryCloseMs, round.entryCloseMs);
  forgetRounds();
});

test('market.js fetchSeriesTemplate: one seat\'s huge answer is cut at the bound and counts as not answering; an honest line works', async () => {
  const counter = { pulled: 0 };
  const fetcher = async (url) => (new URL(url).host === 'bad.test' ? huge(counter) : new Response(LINE));
  const got = await fetchSeriesTemplate({ seriesIdHex: SERIES, nodes: ['https://bad.test', 'https://good.test'], fetcher });
  cutAt(counter, SERIES_LINE_BYTES_MAX, 'fetchSeriesTemplate');
  assert.equal(got.ok, true, got.why);
  assert.equal(got.from, 'https://good.test');
  // only the huge seat: no template, and the page says why
  const alone = await fetchSeriesTemplate({ seriesIdHex: SERIES, nodes: ['https://bad.test'], fetcher });
  assert.equal(alone.ok, false);
  assert.match(alone.why, /more than/);
});

const CONTRACT_HEX = readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const PLAIN = decodeRoundContract(fromHex(CONTRACT_HEX));
const PLAIN_ID = toHex(roundId(PLAIN));
const ADVERT = 'ab'.repeat(64);
const joinWith = (advertAnswer) => async (url) => {
  const u = new URL(url);
  if (u.host === 'ad.test') return advertAnswer();
  if (u.pathname === '/round') return new Response(encodeRoundContract(PLAIN));
  return new Response('no', { status: 404 });
};
const JOIN = `?round=${PLAIN_ID}&node=https://a.test,https://b.test&bond=https://a.test/bond&advert=https://ad.test/advert`;

test('join.js readJoin: a huge advertisement answer is cut at the bound; an honest one is taken', async () => {
  forgetRounds();
  const counter = { pulled: 0 };
  await assert.rejects(joinFromQuery(JOIN, { fetcher: joinWith(() => huge(counter, 200, 0x61)), kept: false }));
  cutAt(counter, ADVERT_ANSWER_BYTES_MAX, 'the advertisement read');
  const joined = await joinFromQuery(JOIN, { fetcher: joinWith(() => new Response(`${ADVERT}\n`)), kept: false });
  assert.equal(joined.advert.signedAdvert, ADVERT);
  forgetRounds();
});

// ---- client.js ----
const STAKED = { ...PLAIN, stakeMsat: 96000n, id: fromHex(PLAIN_ID) };
const want = netStakeMsat({ stakeMsat: 96000n, feeMsat: entryFeeMsat(96000n, J.feeBpsForRound(STAKED)), donationMsat: 0n });
const INVOICE = JSON.stringify({ round: PLAIN_ID, paymentHash: 'cd'.repeat(32), amountMsat: String(want), request: 'lnbcrt1' + 'q'.repeat(400) }) + '\n';

test('client.js federationStakeFor: a huge refusal and a huge 200 are cut at their bounds; the next seat\'s honest invoice is taken', async () => {
  for (const [status, bound] of [[502, SEAT_TEXT_MAX], [200, FEDERATION_INVOICE_BYTES_MAX]]) {
    const counter = { pulled: 0 };
    const fetcher = async (url) => (new URL(url).host === 'bad.test' ? huge(counter, status) : new Response(INVOICE));
    const stake = await federationStakeFor(STAKED, { nodes: ['https://bad.test', 'https://good.test'], fetcher });
    cutAt(counter, bound, `federationStakeFor (${status})`);
    assert.equal(stake.node, 'https://good.test');
    assert.equal(stake.amountMsat, want);
  }
  assert.ok(INVOICE.length * 16 <= FEDERATION_INVOICE_BYTES_MAX);
});

// the Client methods read the global fetch
async function withFetch(fake, fn) {
  const was = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await fn(); } finally { globalThis.fetch = was; }
}
const client = () => new Client({ base: 'http://seat.test', core: {}, sign: async () => new Uint8Array(64), verify: () => true });

test('client.js stakeSeen: a huge refusal is cut at the bound, a huge 200 is no answer; an honest answer works', async () => {
  const EID = b32(0xee);
  let counter = { pulled: 0 };
  const refused = await withFetch(async () => huge(counter, 409, 0x61), () => client().stakeSeen(EID));
  cutAt(counter, SEAT_TEXT_MAX, 'stakeSeen (409)');
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 409);
  assert.ok(refused.why.length <= SEAT_TEXT_MAX);
  counter = { pulled: 0 };
  const over = await withFetch(async () => huge(counter, 200), () => client().stakeSeen(EID));
  cutAt(counter, STAKE_ANSWER_BYTES_MAX, 'stakeSeen (200)');
  assert.equal(over.ok, false);
  const honest = await withFetch(async () => new Response(JSON.stringify({ entry: toHex(EID), state: 'SEEN', paidMsat: '96000' }) + '\n'), () => client().stakeSeen(EID));
  assert.deepEqual(honest, { ok: true, state: 'SEEN', paidMsat: 96000n });
  assert.equal(String((await withFetch(async () => new Response('no stake for that entry', { status: 404 }), () => client().stakeSeen(EID))).why), 'no stake for that entry');
});

test('client.js refusal texts (POST /round, /receipts, /entry, /round?id=, /transcript) are cut at the bound; an honest reason is kept', async () => {
  const where = { roundId: b32(7), entryId: b32(8) };
  const doors = [
    ['openRound', (c) => c.openRound({ ...PLAIN, nodes: [...PLAIN.nodes] }), 409],
    ['recoverReceipts', (c) => c.recoverReceipts(where), 404],
    ['entryFor', (c) => c.entryFor(b32(9)), 404],
    ['roundFor', (c) => c.roundFor(b32(9)), 404],
    ['resume', (c) => c.resume(where), 404],
  ];
  for (const [name, call, status] of doors) {
    const counter = { pulled: 0 };
    let why = '';
    try { await withFetch(async () => huge(counter, status, 0x61), () => call(client())); } catch (e) { why = e.message; }
    cutAt(counter, SEAT_TEXT_MAX, `${name}'s refusal`);
    assert.ok(why && why.length <= SEAT_TEXT_MAX + 200, `${name}: ${why.length} characters of refusal`);
    let honest = '';
    try { await withFetch(async () => new Response('this node holds no such thing\n', { status }), () => call(client())); } catch (e) { honest = e.message; }
    assert.match(honest, /: this node holds no such thing$/, `${name} lost an honest reason: ${honest}`);
  }
});
