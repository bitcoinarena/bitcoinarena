// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CONTRACT IS TAKEN ONLY WHEN SEVERAL SEATS HAND THE SAME (kanban #6892): the scan for rounds a player is owed from (findOwedRounds) and the cache a join reads (join.js ROUNDS_KEPT), with
// seats that disagree, are silent, or no longer hold the round or its series.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { findOwedRounds, forgetOwedRounds, lookOwed } from '../src/page-lock.js';
import { keptRoundContract, fetchRound, seriesTemplateOf } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { encodeRoundContract, roundId, idBodyOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const SEED = new Uint8Array(32).fill(9), DAY = 86_400_000, SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)), at: `https://seat${n}.example` }; });
const PAY = 'ef'.repeat(32), other = '02' + 'ac'.repeat(32); let index = 40;
/** one won round, closed yesterday; the first `differ` seats name `bad` instead; `gone` no longer list or hold it, `silent` never answer */
function world({ series = true, bad = {}, differ = 1, silent = [], gone = [], template = false, holders = [6], cut = [], unlisted = [] } = {}) {
  forgetOwedRounds();
  const start = BigInt(Date.now() - 2 * DAY - (Date.now() % 900000)), T = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, startTimeMs: start, entryCloseMs: start, committeeTimeMs: start - 7_200_000n, seriesPeriodMs: 900000n, seriesCount: 96 };
  const contract = template ? { ...seriesRound(T, index++ % 90), nodes: SEATS.map((s) => s.pk) } : { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(Date.now() - DAY + index), ...(series ? { seriesId: new Uint8Array(32).fill(0x33), roundIndex: index++ } : {}) };
  const rid = roundId(contract), id = toHex(rid), mine = toHex(refundKeyOf(pageCurve.pointX(playerSecretFor(SEED, rid, 0)))), wrong = { ...contract, ...bad }; assert.equal(toHex(roundId(wrong)), id, 'the same id');
  const fetcher = async (url, init) => {
    const u = new URL(String(url)), i = SEATS.findIndex((s) => s.at === u.origin), s = SEATS[i], differs = i < differ, json = (x) => new Response(JSON.stringify(x));
    if (silent.includes(i)) return new Promise((_, no) => { if (init && init.signal) init.signal.addEventListener('abort', () => no(new Error('no answer'))); });
    if (gone.includes(i) && u.pathname === '/round') return new Response('no such round', { status: 404 });
    if (u.pathname === '/settled') { const since = u.searchParams.get('since'), rounds = gone.includes(i) || unlisted.includes(i) ? [] : [{ id, state: 'ACCEPTED', madeMs: String(Date.now() - DAY), payouts: [mine], refunds: [mine] }]; return json({ node: s.hex, since, rounds, sig: toHex(schnorr.sign(settledListDigest({ node: s.hex, since, rounds }), s.sk)) }); }
    if (template && u.pathname === '/series-template') return holders.includes(i) ? new Response(seriesLineOf(cut.includes(i) ? { ...T, seriesCutFrom: 0 } : T)) : new Response('this node holds no such series', { status: 404 });
    if (u.pathname === '/round') return new Response(encodeRoundContract(differs ? wrong : contract));
    if (u.pathname === '/lock-settlement') return json({ state: 'ACCEPTED', txid: differs ? 'ab'.repeat(32) : PAY, moved: { payouts: [{ kind: 'qualifier', pk: differs ? other : mine, msat: '190000' }] } });
    if (u.pathname === '/identity') return json({ node: s.hex, sig: '00'.repeat(64), at: u.host, atSig: toHex(schnorr.sign(identityBoundDigest(fromHex(u.searchParams.get('nonce')), u.host), s.sk)) });
    if (u.pathname === '/stake-lock') return json([]);
    return new Response('no', { status: 404 });
  };
  const nodes = SEATS.map((s) => s.at), client = { lockStatus: async (tx) => JSON.stringify({ block_count: 2000, stored: tx === PAY ? { contract_id: 'd0'.repeat(32), blocks_left: 0 } : null }), withdrawableMsat: async () => '0', balanceMsat: async () => '0' };
  return { contract, id, rid, fetcher, find: () => findOwedRounds({ seed: SEED, curve: pageCurve, nodes, fetcher, bonded: SEATS.map((s) => s.hex) }), look: (round) => lookOwed({ round: { ...round, id: rid }, roundId: rid, seed: SEED, curve: pageCurve, nodes, fetcher, client }) };
}
const fields = (c) => toHex(encodeRoundContract(idBodyOf(c))), ONE = { settlementSlots: 1, nodes: [SEATS[0].pk] };
const right = async (w) => { const got = await w.find(); assert.equal(got.length, 1, 'found'); assert.equal(fields(got[0].round), fields(w.contract)); const kept = keptRoundContract(w.id); if (kept) assert.equal(fields(kept), fields(w.contract)); const look = await w.look(got[0].round); assert.deepEqual([look.payout.state, look.payoutMsat], ['owed', 190000n], look.settledWhy); };
const nothing = async (w) => { assert.deepEqual(await w.find(), [], 'read again at the next scan'); assert.equal(keptRoundContract(w.id), null, 'and nothing is kept'); };
for (const [name, o] of [['one seat of seven names other fields', { bad: ONE }], ['one seat names another entry close', { bad: { entryCloseMs: BigInt(Date.now() + 365 * DAY), startTimeMs: BigInt(Date.now() + 366 * DAY) } }], ['two seats name the same other fields', { differ: 2, bad: ONE }],
  ['one seat names another seat list', { bad: { nodes: [SEATS[0].pk] } }], ['a round of no series, one seat names another seat list', { series: false, bad: { nodes: [SEATS[0].pk] } }],
  ['one seat differs and three no longer list the round', { bad: ONE, gone: [4, 5, 6] }], ['three seats no longer list it, none differs', { differ: 0, gone: [0, 1, 2] }]])
  test(`${name}: the fields several seats hand are taken, and the win is owed`, () => right(world(o)));
for (const [name, o] of [['two and two, three seats gone', { differ: 2, bad: ONE, gone: [4, 5, 6] }], ['two seats left, both say the same', { differ: 0, gone: [0, 1, 2, 3, 4] }]]) test(`${name}: no contract is taken`, () => nothing(world(o)));
test('three seats down: the win is read from the four that answer', { timeout: 60000 }, () => right(world({ differ: 0, silent: [0, 1, 2] })));
test('one seat still holds the series: its template says the fields, however few seats list the round, and the first answer is checked by it', async () => {
  await right(world({ template: true, bad: ONE, gone: [1, 2, 3, 4] })); await right(world({ template: true, differ: 0, gone: [0, 1, 2, 3, 4, 5] }));
});
test('what the scan leaves for a join is checked: fetchRound asks the seats itself, and never gets fields one seat named', async () => {
  const w = world({ template: true, differ: 2, bad: ONE, gone: [4, 5, 6] }); await w.find(); const got = await fetchRound(w.id, SEATS.map((s) => s.at), { fetcher: w.fetcher }); assert.equal(fields(got.contract), fields(w.contract));
  const x = world({ differ: 2, bad: ONE, gone: [4, 5, 6] }); await x.find(); await assert.rejects(fetchRound(x.id, SEATS.map((s) => s.at), { fetcher: x.fetcher }), /template/, 'no contract is better than an unchecked one');
});
test('a template counts by what its hash covers: the word beside it that ends the series earlier refuses no round, and is not left for a join', async () => {
  const w = world({ template: true, differ: 0, holders: [6], cut: [6] }); await right(w); forgetOwedRounds(); await right(w);   // the only seat that still has the series; the same page again
  const x = world({ template: true, differ: 0, holders: [0, 1, 2, 3, 4, 5, 6], cut: [0] }); await right(x);
  const at = SEATS.map((s) => s.at).slice(1), got = await fetchRound(x.id, at, { fetcher: x.fetcher }); assert.equal(fields(got.contract), fields(x.contract));
  const y = world({ template: true, differ: 0, holders: [0, 1, 2, 3, 4, 5, 6], cut: [0] }); await y.find();
  const left = await seriesTemplateOf(toHex(y.contract.seriesId), at, y.fetcher); assert.equal(left.seriesCutFrom, undefined, 'a join reads the series itself');
});
test('the seats asked are those known, not those that answer: two that say the same do not decide while others are silent', { timeout: 100000 }, async () => {
  await nothing(world({ differ: 2, bad: ONE, silent: [5, 6], gone: [3, 4] }));
});
test('a seat that no longer lists the round but still has it is asked too: with it the right fields have their three', async () => {
  await right(world({ differ: 2, bad: ONE, unlisted: [3, 4, 5, 6] })); await right(world({ differ: 0, silent: [], unlisted: [1, 2, 3, 4, 5, 6] }));
});
