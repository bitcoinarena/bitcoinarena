// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1093 (the devnet theft, 2026-12-07): three of four guardians spent their federation's reserve; every seat raised and confirmed the
// unbacked-spend alarm, and no guardian's bond was ever started - theft-evidence.js built no proof for an unbacked spend ("not wired on a seat
// yet"), so theftSlashes listed nothing. The evidence is now the spend watch's spend, the spending transaction and the sessions from the one that
// created the reserve outpoint, and the proof it makes is the one theft-slash.js decodes and checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { theftTools } from '../src/theft-evidence.js';
import { encodeTheftProof, decodeTheftProof, theftVerifyInput } from '../../arena-protocol/src/theft-slash.js';

const FED = 'ab'.repeat(32), SPEND = 'ee'.repeat(32), RESERVE = `${'cc'.repeat(32)}:0`;
const SESSIONS = ['00', '01', '02', '03', '04'];   // session 2 pegged the reserve output in
function fakeSpawn(calls) {
  return (bin, args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    let input = '';
    c.stdin = { end: (s) => { if (s) input += s; setImmediate(() => {
      const mode = args[args.indexOf('--mode') + 1];
      calls.push({ mode, args, input });
      if (mode === 'session-export') {
        const out = args[args.indexOf('--out') + 1], to = Number(args[args.indexOf('--to') + 1]);
        writeFileSync(out, JSON.stringify({ federationId: FED, config: 'c0ffee', firstSession: 0, sessions: SESSIONS.slice(0, to + 1) }));
        c.stdout.emit('data', `${JSON.stringify({ mode, out })}\n`);
      } else if (mode === 'theft-verify') {
        const j = JSON.parse(input);
        c.stdout.emit('data', `${JSON.stringify({ mode, federationMatches: true, sessions: j.sessions.length, verified: j.sessions.length, unverified: [], firstSession: j.firstSession,
          lastSession: j.firstSession + j.sessions.length - 1, signedPegOutTxids: [], outpointCreatedAt: j.reserve === RESERVE ? 2 : null, coversHeight: 380 })}\n`);
      }
      c.emit('close', 0);
    }); } };
    return c;
  };
}

test('an unbacked spend: the evidence carries the spend, the reserve outpoint and the sessions from the one that created it; the proof decodes and verifies', async () => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), 'theft-1093-'));
  const t = theftTools({ bin: '/stake-lock', dirOf: () => dir, spawn: fakeSpawn(calls),
    spendOf: async (fid, alarm) => (fid === FED && alarm.txid === SPEND ? { outpoint: RESERVE, height: 370 } : null),
    lastSessionOf: async () => 4, rawTxOf: async (txid) => (txid === SPEND ? Uint8Array.from([1, 2, 3]) : null) });
  const ev = await t.theftEvidenceOf(FED, { federation: FED, kind: 'unbacked-spend', height: 370, txid: SPEND, state: 'CONFIRMED' });
  assert.ok(ev, 'an unbacked spend has evidence');
  assert.equal(ev.mark.kind, 'unbacked-spend');
  assert.deepEqual([ev.mark.height, ev.mark.session, ev.firstSession, ev.sessions.length], [370, 4, 2, 3], 'sessions 2..4: from the one that created the outpoint to the last audited');
  assert.deepEqual([Buffer.from(ev.reserve.txid).toString('hex'), ev.reserve.vout], ['cc'.repeat(32), 0]);
  assert.deepEqual([...ev.spendTx], [1, 2, 3]);
  const p = decodeTheftProof(encodeTheftProof({ federationId: Buffer.from(FED, 'hex'), nodePubkey: new Uint8Array(32).fill(7), txid: new Uint8Array(32).fill(9), vout: 0, record: new Uint8Array([5]), ...ev }));
  const input = theftVerifyInput(p);
  assert.deepEqual([input.firstSession, input.sessions.length, input.spendTxid, input.reserve], [2, 3, SPEND, RESERVE], 'the judge verifies exactly those sessions, spend and outpoint');
  assert.deepEqual(calls.map((c) => c.mode), ['session-export', 'theft-verify']);
});

test('an unbacked spend with no spend watch row, or sessions short of the spend, has no evidence yet (asked again later)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theft-1093-'));
  const none = theftTools({ bin: '/stake-lock', dirOf: () => dir, spawn: fakeSpawn([]), spendOf: async () => null, lastSessionOf: async () => 4, rawTxOf: async () => Uint8Array.from([1]) });
  assert.equal(await none.theftEvidenceOf(FED, { kind: 'unbacked-spend', height: 370, txid: SPEND }), null);
  const short = theftTools({ bin: '/stake-lock', dirOf: () => dir, spawn: fakeSpawn([]), spendOf: async () => ({ outpoint: RESERVE, height: 390 }), lastSessionOf: async () => 4, rawTxOf: async () => Uint8Array.from([1]) });
  assert.equal(await short.theftEvidenceOf(FED, { kind: 'unbacked-spend', height: 390, txid: SPEND }), null, 'the sessions reach 380, the spend is at 390');
});

// KANBAN #4480: a walletv2 federation's first deposit is its reserve, taken by a WalletInputV0 that names an output index, not the outpoint - the tool
// found no creating session. The reserve's own transaction now travels to the verifier and in the proof, so the tool can match the output's script.
test('#4480: the reserve\'s own transaction goes to the verifier and into the proof, and the judge hands it on', async () => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), 'theft-4480-'));
  const RTX = Uint8Array.from([9, 8, 7]);
  const t = theftTools({ bin: '/stake-lock', dirOf: () => dir, spawn: fakeSpawn(calls),
    spendOf: async () => ({ outpoint: RESERVE, height: 370 }), lastSessionOf: async () => 4,
    rawTxOf: async (txid) => (txid === SPEND ? Uint8Array.from([1, 2, 3]) : txid === 'cc'.repeat(32) ? RTX : null) });
  const ev = await t.theftEvidenceOf(FED, { kind: 'unbacked-spend', height: 370, txid: SPEND });
  assert.equal(JSON.parse(calls.find((c) => c.mode === 'theft-verify').input).reserveTx, '090807', 'the verifier is handed the reserve\'s transaction');
  assert.deepEqual([...ev.reserveTx], [9, 8, 7]);
  const p = decodeTheftProof(encodeTheftProof({ federationId: Buffer.from(FED, 'hex'), nodePubkey: new Uint8Array(32).fill(7), txid: new Uint8Array(32).fill(9), vout: 0, record: new Uint8Array([5]), ...ev }));
  assert.deepEqual([...p.reserveTx], [9, 8, 7]);
  assert.equal(theftVerifyInput(p).reserveTx, '090807');
  const { reserveTx, ...older } = ev; void reserveTx;
  const q = decodeTheftProof(encodeTheftProof({ federationId: Buffer.from(FED, 'hex'), nodePubkey: new Uint8Array(32).fill(7), txid: new Uint8Array(32).fill(9), vout: 0, record: new Uint8Array([5]), ...older }));
  assert.equal(q.reserveTx, undefined, 'a proof without it decodes as before');
});
