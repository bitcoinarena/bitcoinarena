// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r40-client-1: the hoster (the frame's parent node page) re-funds one round's pocket by marking it spent or returned without notes.
// funded only against a threshold of the round's seats (real seat doors here), for the hoster of the parent's origin; the whole balance shown;
// NWC only within a live pocket; messages only between the parent node it was handed and the trusted origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, walletFrameClient, askPocketTicket, pairingAnswer, trustedFile, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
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


const notesOut = (w) => w.sent.reduce((a, e) => a + BigInt(String(e).split(':')[1]), 0n);

test('#1489 r40-client-1 a pocket the hoster marks spent is not funded a second time for the same round', async () => {
  const { f, wallet } = frameAt(SEAT1);
  const need = pocketCapMsat(contract);
  const handed = [];
  for (let i = 0; i < 5; i++) {
    const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) });
    if (got.ok) handed.push(got.ecash);
    await ask(f, 'pocket.spent', { round: ridHex, session: 'ab'.repeat(32) });   // the hoster says the pocket went into the lock - it kept the notes
  }
  assert.ok(notesOut(wallet) <= need,
    `one round, one hoster, one bond-backed ticket: the frame handed the hoster ${handed.length} pockets, ${notesOut(wallet)} msat of notes, for one entry of at most ${need} msat`);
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

test('#1489 r40-client-1 two pocket.fund asks for one round sent at once fund it once', async () => {
  const { f, wallet } = frameAt(SEAT1);
  const need = pocketCapMsat(contract);
  const got = await Promise.all([1, 2, 3].map(() => ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(need), session: 'ab'.repeat(32) })));
  assert.ok(notesOut(wallet) <= need,
    `three asks in one tick: ${got.filter((g) => g.ok).length} funded, ${notesOut(wallet)} msat of notes handed to the hoster for one pocket of ${need} msat`);
});
