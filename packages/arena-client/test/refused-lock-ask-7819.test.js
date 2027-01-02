// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN THE PAGE ASKS FOR A REFUSED LOCK BACK (kanban #7819): a signature leaves the page only for a lock of its own record, and only once its own join with that
// lock is over. The seats here are stand-ins that keep every refused lock and name it, and write down each ask for a return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookOwed, redeemStake, collectOwed, markLockCommitted } from '../src/page-lock.js';
import { holdJoin, joinOver, locksTakenUntilMs, JOIN_NAMED_MS } from '../src/lock-return.js';
import { playerFor } from '../src/join.js';
import { keepLock, tabStorage } from './kept-lock-fixture.js';
import { pageCurve } from '../src/page-curve.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const CLAIM = Uint8Array.from([0x02, ...pageCurve.pointX(b32(0x41))]), RETURN = toHex(pageCurve.signSchnorr(b32(0xc9), b32(0x41)));   // the seats' return of contract id c9…
const STAKE_ID = 'aa'.repeat(32), FEE_ID = 'bb'.repeat(32), OTHER_ID = 'cc'.repeat(32), ENTRY = b32(0xee);

/** One player with a stake lock and its fee lock in the page's record, and seats that hold both as refused. `open`: does the round still take locks. */
async function kept({ open = true, seed = b32(0x51) } = {}) {
  const at = Date.now() + (open ? 600000 : -600000);
  const round = { networkId: NETWORK_ID_REGTEST, startTimeMs: BigInt(at - 60000), entryCloseMs: BigInt(at), objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, stakeMsat: 100000n, nodes: [b32(0x31), b32(0x32)] };
  const roundId = b32(open ? 0x0a : 0x0b), player = playerFor({ ...round, id: roundId }, { seed, curve: pageCurve });
  const of = (paymentImage, amountMsat) => ({ paymentImage, amountMsat, claimPk: CLAIM, refundPk: refundKeyOf(player.pubkey), expiration: 464 });
  const lock = { outpoint: { txid: b32(0xd1), outIdx: 0n }, fields: of({ kind: 'point', bytes: Uint8Array.from([0x02, ...pageCurve.pointX(b32(0x09))]) }, 98000n) };
  const fee = { outpoint: { txid: b32(0xd1), outIdx: 1n }, fields: of({ kind: 'hash', bytes: b32(0x66) }, 2000n) };
  const who = { roundId, playerPubkey: player.pubkey }, storage = await keepLock(tabStorage(), { ...who, lock, fee });
  const row = (entryId, l) => ({ entryId, outpoint: `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`, fields: lockFieldsToJson(l.fields), contractId: 'c9'.repeat(32), refused: true });
  const w = { round, roundId, player, storage, who, lock, fee, row, rows: [row(STAKE_ID, lock), row(FEE_ID, fee)], held: false, asks: [], reads: 0, handed: 0, redeemed: [] };
  const fetcher = async (url) => {
    const u = new URL(url), say = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });
    if (u.pathname === '/lock-settlement') return say({ state: 'NONE' });
    if (u.pathname === '/refused-lock') { w.handed += 1; return say('kept for its return', 201); }
    if (u.pathname === '/stake-lock') { w.reads += 1; return say(w.rows); }
    if (u.pathname === '/entry') return say(w.held ? 'x' : 'no such entry', w.held ? 200 : 404);
    if (u.pathname === '/forfeit') { const sig = u.searchParams.get('sig'), asFee = u.searchParams.get('lock') === 'fee'; w.asks.push({ id: u.searchParams.get('entry'), sig, asFee });
      if (asFee) return say('no fee lock is kept under that id', 409);
      return sig ? say({ signature: RETURN, contractId: 'c9'.repeat(32), claimPk: toHex(CLAIM) }) : say('a refused lock goes back only on the ask of the key it returns to', 403); }
    return say('no', 404);
  };
  const client = { lockStatus: async () => JSON.stringify({ block_count: 314, stored: { contract_id: 'c9'.repeat(32), blocks_left: 150 } }),
    redeem: async (txid, idx, fields) => { w.redeemed.push(`${txid.slice(0, 4)}:${idx}`); return JSON.stringify({ forfeit_verifies: true, accepted: true, amount_msat: Number(JSON.parse(fields).amountMsat), balance_before: 0, balance_after: 1 }); },
    withdrawableMsat: async () => '0', balanceMsat: async () => '1000' };
  w.ask = { round, roundId, seed, curve: pageCurve, nodes: ['http://a.test', 'http://b.test'], fetcher, client, storage };
  w.look = () => lookOwed(w.ask);
  w.redeem = () => redeemStake({ ...w.ask, invite: null, LockClient: null }).then(() => 'redeemed', (e) => e.message);
  w.signed = () => w.asks.filter((a) => a.sig);
  /** Each signature that left is the player's, over that lock of the record. */
  w.good = () => w.signed().every((a) => { const l = a.asFee ? fee : a.id === STAKE_ID ? lock : a.id === FEE_ID ? fee : null;
    return !!l && pageCurve.verify(fromHex(a.sig), returnAskDigest({ networkId: round.networkId, roundId, lockId: fromHex(a.id), ...l }), player.pubkey); });
  return w;
}

test('the page\'s own refused stake and fee lock come back on its signature once the round takes no lock any more', async () => {
  const w = await kept({ open: false }), look = await w.look();
  assert.deepEqual([look.stake.state, look.stake.how, look.stakeMsat], ['owed', 'forfeit', 100000n], look.stake.why);
  assert.deepEqual([...new Set(w.asks.map((a) => a.id))].sort(), [STAKE_ID, FEE_ID]);
  assert.equal(w.signed().length, w.asks.length); assert.equal(w.good(), true);
  const got = await collectOwed({ look, invite: null, LockClient: null, ...w.ask });
  assert.equal(got.stake.ok, true, got.stake.why); assert.deepEqual(w.redeemed.sort(), ['d1d1:0', 'd1d1:1']);
});

const elsewhere = (l) => ({ outpoint: { txid: b32(0xd7), outIdx: l.outpoint.outIdx }, fields: l.fields });
const NAMED = {
  'a lock with the same contract id at another outpoint': (w, l) => elsewhere(l),
  'other fields at the outpoint of the player\'s own lock': (w, l) => ({ outpoint: l.outpoint, fields: { ...l.fields, amountMsat: l.fields.amountMsat - 1000n } }),
};
for (const [what, made] of Object.entries(NAMED)) for (const kind of ['lock', 'fee']) {
  test(`${what} (${kind === 'fee' ? 'fee' : 'stake'} lock), named by a seat as refused, gets no signature and no ask from the look, the redeem or the hand-over`, async () => {
    const w = await kept({ open: false });
    // named alone: the look and the redeem ask for what the seats name
    w.rows = [w.row(OTHER_ID, made(w, w[kind]))];
    await w.look(); await w.redeem();
    assert.ok(w.reads >= 4, 'the look and the redeem read both seats\' lists'); assert.deepEqual(w.asks, []);
    // named beside the player's own: only the own locks are asked for
    w.rows = [w.row(OTHER_ID, made(w, w[kind])), w.row(STAKE_ID, w.lock), w.row(FEE_ID, w.fee)];
    await w.look(); await w.redeem();
    assert.deepEqual([...new Set(w.asks.map((a) => a.id))].sort(), [STAKE_ID, FEE_ID]); assert.equal(w.good(), true);
    // and by the hand-over's own list: the seats name nothing until the page has handed its locks over
    const h = await kept({ open: false }), rows = [h.row(OTHER_ID, made(h, h[kind]))];
    Object.defineProperty(h, 'rows', { get: () => (h.handed ? rows : []) });
    await h.look();
    assert.ok(h.handed > 0); assert.deepEqual(h.asks, []);
  });
}

test('while this tab\'s join runs, no look asks for its stake or fee lock, whatever a seat already holds as refused; once it is refused, the next look signs', async () => {
  const w = await kept(); let refused = false;
  const ends = holdJoin(w.who, joinOver({ round: w.round, refused: () => refused, entryOf: () => null }), { everyMs: 5, locks: null });
  for (let i = 0; i < 3; i++) { const l = await w.look(); assert.notEqual(l.stake.state, 'owed'); assert.match(await w.redeem(), /does not ask for it back now/); }
  // the seats name nothing yet: nor is the lock handed to them
  const rows = w.rows; w.rows = []; await w.look(); w.rows = rows;
  assert.deepEqual([w.asks.length, w.handed], [0, 0]);
  refused = true; await ends;
  assert.equal((await w.look()).stake.state, 'owed'); assert.equal(w.good(), true); assert.equal(w.signed().length, w.asks.length);
});

test('a join in another tab of the browser holds the ask back the same way, and ends with that tab', async () => {
  const w = await kept(), was = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), held = [];
  const locks = { request: async (name, o, run) => { held.push({ name }); try { return await run(); } finally { held.splice(held.findIndex((l) => l.name === name), 1); } }, query: async () => ({ held: [...held], pending: [] }) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  try {
    // the other tab's join is known here by its tab lock alone: taken with the name holdJoin gives it
    let over = false; const names = [];
    await holdJoin(w.who, () => true, { everyMs: 1, locks: { request: async (n, o, run) => { names.push(n); return run(); } } });
    const other = locks.request(names[0], {}, async () => { while (!over) await new Promise((r) => setTimeout(r, 5)); });
    assert.notEqual((await w.look()).stake.state, 'owed'); assert.deepEqual(w.asks, []);
    over = true; await other;
    assert.equal((await w.look()).stake.state, 'owed'); assert.equal(w.good(), true);
  } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; }
});

test('after a reload no join runs: while a seat holds the entry and the round takes locks nothing is asked for; with no entry held, or past the close, the page signs', async () => {
  const w = await kept(); w.held = true; markLockCommitted(w.storage, { ...w.who, entryId: ENTRY });
  assert.notEqual((await w.look()).stake.state, 'owed'); assert.deepEqual(w.asks, []);
  w.held = false; assert.equal((await w.look()).stake.state, 'owed'); assert.equal(w.good(), true);
  const late = await kept({ open: false }); late.held = true; markLockCommitted(late.storage, { ...late.who, entryId: ENTRY });
  assert.equal((await late.look()).stake.state, 'owed'); assert.equal(late.good(), true);
});

test('a join is over when it is refused, two minutes after its entry was named, or 30 s after the round\'s last entry; never before', () => {
  const round = { entryCloseMs: 1000000n }; let now = 0, refused = false, entry = null;
  const fresh = () => joinOver({ round, refused: () => refused, entryOf: () => entry, now: () => now });
  let over = fresh(); now = 500000; assert.equal(over(), false);
  entry = 'e'; assert.equal(over(), false); now += JOIN_NAMED_MS - 1; assert.equal(over(), false); now += 1; assert.equal(over(), true);
  entry = null; over = fresh(); now = locksTakenUntilMs(round) - 1; assert.equal(over(), false); now += 1; assert.equal(over(), true); assert.equal(now, 1030000);
  now = 0; over = fresh(); refused = true; assert.equal(over(), true);
});

// the seats hold the entry and no claim of its player's (lock-claim.js): they name its locks as staked, and send them back on his signature alone
test('the locks of the page\'s own entry come back on its signature at seats that hold no claim: asked for without one while the round takes locks or a join runs, signed after', async () => {
  const own = async (open) => { const w = await kept({ open }); w.held = true; markLockCommitted(w.storage, { ...w.who, entryId: ENTRY }); w.rows = [{ ...w.row(STAKE_ID, w.lock), refused: false }]; return w; };
  const early = await own(true);
  assert.notEqual((await early.look()).stake.state, 'owed'); await early.redeem();
  assert.ok(early.asks.length > 0); assert.deepEqual(early.signed(), []);
  const late = await own(false); let over = false;
  const ends = holdJoin(late.who, () => over, { everyMs: 5, locks: null });
  assert.notEqual((await late.look()).stake.state, 'owed'); assert.deepEqual(late.signed(), []);
  over = true; await ends;
  assert.equal((await late.look()).stake.state, 'owed'); assert.equal(await late.redeem(), 'redeemed'); assert.ok(late.signed().length > 0); assert.equal(late.good(), true);
  // a lock at another outpoint under that entry's id is no lock of the record: asked for as ever, never signed for
  const other = await own(false); other.rows = [{ ...other.row(STAKE_ID, elsewhere(other.lock)), refused: false }];
  await other.look(); assert.ok(other.asks.length > 0); assert.deepEqual(other.signed(), []);
});

// A MARKET ROUND'S RETURN WAITS FOR THE SEATS' HAND-ON (kanban #6087): they hand an untraded order's locks on from 30 s after the close, and a seat that began a return
// takes that lock no more. So from the close until 5 minutes after it nothing is asked, signed or not; before the close, after it, and in every other round as ever.
const MARKET = { simCoreHash: b32(0) }, GAME = { simCoreHash: b32(7) };
for (const refused of [true, false]) for (const [what, of, sinceCloseMs, asked] of [
  ['a market round 1 s after its close', MARKET, 1000, false], ['a market round 31 s after its close', MARKET, 31000, false],
  ['a market round 4:50 after its close', MARKET, 290000, false], ['a market round 5 minutes after its close', MARKET, 300000, true],
  ['a market round before its close', MARKET, -60000, true], ['a game\'s round 31 s after its close', GAME, 31000, true],
]) test(`#6087 ${what}, ${refused ? 'a refused' : 'an entry\'s'} lock: the return is ${asked ? 'asked for' : 'not asked for yet, and the stake waits'}`, async () => {
  const w = await kept({ open: false });
  Object.assign(w.round, of, { entryCloseMs: BigInt(Date.now() - sinceCloseMs) });
  if (!refused) w.rows = w.rows.map(({ refused: _, ...row }) => row);
  const look = await w.look();
  assert.ok(w.reads > 0, 'the seats were asked where the lock is');
  if (asked) { assert.ok(w.asks.some((a) => !a.asFee), 'asked'); assert.equal(w.good(), true); if (sinceCloseMs > 0) assert.deepEqual([look.stake.state, look.stake.how], ['owed', 'forfeit'], look.stake.why); return; }
  assert.equal(look.stake.state, 'waiting'); assert.match(look.stake.why, /handing the locks on/);
  await w.redeem();
  assert.deepEqual(w.asks, []); assert.deepEqual(w.redeemed, []);
});
