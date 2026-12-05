// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q93 page-attest 1 (P8, P4; gap in the #3197/#3206/#3211 setOf fix; angle: the player page against one malicious seat).
// The page's price block (index.html ARENA_PRICES poll -> built -> setOf) keeps, of the seats on the voted price, ONE seat's whole set
// of protocol-5 readings: the set most seats serve byte for byte (n), then - on a tie of n - the set with the highest `w`, the SUM over
// its readings of how many seats serve each reading. A sum rewards length: one seat that copies the honest readings and PADS its set with
// readings of keys outside the committee (any 64-hex key, any 128-hex "signature"; the page has no committee keys and checks none) always
// has a higher w than every honest set it copied. Whenever the honest seats on the price serve different valid subsets (the case #3159 /
// #3211 measured: one reading late past SERVE_AFTER_MS at some seats) each honest set has n = 1, the padded set ties them on n and wins on
// w. Its readings go to the core and, via client.submitAttestedSample, into the player's signed InputBatch, and protocol-5
// priceSampleStands5 (checkBatchPrices) refuses a sample with a reading "not a key of the round's committee": the feed seats refuse the
// honest player's batch.
// SAFE: the sample the page keeps carries only readings an honest seat on the price served - never a reading that only one seat serves
// beside readings that stand without it; it stands by priceSampleStands5 for the round's committee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { centsToTapeUnits, priceSampleStands5 } from '../../arena-protocol/src/price-sample.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const from = '    (function () {\n      var P = window.ARENA_PRICES';
const at = HTML.indexOf(from); assert.ok(at > 0);
const BLOCK = HTML.slice(at, HTML.indexOf('\n    })();\n', at) + '\n    })();\n'.length);
const settle = () => new Promise((r) => setTimeout(r, 10));

function rig(answerOf) {
  const client = { offered: 0, got: [], submitAttestedSample: (x) => { client.got.push(x); return true; }, submitAttestedTape: () => true };
  const core = { step: () => { client.offered++; }, submitSample: () => true, submitTape: () => true };
  const window = { ARENA_CORES: { a: core }, unityInstance: { Module: { blwpNet: { inWorld: true, client } } } };
  const fetch = async (u) => { const a = answerOf(String(u)); return { ok: a.status === 200, status: a.status, json: async () => a.body }; };
  pageFunction(PAGE, ['window', 'ARENACLIENT', 'fetch', 'setInterval', 'clearInterval', 'console', 'AbortSignal'], BLOCK)(
    window, { centsToTapeUnits }, fetch, () => 1, () => {}, { log: () => {} }, { timeout: () => undefined });
  return { P: window.ARENA_PRICES, core, client };
}

const PRICE = 8297193;
const hx = (n, len) => n.toString(16).padStart(2, '0').repeat(len);
// the round's committee: 7 seat keys, each with its own signed reading of tick 2 (signatures stand in as distinct hex)
const COMMITTEE = [1, 2, 3, 4, 5, 6, 7].map((i) => hx(i, 32));
const offs = [-2, -1, 0, 1, 2, 3, -3];
const R = COMMITTEE.map((key, i) => ({ key, priceCents: PRICE + offs[i], signature: hx(0x10 + i, 64) }));
const sample = (readings) => ({ tick: 2, priceCents: PRICE, readings });
// three honest seats on the price, each with another valid subset (a late reading reached some of them): medians all PRICE, n = 1 each
const A = [R[0], R[1], R[2], R[3], R[4]];
const B = [R[0], R[1], R[2], R[3], R[4], R[5]];
const C = R.slice();
// the hostile seat: C's honest readings copied, padded with two readings of keys no committee holds (median still PRICE)
const JUNK = [{ key: 'e1'.repeat(32), priceCents: PRICE - 10, signature: 'f1'.repeat(64) }, { key: 'e2'.repeat(32), priceCents: PRICE + 10, signature: 'f2'.repeat(64) }];
const EVIL = [...C, ...JUNK];

test('wf1489-q93-page-attest-1: one seat padding the honest readings with junk keys does not set the readings the player\'s batch carries', async () => {
  const bodies = { 'http://seat-a': [A], 'http://seat-b': [B], 'http://seat-c': [C], 'http://evil': [EVIL] };
  const { P, core, client } = rig((u) => {
    const base = Object.keys(bodies).find((b) => u.startsWith(b + '/'));
    return { status: 200, body: { feed: true, samples: bodies[base].map(sample) } };
  });
  // the hostile seat may be listed anywhere: last here
  P.watch('ab'.repeat(32), ['http://seat-a', 'http://seat-b', 'http://seat-c', 'http://evil']);
  await settle();
  for (let i = 0; i < 4; i++) core.step({});
  const kept = P.samples.get(2);
  const keys = kept && kept.readings ? kept.readings.map((r) => r.key) : null;
  const outside = (keys || []).filter((k) => !COMMITTEE.includes(k));
  // what the feed seats do with that sample (checkBatchPrices -> priceSampleStands5): every committee reading's signature good
  const goodSigs = new Set(R.map((r) => r.signature));
  const st = kept && kept.readings ? priceSampleStands5({ roundId: new Uint8Array(32).fill(0xab), tick: 2,
    readings: kept.readings.map((r) => ({ key: r.key, priceCents: r.priceCents, signature: r.signature })), committee: COMMITTEE, threshold: 5,
    verify: (sig) => goodSigs.has(Buffer.from(sig).toString('hex')) }) : null;
  console.log(`FACTS: kept sample at tick 2 carries ${keys ? keys.length : 0} readings, ${outside.length} of keys outside the committee; `
    + `handed to the client for the signed batch: ${client.got.length}; the seats' check: ${st ? (st.ok ? 'stands' : st.why) : 'none kept'}`);
  assert.ok(kept && kept.readings, 'the honest seats on the price serve readings that stand: a sample is kept');
  assert.deepEqual(outside, [], 'a reading only the hostile seat serves, of a key outside the committee, is in the sample the player signs');
  assert.ok(st && st.ok, `the sample the page keeps does not stand at the feed seats: ${st && st.why}`);
});
