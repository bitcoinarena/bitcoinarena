// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r40-client-93: ONE SEAT'S 200 TO POST /cancel MARKS A MARKET ORDER CANCELLED FOR GOOD.
// index.html ARENA_GAME.market.cancel posts the signed cancel to every seat of the order's round and takes it as done when ANY one
// answer is 2xx (`seats.some(cancelTaken)`): `x.order.cancelled = true` is written into the kept pick, the Up/Down client shows the
// order cancelled (no Cancel any more), and nothing asks the seats again. A 200 is one seat's unsigned word: a seat that answers 200
// and keeps nothing, while the book seats are busy (503 / no answer in 15 s), leaves the order resting in every honest seat's book -
// it fills, and the player who cancelled pays for a position they believe was withdrawn. Safe behaviour: the cancel stands only when
// enough of the round's seats took it (a book threshold, at least two seats); one seat's 200 against the others' failures is not
// a cancel and the kept order is not marked cancelled.
// The page's own function and the seats it counts by are cut out in market-acts-4272.js; the second test takes the majority out of the page and must see it.
import { test } from 'node:test';
import { assertBites, assertNotDone } from './market-acts-4272.js';

const nodes = ['http://liar.test', 'http://seat1.test', 'http://seat2.test', 'http://seat3.test', 'http://seat4.test'], took = (n) => n === 'http://liar.test';
test('one seat\'s lone 200 to POST /cancel (the other 4 seats 503) does not mark the order cancelled', () => assertNotDone('cancel', { nodes, took }));
test('this test sees a page that believes one seat, and more than half of the seats are believed', () => assertBites('cancel', { nodes, took }));
