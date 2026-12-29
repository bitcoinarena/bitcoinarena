// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME COUNTS A TICKET IT DOES NOT KNOW BUT THE SEATS HOLD AS PAID: a browser may forget what the frame kept. Seven real seat doors, each over its own store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO, pocketLedger, TICKET_FUNDED } from '../src/wallet-frame.js';
import { pocketLobby, pocketOrder, pocketPaidBefore } from '../src/pocket-lobby.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k), pub = (sk) => schnorr.getPublicKey(sk);
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: pub(sk), hex: toHex(pub(sk)) }; });
const NOW = 1_800_000_000_000, PARENT = 'https://seat1.testnet.example', NODES = [{ node: SEATS[0].hex, endpoint: PARENT }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), bytes = encodeRoundContract(contract), SEED = new Uint8Array(32).fill(9), idSk = identitySecretFor(SEED);
const signer = (sk) => ({ pubkey: pub(sk), sign: (d) => schnorr.sign(d, sk) }), keys = { roundKey: (r, o) => signer(playerSecretFor(SEED, r, o)), claimKey: (h) => signer(pocketClaimSecret(SEED, h)), consent: () => null };
const door = (s) => `https://door-${s.hex.slice(0, 8)}`;

function world() {
  const clock = { t: NOW }, rounds = new Map(), away = new Set(), lies = new Map(), sent = [];
  for (const s of SEATS) { const r = new Round(openStore(':memory:'), () => clock.t); Object.defineProperty(r, 'pubkey', { value: s.pk }); r.get = (x) => (toHex(x) === toHex(rid) ? { contract: bytes } : null); rounds.set(door(s), { r, s }); }
  const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
  const fetcher = async (url, init) => {
    const at = String(url).replace(/\/pocket-ticket$/, ''), { r, s } = rounds.get(at), ask = JSON.parse(init.body);
    if (away.has(s.hex)) throw new Error('no answer');
    if (lies.has(s.hex)) { const body = lies.get(s.hex)(ask); return { status: 409, json: async () => body }; }
    const got = pocketTicketAsk(ask, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    return { status: got.status, json: async () => got.body };
  };
  const wallet = { balanceMsat: async () => '3000000', sendEcash: async (m) => { sent.push(BigInt(m)); return JSON.stringify({ ecash: `notes:${m}:${sent.length}` }); }, receiveEcash: async () => JSON.stringify({ state: 'Success' }) };
  const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); } }; };
  // a frame over what the browser kept: `kept` null is a browser that forgot everything
  const frame = (kept = null) => walletFrameServer({ nodes: NODES, parentOrigin: PARENT, wallet, identity: signer(idSk), verify, keys, committeeOf: async () => ({ ok: true, seats: SEATS.map((s) => ({ pubkey: s.hex, endpoint: door(s) })) }),
    fetcher, now: () => clock.t, ledger: pocketLedger(kept || store(), { now: () => clock.t }) });
  let n = 0; const fund = (f, order = 0) => f.handle({ proto: WALLET_FRAME_PROTO, id: `a${++n}`, ask: 'pocket.fund', args: { contract: toHex(bytes), needMsat: '120000', session: 'ab'.repeat(32), order } }, PARENT);
  const counted = () => rounds.get(door(SEATS[2])).r.openPocketTickets(SEATS[0].pk, clock.t).reduce((a, x) => a + x.amountMsat, 0n);
  return { wallet, clock, away, lies, sent, store, frame, fund, counted };
}
const sum = (l) => l.reduce((a, x) => a + x, 0n);

test('a page that asks again after every restart gets no more than the seats count', async () => {
  const w = world(); assert.equal((await w.fund(w.frame())).ok, true);
  for (let i = 0; i < 5; i++) { w.clock.t += 30000; const got = await w.fund(w.frame()); assert.equal(got.ok, false, `restart ${i + 1}: paid again, ${sum(w.sent)} msat out, ${w.counted()} msat counted`); assert.equal(got.why, TICKET_FUNDED); assert.equal(got.funded, true); }
  assert.equal(sum(w.sent), w.counted());
});
test('the next order is paid, and the seats count both', async () => {
  const w = world(); assert.equal((await w.fund(w.frame())).ok, true); w.clock.t += 30000;
  const f = w.frame(); assert.equal((await w.fund(f)).funded, true);
  const next = await w.fund(f, 1); assert.equal(next.ok, true, next.why); assert.equal(w.sent.length, 2); assert.equal(sum(w.sent), w.counted());
});
test('a ticket the seats signed and the wallet then did not pay stays free: the retry is paid, by the same store, also in a frame loaded again', async () => {
  const w = world(), kept = w.store(); let shut = true; w.wallet.ready = async () => { if (shut) throw new Error('offline'); };
  const no = await w.fund(w.frame(kept)); assert.equal(no.ok, false); assert.match(no.why, /did not open/); assert.equal(w.sent.length, 0);
  shut = false; w.clock.t += 1000; const got = await w.fund(w.frame(kept)); assert.equal(got.ok, true, got.why); assert.equal(sum(w.sent), w.counted());
});
test('one seat that names a made-up time uses up no order', async () => {
  const w = world(); w.lies.set(SEATS[6].hex, (ask) => ({ ok: false, why: 'held', held: { ...ask.ticket, issuedMs: String(NOW - 700000) } })); w.away.add(SEATS[5].hex);
  const no = await w.fund(w.frame()); assert.equal(no.ok, false); assert.notEqual(no.funded, true, no.why);
  w.away.clear(); w.clock.t += 1000;   // the seat is back: the same store would go on; an empty one finds the honest seats' own ticket
  assert.equal(w.sent.length, 0);
});
test('many asks do not push a paid ticket out of the ledger', () => {
  const w = world(), l = pocketLedger(w.store(), { now: () => NOW }); l.set('paid', { state: 'funded', at: NOW });
  for (let i = 0; i < 700; i++) l.set(`a${i}`, { state: 'asked', at: NOW }); assert.equal(l.get('paid').state, 'funded'); assert.equal(l.get('a699').state, 'asked');
});
test('the lobby asks before a second entry: nothing is paid on the first tap, the next one takes the next order', async () => {
  const w = world(); assert.equal((await w.fund(w.frame())).ok, true); w.clock.t += 30000;
  const f = w.frame(), say = (ask, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: `l${Math.random()}`, ask, args }, PARENT);
  const P = pocketLobby({ client: { hello: () => say('hello'), fund: (o) => say('pocket.fund', o), giveBack: async () => ({ ok: true }) }, sessionSeedHex: '05'.repeat(32), curve: { pointX: pub }, verify, now: () => w.clock.t });
  const tab = w.store(), round = toHex(rid), tap = () => P.fund({ contractHex: toHex(bytes), needMsat: 120000n, order: pocketOrder(tab, round, 0), receive: async () => ({ state: 'Success' }) });
  const no = await tap(); assert.equal(no.funded, true, no.why); assert.match(pocketPaidBefore(tab, round, 0), /Nothing was paid now\. Tap again only if/); assert.equal(w.sent.length, 1);
  assert.equal(pocketOrder(tab, round, 0), 1); assert.equal(pocketOrder(tab, round, 4), 4); assert.equal(pocketOrder(tab, 'ff'.repeat(32), 0), 0);
  const yes = await tap(); assert.equal(yes.ok, true, yes.why); assert.equal(yes.order, 1); assert.equal(sum(w.sent), w.counted());
});
test('the page takes the order and the words from there', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('ARENACLIENT.pocketOrder(window.sessionStorage, named.roundIdHex, player.order || 0)') && html.includes('r.funded ? ARENACLIENT.pocketPaidBefore('));
  assert.match(readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8'), /pocketOrder: pocketOrder, pocketPaidBefore: pocketPaidBefore/);
});
