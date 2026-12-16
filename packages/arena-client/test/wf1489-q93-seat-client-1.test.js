// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 seat-client 1: secureTranscript (the "your run is safe" gate before the victory screen, §13A client duty) counts
// every distinct spelling in the node list as its own holder. One seat operator whose join link (its frontend) names its one box
// under five spellings answers GET /transcript headers "x-ticks: final, x-transcript-hash: H" five times; the round's honest seats
// do not hold the whole run. The page says the run is safe (5 of 5 holders) and the player may close the tab - but one box holds it.
// SAFE BEHAVIOUR: one box (host) is one holder, as every other seat-counting door of the page counts it (#3350/#3574/#3753):
// spellings of one URL, or paths of one host, never make the run "safe".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secureTranscript } from '../src/transcript-upload.js';
import { encodeTranscript, transcriptHash } from '../../arena-protocol/src/transcript.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(1), EID = b32(2);
const T = { roundId: RID, entryId: EID, batches: [], marks: [] };
const BYTES = encodeTranscript(T), HASH = toHex(transcriptHash(T));
const answer = (ticks, hash = HASH) => ({ ok: true, status: 200,
  headers: { get: (k) => (k === 'x-ticks' ? String(ticks) : k === 'x-transcript-hash' ? hash : null) },
  arrayBuffer: async () => BYTES.buffer.slice(BYTES.byteOffset, BYTES.byteOffset + BYTES.length) });

test('one box under five spellings is not five holders of the run', async () => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'evil.test') return answer(100);          // the one box: says it holds the whole run
    return answer(40);                                     // the round's honest seats: only part of it
  };
  const nodes = ['http://seat1.test', 'http://seat2.test',
    'http://evil.test', 'http://evil.test/', 'http://EVIL.test', 'http://evil.test/a', 'http://evil.test/b'];
  const got = await secureTranscript({ roundId: RID, entryId: EID, nodes, finalTick: 100, fetcher });
  console.log(`  asked ${asked.length} URLs; safe=${got.safe}; holders=${JSON.stringify(got.holders)}; ${got.why}`);
  assert.equal(got.safe, false, `one box under five spellings made the run "safe": ${got.why}`);
});
