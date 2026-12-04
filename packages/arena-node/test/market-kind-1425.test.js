// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1425 (ruling #1417 for the 2.0 line, spec §0A.7b): a market round of protocol 40 names its kind in its contract (market_kind: book or
// pool) and its seats refuse the other type at the door - nothing inferred from batches. A book takes orders and no plain pick; a pool takes plain
// picks and no order, and no batch holding an order is signed in it. A round that names none keeps the certified-batch rule (#1411, #3948).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, LOSER } from './window-fixture.js';
import { skipTo } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-kind-1425', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `m${n}`, key: b32(0x60 + n), worldSecret: b32(0) });
const took = (p) => p.then((e) => ({ ok: 'taken', e }), (e) => ({ ok: String(e.message).slice(0, 120) }));

for (const kind of ['book', 'pool']) {
  test(`#1425 a round named a ${kind}: the other type is refused at the door, and the seats read the kind from the contract`, { timeout: 170000 }, async () => {
    // a round of 40 locks to an Arena lock: the fixture's federation answers the LNv2 module version a threshold of guardians would
    const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
    const w = await lockRound({ port, n: 3, stakeMsat: 10_000n, round: { ...ROUND, protocolVersion: 40, marketKind: kind }, endMs: Date.now() + 1800000,
      serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
    const facts = {};
    try {
      skipTo(Number(w.c.committeeTimeMs) + 100);
      facts.named = w.c.marketKind;
      facts.pick = (await took(lockAndPlay(w, player(1), { noMarks: true, pick: YES }))).ok;
      facts.order = (await took(lockAndPlay(w, player(2), { noMarks: true, pick: NO, order: { price: 55_000n } }))).ok;
      facts.isBook = w.nodes.map((d) => d.orderBook.isBook(w.rid));
    } finally { await w.close(); }
    console.log(`  MEASURED #1425 ${kind}:`, JSON.stringify(facts));
    assert.equal(facts.named, kind);
    if (kind === 'book') {
      assert.match(facts.pick, /names itself an order book: it takes orders, not a plain pick/);
      // the order passes the kind's door (this fixture's stock lock is then refused at a round of 40 for what it is: not an Arena lock)
      assert.doesNotMatch(facts.order, /names itself/);
      assert.deepEqual(facts.isBook, [true, true, true], 'a book before any batch: the contract says so');
    } else {
      assert.doesNotMatch(facts.pick, /names itself/);
      assert.match(facts.order, /names itself a pool: it takes plain picks, not orders/);
      assert.deepEqual(facts.isBook, [false, false, false]);
    }
  });
}
