// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c0-page-census-2: the page's standing census keys (arena-client committee.js standingKeysFor) take every record one seat lists in
// GET /census-key/records - no cap on the list, the answer read whole by r.json() - and for EACH record with a self-declared height at or
// below the round's census height, ask that seat GET /census-key/census one after the other (each allowed READ_MS = 30 s), BEFORE the
// record's transaction is even parsed or its epoch checked (census-key.js censusKeyRecordDue: "an anchor anyone can post must not buy a
// census read for nothing"). One hostile seat lists thousands of junk records and answers each census read slowly: the page's join
// (clientCommittee awaits standingKeysFor on any census holding a template-3 bond) is held for records x the delay.
// Safe behaviour: junk records cost no census read, and the reads a page makes for one seat's list are bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { standingKeysFor, BOND_TERMS } from '../../arena-client/src/committee.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';

const bond = { ...BOND_TERMS.regtest, tweakPoint: pageCurve.bondTweakPoint, combine: pageCurve.bondCombine };
const contract = { networkId: NETWORK_ID_REGTEST, censusHeight: 900010, censusConfirmations: 6 };
const N = 400, DELAY_MS = 10;

test('junk records one seat lists do not each buy a census read, one after another', async () => {
  let censusReads = 0;
  const records = Array.from({ length: N }, (_, i) => ({ transaction: `00${i.toString(16).padStart(6, '0')}`, position: 0, branch: [], height: 1, censusHeight: 1 + i }));
  const fetcher = async (url) => {
    if (url.endsWith('/census-key/records')) return new Response(JSON.stringify({ firstHeight: 0, records }), { status: 200 });
    if (url.includes('/census-key/census?')) { censusReads++; await new Promise((r) => setTimeout(r, DELAY_MS)); return new Response(JSON.stringify({ entries: [] }), { status: 200 }); }
    return new Response('no', { status: 404 });
  };
  const t0 = Date.now();
  const got = await standingKeysFor({ contract, nodes: ['https://hostile.example'], chain: { headers: [], firstHeight: 0 }, bond, verify: pageCurve.verify, fetcher });
  const ms = Date.now() - t0;
  assert.equal(got.ok, true);
  assert.ok(censusReads <= 16, `one seat's ${N} junk records cost ${censusReads} sequential census reads (${ms} ms at ${DELAY_MS} ms each; at a seat's 29 s each that is ${Math.round(censusReads * 29 / 3600)} h of a held join)`);
});

// and the answer itself (gap in #2740, which bounded GET /census, /committee and /seating at 4 MiB / 64 KiB / 256 KiB): GET /census-key/records
// is read whole by r.json() - one seat's 24 MiB answer is taken and every record in it acted on
test('a GET /census-key/records answer past the page\'s census bound is refused, not read whole', async () => {
  let censusReads = 0;
  const body = JSON.stringify({ firstHeight: 0, records: [{ transaction: '00', position: 0, branch: [], height: 1, censusHeight: 1 }] }) + ' '.repeat(24 * 1024 * 1024);
  const fetcher = async (url) => {
    if (url.endsWith('/census-key/records')) return new Response(body, { status: 200 });
    if (url.includes('/census-key/census?')) { censusReads++; return new Response(JSON.stringify({ entries: [] }), { status: 200 }); }
    return new Response('no', { status: 404 });
  };
  await standingKeysFor({ contract, nodes: ['https://hostile.example'], chain: { headers: [], firstHeight: 0 }, bond, verify: pageCurve.verify, fetcher });
  assert.equal(censusReads, 0, `a ${body.length}-byte records answer was read whole and its record acted on`);
});
