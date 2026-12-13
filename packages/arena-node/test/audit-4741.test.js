// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4741 (wf20 c1 longrun/custody 1, P5, gap in #2522 on 2.0): the 1.9 fix of #2522 (68b5d025c) kept at most FUNDING_COMMENTS_PER_AUTHOR_MAX (32)
// comments by one key on one proposal. That commit is not in the 2.0 line; #2722 bounded only unsignalled proposals (proposal / fee /
// leaderboard). A stranger's comments on any held proposal - even from ONE key - are each kept in funding_items for good (no pruning),
// forwarded fresh to every seat (forwardFunding) and BIP-340 checked again on every GET /funding list(). Over days of uptime the
// funding book and every GET /funding grow without bound.
// SAFE: one stranger cannot make a seat keep thousands of comments on one proposal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createFundingBook } from '../src/funding-book.js';
import { encodeFundingProposal, fundingProposalId, encodeFundingComment, fundingCommentId } from '../../arena-protocol/src/funding.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const N = 1500;

test('wf20 c1-1: one stranger key cannot make a seat keep 1500 comments on one funding proposal', { timeout: 240000 }, async () => {
  // the book POST /funding (server.js) hands every { kind, hex } to, unchanged: fundingBook.add(b.kind, b.hex)
  const book = createFundingBook({ db: openStore(':memory:'), verify: (s, m, k) => schnorr.verify(s, m, k), tip: async () => 156850, isBonded: () => false, activeAt: async () => ({ ok: true, nodes: [] }) });
  const seat = { funding: book };
  {
    const post = async (kind, hex) => { const r = await book.add(kind, hex); return r.ok ? 200 : (r.status || 400); };
    const sk = schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey();
    const author = schnorr.getPublicKey(sk);
    const P = { networkId: new Uint8Array(32).fill(7), author, publishedHeight: 156850, amountSats: 1n, lnurl: 'x@example.com', purpose: 'host' };
    const pid = fundingProposalId(P);
    assert.equal(await post('proposal', toHex(Uint8Array.from([...encodeFundingProposal(P), ...schnorr.sign(pid, sk)]))), 200);
    let ok = 0;
    for (let i = 0; i < N; i++) {
      const c = { proposalId: pid, parentId: null, author, atHeight: 156850, text: `spam ${i} ` + 'x'.repeat(200) };
      if (await post('comment', toHex(Uint8Array.from([...encodeFundingComment(c), ...schnorr.sign(fundingCommentId(c), sk)]))) === 200) ok++;
    }
    const t0 = performance.now();
    const listed = seat.funding.list();
    const ms = Math.round(performance.now() - t0);
    const kept = listed.reduce((s, p) => s + p.comments.length, 0);
    console.log(`  ONE KEY: ${ok} of ${N} comments answered 200, ${kept} kept on one proposal; one list() took ${ms} ms (each comment re-verified)`);
    assert.ok(kept <= 64, `one stranger key had ${kept} comments kept on one proposal (the 1.9 #2522 fix kept at most 32)`);
  }
});

// the same gap for player names (#2522 named them too): one per identity key, and identity keys cost nothing
import { encodePlayerName, playerNameId } from '../../arena-protocol/src/player-name.js';
test('wf20 c1-1b: one stranger cannot make a seat keep 1500 player names signed with fresh keys', { timeout: 240000 }, async () => {
  const NOW = 1797000000000;
  const book = createFundingBook({ db: openStore(':memory:'), verify: (s, m, k) => schnorr.verify(s, m, k), tip: async () => 156850, isBonded: () => false, activeAt: async () => ({ ok: true, nodes: [] }), now: () => NOW });
  let ok = 0;
  for (let i = 0; i < N; i++) {
    const sk = schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey();
    const r = { networkId: new Uint8Array(32).fill(7), player: schnorr.getPublicKey(sk), atMs: BigInt(NOW), name: `spam${i}` };
    if ((await book.add('name', toHex(Uint8Array.from([...encodePlayerName(r), ...schnorr.sign(playerNameId(r), sk)])))).ok) ok++;
  }
  const t0 = performance.now(); const kept = book.names().length; const ms = Math.round(performance.now() - t0);
  console.log(`  FRESH KEYS: ${ok} of ${N} names answered ok, ${kept} kept; one names() (every GET /funding) took ${ms} ms`);
  assert.ok(kept < N, `every one of ${N} stranger names was kept (${kept})`);
});

// keys are free: the per-author bound alone does not bound one stranger signing each comment with a fresh key (kanban #4741)
test('kanban #4741: fresh keys cannot make a seat keep more than FUNDING_COMMENTS_PER_PROPOSAL_MAX comments on one proposal', { timeout: 240000 }, async () => {
  const { FUNDING_COMMENTS_PER_PROPOSAL_MAX } = await import('../src/funding-book.js');
  assert.ok(Number.isInteger(FUNDING_COMMENTS_PER_PROPOSAL_MAX));
  const book = createFundingBook({ db: openStore(':memory:'), verify: (s, m, k) => schnorr.verify(s, m, k), tip: async () => 156850, isBonded: () => false, activeAt: async () => ({ ok: true, nodes: [] }) });
  const fresh = () => (schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey());
  const sk0 = fresh();
  const P = { networkId: new Uint8Array(32).fill(7), author: schnorr.getPublicKey(sk0), publishedHeight: 156850, amountSats: 1n, lnurl: 'x@example.com', purpose: 'host' };
  const pid = fundingProposalId(P);
  assert.equal((await book.add('proposal', toHex(Uint8Array.from([...encodeFundingProposal(P), ...schnorr.sign(pid, sk0)])))).ok, true);
  let refused = 0;
  for (let i = 0; i < FUNDING_COMMENTS_PER_PROPOSAL_MAX + 20; i++) {
    const sk = fresh();
    const c = { proposalId: pid, parentId: null, author: schnorr.getPublicKey(sk), atHeight: 156850, text: `fresh ${i}` };
    const r = await book.add('comment', toHex(Uint8Array.from([...encodeFundingComment(c), ...schnorr.sign(fundingCommentId(c), sk)])));
    if (!r.ok) { assert.equal(r.status, 429); refused++; }
  }
  assert.equal(book.list()[0].comments.length, FUNDING_COMMENTS_PER_PROPOSAL_MAX);
  assert.equal(refused, 20);
});
