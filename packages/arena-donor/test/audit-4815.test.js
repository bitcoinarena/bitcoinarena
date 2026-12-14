// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4815 (audit wf20 f0-seat-donate-1, low).
// wf20 f0-seat-donate-1: ONE SEAT PICKS THE DONOR'S INVITE. invitesFromSeats keeps, for a federation the donor's config does not name
// (a successor, a new founding), the invite of the FIRST seat that lists it (out[fid] = out[fid] || r.invite), read from a record that
// is only split, never signature-checked. One malicious seat listed first serves an unsigned record for the real federation R whose
// invite names R but points the donor's client at the operator's own endpoints: the donor joins there (or fails to join) and never
// redeems the dev's donations in R, while every other seat serves the real invite.
// Safe behaviour: an invite one seat alone serves, against what the other answering seats agree on, is not taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invitesFromSeats } from '../src/donor.js';
import { buildFederationRecord, encodeFederationRecord, joinSignedRecord, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';

const b = (n) => new Uint8Array(32).fill(n);
const R = b(0x52), NET = b(0x4e);
const hex = (u) => Buffer.from(u).toString('hex');
const recordHex = (fid, invite) => hex(joinSignedRecord(encodeFederationRecord(buildFederationRecord({ federationId: fid, networkId: NET, invite,
  nominal: 4, guardians: [], height: 100 })), []));
const decode = (h) => splitSignedRecord(Buffer.from(h, 'hex')).record;   // what bin/arena-donor.mjs hands in
const fetcherFor = (answers) => async (url) => { const a = answers[url.replace('/federations', '')]; if (!a) throw new Error('down'); return { json: async () => a }; };
// both invites name federation R (as a Fedimint invite carries its federation id); only the endpoints differ
const federationIdOf = (inv) => hex(R) + (inv ? '' : 'x');

test('one seat listed first does not pick the invite the donor joins, against two seats serving the real one', async () => {
  const answers = {
    'http://evil': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11-R-at-wss://evil.example') }] },
    'http://seat-2': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11-R-real') }] },
    'http://seat-3': { federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, 'fed11-R-real') }] },
  };
  const invites = await invitesFromSeats({ seats: Object.keys(answers), fetcher: fetcherFor(answers), decode, states: {}, federationIdOf });
  console.log(`  FACTS: invite the donor takes for R = ${invites[hex(R)]}`);
  assert.notEqual(invites[hex(R)], 'fed11-R-at-wss://evil.example', 'the donor joins federation R through the invite one unsigned seat answer chose');
});

// kanban #4815: an invite one seat alone serves is not taken (the one seat of a one-seat list is); three seats each serving a different
// invite pick none; two seats serving the real invite are enough when nothing else is served as often
test('kanban #4815: a lone seat\'s invite, a three-way split and a tie pick nothing; two agreeing seats and a one-seat list do', async () => {
  const one = (inv) => ({ federations: [{ federation: hex(R), status: 'OPEN', record: recordHex(R, inv) }] });
  const run = (answers, seats = Object.keys(answers), want = 3) => invitesFromSeats({ seats, fetcher: fetcherFor(answers), decode, federationIdOf, want });
  assert.equal((await run({ 'http://a': one('fed11-R-x') }, ['http://a', 'http://b', 'http://c']))[hex(R)], undefined, 'one of three seats');
  assert.equal((await run({ 'http://a': one('i1'), 'http://b': one('i2'), 'http://c': one('i3') }))[hex(R)], undefined, 'three-way split');
  assert.equal((await run({ 'http://a': one('i1'), 'http://b': one('i1'), 'http://c': one('i2'), 'http://d': one('i2') }, undefined, 4))[hex(R)], undefined, 'tie');
  assert.equal((await run({ 'http://a': one('i1'), 'http://b': one('i1') }))[hex(R)], 'i1', 'two agreeing seats');
  assert.equal((await run({ 'http://a': one('i1') }))[hex(R)], 'i1', 'the one seat of a one-seat list');
});
