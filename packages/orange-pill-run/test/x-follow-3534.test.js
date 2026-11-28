// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3534 (owner 2026-11-23 ~18:10Z "X folgen Pflicht ab sofort"): a player is placed for the daily bounty only while the linked X account follows
// @bitcoinarena_io - from the running round on. The save keeps the link either way (a later Check finds the follow); the lists ask X again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world, openRound, keypair, signIn, logOf, MIN } from './server-helpers.mjs';
import { DEFAULTS } from '../server/opr-service.mjs';

const xWorld = (start = '2026-11-23T18:20:00Z', cfg = {}) => world({ start, xAccounts: new Map([['alice', '111'], ['bob', '222'], ['carol', '333']]), cfg: { entrySats: DEFAULTS.entrySats, ...cfg } });
const gap = (w) => w.clock.add(16000);
async function play(w, r, kp, n) {
  assert.equal((await w.opr.saveLnAddress(kp.pk, `p${kp.pk.slice(0, 6)}@walletofsatoshi.com`)).ok, true);
  const s = await w.opr.startAttempt(kp.pk, { round: r.id }); assert.equal(s.ok, true, s.why); w.clock.add(60000);
  assert.equal((await w.opr.submitChecked(kp.pk, { attempt: s.attempt, token: s.token, log: logOf(n) }, {})).ok, true);
}

test('#3534 a link never asked about (saved before the rule) is not placed until asked; recheckUnchecked asks each once', async () => {
  const w = xWorld(); const r = await openRound(w);
  const a = keypair(), b = keypair();
  const ins = w.opr.db.prepare('INSERT INTO x_links (pubkey, user_id, username, linked_ms, checked_ms) VALUES (?, ?, ?, ?, ?)');
  ins.run(a.pk, '111', 'alice', w.clock.now() - 1000, w.clock.now()); ins.run(b.pk, '222', 'bob', w.clock.now() - 1000, w.clock.now());
  assert.match(w.opr.xOf(a.pk, r).why, /not checked yet whether @alice follows/);
  w.xNot.add('bob');
  const res = await w.opr.recheckUnchecked();
  assert.deepEqual([res.asked, res.follows, res.not, res.unread], [2, 1, 1, 0]);
  assert.equal(w.opr.xOf(a.pk, r).placed, true); assert.equal(w.opr.xOf(b.pk, r).placed, false);
  assert.equal((await w.opr.recheckUnchecked()).asked, 0, 'asked once');
});
