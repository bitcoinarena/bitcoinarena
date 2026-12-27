// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// a22 n10-pat-gossip-2: ONE SEAT'S GET /reserve-alarms ROW STOPS EVERY CONFIRMATION OF A THEFT. server.js confirmTick joins every seat's rows and calls
// reserveAlarms.confirm, which reads String(x.federation) (and String(st.node)) outside a catch. A row whose federation is {"toString":0,"valueOf":0}
// throws out of confirm before its transition: the alarm stays RAISED at every honest seat, and theftSlashes files only from a CONFIRMED one.
// Safe behaviour: a malformed statement counts for nothing and the honest seats' signed statements confirm the mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReserveAlarms } from '../src/reserve-alarms.js';
import { schnorr } from '../src/schnorr.js';
import { schnorr as noble } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const FED = 'ab'.repeat(32), MARK = { federation: FED, kind: 'inflation', height: 900, session: 9600 };
const sec = (i) => new Uint8Array(32).fill(i), key = (i) => toHex(noble.getPublicKey(sec(i)));
const SEATS = [1, 2, 3, 4, 5].map(key), EVIL = key(5);
const seat = (i) => { const b = createReserveAlarms({ me: key(i), verify: (s, m, k) => schnorr.verify(s, m, k), isSeat: (n) => SEATS.includes(n) }); b.raise(MARK); return b; };
// a seat's GET /reserve-alarms answer over the wire, flattened as server.js confirmTick does
const wire = (j) => { const x = JSON.parse(JSON.stringify(j)); return x.alarms.map((alarm) => ({ node: x.node, alarm })); };
const honest = (i) => wire({ node: key(i), alarms: seat(i).signed((d) => schnorr.sign(d, sec(i))) });
const attempt = (rows) => { const me = seat(1); let threw = null; try { me.confirm(FED, rows); } catch (e) { threw = e; } return { state: me.stateOf(FED), threw }; };

test('control: three honest seats\' statements confirm the mark', () => {
  assert.equal(attempt([...honest(2), ...honest(3), ...honest(4)]).state, 'CONFIRMED');
});

test('one seat\'s malformed row does not keep three honest seats\' statements from confirming a theft', () => {
  const evil = wire({ node: EVIL, alarms: [{ sig: 'aa'.repeat(64), federation: { toString: 0, valueOf: 0 } }] });
  const r = attempt([...honest(2), ...honest(3), ...evil, ...honest(4)]);
  console.log(`  FACTS: state ${r.state}, ${r.threw ? `confirm THREW ${r.threw.message}` : 'no throw'}`);
  assert.equal(r.state, 'CONFIRMED', `the alarm stays ${r.state}: ${r.threw && r.threw.message}`);
});
