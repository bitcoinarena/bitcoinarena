// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 s30-page-settle: the wallet frame's pocket and slash claims against ONE malicious seat of seven (real seat doors, pocket-door.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { claimPocketsAfterSlash } from '../src/pocket-claims.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketTicketFromJson, pocketTicketStands } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk, pocketTicketsOfClaim } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk), verify: (s, m, k) => schnorr.verify(s, m, k) };
const verify = curve.verify;
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), EVIL = SEATS[6];   // seat 0 hosts the page; seat 6 is the one hostile seat
const NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example', NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SEED = new Uint8Array(32).fill(9), idSk = identitySecretFor(SEED);
const identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = { roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (h) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, h)) }), consent: () => null };
const later = (ms) => new Promise((ok) => setTimeout(ok, ms));
const door = (s) => `https://door-${s.hex.slice(0, 8)}`;

/** Seven real seat doors; `evil(ticketAsk)` replaces the hostile seat's answer (sent at once, the honest ones after 20 ms). */
function seatRounds(evil = null) {
  const rounds = new Map(), bytes = encodeRoundContract(contract);
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === ridHex ? { contract: bytes } : null);
    rounds.set(door(s), { r, s });
  }
  const st = { evil };
  const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
  const fetcher = async (url, init) => {
    const { r, s } = rounds.get(String(url).replace(/\/pocket-ticket$/, '')), ask = JSON.parse(init.body);
    if (s === EVIL && st.evil) { const body = st.evil(ask); return { status: 200, json: async () => body }; }
    await later(20);
    const got = pocketTicketAsk(ask, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    return { status: got.status, json: async () => got.body };
  };
  return { rounds, fetcher, st, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: door(s) })) };
}
const mainWallet = ({ failFirst = false } = {}) => { let msat = 3_000_000n, n = 0; return { balanceMsat: async () => String(msat),
  sendEcash: async (m) => { if (failFirst && n++ === 0) throw new Error('federation busy'); msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); }, receiveEcash: async () => JSON.stringify({ state: 'Success' }) }; };
const frame = (s, { wallet = mainWallet(), now = () => NOW } = {}) => walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet, identity, verify, keys,
  committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now });
const fund = (f, id = 'x') => f.handle({ proto: WALLET_FRAME_PROTO, id, ask: 'pocket.fund', args: { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32), order: 0 } }, SEAT1);

const retry = async (evil) => {
  const s = seatRounds(null); let t = NOW;
  const f = frame(s, { wallet: mainWallet({ failFirst: true }), now: () => t });
  assert.match((await fund(f, 'a')).why, /could not pay the pocket/);   // the seats signed; the wallet failed once
  t = NOW + 1000; s.st.evil = evil;
  return fund(f, 'b');
};
test('a22 s30-2: one seat naming a made-up issue time for the held ticket does not stop an honest retry', async () => {
  const fair = await retry(null);
  assert.equal(fair.ok, true, `control: without the hostile seat the retry is funded: ${fair.why}`);
  const got = await retry((ask) => ({ ok: false, why: 'held', held: { ...ask.ticket, issuedMs: String(NOW + 5000) } }));
  assert.equal(got.ok, true, `the honest seats hold this round key's ticket and would sign it again, yet the retry is refused: ${got.why}`);
});
