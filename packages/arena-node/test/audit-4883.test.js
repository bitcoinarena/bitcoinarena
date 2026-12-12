// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT wf20 f0-collusion-settle 1 (kanban #4883): THE LEVEL-2 PAYEE CHECK OF A PAST SETTLEMENT READS TODAY'S SEATED GUARDIANS.
// server.js namedPayeesFor builds the node row's payees from settlements.signerNodesFor, whose guardian pool is roster.guardiansFor ->
// fedRecords.seatedGuardians(fid): the federation's NEWEST record's guardians, not the ones seated when the round settled. A seated
// guardian's advert payout key is a payee only while that guardian is seated "now". A guardian G (one colluding role) with a real advert
// payout key P is paid its share at P by an honest, correct settlement; G then gets itself marked gone (stops serving) - the newest record
// no longer seats it. Every later named-claim pass (fileNamedClaimProofs, every 10 min over the last 6 h) reads the same accepted claim
// against the new payee set: P is "a key the round may not pay", the claim is FALSE at level 2 and every named (honest) signer is filed
// and judged (the judge's own payees come from the same live wiring) under OFF_TABLE_CLAIM.
// Drives server.js's own namedPayeesFor (sliced out, as other audit tests do), with roster.js's real guardianPoolOf; the fix (kanban #4883) reads
// the guardians seated from the round's census height on (federation-records.js guardiansSeatedSince), driven for real in the second test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { unpayableClaims } from '../../arena-protocol/src/named-claim-payees.js';
import { guardianPoolOf } from '../src/roster.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { CLOCKS as FEDERATION_CLOCKS } from '../../arena-protocol/src/federation-slash.js';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const namedPayeesFor = async (contract, rid) => {');
const body = src.slice(from, src.indexOf('\n  };\n', from) + 5);
const NAMES = ['settlements', 'auditSetFor', 'toHex', 'refundKeyOf', 'fromHex', 'donationSetFor', 'takesAnyFederation', 'round', 'reserveKeyFor',
  'payeeReserveKeysAt', 'reserveEpochAtRound', 'reserveEpochOf', 'reserveKeys_', 'orderBook', 'hosted',
  'fedRecords', 'FEDERATION_CLOCKS', 'chain'];
const make = new Function(...NAMES, `${body}\nreturn namedPayeesFor;`);

const k = (b) => new Uint8Array(32).fill(b);
const fid = k(0xf0), rid = k(0xaa);
const seats = [1, 2, 3, 4, 5, 6, 7].map((i) => k(0x10 + i));
const guardians = [k(0x31), k(0x32), k(0x33), k(0x34)];
const G = guardians[3];
const P = Uint8Array.from([0x03, ...k(0x77)]);   // G's census advert payout key (33 bytes)
const player = k(0x51);
const contract = { federationId: fid, nodes: seats, protocolVersion: 27, stakeMsat: 100000n, censusHeight: 156036 };

test('a correct settlement that paid a then-seated guardian at its advert payout key stays payable after that guardian leaves the record', async () => {
  let seatedNow = guardians;   // fedRecords.seatedGuardians(fid): the newest record
  const settlements = {
    // the guardian part of server.js signerNodesFor: roster.guardiansFor -> guardianPoolOf({ seated: fedRecords.seatedGuardians(fid) })
    signerNodesFor: () => ({ gameVerify: seats, settlement: seats, gateway: [], liquidity: [],
      guardian: guardianPoolOf({ contract, census: { entries: [] }, seated: seatedNow, drain: [] }),
      guardianPayout: new Map([[toHex(G), P]]) }),   // roster.guardianPayoutsFor: from the round's (fixed) census
    portForFederation: async () => { throw new Error('no port'); },
  };
  const namedPayeesFor = make(settlements, () => ({ eligible: new Map() }), toHex, refundKeyOf, fromHex,
    () => ({ ok: true, set: { recipients: [] } }), () => false, { entriesOf: () => [] }, async () => null,
    () => new Set(), () => 0, () => 0, { keyOfEpoch: () => null }, null, new Map(),
    // the record store: the record in force at the census height seated all four, the newest three (federation-records.js guardiansSeatedSince)
    { guardiansSeatedSince: (f, h) => (f === toHex(fid) && h === 156036 ? [...guardians, ...seatedNow] : []) }, FEDERATION_CLOCKS, 'testnet4');

  // the honest claim: the winner paid, the fee lock (40 000 msat) paid to the seats and the guardians - G's share at P
  const feeOut = (key, msat, i) => ({ kind: 'outgoing', out_idx: i, refund_pk: toHex(key), claim_pk: toHex(key), amount_msat: String(msat) });
  const outputs = [feeOut(refundKeyOf(player), 90000, 0),
    ...seats.map((s, i) => feeOut(refundKeyOf(s), 4000, i + 1)),
    ...guardians.slice(0, 3).map((g, i) => feeOut(refundKeyOf(g), 3000, 8 + i)), feeOut(P, 3000, 11)];
  const named = seats.slice(0, 5).map(toHex);
  const spends = [
    { kind: 'claim', txid: 'ab'.repeat(32), session: 9, outpoint: `${'cd'.repeat(32)}:0`, agg_key: 'ee'.repeat(32), named_keys: named, outputs,
      lock: { round_id: toHex(rid), amount_msat: '100000', refund_pk: toHex(refundKeyOf(player)) } },
    { kind: 'claim', txid: 'ab'.repeat(32), session: 9, outpoint: `${'cd'.repeat(32)}:1`, agg_key: 'ee'.repeat(32), named_keys: named, outputs,
      lock: { round_id: toHex(rid), amount_msat: '40000', payment_image: { hash: '00'.repeat(32) } } },
  ];
  const entries = [{ playerPubkey: player, roundId: rid }];

  const atSettlement = await namedPayeesFor(contract, rid);
  assert.deepEqual(unpayableClaims({ spends, roundId: toHex(rid), entries, payees: atSettlement }), [], 'read while G is seated: every payee is on the list');

  // G stops serving and is marked gone: the federation's newest record no longer seats it
  seatedNow = guardians.slice(0, 3);
  const later = await namedPayeesFor(contract, rid);
  assert.ok(later.nodeKeys instanceof Set, 'the node row is read, not left unread');
  const offences = unpayableClaims({ spends, roundId: toHex(rid), entries, payees: later });
  assert.deepEqual(offences.map((o) => ({ why: o.why, offenders: o.offenders.length })), [],
    'the same honest claim, read on a later named-claim pass, must not name its five honest signers as paying a key the round may not pay');
});

// THE RECORD STORE'S HALF (kanban #4883): seven seats sign OPEN at the round's census height, then one guardian leaves and a newer record seats six.
// seatedGuardians (the live pool) names six; guardiansSeatedSince(census height) still names the seventh, and a round whose census is after the
// departure does not.
test('guardiansSeatedSince keeps the guardian seated at the census height after the newest record lets it go', async () => {
  const FED = new Uint8Array(32).fill(0x37), NET = new Uint8Array(32).fill(0x10), INVITE = `fed:${toHex(FED)}`;
  const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
  const leaving = []; let height = 156036;
  const nodes = Array.from({ length: 7 }, (_, i) => ({ secret: new Uint8Array(32).fill(i + 1) }));
  for (const [i, n] of nodes.entries()) { n.pubkey = schnorr.getPublicKey(n.secret); n.guardianKey = Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]); n.endpoint = `wss://seat-${i}.example`; }
  const census = { ok: true, entries: nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } })) };
  const seats = nodes.map((n, i) => federationRecords({
    round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: height, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, leavingAtMs: () => (leaving.includes(i) ? 1 : null),
    successorOf: () => null, closedOf: () => false, retiringOf: () => false,
    fetcher: async (url) => {
      const j = seats[nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')))];
      const u = new URL(url); const gone = (u.searchParams.get('gone') || '').split(',').filter(Boolean);
      const rv = u.searchParams.get('reserve');
      const list = (p) => (u.searchParams.get(p) || '').split(',').filter(Boolean);
      const player = u.searchParams.get('player') === null ? null : BigInt(u.searchParams.get('player'));
      const body = await (gone.length ? j.mySignatureWithGone(u.searchParams.get('federation'), gone, null, rv, list('absent'), list('departed'), list('emergency'), { left: list('left'), player })
        : j.mySignature(u.searchParams.get('federation'), null, rv, { player }));
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    },
  }));
  const open = await seats[0].gather(FED, inviteFederationId);
  assert.deepEqual([open.ok, open.status], [true, 'OPEN'], open.why);
  leaving.push(3); height = 156036 + 144;
  const later = await seats[0].gather(FED, inviteFederationId);
  assert.deepEqual([later.ok, later.status, later.gone], [true, 'DRAINING', 1], later.why);
  const hex = (ks) => ks.map(toHex).sort();
  const g3 = toHex(nodes[3].pubkey);
  assert.equal(hex(seats[0].seatedGuardians(toHex(FED))).includes(g3), false, 'the newest record no longer seats guardian 3');
  const since = hex(seats[0].guardiansSeatedSince(toHex(FED), 156036, 2016));
  console.log('  MEASURED #4883:', JSON.stringify({ seatedNow: seats[0].seatedGuardians(toHex(FED)).length, sinceCensus: new Set(since).size, has3: since.includes(g3) }));
  assert.ok(since.includes(g3), 'the guardian seated at the round\'s census height is still a key the round may have paid');
  assert.equal(new Set(since).size, 7);
  assert.equal(hex(seats[0].guardiansSeatedSince(toHex(FED), 156036 + 144, 2016)).includes(g3), false, 'a round whose census is after it left never paid it');
  assert.deepEqual(seats[0].guardiansSeatedSince('ef'.repeat(32), 156036, 2016), [], 'another federation: nobody');
});
