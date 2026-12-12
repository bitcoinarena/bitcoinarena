// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4638 (wf1489 a20 d0-longrun-donate-1): A SEAT BACK AFTER MORE THAN 3 DAYS (or a seat that joined later) NEVER READS THE COUNTED ROUNDS IT MISSED.
// The server refreshes the contribution book every 30 min with the window { fromMs: now - 3 days, toMs: now, days: 3 } (server.js), and the
// book keeps only what that window returns; nothing ever reads older rounds again. A seat that was down from day 1 to day 8 holds a hole for
// good, so its contribution share at a height differs from the seats that ran throughout - the donation split of every later round differs.
// Safe behaviour: after the seat is back and refreshes as the server does, it holds the same counted rounds (and answers the same share) as a
// seat that never stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { MILESTONES } from '../../arena-protocol/src/contribution.js';
import { createContributionBook } from '../src/contribution-book.js';

const DAY = 86400000;
const k = (s, i) => taggedHash(`TEST/${s}`, Uint8Array.of(i >> 8, i & 255));
const SITE = Uint8Array.of(0x03, ...k('site', 1));
const START = 1000;
const agreement = { recipientPk: Uint8Array.of(0x02, ...k('rk', 1)), siteKeys: [SITE], startHeight: START, base: { targetBps: 0, cliffBlocks: 0, days: 1 },
  tranches: MILESTONES.map((milestone) => ({ bps: 250, milestone, windowBlocks: 12960, expiresHeight: START + 157680 })), attributionFloorBps: 3000, tailBlocks: 52560 };
// three counted rounds, one new identity through his site each, on day 0, day 3 and day 5 (regtest scale: T1 is 3 identities)
const days = [0, 3, 5];
const rounds = days.map((d, i) => ({ roundId: toHex(k('round', i)), gameId: 'ab'.repeat(32), startMs: BigInt(d * DAY + 3600000), void: false,
  entries: [{ player: toHex(k('id', i)), roundKey: toHex(k('rkey', i)), stakeMsat: 100000n, payoutMsat: 0n, outcome: 'FAILED', score: 0, name: null, frontendPk: toHex(SITE) }] }));
const heightOf = (c) => START + rounds.findIndex((r) => `c:${r.roundId}` === c);
// the seats' signed season accounts for a window: the counted rounds that started in it (as seasonAccounts reads them)
const accountsFor = async (w) => {
  const list = rounds.filter((r) => Number(r.startMs) >= w.fromMs && Number(r.startMs) <= w.toMs);
  return { ok: true, rounds: list, evidence: list.map((r) => ({ roundId: r.roundId, contract: `c:${r.roundId}` })) };
};

test('a seat down from day 1 to day 8 holds the same counted rounds and share as a seat that ran throughout', async () => {
  const always = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor, heightOf });
  const back = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor, heightOf });
  for (let nowMs = 0; nowMs <= 10 * DAY; nowMs += 30 * 60000) {
    const w = { fromMs: nowMs - 3 * 86400000, toMs: nowMs, days: 3 };   // the server's refresh, every 30 min
    await always.refresh(w);
    if (nowMs < 1 * DAY || nowMs >= 8 * DAY) await back.refresh(w);  // the second seat is offline (update, outage) from day 1 to day 8
  }
  const h = START + 100;
  const a = always.shareAt(agreement, h, 'regtest'), b = back.shareAt(agreement, h, 'regtest');
  console.log('  MEASURED held:', JSON.stringify({ always: always.held(), back: back.held() }), 'share:', a.shareBps, b.shareBps);
  assert.equal(always.held().n, 3);
  assert.equal(back.held().n, always.held().n, 'the seat back after 7 days never reads the rounds it missed (book has a hole for good)');
  assert.equal(b.shareBps, a.shareBps, 'two honest seats answer different contribution shares at the same height');
});

test('a seat restored onto a fresh DB on day 9 reads the rounds it never held (up to the 90 days a seat serves)', async () => {
  const always = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor, heightOf });
  for (let nowMs = 0; nowMs <= 9 * DAY; nowMs += 30 * 60000) await always.refresh({ fromMs: nowMs - 3 * DAY, toMs: nowMs, days: 3 });
  const asked = [];
  const fresh = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor: async (w) => { asked.push(w); return accountsFor(w); }, heightOf });
  await fresh.refresh({ fromMs: 9 * DAY - 3 * DAY, toMs: 9 * DAY, days: 3 });
  assert.equal(asked[0].days, 90);
  assert.equal(fresh.held().n, 3);
  // once read in full, the next refresh asks the usual window again
  await fresh.refresh({ fromMs: 9 * DAY + 1800000 - 3 * DAY, toMs: 9 * DAY + 1800000, days: 3 });
  assert.equal(asked[1].days, 3);
});

test('a failed read keeps the mark: the next window still reaches back to it', async () => {
  let fail = false;
  const b = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor: async (w) => (fail ? { ok: false, why: 'no seat answered' } : accountsFor(w)), heightOf });
  await b.refresh({ fromMs: -3 * DAY, toMs: 0, days: 3 });
  fail = true; await b.refresh({ fromMs: 3 * DAY, toMs: 6 * DAY, days: 3 });
  assert.equal(b.covered(), 0);
  fail = false; await b.refresh({ fromMs: 4 * DAY, toMs: 7 * DAY, days: 3 });
  assert.equal(b.held().n, 3);
  assert.equal(b.covered(), 7 * DAY);
});
