// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 d0-page-halt-1: the page's standing census keys (committee.js standingKeysFor, the census-key escrow) are read from up to 3 seats,
// deduplicated by transaction with the FIRST answering seat's copy kept - its seat-written `height` / `censusHeight` and its evidence door.
// One hostile seat that lists an honest record's transaction first (with a far height, or then failing its /census-key/census read) hides
// the record the honest seats list: the honest copy is never judged, the epoch's key is missing, every template-3 bond of that key fails
// and the page cannot join the round (cached per network in STANDING_KEPT for every later round at or below that census height).
// Safe behaviour: a record a seat lists is judged on the honest seats' copies too; one seat's copy does not shadow them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { standingKeysFor } from '../src/committee.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const TX = '02000000' + 'ab'.repeat(60);          // the honest anchor transaction (its validity is not what this checks)
const contract = { networkId: NETWORK_ID_TESTNET4, censusHeight: 170000, censusConfirmations: 6 };
const honestItem = { transaction: TX, height: 165000, position: 3, censusHeight: 164000, branch: [] };
const seats = ['https://evil.example', 'https://honest-a.example', 'https://honest-b.example'];

function fetcherWith(evilItem, evilCensusOk) {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    const evil = url.startsWith('https://evil.example');
    if (url.endsWith('/census-key/records')) {
      if (!evil) await new Promise((r) => setTimeout(r, 20));      // the hostile seat simply answers first
      return new Response(JSON.stringify({ firstHeight: 160128, records: [evil ? evilItem : honestItem] }), { status: 200 });
    }
    if (url.includes('/census-key/census')) {
      if (evil && !evilCensusOk) return new Response('no', { status: 404 });
      return new Response(JSON.stringify({ entries: [] }), { status: 200 });
    }
    return new Response('no', { status: 404 });
  };
  return { fetcher, asked };
}

// THE ANCHOR IS JUDGED BEFORE ITS CENSUS IS READ (kanban #4627): TX here is no anchor, so since #4627 no copy of it buys a census read at all -
// the honest copy counts as judged when an honest seat's census is read for it, or when the honest seat's copy is refused by name
const judgedAtHonest = (got, asked) => asked.some((u) => u.startsWith('https://honest-') && u.includes('/census-key/census'))
  || (got.refused || []).some((w) => w.startsWith('https://honest-'));
const run = (f) => standingKeysFor({ contract, nodes: seats, chain: { headers: [], firstHeight: 0 }, bond: {}, verify: () => true, fetcher: f });

test('one seat listing the honest record with a made-up far height does not hide the honest seats\' copy', async () => {
  const { fetcher, asked } = fetcherWith({ ...honestItem, height: 9e15 }, true);
  const got = await run(fetcher);
  assert.equal(got.ok, true);
  assert.ok(judgedAtHonest(got, asked),
    `the honest copy of the record must be judged; census reads asked: ${JSON.stringify(asked.filter((u) => u.includes('/census-key/census')))}, refused: ${JSON.stringify(got.refused)}`);
});

test('one seat listing the honest record and then failing its census read does not hide the honest seats\' copy', async () => {
  const { fetcher, asked } = fetcherWith({ ...honestItem }, false);
  const got = await run(fetcher);
  assert.equal(got.ok, true);
  assert.ok(judgedAtHonest(got, asked),
    `after the hostile seat's census read fails, an honest seat listing the same record must be asked; refused: ${JSON.stringify(got.refused)}`);
});
