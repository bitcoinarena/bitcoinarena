// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT BOUNDS THE NODE PAGE'S ORIGIN AT THE WALLET FRAME (spec ruling on #5086, 2026-12-18: no per-ask signature; the scope bounds it):
// 1. asks only from the hoster origin the player-signed scope names (and from the parent window); 2. mostMsat is CUMULATIVE per ticket id,
// kept over a reload; 3. a repeated ask id gets its first answer and pays nothing again; 4. nothing paid after the scope's expiry, and only
// under a threshold-signed ticket the frame holds; 5. so a script of the node page takes at most the one pocket. Real seat doors, BIP-340.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, savePockets, loadPockets, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { bech32Decode, bech32Encode } from '../../arena-protocol/src/bech32.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000, CLOSE = NOW + 600000;
const SEAT1 = 'https://seat1.testnet.example', SEAT2 = 'https://seat2.testnet.example';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }, { node: SEATS[1].hex, endpoint: SEAT2 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(CLOSE) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SESSION = 'ab'.repeat(32), MOST = 120_000n;   // protocol 42: a pocket is the round's whole amount (kanban #5247)
const player = key(40);
// BOLT 11's testnet vector with its amount set anew (the frame reads the amount; NWC here pays whatever the frame lets through)
const BASE = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';
const invoice = (msat) => { assert.equal(msat % 100n, 0n); return bech32Encode(`lntb${msat / 100n}n`, bech32Decode(BASE, { limit: Infinity }).words); };
const amountOf = (b) => BigInt(decodeBolt11(b).amountMsat);

function seats() {
  const doors = new Map();
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }, { pubkey: SEATS[1].pk, bondSats: 5000n }] };
    doors.set(`https://door-${s.hex.slice(0, 8)}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }));
  }
  const fetcher = async (url, init) => { const got = doors.get(String(url).replace(/\/pocket-ticket$/, ''))(JSON.parse(init.body)); return { status: got.status, json: async () => got.body }; };
  return { fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
const mainWallet = () => { const w = { msat: 3_000_000n }; w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); }; return w; };
const storage = () => { const mem = new Map(); return { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) }; };
const PARENT_WIN = { name: 'the node page' };
// a frame at `origin` over `pockets` (kept in `st` the moment it moves); NWC records what it was asked to pay
function frame({ origin = SEAT1, pockets = new Map(), st = storage(), clock = { t: NOW }, nwcPay = null, s = seats() } = {}) {
  const paid = [];
  const f = walletFrameServer({ nodes: NODES, parentOrigin: origin, wallet: mainWallet(), verify, fetcher: s.fetcher, now: () => clock.t, pockets, parentWindow: PARENT_WIN,
    persist: () => savePockets(st, pockets), identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, committeeOf: async () => ({ ok: true, seats: s.list }),
    nwc: { pay: async (b) => { paid.push(b); return nwcPay ? nwcPay(b) : 'preimage'; } } });
  return { f, paid, pockets, st, clock };
}
let seq = 0;
const ask = (f, name, args, { origin = SEAT1, id = `r${++seq}`, source = PARENT_WIN } = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id, ask: name, args }, origin, source);
const pay = (f, msat, o) => ask(f, 'pay', { round: ridHex, bolt11: invoice(msat), session: SESSION }, o);
async function funded(o = {}) {
  const fr = frame(o);
  const got = await ask(fr.f, 'pocket.fund', { contract: hexContract, needMsat: String(MOST), session: SESSION });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.scope.mostMsat, String(MOST));
  return fr;
}
const sum = (paid) => paid.reduce((a, b) => a + amountOf(b), 0n);

test('#5086 rule 1: an ask from another origin, or from another window, is dropped - nothing answered, nothing paid', async () => {
  const a = await funded();
  assert.equal(a.pockets.get(ridHex).scope.origin, SEAT1, 'the signed scope names the hoster origin');
  assert.equal(await pay(a.f, 60_600n, { origin: 'https://evil.example' }), null);
  assert.equal(await pay(a.f, 60_600n, { source: { name: 'another frame' } }), null);
  // a frame at another verified node over the same pockets (one storage): the scope names SEAT1, so SEAT2's asks are dropped
  const b = frame({ origin: SEAT2, pockets: a.pockets });
  assert.equal(await pay(b.f, 60_600n, { origin: SEAT2 }), null);
  assert.equal(await ask(b.f, 'pocket.spent', { round: ridHex, session: SESSION }, { origin: SEAT2 }), null);
  assert.equal(a.paid.length + b.paid.length, 0);
  assert.equal((await pay(a.f, 60_600n)).ok, true, 'the scope\'s own origin and window are answered');
});

test('#5086 rule 2: two asks of 60 % of mostMsat - the second is refused; the running sum outlives a reload', async () => {
  const a = await funded();
  assert.equal((await pay(a.f, 60_600n)).ok, true);
  const second = await pay(a.f, 60_600n);
  assert.equal(second.ok, false); assert.match(second.why, /more than the (scope allows|pocket's ticket)/);
  assert.equal(sum(a.paid), 60_600n);
  // reload: a new frame over what the storage kept
  const back = frame({ pockets: loadPockets(a.st, NOW) });
  assert.equal((await pay(back.f, 60_600n)).ok, false, 'the reloaded frame still counts the first 60 %');
  assert.equal((await pay(back.f, 30_300n)).ok, true, 'what is left of mostMsat is still payable');
  assert.equal((await pay(back.f, 30_300n)).ok, false);
  assert.ok(sum(a.paid) + sum(back.paid) <= MOST);
});

test('#5086 rule 3: a repeated ask id gets its first answer and is paid once - at once, later, and after a reload', async () => {
  const a = await funded();
  const [x, y] = await Promise.all([pay(a.f, 30_300n, { id: 'same-1' }), pay(a.f, 30_300n, { id: 'same-1' })]);
  const z = await pay(a.f, 30_300n, { id: 'same-1' });
  assert.equal(x.ok, true); assert.deepEqual(y, x); assert.deepEqual(z, x);
  assert.equal(a.paid.length, 1);
  const back = frame({ pockets: loadPockets(a.st, NOW) });
  assert.deepEqual(await pay(back.f, 30_300n, { id: 'same-1' }), x, 'after a reload the id still has its first answer');
  assert.equal(back.paid.length, 0);
  assert.equal((await ask(a.f, 'pay', { round: ridHex, bolt11: invoice(100n), session: SESSION }, { id: '' })).ok, false, 'an ask without an id moves nothing');
});

test('#5086 rule 4: no pay after the scope\'s expiry; none under a ticket the frame does not hold threshold-signed', async () => {
  const a = await funded();
  a.clock.t = CLOSE;
  const late = await pay(a.f, 100n);
  assert.equal(late.ok, false); assert.match(late.why, /no live pocket|expired/);
  const b = await funded();
  const p = b.pockets.get(ridHex);
  const held = p.ticket;
  p.ticket = { ...held, sigs: held.sigs.slice(0, held.need - 1) };   // below the round's threshold
  assert.match((await pay(b.f, 100n)).why, /threshold-signed ticket/);
  delete p.ticket;                                                    // none held (e.g. a row kept before the ticket was)
  assert.match((await pay(b.f, 100n)).why, /threshold-signed ticket/);
  p.ticket = { ...held, ticket: { ...held.ticket, amountMsat: String(MOST + 1n) } };   // a ticket other than the scope's
  assert.match((await pay(b.f, 100n)).why, /threshold-signed ticket/);
  p.ticket = held;
  assert.equal((await pay(b.f, 100n)).ok, true);
  assert.equal(a.paid.length, 0); assert.equal(b.paid.length, 1);
});

test('#5086 rule 5: a script in the node page takes no more than the pocket - many asks at once, fresh ids, a reload mid-payment', async () => {
  const st = storage();
  let release; const hold = new Promise((r) => { release = r; });
  const a = await funded({ st, nwcPay: async () => { await hold; return 'preimage'; } });
  // fifty asks of 10 % each, all in the same tick; the wallet has not answered any of them yet
  const inFlight = Array.from({ length: 50 }, () => pay(a.f, 12_000n));
  // the page reloads while NWC pays: a new frame over what the storage holds right now
  const back = frame({ pockets: loadPockets(st, NOW), st });
  const after = await Promise.all(Array.from({ length: 50 }, () => pay(back.f, 12_000n)));
  release(); const first = await Promise.all(inFlight);
  const total = sum(a.paid) + sum(back.paid);
  assert.ok(total <= MOST, `the node page's script got ${total} msat paid under one pocket of ${MOST} msat`);
  assert.equal(first.filter((r) => r.ok).length + after.filter((r) => r.ok).length, 10);
  // and a failed payment is not given back to the sum: a script cannot make NWC throw to pay again
  const c = await funded({ nwcPay: async () => { throw new Error('timeout'); } });
  for (let i = 0; i < 20; i++) await pay(c.f, 12_000n);
  assert.ok(sum(c.paid) <= MOST, `${sum(c.paid)} msat asked of NWC under a pocket of ${MOST}`);
});
