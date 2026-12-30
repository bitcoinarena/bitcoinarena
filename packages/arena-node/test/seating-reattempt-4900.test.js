// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND OF ONE SEATED AGAIN (kanban #4900 Q1, RULED 2026-12-14; #4898: the Orange Pill Run day round d1d716af of 2026-12-14 split its first seating
// 7/6/5 at 00:00Z and stood without a certificate all day - no later round of its table, no check-in, the lobby listed it unjoinable). While such a
// round has no certificate, no entry and its entry close is more than 15 min ahead, its seats run the first seating again every 15 min from its start;
// nothing of an earlier attempt counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent, REATTEMPT_MS } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLES = ['game', 'settlement'];
const START = 600500n, CLOSE = Number(START - 120000n), A1 = Number(START + REATTEMPT_MS), DAY = 86400000n;
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));
const ALL = [0, 1, 2, 3, 4, 5, 6];

// seat `me`; the peers: before the start (attempt 0) each signs `split[i]` (a list of indexes) and says no attempt; from attempt 1 on, those in `fresh`
// answer with the attempt and sign ALL, the others keep answering as before (an older seat)
function fixture({ me = 0, split, fresh = [1, 2, 3, 4, 5, 6], joined = 0, entryCloseMs = START + DAY - 300000n, odd = {} }) {
  const c = { ...contractFor(nodes.map((n) => n.pubkey)), startTimeMs: START, entryCloseMs, committeeTimeMs: 500n, protocolVersion: 2 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  let now = CLOSE - 50000;
  const presentOf = (i, role) => ({ role, node: toHex(nodes[i].pubkey), present: toHex(signPresent({ roundId: rid, role, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) });
  const sigOf = (i, role, list) => ({ node: toHex(nodes[i].pubkey), seated: hx(list), signature: toHex(signSeating({ roundId: rid, role, seated: list.map((k) => nodes[k].pubkey) }, signer(nodes[i]))) });
  const attemptNow = () => (BigInt(now) > START ? Number((BigInt(now) - START) / REATTEMPT_MS) : 0);
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const n = attemptNow(), isFresh = n >= 1 && fresh.includes(i);
    const presents = ROLES.flatMap((role) => ALL.filter((k) => k !== me).map((k) => presentOf(k, role)));
    const list = isFresh ? ALL : split[i];
    const sig = Object.fromEntries(ROLES.map((role) => [role, list && now >= CLOSE + 1000 && (isFresh ? now >= A1 + 61000 : true) ? sigOf(i, role, list) : null]));
    const out = {}; for (const h of u.searchParams.get('rounds').split(',')) out[h] = { presents, sig, cert: { game: null, settlement: null }, ...(isFresh ? { attempt: n } : {}), ...(n >= 1 && i in odd ? { attempt: odd[i] } : {}) };
    return new Response(JSON.stringify({ rounds: out }), { status: 200 });
  };
  const logs = [];
  const round = { db, pubkey: nodes[me].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null), playersOf: () => ({ joined, playing: 0 }) };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[me]), fetcher, nowMs: () => now, log: (x) => logs.push(x),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  const tick = async (at) => { now = at; await agent.tick(); if (agent.settled) await agent.settled(); };
  const mine = (role = 'game') => { const m = agent.mySignature(rid, role); return m ? m.seated : null; };
  const sigsOn = (list, role = 'game') => agent.sigsOf(rid, role).filter((x) => JSON.stringify(x.seated) === JSON.stringify(hx(list))).length;   // kanban #5107
  return { agent, rid, tick, mine, logs, db, sigsOn, fresh, odd };
}
const run = async (f, ds) => { for (const d of ds) await f.tick(d); };
// the split of 12-14 00:00Z: three lists, none with five signers (seat 0 itself signs all 7 it holds)
const SPLIT = { 1: [0, 1, 2, 3, 4, 5], 2: [0, 1, 2, 3, 4, 5], 3: [0, 1, 2, 3, 4], 4: [0, 1, 2, 3, 4], 5: [0, 1, 2, 3, 4, 5], 6: [0, 1, 2, 3, 4] };
const before = [CLOSE - 50000, CLOSE - 15000, CLOSE + 1000, CLOSE + 5000, CLOSE + 30000, Number(START) + 1000, Number(START) + 600000];

test('#4900 a day round whose first seating split gets a fresh seating 15 min after its start, and a certificate stands; the split signatures do not count', async () => {
  const f = fixture({ split: SPLIT });
  await run(f, before);
  for (const role of ROLES) assert.equal(f.agent.certOf(f.rid, role), null, `${role}: the split leaves it without a certificate`);
  const old = f.mine();
  assert.ok(old, 'seat 0 signed in the first seating');
  await run(f, [A1 + 1000, A1 + 20000, A1 + 61000, A1 + 63000, A1 + 70000, A1 + 90000]);
  for (const role of ROLES) assert.ok(f.agent.certOf(f.rid, role), `${role}: a certificate of attempt 1 stands:\n` + f.logs.filter((x) => /seating/.test(x)).slice(-6).join('\n'));
  assert.deepEqual(f.mine(), hx(ALL), 'seat 0 signed the seating of all seven in attempt 1');
  assert.equal(f.sigsOn([0, 1, 2, 3, 4, 5]), 0, 'no signature of the split lists is held in attempt 1');
  assert.ok(f.logs.some((x) => /seating attempt 1/.test(x)), 'the attempt is said');
  assert.equal(f.agent.batchOf([toHex(f.rid)]).rounds[toHex(f.rid)].attempt, 1, 'its batch door names the attempt');
});

// kanban #6484: `attempt` in a peer's answer is any JSON; one that no number can be made of ended the whole tick, of every round of the seat. Such a peer is
// one that has not come to this attempt: the five others' signatures are held in the same tick, its own is not, and as every seated node signs the
// certificate (verifySeating) there is none yet. Once it answers with the number, the certificate stands
test('#6484 a peer that answers an attempt which is no number is not counted, and the others\' signatures are held in the same tick', async () => {
  for (const said of [{ toString: 1 }, [{ valueOf: 1 }], 'x', '1', null, true]) {
    const f = fixture({ split: SPLIT, fresh: [1, 2, 3, 4, 5], odd: { 6: said } });
    await run(f, before);
    await run(f, [A1 + 1000, A1 + 20000, A1 + 61000, A1 + 63000, A1 + 70000, A1 + 90000]);
    const why = (role) => `${JSON.stringify(said)}, ${role}:\n` + f.logs.slice(-4).join('\n');
    for (const role of ROLES) {
      assert.equal(f.sigsOn(ALL, role), 6, `the seat's own signature of attempt 1 and the five others' are held - ${why(role)}`);
      assert.equal(f.agent.certOf(f.rid, role), null, `no certificate without the seventh signature - ${why(role)}`);
    }
    f.fresh.push(6); delete f.odd[6];
    await run(f, [A1 + 100000, A1 + 110000]);
    for (const role of ROLES) assert.ok(f.agent.certOf(f.rid, role), `it answers with the number: a certificate of attempt 1 stands - ${why(role)}`);
  }
});

test('#4900 a peer still answering the earlier attempt is not counted: two fresh signers and the old ones make no certificate', async () => {
  // before the start: seats 3 and 4 signed all seven with seat 0 (three, short of five); in attempt 1 only seats 1 and 2 answer it - 3 and 4 still
  // hand their earlier signatures over all seven, which would make five if they counted
  const f = fixture({ split: { 1: [0, 1, 2, 3, 4, 5], 2: [0, 1, 2, 3, 4, 5], 3: ALL, 4: ALL, 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4] }, fresh: [1, 2] });
  await run(f, before);
  assert.equal(f.agent.certOf(f.rid, 'game'), null, 'the split: no certificate');
  await run(f, [A1 + 1000, A1 + 61000, A1 + 63000, A1 + 70000, A1 + 90000]);
  assert.deepEqual(f.mine(), hx(ALL));
  assert.equal(f.agent.certOf(f.rid, 'game'), null, 'three signatures of attempt 1; the earlier ones of seats 3 and 4 are not counted');
  assert.equal(f.sigsOn(ALL), 3);
});

// #5182 c15295: an attempt starts only if it ends (SEATING_ATTEMPT_MS) and leaves the start lead before entry close - 10 min ahead still gets
// one (first-seating-checkin-5108.test.js), 1 min ahead does not
test('#4900 no new attempt while an entry is held, or when the entry close is too near for an attempt and the start lead', async () => {
  for (const o of [{ joined: 1 }, { entryCloseMs: BigInt(A1) + 60000n }]) {
    const f = fixture({ split: SPLIT, ...o });
    await run(f, before);
    const old = f.mine();
    await run(f, [A1 + 1000, A1 + 61000, A1 + 63000, A1 + 90000]);
    assert.deepEqual(f.mine(), old, `${JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v))}: the first seating's signature stands, nothing signed again`);
    assert.equal(f.agent.certOf(f.rid, 'game'), null);
    assert.ok(!f.logs.some((x) => /seating attempt/.test(x)), 'no attempt');
  }
});

test('#4900 before 15 min from its start nothing is signed again', async () => {
  const f = fixture({ split: SPLIT });
  await run(f, before);
  const old = f.mine();
  await run(f, [A1 - 60000, A1 - 1000]);
  assert.deepEqual(f.mine(), old);
  assert.ok(!f.logs.some((x) => /seating attempt/.test(x)));
});
