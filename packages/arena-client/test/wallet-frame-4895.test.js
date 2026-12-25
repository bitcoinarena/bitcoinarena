// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME (kanban #4895, ruling 14792): the seed and main balance stay at the trusted origin; the node page gets one entry's pocket,
// funded only against a threshold of the round's seats (real seat doors here), for the hoster of the parent's origin; the whole balance shown;
// NWC only within a live pocket; messages only between the parent node it was handed and the trusted origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, walletFrameClient, askPocketTicket, pairingAnswer, trustedFile, WALLET_FRAME_PROTO, pocketLedger, TICKET_FUNDED } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, POCKET_HOST_FULL } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000;
const SEAT1 = 'https://seat1.testnet.example', SEAT2 = 'https://seat2.testnet.example', TRUSTED = 'http://127.0.0.1:8000';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }, { node: SEATS[1].hex, endpoint: SEAT2 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));

// the round's seven seats, each its real door over its own store; the hoster (seat 1) bonded `bondSats`
function seats({ bondSats = 5000n, down = [] } = {}) {
  const doors = new Map();
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats }, { pubkey: SEATS[1].pk, bondSats }] };
    doors.set(`https://door-${s.hex.slice(0, 8)}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }));
  }
  const fetcher = async (url, init) => {
    const base = String(url).replace(/\/pocket-ticket$/, '');
    if (down.some((d) => base.includes(d))) throw new Error('refused');
    const got = doors.get(base)(JSON.parse(init.body));
    return { status: got.status, json: async () => got.body };
  };
  return { fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function mainWallet(msat) {
  const w = { msat: BigInt(msat), sent: [], received: [] };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { const a = BigInt(m); if (a > w.msat) throw new Error('insufficient funds'); w.msat -= a; const ecash = `notes:${a}:${w.sent.length}`; w.sent.push(ecash); return JSON.stringify({ ecash }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); w.received.push(e); return JSON.stringify({ state: 'Success' }); };
  return w;
}
const player = key(40);
const frameAt = (parentOrigin, { wallet = mainWallet(3_000_000n), s = seats(), committeeOf = null, nwc = null, playerMostMsat = null } = {}) => ({ wallet, s,
  f: walletFrameServer({ nodes: NODES, parentOrigin, wallet, identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify, nwc, playerMostMsat,
    committeeOf: committeeOf || (async () => ({ ok: true, seats: s.list })), fetcher: s.fetcher, now: () => NOW }) });
// kanban #5086: each ask its own id (a repeated id gets the first answer)
let askSeq = 0;
const ask = (f, name, args = {}, origin = SEAT1) => f.handle({ proto: WALLET_FRAME_PROTO, id: `a${++askSeq}`, ask: name, args }, origin);

test('#4895 the frame answers only its parent, and only when the parent is a node the login page verified', async () => {
  const { f } = frameAt(SEAT1);
  assert.equal(await ask(f, 'hello', {}, SEAT2), null, 'another origin than the parent: not answered');
  assert.equal(await ask(f, 'hello', {}, 'https://evil.example'), null);
  const hi = await ask(f, 'hello');
  assert.equal(hi.ok, true); assert.equal(hi.hoster, SEATS[0].hex, 'the hoster is the node of the parent\'s origin');
  const stranger = frameAt('https://unverified.example').f;
  assert.match((await ask(stranger, 'hello', {}, 'https://unverified.example')).why, /not at a node the login page verified/);
});

test('#4895 one entry funds a pocket of stake + fees only, for the parent\'s node, against 5 of 7 seats; the whole balance is shown; the leftover goes back', async () => {
  const { f, wallet } = frameAt(SEAT1);
  const need = 120_000n;
  // the page names another hoster: ignored, the ticket is for the parent's node
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), hoster: SEATS[1].hex, session: 'ab'.repeat(32) });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.ticket.hoster, SEATS[0].hex);
  assert.equal(got.amountMsat, String(need));
  assert.ok(got.ticket.sigs.length >= 5 && !got.ticket.sigs.some((s) => s.seat === SEATS[0].hex), 'a threshold of the other seats');
  assert.ok(got.scope.sig, 'the session key\'s scope is signed by the player');
  assert.equal(wallet.msat, 3_000_000n - need, 'only the pocket left the main wallet');
  assert.deepEqual([got.balance.totalMsat, got.balance.pocketMsat, got.balance.line], ['3000000', '120000', '120 sat in play this round'], 'the whole balance');
  assert.match((await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '1000' , session: 'ab'.repeat(32) })).why, /already funded/);
  // what is left after the lock comes back at once
  const back = await ask(f, 'pocket.return', { round: ridHex, ecash: 'notes:1000:9', session: 'ab'.repeat(32) });
  assert.equal(back.ok, true);
  assert.equal(back.balance.totalMsat, String(3_000_000n - need + 1000n)); assert.equal(back.balance.line, null);
  // more than stake and fees, more than the player's own limit
  const g = frameAt(SEAT1).f;
  assert.match((await ask(g, 'pocket.fund', { contract: hexContract, needMsat: String(pocketCapMsat(contract) + 1n) , session: 'ab'.repeat(32) })).why, /stake and fees/);
  const lim = frameAt(SEAT1, { playerMostMsat: 50_000n }).f;
  assert.match((await ask(lim, 'pocket.fund', { contract: hexContract, needMsat: '60000' , session: 'ab'.repeat(32) })).why, /your own limit/);
});

test('#4895 fewer than threshold seats sign: nothing is funded; a full host is named so', async () => {
  const s = seats({ down: SEATS.slice(1, 4).map((x) => x.hex.slice(0, 8)) });   // three of the six others down: three sign, five needed
  const { f, wallet } = frameAt(SEAT1, { s });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000' , session: 'ab'.repeat(32) });
  assert.equal(got.ok, false); assert.match(got.why, /signed by 3 of the round's seats, 5 are needed/);
  assert.equal(wallet.msat, 3_000_000n, 'nothing left the main wallet');
  // a hoster whose bond is smaller than one pocket: every seat says full
  const small = frameAt(SEAT1, { s: seats({ bondSats: 50n }) });
  const full = await ask(small.f, 'pocket.fund', { contract: hexContract, needMsat: '120000' , session: 'ab'.repeat(32) });
  assert.equal(full.ok, false); assert.equal(full.why, POCKET_HOST_FULL); assert.equal(small.wallet.msat, 3_000_000n);
  // a committee the page invents is never asked: the frame's own committee check decides the seats
  const forged = frameAt(SEAT1, { committeeOf: async () => ({ ok: false, why: 'the census does not name those seats' }) });
  assert.match((await ask(forged.f, 'pocket.fund', { contract: hexContract, needMsat: '120000' , session: 'ab'.repeat(32) })).why, /could not be checked/);
});

test('#4895 NWC stays in the frame: paid only within a live pocket\'s amount', async () => {
  const paid = [];
  const { f } = frameAt(SEAT1, { nwc: { pay: async (b) => { paid.push(b); return 'preimage'; } } });
  const BIG = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';   // 2 mBTC (BOLT 11's own testnet vector)
  assert.match((await ask(f, 'pay', { round: ridHex, bolt11: BIG })).why, /no live pocket/);
  await ask(f, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32) });
  assert.match((await ask(f, 'pay', { round: ridHex, bolt11: BIG, session: 'ab'.repeat(32) })).why, /more than the pocket's ticket/);
  assert.match((await ask(f, 'pay', { round: ridHex, bolt11: 'lntb1x', session: 'ab'.repeat(32) })).why, /without an amount/);
  assert.equal(paid.length, 0);
});

test('#4895 the lobby posts only to the trusted origin and takes replies only from the frame window at that origin', async () => {
  const posted = []; let on = null;
  const frame = { postMessage: (m, o) => posted.push({ m, o }) };
  const c = walletFrameClient(frame, `${TRUSTED}/login.html`, { listen: (fn) => { on = fn; }, ms: 200 });
  const p = c.balance();
  assert.equal(posted[0].o, TRUSTED, 'targetOrigin is the login page\'s own origin');
  const id = posted[0].m.id;
  on({ source: {}, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id, ok: true, totalMsat: '999' } });   // another window
  on({ source: frame, origin: SEAT1, data: { proto: WALLET_FRAME_PROTO, id, ok: true, totalMsat: '999' } });   // another origin
  on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id, ok: true, totalMsat: '3000000' } });
  assert.equal((await p).totalMsat, '3000000');
  assert.throws(() => walletFrameClient(frame, 'javascript:alert(1)'), /login page's own/);
  assert.equal(trustedFile('http://localhost:8000/arena/login.html', 'wallet.html'), 'http://localhost:8000/arena/wallet.html', 'a self-hosted login page: its own directory');
  assert.equal(trustedFile('https://arena-verify.github.io/', 'wallet.html'), 'https://arena-verify.github.io/wallet.html');
});

test('#4895 the login page answers a pairing only from its own origin', () => {
  const pairing = () => ({ seedHex: 'aa'.repeat(32), nodes: NODES });
  const msg = { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n1' };
  assert.equal(pairingAnswer({ origin: SEAT1, data: msg }, { selfOrigin: TRUSTED, pairing }), null, 'a node page asking: nothing');
  assert.equal(pairingAnswer({ origin: TRUSTED, data: msg }, { selfOrigin: TRUSTED, pairing: () => null }), null, 'not signed in: nothing');
  const a = pairingAnswer({ origin: TRUSTED, data: msg }, { selfOrigin: `${TRUSTED}/login.html`, pairing });
  assert.equal(a.seed, 'aa'.repeat(32)); assert.equal(a.nonce, 'n1'); assert.deepEqual(a.nodes, NODES);
});

test('#4895 askPocketTicket stops once a threshold signed', async () => {
  const s = seats();
  const t = { hoster: SEATS[0].pk, round: rid, player: player.pk, claimKey: player.pk, amountMsat: 120_000n, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };   // the signed issue time (kanban #5247)
  const got = await askPocketTicket({ ticket: t, seats: s.list.slice(1), need: 5, signTicket: async (id) => toHex(schnorr.sign(id, player.sk)), fetcher: s.fetcher });
  assert.ok(got.sigs.length >= 5, got.refusals.join('; '));
});

test('#5089 the wallet frame\'s leftovers stay gone: no WALLET_PAIR_FILE (there is no pair.html), no WALLET_FRAME_FILE (callers name wallet.html)', async () => {
  const wf = await import('../src/wallet-frame.js');
  assert.equal('WALLET_PAIR_FILE' in wf, false); assert.equal('WALLET_FRAME_FILE' in wf, false);
});

// THE TICKET SIGNS ITS ISSUE TIME (spec ruling #5226 comment 15743, kanban #5247): a second ask for the same round key (a reload, another tab) names
// another time; the seats answer the ticket they hold, the frame asks again with it - and it is the same ticket for the funded-once ledger
test('#5247 a reload asks with a new issue time: the seats answer the held ticket, the frame takes it and refuses to fund it twice', async () => {
  const s = seats(), ledger = pocketLedger();
  const frame = (at) => walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: mainWallet(3_000_000n), identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify,
    committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now: () => at, ledger });
  const first = await ask(frame(NOW), 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32) });
  assert.equal(first.ok, true, first.why);
  assert.equal(first.ticket.issuedMs, String(NOW), 'the frame names the time it asks at');
  const again = await ask(frame(NOW + 30000), 'pocket.fund', { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32) });
  assert.equal(again.ok, false); assert.equal(again.why, TICKET_FUNDED, 'the held ticket is the funded one');
});
