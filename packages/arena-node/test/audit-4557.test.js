// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4557 (from wf20 c0-pat-census-1): gap in #4510 - the BUNDLE_MISSING_MS wait is paid once PER forged root, one after another.
//
// hostingCensus walks hostingRootCandidates and stops at the first root not refused; only that root is asked for (verdict -> ensure), and a
// root is refused as missing only after BUNDLE_MISSING_MS (10 min) of asks. A stranger (no bond, no seat) posts ONE transaction carrying a
// 12-byte "ARN D" and k "ARN H" markers of the census's own day, each a random root no seat can serve. Every forged root sorts before the
// honest root (newer day, or same day and lower height), and they are judged strictly one at a time: every census of 41 stays pending for
// k x 10 min - 12 markers freeze committee draws for two hours, 144 for a day.
//
// Safe behaviour stated here: however many forged roots a stranger posts, the census of a 41 round is derivable again within a bounded
// time (here: one hour, six BUNDLE_MISSING_MS) - the forged roots are not judged in series.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput, hostingRoot, HOSTING_VERSION } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook, BUNDLE_MISSING_MS } from '../src/hosting-book.js';
import { hostingCensus } from '../src/roster.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const keyOf = (i) => schnorr.getPublicKey(new Uint8Array(32).fill(i));
const NID = toHex(NETWORK_ID_REGTEST);
const DAY = 20600;

function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...createHash('sha256').update(randomBytes(8)).digest()); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}

test('c0-pat-census-1: k forged hosting roots in one stranger tx must not freeze the 41 census for k x BUNDLE_MISSING_MS', async () => {
  const K = 12;
  const honest = toHex(hostingRoot({ day: DAY, anchor: 90, noStanding: [] }));
  const forged = Array.from({ length: K }, () => toHex(randomBytes(32)));
  const header = (i) => { const h = new Uint8Array(80); new DataView(h.buffer).setUint32(68, (DAY + 1) * 86400 + 3600 + i * 60, true); return h; };
  const view = { firstHeight: 92, blocks: [
    ...Array.from({ length: 8 }, () => ({ transactions: [] })),
    { transactions: [rawTx([hostingMarkerOutput(DAY, honest), dutyMarkerOutput(DAY, 'rps-day')])] },                         // 100: honest
    { transactions: [rawTx([dutyMarkerOutput(0xbeef, 'x'), ...forged.map((r) => hostingMarkerOutput(DAY + 1, r))])] },       // 101: stranger, one tx
    { transactions: [] },
  ].map((b, i) => ({ ...b, header: header(i) })) };
  let now = (DAY + 1) * 86400000 + 3600000;
  const t0 = now;
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: 90, subjects: [], probers: [] }), fetchBundle: async () => null });
  await book.judge(honest, { day: DAY, anchor: 90, noStanding: [], proofs: {} });
  const census = { ok: true, entries: [{ pubkey: keyOf(0x11), txid: new Uint8Array(32).fill(1), vout: 0, bondSats: 100000n }], leaves: [], root: new Uint8Array(32) };
  const contract = { protocolVersion: HOSTING_VERSION, censusHeight: 102, censusConfirmations: 1 };
  const hosting = { verdict: book.verdict, dayMs: 86400000 };
  // the seat derives the census every 30 s (its asks run in the background, as in roster)
  let firstOkMs = null;
  for (let step = 0; step < 6 * 60 * 3; step++) {   // up to 3 hours
    const c = hostingCensus(census, view, contract, hosting);
    if (c.ok) { firstOkMs = now - t0; break; }
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    now += 30000;
  }
  console.log(`${K} forged roots in one tx: census derivable again after ${firstOkMs === null ? 'more than 3 h' : `${Math.round(firstOkMs / 60000)} min`} (BUNDLE_MISSING_MS ${BUNDLE_MISSING_MS / 60000} min)`);
  assert.ok(firstOkMs !== null && firstOkMs <= 6 * BUNDLE_MISSING_MS,
    `the census of a 41 round must be derivable within ${6 * BUNDLE_MISSING_MS / 60000} min however many roots a stranger posts; took ${firstOkMs === null ? '>180' : firstOkMs / 60000} min`);
});
