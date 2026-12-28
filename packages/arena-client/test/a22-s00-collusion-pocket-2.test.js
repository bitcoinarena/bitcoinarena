// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 s00-collusion-pocket 3+4: a stolen pocket's claim on the slashed hoster's bond, made impossible (3) by the hoster page's own choice of the
// order number, (4) by one colluding seat's answer to GET /pocket-tickets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { claimPocketsAfterSlash } from '../src/pocket-claims.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketTicketFromJson, pocketTicketStands } from '../../arena-protocol/src/pocket.js';
import { slashClaimStands } from '../../arena-protocol/src/served-file.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk, pocketTicketsOfClaim } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk), verify: (s, m, k) => schnorr.verify(s, m, k) };
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), HOSTER = SEATS[0], NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example', SLASH = 'cd'.repeat(32);
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), SEED = new Uint8Array(32).fill(9), idSk = identitySecretFor(SEED), identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (h) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, h)) }),
};

/** The stolen pocket of `order`, then the login page's claim; `liar(json)` rewrites seat 2's answer. */
async function stolenThenClaimed({ order = 0, liar = null } = {}) {
  const bases = new Map(SEATS.map((s) => {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === toHex(rid) ? { contract: encodeRoundContract(contract) } : null);
    return [`https://door-${s.hex.slice(0, 8)}`, { r, s }];
  }));
  const answer = (status, body) => ({ status, json: async () => body });
  const slash = { id: SLASH, node: HOSTER.hex, offenceMs: NOW + 1000, markerMs: NOW + 2000 };
  const fetcher = async (url, init) => {
    const u = new URL(url), { r, s } = bases.get(u.origin), sign = (d) => schnorr.sign(d, s.sk);
    if (u.pathname === '/pocket-ticket') { const g = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => ({ ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: 5000n }] }), sign }); return answer(g.status, g.body); }
    if (u.pathname === '/served-file-proofs') return answer(200, { proofs: [{ node: HOSTER.hex, proof: SLASH, slashed: true }] });
    if (u.pathname === '/pocket-tickets') { const g = pocketTicketsOfClaim(u.searchParams.get('claim'), { round: r, sign }); return answer(g.status, liar && s === SEATS[1] ? liar(g.body) : g.body); }
    if (u.pathname === '/slash-claim') {   // server.js: read(req, 65536), servedFileTicket, slashClaimStands
      if (Buffer.byteLength(init.body) > 65536) return answer(400, null);
      const b = JSON.parse(init.body), t = pocketTicketFromJson(b.ticket);
      const st = pocketTicketStands(t, b.sigs, { seats: contract.nodes, need: 5, verify: curve.verify });
      if (!st.ok) return answer(409, { ok: false, why: st.why });
      const g = slashClaimStands({ claim: { ticket: { ...t, hoster: toHex(t.hoster), player: toHex(t.player) }, payTo: b.payTo, sig: b.sig, atMs: NOW + 3000 }, slash, verify: curve.verify });
      return answer(g.ok ? 201 : 409, { ok: g.ok, why: g.why });
    }
    throw new Error(`no door ${u.pathname}`);
  };
  const wallet = { sent: 0n, balanceMsat: async () => '3000000', sendEcash: async (m) => { wallet.sent += BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); }, receiveEcash: async () => JSON.stringify({ state: 'Success' }) };
  const f = walletFrameServer({ nodes: [{ node: HOSTER.hex, endpoint: SEAT1 }], parentOrigin: SEAT1, wallet, identity, verify: curve.verify, keys, fetcher, now: () => NOW,
    committeeOf: async () => ({ ok: true, seats: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) }) });
  const got = await f.handle({ proto: WALLET_FRAME_PROTO, id: 'x1', ask: 'pocket.fund', args: { contract: toHex(encodeRoundContract(contract)), needMsat: '120000', session: 'ab'.repeat(32), order } }, SEAT1);
  // the hoster page keeps the notes; the hoster is slashed; the login page claims by itself
  const c = await claimPocketsAfterSlash({ seed: SEED, curve, fetcher, seats: SEATS.map((s) => ({ base: `https://door-${s.hex.slice(0, 8)}`, pubkey: s.hex })) });
  return { got, sent: wallet.sent, claims: c.claims };
}

test('a22-3 control: a stolen pocket of order 0 is claimed back from the slashed hoster', async () => {
  const r = await stolenThenClaimed();
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(r.claims.map((c) => c.status), [201]);
});

test('a22-3 a pocket the frame funds is one the login page can claim back: the hoster page names order 256', async () => {
  const r = await stolenThenClaimed({ order: 256 });
  assert.ok(r.sent === 0n || r.claims.some((c) => c.status === 201), `the frame sent ${r.sent} msat for order 256 and the claim after the slash fails: ${r.claims.map((c) => c.why).join('; ')}`);
});

test('PLANTED RED, taken back in the next commit (kanban #7772)', () => { throw new Error('planted'); });
