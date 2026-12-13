// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PINNED ATTESTORS MEET THROUGH THE ROUND'S SEATS (§25A.5, RULED 2026-11-29 on kanban #3971, comment 12044, Q1 (b)): "A seat carries words
// between the attestors of a round: POST /attestation-word and GET /attestation-word?round=. It takes a word only if it is signed by a key the
// round's manifest pins as an attestor, for a round of that game that is open or not yet final; it holds it until the round's outcome is final,
// relays it to the other seats of the round as it relays an attestation, and never reads or judges it. Bounds are the seat's own (size per
// word, words per key and round)."
//
// So an attestor needs no other attestor's address: it posts its word to every seat of the round it found from the census and reads the
// others' words there. The seat checks only who signed (the key pinned, the signature over the word's body id) and for which round; what the
// word says - an outcome, a value - is not its business: the attestation the attestors combine is judged at POST /outcome, as before.
import { wordFromJson, wordToJson, verifyEd25519Word } from '../../arena-attestor/src/attestor.js';
import { attestationBodyId } from '../../arena-protocol/src/attested.js';
import { valueAttestationBodyId } from '../../arena-protocol/src/scalar.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { RELAY_HEADER } from './entry-relay.js';

/** A word's JSON is at most this many bytes (a word is ~300). */
export const WORD_BYTES_MAX = 2048;
/** At most this many words of one key on one round (a word is signed again when a round's close moves). */
export const WORDS_PER_KEY = 4;
/** At most this many rounds held at once; the oldest is let go first. */
export const ROUNDS_MAX = 4096;

/**
 * The seat's word relay. `pinnedOf(ridHex)` -> { attestors: [hex], final: bool } for a held round of an attested game whose manifest pins its
 * attestors (not drawn ones), else { why }; `peersOf(ridHex)` the round's other seats (base URLs); `fetcher` for the hand-on.
 */
export function attestationWords({ pinnedOf, peersOf = () => [], fetcher = fetch, verify = verifyEd25519Word, log = () => {} }) {
  const rounds = new Map();   // rid hex -> Map key hex -> [word json]
  const take = (ridHex, json, { relayed = false } = {}) => {
    const rid = String(ridHex || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(rid)) return { ok: false, status: 400, why: 'POST /attestation-word?round=<the round\'s id>' };
    const w = wordFromJson(json);
    if (!w) return { ok: false, status: 400, why: 'that is not an attestor\'s word: { body: { roundId, outcome | value, observedAtMs }, key, signature }' };
    if (toHex(w.body.roundId) !== rid) return { ok: false, status: 400, why: 'that word is of another round' };
    const p = pinnedOf(rid);
    if (!p || p.why) return { ok: false, status: 404, why: (p && p.why) || 'this seat holds no such round' };
    if (p.final) return { ok: false, status: 409, why: 'that round\'s outcome is final here: its words are no longer carried' };
    const key = String(w.key).toLowerCase();
    if (!p.attestors.map((k) => String(k).toLowerCase()).includes(key)) return { ok: false, status: 403, why: `${key.slice(0, 16)} is not an attestor the round's manifest pins` };
    let good = false;
    try { const digest = w.body.value !== undefined ? valueAttestationBodyId(w.body) : attestationBodyId(w.body); good = verify(fromHex(w.signature), digest, fromHex(key)) === true; } catch { good = false; }
    if (!good) return { ok: false, status: 403, why: 'that word\'s signature is not its key\'s' };
    const text = JSON.stringify(wordToJson(w));
    if (!rounds.has(rid)) { rounds.set(rid, new Map()); if (rounds.size > ROUNDS_MAX) rounds.delete(rounds.keys().next().value); }
    const byKey = rounds.get(rid);
    const list = byKey.get(key) || [];
    if (list.includes(text)) return { ok: true, status: 200, fresh: false };
    if (list.length >= WORDS_PER_KEY) return { ok: false, status: 429, why: `this seat holds ${WORDS_PER_KEY} words of that key on that round already` };
    byKey.set(key, [...list, text]);
    // HANDED ON AS AN ATTESTATION IS (server.js handOutcomeOn): a fresh word to the round's other seats at once, marked as a hand-on; a seat that
    // holds it already answers 200 and hands nothing on, so two seats never ping-pong one word
    const peers = (peersOf(rid) || []).map((b) => String(b).replace(/(?<!\/)\/+$/, ''));
    if (peers.length) {
      Promise.all(peers.map((base) => fetcher(`${base}/attestation-word?round=${rid}`, { method: 'POST', body: text, headers: { 'content-type': 'application/json', [RELAY_HEADER]: '1' },
        signal: AbortSignal.timeout(3000) }).then((r) => r.status).catch(() => 0)))
        .then((said) => log(`[attestation-word] ${rid.slice(0, 16)} ${key.slice(0, 8)}: handed on to ${said.filter((s) => s === 200 || s === 201).length}/${peers.length} seat(s)${relayed ? ' (itself handed on)' : ''}`));
    }
    return { ok: true, status: 201, fresh: true };
  };
  /** The words this seat carries on a round (JSON), or []. A round final here holds none. */
  const wordsOf = (ridHex) => {
    const rid = String(ridHex || '').toLowerCase();
    const byKey = rounds.get(rid);
    if (!byKey) return [];
    const p = pinnedOf(rid);
    if (p && p.final) { rounds.delete(rid); return []; }
    return [...byKey.values()].flat().map((t) => JSON.parse(t));
  };
  /** Let go of every round that is final here. */
  const sweep = () => { for (const rid of [...rounds.keys()]) { const p = pinnedOf(rid); if (!p || p.why || p.final) rounds.delete(rid); } };
  return { take, wordsOf, sweep, size: () => rounds.size };
}
