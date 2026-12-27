// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 s00-pat-pocket 1 (P4/P2): ONE SEAT'S JUNK SIGNATURE STOPS EVERY POCKET. askPocketTicket counts a signature it never verified towards the
// threshold and stops listening at `need`; pocketTicketStands then drops the junk one and is one short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketTicketFromJson, pocketTicketId } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), HOSTER = SEATS[0], BAD = SEATS[1], SLOW = SEATS[6], player = key(40);
const NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example';
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const ridHex = toHex(roundId(contract)), hexContract = toHex(encodeRoundContract(contract));
const baseOf = (s) => `https://door-${s.hex.slice(0, 8)}`;

async function fund(badAnswer) {
  const doors = new Map(SEATS.map((s) => {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: 5000n }] };
    return [baseOf(s), (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) })];
  }));
  const fetcher = async (url, init) => {
    const base = String(url).replace(/\/pocket-ticket$/, ''), o = JSON.parse(init.body);
    if (base === baseOf(BAD)) return badAnswer(o);
    if (base === baseOf(SLOW)) await new Promise((r) => setTimeout(r, 60));   // the last honest seat is a little slower than the others
    const got = doors.get(base)(o);
    return { status: got.status, json: async () => got.body };
  };
  let msat = 3_000_000n;
  const wallet = { balanceMsat: async () => String(msat), sendEcash: async (m) => { msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); }, receiveEcash: async () => JSON.stringify({ state: 'Success' }) };
  const f = walletFrameServer({ nodes: [{ node: HOSTER.hex, endpoint: SEAT1 }], parentOrigin: SEAT1, wallet, identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify,
    committeeOf: async () => ({ ok: true, seats: SEATS.map((s) => ({ pubkey: s.hex, endpoint: baseOf(s) })) }), fetcher, now: () => NOW });
  return f.handle({ proto: WALLET_FRAME_PROTO, id: 'a1', ask: 'pocket.fund', args: { contract: hexContract, needMsat: '120000', session: 'ab'.repeat(32) } }, SEAT1);
}

test('a22 control: with that seat silent, the five honest seats fund the pocket', async () => {
  const got = await fund(async () => { throw new Error('refused'); });
  assert.equal(got.ok, true, got.why);
});

test('a22 one seat answering a junk signature at once does not stop a pocket five honest seats sign', async () => {
  const got = await fund(async (o) => ({ status: 200, json: async () => ({ ok: true, seat: BAD.hex, id: toHex(pocketTicketId(pocketTicketFromJson(o.ticket))), sig: '00'.repeat(64) }) }));
  assert.equal(got.ok, true, `five honest seats signed, one junk signature refused the paid entry: ${got.why}`);
});
