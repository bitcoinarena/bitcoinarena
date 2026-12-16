// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4560 (audit wf20-c0-page-custody-1).
// wf20-c0-page-custody-1 (audit #1489 run #4535): ONE SEAT'S GET /funding ANSWER MUST NOT COST THE PROPOSALS PAGE AN UNBOUNDED NUMBER OF
// BIP-340 VERIFIES. The forum page (src/arena-ui/proposals/forum.js refresh) calls fetchProposals with window.ARENA_CURVE.verify on the
// main thread. One seat of the node list answers with tens of thousands of `names` rows (the same well-formed record repeated, no dedup)
// and tens of thousands of comments with made-up signatures under a proposal five honest seats hold. Safe: the work one seat can cause
// per read is bounded (same pattern as #1864 for the lobby, #1684 for /federations).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signedProposal, fetchProposals } from '../src/funding-page.js';
import { encodePlayerName } from '../../arena-protocol/src/player-name.js';
import { encodeFundingComment } from '../../arena-protocol/src/funding.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const curve = { pointX: (k) => schnorr.getPublicKey(k), signSchnorr: (m, k) => schnorr.sign(m, k) };
const NET = '1060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15';
const N = 20000;
const LIMIT = 2000;

function setup() {
  const sk = Uint8Array.from({ length: 32 }, (_, i) => i + 7);
  const p = signedProposal({ curve, secretKey: sk, networkId: NET, publishedHeight: 156900, amountSats: 21000, lnurl: 'relay@example.org', purpose: 'Run a second relay' });
  const honest = { tip: 157000, proposals: [{ hex: p.hex, comments: [] }], names: [] };
  const nodes = ['https://s1', 'https://s2', 'https://s3', 'https://s4', 'https://s5', 'https://evil'];
  return { p, honest, nodes };
}
const fetcherFor = (honest, evil) => async (u) => ({ ok: true, json: async () => (u.startsWith('https://evil') ? evil : honest) });

test('one seat\'s names list: verifies per read stay bounded', async () => {
  const { p, honest, nodes } = setup();
  const player = schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  const body = encodePlayerName({ networkId: fromHex(NET), player, atMs: 1n, name: 'Alice' });
  const hex = toHex(Uint8Array.from([...body, ...new Uint8Array(64).fill(1)]));
  const row = { player: toHex(player), name: 'Alice', atMs: '1', hex };
  const evil = { tip: 157000, proposals: [{ hex: p.hex, comments: [] }], names: Array.from({ length: N }, () => row) };
  let calls = 0;
  const verify = (s, m, k) => { calls++; return schnorr.verify(s, m, k); };
  const r = await fetchProposals({ nodes, needed: 5, fetcher: fetcherFor(honest, evil), verify });
  assert.equal(r.ok, true);
  assert.ok(calls <= LIMIT, `one seat's ${N} name rows cost the page ${calls} BIP-340 verifies in one read`);
});

test('one seat\'s comment list under a held proposal: verifies per read stay bounded', async () => {
  const { p, honest, nodes } = setup();
  const author = schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, i) => i + 2));
  const comments = Array.from({ length: N }, (_, i) => {
    const body = encodeFundingComment({ proposalId: fromHex(p.id), parentId: null, author, atHeight: 156901 + i, text: 'x' });
    return { hex: toHex(Uint8Array.from([...body, ...new Uint8Array(64).fill(1)])) };
  });
  const evil = { tip: 157000, proposals: [{ hex: p.hex, comments }], names: [] };
  let calls = 0;
  const verify = (s, m, k) => { calls++; return schnorr.verify(s, m, k); };
  const r = await fetchProposals({ nodes, needed: 5, fetcher: fetcherFor(honest, evil), verify });
  assert.equal(r.ok, true);
  assert.ok(calls <= LIMIT, `one seat's ${N} comments cost the page ${calls} BIP-340 verifies in one read`);
});
