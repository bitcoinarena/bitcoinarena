// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// "SPENT" IS A REPORT ONLY (spec ruling on #5086, 2026-12-18, follow-up to the frame rules): the node page's word must never lower what the
// player can claim. The wallet frame marks a pocket spent into the round only when the round's seats - asked by the frame itself, never the
// node page - name the player's lock under the pocket's round key; a late "spent" with no lock behind it changes nothing, and the ticket's
// slash claim (#4894/#5226) stays open. After the scope's expiry: pay is refused, return is still taken (the notes land in the main wallet),
// spent is still a report. Real seat doors for the ticket, BIP-340.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, pocketLedger, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { bech32Decode, bech32Encode } from '../../arena-protocol/src/bech32.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000, CLOSE = NOW + 600000;
const SEAT1 = 'https://seat1.testnet.example';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(CLOSE) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SESSION = 'ab'.repeat(32), MOST = 120_000n;
const player = key(40);
const REFUND = toHex(refundKeyOf(player.pk));   // no `keys`: the ticket and the lock name the identity key (an older page's frame)
const BASE = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';
const invoice = (msat) => bech32Encode(`lntb${msat / 100n}n`, bech32Decode(BASE, { limit: Infinity }).words);

// the seats: each answers POST /pocket-ticket at its real door, and GET /stake-lock with the locks it verified (`locksAt` seat hex -> list)
function seats(locksAt = new Map()) {
  const doors = new Map(), lockReads = [];
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
    doors.set(`https://door-${s.hex.slice(0, 8)}`, { seat: s.hex, ask: (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }) });
  }
  const fetcher = async (url, init) => {
    const u = new URL(String(url)), d = doors.get(u.origin);
    if (u.pathname === '/pocket-ticket') { const got = d.ask(JSON.parse(init.body)); return { status: got.status, ok: got.status === 200, json: async () => got.body }; }
    if (u.pathname === '/stake-lock') {
      lockReads.push(d.seat);
      const list = (locksAt.get(d.seat) || []).filter((l) => u.searchParams.get('round') === ridHex && l.fields.refundPk === u.searchParams.get('refund'));
      return { status: 200, ok: true, json: async () => list, text: async () => JSON.stringify(list) };
    }
    return { status: 404, ok: false, json: async () => null };
  };
  return { fetcher, lockReads, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
const lockOf = (refundPk) => ({ entryId: 'ee'.repeat(32), outpoint: `${'aa'.repeat(32)}:0`,
  fields: { paymentImage: { kind: 'point', bytes: '02'.padEnd(66, '1') }, amountMsat: '100000', claimPk: '02'.padEnd(66, '2'), refundPk, expiration: 900 } });
const mainWallet = () => { const w = { msat: 3_000_000n }; w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); }; return w; };
const storage = () => { const mem = new Map(); return { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) }; };
async function funded({ locksAt } = {}) {
  const s = seats(locksAt), clock = { t: NOW }, wallet = mainWallet(), paid = [], ledger = pocketLedger(storage(), { now: () => clock.t });
  const f = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet, verify, fetcher: s.fetcher, now: () => clock.t, ledger,
    identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, committeeOf: async () => ({ ok: true, seats: s.list }),
    nwc: { pay: async (b) => { paid.push(b); return 'preimage'; } } });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(MOST), session: SESSION });
  assert.equal(got.ok, true, got.why);
  return { f, s, clock, wallet, paid, ledger, got };
}
let seq = 0;
const ask = (f, name, args) => f.handle({ proto: WALLET_FRAME_PROTO, id: `s${++seq}`, ask: name, args }, SEAT1);
const spent = (f) => ask(f, 'pocket.spent', { round: ridHex, session: SESSION });
const claimable = (fr) => { const p = fr.f.pockets.get(ridHex); return p.state === 'funded' && !!p.ticket && fr.ledger.get(p.ticketId).state === 'funded'; };

test('#5086 a "spent" with no lock the seats verified leaves the pocket open and its ticket claimable', async () => {
  const fr = await funded();
  const r = await spent(fr.f);
  assert.equal(r.ok, false, 'the node page\'s word alone marks nothing spent');
  assert.match(r.why, /lock/);
  assert.equal(fr.f.pockets.get(ridHex).state, 'funded');
  assert.ok(claimable(fr), 'the ticket stays claimable (#4894/#5226)');
  assert.ok(fr.s.lockReads.length > 0, 'the frame asked the round\'s seats itself');
  assert.ok(!fr.s.lockReads.includes(SEATS[0].hex), 'never the hoster\'s own word');
  const b = await ask(fr.f, 'balance', {});
  assert.equal(b.pocketMsat, String(MOST), 'still shown in play');
});

test('#5086 a lock named by fewer than the round\'s threshold of seats (or only by the hoster) is not enough', async () => {
  const mine = [lockOf(REFUND)];
  const few = new Map([[SEATS[0].hex, mine], [SEATS[1].hex, mine], [SEATS[2].hex, mine]]);   // the hoster + 2 others: below 5 of 7
  const fr = await funded({ locksAt: few });
  assert.equal((await spent(fr.f)).ok, false);
  assert.ok(claimable(fr));
  const other = new Map(SEATS.map((s) => [s.hex, [lockOf(toHex(refundKeyOf(key(41).pk)))]]));   // every seat names another player's lock
  const fo = await funded({ locksAt: other });
  assert.equal((await spent(fo.f)).ok, false);
  assert.ok(claimable(fo));
});

test('#5086 with the player\'s lock verified by a threshold of the round\'s seats, the pocket is marked spent', async () => {
  const all = new Map(SEATS.slice(1, 6).map((s) => [s.hex, [lockOf(REFUND)]]));   // 5 seats other than the hoster
  const fr = await funded({ locksAt: all });
  const r = await spent(fr.f);
  assert.equal(r.ok, true, r.why);
  assert.equal(fr.f.pockets.get(ridHex).state, 'spent');
  assert.equal(r.balance.pocketMsat, '0', 'no longer shown in play');
});

test('#5086 after the scope\'s expiry: pay refused, return taken into the main wallet, spent still only on a verified lock', async () => {
  const fr = await funded();
  fr.clock.t = CLOSE + 1;
  const p = await ask(fr.f, 'pay', { round: ridHex, bolt11: invoice(1000n), session: SESSION });
  assert.equal(p.ok, false); assert.equal(fr.paid.length, 0);
  assert.equal((await spent(fr.f)).ok, false, 'a late "spent" with no lock changes nothing');
  assert.ok(claimable(fr));
  const before = fr.wallet.msat;
  const back = await ask(fr.f, 'pocket.return', { round: ridHex, ecash: fr.got.ecash, session: SESSION });
  assert.equal(back.ok, true, back.why);
  assert.equal(fr.wallet.msat, before + MOST, 'the notes are in the main wallet');
  assert.equal(fr.f.pockets.get(ridHex).state, 'returned');

  const all = new Map(SEATS.slice(1, 6).map((s) => [s.hex, [lockOf(REFUND)]]));
  const late = await funded({ locksAt: all });
  late.clock.t = CLOSE + 1;
  assert.equal((await spent(late.f)).ok, true, 'a late report with the lock verified is taken');
  assert.equal(late.f.pockets.get(ridHex).state, 'spent');
});
