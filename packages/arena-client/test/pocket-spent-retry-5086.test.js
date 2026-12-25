// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5086 (spec 16364): the frame marks a pocket spent only once a threshold of the round's seats name the player's lock, and right after
// the lock is made they have not verified it yet - one "spent" then is refused and the pocket stayed shown in play for good. The lobby now
// asks again (a refusal = "not yet") with a growing pause until the seats have verified the lock, bounded: it stops when the frame takes it,
// when the pocket is no longer funded (returned), when the frame holds no pocket of that round, or when the round has ended.
// The real frame (walletFrameServer) and real seat doors, as in pocket-spent-lock-5086.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, pocketLedger, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { pocketLobby, sessionKeyOf, SPENT_FIRST_WAIT_MS, SPENT_MOST_WAIT_MS } from '../src/pocket-lobby.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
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
const MOST = 120_000n, SEED = 'cd'.repeat(32);
const player = key(40);
const REFUND = toHex(refundKeyOf(player.pk));
const curve = { pointX: (sk) => schnorr.getPublicKey(sk) };
const SESSION = sessionKeyOf(SEED, curve);   // the tab's session key, as the lobby names it

function seats(locksAt) {
  const doors = new Map();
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
      const list = (locksAt.get(d.seat) || []).filter((l) => u.searchParams.get('round') === ridHex && l.fields.refundPk === u.searchParams.get('refund'));
      return { status: 200, ok: true, json: async () => list, text: async () => JSON.stringify(list) };
    }
    return { status: 404, ok: false, json: async () => null };
  };
  return { fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
const lockOf = (refundPk) => ({ entryId: 'ee'.repeat(32), outpoint: `${'aa'.repeat(32)}:0`,
  fields: { paymentImage: { kind: 'point', bytes: '02'.padEnd(66, '1') }, amountMsat: '100000', claimPk: '02'.padEnd(66, '2'), refundPk, expiration: 900 } });
const mainWallet = () => { const w = { msat: 3_000_000n }; w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); }; return w; };
const storage = () => { const mem = new Map(); return { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) }; };
let seq = 0;
const ask = (f, name, args) => f.handle({ proto: WALLET_FRAME_PROTO, id: `s${++seq}`, ask: name, args }, SEAT1);

async function scene() {
  const locksAt = new Map(), s = seats(locksAt), clock = { t: NOW };
  const f = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: mainWallet(), verify, fetcher: s.fetcher, now: () => clock.t, ledger: pocketLedger(storage(), { now: () => clock.t }),
    identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, committeeOf: async () => ({ ok: true, seats: s.list }), nwc: { pay: async () => 'preimage' } });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(MOST), session: SESSION });
  assert.equal(got.ok, true, got.why);
  const asks = [];
  // the lobby's client: each ask goes to the frame (the scene's session key stands for the tab's)
  const client = { spent: (round) => { asks.push(clock.t); return ask(f, 'pocket.spent', { round, session: SESSION }); } };
  const lobby = pocketLobby({ client, sessionSeedHex: SEED, curve, verify, now: () => clock.t });
  const verified = () => { for (const st of SEATS.slice(1, 6)) locksAt.set(st.hex, [lockOf(REFUND)]); };
  return { f, clock, asks, lobby, verified, got };
}

test('#5086 the lobby asks "spent" again until the round\'s seats have verified the lock, with a growing pause', async () => {
  const sc = await scene();
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); sc.clock.t += ms; if (waits.length === 3) sc.verified(); };
  const r = await sc.lobby.spent(ridHex, { sleep, untilMs: CLOSE });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.asks, 4, 'refused three times ("not yet"), taken at the fourth ask');
  assert.deepEqual(waits, [SPENT_FIRST_WAIT_MS, SPENT_FIRST_WAIT_MS * 2, SPENT_FIRST_WAIT_MS * 4]);
  assert.equal(sc.f.pockets.get(ridHex).state, 'spent');
});

test('#5086 bounded: never verified, the lobby stops at the round\'s end; the pocket stays funded (claimable)', async () => {
  const sc = await scene();
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); sc.clock.t += ms; };
  const r = await sc.lobby.spent(ridHex, { sleep, untilMs: NOW + 3600e3 });
  assert.equal(r.ok, false);
  assert.equal(r.gaveUp, 'the round has ended');
  assert.ok(sc.clock.t < NOW + 3600e3, 'no ask after the round\'s end');
  assert.ok(waits.every((w) => w <= SPENT_MOST_WAIT_MS), 'the pause stops growing at its ceiling');
  assert.ok(r.asks < 80, `a bounded number of asks (${r.asks})`);
  assert.equal(sc.f.pockets.get(ridHex).state, 'funded');
});

test('#5086 the round\'s end is read from the contract the pocket was funded for, when no bound is given', async () => {
  const locksAt = new Map(), s = seats(locksAt), clock = { t: NOW };
  const f = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: mainWallet(), verify, fetcher: s.fetcher, now: () => clock.t, ledger: pocketLedger(storage(), { now: () => clock.t }),
    identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, committeeOf: async () => ({ ok: true, seats: s.list }), nwc: { pay: async () => 'preimage' } });
  const client = { hello: async () => ask(f, 'hello', {}), fund: (o) => ask(f, 'pocket.fund', { ...o, session: SESSION }), giveBack: async () => ({ ok: true }),
    spent: (round) => ask(f, 'pocket.spent', { round, session: SESSION }) };
  const lobby = pocketLobby({ client, sessionSeedHex: SEED, curve, verify, now: () => clock.t });
  const fund = await lobby.fund({ contractHex: hexContract, needMsat: MOST, receive: async () => true });
  assert.equal(fund.ok, true, fund.why);
  const end = Number(roundEndMs(contract));
  const sleep = async (ms) => { clock.t += ms; };
  const r = await lobby.spent(ridHex, { sleep });
  assert.equal(r.gaveUp, 'the round has ended');
  assert.ok(clock.t < end && clock.t + 60000 >= end - 60000, `asked up to the contract's end (${clock.t - NOW} ms of ${end - NOW})`);
});

test('#5086 a returned pocket ends the asking at once; two asks for one round share one loop', async () => {
  const sc = await scene();
  let n = 0;
  const sleep = async (ms) => { sc.clock.t += ms; if (++n === 2) { const back = await ask(sc.f, 'pocket.return', { round: ridHex, ecash: sc.got.ecash, session: SESSION }); assert.equal(back.ok, true, back.why); } };
  const a = sc.lobby.spent(ridHex, { sleep, untilMs: CLOSE }), b = sc.lobby.spent(ridHex, { sleep, untilMs: CLOSE });
  assert.equal(a, b, 'one loop per round');
  const r = await a;
  assert.equal(r.ok, true); assert.equal(r.state, 'returned', 'the frame answers the pocket\'s state: nothing to mark');
  assert.equal(r.asks, 3);
  assert.equal(sc.asks.length, 3);
});

test('#5086 a frame that holds no pocket of that round is no "not yet": one ask', async () => {
  const sc = await scene();
  const r = await sc.lobby.spent('ff'.repeat(32), { sleep: async () => { throw new Error('no second ask'); }, untilMs: CLOSE });
  assert.equal(r.ok, false); assert.equal(r.asks, 1); assert.match(r.gaveUp, /no pocket/);
});
