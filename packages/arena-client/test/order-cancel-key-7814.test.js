// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE KEY OF AN ORDER THAT IS IN: another tab of this browser, with a wallet of its own, can still cancel it. Its key lies on the stake lock's record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createPrivateKey, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID, PAGE } from './page-join-fixture.mjs';
import { keptLocks } from '../src/page-lock.js';
import { dropOldPresses, orderKeyOn } from '../src/kept-press.js';
import { orderCancelId, orderPlacedSeats, ENTRY_WAIT_MS } from '../src/market.js';
import { tabSeed } from '../src/join.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const TEXT = readFileSync(PAGE, 'utf8'), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`);
const pair = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'), jwk = publicKey.export({ format: 'jwk' }); return { publicKey, pub: new Uint8Array(Buffer.from(jwk.x, 'base64url')), pkcs8Hex: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex') }; };
const OWN = pair(), OTHER = pair();
/** The real join of an order, up to its lock's record. */
async function placed({ disk = store(), ...more } = {}) {
  const got = await join('pick', { disk, choice: { chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: '100000', orderIndex: 0 } }, takeUp: async () => 'none', more: { ARENA_ORDER_SESSION_KEY: async () => OWN }, ...more });
  assert.equal(got.threw, null); const [{ state, record }] = keptLocks(disk, RID); return { disk, got, state, record };
}
/** Another tab over the same browser storage: the page's own order acts, a wallet of its own and no order of its own. */
function otherTab(disk) {
  const cancels = [], session = store({ 'arena.player.seed': '0a'.repeat(32) }), a = TEXT.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = TEXT.indexOf('    function openMoney(', a), w = { cancels }; assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: session, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => disk, readPicks: () => [], rememberPick() {}, ARENA_ORDER_SESSION_KEY: async () => OTHER, ARENACLIENT: { fromHex, toHex, tabSeed, keptLocks, orderKeyOn, orderCancelId, ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: SEATS.map((origin) => ({ origin })) }) },
    fetch: async (u, o) => { const entry = new URL(u).searchParams.get('entry'); cancels.push(verify(null, orderCancelId({ roundId: fromHex(RID), entryId: fromHex(entry) }), OWN.publicKey, o.body)); return { status: 202, ok: true, text: async () => '' }; } });
  vm.createContext(w); vm.runInContext(TEXT.slice(a, b), w); return w;
}

test('control: while the order is only sent, its key lies on the lock\'s record', async () => {
  const { state, record } = await placed({ closed: 'post' }); assert.notEqual(state, 'committed'); assert.equal(record.press.key, OWN.pkcs8Hex);
});
test('the order is in: its key still lies on the lock\'s record', async () => {
  const { state, record } = await placed(); assert.equal(state, 'committed'); assert.equal(orderKeyOn(record), OWN.pkcs8Hex); assert.equal(record.press, undefined, 'nothing else of its press');
  const { disk } = await placed(); await dropOldPresses(disk, Date.now() + 366 * 86400000); assert.equal(orderKeyOn(keptLocks(disk, RID)[0].record), null, 'gone once its round is long over');
});
test('the order is in: its cancel from another tab goes to the seats, signed with the order\'s own key', async () => {
  const { disk, record } = await placed(), w = otherTab(disk), got = await w.ARENA_ORDER_ACTS.cancel(record.entry);
  assert.ok(w.cancels.length >= 5 && w.cancels.every(Boolean), `sent to ${w.cancels.length} seats, the page says: ${got.why}`); assert.equal(got.ok, true);
});
// the page's own making of an order's key, with the tab's wallet and with the wallet frame's
const from = TEXT.indexOf('    window.ARENA_ORDER_SESSION_KEY = async function orderSessionKey('), end = 'return { pkcs8Hex: ARENACLIENT.toHex(pkcs8), pub };', made = {};
new Function('window', 'ARENACLIENT', TEXT.slice(from, TEXT.indexOf(end, from)) + end + ' };')(made, { toHex, fromHex });
for (const framed of [false, true]) for (const closed of ['post', null]) test(`the key on the record is the one its entry names: ${framed ? 'the wallet frame' : 'the tab'}, ${closed ? 'sent' : 'placed'}`, async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), { got } = await placed({ disk, closed, more: made, ...(framed ? { frameSeed: F.fill(9) } : {}) }), key = orderKeyOn(keptLocks(disk, RID)[0].record);
  const pub = createPublicKey(createPrivateKey({ key: Buffer.from(key, 'hex'), format: 'der', type: 'pkcs8' })).export({ format: 'jwk' }).x; assert.equal(got.all.length, 1); assert.equal(Buffer.from(pub, 'base64url').toString('hex'), toHex(got.all[0].sessionPubkey));
});
