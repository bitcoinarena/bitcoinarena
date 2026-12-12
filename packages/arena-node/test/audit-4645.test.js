// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4645 (wf20 d0-pat-halt-3, P4 one of k-of-n blocks all): a drawn auditor (round-auditor.js auditorNet.entriesFor) asked the round's seats in
// order for GET /audit-run and stopped at the FIRST answer that read: a seat listed first that stripped one entry's signed results made it answer null
// ("not all agreed yet") every pass until the round was late; one that left an entry out had it audit a subset every honest seat refuses.
// SAFE: the auditor takes the union of every answering seat's entries and signed results; one seat's lone entry with no agreed run is left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditorNet } from '../src/round-auditor.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const roundId = new Uint8Array(32).fill(0x31);
const entries = [1, 2, 3].map((i) => ({ id: new Uint8Array(32).fill(0x40 + i), run: new Uint8Array(32).fill(0x50 + i) }));
const entryHex = (e) => toHex(roundId) + toHex(e.id);
const honest = { entries: entries.map((e) => ({ id: toHex(e.id), entry: entryHex(e), results: [toHex(e.run)] })) };
const stripped = { entries: honest.entries.map((x, i) => (i === 1 ? { ...x, results: [] } : x)) };
const omitted = { entries: honest.entries.filter((x, i) => i !== 1) };
const bogus = { entries: [...honest.entries, { id: 'ff'.repeat(32), entry: toHex(roundId) + 'ff'.repeat(32), results: [] }] };
// the stub stands in for verifiedFinal's 5-of-7 count: an entry agrees when it has a result
const agreedRunsOf = ({ entries: rows }) => {
  const runs = [];
  for (const r of rows) { if (!r.results.length) return { ok: false, why: `entry ${toHex(r.entryId).slice(0, 16)} has no agreed run yet` }; runs.push({ entryId: r.entryId, runId: r.results[0] }); }
  return { ok: true, runs };
};

const netWith = (hostile, asked = []) => auditorNet({
  seatsFor: () => ['https://hostile.example', 'https://honest-1.example', 'https://honest-2.example'], committeeFor: () => [new Uint8Array(32).fill(9)],
  contractOf: () => ({ protocolVersion: 40 }), check: async () => null, secret: new Uint8Array(32).fill(1), buildBundle: async () => null,
  decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: new Uint8Array(32) }), entryIdOf: (e) => e.id,
  agreedRunsOf, decodeResult: (b) => ({ result: {}, runId: b }),
  fetcher: async (url) => { asked.push(url); return { status: 200, json: async () => (url.startsWith('https://hostile.example') ? hostile : honest) }; } });

const same = (got) => {
  assert.ok(got, 'the auditor stopped at the first seat\'s answer');
  assert.deepEqual(got.map((r) => [toHex(r.entryId), toHex(r.runId)]).sort(), entries.map((e) => [toHex(e.id), toHex(e.run)]));
};

test('kanban #4645: one seat\'s stripped GET /audit-run answer does not keep the drawn auditor from the round\'s other seats', async () => {
  const asked = [];
  const got = await netWith(stripped, asked).entriesFor(roundId);
  console.log('  MEASURED:', JSON.stringify({ asked: asked.map((u) => new URL(u).host), runs: got ? got.length : null }));
  same(got);
});

test('kanban #4645: one seat leaving an entry out does not shrink the audited set', async () => {
  same(await netWith(omitted).entriesFor(roundId));
});

test('kanban #4645: one seat adding an entry nobody signed does not hold the round', async () => {
  same(await netWith(bogus).entriesFor(roundId));
});

test('kanban #4645: an entry every seat lists with no agreed run still waits', async () => {
  const net = auditorNet({ seatsFor: () => ['https://a.example', 'https://b.example'], committeeFor: () => [new Uint8Array(32).fill(9)],
    contractOf: () => ({ protocolVersion: 40 }), check: async () => null, secret: new Uint8Array(32).fill(1), buildBundle: async () => null,
    decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: new Uint8Array(32) }), entryIdOf: (e) => e.id,
    agreedRunsOf, decodeResult: (b) => ({ result: {}, runId: b }), fetcher: async () => ({ status: 200, json: async () => stripped }) });
  assert.equal(await net.entriesFor(roundId), null);
});
