// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5374 (RPS paid rerun 12-17 19:49Z): every seat refused B's entry ("that round already seats game rock-paper-scissors's 2 players"),
// and the page still answered the hosted game "entered" - the game showed the move, the stake stayed pending, no result came. A stake the
// hosted client asks for is entered only when the seats hold it (its entry AND its stake lock); a full round is said as full.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askedEntryVerdict } from '../src/handoff.js';
import { submitPick } from '../src/market.js';
import { entryFor } from '../src/join.js';
import { MARKET } from '../../arena-node/test/plugins/market/index.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const FULL = 'that round already seats game "rock-paper-scissors"\'s 2 players';
const b32 = (n) => new Uint8Array(32).fill(n);

test('#5374 every seat refused the entry as the round is full: not entered, said as full', () => {
  const entries = [...Array(5)].map(() => ({ status: 400, why: FULL })).concat([{ status: 400, why: 'names shares this node has not accepted' }, { status: 400, why: 'names shares this node has not accepted' }]);
  const v = askedEntryVerdict({ entries, stakeLocked: true, held: 0, needed: 5 });
  assert.equal(v.ok, false);
  assert.equal(v.full, true);
  assert.match(v.why, /already full/);
});

test('#5374 a 2xx that is no seat holding it is no entry: a 200, or a 201 "held aside" whose lock every seat refused', () => {
  assert.equal(askedEntryVerdict({ entries: [{ status: 200, why: '' }], stakeLocked: false, needed: 1 }).ok, false, 'a 200 counted as a seat taking the entry');
  const v = askedEntryVerdict({ entries: [{ status: 201 }, { status: 201 }], stakeLocked: true, held: 0, needed: 5, lockSaid: [{ status: 400, why: FULL }] });
  assert.equal(v.ok, false, 'entries held aside, locks refused: not entered');
  assert.equal(v.full, true);
});

test('#5374 entered when the seats hold entry and lock: for sure at `needed`, partial below it (the reveal decides, never a FORFEIT by silence)', () => {
  assert.deepEqual(askedEntryVerdict({ entries: [{ status: 201 }], stakeLocked: true, held: 5, needed: 5 }), { ok: true, held: 5, needed: 5, partial: false });
  assert.deepEqual(askedEntryVerdict({ entries: [{ status: 201 }], stakeLocked: true, held: 2, needed: 5 }), { ok: true, held: 2, needed: 5, partial: true });
  assert.equal(askedEntryVerdict({ entries: [{ status: 201 }, { status: 400, why: 'x' }], stakeLocked: false, needed: 1 }).ok, true, 'a free entry one seat took');
});

test('#5374 submitPick tells how many seats hold the stake lock (onHeld): entries held aside and every lock refused -> 0, not ok', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, stakeMsat: 0n, id: b32(0x77), custody: 'FEDERATION', federationId: b32(9) };
  const entry = { ...entryFor(round, { seed: b32(3), curve: (await import('../src/page-curve.js')).pageCurve, random: () => b32(5), pick: 0 }), roundId: b32(0x77), sessionPubkey: b32(6) };
  const fetcher = async (url) => {
    const door = new URL(url).pathname;
    const st = door === '/entry' ? 201 : 400;
    return { status: st, ok: st < 300, text: async () => (st === 201 ? '' : FULL), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const helds = [];
  let lockPosts = 0;
  const counted = (url, init) => { if (new URL(url).pathname === '/lock') lockPosts++; return fetcher(url, init); };
  const lock = { fields: { paymentImage: { kind: 'point', bytes: new Uint8Array(33).fill(2) }, amountMsat: 100000n, claimPk: new Uint8Array(33).fill(2), refundPk: new Uint8Array(33).fill(2), expiration: 300 },
    needed: 2, onHeld: (n) => helds.push(n), handForMs: 500 };   // one more hand in the background, not two minutes of them
  const sent = await submitPick({ entry, stakeLock: lock, nodes: ['http://seat-a', 'http://seat-b'], fetcher: counted });
  assert.equal(sent.ok, false);
  assert.ok(helds.length > 0 && helds.every((n) => n === 0), 'onHeld not told, or told a seat holds a refused lock: ' + JSON.stringify(helds));
  assert.equal(askedEntryVerdict({ entries: sent.entries, stakeLocked: true, held: Math.max(0, ...helds), needed: 2 }).ok, false);
  await sent.handing;
  assert.equal(lockPosts, 4, 'each seat was handed the lock, then once more: the loop ran for the length given');
});

test('#5374 the page answers the hosted client by askedEntryVerdict after submitPick, not on the seats\' first word; a full round is said in plain words', () => {
  const at = PAGE.indexOf("      if (joinAs.way === 'asked') {");
  const branch = PAGE.slice(at, PAGE.indexOf("      if (joinAs.way === 'move') {", at));
  assert.ok(at > 0 && branch.length > 0);
  assert.doesNotMatch(branch, /status === 200/, 'a 200 still counts as entered');
  assert.doesNotMatch(branch, /onEntries: \(x\) => res\(x\)/, 'still answered on the seats\' first word');
  assert.match(branch, /ARENACLIENT\.askedEntryVerdict\(/);
  assert.match(branch, /onHeld: \(n\) =>/);
  assert.match(PAGE, /const plainWhy = \(why\) => [^\n]*\n\s+: \/already full\|already seats\/i\.test\(why\) \? 'This round is already full/);
});
