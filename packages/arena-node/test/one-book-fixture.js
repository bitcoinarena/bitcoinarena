// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE SEAT'S ORDER BOOK OVER ITS OWN STORE (kanban #7821): what one book refuses it decides on its own rows, so no other seat, server or clock stands here.
// `certify` stores a batch as the book stores one whose certificate it took; `sign` one it signed and no certificate decided yet.
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { OrderBook } from '../src/order-batch.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { bookBatchId, cancelId, sellId, YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor, b32 } from './window-fixture.js';
import { testAttestedGame } from './plugins/sign.js';

export const CLOSE = 1788200400000;
const STAKE = 10_000n;

export function oneBook() {
  const game = testAttestedGame({ name: 'btc-updown-15m-one-book', outcomes: [...UP_DOWN_OUTCOMES] }).registration;
  const clock = { ms: CLOSE - 600000 };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [game] });
  const keyed = [round.identity.secret, ...[2, 3, 4, 5, 6, 7].map(b32)].map((secret) => ({ secret, pubkey: schnorr.getPublicKey(secret) }))
    .sort((x, y) => Buffer.compare(x.pubkey, y.pubkey));   // a contract names its nodes in key order
  const secrets = keyed.map((x) => x.secret), nodes = keyed.map((x) => x.pubkey);
  const contract = { ...contractFor(nodes), gameId: game.gameId, simCoreHash: b32(0), configHash: b32(0), stakeMsat: STAKE,
    committeeTimeMs: BigInt(CLOSE - 900000), entryCloseMs: BigInt(CLOSE), startTimeMs: BigInt(CLOSE) };
  const rid = roundId(contract), db = round.db;
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), clock.ms);
  const book = new OrderBook(round, { plugins: round.plugins, now: () => clock.ms });

  /** The batch whose cutoff comes next on the seat's clock. */
  const kNow = () => Math.floor(clock.ms / book.intervalMs);

  let made = 0;
  /** An order of a fresh player whose stake lock this seat verifies now: the book itself notes it, and since when it is tradable. */
  const order = (outcome, cents) => {
    const n = ++made, session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: b32(0xc0 + n), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(0x61), stakeMsat: STAKE, feeMsat: 0n,
      donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x62), stakePoint: Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x65))]), feePreimage: b32(0x63),
      stakeLockOutpoint: { txid: b32(0x10 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x20 + n), outIdx: 0n }, claimKeyAttestationRef: b32(0x64),
      pick: outcome, limitPrice: cents * 1000, orderExpiryMs: 0n };
    const eid = entryId(entry);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(entry), clock.ms);
    round.putStakeLock({ entryId: eid, roundId: rid, outpoint: entry.stakeLockOutpoint, fields: {}, contractId: toHex(b32(0x30 + n)) });
    book.noteTradable(rid);
    return { eid, id: toHex(eid), session };
  };
  const sell = (E, { sharesMsat, cents, nonce, outcome = YES }) => {
    const s = { roundId: rid, entryId: E.eid, outcome, price: BigInt(cents) * 1000n, sharesMsat: BigInt(sharesMsat), nonce: BigInt(nonce) };
    return { entry: E.id, outcome, price: String(s.price), sharesMsat: String(s.sharesMsat), nonce: String(s.nonce), signature: toHex(ed25519.sign(sellId(s), E.session)) };
  };
  const cancel = (E) => ({ entry: E.id, signature: toHex(ed25519.sign(cancelId({ roundId: rid, entryId: E.eid }), E.session)) });

  /** Batch k as its leader seat signs it: { record, id, events } - what a leader can post to this seat, whatever the set holds. */
  const led = (k, { orders = [], cancels = [], sells = [] }) => {
    const events = [...cancels.map((c) => toHex(cancelId({ roundId: rid, entryId: fromHex(c.entry) }))),
      ...sells.map((s) => toHex(sellId({ roundId: rid, entryId: fromHex(s.entry), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })))];
    const record = { k: String(k), orders: orders.map((o) => o.id).sort(), cancels, sells, leader: toHex(book.leaderOf(contract, k)) };
    const id = bookBatchId({ roundId: rid, k: BigInt(k), orderIds: [...record.orders, ...events] });
    record.leaderSig = toHex(schnorr.sign(id, secrets[k % nodes.length]));
    return { record, id, events };
  };
  const put = (k, certificate, set) => {
    const { record, id, events } = led(k, set);
    db.prepare('INSERT INTO market_batches (round_id, k, batch_id, record, own_sig, certificate, stored_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(rid, k, toHex(id), JSON.stringify(record), 'cc'.repeat(64), certificate, clock.ms);
    for (const o of record.orders) db.prepare('UPDATE market_orders SET batch = ? WHERE order_id = ?').run(k, o);
    for (const e of events) db.prepare('UPDATE market_book_events SET batch = ? WHERE event_id = ?').run(k, e);
  };
  /** The certificate five seats signed over a batch, as a seat is handed it. */
  const certificateOf = ({ record, id }) => ({ record, sigs: secrets.slice(0, 5).map((x, i) => ({ seat: toHex(nodes[i]), signature: toHex(schnorr.sign(id, x)) })) });
  return { rid, round, book, clock, kNow, order, sell, cancel, led, certificateOf, certify: (k, events) => put(k, '[]', events), sign: (k, events) => put(k, null, events),
    ask: (kind, body) => book.ask(rid, kind, body), sharesOf: (E) => book.ledger(rid).positions.get(E.id).shares };
}
