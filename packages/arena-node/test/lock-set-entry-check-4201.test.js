// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4201, ruling #4431 (comment 13126, option d) (2): at version 40 an entry a threshold of lock-set views names that is not in a seat's own view
// is checked by that seat at the entry's federation - existence and fields only (the views are the time evidence; no funding session is read).
// lockSetEntryCheck answers LockSetBook's verifyEntry: true (a peer's fields are the stake and fee locks the federation holds as the entry names them),
// false (the federation was asked and none is), null (no entry or no fields reached: asked again).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockSetEntryCheck } from '../src/lock-set-entry-check.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x11), OTHER = b32(0x12);
const ENTRY = { id: '33'.repeat(32), roundId: toHex(RID), stakeMsat: '1000', stake: toHex(b32(0x21)), fee: toHex(b32(0x22)) };
const enc = (e) => new TextEncoder().encode(JSON.stringify(e));
const decode = (bytes) => { const j = JSON.parse(new TextDecoder().decode(bytes)); return { id: j.id, roundId: fromHex(j.roundId), stakeMsat: BigInt(j.stakeMsat),
  stakeLockOutpoint: { txid: fromHex(j.stake), vout: 0 }, feeLockOutpoint: { txid: fromHex(j.fee), vout: 0 } }; };

// `answers`: peer -> { entry: bytes | undefined, locks: {stake, fee} | undefined }; `atFed`: the contract ids the federation holds
function check({ held = true, answers, atFed, port = {} }) {
  const asked = [];
  const fetchFn = async (url) => {
    const u = new URL(url), a = answers[u.host] || {};
    if (u.pathname === '/entry') return a.entry ? new Response(a.entry) : new Response('none', { status: 404 });
    if (u.pathname === '/order-locks') return a.locks ? new Response(JSON.stringify(a.locks)) : new Response('none', { status: 404 });
    return new Response('?', { status: 404 });
  };
  const lockStands = async ({ kind, fields }) => { asked.push(kind); return atFed.has(fields.id) ? { ok: true } : { ok: false, why: `the federation holds no Arena lock at the entry's ${kind}_lock_outpoint` }; };
  const f = lockSetEntryCheck({ round: { entry: () => (held ? enc(ENTRY) : null) }, peersOf: () => Object.keys(answers).map((h) => `http://${h}/`), portOf: async () => port,
    fetchFn, lockStands, decode, idOf: (e) => fromHex(e.id), federationOf: () => ({ ok: true, federationId: b32(9) }), fieldsOf: (x) => x });
  return { run: () => f(RID, {}, ENTRY.id), asked };
}
const REAL = { stake: { id: 's' }, fee: { id: 'f' } };

test('ruling #4431 (2): the stake and fee contracts are at the federation as named - true', async () => {
  const c = check({ answers: { p1: { locks: REAL } }, atFed: new Set(['s', 'f']) });
  assert.equal(await c.run(), true);
  assert.deepEqual(c.asked, ['stake', 'fee']);
});

test('ruling #4431 (2): C named by threshold views but its contract missing at the federation - false (left out at every seat)', async () => {
  const c = check({ answers: { p1: { locks: REAL }, p2: { locks: REAL } }, atFed: new Set() });
  assert.equal(await c.run(), false);
});

test('a fee contract missing while the stake stands - false', async () => {
  assert.equal(await check({ answers: { p1: { locks: REAL } }, atFed: new Set(['s']) }).run(), false);
});

test('one peer\'s junk fields do not decide it: the next peer\'s real locks count - true', async () => {
  const c = check({ answers: { bad: { locks: { stake: { id: 'x' }, fee: { id: 'y' } } }, p1: { locks: REAL } }, atFed: new Set(['s', 'f']) });
  assert.equal(await c.run(), true);
});

test('no peer serves the locks - null (not checked: asked again, nothing signed meanwhile)', async () => {
  assert.equal(await check({ answers: { p1: {}, p2: {} }, atFed: new Set(['s', 'f']) }).run(), null);
});

test('no federation port - null', async () => {
  assert.equal(await check({ answers: { p1: { locks: REAL } }, atFed: new Set(['s', 'f']), port: null }).run(), null);
});

test('an entry not held here is taken from a peer only when its bytes are that entry of this round', async () => {
  const wrong = enc({ ...ENTRY, roundId: toHex(OTHER) });
  assert.equal(await check({ held: false, answers: { p1: { entry: wrong, locks: REAL } }, atFed: new Set(['s', 'f']) }).run(), null, 'another round\'s entry is not it');
  assert.equal(await check({ held: false, answers: { p1: { entry: wrong, locks: REAL }, p2: { entry: enc(ENTRY) } }, atFed: new Set(['s', 'f']) }).run(), true);
});
