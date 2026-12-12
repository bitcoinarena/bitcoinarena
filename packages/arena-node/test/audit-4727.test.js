// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4727 (wf20 c1 collusion/custody 1): AN ABANDONMENT PROOF MUST BE ONE ABSENCE THAT 2f + 1 GUARDIANS AGREE ON (spec §23A.4: "2f + 1 of them, by
// distinct guardians of the record, agreeing on a peer for at least abandon_blocks").
//
// abandonmentProof checks each attestation's own span (height - last_seen >= abandon_blocks) and counts distinct attesters, but never checks
// that the attestations describe ONE absence: their windows need not overlap, they may be months old, and the peer may have served ever since.
// Chain: an honest guardian V has had a few short outages (restarts, updates); in each, ONE honest attester happened to sign a second
// attestation spanning abandon_blocks (its passes run every 10 min, the others' first pass came later, V was back before their second) - no
// single outage was ever seen that long by more than one honest guardian, so no outage could ever be proven, not even with the two colluders.
// The two colluding guardians kept those attestations (every one is POSTed to every seat), add two of their own about today's window, and hand
// the five along in GET /federation-record?gone=V&absent=...: every honest guardian seat checks only abandonmentProof and signs V ABANDONED,
// since the colluders' last_seen. V, serving the whole time, is unseated (the federation drops a band) and its bond is slashed (GET /slashes).
//
// The safe behaviour: attestations that do not share one window of at least abandon_blocks (min(height) - max(last_seen) >= abandon_blocks)
// prove nothing; the honest seats do not sign V gone, and the gatherer's record keeps V seated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { verifyFederationRecord } from '../../arena-protocol/src/federation-record.js';
import { federationRecords } from '../src/federation-records.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { abandonmentProof, signAbsence } from '../../arena-protocol/src/absence.js';
import { createAbsences, absenceHex } from '../src/absences.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const FED = new Uint8Array(32).fill(0x37);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = `fed:${toHex(FED)}`;
const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const ABANDON = 288;
const CENSUS_HEIGHT = 156036;

// seven guardian seats on one census (as test/federation-record.test.js builds them)
function seven({ absencesOf }) {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ secret: new Uint8Array(32).fill(i + 1) }));
  for (const [i, n] of nodes.entries()) { n.pubkey = schnorr.getPublicKey(n.secret); n.guardianKey = Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]); n.endpoint = `wss://seat-${i}.example`; }
  const census = { ok: true, entries: nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } })) };
  const seats = nodes.map((n, i) => federationRecords({
    round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: CENSUS_HEIGHT, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, leavingAtMs: () => null,
    successorOf: () => null, closedOf: () => false, retiringOf: () => false,
    absences: absencesOf(i), abandonBlocks: ABANDON,
    fetcher: async (url) => {
      const j = seats[nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')))];
      const u = new URL(url); const gone = (u.searchParams.get('gone') || '').split(',').filter(Boolean);
      const rv = u.searchParams.get('reserve');
      const absent = (u.searchParams.get('absent') || '').split(',').filter(Boolean);
      const departed = (u.searchParams.get('departed') || '').split(',').filter(Boolean);
      const emergency = (u.searchParams.get('emergency') || '').split(',').filter(Boolean);
      const left = (u.searchParams.get('left') || '').split(',').filter(Boolean);
      const player = u.searchParams.get('player') === null ? null : BigInt(u.searchParams.get('player'));
      const body = await (gone.length ? j.mySignatureWithGone(u.searchParams.get('federation'), gone, null, rv, absent, departed, emergency, { left, player }) : j.mySignature(u.searchParams.get('federation'), null, rv, { player }));
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    },
  }));
  return { nodes, census, seats };
}

const attestation = (from, victim, lastSeen) => signAbsence({ federationId: FED, peerKey: victim.guardianKey, lastSeenHeight: lastSeen, height: lastSeen + ABANDON, attester: from.pubkey },
  (m) => schnorr.sign(m, from.secret));

test('three honest attestations of three different past outages plus two colluders\' of today do not make an honest guardian ABANDONED', async () => {
  // nodes 0 and 1 collude; 2..5 are honest; 6 is the honest victim V, serving today
  const gatherer = createAbsences({ verify });
  const s = seven({ absencesOf: (i) => (i === 0 ? gatherer : createAbsences({ verify })) });
  const V = s.nodes[6];
  // each honest attester's one long attestation is of ANOTHER short outage of V, weeks apart: no window is shared by any two of them
  const honest = [attestation(s.nodes[2], V, 1000), attestation(s.nodes[3], V, 50000), attestation(s.nodes[4], V, 100000)];
  // the colluders' own, about a window in which V served (nobody honest attests it)
  const colluders = [attestation(s.nodes[0], V, CENSUS_HEIGHT - ABANDON - 48), attestation(s.nodes[1], V, CENSUS_HEIGHT - ABANDON - 48)];
  const all = [...honest, ...colluders];

  // the protocol check: no two of the five share a window, so they agree on no absence
  const p = abandonmentProof(all, { record: { federationId: FED, threshold: 5, guardians: s.nodes.map((n) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey })) },
    peerKey: V.guardianKey, abandonBlocks: ABANDON, verify });
  const shared = Math.min(...all.map((a) => a.height)) - Math.max(...all.map((a) => a.lastSeenHeight));
  assert.ok(shared < ABANDON, 'the five windows share no stretch of abandon_blocks');

  // an honest guardian seat handed these five (GET /federation-record?gone=V&absent=...) must not sign V gone
  const said = await s.seats[5].mySignatureWithGone(toHex(FED), [toHex(V.guardianKey)], null, null, all.map(absenceHex));

  // the colluding gatherer holds them and gathers: every honest seat signs
  for (const a of all) assert.equal(gatherer.offer(a).kept, true);
  const got = await s.seats[0].gather(FED, inviteFederationId);
  const listed = s.seats[0].list()[0];
  const v = listed ? verifyFederationRecord(fromHex(listed.record), { census: s.census.entries, verify, inviteFederationId }) : null;
  const vGone = v && v.ok ? (v.record.gone.find((g) => toHex(g.peerKey) === toHex(V.guardianKey)) ?? null) : null;
  console.log(`proof.ok=${p.ok} signers=${p.signers} since=${p.sinceHeight}; honest seat 5 signed V gone: ${!!said.ok}; gathered status=${got.status} gone=${got.gone} signers=${got.signers}; V in record: ${vGone ? `kind ${vGone.kind} (2 = ABANDONED) since ${vGone.sinceHeight}` : 'seated'}`);

  assert.equal(p.ok, false, `attestations of disjoint windows prove no abandonment (got ok, since ${p.sinceHeight})`);
  assert.equal(said.ok, false, 'an honest guardian seat signs V ABANDONED on attestations that agree on no one absence');
  assert.equal(vGone, null, 'V, an honest guardian that served throughout, is recorded ABANDONED (unseated, bond slashed)');
});
