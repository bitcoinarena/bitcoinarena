// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5525 (a gap in #4621): the drawn round auditor (round-auditor.js auditorNet, and the buildObjectionBundle it calls) read a committee seat's
// GET /audit-run, GET /canonical and a refusal of POST /audit with the bare process fetch - no byte cap - so one seat streaming a padded answer had
// the auditing node hold it whole. SAFE: every answer is read only up to a bound, the seat counts as no answer past it, and the pass goes on to
// audit every round from the other seat. Round 3: the bounds are the protocol's largest honest answers (audit-answers.js), so a padded body
// runs past the widest of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoundAuditor, auditorNet } from '../src/round-auditor.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { auditRunMaxBytes, canonicalMaxBytes } from '../../arena-protocol/src/audit-answers.js';

const MiB = 1024 * 1024;
const SENT = 96 * MiB;
const BLOCK_TICKS = 10800;
// each answer's ceiling for these rounds (committee 1, 10,800 ticks; a refusal is read for its reason only), and the chunks a stream reads ahead
const BOUND = { run: auditRunMaxBytes(1) + 2 * MiB, canonical: canonicalMaxBytes(BLOCK_TICKS) + 2 * MiB, refusal: 2 * MiB };

const pulled = new Map();   // hostile seat -> bytes the auditor pulled from its padded answer
function padded(seat, status, tail) {
  pulled.set(seat, 0);
  const chunk = new Uint8Array(MiB).fill(0x20);
  let sent = 0;
  const body = new ReadableStream({
    pull(ctl) {
      if (sent >= SENT) { ctl.enqueue(new TextEncoder().encode(tail)); ctl.close(); return; }
      sent += chunk.length; pulled.set(seat, pulled.get(seat) + chunk.length); ctl.enqueue(chunk);
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'application/octet-stream' } });
}

const rounds = ['run', 'canonical', 'refusal'].map((hostile, i) => {
  const roundId = new Uint8Array(32).fill(0x31 + i), entryId = new Uint8Array(32).fill(0x41 + i), runId = new Uint8Array(32).fill(0x51 + i);
  return { hostile, roundId, entryId, runId, seats: [`https://hostile-${hostile}.example`, `https://honest-${i}.example`] };
});

async function seat(url, init = {}) {
  const { host, pathname: path } = new URL(url), r = rounds.find((x) => x.seats.some((s) => url.startsWith(s)));
  const hostile = host.startsWith('hostile-') ? r.hostile : null;
  if (path === '/audit-run') {
    if (hostile === 'run') return padded(host, 200, '{"entries":[]}');
    return Response.json({ entries: [{ id: toHex(r.entryId), entry: toHex(r.roundId) + toHex(r.entryId), results: [toHex(r.runId)] }] });
  }
  if (path === '/canonical') return hostile === 'canonical' ? padded(host, 200, '') : new Response(new Uint8Array(64));
  if (path === '/receipts') return new Response(new Uint8Array(16));
  if (path === '/audit' && init.method === 'POST') return hostile === 'refusal' ? padded(host, 400, 'refused') : new Response('', { status: 201 });
  return new Response('not here', { status: 404 });
}

test('kanban #5525: the round auditor reads a seat\'s padded /audit-run, /canonical and refusal only up to a bound, and audits every round', { timeout: 120000 }, async () => {
  const net = auditorNet({
    seatsFor: (rid) => rounds.find((r) => toHex(r.roundId) === toHex(rid)).seats, committeeFor: () => [new Uint8Array(32).fill(9)],
    contractOf: () => ({ protocolVersion: 40, blockTicks: BLOCK_TICKS }), secret: new Uint8Array(32).fill(1), buildBundle: buildObjectionBundle,
    check: async (rid, eid, bundle, signedRunId) => ({ replayedRunId: toHex(signedRunId), replayed: {} }),
    decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: new Uint8Array(32).fill(2) }), entryIdOf: (e) => e.id,
    agreedRunsOf: ({ entries: rows }) => (rows.every((x) => x.results.length) ? { ok: true, runs: rows.map((x) => ({ entryId: x.entryId, runId: x.results[0] })) } : { ok: false }),
    decodeResult: (b) => ({ result: { outcome: 'DELIVERED', score: 5 }, runId: b }), fetcher: seat });
  const auditor = new RoundAuditor({
    selfKey: new Uint8Array(32).fill(7), prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(64), sign: () => new Uint8Array(64),
    due: () => rounds.map((r) => ({ roundId: r.roundId, closeMs: Date.now() + 3600000 })),
    eligibleFor: () => ({ eligible: new Map([[toHex(new Uint8Array(32).fill(7)), 1n]]), total: 1n }), ...net });

  const did = await auditor.pass();
  console.log('  MEASURED:', JSON.stringify({ pulledMiB: Object.fromEntries([...pulled].map(([k, n]) => [k, +(n / MiB).toFixed(1)])), did }));
  assert.equal(pulled.size, 3, 'each hostile seat was asked');
  for (const [host, n] of pulled) assert.ok(n <= BOUND[host.split('-')[1].split('.')[0]], `the auditor pulled ${(n / MiB).toFixed(0)} MiB of ${host}'s padded answer (no cap)`);
  assert.deepEqual(did.map((d) => [d.round, d.audited, d.seats]).sort(), rounds.map((r) => [toHex(r.roundId), 1, r.hostile === 'refusal' ? 1 : 2]).sort(),
    'every round audited from the honest seat');
});
