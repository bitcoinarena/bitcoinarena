// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3921 (RULED 2026-11-28, spec comment 11941): a protocol version number means one rule set on every build. 27..39 are the 1.9
// line's and run none of 2.0's own rules; those (22-26 and the Arena lock, and the entry proof) are 40; 22..26 are read as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_PROTOCOL_VERSIONS, TWO_ZERO_VERSION, runsTwoZeroRule, acksSettlement, settlesOnRerun, noQuorumGoesToRerun,
  PRESENCE_VERSION, AUDITOR_VERSION, SOURCE_HOSTS_VERSION, STALL_VERSION, CUSTODY_GATEWAY_VERSION } from '../src/constants.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { seatingListsPresent } from '../src/seating.js';
import { dropsAbsent } from '../src/presence.js';
import { stallsOut } from '../src/stall.js';
import { hasHeartbeats } from '../src/heartbeat.js';
import { namedClaims, NAMED_CLAIM_VERSION } from '../src/arena-lock.js';
import { requiresEntryProof, ENTRY_PROOF_VERSION } from '../src/entry-proof.js';

const at = (v, extra = {}) => ({ protocolVersion: v, ...extra });
const ONE_NINE = [27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 39];

test('40 is spoken, and the 22..26 numbers stay readable beside it', () => {
  assert.equal(TWO_ZERO_VERSION, 40);
  for (const v of [22, 23, 24, 25, 26, 40]) assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(v), `${v}`);
});

test('the gate: v in since..26 or v >= 40, never a 1.9 number', () => {
  for (const since of [22, 23, 24, 25, 26]) {
    for (let v = 1; v < since; v++) assert.equal(runsTwoZeroRule(v, since), false, `${v} < ${since}`);
    for (let v = since; v <= 26; v++) assert.equal(runsTwoZeroRule(v, since), true, `${v} in ${since}..26`);
    for (const v of ONE_NINE) assert.equal(runsTwoZeroRule(v, since), false, `${v} is 1.9's`);
    for (const v of [40, 41, 55]) assert.equal(runsTwoZeroRule(v, since), true, `${v} >= 40`);
  }
  assert.equal(runsTwoZeroRule(null, 22), false); assert.equal(runsTwoZeroRule(undefined, 22), false); assert.equal(runsTwoZeroRule(22.5, 22), false);
});

test('a v33 round runs none of the 22 rules (no seen list, no signed seating, no acks, no re-run, no absence)', () => {
  for (const v of ONE_NINE) {
    const c = at(v);
    assert.equal(seatingListsPresent(c), false, `seating ${v}`); assert.equal(dropsAbsent(c), false, `absent ${v}`);
    assert.equal(acksSettlement(c), false, `ack ${v}`); assert.equal(settlesOnRerun(c), false, `rerun ${v}`); assert.equal(noQuorumGoesToRerun(c), false, `noq ${v}`);
    assert.equal(requiresEntryProof(c), false, `entry proof ${v}`);
  }
});

test('a v40 round and a 2.0 round already written at 22 run them, as before', () => {
  for (const v of [22, 26, 40, 41]) {
    const c = at(v);
    assert.equal(seatingListsPresent(c), true, `${v}`); assert.equal(dropsAbsent(c), true, `${v}`);
    assert.equal(acksSettlement(c), true, `${v}`); assert.equal(settlesOnRerun(c), true, `${v}`); assert.equal(noQuorumGoesToRerun(c), true, `${v}`);
  }
  assert.equal(requiresEntryProof(at(40)), true); assert.equal(ENTRY_PROOF_VERSION, 40);
});

test('the Arena lock is 40 only: a 27..39 round locks stock LNv2 on regtest and mainnet', () => {
  assert.equal(NAMED_CLAIM_VERSION, 40);
  for (const v of [22, 26, ...ONE_NINE]) assert.equal(namedClaims(at(v, { networkId: NETWORK_ID_REGTEST, censusHeight: 300 })), false, `regtest ${v}`);
  assert.equal(namedClaims(at(40, { networkId: NETWORK_ID_REGTEST, censusHeight: 300 })), true, 'regtest 40');
});

test('stall and heartbeat gates follow the same rule', () => {
  for (const v of ONE_NINE) { assert.equal(stallsOut(at(v)), false); assert.equal(hasHeartbeats(at(v, { startTimeMs: 1n })), false); }
  assert.equal(runsTwoZeroRule(26, STALL_VERSION) && runsTwoZeroRule(40, STALL_VERSION), true);
  assert.equal(runsTwoZeroRule(23, SOURCE_HOSTS_VERSION) && !runsTwoZeroRule(33, SOURCE_HOSTS_VERSION), true);
  assert.equal(runsTwoZeroRule(22, CUSTODY_GATEWAY_VERSION) && !runsTwoZeroRule(36, AUDITOR_VERSION) && runsTwoZeroRule(40, PRESENCE_VERSION), true);
});
