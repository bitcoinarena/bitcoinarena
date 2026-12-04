// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-page-census-1: ONE SEAT'S GET /census `tooOld` LIST BREAKS THE PAYING LOBBY. committee.js readEvidence keeps a seat's
// `tooOld` with only `node` checked; lobby.js approvalWords does `(x.speaks || []).map(...)`. A seat answering speaks: "x" (or {}) makes
// lobbyLine throw for every paying row of that census root - index.html lobbyNow() maps every row through lobbyLine, so the lobby stalls.
// Safe behaviour: a malformed `speaks` from one seat never makes lobbyLine throw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { censusEvidenceFor, tooOldFor } from '../src/committee.js';
import { lobbyLine } from '../src/lobby.js';

const contract = { censusRoot: new Uint8Array(32).fill(0x91) };
const ev = (n) => ({ transaction: `02000000${n}`, position: 0, branch: [] });
const fetcher = async (url) => {
  const host = new URL(url).host;
  if (host === 'evil.example') return new Response(JSON.stringify({ entries: [ev(1)], tooOld: [{ node: 'cd'.repeat(32), speaks: 'x' }] }), { status: 200 });
  return new Response(JSON.stringify({ entries: [ev(1)] }), { status: 200 });
};
const row = { free: false, phase: 'open', joinable: true, stakeMsat: 100000n, committeeTimeMs: 0, entryCloseMs: 60000,
  signerNodesAgree: 7, needed: 5, said: [], names: [], disagrees: [], contract, seating: { state: 'pending' } };

test('q90-1 one seat\'s malformed tooOld.speaks does not make the paying lobby line throw', async () => {
  await censusEvidenceFor('ab'.repeat(32), contract, ['https://evil.example', 'https://honest.example'], { fetcher });
  const kept = tooOldFor(contract);
  console.log('  MEASURED q90-1 kept tooOld:', JSON.stringify(kept));
  let line, err = null;
  try { line = lobbyLine(row, 0, { census: () => null, tooOld: tooOldFor }); } catch (e) { err = e; }
  console.log('  MEASURED q90-1 lobbyLine:', err ? `THREW ${err.constructor.name}: ${err.message}` : line);
  assert.equal(err, null, `the paying row's lobby line threw on one seat's tooOld: ${err && err.message}`);
});
