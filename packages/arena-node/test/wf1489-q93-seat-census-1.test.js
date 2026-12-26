// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 seat-census-1 (angle: one malicious seat operator). One seated member M of an RPS table goes silent at a check-in (no PRESENT,
// its address does not answer): the check-in seats a reserve in its place (kanban #1020). A later round of the table that already took
// entries keeps the seats it had (seatedAt, #1020 / #2564: the money on it keeps its committee) - GET /committee, the signer nodes and
// the settlement name the OLD seats. But the seating door (GET /seating?round=<table>&at=<that round>, agent.certOf / certRoundOf) serves
// the NEW check-in certificate for it (seatRoundOf ignores entries). A client checks that certificate, derives the new committee, finds
// every seat's /committee naming another one and refuses the round: nobody can join a round that already holds a waiting player's stake.
//
// SAFE BEHAVIOUR: for a round, the certificate the seat's door serves seats exactly the nodes the seat itself counts for that round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate, decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');

test('a table round that took entries before a check-in: the seating door serves the certificate of the seats the seat counts for it', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const series = new Uint8Array(32).fill(0x7e);
  const base = { ...contractFor([]), gameId: RPS_V2, protocolVersion: 2, seriesId: series, nodes: [], gameVerifySlots: 7, settlementSlots: 7 };
  const Q = 900000n, period = 8000n, t0 = 100n * Q;
  const c0 = { ...base, roundIndex: 0, startTimeMs: t0, entryCloseMs: t0 + 600000n };
  const index = Number(Q / period) + 1;                       // the first round of the next quarter: a check-in
  const cIn = { ...base, roundIndex: index, startTimeMs: t0 + BigInt(index) * period, entryCloseMs: t0 + BigInt(index) * period + 600000n };
  const cAfter = { ...base, roundIndex: index + 3, startTimeMs: t0 + BigInt(index + 3) * period, entryCloseMs: t0 + BigInt(index + 3) * period + 600000n };
  const seat7 = nodes.slice(0, 7);
  const rows = new Map();
  const entries = new Map();
  for (const c of [c0, cIn, cAfter]) { const id = roundIdOf(c); rows.set(toHex(id), encodeRoundContract(c)); db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(id, encodeRoundContract(c)); }
  const rid0 = roundIdOf(c0), ridIn = roundIdOf(cIn), ridAfter = roundIdOf(cAfter);
  // round index+3 took a waiting player's entry under the table's first seating: its stored contract names those 7 seats (seatDrawFree)
  rows.set(toHex(ridAfter), encodeRoundContract({ ...cAfter, nodes: seat7.map((n) => n.pubkey) }));
  entries.set(toHex(ridAfter), [{ entry: 'a waiting player' }]);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const me = nodes[0];
  const round = { db, pubkey: me.pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null),
    entriesOf: (id) => entries.get(toHex(id)) || [] };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(me), verify,
    fetcher: async () => new Response(JSON.stringify({ rounds: {} }), { status: 200 }), nowMs: () => Number(cIn.startTimeMs) - 100000, tableEndOf: () => ({ index: 959, closeMs: t0 + 86400000n }) });
  const certFor = (rid, list) => { const keys = list.map((n) => n.pubkey);
    return encodeSeatingCertificate({ roundId: rid, role: 'settlement', seated: keys, signatures: list.map((n) => ({ nodePubkey: n.pubkey, signature: signSeating({ roundId: rid, role: 'settlement', seated: keys }, signer(n)) })) }); };
  assert.equal(agent.keepCert(rid0, 'settlement', certFor(rid0, seat7)).ok, true);
  // M = nodes[6] went silent at the check-in: the honest seats certify the six and the next reserve
  const newList = [...nodes.slice(0, 6), nodes[7]];
  assert.deepEqual(agent.keepCert(ridIn, 'settlement', certFor(ridIn, newList)), { ok: true, kept: true });

  const counted = agent.seatedFor(rid0, 'settlement', ridAfter);   // what roster.committeeFor / GET /committee use for that round
  assert.deepEqual(counted, seat7.map((n) => toHex(n.pubkey)), 'the round with entries keeps its seats (kanban #1020): the seat counts the old seven');
  const served = agent.certOf(rid0, 'settlement', ridAfter);         // what GET /seating?round=<table>&at=<that round> serves
  const servedSeated = decodeSeatingCertificate(fromHex(served)).seated.map((k) => toHex(k));
  assert.deepEqual(servedSeated, counted,
    `the door serves the check-in's certificate (index ${agent.certRoundOf(ridAfter, 'settlement')}) seating ${servedSeated.map((k) => k.slice(0, 8)).join(',')} for a round the seat counts as seated by ${counted.map((k) => k.slice(0, 8)).join(',')}: a client derives that committee, every seat's /committee differs, the round is refused`);
});
