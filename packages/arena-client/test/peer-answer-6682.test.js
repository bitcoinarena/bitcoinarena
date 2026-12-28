// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6682 (#6135): one node's malformed answer is left out, the others count.
// a22 n10-seat-client 2: the page's standing census keys (committee.js standingKeysFor, read by clientCommittee for every join). One seat's
// GET /census-key/records row whose `height` has no usable valueOf/toString makes Number(x) throw in num()/lowest(), outside every per-seat
// guard: the whole read rejects although the honest seats answered (audit-4544 / #4544 covered made-up numbers and failed reads, not this).
// Safe behaviour: that row is passed over, and the honest seats' record is judged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { standingKeysFor } from '../src/committee.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const TX = '02000000' + 'ab'.repeat(60), JUNK = '02000000' + 'cd'.repeat(60);
const contract = { networkId: NETWORK_ID_TESTNET4, censusHeight: 170000, censusConfirmations: 6 };
const honestItem = { transaction: TX, height: 165000, position: 3, censusHeight: 164000, branch: [] };
const seats = ['https://evil.example', 'https://honest-a.example', 'https://honest-b.example'];

async function read(evilRecords) {
  const fetcher = async (url) => {
    if (url.endsWith('/census-key/records'))
      return new Response(JSON.stringify({ firstHeight: 160128, records: url.startsWith('https://evil') ? evilRecords : [honestItem] }), { status: 200 });
    if (url.includes('/census-key/census')) return new Response(JSON.stringify({ entries: [] }), { status: 200 });
    return new Response('no', { status: 404 });
  };
  try { return await standingKeysFor({ contract, nodes: seats, chain: { headers: [], firstHeight: 0 }, bond: {}, verify: () => true, fetcher }); }
  catch (e) { return { ok: false, threw: e.message }; }
}
const honestJudged = (got) => (got.refused || []).some((w) => w.startsWith('https://honest-'));

test('control: a seat listing a junk record with a plain height does not stop the read', async () => {
  const got = await read([{ transaction: JUNK, height: 164990, position: 0, branch: [] }]);
  console.log('  FACTS control:', JSON.stringify(got));
  assert.equal(got.ok, true);
  assert.ok(honestJudged(got), 'the honest copy was not judged');
});
test('one seat listing a record whose height is an object without a usable toString does not stop the read', async () => {
  const got = await read([{ transaction: JUNK, height: { toString: 1 }, position: 0, branch: [] }]);
  console.log('  FACTS attack:', JSON.stringify(got));
  assert.equal(got.ok, true, `one seat's record row ended the whole read of the standing census keys: ${got.threw}`);
  assert.ok(honestJudged(got), 'the honest copy was not judged');
});
