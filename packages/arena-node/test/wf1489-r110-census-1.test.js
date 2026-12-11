// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r110 census-1: a stranger's bare "ARN D" + "ARN H" transaction governs every protocol-41 census.
//
// governingHostingRoot takes the newest DAY of any transaction that carries a hosting marker beside any 12-byte "ARN D" duty marker - no
// creator, no series, no duty draw is checked (the #1372 pattern, here for the hosting root). A stranger with no bond posts one transaction:
// OP_RETURN "ARN" 'D' (any slot) and OP_RETURN "ARN" 'H' || day = far future || a random root. From then on that marker is "the newest" for
// every census height above it; no seat holds (or can ever fetch) a bundle for its root, so the seat's real hosting book answers "not yet"
// forever and roster.hostingCensus answers { ok: false, pending } for every round of 41: the whole 2.0 network stops drawing committees.
//
// Safe behaviour stated here: a hosting marker no duty poster wrote does not displace the honest duty posting's root; the census of a 41
// round stays derivable (the honest root governs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput, hostingRoot, governingHostingRoot, HOSTING_VERSION } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';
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

test('r110-census-1: a stranger\'s bare duty+hosting marker must not take the honest root\'s place and freeze every 41 census', async () => {
  // the honest duty posting of DAY: root over an empty no-standing set; its bundle is held by the seat
  const honest = toHex(hostingRoot({ day: DAY, anchor: 90, noStanding: [] }));
  // the stranger: no bond, one transaction, a "duty marker" of any slot and a hosting marker of a day far ahead, root of nothing
  const forged = toHex(randomBytes(32));
  // (kanban #4510: the view carries its headers, as a seat's does - the census's own day bounds the days a marker may name)
  const header = (i) => { const h = new Uint8Array(80); new DataView(h.buffer).setUint32(68, (DAY + 1) * 86400 + 3600 + i * 60, true); return h; };
  const view = { firstHeight: 92, blocks: [
    ...Array.from({ length: 8 }, () => ({ transactions: [] })),                                                                // 92-99
    { transactions: [rawTx([hostingMarkerOutput(DAY, honest), dutyMarkerOutput(DAY, 'rps-day')])] },                          // 100: honest
    { transactions: [rawTx([hostingMarkerOutput(DAY + 100000, forged), dutyMarkerOutput(0xdead, 'nothing')])] },              // 101: stranger
    { transactions: [] },                                                                                                      // 102
  ].map((b, i) => ({ ...b, header: header(i) })) };
  const gov = governingHostingRoot(view, 102, { censusDay: DAY + 1 });
  console.log(`governing root at 102: day ${gov && gov.day} root ${gov && gov.root.slice(0, 16)} (honest ${honest.slice(0, 16)}, forged ${forged.slice(0, 16)})`);

  // the seat's real hosting book: it holds the honest bundle; the forged root is fetched from the seats and nobody has it
  const now = DAY * 86400000 + 3600000;
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: 90, subjects: [], probers: [] }), fetchBundle: async () => null });
  await book.judge(honest, { day: DAY, anchor: 90, noStanding: [], proofs: {} });
  const entries = [{ pubkey: keyOf(0x11), txid: new Uint8Array(32).fill(1), vout: 0, bondSats: 100000n }];
  const census = { ok: true, entries, leaves: [], root: new Uint8Array(32) };
  const contract = { protocolVersion: HOSTING_VERSION, censusHeight: 102, censusConfirmations: 1 };
  let c = hostingCensus(census, view, contract, { verdict: book.verdict, dayMs: 86400000 });
  await new Promise((r) => setTimeout(r, 50));
  c = hostingCensus(census, view, contract, { verdict: book.verdict, dayMs: 86400000 });
  console.log(`census of a 41 round at 102: ok=${c.ok} pending=${!!c.pending} why=${c.why || '-'}`);

  assert.equal(gov && gov.root, honest, 'a marker no duty poster wrote (stranger, one tx) must not govern the census');
  assert.equal(c.ok, true, 'the census of a protocol-41 round must stay derivable after a stranger posts a bare marker');
});

test('r110-census-1 (kanban #4510): a stranger\'s marker of the census day whose root no seat serves is passed over after BUNDLE_MISSING_MS', async () => {
  const honest = toHex(hostingRoot({ day: DAY, anchor: 90, noStanding: [] }));
  const forged = toHex(randomBytes(32));
  const header = (i) => { const h = new Uint8Array(80); new DataView(h.buffer).setUint32(68, (DAY + 1) * 86400 + 3600 + i * 60, true); return h; };
  const view = { firstHeight: 92, blocks: [
    ...Array.from({ length: 8 }, () => ({ transactions: [] })),
    { transactions: [rawTx([hostingMarkerOutput(DAY, honest), dutyMarkerOutput(DAY, 'rps-day')])] },
    { transactions: [rawTx([hostingMarkerOutput(DAY + 1, forged), dutyMarkerOutput(DAY + 1, 'rps-day')])] },   // the census's own day: a candidate
    { transactions: [] },
  ].map((b, i) => ({ ...b, header: header(i) })) };
  let now = (DAY + 1) * 86400000 + 3600000;
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: 90, subjects: [], probers: [] }), fetchBundle: async () => null });
  await book.judge(honest, { day: DAY, anchor: 90, noStanding: [], proofs: {} });
  const entries = [{ pubkey: keyOf(0x11), txid: new Uint8Array(32).fill(1), vout: 0, bondSats: 100000n }];
  const census = { ok: true, entries, leaves: [], root: new Uint8Array(32) };
  const contract = { protocolVersion: HOSTING_VERSION, censusHeight: 102, censusConfirmations: 1 };
  const hosting = { verdict: book.verdict, dayMs: 86400000 };
  assert.equal(hostingCensus(census, view, contract, hosting).pending, true, 'not yet judged: pending at first');
  for (let i = 0; i < 4; i++) { await book.ensure(forged); now += 240000; }
  const c = hostingCensus(census, view, contract, hosting);
  assert.equal(c.ok, true, c.why);
  assert.equal(c.hosting && c.hosting.root, honest, 'the honest root governs once the forged one is refused as missing');
});
