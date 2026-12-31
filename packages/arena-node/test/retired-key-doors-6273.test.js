// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND KEEPS THE CLAIM KEY IT OPENED WITH WHEN A DEALER OF THAT KEY IS PROVEN CROOKED (kanban #6273, ruling 22263), at the doors of two
// real seats. A: the round is open when the proof comes and its stake is on its way - every seat goes on with the key and takes it. B: the round opens after the
// proof - no stake is taken on that key. D, E: the same within a day's grid, whose rounds open one by one (ruling 22274). C: a round that holds a lock on it goes on. The complaint row is a stand-in: no seat here judges it (the proof
// itself: deal-proof-complaints.test.js). What the seats answered is collected first, then each claim is its own subtest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { rand, secretScalar, WINNER, LOSER } from './window-fixture.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { feldmanGroup } from '../src/curve.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { skipTo } from './test-clock.js';
import { Dkg } from '../src/dkg.js';
import { stakesOpenAtMs } from '../src/series-writer.js';
import { b32 } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { assumeAssigned } from './assignment.js';
import { bondedChainFor } from './lock-fixture.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesRound, seriesPublicationOutput, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
process.env.ARENA_DONATION_NETWORK = 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';

const base = (d) => `http://127.0.0.1:${d.port}`;
const at = (o) => `${toHex(o.txid)}:${o.outIdx}`;
const answer = async (r) => ({ status: r.status, why: (await r.text()).slice(0, 300), open: r.headers.get('x-claim-key-epoch-open') });
const post = async (url, body) => answer(await fetch(url, { method: 'POST', body }));
const each = async (w, f) => { const out = []; for (const d of w.nodes) out.push(await f(d)); return out; };
const statuses = (l) => l.map((x) => x.status);
const said = (l) => JSON.stringify(l);
const handBack = (w, l) => each(w, (d) => post(`${base(d)}/refused-lock?round=${toHex(w.rid)}`,
  JSON.stringify({ outpoint: at(l.outpoint), fields: lockFieldsToJson(l.fields) })));
const claimKey = (w) => each(w, async (d) => {
  const r = await fetch(`${base(d)}/claim-key?round=${toHex(w.rid)}`), b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, open: r.headers.get('x-claim-key-epoch-open'), names: b.includes(Buffer.from(w.claimPk)) };
});

/** Every seat keeps a complaint against one dealer of the key it serves; answers whether each now calls that key retired. */
function retire(w) {
  let dealer = null;
  return w.nodes.map((d) => {
    const { epochId } = d.dkg.epochFor(w.c.nodes, { served: true });
    dealer ??= [...d.dkg.qualifiedDealers(epochId, d.round.epoch(epochId))][0];
    d.round.keepDkgAttempt(epochId, `dealcrook-${dealer}`, 0, JSON.stringify({ deal: '00', sig: '00', proof: '00', complaint: '00' }));
    return d.dkg.retired(epochId);
  });
}

/** A player who dealt the round's handout to every seat and locked a stake, and never entered. */
async function lockedOnly(w) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e,
    ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  for (const d of w.nodes) assert.equal((await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) })).status, 201);
  const outpoint = { txid: rand(32), outIdx: 0n };
  const fields = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: 98000n, claimPk: w.claimPk, refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
  await w.port.put(outpoint, fields);
  return { outpoint, fields };
}

/** An entry at every seat whose two locks only the seats of `holders` (by index) took: { eid, stake, fee }. */
async function entryLockedAt(w, holders) {
  const locks = [], put = w.port.put.bind(w.port);
  w.port.put = (outpoint, fields) => { locks.push({ outpoint, fields }); return put(outpoint, fields); };
  const p = await lockAndPlay(w, LOSER, { noMarks: true, only: holders });
  w.port.put = put;
  return { eid: p.eid, stake: { outpoint: p.outpoint, fields: p.fields }, fee: locks.find((l) => at(l.outpoint) === at(p.feeOutpoint)) };
}
const lockDoor = (w, name, eid, fields) => each(w, (d) => post(`${base(d)}/${name}?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(fields))));

for (const [name, holders] of [['no seat', []], ['one seat', [0]]]) test(`A: a round open when its key is retired keeps it, the stake on its way at ${name}: every seat attests it and takes the stake`, { timeout: 55000 }, async (t) => {
  const w = await lockRound({ leadMs: 600000, serveOpts: { unenteredGraceMs: 1e12 } });
  try {
    await skipTo(Number(w.c.committeeTimeMs) + 100);   // entry opens
    const p = await entryLockedAt(w, holders), held = w.nodes.map((d) => !!d.round.stakeLock(p.eid));
    const loose = await lockedOnly(w), retired = retire(w);
    const key = await claimKey(w), back = await handBack(w, loose);
    const lock = await lockDoor(w, 'lock', p.eid, p.stake.fields), fee = await lockDoor(w, 'fee-lock', p.eid, p.fee.fields);
    await t.test('setup: retired at both seats, the lock where it was taken', () => {
      assert.deepEqual(retired, [true, true]);
      assert.deepEqual(held, [holders.length > 0, false]);
    });
    await t.test('GET /claim-key: both seats answer the key the round opened with', () => assert.deepEqual(key.map((k) => [k.status, k.names]), [[200, true], [200, true]]));
    await t.test('POST /lock and /fee-lock: both seats hold the stake', () => {
      assert.ok([...lock, ...fee].every((l) => l.status === 200 || l.status === 201), said([...lock, ...fee]));
      for (const d of w.nodes) { assert.ok(d.round.stakeLock(p.eid)); assert.ok(d.round.feeLock(p.eid)); }
    });
    await t.test('POST /refused-lock: 409 as ever, the round is offered', () => {
      assert.deepEqual(statuses(back), [409, 409], said(back));
      for (const b of back) assert.match(b.why, /offers that round/);
    });
  } finally { await w.close(); }
});

test('B: a round that opens after its key was retired takes no stake on it', { timeout: 55000 }, async (t) => {
  const w = await lockRound({ leadMs: 600000, serveOpts: { unenteredGraceMs: 1e12 } });
  try {
    const retired = retire(w);
    await skipTo(Number(w.c.committeeTimeMs) + 100);   // entry opens
    const p = await entryLockedAt(w, []), key = await claimKey(w);
    const lock = await lockDoor(w, 'lock', p.eid, p.stake.fields), fee = await lockDoor(w, 'fee-lock', p.eid, p.fee.fields);
    await t.test('setup: retired at both seats before the entries opened', () => {
      assert.deepEqual(retired, [true, true]);
      assert.ok(w.nodes.every((d) => { const { epochId } = d.dkg.epochFor(w.c.nodes, { served: true }); return d.dkg.retiredAt(epochId) < Number(w.c.committeeTimeMs); }));
    });
    await t.test('GET /claim-key: 409, ask again', () => assert.deepEqual(statuses(key), [409, 409]));
    await t.test('POST /lock and /fee-lock refuse', () => {
      assert.ok([...lock, ...fee].every((l) => l.status >= 400 && l.status < 500), said([...lock, ...fee]));
      for (const d of w.nodes) assert.ok(!d.round.stakeLock(p.eid) && !d.round.feeLock(p.eid));
    });
  } finally { await w.close(); }
});

/** Two seats that hold a day's grid of 60 s rounds of a paid game: { w, at(aheadMs) -> its round, post(c) -> the round stands at both, inRound(c) -> w for it }. */
async function dayGrid({ begun = true } = {}) {
  const first = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, minScore: 2, endMs: testNow() + Number(msForTicks(1200).ms) + 40000,
    round: { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: 600, startDeadlineTicks: 300, protocolVersion: 28 } });
  try {
    const start = BigInt(testNow() + 3600000), nodes = first.nodes;
    const draft = { ...first.c, startTimeMs: start, entryCloseMs: start + 80000n, committeeTimeMs: start - GRID_SERIES_LEAD_MIN_MS - 1000n, seriesGrid: true, seriesPeriodMs: 60000n, seriesCount: 1440 };
    const bonded = bondedChainFor(draft.nodes, draft, first.slot, { endpoints: nodes.map((d) => `ws://127.0.0.1:${d.port}`), hostedGames: first.hostedGames, signers: nodes.map((d) => d.round.identity.secret), protocolVersions: Array.from({ length: 28 }, (_, i) => i + 1) });
    const t = { ...draft, censusRoot: bonded.censusRoot, committeeTimeMs: bonded.committeeTimeMs };
    const o = seriesPublicationOutput(seriesId(t)), le = Buffer.alloc(8); le.writeBigUInt64LE(BigInt(o.value));
    first.slot.extra = { 899982: [fromHex(serializeUnsigned([{ txid: 'ab'.repeat(32), vout: 0 }], [Buffer.concat([le, Buffer.from([o.script.length]), Buffer.from(o.script)])], null))] };
    first.slot.views.clear();
    for (const s of await each(first, (d) => post(`${base(d)}/series`, seriesLineOf(t, encodeRoundContract)))) assert.ok(s.status < 300, s.why);
    skipTo(Number(t.committeeTimeMs) + 2000);   // the seats read the day's committee and federation now, as a running seat does, and keep them
    for (const s of await each(first, (d) => post(`${base(d)}/round`, encodeRoundContract(seriesRound(t, 0))))) assert.ok(s.status < 300, s.why);
    for (const d of first.nodes) assumeAssigned(d.round, roundId(seriesRound(t, 0)), t.nodes);
    if (begun) skipTo(Number(t.startTimeMs));
    return { w: first, t, at: (aheadMs) => seriesRound(t, Math.floor((testNow() + aheadMs - Number(t.startTimeMs)) / 60000)),
      stand: async (c) => { const l = await each(first, (d) => post(`${base(d)}/round`, encodeRoundContract(c))); for (const s of l) assert.ok(s.status < 300, s.why); for (const d of first.nodes) assumeAssigned(d.round, roundId(c), c.nodes); },
      inRound: (c) => ({ ...first, c, rid: roundId(c) }) };
  } catch (e) { await first.close(); throw e; }
}
/** A player of that game who enters the round and locks at the seats of `holders`. */
const enterGrid = (w, n, holders) => lockAndPlay(w, { name: `p${n}`, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] },
  { hidden: { move: 0, salt: rand(32) }, noMarks: true, address: true, only: holders, expirySpan: 144 });

test('D: a day\'s grid - the round about to start keeps the key, every later one takes none on it; stakes laid ahead tie no round to it', { timeout: 110000 }, async (t) => {
  const g = await dayGrid();
  try {
    const MIN = 60000, soon = g.at(5 * MIN), ahead = g.at(20 * MIN), late = g.at(30 * MIN);
    for (const c of [soon, ahead, late]) await g.stand(c);
    const early = await enterGrid(g.inRound(ahead), 0x51, [0]).then(() => null, (e) => e.message);
    const heldEarly = g.w.nodes.map((d) => d.round.entriesOf(roundId(ahead)).some(({ entryId }) => d.round.stakeLock(entryId)));
    const keyBefore = await claimKey(g.inRound(late)), retired = retire(g.inRound(soon));
    const keys = []; for (const c of [soon, ahead, late]) keys.push(statuses(await claimKey(g.inRound(c))));
    const taken = await enterGrid(g.inRound(soon), 0x52, null).then((p) => g.w.nodes.map((d) => !!d.round.stakeLock(p.eid)), (e) => e.message);
    await t.test('setup: retired at both seats, the later round had the key before', () => { assert.deepEqual(retired, [true, true]); assert.deepEqual(statuses(keyBefore), [200, 200]); });
    await t.test('a stake 20 minutes ahead is refused with the time to ask again', () => { assert.match(String(early), /takes stakes from 20.*ask again then/); assert.deepEqual(heldEarly, [false, false]); });
    await t.test('the round in 5 minutes goes on with its key and takes a stake at both seats', () => { assert.deepEqual(keys[0], [200, 200]); assert.deepEqual(taken, [true, true]); });
    await t.test('the rounds in 20 and 30 minutes: no key, ask again', () => assert.deepEqual(keys.slice(1), [[409, 409], [409, 409]]));
  } finally { await g.w.close(); }
});
test('F: no grid runs yet - a stake for the first round of the next one is taken 45 minutes ahead', { timeout: 110000 }, async () => {
  const g = await dayGrid({ begun: false });
  try {
    const c = seriesRound(g.t, 0), p = await enterGrid(g.inRound(c), 0x54, null);
    assert.ok(Number(c.startTimeMs) - testNow() > 40 * 60000);
    for (const d of g.w.nodes) assert.ok(d.round.stakeLock(p.eid));
  } finally { await g.w.close(); }
});
test('E: a stake for a grid round is taken 9 minutes ahead', { timeout: 110000 }, async () => {
  const g = await dayGrid();
  try {
    const c = g.at(9 * 60000); await g.stand(c);
    const p = await enterGrid(g.inRound(c), 0x53, null);
    for (const d of g.w.nodes) assert.ok(d.round.stakeLock(p.eid));
  } finally { await g.w.close(); }
});
test('when a round opens for stakes: 10 minutes or two periods and a clock\'s room before its start, never before its committee time (stakesOpenAtMs)', () => {
  const at = (extra, periodMs) => stakesOpenAtMs({ committeeTimeMs: 0n, startTimeMs: 7200000n, roundIndex: 7, ...extra }, periodMs ? { seriesPeriodMs: BigInt(periodMs) } : null) / 60000, seriesId = b32(1);
  assert.deepEqual([at({}), at({ seriesId }, 60000), at({ seriesId }), at({ seriesId }, 900000)], [0, 110, 110, 88]);
  assert.equal(at({ seriesId, committeeTimeMs: 6900000n }, 60000), 115);
  assert.equal(at({ seriesId, roundIndex: 0 }, 86400000), 120, 'a day round: its start');
  assert.deepEqual([0, 1, 2].map((roundIndex) => at({ seriesId, roundIndex }, 60000)), [0, 0, 110], 'the first two of a grid are offered however far ahead when no grid runs before it');
});

test('the key a round keeps from its opening, beside the newer keys of its committee (Dkg.keyAtOpening)', () => {
  const pk = (e) => new Uint8Array(33).fill(e + 2), idOf = (e) => new Uint8Array(32).fill(e + 1);
  // keys: key epoch -> { formed, retired } (ms); the newest one is served
  const at = (keys, openMs) => {
    const es = Object.keys(keys).map(Number), of = (id) => keys[id[0] - 1];
    const got = Dkg.prototype.keyAtOpening.call({ epochFor: () => ({ ok: true, baseId: idOf(0), epochId: idOf(Math.max(...es)), keyEpoch: Math.max(...es) }),
      committeeEpochs: () => es.map((keyEpoch) => ({ keyEpoch, epochId: idOf(keyEpoch) })), retiredAt: (id) => of(id).retired ?? null,
      round: { newestDkgAttemptRow: (id) => ({ atMs: of(id).formed }), epoch: (id) => ({ groupPubkey: pk(id[0] - 1) }) } }, [], openMs);
    return got.claimPk ? got.claimPk[0] - 2 : got.retired ? 'none' : 'served';
  };
  assert.equal(at({ 0: { formed: 1 } }, 50), 'served', 'nothing proven');
  assert.equal(at({ 0: { formed: 1 }, 5: { formed: 40 } }, 30), 'served', 'an ordinary newer key: as ever');
  const one = { 0: { formed: 1, retired: 100 } };
  assert.deepEqual([at(one, 99), at(one, 100), at(one, 101)], [0, 0, 'none'], 'retired, no newer key yet');
  const two = { ...one, 5: { formed: 200 } };
  assert.deepEqual([at(two, 99), at(two, 150), at(two, 250)], [0, 'served', 'served'], 'a newer key: rounds that opened before the proof keep the old one');
  assert.equal(at({ 0: { formed: 1, retired: 100 }, 5: { formed: 60 } }, 30), 'served', 'the proof came when a newer key was served already: as ever');
  const three = { 0: { formed: 1, retired: 100 }, 5: { formed: 200, retired: 300 } };
  assert.deepEqual([at(three, 99), at(three, 150), at(three, 250), at(three, 301)], [0, 5, 5, 'none'], 'two dealers proven one after the other');
  assert.equal(at({ ...three, 9: { formed: 400 } }, 250), 5);
});

test('C: a round that holds a lock on the key when it is retired goes on with it', { timeout: 55000 }, async (t) => {
  const w = await lockRound({ leadMs: 600000, serveOpts: { unenteredGraceMs: 1e12 } });
  try {
    await skipTo(Number(w.c.committeeTimeMs) + 100);   // entry opens
    const first = await lockAndPlay(w, LOSER, { noMarks: true });
    const loose = await lockedOnly(w);
    const retired = retire(w);
    const key = await claimKey(w);
    const second = await lockAndPlay(w, WINNER, { noMarks: true }).catch((e) => ({ why: e.message }));
    const back = await handBack(w, loose);
    await t.test('setup: retired at both seats, the first lock is held', () => {
      assert.deepEqual(retired, [true, true]);
      for (const d of w.nodes) assert.ok(d.round.stakeLock(first.eid));
    });
    await t.test('GET /claim-key still answers that key', () => assert.deepEqual(key.map((k) => [k.status, k.names]), [[200, true], [200, true]]));
    await t.test('a second player\'s stake and fee lock are taken', () => {
      assert.ok(second.eid, second.why);
      for (const d of w.nodes) assert.ok(d.round.stakeLock(second.eid));
    });
    await t.test('POST /refused-lock for a lock on it: 409', () => {
      assert.deepEqual(statuses(back), [409, 409], said(back));
      for (const b of back) assert.match(b.why, /offers that round/);
    });
  } finally { await w.close(); }
});
