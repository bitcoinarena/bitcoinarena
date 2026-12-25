// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-page-gossip-2: #3880 DOES NOT HOLD WHERE THE ROUND'S SEATS SHARE ONE HOST (the live network's shape).
// #3880 made ARENA_GAME.market.cancel stand only when `took.size >= Math.min(2, hosts.size)` hosts took the cancel - one host
// one vote. The live seats sit on one tunnel host and differ by path (https://tn4.bitcoin-arena.io/guardian-1 .. -7, the
// shape #3204 / #3829 measured for the h2h reveal), so hosts.size is 1 and the bar is 1: the first seat path that answers 200
// is "the round's seats took it" again. One seat of seven (guardian-1) that answers 200 and keeps nothing, while the book
// seats are busy (503), marks the order cancelled for good; it stays resting - and filling - in every honest seat's book.
// Safe behaviour: with five seat paths of the round named, one path's 200 against four 503s is not a cancel (as #3829 does
// for reveals: on a one-host list a thing needs two listed addresses).
// The page's own function and the seats it counts by are cut out in market-acts-4272.js; the second test takes the majority out of the page and must see it.
import { test } from 'node:test';
import { assertBites, assertNotDone } from './market-acts-4272.js';

const nodes = [1, 2, 3, 4, 5].map((i) => `https://seats.example.org/guardian-${i}`), took = (n) => n === 'https://seats.example.org/guardian-1';
test('on a one-host seat list (the live tunnel shape) one seat path\'s 200 to POST /cancel does not mark the order cancelled', () => assertNotDone('cancel', { nodes, took }));
test('this test sees a page that believes one seat, and more than half of the seats are believed', () => assertBites('cancel', { nodes, took }));
