// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 collusion-client #3 (#3880 under collusion): index.html ARENA_GAME.market.cancel takes a cancel as done when two HOSTS answered
// 2xx (Math.min(2, hosts.size)). Two colluding seats of a seven-seat round, each on its own host, answer 200 and keep nothing while the five
// honest book seats are busy (503) - #3880's own setting. x.order.cancelled is written into the kept pick, the Cancel button is gone, nothing
// asks again, and the order rests and fills in every honest book: the player pays for a position they believe withdrawn.
// Safe: the cancel stands only when enough of the round's seats took it that the honest book holds it (more than two seats of seven).
// The page's own function and the seats it counts by are cut out in market-acts-4272.js; the second test takes the majority out of the page and must see it.
import { test } from 'node:test';
import { assertBites, assertNotDone } from './market-acts-4272.js';

const nodes = ['http://liar-a.test', 'http://liar-b.test', 'http://seat1.test', 'http://seat2.test', 'http://seat3.test', 'http://seat4.test', 'http://seat5.test'], took = (n) => n.startsWith('http://liar');
test('wf1489-q92-collusion-client-3: two colluding seats\' 200s to POST /cancel (the five book seats 503) do not mark the order cancelled', () => assertNotDone('cancel', { nodes, took }));
test('this test sees a page that believes one seat, and more than half of the seats are believed', () => assertBites('cancel', { nodes, took }));
