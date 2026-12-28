// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTED UP OR DOWN CLIENT IN A BOOK ROUND (kanban #4414, #4410 ruling 12921 point 3, §0A.7b.4a, §25B.4): its Up/Down buttons go to the
// login page as MARKET ORDERS - at most 10c over the price now, 60 s, the chosen stake as the amount - and its frozen library is the newer
// bundle (the market kind). Rock Paper Scissors and Orange Pill Run have slim libraries of their own (kanban #6928).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { LIBS, LIBS_BOOK, LIB_KEY2, LIB_UPDOWN, LIB_RPS21, LIBS_OPR, LIBS_UPDOWN_V30, scriptsOf, clientHash } from '../../../tools/hosted-games/client.mjs';
import { confirmCheck, confirmOrderMost, handoffMake, CONFIRM_REQUEST, CONFIRM_PRICE_SCALE } from '../../arena-client/src/handoff.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const require = createRequire(import.meta.url);

function sandbox() {
  const W = {};
  for (const f of ['tools/hosted-games/hosted.js', 'tools/hosted-games/updown.js']) runInNewContext(readFileSync(join(ROOT, f), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  return W;
}

test('#4414 Up or Down loads the newer frozen library, pinned; Rock Paper Scissors and Orange Pill Run pin their own', () => {
  // kanban #5132: Up or Down v31 and Rock Paper Scissors v19 take the library frozen with #5124's key-2 rule (LIB_KEY2); 182b1d4e stays
  // frozen for v28-v30 (their built clients on disk), Orange Pill Run keeps the old one
  const up = scriptsOf('btc-updown-15m').find((s) => s.key === 'client');
  // kanban #3666: Up or Down v33 took the same library built from the neutral comments (LIB_UPDOWN, its package on disk); kanban #5152: the
  // protocol 42 versions (Up or Down v34, RPS v20) take the candidate's page bundle (LIB_P42, protocol up to 42)
  // v35: its own pin in LIBS_UPDOWN_V30, held to be a new enough one by hosted-updown-library-v35.test.js
  const pin = LIBS_UPDOWN_V30.find((l) => l[0] === 'client');
  assert.equal(up.path, pin[1]);
  assert.equal(up.hash, pin[2]);
  assert.equal(sha(readFileSync(join(ROOT, LIB_KEY2[1]))), LIB_KEY2[2]);
  assert.equal(sha(readFileSync(join(ROOT, LIB_UPDOWN[1]))), LIB_UPDOWN[2]);
  assert.equal(sha(readFileSync(join(ROOT, up.path))), up.hash);
  assert.equal(sha(readFileSync(join(ROOT, LIBS_BOOK.find((l) => l[0] === 'client')[1]))), '182b1d4e4787263eb1b42bc86f8852ed85aec534ef9ff18a2b769ca1ef1e168d');
  // Rock Paper Scissors 21 has its own slim library (kanban #6928); v20 keeps the page bundle (LIB_P42) on disk
  const rps = scriptsOf('rock-paper-scissors').find((s) => s.key === 'client');
  assert.equal(rps.path, LIB_RPS21[1]);
  assert.equal(sha(readFileSync(join(ROOT, rps.path))), LIB_RPS21[2]);
  // Orange Pill Run 4 has its own slim library too (kanban #6928); the old one stays on disk
  const opr = scriptsOf('orange-pill-run').find((s) => s.key === 'client'), oprPin = LIBS_OPR.find((l) => l[0] === 'client');
  assert.equal(opr.path, oprPin[1]);
  assert.equal(opr.path, 'tools/hosted-games/lib/arena-client-d556903a.js');
  assert.equal(sha(readFileSync(join(ROOT, opr.path))), oprPin[2]);
  assert.deepEqual(LIBS_BOOK.map((l) => l[0]), LIBS.map((l) => l[0]), 'the same libraries in the same order, only the client library newer');
  assert.match(clientHash('btc-updown-15m'), /^[0-9a-f]{64}$/);
  // the newer library reads the market kind (#1425 / #4410); the old one has no word for it
  const fresh = readFileSync(join(ROOT, up.path), 'utf8'), old = readFileSync(join(ROOT, 'tools/hosted-games/lib/arena-client.js'), 'utf8');
  assert.match(fresh, /marketKind/); assert.doesNotMatch(old, /marketKind/);
  const C = require(join(ROOT, up.path));
  assert.equal(typeof C.confirmOrderMost, 'function'); assert.equal(C.CONFIRM_PRICE_SCALE, CONFIRM_PRICE_SCALE);
});

test('#4414 the price now: the newest certified batch\'s clearing price of the book most seats hand, the side\'s; none: half', () => {
  const U = sandbox().ARENA_UPDOWN;
  assert.equal(U.priceNow([], 0), 50000);
  assert.equal(U.priceNow([null, { batches: [] }], 1), 50000);
  // (kanban #4769: the book at least two seats hand, the fuller on a tie - one seat alone sets no price)
  const books = [{ batches: [{ price: '61000' }] }, { batches: [{ price: '61000' }, { price: '64000' }] }, { batches: [{ price: '61000' }, { price: '64000' }] }];
  assert.equal(U.priceNow(books, 0), 64000);
  assert.equal(U.priceNow(books, 1), 36000);
});

test('#4414 a tap\'s market order: 10c over the price now, the most shares the stake pays at that limit with the 1 % fee, 60 s', () => {
  const U = sandbox().ARENA_UPDOWN;
  const most = (x) => confirmOrderMost(x);
  const o = U.marketOrderOf({ side: 0, priceNow: 64000, stakeSats: 1000, nowMs: 1_000_000, most });
  assert.equal(o.price, 74000);
  assert.equal(o.expiry, 1_060_000);
  assert.ok(most({ size: o.size, price: o.price }) <= 1000, 'the order may lose more than the stake');
  assert.ok(most({ size: o.size + 1, price: o.price }) > 1000, 'the stake buys one more share');
  assert.equal(U.marketOrderOf({ side: 1, priceNow: 95000, stakeSats: 1000, nowMs: 0, most }).price, CONFIRM_PRICE_SCALE - 1, 'the limit stays inside the scale');
  assert.equal(U.marketOrderOf({ side: 0, priceNow: 50000, stakeSats: 0, nowMs: 0, most }), null, 'no stake, no order');
});

test('#4414 the order request is what the confirmation page takes as an order; a pick stays a stake', () => {
  const W = sandbox(), A = W.ARENA_HOSTED;
  const C = { CONFIRM_REQUEST, CONFIRM_PRICE_SCALE };
  const h = handoffMake({ roundId: 'ab'.repeat(32), entryId: null, gameId: 'cd'.repeat(32), clientHash: 'ef'.repeat(32), sessionKeyPkcs8: '302e020100300506032b657004220420' + '5a'.repeat(32),
    committee: [{ node: '01'.repeat(32), endpoint: 'ws://127.0.0.1:10' }], name: 'p', hoster: { node: '01'.repeat(32), rank: 1 }, expiresMs: 10_000, back: 'http://127.0.0.1:20/index.html' });
  const o = W.ARENA_UPDOWN.marketOrderOf({ side: 1, priceNow: 40000, stakeSats: 500, nowMs: 4000, most: (x) => confirmOrderMost(x) });
  const req = JSON.parse(JSON.stringify(A.orderRequest(C, h, { id: 'o1', ...o })));
  assert.deepEqual(req, { type: CONFIRM_REQUEST, v: 1, id: 'o1', round: h.round, kind: 'order', side: 1, price: 50000, size: o.size, expiry: 64000 });
  const record = { round: h.round, game: h.game, entry: null, session: 'aa'.repeat(32), expires: 10_000, sent: [{ origin: 'http://127.0.0.1:10', node: h.hoster }] };
  const opener = {};
  const chk = confirmCheck({ event: { data: req, origin: 'http://127.0.0.1:10', source: opener }, opener, record, round: h.round, nowMs: 5000 });
  assert.equal(chk.ok, true, chk.why);
  assert.equal(chk.request.kind, 'order');
  assert.throws(() => A.orderRequest(C, h, { id: 'o2', ...o, side: 2 }), /outcome 0 or 1/);
  assert.throws(() => A.orderRequest(C, h, { id: 'o3', ...o, price: CONFIRM_PRICE_SCALE }), /inside the scale/);
  // the client: a book round's buttons ask an order, any other round's a pick
  const src = readFileSync(join(ROOT, 'tools/hosted-games/updown.js'), 'utf8');
  assert.match(src, /var book = round\.marketKind === 'book';/);
  assert.match(src, /asked = A\.askOrder\(o\);\n\s+\} else asked = A\.askStake\(\{ stake: stake, pick: side \}\);/);
});
