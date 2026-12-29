// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4798 (from wf20 d2-pat-donate-1, P5): one contribution share read re-reads and re-sorts the whole counted-round book, once per site key.
// GET /contribution-shares (any stranger, any ?height=) and every paid entry's donation split (contributionShareOf) call
// contributionBook.shareAt, which runs factsAt twice (every kept round JSON-parsed) and contributionProgress, whose per-site-key loop
// filters and sorts ALL facts again for each of the agreement's (up to 256) site keys. Nothing is cached.
// SAFE: on a book of a busy season one share read is answered in well under a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { MILESTONES, contributionFacts } from '../../arena-protocol/src/contribution.js';
import { createContributionBook } from '../src/contribution-book.js';
import { threadMs } from './thread-ms.js';

const k = (s, i) => taggedHash(`TEST/${s}`, Uint8Array.of(i >> 16, (i >> 8) & 255, i & 255));
const START = 1000;
const SITES = Array.from({ length: 256 }, (_, i) => Uint8Array.of(0x03, ...k('site', i)));
const agreement = { recipientPk: Uint8Array.of(0x02, ...k('rk', 1)), siteKeys: SITES, startHeight: START, base: { targetBps: 0, cliffBlocks: 0, days: 1 },
  tranches: MILESTONES.map((milestone) => ({ bps: 250, milestone, windowBlocks: 12960, expiresHeight: START + 157680 })), attributionFloorBps: 3000, tailBlocks: 52560 };
const ROUNDS = 6000, PER = 8;
const rounds = Array.from({ length: ROUNDS }, (_, i) => ({ roundId: toHex(k('round', i)), gameId: 'ab'.repeat(32), startMs: 1n, void: false,
  entries: Array.from({ length: PER }, (_, j) => ({ player: toHex(k('id', i * PER + j)), roundKey: toHex(k('rkey', i * PER + j)), stakeMsat: 100000n, payoutMsat: 0n,
    outcome: 'FAILED', score: 0, name: null, frontendPk: toHex(SITES[(i + j) % SITES.length]) })) }));
const hOf = new Map(rounds.map((r, i) => [`c:${r.roundId}`, START + Math.floor(i / 4)]));
const merged = { ok: true, rounds, evidence: rounds.map((r) => ({ roundId: r.roundId, contract: `c:${r.roundId}` })) };

test('one share read on a 6,000-round book (48,000 paid entries) with a 256-site agreement takes well under a second', () => {
  const book = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor: async () => merged, heightOf: (c) => hOf.get(c) ?? null });
  assert.equal(book.keep(merged), ROUNDS);
  const h = START + ROUNDS;
  const t0 = threadMs();
  const s = book.shareAt(agreement, h, 'testnet4');
  const ms = threadMs() - t0;
  console.log(`  MEASURED one shareAt: ${ms.toFixed(0)} ms (state ${s.state}, sites ${s.progress.sites.length})`);
  assert.ok(ms < 1000, `one GET /contribution-shares (or one paid entry's split) cost ${ms.toFixed(0)} ms of the seat's thread`);
});

test('a stranger walking ?height= over many heights, and a new round kept, stay bounded; the sites read as before', () => {
  const book = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor: async () => merged, heightOf: (c) => hOf.get(c) ?? null });
  book.keep(merged);
  const h = START + ROUNDS;
  const t0 = threadMs();
  let s;
  for (let i = 0; i < 40; i++) s = book.shareAt(agreement, h + 300 + i * 7, 'testnet4');
  const ms = threadMs() - t0;
  console.log(`  MEASURED 40 share reads at 40 heights: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 8000, `40 reads cost ${ms.toFixed(0)} ms (each must stay well under the second of the first test)`);
  // the same height asked again (a stranger's loop, every paid entry of one round) is answered from what was read
  const t1 = threadMs();
  for (let i = 0; i < 200; i++) book.shareAt(agreement, h, 'testnet4');
  const again = threadMs() - t1;
  console.log(`  MEASURED 200 share reads at one height: ${again.toFixed(0)} ms`);
  assert.ok(again < 1500, `200 reads at one height cost ${again.toFixed(0)} ms`);
  // the per-site numbers are what the old per-key loop answered: identities whose first paid entry carried the key, gross carried by it
  const facts = book.factsAt(h + 300 + 39 * 7, 'testnet4');
  const firstOf = new Map(), gross = new Map();
  for (const f of [...facts].sort((x, y) => x.height - y.height)) {
    if (!firstOf.has(f.identity)) firstOf.set(f.identity, f.frontendPk);
    gross.set(f.frontendPk, (gross.get(f.frontendPk) || 0n) + f.grossMsat);
  }
  for (const site of s.progress.sites) {
    assert.equal(site.identities, [...firstOf.values()].filter((x) => x === site.siteKey).length);
    assert.equal(site.grossMsat, String(gross.get(site.siteKey) || 0n));
  }
  assert.ok(contributionFacts(facts, agreement.siteKeys).rows.length === facts.length);
  // a round kept later is read at once (the cache follows the book)
  const before = book.shareAt(agreement, h + 300, 'testnet4');
  const extra = { roundId: toHex(k('round', 999999)), gameId: 'ab'.repeat(32), startMs: 1n, void: false,
    entries: [{ player: toHex(k('id', 999999)), roundKey: toHex(k('rkey', 999999)), stakeMsat: 100000n, payoutMsat: 0n, outcome: 'FAILED', score: 0, name: null, frontendPk: toHex(SITES[0]) }] };
  hOf.set(`c:${extra.roundId}`, START + 10);
  assert.equal(book.keep({ ok: true, rounds: [extra], evidence: [{ roundId: extra.roundId, contract: `c:${extra.roundId}` }] }), 1);
  const after = book.shareAt(agreement, h + 300, 'testnet4');
  assert.equal(after.progress.sites[0].identities, before.progress.sites[0].identities + 1);
});
