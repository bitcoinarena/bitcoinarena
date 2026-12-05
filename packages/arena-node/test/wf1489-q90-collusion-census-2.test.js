// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 collusion-census-2: TWO COLLUDING SEATED MEMBERS VOID A ROUND #1509 WOULD STILL SEAT, BY "DROPPING" AN HONEST MEMBER (#2501 rule).
// withholdersOf (seating-agent.js) counts a member k of this seat's seating as a withholder when (a) two other members signed a seating that
// leaves k out and takes in only lower-ranked nodes (leavesFor) and (b) k signed a seating before ours (`dropped(k)`, kanban #2501: "Two, not
// one: a single member cannot drop another this way"). Two colluding members C1, C2 (seats 1, 2) make both true with nothing but their own
// signatures: they never sign S' = 0123456 (the seating of the 7 PRESENTs, 2 of 9 drawn offline) and both sign S'' = S' less honest seat 3.
// After WITHHELD_SIG_MS the first honest seats to tick leave out C1, C2 (#1509) and re-sign 03456 - seat 3 among them. 03456 comes before
// 0123456 in #738's order, so (b) now holds for seat 3 too: every honest seat ticking after it counts C1, C2 AND seat 3 as withholders, the
// seating less those three is 4 < threshold 5, resign() returns, and they stay on S' which C1, C2 never sign. Seats 0, 3 hold 03456, seats
// 4, 5, 6 hold 0123456: no certificate by the start, the round opens no entries. The control file (C1, C2 withhold by signing nothing)
// certifies 03456 at all five honest seats - #1509's guarantee - so signing S'' is what turns two withholders into a round void.
// (The `relay` / `silent` options are extras of the fixture, off in both tests.)
// Safe behaviour: two colluding members cannot make an honest member count as a withholder: the 5 honest present seats certify a seating.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { seatingId } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const CLOSE = Number(START) - 120000;
const C1 = 1, C2 = 2, K = 3;
const DEAD = new Set([7, 8]);
const HONEST = [0, 3, 4, 5, 6];
const RELAY = process.env.WF1489_Q90_NO_RELAY !== '1';

export function run({ relay = RELAY, silent = true, sign2 = true } = {}) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c); const ridHex = toHex(rid);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: CLOSE - 59000, agents: new Map(), captured: {}, alt: 0 };
  const Spp = [0, 1, 2, 4, 5, 6].map((i) => nodes[i].pubkey);
  const ownSig = (i, role) => ({ node: toHex(nodes[i].pubkey), seated: Spp.map(toHex), signature: toHex(schnorr.sign(seatingId({ roundId: rid, role, seated: Spp }), nodes[i].secret)) });
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    if (!a || DEAD.has(to)) return new Response('down', { status: 503 });
    if (silent && to === C1 && from === K) return new Response('down', { status: 503 });          // C1 is silent to k only
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') {
      const j = a.batchOf(u.searchParams.get('rounds').split(','));
      if (to === C2 && from === K) {   // C2 reads k's own batch door while k is asking: k's signature over its first seating
        const kj = net.agents.get(K).batchOf([ridHex]).rounds[ridHex];
        for (const role of ['game', 'settlement']) { const s = kj.sig[role]; if (s && s.seated.length === 6 && !net.captured[role]) net.captured[role] = s; }
      }
      if (to === C1 || to === C2) for (const r of Object.values(j.rounds)) {
        const pick = (role) => (!sign2 ? null : to === C2 && relay && net.captured[role] && (net.alt++ % 2 === 0) ? net.captured[role] : ownSig(to, role));
        r.sig = { game: pick('game'), settlement: pick('settlement') }; r.cert = { game: null, settlement: null };
      }
      return new Response(JSON.stringify(j), { status: 200 });
    }
    if (u.pathname === '/seating') {
      if (to === C1 || to === C2) return new Response('ok', { status: 201 });
      const b = new Uint8Array(await new Response(init.body).arrayBuffer());
      const { decodeSeatingCertificate } = await import('../../arena-protocol/src/seating.js');
      const r = a.keepCert(rid, decodeSeatingCertificate(b).role, b);
      return new Response(JSON.stringify(r), { status: r.ok ? 201 : 409 });
    }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    if (DEAD.has(i)) continue;
    const n = nodes[i];
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => (toHex(id) === ridHex ? { contract: bytes } : null) };
    net.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(n), fetcher: fetcherOf(i), nowMs: () => net.now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } }));
  }
  net.go = async () => {
    for (let t = CLOSE - 59000; t < Number(START); t += 5000) {
      net.now = t;
      for (const [i, a] of net.agents) if (t < CLOSE || (i !== C1 && i !== C2)) await a.tick();
    }
  };
  net.report = () => {
    const held = HONEST.filter((i) => net.agents.get(i).certOf(rid, 'settlement'));
    const signed = HONEST.map((i) => { const m = net.agents.get(i).mySignature(rid, 'settlement'); return `${i}:` + (m ? m.seated.map((k) => nodes.findIndex((x) => toHex(x.pubkey) === k)).join('') : '-'); });
    return { held, signed, captured: !!net.captured.settlement };
  };
  return net;
}

if (process.env.WF1489_Q90_NO_RELAY !== '1') test('wf1489 q90 collusion-census-2: two colluding members cannot drop an honest member and leave the round unseated', async () => {
  const net = run({ relay: false, silent: false, sign2: true });
  await net.go();
  const r = net.report();
  console.log('  MEASURED q90 collusion-census-2:', JSON.stringify(r));

  assert.ok(r.held.length > 0, `no honest seat holds a settlement certificate at the start (signed: ${r.signed.join(' ')}): two colluders dropped honest seat ${K} and the round opens no entries`);
});
