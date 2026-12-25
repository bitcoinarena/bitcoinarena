// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-page-gossip-1: ONE SEAT'S 200 TO POST /sell RECORDS A MARKET SELL AS RESTING (the gap #3880 left).
// #3880 fixed ARENA_GAME.market.cancel: a cancel now stands only when two hosts of the round took it. The same card named /sell
// ("Same for /sell, which records a sell on one 2xx"), and index.html ARENA_GAME.market.sell still takes `seats.some(2xx)`:
// one seat that answers 200 and keeps nothing, while the book seats are busy (503) or slow, makes the page write the sell into
// the kept order (`x.order.sells`), report ok, and the client counts those shares as offered. No honest seat's book holds the
// ask, so it never fills, and the player who sold to get out keeps the position and its loss at resolution.
// Safe behaviour: as for a cancel, a sell is recorded only when enough of the round's seats (two hosts at least) took it;
// one seat's 200 against the other four seats' 503 is not a sell.
// The page's own function and the seats it counts by are cut out in market-acts-4272.js; the second test takes the majority out of the page and must see it.
import { test } from 'node:test';
import { assertBites, assertNotDone } from './market-acts-4272.js';

const nodes = ['http://liar.test', 'http://seat1.test', 'http://seat2.test', 'http://seat3.test', 'http://seat4.test'], took = (n) => n === 'http://liar.test';
test('one seat\'s lone 200 to POST /sell (the other 4 seats 503) does not record the sell', () => assertNotDone('sell', { nodes, took }));
test('this test sees a page that believes one seat, and more than half of the seats are believed', () => assertBites('sell', { nodes, took }));
