// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r40-client-1: the hoster (the frame's parent node page) re-funds one round's pocket by marking it spent or returned without notes.
// funded only against a threshold of the round's seats (real seat doors here), for the hoster of the parent's origin; the whole balance shown;
// NWC only within a live pocket; messages only between the parent node it was handed and the trusted origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, walletFrameClient, askPocketTicket, pairingAnswer, trustedFile, WALLET_FRAME_PROTO, pocketLedger } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketClaimSecret, POCKET_HOST_FULL } from '../../arena-protocol/src/pocket.js';
import { playerSecretFor } from '../../arena-protocol/src/player-key.js';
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
  const doors = new Map(), rounds = [];
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats }, { pubkey: SEATS[1].pk, bondSats }] };
    rounds.push(r);
    doors.set(`https://door-${s.hex.slice(0, 8)}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }));
  }
  const fetcher = async (url, init) => {
    const base = String(url).replace(/\/pocket-ticket$/, '');
    if (down.some((d) => base.includes(d))) throw new Error('refused');
    await new Promise((res) => setImmediate(res));   // a seat answers over the network: other asks run meanwhile
    const got = doors.get(base)(JSON.parse(init.body));
    return { status: got.status, json: async () => got.body };
  };
  return { fetcher, rounds, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function mainWallet(msat) {
  const w = { msat: BigInt(msat), sent: [], received: [] };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { const a = BigInt(m); if (a > w.msat) throw new Error('insufficient funds'); w.msat -= a; const ecash = `notes:${a}:${w.sent.length}`; w.sent.push(ecash); return JSON.stringify({ ecash }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); w.received.push(e); return JSON.stringify({ state: 'Success' }); };
  return w;
}
const player = key(40);
const frameAt = (parentOrigin, { wallet = mainWallet(3_000_000n), s = seats(), committeeOf = null, nwc = null, playerMostMsat = null, ...more } = {}) => ({ wallet, s,
  f: walletFrameServer({ nodes: NODES, parentOrigin, wallet, identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify, nwc, playerMostMsat, ...more,
    committeeOf: committeeOf || (async () => ({ ok: true, seats: s.list })), fetcher: s.fetcher, now: () => NOW }) });
// THE FRAME-SIGNED ENTRY (kanban #4895, protocol 42): the frame makes the round's key itself; without `keys` the ticket names the identity
const SEED = new Uint8Array(32).fill(9);
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: schnorr.getPublicKey(sk), sign: (d) => schnorr.sign(d, sk) }; },
  claimKey: (hoster) => ({ pubkey: schnorr.getPublicKey(pocketClaimSecret(SEED, hoster)) }),
  consent: () => ({ identityPubkey: player.pk, identitySig: schnorr.sign(new Uint8Array(32).fill(1), player.sk) }),
};
const FUND = { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 };
// kanban #5086: each ask its own id (a repeated id gets the first answer)
let askSeq = 0;
const ask = (f, name, args = {}, origin = SEAT1) => f.handle({ proto: WALLET_FRAME_PROTO, id: `a${++askSeq}`, ask: name, args }, origin);


const notesOut = (w) => w.sent.reduce((a, e) => a + BigInt(String(e).split(':')[1]), 0n);

for (const [way, framed] of [['the identity\'s ticket', null], ['a frame-signed ticket', keys]]) test(`#1489 r40-client-1, #5152 a pocket the hoster marks spent is not funded a second time for the same round (${way})`, async () => {
  const { f, wallet, s } = frameAt(SEAT1, { keys: framed });
  const need = pocketCapMsat(contract);
  const handed = [];
  for (let i = 0; i < 5; i++) {
    const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) });
    if (got.ok) handed.push(got.ecash);
    await ask(f, 'pocket.spent', { round: ridHex, session: 'ab'.repeat(32) });   // the hoster says the pocket went into the lock - it kept the notes
  }
  assert.ok(notesOut(wallet) <= need,
    `one round, one hoster, one bond-backed ticket: the frame handed the hoster ${handed.length} pockets, ${notesOut(wallet)} msat of notes, for one entry of at most ${need} msat`);
  assert.equal(wallet.sent.length, 1);
  // what left the wallet is what the seats count against the hoster's bond (#5152)
  const counted = s.rounds[2].openPocketTickets(SEATS[0].pk, NOW).reduce((a, x) => a + x.amountMsat, 0n);
  assert.ok(notesOut(wallet) <= counted, `the frame sent ${notesOut(wallet)} msat to the node page; the seats count ${counted} msat against its bond`);
});

test('#1489 r40-client-1 a "return" that carries no notes does not free the round for another funding', async () => {
  const { f, wallet } = frameAt(SEAT1);
  const need = pocketCapMsat(contract);
  const first = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) });
  assert.equal(first.ok, true, first.why);
  const back = await ask(f, 'pocket.return', { round: ridHex, session: 'ab'.repeat(32) });   // nothing given back
  const second = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) });
  assert.ok(!(back.ok && second.ok) && notesOut(wallet) <= need,
    `a return with no notes said ${back.ok}, and the second funding said ${second.ok}: ${notesOut(wallet)} msat of notes handed out against one ticket of ${need} msat (main wallet now ${wallet.msat})`);
});

for (const [way, framed] of [['the identity\'s ticket', null], ['a frame-signed ticket', keys]]) test(`#1489 r40-client-1, #5152 pocket.fund asks for one round sent at once fund it once (${way})`, async () => {
  const { f, wallet } = frameAt(SEAT1, { keys: framed });
  const need = pocketCapMsat(contract);
  const got = await Promise.all([1, 2, 3].map(() => ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) })));
  assert.ok(notesOut(wallet) <= need,
    `three asks in one tick: ${got.filter((g) => g.ok).length} funded, ${notesOut(wallet)} msat of notes handed to the hoster for one pocket of ${need} msat`);
  assert.equal(wallet.sent.length, 1);
});

// STATE MACHINE AUDIT #5152 (protocol 42 candidate): THE WALLET FRAME FUNDS ONE TICKET MORE THAN ONCE.
//
// The frame's pocket of a round has the states funded -> spent | returned. pocket.fund refuses only while the round's pocket is 'funded';
// 'spent' is set by the node page's own word (pocket.spent, no proof), 'returned' by any notes handed back with the round named (receive).
// A fund asked again for the same round and order builds the SAME ticket (same round key, claim key, amount, expiry) - so the seats sign it
// again and count it once (INSERT OR IGNORE by id). A node page can therefore loop fund -> spent -> fund ... and take a pocket per loop while
// the seats hold one pocket against its bond: the bound "a bad node never takes more than its bond" fails, and the player's main wallet drains.
// Two fund asks that overlap (each await is an interleaving point) are also both funded.
test('#5152 fund -> 1 msat handed back naming the round -> fund again: the same ticket is not funded a second time', async () => {
  const { wallet, f } = frameAt(SEAT1, { keys });
  assert.equal((await ask(f, 'pocket.fund', FUND)).ok, true);
  assert.equal((await ask(f, 'receive', { ecash: 'notes:1', round: ridHex })).ok, true);
  const again = await ask(f, 'pocket.fund', FUND);
  const net = notesOut(wallet) - 1n;
  assert.equal(again.ok, false, `funded again: the node page holds ${net} msat on one ticket of 120000 msat`);
});

test('#5152 two tabs of one node (one frame partition, two frames, pockets kept in one storage) fund one round once', async () => {
  const s = seats(), wallet = mainWallet(3_000_000n);
  let stored = '[]';   // wallet-page.js keepPockets: the whole map of the frame that changed, written over the one key
  // wallet-page.js: the ticket ledger over the origin's localStorage, which both tabs share (#5152 F3 fix)
  const shared = new Map(), ls = { getItem: (k) => shared.get(k) ?? null, setItem: (k, v) => { shared.set(k, String(v)); } };
  const load = () => new Map(JSON.parse(stored).map((p) => [p.round, { ...p, amountMsat: BigInt(p.amountMsat), paidMsat: BigInt(p.paidMsat) }]));
  const keep = (m) => { stored = JSON.stringify([...m.values()].map((p) => ({ ...p, amountMsat: String(p.amountMsat), paidMsat: String(p.paidMsat) }))); };
  const frameOf = () => frameAt(SEAT1, { wallet, s, keys, pockets: load(), onPockets: keep, ledger: pocketLedger(ls) }).f;
  const tabA = frameOf(), tabB = frameOf();   // both open before either funds
  const a = await ask(tabA, 'pocket.fund', FUND);
  const b = await ask(tabB, 'pocket.fund', FUND);
  assert.equal(wallet.sent.length, 1, `tab A funded: ${a.ok}, tab B funded: ${b.ok} - ${notesOut(wallet)} msat on one ticket the seats count once`);
});

test('#5152 F3 the honest retry: the pocket came back whole (the very notes, taken as new) - the same ticket may be funded again, once', async () => {
  const { wallet, f } = frameAt(SEAT1, { keys });
  const a = await ask(f, 'pocket.fund', FUND);
  assert.equal(a.ok, true, a.why);
  assert.equal((await ask(f, 'pocket.return', { round: ridHex, ecash: a.ecash, session: FUND.session })).ok, true);
  const b = await ask(f, 'pocket.fund', FUND);
  assert.equal(b.ok, true, `the returned ticket is funded again: ${b.why}`);
  const c = await ask(f, 'pocket.fund', FUND);
  assert.equal(c.ok, false, 'but not a third time while the second is out');
  assert.equal(wallet.sent.length, 2);
});

test('#5152 F3 a main wallet that fails to send frees the ticket (no notes left the frame)', async () => {
  const { wallet, f } = frameAt(SEAT1, { keys });
  const send = wallet.sendEcash; let fail = true;
  wallet.sendEcash = async (m) => { if (fail) { fail = false; throw new Error('offline'); } return send(m); };
  assert.equal((await ask(f, 'pocket.fund', FUND)).ok, false);
  const b = await ask(f, 'pocket.fund', FUND);
  assert.equal(b.ok, true, b.why);
  assert.equal(wallet.sent.length, 1);
});
