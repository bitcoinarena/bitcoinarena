// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND POSTED AHEAD OF ITS BEACON OUTLIVES A RESTART (ORDER-2116, measured on the free pair 2026-10-01). The free opener
// posts each round ~15 min ahead; a node stores it (202) and assigns its signer nodes once the beacon is on its chain. The
// rounds waiting for that lived in memory only, so every round posted before a node's restart stayed unassigned and no
// player could join it. Here: a free round posted while the beacon is not on the node's chain - 202, unassigned; the node
// restarted on its store; the beacon on the chain - assigned by the restarted node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { serve } from '../src/server.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { b32, contractFor, wait } from './window-fixture.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

test('a free round posted before its beacon (202) is assigned by the node after a restart, once the beacon is on its chain', async () => {
  const slot = bondedChainSlot(lockPort());
  // BEFORE THE BEACON: the node's chain names none for the round yet ("this node has no beacon for that round"), as the
  // free pair's nodes said of every round posted ahead; after, the beacon is there.
  let short = true;
  const view = () => (slot.bonds ? slot.chainWith(null) : undefined);
  const randomnessFor = ({ contract } = {}) => {
    const v = view();
    if (short || !v || !contract) return undefined;
    const named = beaconFromChain(contract, { headers: v.blocks.map((b) => b.header), firstHeight: v.firstHeight });
    return named.ok ? { hash: named.hash, height: named.height, timeMs: named.timeMs } : undefined;
  };
  const path = join(mkdtempSync(join(tmpdir(), 'posted-ahead-')), 'node.sqlite');
  const start = () => serve(openStore(path), { plugins: HOSTED, port: 0, stakeLocks: slot.port, funded: () => true, chainFor: () => view(),
    randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2) });
  let d = await start();
  try {
    const now = BigInt(Date.now());
    const c0 = { ...contractFor([d.round.pubkey, b32(0x33)], 0n, [`http://127.0.0.1:${d.port}`]), committeeTimeMs: now - 1000n,
      startTimeMs: now + 59000n, entryCloseMs: now + 179000n, stakeMsat: 0n };
    const c = { ...c0, censusRoot: bondedChainFor(c0.nodes, c0, slot, { endpoints: [`ws://127.0.0.1:${d.port}`] }).censusRoot };
    const rid = toHex(roundId(c));
    const posted = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
    const postedWhy = (await posted.clone().text()).replace(/[^\x20-\x7e]/g, ".").slice(0, 160);
    const before = d.round.signerNodes(roundId(c)).length;
    await d.close();
    short = false;
    d = await start();
    let listed = null;
    for (const stop = Date.now() + 20000; Date.now() < stop; await wait(500)) {
      listed = (await (await fetch(`http://127.0.0.1:${d.port}/rounds`)).json()).rounds.find((x) => x.id === rid);
      if (listed && listed.assignedHere) break;
    }
    console.log('  FACTS (posted ahead, restart):', JSON.stringify({ posted: posted.status, postedWhy, before, assignedHere: listed && listed.assignedHere, committee: listed && listed.committee && listed.committee.drawn }));
    assert.equal(posted.status, 202, 'the round was not stored as posted ahead of its beacon');
    assert.equal(before, 0, 'signer nodes were assigned before the beacon was on the chain');
    assert.equal(listed && listed.assignedHere, true, 'the restarted node never assigned the round posted before its restart');
  } finally { await d.close(); }
});

// ---- kanban #5530: the start reads committee_time off the stored bytes first; the rounds it keeps are the same ----

const storedId = (n) => { const b = new Uint8Array(32); b[0] = 0x55; b[31] = n; return b; };
const putRound = (db, n, contract) => db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(storedId(n), contract);

test('#5530 a stored contract holds committee_time where the start reads it, in every version and shape', () => {
  const db = openStore(':memory:'), round = new Round(db);
  const base = contractFor([b32(0x11), b32(0x33)], 0n, ['wss://r.example']);
  const T = 0x0102030405060708n;
  const hashes = { equivocation: b32(1), noQuorum: b32(2), finality: b32(3), slashing: b32(4) };
  const shapes = {
    bare: { startDeadlineTicks: undefined }, deadline: {}, series: { seriesId: b32(7), roundIndex: 3 }, creator: { creatorPubkey: b32(9) },
    rules: { rules: { ...hashes, disconnect: 0, claimWindowDays: 1, bondMinGameVerifySats: 1n, bondMinSettlementSats: 1n } },
    source: { sourceRoundId: b32(8) }, kind: { marketKind: 'book' }, question: { event: { question: 'q?', outcomes: ['a', 'b'], resolveAtMs: 1n } },
  };
  const written = new Set();
  for (const protocolVersion of SUPPORTED_PROTOCOL_VERSIONS) {
    for (const [name, over] of Object.entries(shapes)) {
      let bytes;
      // a version that does not have the field yet refuses it
      try { bytes = encodeRoundContract({ ...base, ...over, protocolVersion, committeeTimeMs: T }); } catch { continue; }
      written.add(name);
      assert.equal(decodeRoundContract(bytes).committeeTimeMs, T);
      putRound(db, 1, bytes);
      assert.equal(round.unassignedRounds(T).length, 1, `${name} at version ${protocolVersion}`);
      assert.equal(round.unassignedRounds(T + 1n).length, 0, `${name} at version ${protocolVersion}`);
      db.prepare('DELETE FROM rounds').run();
    }
    assert.doesNotThrow(() => encodeRoundContract({ ...base, protocolVersion }), `version ${protocolVersion} was not tried`);
  }
  assert.deepEqual([...written].sort(), Object.keys(shapes).sort(), 'a shape was never written');
  db.close();
});

test('#5530 the rounds kept are the former query\'s: at the ten minute edge, with and without signer nodes, and rows that do not decode', () => {
  const db = openStore(':memory:'), round = new Round(db);
  const now = 1700000000000n;
  const base = contractFor([b32(0x11), b32(0x33)], 0n, ['wss://r.example']);
  const at = (committeeTimeMs) => encodeRoundContract({ ...base, committeeTimeMs });
  const good = at(now);
  const contracts = [at(now - 86400000n), at(now - 600001n), at(now - 600000n), at(now - 599999n), good, at(now + 86400000n), at(1n),
    new Uint8Array(0), Uint8Array.of(1), good.slice(0, 269), good.slice(0, 273), good.slice(0, 277), new Uint8Array(400).fill(255),
    new Uint8Array(400), 'no blob', 12345];
  contracts.forEach((c, i) => {
    putRound(db, i, c);
    putRound(db, 100 + i, c);
    db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(storedId(100 + i), b32(0x11));
  });
  // server.js's own test of each row
  const kept = (rows, t) => rows.filter((r) => {
    let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { return false; }
    return t <= c.committeeTimeMs + 600000n;
  }).map((r) => toHex(new Uint8Array(r.round_id))).sort();
  const former = () => db.prepare('SELECT round_id, contract FROM rounds r WHERE NOT EXISTS (SELECT 1 FROM signer_nodes s WHERE s.round_id = r.round_id)').all();
  assert.equal(kept(former(), now).length, 4);
  for (const stage of ['as opened', 'analyzed']) {
    if (stage === 'analyzed') db.exec('ANALYZE');
    for (const t of [0n, 1n, 600001n, now, now + 1n, now + 90000000n]) {
      assert.deepEqual(kept(round.unassignedRounds(t - 600000n), t), kept(former(), t), `${stage}, at ${t}`);
    }
  }
  db.close();
});

test('#5530 a start reads no row of an unsigned round long past its committee time, and asks signer_nodes only after the time', async () => {
  const slot = bondedChainSlot(lockPort());
  const db = openStore(':memory:');
  const now = BigInt(Date.now());
  // entries still ahead, so no prune takes a row before the read
  const base = { ...contractFor([b32(0x11), b32(0x33)], 0n, ['wss://r.example']), startTimeMs: now + 3600000n, entryCloseMs: now + 3720000n };
  for (let i = 0; i < 62; i++) putRound(db, i, encodeRoundContract({ ...base, committeeTimeMs: i < 60 ? now - 3600000n - BigInt(i) : now + BigInt(i) }));
  const prepare = db.prepare, handed = [];
  let asked = null;
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/signer_nodes s WHERE/.test(sql)) return st;
    return { all: (...a) => { asked = { sql, a }; const rows = st.all(...a); handed.push(rows.length); return rows; } };
  };
  const d = await serve(db, { plugins: HOSTED, port: 0, stakeLocks: slot.port, funded: () => true, chainFor: () => undefined,
    randomnessFor: () => undefined, claimKeyFor: () => new Uint8Array(33).fill(2) });
  try {
    for (const stop = Date.now() + 20000; !handed.length && Date.now() < stop;) await new Promise((r) => setTimeout(r, 10));   // read once the seat listens (kanban #6008)
    assert.deepEqual(handed, [2]);
    const code = prepare(`EXPLAIN ${asked.sql}`).all(...asked.a).map((r) => r.opcode);
    assert.ok(code.indexOf('Function') >= 0 && code.indexOf('Function') < code.indexOf('SeekGE'), `the time is not read first: ${code.join(' ')}`);
  } finally { await d.close(); }
});
