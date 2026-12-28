// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92 outsider-nostr-1: THE FAUCET'S NIP-98 DOORS RUN A FULL BIP-340 CHECK FOR ANY STRANGER, BEFORE ANY CHEAP CHECK, WITH NO BUDGET.
//
// GET /feedback/mine and POST /feedback/social|link|verify (tools/faucet.mjs) hand the `Authorization: Nostr <base64 event>` header to
// feedback-store authOf (through mine()), once per configured URL (MINE_URLS / S2_BASES). authOf calls eventRefusal(e, { kinds: [27235] })
// first - and that verifies the Schnorr signature - and only then looks at the cheap things: is the event within a minute of now, does it
// name this URL and method. No door limits these calls before the check (the social/link/verify limits come after a sign-in stands), and a
// refused (id, sig) is not remembered. So one frozen header - a junk signature, dated a year ago, naming another URL - costs the faucet's
// one event loop a full BIP-340 verify on every request, for ever: the relay's own door has a signature budget and a refused-pair memo for
// exactly this (kanban #3044, #3145); the faucet, which pays the sats, has neither.
//
// Safe behaviour: a sign-in that cannot stand on its cheap fields (age, u, method) is refused before its signature is read, and the same
// refused (id, sig) is not verified again - so a stranger's replayed junk header costs about what a malformed one does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { openFeedbackStore, HTTP_AUTH_KIND } from '../src/feedback-store.js';
import { eventId } from '../src/nostr-relay.js';
import { threadMs } from './thread-ms.js';

const MINE = 'https://bitcoinarena.io/api/faucet/feedback/mine';

// a stranger's header: any key, a signature that is junk, dated a year ago, naming another URL - nothing about it can stand
const junk = () => {
  const e = { pubkey: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', created_at: Math.floor(Date.now() / 1000) - 365 * 86400,
    kind: HTTP_AUTH_KIND, tags: [['u', 'https://elsewhere.example/x'], ['method', 'GET']], content: '' };
  e.id = eventId(e); e.sig = 'ab'.repeat(64);
  return e;
};

test('q92 outsider-nostr-1: a stale, wrong-URL junk NIP-98 header is refused without a signature check, every time it is replayed', () => {
  const s = openFeedbackStore();
  const e = junk();
  const first = s.mine(e, { url: MINE, method: 'GET' });
  // the cheap control: the same header with a kind that is no sign-in (eventRefusal stops before the signature)
  const cheap = { ...e, kind: 1 };
  const N = 400;
  const time = (ev) => { const t0 = threadMs(); for (let i = 0; i < N; i++) s.mine(ev, { url: MINE, method: 'GET' }); return (threadMs() - t0) / N; };
  time(e); time(cheap);   // warm both paths
  const perJunk = time(e), perCheap = time(cheap);
  console.log(`  FACTS: refused with ${JSON.stringify(first.why)}; per replayed junk header ${perJunk.toFixed(3)} ms, per malformed header ${perCheap.toFixed(3)} ms `
    + `(x${(perJunk / perCheap).toFixed(0)}); ${N} replays held the loop ${(perJunk * N).toFixed(0)} ms`);
  assert.equal(first.ok, false);
  assert.doesNotMatch(String(first.why), /signature/, 'a header dated a year ago and naming another URL was refused only after its BIP-340 check: '
    + 'every stranger request pays the faucet a full signature verify before the cheap checks');
  assert.ok(perJunk < perCheap * 5 + 0.05, `a replayed junk header costs ${perJunk.toFixed(3)} ms of the faucet's loop each time (a malformed one ${perCheap.toFixed(3)} ms): `
    + 'no refused-pair memo, no budget - ~1,000 requests a second hold the faucet\'s one thread');
});
