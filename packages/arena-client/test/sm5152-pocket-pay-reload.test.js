// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): A RELOADED WALLET FRAME FORGETS A PAYMENT IT HAD SENT, AND PAYS AGAIN.
//
// The frame pays a node page's invoice through NWC only within a live pocket's ticket (paidMsat + invoice <= amountMsat). paidMsat is raised in
// memory before nwc.pay and written to storage (onPockets) only after the wallet answered. The node page owns the iframe element: it can
// remove and re-add it while the NWC request is out (an external effect without its record). The new frame reads the pockets from storage,
// paidMsat 0, and pays the same amount again - as often as the page reloads it: the bound "only within a live pocket's amount" fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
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
// a stake as large as BOLT 11's own testnet vector (2 mBTC = 2,000,000,000 msat), so the vector is one pocket's whole amount
const STAKE = 2_000_000_000n;
const INVOICE = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: STAKE, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SEED = new Uint8Array(32).fill(9);
const idSk = identitySecretFor(SEED), identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (hoster) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, hoster)) }),
  consent: () => ({ identityPubkey: identity.pubkey, identitySig: curve.signSchnorr(new Uint8Array(32).fill(1), idSk) }),
};
const bytes = encodeRoundContract(contract);
const doors = new Map(SEATS.map((s) => {
  const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
  r.get = (x) => (toHex(x) === ridHex ? { contract: bytes } : null);
  return [`https://door-${s.hex.slice(0, 8)}`, { r, s }];
}));
const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5_000_000n }] };
const fetcher = async (url, init) => {
  const { r, s } = doors.get(String(url).replace(/\/pocket-ticket$/, ''));
  const got = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
  return { status: got.status, json: async () => got.body };
};
const list = SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` }));
const wallet = { msat: 10_000_000_000n };
wallet.balanceMsat = async () => String(wallet.msat);
wallet.sendEcash = async (m) => { wallet.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
wallet.receiveEcash = async () => JSON.stringify({ state: 'Success' });
const ask = (f, name, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1);

test('#5152 a frame reloaded while an NWC payment is out does not pay the same pocket\'s amount again', async () => {
  let stored = '[]';
  const load = () => new Map(JSON.parse(stored).map((p) => [p.round, { ...p, amountMsat: BigInt(p.amountMsat), paidMsat: BigInt(p.paidMsat) }]));
  const keep = (m) => { stored = JSON.stringify([...m.values()].map((p) => ({ ...p, amountMsat: String(p.amountMsat), paidMsat: String(p.paidMsat) }))); };
  const sentToWallet = [];
  // the NWC request goes out at once; its answer never reaches this frame (the node page took the iframe away meanwhile)
  const nwc = { pay: (bolt11) => { sentToWallet.push(bolt11); return new Promise(() => {}); } };
  const frameOf = () => walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet, identity, verify, keys, nwc, pockets: load(), onPockets: keep,
    committeeOf: async () => ({ ok: true, seats: list }), fetcher, now: () => NOW });
  const first = frameOf();
  const funded = await ask(first, 'pocket.fund', { contract: hexContract, needMsat: String(STAKE), session: 'ab'.repeat(32), order: 0 });
  assert.equal(funded.ok, true, funded.why);
  ask(first, 'pay', { round: ridHex, bolt11: INVOICE, session: 'ab'.repeat(32) });   // not awaited: it never answers
  await new Promise((res) => setImmediate(res));
  assert.equal(sentToWallet.length, 1, 'the first payment went out');
  const second = frameOf();   // the iframe re-added: a new frame from what was kept
  const again = ask(second, 'pay', { round: ridHex, bolt11: INVOICE, session: 'ab'.repeat(32) });
  const answered = await Promise.race([again, new Promise((res) => setTimeout(() => res(null), 200))]);
  assert.equal(sentToWallet.length, 1, `the reloaded frame sent the same ${STAKE} msat again (${answered ? answered.why : 'payment out'}): ${sentToWallet.length} payments on one pocket`);
});
