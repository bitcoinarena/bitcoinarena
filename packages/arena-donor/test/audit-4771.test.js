// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4771 (wf20 d2-collusion-donate-1): way around the #2767 / feedback #058 fix. invitesFromSeats now needs TWO seats agreeing on a federation's
// state, but the records are still never verified (splitSignedRecord only splits; no signature, census or threshold check). Two colluding
// seats (far below 5-of-7) that answer among the first three serve the same UNSIGNED record "R is DRAINING, successor X" and an unsigned
// "X is OPEN" record whose invite is the attackers' own federation. The honest third seat's OPEN loses 2:1, and bin/arena-donor.mjs then runs
// migrateFromDraining and pays the dev's whole balance in R into federation X, which the attackers' guardians run.
// Safe behaviour: a state that moves money comes only from a record signed by the federation's guardians, never from unsigned bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invitesFromSeats } from '../src/donor.js';
import { buildFederationRecord, encodeFederationRecord, joinSignedRecord, splitSignedRecord, FEDERATION_STATUS } from '../../arena-protocol/src/federation-record.js';

const b = (n) => new Uint8Array(32).fill(n);
const R = b(0x52), X = b(0x58), NET = b(0x4e);
const hex = (u) => Buffer.from(u).toString('hex');
// the bytes any seat can make: a record body with the status it likes and NO guardian signature at all
const recordHex = (fid, invite, successorId = null) => {
  const r = buildFederationRecord({ federationId: fid, networkId: NET, invite, nominal: 4, guardians: [], successorId, height: 100 });
  r.status = successorId ? FEDERATION_STATUS.DRAINING : FEDERATION_STATUS.OPEN;
  return hex(joinSignedRecord(encodeFederationRecord(r), []));
};
const decode = (h) => splitSignedRecord(Buffer.from(h, 'hex')).record;   // exactly what bin/arena-donor.mjs hands in
const fetcherFor = (answers) => async (url) => { const a = answers[url.replace('/federations', '')]; if (!a) throw new Error('down'); return { json: async () => a }; };
const federationIdOf = (inv) => (inv === 'fed11real' ? hex(R) : inv === 'fed11evil' ? hex(X) : null);

test('two colluding seats\' unsigned records do not make R DRAINING towards their own federation X', async () => {
  const evil = { federations: [
    { federation: hex(R), status: 'DRAINING', record: recordHex(R, 'fed11real', X) },
    { federation: hex(X), status: 'OPEN', record: recordHex(X, 'fed11evil') },
  ] };
  const answers = {
    'http://colluder-1': evil,
    'http://colluder-2': evil,
    'http://honest-3': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11real') }] },
    'http://honest-4': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11real') }] },
    'http://honest-5': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11real') }] },
  };
  const states = {};
  const invites = await invitesFromSeats({ seats: Object.keys(answers), fetcher: fetcherFor(answers), decode, states, federationIdOf });
  const st = states[hex(R)], sx = states[hex(X)];
  console.log(`  FACTS: states[R] = ${JSON.stringify(st)}; states[X] = ${JSON.stringify(sx)}; invite of X known: ${!!invites[hex(X)]}`);
  // the donor bin moves the whole balance when: st DRAINING/CRITICAL, st.successor known, and the successor's state OPEN
  const wouldMove = !!(st && ['DRAINING', 'CRITICAL'].includes(st.status) && st.successor && invites[st.successor] && sx && sx.status === 'OPEN');
  assert.ok(!wouldMove, `two colluding seats' unsigned records made R DRAINING towards X with X OPEN: the donor pays the dev's balance in R into X (${JSON.stringify(st)})`);
});

// kanban #4771: a state needs thresholdOf(n) of the n configured seats - the colluders alone (the honest seats down) set nothing, and a real
// drain served by five of seven seats still moves the money
test('kanban #4771: two colluders with the honest seats down set no state; five of seven seats serving a real drain do', async () => {
  const S = b(0x53);
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const evil = { federations: [
    { federation: hex(R), status: 'DRAINING', record: recordHex(R, 'fed11real', X) },
    { federation: hex(X), status: 'OPEN', record: recordHex(X, 'fed11evil') },
  ] };
  const states = {};
  await invitesFromSeats({ seats, fetcher: fetcherFor({ 'http://s1': evil, 'http://s2': evil }), decode, states, federationIdOf });
  assert.deepEqual(states, {}, `two of seven seats set a state: ${JSON.stringify(states)}`);
  const fidOf = (inv) => (inv === 'fed11real' ? hex(R) : inv === 'fed11succ' ? hex(S) : null);
  const real = { federations: [
    { federation: hex(R), status: 'DRAINING', record: recordHex(R, 'fed11real', S) },
    { federation: hex(S), status: 'OPEN', record: recordHex(S, 'fed11succ') },
  ] };
  const answers = Object.fromEntries(seats.slice(0, 5).map((u) => [u, real]));
  const invites = await invitesFromSeats({ seats, fetcher: fetcherFor(answers), decode, states, federationIdOf: fidOf });
  assert.deepEqual(states[hex(R)], { status: 'DRAINING', successor: hex(S) });
  assert.deepEqual(states[hex(S)], { status: 'OPEN', successor: null });
  assert.equal(invites[hex(S)], 'fed11succ');
});
