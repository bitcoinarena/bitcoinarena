// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92 outsider-entry-1: A PAID GAME ROUND (not head-to-head, not a market) TAKES UNBOUNDED FREE LOCKLESS ENTRIES, AND EACH ONE
// MAKES EVERY LATER POST /entry SLOWER. round.js enter() caps lockless entries only inside the head-to-head branch (LOCKLESS_PER_SEAT, #1745);
// in any other paying round a stranger with no sats posts POST /handout + POST /entry with fresh keys, as often as he likes. And for every
// entry the door takes (accepted = false) enter() reads seatedEntriesOf(round) - every entry of the round decoded, its stake_seen and
// stake_lock rows read - to check the session key (#1479/#1597/#3825). So the door's work per entry grows linearly with the round's
// lockless entries, and the honest player's own POST /entry pays it.
// SAFE: lockless entries a stranger posts for free do not grow the cost of an honest player's POST /entry without bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { StatementSync } from 'node:sqlite';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { sha256 } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';

const base = (d) => `http://127.0.0.1:${d.port}`;

async function makeStranger(w, d) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
  const f = pluginForRound(w.c, d.round.plugins);
  const entry = {
    roundId: w.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: rand(32), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n },
    claimKeyAttestationRef: b32(0x9a),
  };
  return { handout: encodeHandout(dealt.handout), entry: encodeEntryContract(entry) };
}

async function postDoor(d, path, body, headers = {}) {
  const r = await fetch(`${base(d)}${path}`, { method: 'POST', body, headers });
  const detail = r.status === 201 ? '' : (await r.text()).slice(0, 120);
  if (r.status === 201) await r.arrayBuffer();
  return `${r.status}${detail ? ':' + detail : ''}`;
}

async function strangerEntry(w, d) {
  const s = await makeStranger(w, d);
  await postDoor(d, '/handout', s.handout);
  return { status: await postDoor(d, '/entry', s.entry) };
}

// Both nodes run in this process: their entry relays and timers execute statements at any moment. Only work in the async context of a
// request carrying the probe's header is counted.
const probing = new AsyncLocalStorage();
const PROBE = { 'x-test-probe': '1' };

// overrides the named properties of target; the returned undo puts each own property back, or removes the override where it was inherited
function override(target, props) {
  const saved = Object.keys(props).map((k) => [k, Object.getOwnPropertyDescriptor(target, k)]);
  Object.assign(target, props);
  return () => { for (const [k, desc] of saved) { if (desc) Object.defineProperty(target, k, desc); else delete target[k]; } };
}

// executions, not prepares: a statement prepared before the probe (in a constructor, or kept by store.js's cache) counts too
async function measureDoor(d, fn) {
  const mine = {};
  const counting = () => probing.getStore() === mine;
  const { run, get, all, iterate } = StatementSync.prototype;
  const origLocks = { stakeLock: d.round.stakeLock, stakeSeen: d.round.stakeSeen, feeLock: d.round.feeLock };
  const entryQueries = new Map();
  let entryReads = 0;
  let rowsReturned = 0;
  let lockReads = 0;
  const record = (stmt, args, isRead) => {
    if (!counting()) return;
    const sql = stmt.sourceSQL;
    if (!/\bentries\b/i.test(sql)) return;
    if (isRead) entryReads++;
    if (!entryQueries.has(sql)) entryQueries.set(sql, args);
  };
  const undoStatements = override(StatementSync.prototype, {
    run(...args) { record(this, args, false); return run.apply(this, args); },
    get(...args) { record(this, args, true); const row = get.apply(this, args); if (row !== undefined && counting()) rowsReturned++; return row; },
    all(...args) { record(this, args, true); const rows = all.apply(this, args); if (counting()) rowsReturned += rows.length; return rows; },
    *iterate(...args) { record(this, args, true); for (const row of iterate.apply(this, args)) { if (counting()) rowsReturned++; yield row; } },
  });
  const undoLocks = override(d.round, Object.fromEntries(Object.entries(origLocks).filter(([, f]) => typeof f === 'function')
    .map(([name, f]) => [name, function (...args) { if (counting()) lockReads++; return f.apply(this, args); }])));
  const { emit } = d.http;
  const undoEmit = override(d.http, { emit: (event, req, ...rest) => probing.run(req?.headers?.['x-test-probe'] ? mine : undefined, () => emit.call(d.http, event, req, ...rest)) });
  let status;
  try {
    status = await fn();
  } finally {
    undoEmit();
    undoStatements();
    undoLocks();
  }
  const entryPlans = [...entryQueries.entries()].map(([sql, args]) =>
    ({ sql, plan: d.round.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => String(r.detail)) }));
  return { status, entryReads, rowsReturned, lockReads, entryPlans };
}

// a plan line visits the whole round when it scans entries, or searches them narrowed by round_id alone; the line names entries by the
// statement's alias (quoted or not) or by one of entries' indexes, whatever their names
const wholeRoundScan = (db, statements) => {
  const indexes = db.prepare("SELECT name FROM pragma_index_list('entries')").all().map((r) => r.name);
  const viaIndex = new RegExp(String.raw`\bINDEX\s+(?:${indexes.join('|') || '(?!)'})(?=\s|$)`, 'i');
  return statements.flatMap(({ sql, plan }) => {
    const aliases = [...sql.matchAll(/(?:\bFROM\b|\bJOIN\b|,)\s*["`[]?entries["`\]]?\s+(?:AS\s+)?["`[]?(\w+)/gi)].map((m) => m[1]);
    const byName = new RegExp(String.raw`\b(?:SCAN|SEARCH)\s+(?:${['entries', ...aliases].join('|')})\b`, 'i');
    const onEntries = (line) => byName.test(line) || viaIndex.test(line);
    const whole = (line) => /\bSCAN\b/i.test(line) || /\(round_id=\?\)\s*$/.test(line);
    return plan.filter((line) => onEntries(line) && whole(line));
  });
};

test('#1489 q92 outsider-entry-1: free lockless entries in a paid game round do not make each later POST /entry scan the round', async () => {
  const w = await lockRound({ n: 2, endMs: testNow() + 1800000 });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    const d0 = w.nodes[0];
    const counts = {};
    const N = Number(process.env.Q92_N || 300);
    for (let i = 0; i < N; i += 25) {
      const got = await Promise.all(Array.from({ length: Math.min(25, N - i) }, () => strangerEntry(w, d0)));
      for (const g of got) counts[g.status] = (counts[g.status] || 0) + 1;
    }
    const stored = d0.round.entriesOf(w.rid).length;
    const probe = await makeStranger(w, d0);
    const handoutWork = await measureDoor(d0, () => postDoor(d0, '/handout', probe.handout, PROBE));
    const entryWork = await measureDoor(d0, () => postDoor(d0, '/entry', probe.entry, PROBE));
    const handouts = d0.round.handoutCount(w.rid);
    const handoutScans = wholeRoundScan(d0.round.db, handoutWork.entryPlans);
    const entryScans = wholeRoundScan(d0.round.db, entryWork.entryPlans);
    console.log('  FACTS (q92 outsider-entry-1):', JSON.stringify({
      N, counts, stored, handouts,
      handoutStatus: handoutWork.status, handoutRows: handoutWork.rowsReturned, handoutLocks: handoutWork.lockReads, handoutScans,
      entryStatus: entryWork.status, entryRows: entryWork.rowsReturned, entryLocks: entryWork.lockReads, entryScans,
    }));
    assert.ok(stored >= N * 0.9, `the stranger's lockless entries were not taken: ${JSON.stringify(counts)}`);
    assert.ok(handouts >= 256, `expected enough handouts (${handouts}) to exercise the loose-handout check`);
    assert.equal(handoutWork.status, '201', `probe POST /handout failed: ${handoutWork.status}`);
    assert.equal(entryWork.status, '201', `probe POST /entry failed: ${entryWork.status}`);
    assert.ok(handoutWork.entryReads >= 1, 'probe POST /handout did not read entries');
    assert.ok(entryWork.entryReads >= 1, 'probe POST /entry did not read entries');
    assert.deepEqual(handoutScans, [], `POST /handout scanned the round's entries: ${JSON.stringify(handoutScans)}`);
    assert.deepEqual(entryScans, [], `POST /entry scanned the round's entries: ${JSON.stringify(entryScans)}`);
    assert.ok(handoutWork.rowsReturned < 50, `POST /handout read ${handoutWork.rowsReturned} rows with ${stored} lockless entries held`);
    assert.ok(entryWork.rowsReturned < 50, `POST /entry read ${entryWork.rowsReturned} rows with ${stored} lockless entries held`);
    assert.ok(entryWork.lockReads < 50, `POST /entry read ${entryWork.lockReads} locks with ${stored} lockless entries held`);
  } finally { await w.close(); }
});
