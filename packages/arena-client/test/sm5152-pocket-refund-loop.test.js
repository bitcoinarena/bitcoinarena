// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): THE WALLET FRAME FUNDS ONE TICKET MORE THAN ONCE.
//
// The frame's pocket of a round has the states funded -> spent | returned. pocket.fund refuses only while the round's pocket is 'funded';
// 'spent' is set by the node page's own word (pocket.spent, no proof), 'returned' by any notes handed back with the round named (receive).
// A fund asked again for the same round and order builds the SAME ticket (same round key, claim key, amount, expiry) - so the seats sign it
// again and count it once (INSERT OR IGNORE by id). A node page can therefore loop fund -> spent -> fund ... and take a pocket per loop while
// the seats hold one pocket against its bond: the bound "a bad node never takes more than its bond" fails, and the player's main wallet drains.
// Two fund asks that overlap (each await is an interleaving point) are also both funded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO, pocketLedger } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk), verify: (s, m, k) => schnorr.verify(s, m, k) };
const verify = curve.verify;
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000;
const SEAT1 = 'https://seat1.testnet.example';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), hexContract = toHex(encodeRoundContract(contract));
const SEED = new Uint8Array(32).fill(9);
const idSk = identitySecretFor(SEED), identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (hoster) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, hoster)) }),
  consent: () => ({ identityPubkey: identity.pubkey, identitySig: curve.signSchnorr(new Uint8Array(32).fill(1), idSk) }),
};

function seatRounds() {
  const rounds = new Map(), bytes = encodeRoundContract(contract), id = toHex(rid);
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === id ? { contract: bytes } : null);
    rounds.set(`https://door-${s.hex.slice(0, 8)}`, { r, s });
  }
  const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
  const fetcher = async (url, init) => {
    const { r, s } = rounds.get(String(url).replace(/\/pocket-ticket$/, ''));
    await new Promise((res) => setImmediate(res));   // a seat answers over the network: other asks run meanwhile
    const got = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    return { status: got.status, json: async () => got.body };
  };
  return { rounds, fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function mainWallet(msat) {
  const w = { msat: BigInt(msat), sent: [] };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); w.sent.push(BigInt(m)); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); };
  return w;
}
const make = () => {
  const s = seatRounds(), wallet = mainWallet(3_000_000n);
  const f = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet, identity, verify, keys, committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now: () => NOW });
  return { s, wallet, f };
};
// kanban #5086 (ruling 16351): each ask its own id, and an ask that moves a pocket names the pocket's session key
let askSeq = 0;
const MOVES = new Set(['pay', 'pocket.return', 'pocket.spent']);
const ask = (f, name, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: `q${++askSeq}`, ask: name, args: MOVES.has(name) && !args.session ? { ...args, session: 'ab'.repeat(32) } : args }, SEAT1);
const FUND = { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 };

test('#5152 fund -> spent (the node page\'s word) -> fund again: one ticket, counted once by the seats, is not funded twice', async () => {
  const { s, wallet, f } = make();
  for (let i = 0; i < 5; i++) {
    const got = await ask(f, 'pocket.fund', FUND);
    if (!got.ok) break;
    await ask(f, 'pocket.spent', { round: toHex(rid) });
  }
  const { r } = s.rounds.get(s.list[2].endpoint);
  const counted = r.openPocketTickets(SEATS[0].pk, NOW).reduce((a, x) => a + x.amountMsat, 0n);
  const paid = wallet.sent.reduce((a, x) => a + x, 0n);
  assert.ok(paid <= counted, `the frame sent ${paid} msat to the node page in ${wallet.sent.length} pockets; the seats count ${counted} msat against its bond`);
});

test('#5152 fund -> 1 msat handed back naming the round -> fund again: the same ticket is not funded a second time', async () => {
  const { wallet, f } = make();
  assert.equal((await ask(f, 'pocket.fund', FUND)).ok, true);
  assert.equal((await ask(f, 'receive', { ecash: 'notes:1', round: toHex(rid) })).ok, true);
  const again = await ask(f, 'pocket.fund', FUND);
  const net = wallet.sent.reduce((a, x) => a + x, 0n) - 1n;
  assert.equal(again.ok, false, `funded again: the node page holds ${net} msat on one ticket of 120000 msat`);
});

test('#5152 two overlapping fund asks of one round fund one pocket', async () => {
  const { wallet, f } = make();
  const [a, b] = await Promise.all([ask(f, 'pocket.fund', FUND), ask(f, 'pocket.fund', FUND)]);
  assert.equal(wallet.sent.length, 1, `both asks sent notes (${a.ok}, ${b.ok}): ${wallet.sent.join(' + ')} msat for one ticket`);
});

test('#5152 two tabs of one node (one frame partition, two frames, pockets kept in one storage) fund one round once', async () => {
  const s = seatRounds(), wallet = mainWallet(3_000_000n);
  let stored = '[]';   // wallet-page.js keepPockets: the whole map of the frame that changed, written over the one key
  // wallet-page.js: the ticket ledger over the origin's localStorage, which both tabs share (#5152 F3 fix)
  const shared = new Map(), ls = { getItem: (k) => shared.get(k) ?? null, setItem: (k, v) => { shared.set(k, String(v)); } };
  const load = () => new Map(JSON.parse(stored).map((p) => [p.round, { ...p, amountMsat: BigInt(p.amountMsat), paidMsat: BigInt(p.paidMsat) }]));
  const keep = (m) => { stored = JSON.stringify([...m.values()].map((p) => ({ ...p, amountMsat: String(p.amountMsat), paidMsat: String(p.paidMsat) }))); };
  const frameOf = () => walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet, identity, verify, keys, pockets: load(), onPockets: keep, ledger: pocketLedger(ls),
    committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now: () => NOW });
  const tabA = frameOf(), tabB = frameOf();   // both open before either funds
  const a = await ask(tabA, 'pocket.fund', FUND);
  const b = await ask(tabB, 'pocket.fund', FUND);
  assert.equal(wallet.sent.length, 1, `tab A funded: ${a.ok}, tab B funded: ${b.ok} - ${wallet.sent.join(' + ')} msat on one ticket the seats count once`);
});

test('#5152 F3 the honest retry: the pocket came back whole (the very notes, taken as new) - the same ticket may be funded again, once', async () => {
  const { wallet, f } = make();
  const a = await ask(f, 'pocket.fund', FUND);
  assert.equal(a.ok, true, a.why);
  assert.equal((await ask(f, 'pocket.return', { round: toHex(rid), ecash: a.ecash })).ok, true);
  const b = await ask(f, 'pocket.fund', FUND);
  assert.equal(b.ok, true, `the returned ticket is funded again: ${b.why}`);
  const c = await ask(f, 'pocket.fund', FUND);
  assert.equal(c.ok, false, 'but not a third time while the second is out');
  assert.equal(wallet.sent.length, 2);
});

test('#5152 F3 a main wallet that fails to send frees the ticket (no notes left the frame)', async () => {
  const { wallet, f } = make();
  const send = wallet.sendEcash; let fail = true;
  wallet.sendEcash = async (m) => { if (fail) { fail = false; throw new Error('offline'); } return send(m); };
  assert.equal((await ask(f, 'pocket.fund', FUND)).ok, false);
  const b = await ask(f, 'pocket.fund', FUND);
  assert.equal(b.ok, true, b.why);
  assert.equal(wallet.sent.length, 1);
});
