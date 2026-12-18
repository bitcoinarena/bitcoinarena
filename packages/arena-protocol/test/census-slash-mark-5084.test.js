// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5084: census.js read the SLASH mark's OP_RETURN with its own hand-written shape check. It now reads it through the one
// arbitration-commitment parser (arbitrationCommitmentsIn) - and must judge EVERY input exactly as before (no consensus change).
// The reference below is the old inline loop, kept verbatim; the new reader is compared with it over valid and malformed outputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slashMarkOf } from '../src/census.js';
import { slashMark, readSlashMark, SLASH_OFFENCE_CODE } from '../src/served-file.js';
import { arbitrationCommitment, arbitrationCommitmentIn, arbitrationCommitmentsIn } from '../src/arbitration-tx.js';

// The census reading before #5084 (census.js barredByMarks), verbatim.
function oldCensusMark(outputs) {
  let mark = null;
  for (const o of outputs) {
    const sc = o.script;
    if (!sc || sc[0] !== 0x6a || sc.length !== 2 + sc[1] || sc[1] < 36) continue;
    mark = readSlashMark(sc.subarray(2 + 36));
    if (mark) break;
  }
  return mark;
}
// arbitrationCommitmentIn before #5084, verbatim.
function oldCommitmentIn(outputs) {
  for (const o of outputs || []) {
    const s = o.script;
    if (!s || s[0] !== 0x6a || s.length < 2 + 36 || s[1] < 36 || s.length !== 2 + s[1]) continue;
    const b = s.subarray(2);
    return { proofId: b.subarray(0, 32), slashHeight: ((b[32] << 24) | (b[33] << 16) | (b[34] << 8) | b[35]) >>> 0, hint: b.subarray(36) };
  }
  return null;
}

const hex = (b) => Buffer.from(b).toString('hex');
const norm = (m) => (m ? { offence: m.offence, key: hex(m.key) } : null);
const normC = (c) => (c ? { proofId: hex(c.proofId), slashHeight: c.slashHeight, hint: hex(c.hint) } : null);

let seed = 5084;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
const bytes = (n) => Uint8Array.from({ length: n }, () => rnd(256));
const key = () => bytes(32);
const markOut = (offence = SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE, k = key()) => arbitrationCommitment(bytes(32), rnd(900000), slashMark({ offence, key: k }));

// Every kind of output a block can carry next to (or instead of) a mark: valid ones and malformed ones.
function anyOutput() {
  switch (rnd(14)) {
    case 0: return markOut();
    case 1: return markOut(rnd(256));                                                          // another offence code
    case 2: return arbitrationCommitment(bytes(32), rnd(900000), bytes(rnd(45)));               // a commitment, no mark
    case 3: { const s = markOut().script.slice(); s[2 + 36] ^= 1; return { value: 0n, script: s }; }   // prefix broken
    case 4: { const s = markOut().script; return { value: 0n, script: s.subarray(0, s.length - 1 - rnd(3)) }; } // truncated
    case 5: { const s = markOut().script; return { value: 0n, script: Uint8Array.from([...s, rnd(256)]) }; }   // trailing byte
    case 6: { const s = markOut().script.slice(); s[1] = s[1] + 1 + rnd(4); return { value: 0n, script: s }; } // push length lies
    case 7: { const s = markOut().script.slice(); s[0] = 0x6b; return { value: 0n, script: s }; }  // not OP_RETURN
    case 8: { const h = slashMark({ key: key() }); return { value: 0n, script: Uint8Array.from([0x6a, 0x4c, 36 + h.length, ...bytes(36), ...h]) }; } // OP_PUSHDATA1 form
    case 9: return { value: 0n, script: Uint8Array.from([0x6a, ...bytes(rnd(40))]) };          // short OP_RETURN
    case 10: return { value: 1000n, script: Uint8Array.from([0x51, 0x20, ...bytes(32)]) };     // P2TR
    case 11: return { value: 0n, script: new Uint8Array(0) };                                  // empty script
    case 12: return { value: 0n, script: null };                                               // no script
    default: { const s = markOut().script.slice(); s[1] = 35; return { value: 0n, script: s.subarray(0, 37) }; } // push < 36
  }
}

test('#5084: the census reads the slash mark exactly as before, over valid and malformed outputs (no consensus change)', () => {
  let marked = 0, total = 0;
  for (let i = 0; i < 20000; i++) {
    const outputs = Array.from({ length: rnd(5) }, anyOutput);
    const want = norm(oldCensusMark(outputs));
    assert.deepEqual(norm(slashMarkOf(outputs)), want, `case ${i}`);
    assert.deepEqual(normC(arbitrationCommitmentIn(outputs)), normC(oldCommitmentIn(outputs)), `commitment case ${i}`);
    if (want) marked++;
    total++;
  }
  assert.ok(marked > 1000 && marked < total, `both marked and unmarked cases are covered (${marked}/${total})`);
});

test('#5084: a mark behind a commitment that is no mark still bars - the census looks past it (the first-commitment reading would not)', () => {
  const k = key();
  const outputs = [arbitrationCommitment(bytes(32), 7, bytes(4)), markOut(SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE, k)];
  assert.equal(hex(slashMarkOf(outputs).key), hex(k));
  assert.equal(oldCensusMark(outputs) && hex(oldCensusMark(outputs).key), hex(k));
  // arbitrationCommitmentIn takes only the first commitment: switching barredByMarks to it (the card's suggested remedy) would change
  // this verdict - that needs a protocol version, so the census keeps its "first mark" reading.
  assert.equal(readSlashMark(arbitrationCommitmentIn(outputs).hint), null);
  assert.equal([...arbitrationCommitmentsIn(outputs)].length, 2);
});

test('#5084: a single well-formed mark and no outputs', () => {
  const k = key();
  assert.equal(hex(slashMarkOf([markOut(SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE, k)]).key), hex(k));
  assert.equal(slashMarkOf([]), null);
  assert.equal(slashMarkOf(undefined), oldCommitmentIn(undefined));
});
