// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4554 (audit wf20 c0-outsider-census-2, gap in #1367): a stranger's POST /absent offer is what GET /absent serves for any census root no claim
// STOOD for - and no claim ever stands for an ordinary root that leaves nobody out (roster.js absentCensus runs only when the chain
// census's root differs). The page (arena-client committee.js absenceFor) takes the FIRST seat's GET /absent answer with a claims list
// and checks it (absenceFromChain): a junk claim naming a node of the round's own census refuses the join ("the round's census leaves
// out a node without proof"). So one unsigned POST per seat, from anyone, refuses every player's join of every 22+/40 round on that
// census root. SAFE: GET /absent serves only a claim that stood here (or the page does not refuse on an unchecked offer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';
import { absenceFromChain } from '../../arena-protocol/src/client-committee.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

const hex = (n) => n.toString(16).padStart(2, '0').repeat(32);
// 30 headers, an hour apart, so the census block's median time can be read
const headers = Array.from({ length: 30 }, (_, i) => { const h = new Uint8Array(80); const t = 1_790_000_000 + i * 3600; h[68] = t & 255; h[69] = (t >>> 8) & 255; h[70] = (t >>> 16) & 255; h[71] = (t >>> 24) & 255; return h; });

// what the page does with the first seat's GET /absent answer (arena-client/src/committee.js absenceFor): none held -> nobody absent
const pageAbsence = (served, { contract, entries }) => (served && Array.isArray(served.claims)
  ? absenceFromChain({ contract, claim: served, evidenceOf: () => [], headers, firstHeight: 0, bond: null, verify: () => true, entries })
  : { ok: true, absent: [] });

test('a stranger\'s unchecked POST /absent offer is not served as the root\'s claim and does not refuse an honest round', () => {
  const round = { db: openStore(), get: () => null, now: () => Date.now() };
  const book = presenceBook({ round, roster: { chainFor: () => null, censusFor: () => ({ ok: false }) }, verify: () => true });
  // an honest 40 round whose census leaves nobody out: the round's census holds nodes A..F, and no claim stood for its root anywhere
  const root = hex(0x77);
  const entries = [1, 2, 3, 4, 5, 6].map((n) => ({ pubkey: Uint8Array.from(Buffer.from(hex(n), 'hex')) }));
  const contract = { protocolVersion: TWO_ZERO_VERSION, censusHeight: 20 };
  assert.equal(book.stoodClaimFor(root), null, 'before: GET /absent answers 404 for the root');
  assert.equal(pageAbsence(book.stoodClaimFor(root), { contract, entries }).ok, true, 'before: the page joins');
  // THE STRANGER: one POST /absent { root, claims: [{ node: <an honest node of the census>, proofs: [] }] } - no signature, no bond
  const k = book.keepClaim(root, { root, claims: [{ node: hex(3), proofs: [] }], certs: {} });
  assert.equal(k.ok, true, 'POST /absent takes it (201 offered)');
  const served = book.stoodClaimFor(root);   // what GET /absent?root= answers (server.js: presence.stoodClaimFor, kanban #4554)
  const page = pageAbsence(served, { contract, entries });
  console.log('GET /absent serves:', JSON.stringify(served), '-> page:', JSON.stringify(page));
  assert.equal(page.ok, true, `the honest round is refused at the page after one stranger POST /absent: ${page.why}`);
  assert.equal(book.claimsFor(root).length, 1, 'the offer is still kept for this seat\'s own census to try (kanban #1367)');
});

test('a claim that stood for the root is served, and an offer beside it changes nothing', () => {
  const round = { db: openStore(), get: () => null, now: () => Date.now() };
  const book = presenceBook({ round, roster: { chainFor: () => null, censusFor: () => ({ ok: false }) }, verify: () => true });
  const root = hex(0x78);
  const real = { claims: [{ node: hex(9), proofs: [] }], certs: {} };
  assert.equal(book.standClaim(root, real), true);
  assert.equal(book.keepClaim(root, { root, claims: [{ node: hex(3), proofs: [] }], certs: {} }).ok, true);
  assert.deepEqual(book.stoodClaimFor(root), real, 'GET /absent serves the claim that stood');
  assert.equal(book.claimsFor(root).length, 2, 'the census still tries every offer (kanban #1367)');
});
