// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID ROUND THAT CAN NEVER BE SETTLED IS REFUSED BEFORE ITS STAKE (kanban #6943). A seat without its federation's reserve key signs no settlement until it has one.
// One or two such seats of seven change nothing for a player: five others sign. From three on the threshold cannot come together, and those seats say no to the handout, so
// the page never has its five yeses. The no is to the question alone: the handout is kept, and a player whose stake is locked all the same is taken by every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { reserveRefusalGate, reserveShortage } from '../src/reserve-refusal-gate.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { LOSER, rand, secretScalar } from './window-fixture.js';
import { lockPort } from './lock-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { STAKE_LOCK_HEADER } from '../src/server.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const A = '337ae01a'.padEnd(64, '0');
const KEY = Uint8Array.from([2, ...new Uint8Array(32).fill(0xef)]);
const tick = () => new Promise((r) => setImmediate(r));

test('#6943 the gate: a lack is told once each way, another seat\'s question starts no search, and the first ask does not depend on the clock\'s value', async () => {
  let t = 5, key = null, asks = 0; const said = [];
  const gate = reserveRefusalGate({ keyFor: async () => { asks += 1; return key; }, censusNamesAny: () => true, now: () => t, onChange: (fed, gone) => said.push(gone) });
  assert.equal(gate.lacks(A), false); assert.equal(asks, 0, 'asked by another seat: nothing is searched');
  gate.refusal(A); await tick();
  assert.deepEqual([asks, gate.lacks(A), gate.missing()], [1, true, [A]]);
  t += 61000; gate.refusal(A); await tick();
  key = KEY; t += 61000; gate.refusal(A); await tick();
  assert.deepEqual([said, gate.lacks(A), gate.missing()], [[true, false], false, []]);
});

test('#6943 the shortage: only a seat that said so counts, once, for a while; a silent or an older one counts as having the key', async () => {
  let t = 1000, asks = 0;
  const s = reserveShortage({ now: () => t, askSeat: async (base) => { asks += 1; if (base === 'http://silent') throw new Error('timeout'); if (base === 'http://old') return false; return base.startsWith('http://no'); } });
  const seats = ['http://no1/', 'http://no1', 'http://no2', 'http://silent', 'http://old', 'http://yes'];
  assert.equal(s.lacking(A, seats), 0, 'nobody asked yet');
  await s.askAll(A, seats);
  assert.deepEqual([s.lacking(A, seats), asks], [2, 5]);
  await s.askAll(A, seats); assert.equal(asks, 5, 'not asked again at once');
  t += 91000; assert.equal(s.lacking(A, seats), 0, 'an old answer counts no longer');
});

// What the fixture's client posts for a player whose stake and fee are locked, caught by a door that is no seat, in its order: [{ path, body, headers }]
const postsOf = async (w) => {
  const posts = [];
  const door = createServer((req, res) => { const parts = []; req.on('data', (b) => parts.push(b)).on('end', () => {
    // the page asks before it locks, so its handout shows no lock; the fixture's client shows one
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('x-arena-') && k !== STAKE_LOCK_HEADER));
    posts.push({ path: req.url, body: Buffer.concat(parts), headers }); res.writeHead(201); res.end(); }); });
  await new Promise((r) => door.listen(0, '127.0.0.1', r));
  try { const p = await lockAndPlay({ ...w, nodes: [{ port: door.address().port }] }, LOSER, { noMarks: true }); return { p, posts }; }
  finally { door.closeAllConnections(); await new Promise((r) => door.close(r)); }
};

// Seven live seats, the first `without` of them knowing no reserve key (protocol 22: a Next Block round that pays the reserves, locked to one claim key as the fixture's client does)
const world = async (without) => {
  let seat = 0; const lacks = new Set(Array.from({ length: without }, (_, i) => i));
  // the donation set the fixture's round names, as every live seat holds its network's: without it a seat takes no entry of a round that pays the reserves
  const serveOpts = { donationSets: [TEST_DONATION_SET_REGTEST], get reserveKeyGiven() { const i = seat++; return async () => (lacks.has(i) ? null : KEY); } };   // read once per seat the fixture starts
  const w = await lockRound({ n: 7, round: { protocolVersion: 22 }, endMs: testNow() + 1800000, serveOpts });
  skipTo(Number(w.c.committeeTimeMs) + 100);   // the committee is formed: entry is open
  const post = async (i, path, body, headers = {}) => { const r = await fetch(`http://127.0.0.1:${w.nodes[i].port}${path}`, { method: 'POST', body, headers }); return [r.status, await r.text()]; };
  const { p, posts } = await postsOf(w);   // his stake and fee are locked, no seat has heard of him yet
  assert.deepEqual(posts.map((x) => x.path.split('?')[0]), ['/handout', '/entry', '/lock-claim', '/lock', '/fee-lock']);
  const handouts = async () => { const said = []; for (let i = 0; i < 7; i++) said.push(await post(i, '/handout', posts[0].body)); return said; };
  // the first handout has each seat look for the key; it asks the others at once, some of them before they looked, and again from 10 s on
  await handouts(); await new Promise((r) => setTimeout(r, 10500)); await handouts(); await new Promise((r) => setTimeout(r, 1500));
  const holds = () => w.nodes.map((d) => [!!d.round.handout(p.entry.vssSharesRef), !!d.round.entry(p.eid), !!d.round.stakeLock(p.eid), !!d.round.feeLock(p.eid)].map(Number).join(''));
  return { w, p, posts, post, handouts, holds, seats: seat };
};
const refused = (said) => said.map(([s, why]) => { if (s === 409) assert.match(why, /know no reserve key of its federation .* nothing is locked/); else assert.equal(s, 201, why); return s; });

for (const [without, noes] of [[1, 0], [2, 0], [3, 3], [4, 4]]) test(`#6943 ${without} of seven seats without the key: ${noes || 'nobody'} say${noes ? '' : 's'} no to the handout`, { timeout: 170000 }, async () => {
  const x = await world(without);
  try {
    assert.equal(x.seats, 7, 'one key source per seat');
    assert.deepEqual(refused(await x.handouts()), Array.from({ length: 7 }, (_, i) => (i < noes ? 409 : 201)));
    const list = await (await fetch(`http://127.0.0.1:${x.w.nodes[0].port}/reserve-key`)).json();
    assert.deepEqual(list.missing.map((m) => m.federation), [toHex(x.w.c.federationId)], 'what the watcher reads');
    // A PLAYER LOCKED ALL THE SAME (the seats lost the key a moment later, or saw it differently), joining through a seat that said no: taken there, and by every seat
    for (const { path, body, headers } of x.posts.slice(1)) { const [s, why] = await x.post(0, path, body, headers); assert.equal(s, 201, `${path}: ${why}`); }
    const from = Date.now();
    while (x.holds().some((h) => h !== '1111') && Date.now() - from < 30000) await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(x.holds(), Array(7).fill('1111'));
  } finally { await x.w.close(); }
});

// The live rounds' version (40, Arena locks): the question alone, since the fixture's client makes only the older lock
test('#6943 the same at protocol 40: three of seven seats without the key say no to the handout, and keep it', { timeout: 170000 }, async () => {
  let seat = 0;
  const serveOpts = { get reserveKeyGiven() { const i = seat++; return async () => (i < 3 ? null : KEY); } };
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ n: 7, port, round: { protocolVersion: 40 }, endMs: testNow() + 1800000, serveOpts });
  try {
    const e = rand(32);
    const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: rand(32), ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
      coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const ask = async () => { const said = []; for (const d of w.nodes) { const r = await fetch(`http://127.0.0.1:${d.port}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); said.push([r.status, await r.text()]); } return said; };
    await ask(); await new Promise((r) => setTimeout(r, 10500)); await ask(); await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(refused(await ask()), [409, 409, 409, 201, 201, 201, 201]);
    assert.ok(w.nodes.every((d) => d.round.handout(handoutId(dealt.handout))), 'kept by all seven');
  } finally { await w.close(); }
});
