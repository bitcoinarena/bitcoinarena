// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NINE DRAWN SEATS OF WHICH SOME ANSWER DISHONESTLY (kanban #6174): the real seating agents on one simulated clock. A dishonest seat runs the honest agent
// until it has signed, then stands still; `answer` rewrites what it hands each asker, and it passes no certificate on.
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeJustification, decodeSeatingCertificate, encodeJustification, encodeSeatingCertificate, signSeatingBound, signSeen, seatingId, verifySeating } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

export const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
export const hex = nodes.map((n) => toHex(n.pubkey));
const START = 600500n;
export const CLOSE = Number(START - 120000n);
export const ROLE = 'game';
const signer = (i) => (m) => schnorr.sign(m, nodes[i].secret, new Uint8Array(32));   // the same bytes each time
const verdicts = new Map();   // one check of a (signature, message, key) serves all nine seats
const verify = (s, m, k) => {
  const key = `${toHex(s)}${toHex(m)}${toHex(k)}`;
  if (!verdicts.has(key)) { let ok = false; try { ok = schnorr.verify(s, m, k); } catch { ok = false; } verdicts.set(key, ok); }
  return verdicts.get(key);
};

/**
 * dishonest: seat -> answer({ sig, relay, presents, at, asker }) -> { sig, relay, presents (left away: its own) } as handed to `asker` at `at` ms after the close
 * down: seats that never run; cut(from, to, at): `from` does not reach `to`; agentOf(seat): the seat's build; onVerify(seat, signature, at): each signature a seat checks
 * listed: entries (hex) every seat lists for the round, and holds once it took them
 * censusOf(seat): { absent, stalled } node keys (hex), as that seat reads the round's census
 */
export function seats({ dishonest = {}, down = [], cut = () => false, agentOf = () => seatingAgent, protocolVersion = 40, onVerify = () => {}, censusOf = null, listed = [] }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c), h = toHex(rid);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { at: -56000, rid, agents: new Map(), dbs: new Map(), logs: nodes.map(() => []) };
  const honest = nodes.map((_, i) => i).filter((i) => !dishonest[i] && !down.includes(i));
  net.honest = honest;
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url), to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`), a = net.agents.get(to);
    if (!a || cut(from, to, net.at)) throw new Error('timeout');
    const body = async () => new Uint8Array(await new Response(init.body).arrayBuffer());
    const json = (j, status = 200) => new Response(JSON.stringify(j), { status });
    if (u.pathname === '/presents') { const r = a.takePresents(await body()); return json(r, r.ok ? 201 : 400); }
    if (u.pathname === '/api/round-result') return json({ players: listed.map((entry) => ({ entry })) });
    if (u.pathname === '/seating' && !init.body) return json({ cert: a.certOf(rid, ROLE), index: 0 });
    if (u.pathname === '/seating') {
      if (dishonest[to] || dishonest[from]) return json({ ok: true }, 201);
      const b = await body(), r = a.keepCert(rid, decodeSeatingCertificate(b).role, b); return json(r, r.ok ? 201 : r.status || 409);
    }
    if (u.pathname !== '/seating-batch') return json({}, 404);
    const j = JSON.parse(a.batchJsonOf(u.searchParams.get('rounds').split(',')));
    if (dishonest[to] && j.rounds[h]) {
      const r = j.rounds[h];
      const said = dishonest[to]({ sig: r.sig[ROLE], relay: (r.relay || {})[ROLE] || [], presents: r.presents, at: net.at, asker: from });
      j.rounds[h] = { ...r, sig: { [ROLE]: said.sig ?? null }, relay: { [ROLE]: said.relay ?? [] }, presents: said.presents ?? r.presents, cert: {} };
    }
    return json(j);
  };
  net.boot = (i) => {
    const db = net.dbs.get(i) || new DatabaseSync(':memory:');
    if (!net.dbs.has(i)) {
      net.dbs.set(i, db);
      db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
      db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    }
    const round = { db, pubkey: nodes[i].pubkey, get: (id) => (toHex(id) === h ? { contract: bytes } : null) };
    const committeeFor = (_, role) => (role === ROLE ? { ok: true, drawn } : { ok: false });
    const listed = (kind) => censusOf(i)[kind].map((node) => ({ node }));
    const roster = censusOf ? { committeeFor, censusFor: () => ({ ok: true, absent: listed('absent'), stalled: listed('stalled') }) } : { committeeFor };
    const leftOutOf = censusOf ? () => censusOf(i).absent : undefined;
    net.agents.set(i, agentOf(i)({ round, roster, leftOutOf, takeEntry: async () => ({ ok: true }), sign: signer(i), fetcher: fetcherOf(i), nowMs: () => CLOSE + net.at, verify: (s, m, k) => { onVerify(i, s, net.at); return verify(s, m, k); }, log: (l) => net.logs[i].push(`${net.at / 1000}s ${l}`) }));
  };
  nodes.forEach((_, i) => { if (!down.includes(i)) net.boot(i); });
  const listOf = (cert) => decodeSeatingCertificate(fromHex(cert)).seated.map((k) => hex.indexOf(toHex(k))).join('');
  net.certOf = (i) => { const x = net.agents.get(i).certOf(rid, ROLE); return x ? listOf(x) : null; };
  net.check = { roundId: rid, role: ROLE, drawn: drawn.map((e) => e.pubkey), slots: 7, verify, listsPresent: protocolVersion >= 22 };
  net.stands = (i) => verifySeating(fromHex(net.agents.get(i).certOf(rid, ROLE)), net.check).ok;
  /** Every seat ticks each 2 s, one after another, until `until` ms after the close. `on(at)` runs before each turn. */
  net.run = async (until = 118000, on = () => {}) => {
    for (; net.at <= until; net.at += 2000) {
      on(net.at);
      for (const [i, a] of net.agents) {
        if (dishonest[i] && a.mySignature(rid, ROLE)) continue;
        await a.tick(); if (a.settled) await a.settled();
      }
      const held = honest.map((i) => net.certOf(i));
      const one = held.every((x) => x && x === held[0]) ? held[0] : null;
      if (one !== net.one) { net.one = one; net.oneAt = one ? net.at : null; }
    }
  };
  /** `sig` with another SEEN of the same seat over the same seating, validly signed. */
  net.reseen = (i, sig, { present = sig.seen.present, leftOut = sig.seen.leftOut }) => ({ ...sig, seen: { present, leftOut,
    signature: toHex(signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated: sig.seated.map(fromHex) }), present: present.map(fromHex), leftOut: leftOut.map(fromHex) }, signer(i))) } });
  /** `sig` made again over its seating, bound to a silent step of the seat's own from a seating with the last reserve; `spoil(bytes)` changes the step first. */
  net.rebound = (i, sig, spoil = () => {}, present = [nodes[8].pubkey]) => {
    const of = [nodes[i].pubkey, nodes[8].pubkey];
    const bytes = encodeJustification({ silent: true, of, present, leftOut: [], member: nodes[8].pubkey,
      signature: signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated: of }), present, leftOut: [] }, signer(i)) });
    spoil(bytes);
    return { ...sig, signature: toHex(signSeatingBound({ roundId: rid, role: ROLE, seated: sig.seated.map(fromHex) }, signer(i), bytes)), justification: toHex(bytes) };
  };
  /** Seat `i`'s signature with its SEEN over `list` ('0124567'); `past`: { from, member }, its silent step from the seating it signed first. */
  const signedOver = new Map();   // the same bytes each time, so signed once
  net.signOver = (i, list, past = null) => {
    const key = JSON.stringify([i, list, past]);
    if (!signedOver.has(key)) signedOver.set(key, signOver(i, list, past));
    return signedOver.get(key);
  };
  const signOver = (i, list, past) => {
    const keys = (l) => [...l].map((k) => nodes[k].pubkey), sorted = (l) => keys(l).map(toHex).sort();
    const seenOf = (l) => signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated: keys(l) }), present: sorted(l).map(fromHex), leftOut: [] }, signer(i));
    const why = past ? encodeJustification({ silent: true, of: keys(past.from), present: sorted(past.from).map(fromHex), leftOut: [], member: nodes[past.member].pubkey, signature: seenOf(past.from) }) : null;
    return { node: hex[i], seated: keys(list).map(toHex), signature: toHex(signSeatingBound({ roundId: rid, role: ROLE, seated: keys(list) }, signer(i), why)),
      ...(why ? { justification: toHex(why) } : {}), seen: { present: sorted(list), leftOut: [], signature: toHex(seenOf(list)) } };
  };
  net.trail = () => net.logs.map((l, i) => `seat ${i}: ` + l.filter((x) => /signed|back on|certificate|joined|followed|refused/.test(x)).map((x) => x.replace(/\[seating\] \w+ game: /, '')).join(' | ')).join('\n');
  return net;
}
export const noSeen = ({ seen, ...sig }) => sig;
/** The certificate of `seated` (seat numbers) anyone can build once every member's signature and SEEN over it were handed out. */
export function certificateOf(net, seated) {
  const keys = seated.map((i) => nodes[i].pubkey), id = toHex(seatingId({ roundId: net.rid, role: ROLE, seated: keys }));
  const own = (i, table) => net.dbs.get(i).prepare(`SELECT * FROM ${table} WHERE role = ? AND seating = ? AND node = ?`).get(ROLE, id, hex[i]);
  const signed = seated.map((i) => ({ i, sig: own(i, 'seat_sigs'), seen: own(i, 'seat_seen') }));
  const lists = new Map();
  for (const { i, seen } of signed) {
    const key = `${seen.present}|${seen.left_out}`;
    if (!lists.has(key)) lists.set(key, { present: JSON.parse(seen.present).map(fromHex), leftOut: JSON.parse(seen.left_out).map(fromHex), signatures: [] });
    lists.get(key).signatures.push({ nodePubkey: nodes[i].pubkey, signature: new Uint8Array(seen.signature) });
  }
  return encodeSeatingCertificate({ roundId: net.rid, role: ROLE, seated: keys, seen: [...lists.values()],
    justifications: signed.filter((x) => x.sig.justification).map((x) => ({ nodePubkey: nodes[x.i].pubkey, justification: decodeJustification(new Uint8Array(x.sig.justification)) })),
    signatures: signed.map((x) => ({ nodePubkey: nodes[x.i].pubkey, signature: new Uint8Array(x.sig.signature) })) });
}
