// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-page-census-2: ONE SEAT NAMES HONEST NODES "LEFT OUT, PROTOCOL TOO OLD" ON THE PAYING LOBBY LINE. committee.js readEvidence
// takes `tooOld` from whichever taken provider answered last (keptTooOld.set, last writer wins), checked against nothing, and keeps it even
// when that seat's census is later refused. The honest co-provider said nobody was left out; the page shows the liar's list.
// Safe behaviour: a node is said to be "left out, protocol too old" only when more than one seat (every provider taken) says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { censusEvidenceFor, tooOldFor } from '../src/committee.js';
import { approvalWords } from '../src/lobby.js';

const contract = { censusRoot: new Uint8Array(32).fill(0x92) };
const ev = (n) => ({ transaction: `02000000${n}`, position: 0, branch: [] });
const HONEST_NODE = 'cd'.repeat(32);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const fetcher = async (url) => {
  const host = new URL(url).host;
  if (host === 'evil.example') { await delay(30); return new Response(JSON.stringify({ entries: [ev(1)], tooOld: [{ node: HONEST_NODE, speaks: [1] }] }), { status: 200 }); }
  return new Response(JSON.stringify({ entries: [ev(1)], tooOld: [] }), { status: 200 });
};

test('q90-2 one seat alone does not get an honest node shown as "left out, protocol too old"', async () => {
  const got = await censusEvidenceFor('ab'.repeat(32), contract, ['https://honest.example', 'https://evil.example'], { fetcher });
  const kept = tooOldFor(contract);
  const words = approvalWords(null, kept);
  console.log('  MEASURED q90-2:', JSON.stringify({ providers: got.from, honestSaid: [], shown: kept.map((x) => x.node.slice(0, 8)), words }));
  assert.deepEqual(kept.map((x) => x.node), [], 'one seat\'s word put an honest node on the lobby line as left out');
});
