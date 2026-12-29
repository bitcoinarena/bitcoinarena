// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE AND THE SEATS' DOOR TOGETHER (kanban #6149, #7234): what this page's wallet frame, lobby and client send for an entry a pocket pays for is what the seats' own door takes, and
// without the player's signature it does not. The door is in the seat code since #6149; in a tree whose seats have none yet this says so by a skip, which is no pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { walletFrameServer, WALLET_FRAME_PROTO, loadPockets, savePockets, pocketLedger } from '../src/wallet-frame.js';
import { pocketEntries } from '../src/pocket-lobby.js';
import { entryProofHeadersFor } from '../src/client.js';
import { encodeRoundContract, encodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketCapMsat } from '../../arena-protocol/src/pocket.js';
import { ENTRY_PROOF_HEADER, entryProofFromHeader } from '../../arena-protocol/src/entry-proof.js';
import { openStore, OPEN } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const DOOR = typeof Round.prototype.pocketLockRefusal === 'function';
const pointX = (sk) => schnorr.getPublicKey(sk), verify = (s, m, k) => schnorr.verify(s, m, k), b32 = (n) => new Uint8Array(32).fill(n);
const key = (n) => ({ sk: b32(n), pk: pointX(b32(n)), hex: toHex(pointX(b32(n))) }), SEATS = [1, 2, 3, 4, 5, 6, 7].map(key), NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example', SEED = b32(9), SESSION = 'ab'.repeat(32), RUN = b32(21);
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) }, bytes = encodeRoundContract(contract), rid = roundId(contract), ridHex = toHex(rid);
const idSk = identitySecretFor(SEED), identity = { pubkey: pointX(idSk), sign: (d) => schnorr.sign(d, idSk) }, ROUND_KEY = pointX(playerSecretFor(SEED, rid, 0));
const keys = { roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: pointX(sk), sign: (d) => schnorr.sign(d, sk) }; }, claimKey: (h) => ({ pubkey: pointX(pocketClaimSecret(SEED, h)) }), consent: () => null };
const store = (m = new Map()) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } });

test('the seats take the entry this page sends for a pocket, at every door that knows the ticket; without the player\'s signature they refuse it; the same one again is taken again', { skip: DOOR ? false : 'the seats of this tree have no such door yet' }, async () => {
  const doors = SEATS.map((s) => { const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk }); r.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)').run(rid, bytes, OPEN, NOW); return r; });
  const fetcher = async (url, init) => { const i = Number(/s(\d)\.example/.exec(url)[1]), got = pocketTicketAsk(JSON.parse(init.body), { round: doors[i], censusFor: () => ({ ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] }), sign: (d) => schnorr.sign(d, SEATS[i].sk) }); return { status: got.status, json: async () => got.body }; };
  const local = store(), pockets = loadPockets(local, NOW), frame = walletFrameServer({ pockets, persist: () => savePockets(local, pockets), ledger: pocketLedger(local), nodes: [{ node: SEATS[0].hex, endpoint: SEAT1 }], parentOrigin: SEAT1, identity, verify, keys, fetcher, now: () => NOW,
    wallet: { balanceMsat: async () => '3000000', sendEcash: async (m) => JSON.stringify({ ecash: `notes:${m}` }), receiveEcash: async () => '{"state":"Success"}' }, committeeOf: async () => ({ ok: true, seats: SEATS.map((s, i) => ({ pubkey: s.hex, endpoint: `https://s${i}.example` })) }) });
  const ask = (name, args) => frame.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1), hex = toHex(bytes);
  const got = await ask('pocket.fund', { contract: hex, needMsat: String(pocketCapMsat(contract)), session: SESSION, order: 0 }); assert.equal(got.ok, true, got.why);
  const entries = pocketEntries({ pocket: () => ({ entrySig: (round, order, entry) => ask('pocket.entry', { round, order, session: SESSION, ...(entry !== undefined && { entry }) }) }), framed: () => ({ [`${ridHex}:0`]: { contractHex: hex, order: 0, funded: true } }), session: store(), sleep: async () => {} });
  const entry = { roundId: rid, playerPubkey: ROUND_KEY, sessionPubkey: ed25519.getPublicKey(RUN), stakeMsat: contract.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, stakeCommitment: b32(5), vssSharesRef: b32(6), worldSecret: b32(1), stakePoint: Uint8Array.from([2, ...key(33).pk]), feePreimage: b32(0),
    stakeLockOutpoint: { txid: b32(8), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), federationId: contract.federationId }, id = entryId(entry), sent = encodeEntryContract(entry), sign = async (d) => ed25519.sign(d, RUN);
  assert.equal(await entries.refusal(ridHex, 0), null, 'the lock may be made');
  const hand = (r, headers) => { try { r.importEntry(sent, toHex(id), { proof: entryProofFromHeader(headers[ENTRY_PROOF_HEADER]) }); return 'taken'; } catch (e) { return e.message; } };
  const bare = await entryProofHeadersFor(id, sign), full = await entryProofHeadersFor(id, sign, async (m, eid, b) => fromHex(await entries.sign(ridHex, 0, b, { choice: 'run' })), sent);
  const knows = doors.slice(1);   // the hoster signs no ticket for itself
  for (const r of knows) { assert.match(hand(r, bare), /did not sign this entry/); assert.equal(hand(r, full), 'taken'); assert.equal(r.entrySignedByPlayer(id, ROUND_KEY), true); assert.equal(r.pocketLockRefusal(id, entry, contract), null, 'and its lock is taken'); }
  assert.equal(hand(doors[0], full), 'taken');
  const again = await entryProofHeadersFor(id, sign, async (m, eid, b) => fromHex(await entries.sign(ridHex, 0, b, { choice: 'run' })), sent); assert.equal(hand(knows[0], again), 'taken');
});
