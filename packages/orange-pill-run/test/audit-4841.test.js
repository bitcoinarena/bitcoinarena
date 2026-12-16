// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4841 (audit wf20 e0-pat-opr 1): regression test.
// wf20 e0-pat-opr 1 (find-only), P5/P4 - bypass of #4379 (and #3755/#3374) through the #4378 network bound: ruling #4438 (3) bounds the
// never-played rows of one network (/24, /48) to unplayedNetRows (2,000) per round and answers a full network 429 "try again in a few
// minutes" - "never a lock for the day". But nothing bounds how fast one key-less stranger refills it: every POST /attempt from a fresh key
// is that key's first, open attempt (one per key, ruling (2)), a started free attempt lives submitMs (10 min), and when the network is full the
// oldest timed-out rows are dropped only for the caller who asks next. A stranger who sends 5 fresh-key POST /attempt a second (3,000 per
// 10 minutes, nothing submitted) from one shared IPv4 keeps the /24 at the bound, takes every slot that times out, and every honest player on
// that /24 gets 429 for as long as the stranger sends - the whole daily round.
// The safe behaviour (as #4379 / ruling #4438 (a)): a player who opened no attempt of the round is not kept out by other keys' throw-away
// attempts on its network, also while they go on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48 } from './server-helpers.mjs';

test("a stranger's steady 5 throw-away first attempts a second on a shared IPv4 do not keep the /24's honest players out of the daily round", async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0 } });   // the defaults: free daily rounds, submitMs 10 min, openAttemptsPerKey 1, unplayedNetRows 2,000
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23');
  const shared = '198.51.100.23', honestIp = '198.51.100.77';   // one /24: a shared NAT / campus network
  let opened = 0, tries = 0, refused = 0, why = null;
  // 40 minutes of the stranger's stream: one fresh key's POST /attempt every 200 ms (5 a second), never submitted
  for (let i = 0; i < 12000; i++) {
    const s = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: shared });
    if (s.ok) opened++;
    // an honest player of the same /24 (a fresh key, its first attempt) tries once a minute after the first 10 minutes
    if (i >= 3000 && i % 300 === 0) {
      tries++;
      const h = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: honestIp });
      if (!h.ok) { refused++; why = h.why; }
    }
    t += 200;
  }
  assert.equal(refused, 0, `while a stranger keeps sending 5 throw-away first attempts a second from fresh keys (${opened} opened in 40 min), ${refused} of ${tries} honest players' first attempts on the /24 were refused: "${why}"`);
});
