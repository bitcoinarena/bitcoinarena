// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S OWN JOIN AND THE BUILT-IN NODES' WORD (kanban #8013): a link can never lead a stake to a round no built-in node confirms, and the
// refusal is one sentence. The page's join over the real round rules and the real check; wallet, seats, federation and the built-in nodes are stubs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { join } from './page-join-fixture.mjs';
import { roundPays, roundLocks } from '../src/join.js';
import { roundKnown, censusConfirmed, forgetCensusConfirmed, CENSUS_NOT_WHOLE, CENSUS_UNCONFIRMED } from '../src/census-known.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

beforeEach(() => forgetCensusConfirmed());

const RID = '07'.repeat(32), ROOT = '11'.repeat(32);
// the attacker's round from a link: testnet4, paid, its seats the author's own
const theRound = () => ({ ...F.roundOf('tally'), censusRoot: fromHex(ROOT), entryCloseMs: BigInt(Date.now() + 600000) });
const BUILT_IN = Array.from({ length: 7 }, (_, i) => ({ endpoint: `https://b${i + 1}.example` }));
const YES = () => new Response(JSON.stringify({ ok: true, root: ROOT, entries: [] }), { status: 200 });
const NO = () => new Response(JSON.stringify({ error: `that round names census root ${ROOT} and the chain gives ${'22'.repeat(32)} at height 9` }), { status: 404 });
const UNHELD = () => new Response('no such round', { status: 404 });
const SILENT = (u, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))));
/** The built-in nodes as one answer each; `set` changes what they say from now on. */
const nodes = (answer) => {
  const asked = []; let now = answer;
  return { asked, set: (a) => { now = a; }, fetcher: (u, o) => { asked.push(u); return Promise.resolve(now(u, o)); } };
};
const onlyBuiltIn = (asked) => asked.every((u) => BUILT_IN.some((b) => u === `${b.endpoint}/census?round=${RID}`));

const beat = () => new Promise((go) => setImmediate(go));

/**
 * One visit of the page, on a link to the round. `net`: the built-in nodes; `builtIn`: the page's list of them; `gate`: the federation gate's
 * answer (a known federation, or one the player confirmed); `kept`: a lock kept from before a reload. `press()` presses once more.
 * The join is the one of page-join-fixture.mjs, with the real check in it.
 */
async function visit({ net, builtIn = BUILT_IN, gate = { ok: true, known: true }, kept = null, pocket = false, short = false }) {
  const moved = [], gated = []; let got = null;
  const stubs = (own) => { own.moved.push = (...m) => moved.push(...m); return { roundKnown: (a) => roundKnown({ ...a, builtIn, fetcher: net.fetcher, ms: 400 }), censusConfirmed,   // the real check, over stub nodes
    keptLockUse: (k) => (k && k.state !== 'refused' ? { use: 'reuse', kept: k } : { use: 'new' }), joinFundingPlan: () => (short ? { askEarly: true } : { coveredBy: 'merge', mergeFirst: ['ab'], askEarly: false }),
    earlyDepositOffer: async () => { moved.push('invoice'); return null; } }; };
  const press = async () => { got = await join('run', { round: theRound(), kept, pocket, link: 'pressed', page: { window: {}, nodes: ['https://seat.example'], params: {}, stubs }, more: { ARENA_FEDERATION_GATE: async (x) => { gated.push(x.roundIdHex); return gate; } } }); if (got.threw) throw got.threw; };
  await press();
  return { moved, gated, press, locks: () => moved.filter((m) => m === 'LOCK').length, refused: () => got.refused, shown: () => got.shown, busy: () => got.window.ARENA_ORDER_BUSY_UNTIL, entry: () => !!got.sent };   // a run's entry goes to the run's session
}

test('the stand\'s round is a paid testnet4 round whose stake is locked', () => {
  const r = theRound();
  assert.deepEqual([toHex(r.networkId), roundPays(r), roundLocks(r)], [toHex(NETWORK_ID_TESTNET4), true, true]);
});

for (const [name, gate, answer, why] of [
  ['of a federation the player had to confirm, the nodes naming another census', { ok: true, confirmed: true }, NO, CENSUS_NOT_WHOLE],
  ['of a known federation, no node holding it', { ok: true, known: true }, UNHELD, CENSUS_UNCONFIRMED],
]) {
  test(`#8013 the page: a link to a round ${name}: nothing is locked, and the sentence stands alone`, async () => {
    const net = nodes(answer), v = await visit({ net, gate });
    assert.equal(v.locks(), 0);
    assert.equal(v.refused(), why);
    assert.equal(v.shown(), why);
    assert.deepEqual([v.gated.length, v.entry(), v.busy()], [1, false, 0]);
    assert.ok(net.asked.length > 0 && onlyBuiltIn(net.asked), 'the built-in nodes were asked, and no other');
  });
}

test('#8013 the page: an honest round from a link is locked once and entered', async () => {
  const net = nodes(YES), v = await visit({ net });
  assert.deepEqual([v.locks(), v.refused(), v.entry()], [1, null, true]);
  assert.ok(onlyBuiltIn(net.asked));
});

test('#8013 the page: all nodes silent refuses, and the next press with nodes answering goes in', async () => {
  const net = nodes(SILENT), v = await visit({ net });
  assert.deepEqual([v.locks(), v.refused(), v.entry()], [0, CENSUS_UNCONFIRMED, false]);
  assert.equal(v.busy(), 0, 'the next press is free to go');
  net.set(YES);
  await v.press();
  assert.deepEqual([v.locks(), v.refused(), v.entry()], [1, null, true]);
});

for (const pocket of [false, true]) {
  test(`#8013 the page: a paid round resumed with all nodes silent goes on, the check never stops it${pocket ? ' (pocket on)' : ''}`, async () => {
    const net = nodes(SILENT), kept = { stake: F.stake, lock: F.lockOf(theRound()) }, v = await visit({ net, kept, pocket });
    assert.deepEqual([v.locks(), v.refused(), v.moved], [0, null, []]);
    assert.equal(v.entry(), true, 'its entry is there');
    assert.equal(net.asked.length, 0);
  });
}

test('#8013 the page: a lock the federation refused before is no stake: nothing is merged or asked for before the check', async () => {
  const kept = () => ({ state: 'refused', stake: F.stake, lock: F.lockOf(theRound()) });
  const v = await visit({ net: nodes(NO), kept: kept() });
  for (let i = 0; i < 20; i++) await beat();
  assert.deepEqual([v.moved, v.locks(), v.refused()], [[], 0, CENSUS_NOT_WHOLE]);
  forgetCensusConfirmed();
  const honest = await visit({ net: nodes(YES), kept: kept() });
  assert.deepEqual([honest.moved.includes('merge'), honest.locks()], [true, 1], 'control: an honest round merges and locks');
});

test('#8013 the page: with no known node and the pocket on, the pocket is not funded', async () => {
  // the stand does fund the pocket where a node confirms: an unfunded one below is the check's doing
  const honest = await visit({ net: nodes(YES), pocket: true });
  assert.deepEqual([honest.moved.filter((m) => m === 'pocket').length, honest.locks()], [1, 1]);
  forgetCensusConfirmed();
  const v = await visit({ net: nodes(SILENT), builtIn: [], pocket: true });
  for (let i = 0; i < 20; i++) await beat();   // what the join left running beside it ends with the join
  assert.deepEqual([v.moved.includes('pocket'), v.locks(), v.refused()], [false, 0, CENSUS_UNCONFIRMED]);
});

// the wallet holds less than the stake: the deposit invoice is asked at the press, beside the join
test('#8013 the page: a wallet short of the stake is shown no deposit invoice for a round no node confirms', async () => {
  for (const [answer, why] of [[NO, CENSUS_NOT_WHOLE], [UNHELD, CENSUS_UNCONFIRMED]]) {
    forgetCensusConfirmed();
    const v = await visit({ net: nodes(answer), short: true });
    for (let i = 0; i < 20; i++) await beat();   // what the join left running beside it ends with the join
    assert.deepEqual([v.moved.includes('invoice'), v.locks(), v.refused()], [false, 0, why]);
  }
});

test('#8013 the page: a wallet short of the stake is asked the deposit of an honest round, once', async () => {
  const v = await visit({ net: nodes(YES), short: true });
  for (let i = 0; i < 20; i++) await beat();
  assert.deepEqual([v.moved.filter((m) => m === 'invoice').length, v.locks(), v.refused()], [1, 1, null]);
});
