// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A built-in node confirms a round's census_root before a stake (kanban #8013): what each mix of answers leads to.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { roundKnown, censusKnown, censusConfirmed, forgetCensusConfirmed, CENSUS_NOT_WHOLE, CENSUS_UNCONFIRMED } from '../src/census-known.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { BOOTSTRAP_HINTS } from '../src/bootstrap-hints-compiled.js';

const id = 'ab'.repeat(32), root = '11'.repeat(32), other = '22'.repeat(32);
const builtIn = Array.from({ length: 7 }, (_, i) => ({ endpoint: `https://b${i + 1}.example` }));
const random = () => 0.999999;   // the order as written: b1, b2, b3, then b4, b5
const YES = () => new Response(JSON.stringify({ ok: true, root, entries: [] }), { status: 200 });
const OTHER = () => new Response(JSON.stringify({ ok: true, root: other }), { status: 200 });
const NO = () => new Response(JSON.stringify({ error: `that round names census root ${root} and the chain gives ${other} at height 9` }), { status: 404 });
const UNHELD = () => new Response('no such round', { status: 404 });
const SILENT = (u, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))));
const net = (...answers) => { const asked = []; return { asked, fetcher: (u, o) => { const n = Number(/b(\d+)\./.exec(u)[1]); asked.push({ n, u, cache: o.cache }); return Promise.resolve((answers[n - 1] || UNHELD)(u, o)); } }; };
const ask = (n, over = {}) => censusKnown({ roundId: id, root, builtIn, random, fetcher: n.fetcher, ms: 400, ...over });
beforeEach(() => forgetCensusConfirmed());

test('#8013 three yeses of the five asked confirm, past every cache, and are kept for the visit by round and root', async () => {
  const n = net(YES, UNHELD, YES, SILENT, YES);
  assert.deepEqual(await ask(n), { ok: true });
  assert.deepEqual(n.asked.map((x) => x.n), [1, 2, 3, 4, 5]);
  assert.equal(n.asked[0].u, `https://b1.example/census?round=${id}`); assert.ok(n.asked.every((x) => x.cache === 'no-store'));
  assert.equal(censusConfirmed(id, root), true); assert.equal(censusConfirmed(id, other), false);
  assert.deepEqual(await ask(n), { ok: true }); assert.equal(n.asked.length, 5, 'not asked again');
});
test('#8013 three silent nodes of five: all the others are asked and confirm', async () => {
  const n = net(SILENT, SILENT, SILENT, YES, YES, YES, YES);
  assert.deepEqual(await ask(n), { ok: true }); assert.equal(n.asked.length, 7);
});
test('#8013 one names another root, three confirm: goes on', async () => {
  assert.deepEqual(await ask(net(NO, YES, YES, YES)), { ok: true });
});
test('#8013 a contradiction heard first is not outvoted by one yes', async () => {
  const n = net(NO, YES, UNHELD);
  assert.deepEqual(await ask(n), { ok: false, why: CENSUS_NOT_WHOLE }); assert.equal(n.asked.length, 7);
  assert.equal(censusConfirmed(id, root), false);
});
test('#8013 two yeses are never enough, three need more than the noes; a 200 with another root contradicts as well', async () => {
  assert.deepEqual(await ask(net(NO, OTHER, YES, YES, UNHELD)), { ok: false, why: CENSUS_NOT_WHOLE });
  assert.deepEqual(await ask(net(NO, OTHER, NO, YES, YES, YES)), { ok: false, why: CENSUS_NOT_WHOLE });
  assert.deepEqual(await ask(net(OTHER, OTHER, OTHER)), { ok: false, why: CENSUS_NOT_WHOLE });
  assert.deepEqual(await ask(net(YES, YES)), { ok: false, why: CENSUS_UNCONFIRMED });
});
test('#8013 all silent: no stake inside the limit, not kept, and a second try confirms', async () => {
  const n = net(...builtIn.map(() => SILENT));
  assert.deepEqual(await ask(n), { ok: false, why: CENSUS_UNCONFIRMED }); assert.equal(n.asked.length, 7);
  assert.deepEqual(await ask(net(YES, YES, YES)), { ok: true });
});
test('#8013 a node that does not hold the round, a broken answer and a 200 without a root say nothing', async () => {
  const n = net(UNHELD, () => new Response('{', { status: 200 }), () => new Response('{"ok":true}', { status: 200 }), () => { throw new Error('refused'); }, UNHELD);
  assert.deepEqual(await ask(n), { ok: false, why: CENSUS_UNCONFIRMED }); assert.equal(n.asked.length, 7);
});
test('#8013 two asks at once are one; without a built-in node nothing confirms', async () => {
  const n = net(YES, YES, YES, YES, YES);
  await Promise.all([ask(n), ask(n)]); assert.equal(n.asked.length, 5);
  assert.deepEqual(await ask(n, { roundId: other, builtIn: [] }), { ok: false, why: CENSUS_UNCONFIRMED });
});

// 14 built-in nodes drawn by chance; `liars` of them say yes at once, the others answer `rest` a moment later
const fourteen = Array.from({ length: 14 }, (_, i) => ({ endpoint: `https://b${i + 1}.example` }));
const fast = async (liars, rest, draws = 200) => {
  let through = 0; const whys = new Set();
  for (let d = 0; d < draws; d++) {
    forgetCensusConfirmed();
    const who = new Set(); while (who.size < liars) who.add(1 + Math.floor(Math.random() * 14));
    const fetcher = (u) => (who.has(Number(/b(\d+)\./.exec(u)[1])) ? Promise.resolve(YES()) : new Promise((go) => setTimeout(() => go(rest()), 3)));
    const r = await censusKnown({ roundId: id, root, builtIn: fourteen, fetcher, ms: 5000 });
    if (r.ok) through++; else whys.add(r.why);
  }
  return { through, whys: [...whys] };
};
for (const [name, liars, rest, why] of [
  ['one fast liar, the others naming another root', 1, NO, CENSUS_NOT_WHOLE],
  ['one fast liar, the others not holding the round', 1, UNHELD, CENSUS_UNCONFIRMED],
  ['two fast liars, the others naming another root', 2, NO, CENSUS_NOT_WHOLE],
  ['two fast liars, the others not holding the round', 2, UNHELD, CENSUS_UNCONFIRMED],
]) {
  test(`#8013 ${name}: no false round goes through in 200 draws`, async () => {
    assert.deepEqual(await fast(liars, rest), { through: 0, whys: [why] });
  });
}
test('#8013 five honest and one of them silent: confirmed by the five alone, no further node asked', async () => {
  const n = net(YES, YES, SILENT, YES, YES);
  assert.deepEqual(await ask(n, { builtIn: fourteen, ms: 5000 }), { ok: true }); assert.equal(n.asked.length, 5);
});
test('#8013 three of the five silent, the rest of 14 honest: confirmed', async () => {
  const n = net(SILENT, SILENT, SILENT, ...Array.from({ length: 11 }, () => YES));
  assert.deepEqual(await ask(n, { builtIn: fourteen }), { ok: true }); assert.equal(n.asked.length, 14);
});
test('#8013 a list shorter than three confirms by all of its nodes only', async () => {
  const two = builtIn.slice(0, 2);
  assert.deepEqual(await ask(net(YES, SILENT), { builtIn: two }), { ok: false, why: CENSUS_UNCONFIRMED });
  assert.deepEqual(await ask(net(YES, NO), { builtIn: two }), { ok: false, why: CENSUS_NOT_WHOLE });
  assert.deepEqual(await ask(net(YES, YES), { builtIn: two }), { ok: true });
  assert.deepEqual(await ask(net(YES), { roundId: other, builtIn: builtIn.slice(0, 1) }), { ok: true });
});
test('#8013 the default is the bundle\'s own list, at its own addresses', async () => {
  const asked = [];
  await censusKnown({ roundId: id, root, fetcher: async (u) => { asked.push(new URL(u).origin); return YES(); } });
  assert.equal(asked.length, 5); assert.ok(asked.every((o) => BOOTSTRAP_HINTS.some((h) => new URL(h.endpoint).origin === o)));
});
test('#8013 only the page\'s own node decides that a round of another network goes on as before', async () => {
  const b = (n) => Uint8Array.from(Buffer.from(n, 'hex')), round = (networkId) => ({ networkId, censusRoot: b(root), stakeMsat: 100000n });
  const at = (status) => { const asked = []; return { asked, fetcher: async (u) => { asked.push(u); return new URL(u).pathname === '/network' ? new Response('', { status }) : UNHELD(); } }; };
  const go = (r, n) => roundKnown({ roundId: id, round: r, own: 'https://page.example', builtIn, random, fetcher: n.fetcher, ms: 400 });
  let n = at(200); assert.deepEqual(await go(round(NETWORK_ID_REGTEST), n), { ok: true }); assert.equal(n.asked.length, 1);
  forgetCensusConfirmed(); n = at(404); assert.deepEqual(await go(round(NETWORK_ID_REGTEST), n), { ok: false, why: CENSUS_UNCONFIRMED });
  n = at(200); assert.deepEqual(await go(round(NETWORK_ID_TESTNET4), n), { ok: false, why: CENSUS_UNCONFIRMED }); assert.ok(n.asked.every((u) => !u.includes('/network')));
  n = at(404); assert.deepEqual(await go({ ...round(NETWORK_ID_TESTNET4), stakeMsat: 0n }, n), { ok: true }); assert.equal(n.asked.length, 0);
});
test('#8013 the own node exempts a regtest round only: one of any further network is asked of the built-in nodes, and refused without their word', async () => {
  const b = (n) => Uint8Array.from(Buffer.from(n, 'hex')), round = { networkId: b('cc'.repeat(32)), censusRoot: b(root), stakeMsat: 100000n };
  const asked = [], fetcher = async (u) => { asked.push(u); return new URL(u).pathname === '/network' ? new Response('', { status: 200 }) : UNHELD(); };
  assert.deepEqual(await roundKnown({ roundId: id, round, own: 'https://page.example', builtIn, random, fetcher, ms: 400 }), { ok: false, why: CENSUS_UNCONFIRMED });
  assert.ok(asked.length > 0 && asked.every((u) => new URL(u).pathname === '/census'), 'the built-in nodes, never the own node\'s word');
  assert.equal(censusConfirmed(id, root), false);
});
